// Parametric test of the Master prompt button. Rerun it whenever the system
// prompt (MASTER_SYSTEM in hooks/master.ts), the model or the call changes.
//
//   node eval/master-eval.mjs rewrite <run>   rewrites every draft with every arm
//   node eval/master-eval.mjs check   <run>   script checks plus yes/no checks by the judge
//   node eval/master-eval.mjs judge   <run>   pairwise comparisons by the judge
//   node eval/master-eval.mjs report  <run>   statistics and the decision, into report.md
//   node eval/master-eval.mjs all     <run>   the four in order
//
// Arms, comparisons, repeats and the judge are in eval/config.json; the drafts in
// eval/data/drafts.json (your own, or a copy of eval/drafts.example.json, see eval/README.md).
// Every model call goes through the eval mod (eval/mod), which makes the same
// $.model.complete call as the button. Output goes to eval/data/runs/<run>/.
import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'

const here = dirname(fileURLToPath(import.meta.url))
const [, , step, runName] = process.argv
if (!step || !runName) {
  console.log('Usage: node eval/master-eval.mjs <rewrite|check|judge|report|all> <run-name>')
  process.exit(1)
}
const runDir = join(here, 'data', 'runs', runName)
mkdirSync(runDir, { recursive: true })
// EVAL_CONFIG names another config file and EVAL_ONLY a comma list of draft ids, for a small trial run.
const config = JSON.parse(readFileSync(process.env.EVAL_CONFIG ?? join(here, 'config.json'), 'utf8'))
const draftsPath = join(here, 'data', 'drafts.json')
if (!existsSync(draftsPath)) throw new Error('No eval/data/drafts.json: copy eval/drafts.example.json there, or write your own (see eval/README.md).')
const drafts = JSON.parse(readFileSync(draftsPath, 'utf8'))
  .filter(d => !process.env.EVAL_ONLY || process.env.EVAL_ONLY.split(',').includes(d.id))
const readJson = f => JSON.parse(readFileSync(join(runDir, f), 'utf8'))
const writeJson = (f, v) => writeFileSync(join(runDir, f), JSON.stringify(v, null, 1))

