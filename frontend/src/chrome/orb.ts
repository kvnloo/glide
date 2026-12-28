// The orb: the agent's presence, first in the composer's line. It is Kevin's thinking-orbs library
// (github.com/kvnloo/thinking-orbs): its engine computes each frame's dots, and this file writes them
// out as SVG the way the library's canvas painter fills them. What it shows is read from the pane's
// own state before each frame (orbState), so it cannot disagree with the working row. Only this image
// animates, never the transcript.

import type { ImageProps, Session, TspEvent } from '@stencil-hq/tern'
import { MODE_FRAMES, type OrbState as LibraryState, resolvePreset } from 'thinking-orbs/engine'

import type { TurnEntry } from '../model.js'
import type { RunStatus } from '../session/programStatus.js'
import type { SurfaceHost } from '../surface/host.js'

export type OrbState = 'composing' | 'error' | 'idle' | 'listening' | 'thinking' | 'waiting' | 'working'

/** What the orb shows for a run status, and for the newest turn's newest step while it runs. */
export function orbState(status: RunStatus, turn: Pick<TurnEntry, 'blocks' | 'end'> | undefined): OrbState {
  switch (status.state) {
    case 'blocked':
      return 'waiting'

    case 'error':
      return 'error'

    case 'idle':

    case 'done':
      return 'idle'

    case 'working':
      break
  }

  if (turn?.end.status !== 'live') {
    return 'working'
  }

  // Tools run side by side with text: one still running is what the agent is at.
  if (turn.blocks.some(b => b.kind === 'tool' && b.call.outcome.kind === 'running')) {
    return 'working'
  }

  const last = turn.blocks.at(-1)

  return last?.kind === 'text' ? 'composing' : last?.kind === 'thinking' && last.endedAt === undefined ? 'thinking' : 'working'
}

/** The orb's node: dock → composer → line → orb. */
export const ORB_ID = 'dock.composer.line.orb'
const SIZE = 34
const FPS = 15
/** 9.6 s of frames, then the cached cycle repeats: bounded blobs per state and appearance. */
const CYCLE = Math.round(9.6 * FPS)
/** The states that move; the others hold one still frame. */
const MOVES: Readonly<Record<OrbState, boolean>> = { composing: true, error: false, idle: false, listening: true, thinking: true, waiting: false, working: true }

/** Draws the orb and steps its animation while it is seen: no timer runs at rest, hidden or under Reduce Motion. */
export class Orb {
  readonly #tern: Pick<Session, 'blob'>
  readonly #surface: Pick<SurfaceHost, 'blocked' | 'closed' | 'set'>
  /** The blob of each frame sent so far, by appearance, state and frame. */
  readonly #frames = new Map<string, string>()
  #state: OrbState = 'idle'
  #frame = 0
  #step = 1
  #dark: boolean
  #reduce: boolean
  #visible = true
  #timer: NodeJS.Timeout | undefined
  /** The image the last render drew, and the look it was drawn for. */
  #drawn: { look: string; props: ImageProps } | undefined

  constructor(tern: Pick<Session, 'blob' | 'caps'>, surface: Pick<SurfaceHost, 'blocked' | 'closed' | 'set'>) {
    this.#tern = tern
    this.#surface = surface
    this.#dark = Boolean(tern.caps.dark)
    this.#reduce = Boolean(tern.caps.reduceMotion)
  }

  /** Shows `state`; `hurry` steps the clock twice as fast (the ultrafast tier), at no extra frames. */
  update(state: OrbState, hurry = false) {
    if (state !== this.#state) {
      this.#state = state
      this.#frame = 0
    }

    this.#step = hurry ? 2 : 1
    this.#sync()
  }

  /** Follows Tern's appearance, Reduce Motion and the pane being hidden. */
  onEvent(ev: TspEvent) {
    if (ev.ev === 'theme') {
      this.#dark = ev.dark
    } else if (ev.ev === 'motion') {
      this.#reduce = ev.reduce
      this.#frame = 0
    } else if (ev.ev === 'visible') {
      this.#visible = ev.visible
    } else {
      return
    }

    this.#sync()
  }

  /**
   * The image node's props. They change with the state and the appearance only: the steps between go
   * to Tern on their own, so a render in between sends no image again, and a hidden orb sends none.
   */
  props(): ImageProps {
    const look = `${this.#dark}:${this.#state}`

    if (!this.#drawn || (this.#visible && this.#drawn.look !== look)) {
      this.#drawn = { look, props: { alt: `Hermes: ${this.#state}`, blob: this.#blob(), h: SIZE, w: SIZE } }
    }

    return this.#drawn.props
  }

