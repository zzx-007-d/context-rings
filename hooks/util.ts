import type { EngineInterface } from 'claude-code'

// An error's own message, without the "Error: " String() would put before it.
export const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err))

// A text as it looks: without the invisible characters the box may drop.
const visible = (text: string) => text.replace(/\p{Default_Ignorable_Code_Point}/gu, '')

// Puts a text in the prompt box and returns what the box then holds, which can
// lack the text's invisible characters; undefined if the box didn't take it.
// One the app never confirmed may have landed all the same, so the box is read.
export async function fillBox($: EngineInterface, text: string) {
  const filled = await $.prompt.fill({ text, mode: 'replace' })
  if (filled.isFilled) return filled.text
  const box = (await $.prompt.read()).text
  return visible(box) === visible(text) ? box : undefined
}