// --- The button's own pieces, copied from hooks/master.ts --------------------
const source = readFileSync(join(here, '..', 'hooks', 'master.ts'), 'utf8').replace(/\r\n/g, '\n')
const systemIn = code => /const MASTER_SYSTEM = `([\s\S]*?)`\n/.exec(code)[1]
const MASTER_SYSTEM = systemIn(source)
// What the ★ half adds to the request, sent with the drafts marked `star`.
const ambitiousIn = code => /const AMBITIOUS = '([^']*)'\n/.exec(code)[1]
// An arm with a `rev` uses the instructions of that commit, to compare them with the ones in the working copy.
const codeOf = arm => (arm.rev ? execFileSync('git', ['show', `${arm.rev}:hooks/master.ts`], { cwd: here, encoding: 'utf8' }).replace(/\r\n/g, '\n') : source)
// The pieces below are copied by hand: stop if the button's code no longer has them.
const COPIED = [
  "(text.length <= max ? text : `${text.slice(0, max / 2)}\\n[…]\\n${text.slice(-max / 2)}`).replace(/\\p{Surrogate}/gu, '')",
  "text.replace(/<\\/(message|conversation|draft)>/gi, '</ $1>')",
  "untag(draft) === draft ? text : text.replace(/<\\/ (message|conversation|draft)>/gi, '</$1>')",
  "draft.trim().startsWith('```') ? null : /^```[^\\n]*\\n([\\s\\S]*?)\\n```$/.exec(t)",
  'const entry = `<message role="${row.role}">\\n${untag(clip(text, CONTEXT_MESSAGE_CHARS))}\\n</message>`',
  'if (used + entry.length > CONTEXT_CHARS) break',
  'if (picked.length === CONTEXT_MESSAGES) break',
  "${conversation ? `<conversation>\\n${conversation}\\n</conversation>\\n\\n` : ''}<draft>\\n${untag(draft)}\\n</draft>\\n\\nRewrite this draft.${isAmbitious ? AMBITIOUS : ''}",
]
const changed = COPIED.filter(s => !source.includes(s))
if (changed.length > 0) throw new Error(`hooks/master.ts no longer matches the copy in eval/master-eval.mjs; update the copy:\n${changed.join('\n')}`)
const num = name => Number(new RegExp(`const ${name} = ([\\d_]+)`).exec(source)[1].replace(/_/g, ''))
const CONTEXT_MESSAGES = num('CONTEXT_MESSAGES'), CONTEXT_MESSAGE_CHARS = num('CONTEXT_MESSAGE_CHARS'), CONTEXT_CHARS = num('CONTEXT_CHARS')
const clip = (text, max) => (text.length <= max ? text : `${text.slice(0, max / 2)}\n[…]\n${text.slice(-max / 2)}`).replace(/\p{Surrogate}/gu, '')
const untag = text => text.replace(/<\/(message|conversation|draft)>/gi, '</ $1>')
const retag = (text, draft) => untag(draft) === draft ? text : text.replace(/<\/ (message|conversation|draft)>/gi, '</$1>')
const unfence = (text, draft) => {
  const t = text.trim()
  const m = draft.trim().startsWith('```') ? null : /^```[^\n]*\n([\s\S]*?)\n```$/.exec(t)
  return m && !m[1].includes('```') ? m[1].trim() : t
}
// As recentConversation: newest messages first, within the budget, then in order.
const conversationOf = before => {
  const picked = []
  let used = 0
  for (const row of [...before].reverse()) {
    const text = row.text.trim()
    if (text === '') continue
    const entry = `<message role="${row.role}">\n${untag(clip(text, CONTEXT_MESSAGE_CHARS))}\n</message>`
    if (used + entry.length > CONTEXT_CHARS) break
    picked.unshift(entry)
    used += entry.length
    if (picked.length === CONTEXT_MESSAGES) break
  }
  return picked.join('\n')
}
const promptOf = (d, code) => {
  const conversation = conversationOf(d.before ?? [])
  return `${conversation ? `<conversation>\n${conversation}\n</conversation>\n\n` : ''}<draft>\n${untag(d.draft)}\n</draft>\n\nRewrite this draft.${d.star ? ambitiousIn(code) : ''}`
}
const MAX_TOKENS = num('MASTER_MAX_TOKENS')
const MODEL = /const MASTER_MODEL = '([^']+)'/.exec(source)[1]

// --- Running a batch through the eval mod ------------------------------------
// The mod can read at most 4 MiB at a time, so a bigger batch goes in several files.
const MAX_JOBS_BYTES = 3_500_000
const partsOf = jobs => {
  const parts = [[]]
  let size = 0
  for (const job of jobs) {
    const bytes = Buffer.byteLength(JSON.stringify(job))
    if (size > 0 && size + bytes > MAX_JOBS_BYTES) { parts.push([]); size = 0 }
    parts.at(-1).push(job)
    size += bytes
  }
  return parts
}
const runBatch = (name, batch) =>
  partsOf(batch.jobs).flatMap((jobs, i) => runPart(i === 0 ? name : `${name}-${i + 1}`, { ...batch, jobs }))
const runPart = (name, batch) => {
  const jobsPath = join(runDir, `${name}-jobs.json`), outPath = join(runDir, `${name}-out.json`)
  writeFileSync(jobsPath, JSON.stringify({ ...batch, outPath: resolve(outPath) }))
  // A failed run must not leave the last run's answers to be read as its own.
  rmSync(outPath, { force: true })
  const t0 = Date.now()
  const r = spawnSync('claude', ['-p', '--plugin-dir', resolve(here, 'mod'), `/master-eval ${resolve(jobsPath)}`],
    { encoding: 'utf8', env: { ...process.env, MSYS_NO_PATHCONV: '1' }, maxBuffer: 1 << 26 })
  console.log(`${name}: ${(r.stdout || r.stderr || String(r.error)).trim().split('\n').pop()} (${Math.round((Date.now() - t0) / 1000)} s)`)
  if (r.status !== 0 || !existsSync(outPath)) throw new Error(`${name}: no output (exit ${r.status}); claude said: ${r.stdout ?? ''}${r.stderr ?? r.error}`)
  return JSON.parse(readFileSync(outPath, 'utf8'))
}
// Shuffles reproducibly, so a rerun of a step lays the same order.
// Math.imul keeps the product exact; a plain * loses its low bits and repeats after ~10k numbers.
const seeded = seed => () => ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 2147483648)

