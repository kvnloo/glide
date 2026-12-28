// The key that starts and stops a recording, from Hermes' `voice.record_key` (`ctrl+b`), read by the
// rules of Hermes' own TUI: one modifier and one key; anything else is Ctrl+B.

import { type KeyMatch, KEYS, matches } from '../draft/keys.js'

/** Hermes' default. */
export const DEFAULT_RECORD_KEY: KeyMatch = { label: 'Ctrl+B', name: 'b', with: ['ctrl'], without: ['alt', 'meta', 'shift'] }

const MODIFIERS = new Map<string, { label: string; mod: 'alt' | 'ctrl' | 'meta' }>([
  ...['ctrl', 'control'].map(n => [n, { label: 'Ctrl', mod: 'ctrl' }] as const),
  ...['alt', 'option', 'opt'].map(n => [n, { label: 'Alt', mod: 'alt' }] as const),
  ...['super', 'win', 'windows'].map(n => [n, { label: 'Cmd', mod: 'meta' }] as const)
])

const NAMED = new Map([
  ...['backspace', 'delete', 'enter', 'escape', 'space', 'tab'].map(n => [n, n] as const),
  ['bs', 'backspace'],
  ['del', 'delete'],
  ['ret', 'enter'],
  ['return', 'enter'],
  ['esc', 'escape'],
  ['spc', 'space']
])

/** Chords the TUI keeps from a recording key too: interrupt, quit, repaint, the clipboard. */
const RESERVED = new Set(['Ctrl+C', 'Ctrl+D', 'Ctrl+L', 'Ctrl+R', 'Cmd+C', 'Cmd+D', 'Cmd+L', 'Cmd+V', 'Alt+C', 'Alt+D', 'Alt+L'])

/** The key `raw` names; Ctrl+B for one that is malformed, reserved or a shortcut of this pane. */
export function recordKey(raw: unknown): KeyMatch {
  const [first = '', last = '', ...rest] = typeof raw === 'string' ? raw.toLowerCase().split('+').map(p => p.trim()) : []
  const modifier = MODIFIERS.get(first)
  const name = [...last].length === 1 ? last : NAMED.get(last)

  if (!modifier || !name || rest.length) {
    return DEFAULT_RECORD_KEY
  }

  const { mod } = modifier
  const label = `${modifier.label}+${name.charAt(0).toUpperCase()}${name.slice(1)}`
  const press = { alt: mod === 'alt', ctrl: mod === 'ctrl', meta: mod === 'meta', name, shift: false }

  if (RESERVED.has(label) || Object.values(KEYS).some(k => matches(press, k))) {
    return DEFAULT_RECORD_KEY
  }

  return { label, name, with: [mod], without: (['alt', 'ctrl', 'meta', 'shift'] as const).filter(m => m !== mod) }
}
