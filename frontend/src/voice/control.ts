// Talking to Hermes, as a client of its own voice: Hermes records, transcribes, ends a recording on
// silence and speaks, and this asks for it and follows its voice.* events. Voice mode is the
// session's (`/voice` on the shared gateway); reading replies aloud is this pane's, as in Hermes' TUI.

import type { MessageCompletePayload, VoicePartialPayload, VoiceStatusPayload, VoiceTranscriptPayload } from '@hermes/shared/gateway-events'

import { errorText, rpcErrorCode } from '../core/errors.js'
import { durable, type SessionIds } from '../core/ids.js'
import type { KeyMatch } from '../draft/keys.js'
import type { NoticeEntry } from '../model.js'
import type { SessionTicket } from '../session/state.js'
import { record } from '../wire/json.js'
import { type Requester, rpc } from '../wire/rpc.js'

import { DEFAULT_RECORD_KEY, recordKey } from './recordKey.js'

/** What the microphone is doing for this pane. */
export type VoicePhase = 'listening' | 'starting' | 'transcribing'

/** What the voice reaches of the app. */
export interface VoiceHost {
  readonly gw: Requester
  readonly session: { readonly ref: SessionIds }
  readonly transcript: {
    notice(text: string, tone?: NoticeEntry['tone']): void
    panel(title: string, text: string): void
  }
  /** A ticket for the shown session: its signal ends the recording once the view leaves it. */
  ticket(): SessionTicket
  /** Puts `text` after the draft, and sends the draft when `send`. */
  deliver(text: string, send: boolean): void
  changed(): void
}

/** One recording. `settled`: its words went out, or the user dropped it, so what still comes is ignored. */
interface Capture {
  readonly sid: string
  phase: VoicePhase
  settled: boolean
}

/** voice.record's refusals. */
const MODE_OFF = 4015
const OTHER_SESSION = 4016
const OFF = 'Voice is off. /voice on turns it on.'

/** Whether a send's reply says that its text was a typed stop phrase: voice went off, and no turn starts. */
export function endedVoice(reply: unknown): boolean {
  return record(reply)?.['voice_stopped'] === true
}

/** `voice.auto_tts`, read as Hermes reads it: a YAML boolean or a quoted one. */
const truthy = (raw: unknown) => raw === true || (typeof raw === 'string' && /^(?:1|true|yes|on)$/i.test(raw.trim()))

/** Why Hermes cannot record here: the lines of its setup check that name a problem. */
function unavailable(details: string | null | undefined): string {
  const lines = (details ?? '').split('\n').map(l => l.trim()).filter(Boolean)
  const wrong = lines.filter(l => /MISSING|DISABLED/.test(l))

  return ['Voice is not available.', ...(wrong.length ? wrong : lines)].join('\n')
}

export class Voice {
  readonly #host: VoiceHost
  #capture: Capture | undefined
  #partial = ''
  #key = DEFAULT_RECORD_KEY
  #autoSpeak = false
  /** `voice.submit_mode: draft`: a transcript waits in the composer instead of being sent. */
  #draftOnly = false
  /** The conversation whose replies are read aloud. */
  #aloud: string | null = null

  constructor(host: VoiceHost) {
    this.#host = host
  }

  /** The recording's state; undefined while there is none to show. */
  get phase(): VoicePhase | undefined {
    return this.#capture?.settled ? undefined : this.#capture?.phase
  }

  /** The words heard so far. */
  get partial(): string {
    return this.phase ? this.#partial : ''
  }

  /** The key that starts and stops a recording. */
  get key(): KeyMatch {
    return this.#key
  }