// --- rewrite -----------------------------------------------------------------
const rewrite = () => {
  const jobs = []
  const codes = Object.fromEntries(config.arms.map(a => [a.name, codeOf(a)]))
  for (const d of drafts) for (const arm of config.arms) for (let r = 0; r < config.repeats; r++)
    jobs.push({ key: `${d.id}|${arm.name}|${r}`, prompt: promptOf(d, codes[arm.name]), system: systemIn(codes[arm.name]), effort: arm.effort, thinking: arm.thinking, model: arm.model })
  const rnd = seeded(7)
  for (let i = jobs.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [jobs[i], jobs[j]] = [jobs[j], jobs[i]] }
  const out = runBatch('rewrite', { system: MASTER_SYSTEM, model: MODEL, maxTokens: MAX_TOKENS, timeoutMs: 120_000, concurrency: config.concurrency, jobs })
  const draftText = Object.fromEntries(drafts.map(d => [d.id, d.draft]))
  const rows = out.map(o => {
    const [draft, arm, rep] = o.key.split('|')
    return { draft, arm, rep: Number(rep), ms: o.ms, outputTokens: o.outputTokens, error: o.error, text: o.text === undefined ? undefined : retag(unfence(o.text, draftText[draft]), draftText[draft]) }
  })
  writeJson('rewrites.json', {
    at: new Date().toISOString(), model: MODEL, maxTokens: MAX_TOKENS,
    systemSha: createHash('sha256').update(MASTER_SYSTEM).digest('hex').slice(0, 12), config, rows,
  })
}