  dispose() {
    clearInterval(this.#timer)
    this.#timer = undefined
  }

  #sync() {
    if (!this.#visible || this.#reduce || !MOVES[this.#state]) {
      this.dispose()
    } else {
      this.#timer ??= setInterval(() => this.#tick(), 1000 / FPS).unref()
    }
  }

  #tick() {
    if (this.#surface.closed) {
      return this.dispose()
    }

    // A frame Tern has no room for is skipped, not queued.
    if (!this.#surface.blocked) {
      this.#frame = (this.#frame + this.#step) % CYCLE
      this.#surface.set(ORB_ID, { blob: this.#blob() })
    }
  }

  #blob(): string {
    const key = `${this.#dark}:${this.#state}:${this.#frame}`
    let blob = this.#frames.get(key)

    if (!blob) {
      blob = this.#tern.blob(Buffer.from(orbSvg(this.#state, this.#frame / FPS, this.#dark)), 'image/svg+xml')
      this.#frames.set(key, blob)
    }

    return blob
  }
}

/** Which of the library's nine animations shows each agent state. */
export const LIBRARY_STATE: Readonly<Record<OrbState, LibraryState>> = {
  working: 'working', // particles on tilted orbits: tools running
  thinking: 'solving', // bands scramble and click back: reasoning
  composing: 'composing', // an undulating multi-band sash: writing the answer
  listening: 'listening', // a rolling wave: the microphone is open
  waiting: 'breathing', // the still ring with a gold rim, held until the user answers
  idle: 'breathing',
  error: 'breathing' // the idle ring, drawn in the error hue so a failure never reads as rest
}

/** The waiting rim's ink: Glide's gold on dark glass, a deeper gold on paper. Gold marks what the user acts on. */
const ORB_WAIT_RIM = { dark: '#d7b986', light: '#8a6a2f' } as const

/** The error ring's ink: a soft red on dark glass, a deeper red on paper. */
export const ORB_ERROR_INK = { dark: '#ee888b', light: '#b3383c' } as const

// The library's avatar-scale tuning (its 64px preset), shown at the composer's 34px image size.
const SOURCE = 64
// Still states and reduced motion draw the library's own static frame (ThinkingOrb's frame(0.6)).
const STILL = 0.6

/** One frame of the library orb as SVG; `seconds` is elapsed animation time for animated states. */
export function orbSvg(state: OrbState, seconds: number, dark: boolean): string {
  const preset = resolvePreset(LIBRARY_STATE[state], SOURCE)
  const frame = MODE_FRAMES[preset.mode](SOURCE, MOVES[state] ? seconds * preset.speed : STILL, preset.opts)

  // The library's ink: 0 is darkest on paper and dark themes mirror it (paint/paintLines in its core).
  const grey = (white: number) => {
    const ink = Math.min(1, Math.max(0, white))
    const level = Math.round((dark ? 1 - ink : ink) * 255)

    return state === 'error' ? ORB_ERROR_INK[dark ? 'dark' : 'light'] : `#${level.toString(16).padStart(2, '0').repeat(3)}`
  }

  // Tenths of a viewBox unit are finer than the 2x image's pixels; shorter frames keep blobs small.
  const n = (v: number) => v.toFixed(1)
  const alpha = (v: number | undefined) => (v ?? 1).toFixed(2)

  const marks = frame.lines.map(
    l =>
      `<line x1="${n(l.x1)}" y1="${n(l.y1)}" x2="${n(l.x2)}" y2="${n(l.y2)}" stroke="${grey(l.white)}" stroke-width="${n(l.w)}" stroke-opacity="${alpha(l.a)}"/>`
  )

  for (const d of frame.dots) {
    marks.push(`<circle cx="${n(d.x)}" cy="${n(d.y)}" r="${n(d.r)}" fill="${grey(d.white)}" fill-opacity="${alpha(d.a)}"/>`)
  }

  if (state === 'waiting') {
    marks.push(`<circle cx="32" cy="32" r="30.5" fill="none" stroke="${ORB_WAIT_RIM[dark ? 'dark' : 'light']}" stroke-width="1.5"/>`)
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="68" height="68" viewBox="0 0 ${SOURCE} ${SOURCE}">${marks.join('')}</svg>`
}