  /** Reads the session's voice settings; without them the defaults stay. */
  async configure() {
    const ticket = this.#host.ticket()

    if (!ticket.sid) {
      return
    }

    try {
      const r = await rpc(this.#host.gw, 'config.get', { key: 'full', session_id: ticket.sid })

      if (ticket.isCurrent()) {
        const voice = record(r?.config?.['voice'])
        this.#key = recordKey(voice?.['record_key'])
        this.#autoSpeak = truthy(voice?.['auto_tts'])
        this.#draftOnly = String(voice?.['submit_mode']).trim().toLowerCase() === 'draft'
      }
    } catch {
      // Keeps what it had.
    }
  }

  // ── The recording ─────────────────────────────────────────────────

  /** The record key: starts a recording, or ends it and has it transcribed. */
  toggle() {
    const c = this.#capture

    if (c?.phase === 'starting') {
      // Not open yet: the press takes the last one back.
      c.settled = !c.settled
    } else if (c && !c.settled && c.phase === 'listening') {
      c.phase = 'transcribing'
      void this.#stop(c)
    } else if (c && !c.settled) {
      this.#host.transcript.notice('Still transcribing. Try again in a moment.')
    } else {
      void this.#start()
    }

    this.#host.changed()
  }

  /** Drops the recording and what it heard; false when there is none. */
  cancel(): boolean {
    const c = this.#capture

    if (!c || c.settled) {
      return false
    }

    c.settled = true

    // One still starting is stopped once it opened (#start).
    if (c.phase === 'listening') {
      void this.#stop(c)
    }

    this.#host.changed()

    return true
  }

  /** The pane leaves the recording's session: the microphone closes now, and nothing it heard is used. */
  leave() {
    const c = this.#capture
    this.cancel()

    // It may open before this arrives, or after: #start stops it then.
    if (c?.phase === 'starting') {
      void this.#stop(c)
    }

    this.#capture = undefined
  }

  /** Follows a recording of the shown session until the view leaves it. */
  #open(phase: VoicePhase): Capture | undefined {
    const { sid, signal } = this.#host.ticket()

    if (!sid) {
      return undefined
    }

    const c: Capture = { phase, settled: false, sid }
    this.#capture = c
    this.#partial = ''
    signal.addEventListener('abort', () => {
      if (this.#capture === c) {
        this.leave()
      }
    }, { once: true })

    return c
  }

  async #start() {
    const { gw, transcript } = this.#host
    const c = this.#open('starting')

    if (!c) {
      return transcript.notice('Wait for the session to start before talking.', 'warning')
    }

    try {
      const r = await rpc(gw, 'voice.record', { action: 'start', session_id: c.sid })

      if (r.status === 'recording') {
        // Its events may have come first and moved it on.
        if (c.phase === 'starting') {
          c.phase = 'listening'
        }

        if (c.settled && c.phase === 'listening') {
          void this.#stop(c)
        }
      } else {
        this.#forget(c)

        if (!c.settled) {
          transcript.notice(r.reason === 'wake_owned' ? 'Another Hermes window is using the microphone.' : 'Still transcribing. Try again in a moment.')
        }
      }
    } catch (error) {
      this.#forget(c)

      if (!c.settled) {
        transcript.notice(await this.#refusal(error), 'warning')
      }
    }

    this.#host.changed()
  }

  /** Closes `c`'s microphone; Hermes then transcribes what it heard. */
  async #stop(c: Capture) {
    try {
      await rpc(this.#host.gw, 'voice.record', { action: 'stop', session_id: c.sid })
    } catch (error) {
      this.#forget(c)

      if (!c.settled) {
        this.#host.transcript.notice(`The recording did not stop: ${errorText(error)}`, 'error')
        this.#host.changed()
      }
    }
  }

