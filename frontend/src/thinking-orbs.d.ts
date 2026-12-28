// What the orb uses of thinking-orbs/engine. The package's own types import without file extensions,
// which this project's `nodenext` resolution reads as `any`.
declare module 'thinking-orbs/engine' {
  export type OrbState = 'working' | 'searching' | 'solving' | 'listening' | 'connecting' | 'weaving' | 'composing' | 'breathing' | 'shaping'
  export type ModeKey = 'orbits' | 'globe' | 'rubik' | 'wave' | 'web' | 'braid' | 'ribbon' | 'ring' | 'morph'
  type ModeOpts = Readonly<Record<string, number | undefined>>

  interface Dot {
    readonly x: number
    readonly y: number
    readonly r: number
    /** Ink: 0 is darkest on paper; dark themes mirror it. */
    readonly white: number
    readonly a?: number
  }

  interface Line {
    readonly x1: number
    readonly y1: number
    readonly x2: number
    readonly y2: number
    readonly w: number
    readonly white: number
    readonly a?: number
  }

  /** One instant's draw instructions, in draw order: the lines, then the dots. */
  interface OrbFrame {
    readonly dots: readonly Dot[]
    readonly lines: readonly Line[]
  }

  export const MODE_FRAMES: Readonly<Record<ModeKey, (size: number, t: number, opts: ModeOpts) => OrbFrame>>
  export function resolvePreset(state: OrbState, size: 64 | 20): { readonly mode: ModeKey; readonly speed: number; readonly opts: ModeOpts }
}