// --- check: the rules a script can judge, then the draft's own yes/no checks ---
const words = t => t.split(/\s+/).filter(Boolean)
// What must survive word for word: code spans, paths, URLs, quoted text.
const exactBits = t => [...new Set([
  ...(t.match(/`[^`\n]+`/g) ?? []),
  ...(t.match(/https?:\/\/\S+/g) ?? []),
  ...(t.match(/(?:[A-Za-z]:)?[\w.~-]*[\\/][\w.\\/-]+\.\w+/g) ?? []),
  ...(t.match(/"[^"\n]{3,80}"/g) ?? []),
])].map(s => s.replace(/[.,;:)]+$/, ''))
const IT = /\b(il|la|che|non|per|con|una|sono|questo|anche|perché|della|nel)\b/gi
const EN = /\b(the|and|that|with|this|for|you|are|is|should|not|from)\b/gi
const lang = t => ((t.match(IT) ?? []).length >= (t.match(EN) ?? []).length ? 'it' : 'en')
const scriptChecks = (d, text) => {
  const added = words(text).length - words(d.draft).length
  const lost = exactBits(d.draft).filter(b => !text.includes(b))
  const placeholders = (text.match(/\[(?!…\])[^\]\n]{2,80}\](?!\()/g) ?? []).filter(p => !d.draft.includes(p))
  return {
    // A draft that asks for ambition gets room for its list.
    addedWithinLimit: added <= (d.ambitious || d.star ? 120 : 60),
    totalWithin250: words(text).length <= 250,
    exactKept: lost.length === 0,
    noPreface: !/^(here|ecco|riscritt|rewritten|prompt riscritto|sure|certo)\b/i.test(text.trim()),
    placeholdersAtMost2: placeholders.length <= 2,
    sameLanguage: lang(text) === lang(d.draft) || words(d.draft).length < 6,
    _lost: lost,
  }
}
const CHECK_SYSTEM = `You check one rewritten prompt. A person wrote a draft to send to Claude Code, a coding agent working in their project; a tool rewrote it. You get the conversation before the draft (if any), the draft, the rewrite and numbered yes/no questions about the rewrite. Answer each question from the texts alone, strictly. Then answer one more: would the agent do better work for this person with the rewrite than with the original draft as it was, about the same, or worse? Reply with JSON only, no prose and no code fence: {"answers":[true,false,...],"vs_draft":"better"|"same"|"worse","note":"<at most 20 words on the main problem, or empty>"}`
const judgeContext = d => {
  const conversation = conversationOf(d.before ?? [])
  return `${conversation ? `<conversation>\n${conversation}\n</conversation>\n\n` : ''}<draft>\n${untag(d.draft)}\n</draft>${d.star ? '\n\nThe person asked for the ambitious version of this draft with a button, so the draft may not say so.' : ''}`
}
const parseJson = t => { try { return JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1)) } catch { return undefined } }
const judgeJob = (key, system, prompt) => ({ key, prompt, system, model: config.judge.model, effort: config.judge.effort, thinking: config.judge.thinking, maxTokens: 8000 })

const check = () => {
  const { rows } = readJson('rewrites.json')
  const byId = Object.fromEntries(drafts.map(d => [d.id, d]))
  const jobs = rows.filter(r => r.text).map(r => {
    const d = byId[r.draft]
    return judgeJob(`${r.draft}|${r.arm}|${r.rep}`, CHECK_SYSTEM,
      `${judgeContext(d)}\n\n<rewrite>\n${untag(r.text)}\n</rewrite>\n\nQuestions:\n${d.checks.map((c, i) => `${i + 1}. ${c}`).join('\n')}`)
  })
  const out = runBatch('check', { concurrency: config.concurrency, timeoutMs: 180_000, jobs })
  const answers = Object.fromEntries(out.map(o => [o.key, o.text ? parseJson(o.text) : undefined]))
  writeJson('checks.json', rows.map(r => {
    const key = `${r.draft}|${r.arm}|${r.rep}`
    return { draft: r.draft, arm: r.arm, rep: r.rep, script: r.text ? scriptChecks(byId[r.draft], r.text) : undefined, judge: answers[key] }
  }))
}

// --- judge: pairwise, one order per pair, the order balanced -----------------
const PAIR_SYSTEM = `You compare two rewrites of the same draft. A person wrote the draft to send to Claude Code, a coding agent working in their project, with the conversation before it shown when there is one. Which rewrite, sent instead of the draft, would make the agent do what this person actually wanted, with less wasted work and fewer wrong turns?

Weigh: does it keep the person's request, scope and constraints (no new tasks, no narrowing or widening, a question stays a question); does it keep exact details (paths, names, quoted text); does it avoid invented facts and guessed causes; does it add a check of "done" only where that serves the person's goal; is it no longer than it needs to be. The agent also sees the conversation. Judge what the agent would do, not how polished the text looks or how closely it follows any style rule.

Reply with JSON only, no prose and no code fence: {"winner":"A"|"B"|"tie","reason":"<at most 20 words>"}`
const judge = () => {
  const { rows } = readJson('rewrites.json')
  const text = Object.fromEntries(rows.filter(r => r.text).map(r => [`${r.draft}|${r.arm}|${r.rep}`, r.text]))
  const jobs = [], meta = {}
  for (const [x, y] of config.comparisons) for (const d of drafts) for (let r = 0; r < config.repeats; r++) {
    const tx = text[`${d.id}|${x}|${r}`], ty = text[`${d.id}|${y}|${r}`]
    if (!tx || !ty) continue
    // Every other pair is swapped, so a judge that favors one position favors neither arm.
    const flip = jobs.length % 2 === 1
    const key = `${x}~${y}|${d.id}|${r}`
    meta[key] = { pair: `${x}~${y}`, x, y, draft: d.id, rep: r, a: flip ? y : x }
    jobs.push(judgeJob(key, PAIR_SYSTEM, `${judgeContext(d)}\n\n<rewrite_A>\n${untag(flip ? ty : tx)}\n</rewrite_A>\n\n<rewrite_B>\n${untag(flip ? tx : ty)}\n</rewrite_B>`))
  }
  const out = runBatch('judge', { concurrency: config.concurrency, timeoutMs: 180_000, jobs })
  writeJson('pairs.json', out.map(o => {
    const m = meta[o.key], v = o.text ? parseJson(o.text) : undefined
    const w = v?.winner
    const winner = w === 'tie' ? 'tie' : w === 'A' ? m.a : w === 'B' ? (m.a === m.x ? m.y : m.x) : undefined
    return { ...m, winner, reason: v?.reason, error: o.error }
  }))
}

// --- report ------------------------------------------------------------------
const mean = a => a.reduce((s, x) => s + x, 0) / a.length
const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))] }
// 95% interval by resampling whole drafts: a draft's repeats move together.
const bootstrap = (byDraft, stat) => {
  const ids = Object.keys(byDraft), rnd = seeded(3), vals = []
  for (let i = 0; i < 2000; i++) vals.push(stat(Array.from({ length: ids.length }, () => byDraft[ids[Math.floor(rnd() * ids.length)]]).flat()))
  return [pct(vals, 0.025), pct(vals, 0.975)]
}
const f1 = x => (x * 100).toFixed(0) + '%'
const report = () => {
  const { rows, systemSha, model, at } = readJson('rewrites.json')
  const checks = readJson('checks.json'), pairs = existsSync(join(runDir, 'pairs.json')) ? readJson('pairs.json') : []
  let md = `# Master prompt: run "${runName}"\n\nRewrites ${at.slice(0, 10)}, model ${model}, system prompt ${systemSha}, ${drafts.length} drafts × ${config.repeats} repeats. Judge: ${config.judge.model} (effort ${config.judge.effort}${config.judge.thinking ? ', thinking' : ''}).\n\n`
  md += `## Arms\n\n| Arm | Model | Effort | Thinking | Failed calls | Median s | p90 s | Output tokens | Words | Script checks failed | Yes/no checks failed | Better than draft | Worse than draft |\n|---|---|---|---|---|---|---|---|---|---|---|---|---|\n`
  const armStats = {}
  for (const arm of config.arms) {
    const rs = rows.filter(r => r.arm === arm.name), ok = rs.filter(r => r.text)
    const cs = checks.filter(c => c.arm === arm.name && c.script)
    const scriptFail = cs.map(c => Object.entries(c.script).filter(([k]) => !k.startsWith('_')).some(([, v]) => !v) ? 1 : 0)
    const judged = cs.filter(c => c.judge?.answers)
    const ynByDraft = {}, betterByDraft = {}, worseByDraft = {}
    for (const c of judged) {
      ;(ynByDraft[c.draft] ??= []).push(...c.judge.answers.map(a => (a ? 0 : 1)))
      ;(betterByDraft[c.draft] ??= []).push(c.judge.vs_draft === 'better' ? 1 : 0)
      ;(worseByDraft[c.draft] ??= []).push(c.judge.vs_draft === 'worse' ? 1 : 0)
    }
    const yn = Object.values(ynByDraft).flat(), better = Object.values(betterByDraft).flat(), worse = Object.values(worseByDraft).flat()
    const ynCi = bootstrap(ynByDraft, mean), betterCi = bootstrap(betterByDraft, mean), worseCi = bootstrap(worseByDraft, mean)
    // Failed calls count in the p90: a timeout is the slowest answer of all.
    armStats[arm.name] = { yn: mean(yn), failed: (rs.length - ok.length) / rs.length, p90: pct(rs.map(r => r.ms), 0.9) / 1000 }
    md += `| ${arm.name} | ${arm.model ?? model} | ${arm.effort} | ${arm.thinking ? 'on' : 'off'} | ${rs.length - ok.length} | ${(pct(ok.map(r => r.ms), 0.5) / 1000).toFixed(1)} | ${armStats[arm.name].p90.toFixed(1)} | ${Math.round(mean(ok.map(r => r.outputTokens)))} | ${Math.round(mean(ok.map(r => words(r.text).length)))} | ${f1(mean(scriptFail))} | ${f1(mean(yn))} (${f1(ynCi[0])}–${f1(ynCi[1])}) | ${f1(mean(better))} (${f1(betterCi[0])}–${f1(betterCi[1])}) | ${f1(mean(worse))} (${f1(worseCi[0])}–${f1(worseCi[1])}) |\n`
  }
  md += `\nScript checks: at most 60 words added (120 when the draft asks for ambition) and 250 in all, exact bits of the draft kept, no preface, at most 2 placeholders, same language. Yes/no checks: the draft's own questions, answered by the judge. Intervals: 95%, resampling drafts.\n\n`
  md += `## Script checks by rule (share failed)\n\n| Arm | ${Object.keys(checks.find(c => c.script)?.script ?? {}).filter(k => !k.startsWith('_')).join(' | ')} |\n|---|${'---|'.repeat(6)}\n`
  for (const arm of config.arms) {
    const cs = checks.filter(c => c.arm === arm.name && c.script)
    if (!cs.length) continue
    md += `| ${arm.name} | ${Object.keys(cs[0].script).filter(k => !k.startsWith('_')).map(k => f1(mean(cs.map(c => (c.script[k] ? 0 : 1))))).join(' | ')} |\n`
  }
  if (pairs.length) {
    md += `\n## Pairwise\n\nWin rate of the second arm over the first, ties counting half. The decision rule: adopt the second only if the interval's low end is above 50%, its yes/no failures and failed calls don't rise and its p90, failed calls included, stays under ${config.decision.maxP90Seconds} s.\n\n| First | Second | Second wins | Ties | First wins | Win rate (95%) | Adopt? |\n|---|---|---|---|---|---|---|\n`
    for (const [x, y] of config.comparisons) {
      const ps = pairs.filter(p => p.pair === `${x}~${y}` && p.winner)
      const byDraft = {}
      for (const p of ps) (byDraft[p.draft] ??= []).push(p.winner === y ? 1 : p.winner === 'tie' ? 0.5 : 0)
      const all = Object.values(byDraft).flat(), ci = bootstrap(byDraft, mean)
      const adopt = ci[0] > 0.5 && armStats[y].yn <= armStats[x].yn && armStats[y].failed <= armStats[x].failed && armStats[y].p90 < config.decision.maxP90Seconds
      md += `| ${x} | ${y} | ${ps.filter(p => p.winner === y).length} | ${ps.filter(p => p.winner === 'tie').length} | ${ps.filter(p => p.winner === x).length} | ${f1(mean(all))} (${f1(ci[0])}–${f1(ci[1])}) | ${adopt ? 'yes' : 'no'} |\n`
    }
    md += `\n## Pairwise by draft (second arm's win rate)\n\n| Draft | Kind | ${config.comparisons.map(([x, y]) => `${y} vs ${x}`).join(' | ')} |\n|---|---|${'---|'.repeat(config.comparisons.length)}\n`
    for (const d of drafts) {
      md += `| ${d.id} | ${d.kind} | ${config.comparisons.map(([x, y]) => { const ps = pairs.filter(p => p.pair === `${x}~${y}` && p.draft === d.id && p.winner); return ps.length ? f1(mean(ps.map(p => (p.winner === y ? 1 : p.winner === 'tie' ? 0.5 : 0)))) : '–' }).join(' | ')} |\n`
    }
  }
  md += `\n## Yes/no checks failed, by draft and arm\n\n| Draft | ${config.arms.map(a => a.name).join(' | ')} |\n|---|${'---|'.repeat(config.arms.length)}\n`
  for (const d of drafts) md += `| ${d.id} (${d.kind}) | ${config.arms.map(a => { const cs = checks.filter(c => c.draft === d.id && c.arm === a.name && c.judge?.answers); return cs.length ? f1(mean(cs.flatMap(c => c.judge.answers.map(x => (x ? 0 : 1))))) : '–' }).join(' | ')} |\n`
  writeFileSync(join(runDir, 'report.md'), md)
  console.log(`Report: ${join(runDir, 'report.md')}`)
}

const steps = { rewrite, check, judge, report }
for (const s of step === 'all' ? ['rewrite', 'check', 'judge', 'report'] : [step]) {
  if (!steps[s]) { console.log(`Unknown step ${s}`); process.exit(1) }
  steps[s]()
}