  #forget(c: Capture) {
    if (this.#capture === c) {
      this.#capture = undefined
    }
  }

  /** Why a recording did not start, in words the user can act on. */
  async #refusal(error: unknown): Promise<string> {
    switch (rpcErrorCode(error)) {
      case MODE_OFF:
        return OFF

      case OTHER_SESSION:
        return 'The microphone is recording in another session.'

      default: {
        const setup = await rpc(this.#host.gw, 'voice.toggle', { action: 'status' }).catch(() => undefined)

        return setup?.available === false ? unavailable(setup.details) : `The recording did not start: ${errorText(error)}`
      }
    }
  }

  // ── What Hermes says ──────────────────────────────────────────────

  onStatus({ state }: VoiceStatusPayload) {
    const c = this.#capture

    if (state === 'listening') {
      if (c?.phase === 'starting') {
        // A dropped one stays `starting`, for #start to stop.
        c.phase = c.settled ? 'starting' : 'listening'
      } else if (!c || c.settled) {
        this.#open('listening')
      }
    } else if (state === 'transcribing') {
      if (c && c.phase !== 'starting') {
        c.phase = 'transcribing'
      }
    } else if (c && c.phase !== 'starting') {
      this.#capture = undefined
    }
  }

  onPartial({ text }: VoicePartialPayload) {
    this.#partial = text.trim()
  }

  /** What was said, once: sent with the draft. Without a recording of this pane, it is a spoken interruption's. */
  onTranscript(p: VoiceTranscriptPayload) {
    const c = this.#capture

    if (p.stop_phrase || p.no_speech_limit) {
      return this.ended(p.stop_phrase ? 'you said stop' : 'nothing was heard three times')
    }

    const text = p.text?.trim()

    if (!text || c?.settled) {
      return
    }

    if (c) {
      c.settled = true
    }

    this.#host.deliver(text, !this.#draftOnly)
  }

  /** Hermes turned the session's voice off, and says why. */
  ended(why = 'you said stop') {
    if (this.#capture) {
      this.#capture.settled = true
    }

    this.#aloud = null
    this.#host.transcript.notice(`Voice is off: ${why}. /voice on turns it back on.`)
    this.#host.changed()
  }

  // ── Replies ───────────────────────────────────────────────────────

  /** Reads a finished reply aloud, when this conversation's replies are. */
  readReply({ status, text }: Pick<MessageCompletePayload, 'status' | 'text'>) {
    if (this.#aloud !== null && this.#aloud === durable(this.#host.session.ref) && status === 'complete' && typeof text === 'string' && text.trim()) {
      rpc(this.#host.gw, 'voice.tts', { text }).catch((error: unknown) => {
        this.#host.transcript.notice(`The reply was not read aloud: ${errorText(error)}`, 'warning')
        this.#host.changed()
      })
    }
  }

  /** Starts or ends reading the shown conversation's replies; ending it cuts the one being read. */
  async #readAloud(on: boolean) {
    const was = this.#aloud !== null
    this.#aloud = on ? durable(this.#host.session.ref) : null

    if (was && !on) {
      await rpc(this.#host.gw, 'voice.tts', { stop: true })
    }
  }

  // ── /voice ────────────────────────────────────────────────────────

  /** `/voice [on|off|tts|status]`; another word reads the status, as in Hermes. */
  async command(arg: string) {
    const { transcript } = this.#host
    const ticket = this.#host.ticket()
    const { sid } = ticket

    if (!sid) {
      return transcript.notice('Wait for the session to start before turning voice on.', 'warning')
    }

    switch (arg.trim().toLowerCase()) {
      case 'on':
        return this.#turnOn(sid, ticket)

      case 'off':
        this.cancel()
        await this.#setMode(sid, 'off')
        await this.#readAloud(false)

        return transcript.notice('Voice is off.')

      case 'tts': {
        const on = await this.#mode(sid)

        if (!ticket.isCurrent()) {
          return
        }

        if (!on) {
          return transcript.notice(OFF, 'warning')
        }

        await this.#readAloud(!this.#speaks())

        return transcript.notice(this.#speaks() ? 'Replies are read aloud. /voice tts stops it.' : 'Replies are no longer read aloud.')
      }

      default: {
        const { gw } = this.#host
        const [on, setup] = await Promise.all([this.#mode(sid), rpc(gw, 'voice.toggle', { action: 'status' }), this.configure()])

        if (ticket.isCurrent()) {
          const lines = [`Voice: ${on ? 'on' : 'off'}`, `Read replies aloud: ${on && this.#speaks() ? 'on' : 'off'}`, `Record key: ${this.#key.label}`]
          transcript.panel('/voice', [...lines, ...(setup.details ? ['', setup.details] : [])].join('\n'))
        }
      }
    }
  }

  async #turnOn(sid: string, ticket: SessionTicket) {
    const { gw, transcript } = this.#host
    const [setup] = await Promise.all([rpc(gw, 'voice.toggle', { action: 'status' }), this.configure()])

    if (!ticket.isCurrent()) {
      return
    }

    if (setup.available === false) {
      return transcript.notice(unavailable(setup.details), 'warning')
    }

    await this.#setMode(sid, 'on')
    const on = await this.#mode(sid)

    if (!ticket.isCurrent()) {
      return
    }

    if (!on) {
      return transcript.notice('Hermes did not turn voice on for this session.', 'warning')
    }

    if (this.#autoSpeak) {
      await this.#readAloud(true)
    }

    const hint = this.#speaks() ? 'Replies are read aloud (/voice tts stops it).' : '/voice tts reads replies aloud.'
    transcript.notice(`Voice is on. ${this.#key.label} starts and stops a recording. ${hint}`)
  }

  #speaks(): boolean {
    return this.#aloud !== null && this.#aloud === durable(this.#host.session.ref)
  }

  /** The session's own voice mode, which its recordings need. The command's answer is a messaging app's words: not shown. */
  async #setMode(sid: string, to: 'off' | 'on') {
    await rpc(this.#host.gw, 'slash.exec', { command: `voice ${to}`, session_id: sid })
  }

  async #mode(sid: string): Promise<boolean> {
    const r = await rpc(this.#host.gw, 'config.get', { key: 'voice', session_id: sid })

    return r?.value === 'voice_only' || r?.value === 'all'
  }
}
