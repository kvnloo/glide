// A live panel: what another Hermes plugin shows above the composer while it works. The plugin sends
// `ctx.emit_to_session(session_id, "glide.panel", {...})`, which arrives as the event
// `plugin.<plugin id>.glide.panel`; sending the same `id` again replaces the panel in place, and one
// with no `title` takes it away. This module reads that event; store.ts keeps the panels.

import * as z from 'zod/mini'

import { loose, rowsOf } from '../wire/schemas.js'

const EVENT = /^plugin\.([a-z0-9_-]{1,64})\.glide\.panel$/
/** A method's bare name, as `ctx.register_rpc` takes it. */
const METHOD = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/
const WEB = /^(?:https?|file):\/\//

/** What a panel shows at most; a plugin that sends more is cut, so no panel can fill the pane. */
const TITLE_CHARS = 120
const BODY_CHARS = 16_000
const LINE_CHARS = 200
const ROWS = 200
const ACTIONS = 4

const STATES = ['waiting', 'running', 'done', 'failed'] as const

/** One line of a panel's list, and how far along it is. */
export interface PanelRow {
  text: string
  state: (typeof STATES)[number]
  detail?: string | undefined
}

/** A panel's button: it calls the sending plugin's own method, opens a page, or puts words in the composer. */
export type PanelAction =
  | { kind: 'call'; label: string; method: string; params: Record<string, unknown> }
  | { kind: 'open'; label: string; url: string }
  | { kind: 'say'; label: string; text: string }

/** One live panel. */
export interface Panel {
  /** The plugin and the id it gave, so two plugins' panels never replace each other. */
  key: string
  title: string
  /** Markdown, with the figures a reply can hold. */
  body: string
  rows: readonly PanelRow[]
  actions: readonly PanelAction[]
}

const line = z.pipe(z.string(), z.transform(text => text.trim().slice(0, LINE_CHARS)))

const row: z.ZodMiniType<PanelRow> = z.object({
  detail: loose(line),
  state: z.catch(z.enum(STATES), 'waiting'),
  text: line
})

const label = line.check(z.minLength(1))

const actions = (plugin: string): z.ZodMiniType<PanelAction> =>
  z.union([
    z.pipe(
      z.object({ call: z.string().check(z.regex(METHOD)), label, params: z.catch(z.record(z.string(), z.unknown()), {}) }),
      z.transform((a): PanelAction => ({ kind: 'call', label: a.label, method: `plugin.${plugin}.${a.call}`, params: a.params }))
    ),
    z.pipe(z.object({ label, url: z.string().check(z.regex(WEB)) }), z.transform((a): PanelAction => ({ kind: 'open', ...a }))),
    z.pipe(z.object({ label, say: z.string() }), z.transform((a): PanelAction => ({ kind: 'say', label: a.label, text: a.say })))
  ])

const payload = z.object({
  actions: z.catch(z.array(z.unknown()), []),
  body: z.catch(z.string(), ''),
  id: z.string().check(z.minLength(1)),
  rows: z.catch(z.array(z.unknown()), []),
  title: z.catch(z.string(), '')
})

/** The plugin that sent event type `type` as a panel; undefined for any other event. */
export const panelPlugin = (type: string): string | undefined => EVENT.exec(type)?.[1]

/** The panel plugin `plugin` sent: undefined when it names none, and one with an empty title is to be taken away. */
export function readPanel(plugin: string, raw: unknown): Panel | undefined {
  const read = payload.safeParse(raw)

  if (!read.success) {
    return undefined
  }

  const p = read.data

  return {
    actions: rowsOf(actions(plugin), p.actions).slice(0, ACTIONS),
    body: p.body.trim().slice(0, BODY_CHARS),
    key: `${plugin}/${p.id}`,
    rows: rowsOf(row, p.rows.slice(0, ROWS)),
    title: p.title.trim().slice(0, TITLE_CHARS)
  }
}
