import type { Register } from 'claude-code'

// /master-eval <jobs.json>
// Sends each job through $.model.complete, the call the Master prompt button
// makes, and writes what came back to the file the batch names. The jobs file is built by
// eval/master-eval.mjs: rewrites, or grading, where a job names its own model
// and system.
type Job = { key: string; prompt: string; effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max'; thinking: boolean; model?: string; system?: string; maxTokens?: number }
type Batch = { outPath: string; system: string; model: string; maxTokens: number; timeoutMs: number; concurrency: number; jobs: Job[] }

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const result = await next(e)
    await $.command.register({
      name: 'master-eval',
      description: 'Run a batch of Master prompt rewrites from a jobs file',
      argumentHint: '<jobs.json>',
      immediate: true,
    })
    return result
  })

  on('command.run', { command: 'master-eval' }, async ($, e) => {
    // The whole argument is one path, which may hold spaces.
    const jobsPath = e.args.trim()
    if (!jobsPath) return { text: 'Usage: /master-eval <jobs.json>', isTextDisplayOnly: true }
    const batch = JSON.parse(await $.fs.read(jobsPath)) as Batch
    const results: unknown[] = []
    let next = 0
    const worker = async () => {
      while (next < batch.jobs.length) {
        const job = batch.jobs[next++]!
        const started = await $.clock.now()
        try {
          const r = await $.model.complete({
            model: job.model ?? batch.model,
            system: job.system ?? batch.system,
            prompt: job.prompt,
            effort: job.effort,
            thinking: job.thinking,
            maxTokens: job.maxTokens ?? batch.maxTokens,
            timeoutMs: batch.timeoutMs,
          })
          const ms = (await $.clock.now()) - started
          if (r.isAnswered) {
            results.push({ key: job.key, ms, text: r.text, outputTokens: r.usage.output_tokens, model: r.model })
          } else {
            results.push({ key: job.key, ms, error: r.reason })
          }
        } catch (err) {
          results.push({ key: job.key, ms: (await $.clock.now()) - started, error: String(err) })
        }
      }
    }
    await Promise.all(Array.from({ length: batch.concurrency }, worker))
    await $.fs.write(batch.outPath, JSON.stringify(results, null, 2))
    const failed = results.filter(r => 'error' in (r as object)).length
    return { text: `${results.length - failed} answered, ${failed} failed, written to ${batch.outPath}`, isTextDisplayOnly: true }
  })
}
