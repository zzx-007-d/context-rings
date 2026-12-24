// Collects candidate drafts for the Master prompt test from saved Claude Code
// conversations: each message the person typed, with up to ten messages before
// it, whole: master-eval.mjs cuts them as the button does. Writes eval/data/pool.json.
// Usage: node eval/extract.mjs [projectsDir]
import { readFileSync, writeFileSync, readdirSync, mkdirSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = process.argv[2] ?? join(homedir(), '.claude', 'projects')
// Folders of automated runs, tests and throwaway checks, not the person's own work.
const SKIP_DIR = /spares|AppData-Local-Temp|scratchpad|skilltest|smoke/i

const textOf = content => {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  if (content.some(b => b.type === 'tool_result')) return ''
  return content.filter(b => b.type === 'text').map(b => b.text).join('\n')
}
// What the app adds to a typed message: reminders, pasted-file wrappers, command echoes.
const typedPart = text => text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim()
const isTyped = t =>
  t !== '' && !t.startsWith('<') && !t.startsWith('This session is being continued') &&
  !t.startsWith('[Request interrupted') && !t.startsWith('Caveat:')

const pool = []
for (const dir of readdirSync(root)) {
  if (SKIP_DIR.test(dir)) continue
  const full = join(root, dir)
  if (!statSync(full).isDirectory()) continue
  for (const file of readdirSync(full).filter(f => f.endsWith('.jsonl'))) {
    let rows
    try {
      rows = readFileSync(join(full, file), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
    } catch { continue }
    // Sessions started by a program (claude -p, the SDK) are not typed by the person.
    if (rows.some(r => r.entrypoint === 'sdk-cli' || r.entrypoint === 'sdk-ts' || r.entrypoint === 'sdk-py')) continue
    const history = []
    for (const r of rows) {
      if (r.isSidechain || r.isMeta) continue
      if (r.type !== 'user' && r.type !== 'assistant') continue
      const raw = textOf(r.message?.content).trim()
      if (raw === '') continue
      if (r.type === 'user') {
        const typed = typedPart(raw)
        if (isTyped(typed)) {
          pool.push({ project: dir, session: file.replace('.jsonl', ''), at: r.timestamp, draft: typed, before: history.slice(-10) })
          history.push({ role: 'user', text: typed })
        }
      } else {
        history.push({ role: 'assistant', text: raw })
      }
    }
  }
}
mkdirSync(join(here, 'data'), { recursive: true })
writeFileSync(join(here, 'data', 'pool.json'), JSON.stringify(pool, null, 1))
console.log(`${pool.length} typed messages from ${new Set(pool.map(p => p.session)).size} conversations`)
