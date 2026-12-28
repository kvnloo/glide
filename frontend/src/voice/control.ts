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
  /** A ticket for the shown session. */
  ticket(): SessionTicket
  /** Whether a session switch is in flight: what is said now would go to the next session. */
  switching(): boolean
  /** Puts `text` after the draft, and sends the draft when `send`. */
  deliver(text: string, send: boolean): void
  changed(): void
}

/**
 * Where a recording is. After the phases the user sees, its words went out or were dropped, and it
 * only holds the microphone, in every session, until Hermes is done with it: `dropped` before Hermes
 * answered the start, so its stop waits for that answer; `finishing` until Hermes says idle;
 * `stranded` when Hermes never got the stop (the connection went), which is sent again.
 */
type CapturePhase = VoicePhase | 'dropped' | 'finishing' | 'stranded'

/** One recording: at most one at a time, for the session it began in. */
interface Capture {
  readonly sid: string
  phase: CapturePhase
  /** Hermes said it is transcribing, so its idle is still to come. */
  ending: boolean
  /** The start or stop on its way to Hermes; it never rejects. */
  sent: Promise<void>
}

/** voice.record's refusals. */
const MODE_OFF = 4015
const OTHER_SESSION = 4016
const OFF = 'Voice is off. /voice on turns it on.'
const TRANSCRIBING = 'Still transcribing. Try again in a moment.'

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
  /** The session whose reply the user just talked over: what was said comes next, without a recording. */
  #interrupted: string | undefined

  constructor(host: VoiceHost) {
    this.#host = host
  }

  /** The recording's state; undefined while there is none to show. */
  get phase(): VoicePhase | undefined {
    const phase = this.#capture?.phase

    switch (phase) {
      case 'starting':
      case 'listening':
      case 'transcribing':
        return phase

      case 'dropped':
      case 'finishing':
      case 'stranded':
      case undefined:
        return undefined
    }
  }

  /** The words heard so far. */
  get partial(): string {
    return this.phase ? this.#partial : ''
  }

  /** The key that starts and stops a recording. */
  get key(): KeyMatch {
    return this.#key
  }

  /** A session was adopted, by a switch or a reconnect: its settings, and the stop Hermes never got. */
  adopted() {
    this.#interrupted = undefined
    const c = this.#capture

    if (c?.phase === 'stranded') {
      this.#stop(c)
    } else if (c && c.sid !== this.#host.session.ref.live) {
      void this.leave()
    }

    void this.configure()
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

    switch (c?.phase) {
      case undefined:
        this.#start()
        break

      case 'starting':
        // Not open yet: the press takes the last one back.
        this.cancel()
        break

      case 'listening':
        c.phase = 'transcribing'
        this.#stop(c)
        break

      case 'transcribing':
        this.#host.transcript.notice(TRANSCRIBING)
        break

      case 'finishing':
      case 'stranded':
        // Asks again: the idle this waits for may have been lost, in a reload or with the connection.
        this.#stop(c)
        this.#finishing()
        break

      case 'dropped':
        this.#finishing()
        break
    }

    this.#host.changed()
  }

  #finishing() {
    this.#host.transcript.notice('Still finishing the last recording. Try again in a moment.')
  }

  /** Drops the recording and what it heard; false when there is none. */
  cancel(): boolean {
    const c = this.#capture

    if (!c || !this.phase) {
      return false
    }

    const open = c.phase === 'listening'
    this.#settle(c)

    if (open) {
      this.#stop(c)
    }

    this.#host.changed()

    return true
  }

  /**
   * The pane leaves the recording's session, or quits: nothing it heard is used, and the microphone
   * closes. Settles once Hermes has the stop, or was asked and did not get it.
   */
  async leave() {
    this.cancel()
    await this.#capture?.sent
  }

  /** The gateway went away: what it still says of the recording is lost too. */
  lost() {
    this.#interrupted = undefined
    const c = this.#capture

    if (!c) {
      return
    }

    // One whose start has no answer yet is stranded by that answer's failure.
    if (c.phase === 'starting' || c.phase === 'dropped') {
      c.phase = 'dropped'
    } else {
      this.#strand(c)
    }
  }

  /** Nothing more of `c` is used. */
  #settle(c: Capture) {
    if (this.phase) {
      c.phase = c.phase === 'starting' ? 'dropped' : 'finishing'
      this.#partial = ''
    }
  }

  #strand(c: Capture) {
    c.phase = 'stranded'
  }

  #start() {
    const { sid } = this.#host.ticket()

    if (!sid || this.#host.switching()) {
      return this.#host.transcript.notice('Wait for the session to start before talking.', 'warning')
    }

    const c: Capture = { ending: false, phase: 'starting', sent: Promise.resolve(), sid }
    this.#capture = c
    this.#partial = ''
    this.#interrupted = undefined
    c.sent = this.#askStart(c)
  }

  /**
   * Opens `c`'s microphone. Hermes beeps before it records, and a stop that lands in the beep leaves
   * the microphone open for good, so a recording dropped meanwhile is stopped only after the answer.
   */
  async #askStart(c: Capture) {
    const { gw, transcript } = this.#host

    try {
      const r = await rpc(gw, 'voice.record', { action: 'start', session_id: c.sid })

      if (r.status !== 'recording') {
        const wanted = c.phase === 'starting'
        this.#forget(c)

        if (wanted) {
          transcript.notice(r.reason === 'wake_owned' ? 'Another Hermes window is using the microphone.' : TRANSCRIBING)
        }
      } else if (c.phase === 'starting') {
        c.phase = 'listening'
      } else {
        c.phase = 'finishing'
        await this.#askStop(c)
      }
    } catch (error) {
      const wanted = c.phase === 'starting'

      if (rpcErrorCode(error) === undefined) {
        // No answer: the microphone may be open.
        this.#strand(c)
      } else {
        this.#forget(c)
      }

      if (wanted) {
        transcript.notice(await this.#refusal(error), 'warning')
      }
    }

    this.#host.changed()
  }

  /** Closes `c`'s microphone; Hermes then transcribes what it heard, and says idle once done. */
  #stop(c: Capture) {
    if (c.phase === 'stranded') {
      c.phase = 'finishing'
    }

    c.ending = false
    c.sent = this.#askStop(c)
  }

  async #askStop(c: Capture) {
    try {
      const r = await rpc(this.#host.gw, 'voice.record', { action: 'stop', session_id: c.sid })

      if (r.status !== 'stopped') {
        this.#strand(c)
      } else if (!c.ending) {
        // Hermes says `transcribing` before it answers: without it nothing was recording, and no idle comes.
        this.#forget(c)
      }
    } catch (error) {
      if (rpcErrorCode(error) === undefined) {
        this.#strand(c)
      } else {
        if (c.phase === 'transcribing') {
          this.#host.transcript.notice(`The recording did not stop: ${errorText(error)}`, 'error')
        }

        this.#forget(c)
      }
    }

    this.#host.changed()
  }

  #forget(c: Capture) {
    if (this.#capture === c) {
      this.#capture = undefined
      this.#partial = ''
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

  /**
   * The recording of session `sid` moved on, whether or not the pane still shows that session. While
   * the start has no answer, that answer says where it is.
   */
  onStatus({ state }: VoiceStatusPayload, sid: string | undefined) {
    const c = this.#capture

    if (!c || c.sid !== sid || c.phase === 'starting' || c.phase === 'dropped') {
      return
    }

    if (state === 'transcribing') {
      c.ending = true
      c.phase = c.phase === 'listening' ? 'transcribing' : c.phase
    } else if (state === 'idle' && c.phase !== 'listening') {
      // One that comes while listening is the last recording's: Hermes says `transcribing` first.
      this.#forget(c)
    }
  }

  onPartial({ text }: VoicePartialPayload, sid: string | undefined) {
    const c = this.#capture

    if (c && c.sid === sid && (c.phase === 'listening' || c.phase === 'transcribing')) {
      this.#partial = text.trim()
    }
  }

  /** The user talked over session `sid`'s reply; Hermes says so before it sends the words. */
  onInterrupted(sid: string | undefined) {
    if (!this.#host.switching() && sid === this.#host.session.ref.live) {
      this.#interrupted = sid
    }
  }

  /** What was said in the shown session `sid`, once: sent with the draft. */
  onTranscript(p: VoiceTranscriptPayload, sid: string | undefined) {
    const c = this.#capture?.sid === sid ? this.#capture : undefined

    if (p.stop_phrase || p.no_speech_limit) {
      return this.ended(p.stop_phrase ? 'you said stop' : 'nothing was heard three times')
    }

    const text = p.text?.trim()

    if (!text) {
      if (!c && this.#interrupted === sid) {
        this.#interrupted = undefined
      }

      return
    }

    // A recording's words are used once, and never when it was dropped, even if they come after the pane
    // forgot it; an interruption's belong to the session shown, not to one being switched to.
    if (c ? c.phase !== 'listening' && c.phase !== 'transcribing' : this.#interrupted !== sid || this.#host.switching()) {
      return
    }

    if (c) {
      this.#settle(c)
    } else {
      this.#interrupted = undefined
    }

    this.#host.deliver(text, !this.#draftOnly)
  }

  /** Hermes turned the session's voice off, and says why. */
  ended(why = 'you said stop') {
    this.#interrupted = undefined
    this.cancel()
    this.#aloud = null
    this.#host.transcript.notice(`Voice is off: ${why}. /voice on turns it back on.`)
    this.#host.changed()
  }

  // ── Replies ───────────────────────────────────────────────────────

  /** Reads a finished reply aloud, when this conversation's replies are. One that finishes during a recording is not read: Hermes would throw away what was said so far. */
  readReply({ status, text }: Pick<MessageCompletePayload, 'status' | 'text'>) {
    if (!this.#capture && this.#speaks() && status === 'complete' && typeof text === 'string' && text.trim()) {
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
        // Hermes closes the microphone itself as voice goes off: not before the start was answered.
        await this.leave()
        await this.#setMode(sid, 'off')

        if (!ticket.isCurrent()) {
          return
        }

        await this.#readAloud(false)

        if (ticket.isCurrent()) {
          transcript.notice('Voice is off.')
        }

        return

      case 'tts': {
        const on = await this.#mode(sid)

        if (!ticket.isCurrent()) {
          return
        }

        if (!on) {
          return transcript.notice(OFF, 'warning')
        }

        const next = !this.#speaks()
        await this.#readAloud(next)

        if (ticket.isCurrent()) {
          transcript.notice(next ? 'Replies are read aloud. /voice tts stops it.' : 'Replies are no longer read aloud.')
        }

        return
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
