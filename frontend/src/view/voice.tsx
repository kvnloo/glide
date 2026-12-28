// A recording as the composer shows it: a word for its state on the bar, and the words heard so far
// after the draft, which stays as it was typed until they are sent.

import type { JSX } from '@stencil-hq/tern'

import type { Composer } from '../draft/composer.js'
import type { Voice, VoicePhase } from '../voice/control.js'

/** The recording's part of the composer. */
export interface VoiceLine {
  /** The recording's state in words; none without one. */
  readonly voice?: string | undefined
}

/** What the composer reads of the voice. */
export type VoiceSource = Pick<Voice, 'partial' | 'phase'> & { readonly key: Pick<Voice['key'], 'label'> }

const LABELS: Readonly<Record<VoicePhase, string>> = { listening: 'Listening', starting: 'Opening the microphone', transcribing: 'Transcribing' }

/** `spoken` after `draft`, a space between. */
export function afterDraft(draft: string, spoken: string): string {
  return draft && !/\s$/.test(draft) ? `${draft} ${spoken}` : `${draft}${spoken}`
}

/** The composer's fields while a recording runs; undefined without one. */
export function voiceLine(voice: VoiceSource | undefined, draft: Pick<Composer, 'cursor' | 'text'>): (VoiceLine & { ghost: string; placeholder: string }) | undefined {
  if (!voice?.phase) {
    return undefined
  }

  const { partial, phase } = voice
  const label = LABELS[phase]
  // The dim text is drawn at the caret: with the caret inside the draft, the words go beside the state.
  const atEnd = draft.cursor === draft.text.length

  return {
    ghost: partial && atEnd ? afterDraft(draft.text, partial).slice(draft.text.length) : '',
    placeholder: phase === 'listening' ? `Listening — ${voice.key.label} sends · Esc cancels` : `${label}…`,
    voice: partial && !atEnd ? `${label}: ${partial}` : label
  }
}

/** The state on the composer's bar. */
export function voiceNode(label: string | undefined): JSX.Element | null {
  return label ? <text key="voice" role="hermes.composer.voice" spans={[{ fx: 'shimmer', t: label }]} wrap="none" /> : null
}
