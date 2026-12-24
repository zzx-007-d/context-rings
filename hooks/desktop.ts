// The desktop app's own tools: calling them, and the Tasks button.
import type { EngineInterface } from 'claude-code'

// Calls one of the desktop app's tools and returns its text.
export async function callApp($: EngineInterface, server: string, tool: string, args?: Record<string, unknown>) {
  const result = await $.mcp.call(server, tool, args)
  const text = result.content.find(c => c.type === 'text')
  const body = (text?.type === 'text' ? text.text : undefined) ?? ''
  if (result.isError) throw new Error(body || `${tool} failed`)
  return body
}

// The app may put a line of text before the JSON.
export const parseJson = (body: string): unknown => JSON.parse(body.slice(Math.max(0, body.indexOf('{'))))

// Opens the desktop app's Background tasks pane, or closes it when it's on
// screen. In the app the panes are tabs of a side panel that can be hidden
// whole, so a pane can be open yet out of sight, behind another tab or in a
// hidden panel; the button then brings it forward instead of closing it.
// A pane popped out into a window of its own can be neither shown here nor
// closed from here, so that's said instead of doing nothing.
type PaneLayout = {
  open_panes?: string[]
  popped_out_panes?: string[]
  panes_hidden?: boolean
  tabs?: { pane?: string; shown?: boolean; place?: string }[]
}
export async function toggleTasks($: EngineInterface) {
  const view = (tool: string, args?: Record<string, unknown>) => callApp($, 'ccd_view', tool, args)
  const layout = parseJson(await view('get_layout')) as PaneLayout
  if (layout.popped_out_panes?.includes('tasks')) {
    $.ui.toast('The tasks pane is in a window of its own.')
    return
  }
  const tab = layout.tabs?.find(t => t.pane === 'tasks')
  const onScreen =
    !!layout.open_panes?.includes('tasks') &&
    !layout.panes_hidden &&
    tab?.shown !== false &&
    tab?.place !== 'minimized'
  if (!onScreen) {
    await view('show_pane', { pane: 'tasks' })
    return
  }
  await view('close_pane', { pane: 'tasks' })
  // Closing the last tab leaves the side panel open and empty, which looks as
  // if nothing closed; hiding it brings back the app's usual side bar.
  if (layout.open_panes?.every(p => p === 'tasks')) await view('close_pane', { pane: 'all' })
}
