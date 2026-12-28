// The live panels above the composer: a plugin's title and progress, its Markdown, its list and its
// buttons. While more is listed than fits, the finished lines give way to the ones still under way.

import type { JSX } from '@stencil-hq/tern'

import { optional } from '../core/assert.js'
import type { Panel, PanelRow } from '../panels/panel.js'
import type { Panels } from '../panels/store.js'

import { actionsRow, type ButtonProps } from './ui/button.js'

/** What drawing the panels reads, and what their buttons do. */
export type PanelsView = Pick<Panels, 'busy' | 'close' | 'press' | 'shown'>

/** The list's lines on show. */
const LINES = 6

const LOOK = { done: 'done', failed: 'blocked', running: 'active', waiting: 'pending' } as const satisfies Record<PanelRow['state'], string>
/** What shows first when not every line fits. */
const ORDER = { done: 3, failed: 0, running: 1, waiting: 2 } as const satisfies Record<PanelRow['state'], number>

/** The panels as nodes of the dock, oldest first. */
export const panelNodes = (panels: PanelsView): JSX.Element[] => panels.shown().map(p => panelNode(p, panels))

function panelNode(p: Panel, on: PanelsView): JSX.Element {
  const done = p.rows.filter(r => r.state === 'done').length
  /** A plain list, with nothing under way or finished, counts nothing. */
  const counts = p.rows.some(r => r.state !== 'waiting')
  const busy = on.busy(p.key)

  return (
    <col key={`panel.${p.key}`} role="hermes.panel">
      <row gap="sm" key="head" role="hermes.panel.head">
        <text key="title" role="hermes.panel.title" text={p.title} truncate="end" wrap="none" />
        {counts ? <text key="count" role="hermes.panel.count" spans={[{ s: 'muted', t: `${done} of ${p.rows.length} done` }]} wrap="none" /> : null}
        <spacer grow={1} key="fill" />
        {busy ? <spinner key="busy" style="dots" tone="accent" /> : null}
        <icon key="close" name="x" onClick={() => on.close(p.key)} role="hermes.panel.close" title="Close" />
      </row>
      {p.body || p.rows.length ? (
        <col key="body" role="hermes.panel.body">
          {p.body ? <md key="md" text={p.body} /> : null}
          {p.rows.length ? listNode(p.rows) : null}
        </col>
      ) : null}
      {p.actions.length ? (
        <col key="foot" role="hermes.panel.foot">
          {actionsRow(
            p.actions.map((a, i): ButtonProps => ({ key: String(i), label: a.label, onClick: () => on.press(p.key, a), wrap: 'none', ...(i ? {} : { kind: 'primary' }) }))
          )}
        </col>
      ) : null}
    </col>
  )
}

/** The list, in the plugin's order; past what fits, the lines that matter now and how many are left out. */
function listNode(rows: readonly PanelRow[]): JSX.Element {
  const all = rows.map((row, at) => ({ at, row }))
  const shown = all.length <= LINES ? all : all.toSorted((a, b) => ORDER[a.row.state] - ORDER[b.row.state] || a.at - b.at).slice(0, LINES).sort((a, b) => a.at - b.at)
  const items = shown.map(({ at, row }) => ({ id: String(at), status: LOOK[row.state], text: row.text, ...optional('note', row.detail || undefined) }))

  return (
    <col key="list">
      <checklist key="rows" mode="full" phases={[{ id: 'all', items }]} />
      {all.length > shown.length ? <text key="more" spans={[{ s: 'muted', t: `+${all.length - shown.length} more` }]} wrap="none" /> : null}
    </col>
  )
}
