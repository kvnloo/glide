// The microphone's events: its state, the words so far, and what was said (voice/control.ts keeps them).

import type { Voice } from '../../voice/control.js'
import type { Handlers } from '../dispatch.js'

/** What the voice events reach of the app. */
export interface VoiceCx {
  readonly voice: Pick<Voice, 'onInterrupted' | 'onPartial' | 'onStatus' | 'onTranscript'>
}

export const voiceHandlers = {
  'voice.status': (ev, cx) => {
    if (ev.payload) {
      cx.voice.onStatus(ev.payload, ev.session_id)
    }

    return 'render'
  },

  'voice.partial': (ev, cx) => {
    if (ev.payload) {
      cx.voice.onPartial(ev.payload, ev.session_id)
    }

    return 'render'
  },

  'voice.interrupted': (ev, cx) => {
    cx.voice.onInterrupted(ev.session_id)

    return 'quiet'
  },

  'voice.transcript': (ev, cx) => {
    if (ev.payload) {
      cx.voice.onTranscript(ev.payload, ev.session_id)
    }

    return 'render'
  }
} satisfies Handlers<VoiceCx>
