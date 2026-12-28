// The live panels the shown session's plugins put above the composer (panel.ts), and what their
// buttons do. They live only here: another session shows none of them, and a reconnect to the same
// one keeps them as they were (Hermes does not resend an update the pane missed).

import type { LiveSessionId } from '../core/ids.js'
import { errorText } from '../core/errors.js'
import type { Requester } from '../wire/rpc.js'

import { type Panel, type PanelAction, readPanel } from './panel.js'

/** The panels on show at once: a new one past this takes the oldest one's place. */
const MAX = 3

/** What the panels reach of the app. */
export interface PanelsHost {
  readonly gw: Requester
  /** The session shown now. */
  sid(): LiveSessionId | null
  /** Puts `text` in the composer. */
  draft(text: string): void
  /** Opens a page beside the chat. */
  open(url: string): void
  failed(text: string): void
  /** Asks for a render. */
  changed(): void
}

export class Panels {
  readonly #host: PanelsHost
  #sid: LiveSessionId | null = null
  #epoch = 0
  /** By key, oldest first; an update keeps its place. */
  readonly #shown = new Map<string, Panel>()
  /** Closed by the user: hidden until the plugin takes the panel away itself. */
  readonly #closed = new Set<string>()
  /** The panels whose button waits for its plugin's answer. */
  readonly #busy = new Set<string>()

  constructor(host: PanelsHost) {
    this.#host = host
  }

  /** The panels to draw, oldest first. */
  shown(): readonly Panel[] {
    return [...this.#shown.values()]
  }

  /** Whether a button of panel `key` waits for its answer. */
  busy(key: string): boolean {
    return this.#busy.has(key)
  }

  /** Plugin `plugin` sent `raw`: its panel appears, changes in place or goes. Whether anything on show changed. */
  receive(plugin: string, raw: unknown): boolean {
    const panel = readPanel(plugin, raw)

    if (!panel) {
      return false
    }

    if (!panel.title) {
      this.#closed.delete(panel.key)

      return this.#shown.delete(panel.key)
    }

    if (this.#closed.has(panel.key)) {
      return false
    }

    this.#shown.set(panel.key, panel)
    const [oldest] = this.#shown.keys()

    if (this.#shown.size > MAX && oldest !== undefined) {
      this.#shown.delete(oldest)
    }

    return true
  }

  /** The user closed panel `key`. */
  close(key: string) {
    this.#closed.add(key)
    this.#shown.delete(key)
    this.#host.changed()
  }

  /** The user pressed `action` on panel `key`. */
  press(key: string, action: PanelAction) {
    switch (action.kind) {
      case 'open':
        return this.#host.open(action.url)

      case 'say':
        this.#host.draft(action.text)

        return this.#host.changed()

      case 'call':
        return void this.#call(key, action)
    }
  }

  /** The pane shows a session: another one's panels are not this one's. */
  adopt() {
    const sid = this.#host.sid()

    if (sid === this.#sid) {
      return
    }

    this.#sid = sid
    this.#epoch += 1
    this.#shown.clear()
    this.#closed.clear()
    this.#busy.clear()
  }

  async #call(key: string, action: Extract<PanelAction, { kind: 'call' }>) {
    const sid = this.#host.sid()
    const epoch = this.#epoch

    if (!sid || this.#busy.has(key)) {
      return
    }

    this.#busy.add(key)
    this.#host.changed()

    try {
      await this.#host.gw.request<unknown>(action.method, { ...action.params, session_id: sid })
    } catch (error) {
      if (this.#epoch === epoch && this.#host.sid() === sid) {
        this.#host.failed(`${action.label}: ${errorText(error)}`)
      }
    }

    if (this.#epoch === epoch && this.#host.sid() === sid) {
      this.#busy.delete(key)
      this.#host.changed()
    }
  }
}
