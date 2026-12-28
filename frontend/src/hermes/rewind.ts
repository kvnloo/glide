// Rewind and branch targets on the shared gateway: a `session.mutate` rewind payload names a human
// user turn of the snapshot its CAS tuple came from (`/undo [N]` and `/retry` the newest ones, the
// /rewind sheet any of them), and a branch's `through_message_id` the stored row before one. Ported
// from Hermes' ui-tui/src/app/slash/canonicalSessionCommands.ts (lastTurnRewind, retryTurnRewind,
// retryText); `/undo N` counts as the CLI's undo_last does.
import type { TranscriptMessage } from '@hermes/shared/gateway-events'
import * as z from 'zod/mini'

import { steerText } from '../transcript/messages.js'
import type { AdaptedSnapshot } from '../wire/rpc.js'

/** The snapshot rows a rewind target is read from. */
type Rows = Partial<Pick<AdaptedSnapshot, 'messages' | 'stored_messages'>>

/** A row a rewind can name: the store's id is a safe integer. */
type UserTurn = TranscriptMessage & { row_id: number }

/** How the rows Hermes writes as the user begin (session_rules/turns.py `_is_synthetic_compression_user_turn`). */
const WRITTEN = [
  '[CONTEXT COMPACTION — REFERENCE ONLY] Earlier turns were compacted into the summary below.',
  '[CONTEXT SUMMARY]:',
  'Continue from the compressed conversation context above. This marker exists because',
  '[IMPORTANT: Background process '
]
/** What a prompt kept in front of a compaction's summary is parted from it by. */
const MERGED = '[END OF PRIOR CONTEXT — COMPACTION SUMMARY BELOW]'

/** Whether Hermes wrote user row `text`, by how it begins: a prompt that only quotes a marker is the user's. */
function isWritten(text: string): boolean {
  const at = text.indexOf(MERGED)
  const head = (at < 0 ? text : text.slice(at + MERGED.length)).trimStart()

  return WRITTEN.some(prefix => head.startsWith(prefix))
}

/** A human-authored user turn: no display-only kind but a typed /steer, a store id, and not a row Hermes wrote as the user. */
function isUserTurn(row: TranscriptMessage): row is UserTurn {
  if (row.role !== 'user' || (row.display_kind && row.display_kind !== 'steer') || !Number.isSafeInteger(row.row_id) || row.content == null) {
    return false
  }

  const { media, text } = partsOf(row.content)

  return (Boolean(text.trim()) || media) && !isWritten(text)
}

/** The live rows: the stored ones win over a display projection, and one a compression archived is no target. */
const rowsOf = (snapshot: Rows): readonly TranscriptMessage[] =>
  (snapshot.stored_messages ?? snapshot.messages ?? []).filter(row => !('archived' in row && row['archived']))

/** The snapshot's human user turns, oldest first: the prompts a rewind or a branch can name. */
export const userTurns = (snapshot: Rows): UserTurn[] => rowsOf(snapshot).filter(isUserTurn)

/** The user turn stored as row `rowId` in this snapshot, if it still is one. */
export const userTurn = (snapshot: Rows, rowId: number): UserTurn | undefined => userTurns(snapshot).find(t => t.row_id === rowId)

/**
 * `/undo N`'s payload: rewind to before the `n`th newest user turn, clamped to the oldest one, as
 * the CLI's undo_last counts. Null when there is no user turn.
 */
export const undoRewind =
  (n: number) =>
  (snapshot: Rows): { target_message_id: number } | null => {
    const turns = userTurns(snapshot)
    const target = turns.at(-Math.min(Math.max(1, n), turns.length))

    return target ? { target_message_id: target.row_id } : null
  }

/** The rewind payload for the newest user turn; null when there is none. */
export const lastTurnRewind = undoRewind(1)

/**
 * The newest stored row before row `rowId`: where a branch that leaves that turn and what follows
 * out ends (the branch payload's `through_message_id`). Null when the turn opens the session, so a
 * branch would copy nothing.
 */
export function rowBefore(snapshot: Rows, rowId: number): number | null {
  return newest(rowIds(snapshot).filter(id => id < rowId))
}

/** The newest stored row: while it is the same, a rewind removes what the sheet showed and nothing more. */
export const lastRow = (snapshot: Rows): number | null => newest(rowIds(snapshot))

const rowIds = (snapshot: Rows): number[] =>
  rowsOf(snapshot)
    .map(row => row.row_id)
    .filter((id): id is number => Number.isSafeInteger(id))

const newest = (ids: readonly number[]): number | null => ids.reduce<number | null>((top, id) => (top === null || id > top ? id : top), null)

/** A text part as a content list carries it: its type and its text, and nothing else. */
const textPart = z.strictObject({ type: z.enum(['input_text', 'output_text', 'text']), text: z.string() })

/** A stored row's text parts, joined, and whether it carried anything else (an image, a file, a shape this does not know). */
function partsOf(content: unknown): { text: string; media: boolean } {
  const parts: readonly unknown[] = typeof content === 'string' ? [content] : Array.isArray(content) ? content : [null]
  let text = ''
  let media = false

  for (const part of parts) {
    const textOf = typeof part === 'string' ? part : textPart.safeParse(part).data?.text

    if (textOf === undefined) {
      media = true
    } else {
      text += textOf
    }
  }

  return { media, text }
}

/** A prompt as the user wrote it: a steer without the marker Hermes stores around it; '' for no text. `media`: parts that do not come back as text. */
export function promptText(content: unknown): { text: string; media: boolean } {
  const { media, text } = partsOf(content)

  return { media, text: text.trim() ? (steerText(text) ?? text) : '' }
}

/** One prompt as the rewind sheet lists it. */
export interface PromptRow {
  /** The stored row: the rewind's target. */
  row: number
  text: string
  /** It carried parts that are not text (an image). */
  media: boolean
  /** A typed /steer, not a prompt of its own. */
  steer: boolean
  /** The last text Hermes answered it with, before the next prompt; '' for none. */
  reply: string
  /** How many prompts follow it: what a rewind to it removes besides it. */
  after: number
}

/** The snapshot's prompts, oldest first, each with its reply and the count of prompts after it. */
export function promptRows(snapshot: Rows): PromptRow[] {
  const out: PromptRow[] = []

  for (const row of rowsOf(snapshot)) {
    if (isUserTurn(row)) {
      out.push({ after: 0, reply: '', row: row.row_id, steer: row.display_kind === 'steer', ...promptText(row.content) })
    } else if (row.role === 'assistant' && !row.display_kind) {
      const last = out.at(-1)
      const said = partsOf(row.content).text.trim()

      if (last && said) {
        last.reply = said
      }
    }
  }

  return out.map((p, i) => ({ ...p, after: out.length - 1 - i }))
}

/** A turn's text to resend: '' when it has none, null when it carries media or unknown parts (no replay for those). */
export function retryText(content: unknown): string | null {
  const { media, text } = promptText(content)

  return media ? null : text
}

/** /retry's rewind payload, checked on the snapshot so a turn it cannot resend is never rewound. */
export function retryTurnRewind(snapshot: Rows): { target_message_id: number } | null {
  const target = userTurns(snapshot).at(-1)
  const text = target ? retryText(target.content) : ''

  if (text === null) {
    throw new Error('/retry: retry does not support media or unknown content parts')
  }

  return target && text ? { target_message_id: target.row_id } : null
}
