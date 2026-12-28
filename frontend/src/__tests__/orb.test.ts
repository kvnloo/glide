import type { TspEvent } from '@stencil-hq/tern'
import { MODE_FRAMES, resolvePreset } from 'thinking-orbs/engine'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { LIBRARY_STATE, Orb, ORB_ERROR_INK, ORB_ID, orbState, orbSvg } from '../chrome/orb.js'
import type { Block, TurnEnd } from '../model.js'

import { stub } from './fakes.js'

const working = { state: 'working' } as const
const turn = (blocks: unknown[], end: TurnEnd = { status: 'live' }) => ({ blocks: stub<Block[]>(blocks), end })
const tool = (kind: string) => ({ call: { outcome: { kind } }, id: 'c', kind: 'tool' })

describe('what the orb shows', () => {
  it('follows the newest step of a running turn; a tool still running wins over text beside it', () => {
    expect(orbState(working, turn([]))).toBe('working')
    expect(orbState(working, turn([{ kind: 'thinking' }]))).toBe('thinking')
    expect(orbState(working, turn([{ endedAt: 1, kind: 'thinking' }]))).toBe('working')
    expect(orbState(working, turn([tool('running'), { kind: 'text' }]))).toBe('working')
    expect(orbState(working, turn([tool('done'), { kind: 'text' }]))).toBe('composing')
  })

  it('does not read an older, ended turn as the work running now', () => {
    expect(orbState(working, turn([{ kind: 'text' }], { status: 'done' }))).toBe('working')
    expect(orbState(working, undefined)).toBe('working')
  })

  it('waits on an open question even while the turn runs, and rests when it ended', () => {
    expect(orbState({ kind: 'question', msg: 'Which?', state: 'blocked' }, turn([{ kind: 'text' }]))).toBe('waiting')
    expect(orbState({ msg: 'Failed', state: 'error' }, undefined)).toBe('error')
    expect(orbState({ state: 'done' }, turn([{ kind: 'text' }], { status: 'done' }))).toBe('idle')
  })
})

describe('the orb animation', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  function make(caps: Record<string, unknown> = { dark: true }) {
    const set = vi.fn()
    const surface = { blocked: false, closed: false, set }
    const blob = vi.fn((bytes: Uint8Array) => Buffer.from(bytes).toString())
    const orb = new Orb(stub({ blob, caps }), surface)

    return { blob, orb, set, surface }
  }

  it('steps only its own image, and skips a step while Tern is behind', () => {
    const { orb, set, surface } = make()

    orb.update('thinking')
    vi.advanceTimersByTime(67)
    expect(set.mock.calls).toEqual([[ORB_ID, { blob: orbSvg('thinking', 1 / 15, true) }]])

    surface.blocked = true
    vi.advanceTimersByTime(1000)
    expect(set).toHaveBeenCalledTimes(1)

    surface.closed = true
    vi.advanceTimersByTime(67)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('runs no timer at rest, hidden, or under Reduce Motion', () => {
    const { orb } = make()

    for (const state of ['idle', 'waiting', 'error'] as const) {
      orb.update(state)
      expect(vi.getTimerCount()).toBe(0)
    }

    orb.update('working')
    expect(vi.getTimerCount()).toBe(1)
    orb.onEvent(stub<TspEvent>({ ev: 'visible', visible: false }))
    expect(vi.getTimerCount()).toBe(0)
    orb.onEvent(stub<TspEvent>({ ev: 'visible', visible: true }))
    expect(vi.getTimerCount()).toBe(1)
    orb.onEvent(stub<TspEvent>({ ev: 'motion', reduce: true }))
    expect(vi.getTimerCount()).toBe(0)

    const still = make({ dark: true, reduceMotion: true })
    still.orb.update('working')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('draws the same image again until the state changes, and none for a state it reached hidden', () => {
    const { blob, orb } = make()

    orb.update('working')
    const drawn = orb.props()
    vi.advanceTimersByTime(67 * 5)
    expect(orb.props()).toBe(drawn)

    orb.onEvent(stub<TspEvent>({ ev: 'visible', visible: false }))
    const sent = blob.mock.calls.length
    orb.update('waiting')
    expect(orb.props()).toBe(drawn)
    expect(blob).toHaveBeenCalledTimes(sent)

    orb.onEvent(stub<TspEvent>({ ev: 'visible', visible: true }))
    expect(orb.props()).toMatchObject({ alt: 'Hermes: waiting', blob: orbSvg('waiting', 0, true) })
  })

  it('moves twice as far per step on the ultrafast tier, with no extra frames', () => {
    const { orb, set } = make()

    orb.update('composing', true)
    vi.advanceTimersByTime(67)
    expect(set.mock.calls).toEqual([[ORB_ID, { blob: orbSvg('composing', 2 / 15, true) }]])
  })

  it('sends no new images once a cycle is cached', () => {
    const { blob, orb } = make()

    orb.update('composing')
    vi.advanceTimersByTime(10_000)
    const cycle = blob.mock.calls.length
    vi.advanceTimersByTime(20_000)
    expect(blob).toHaveBeenCalledTimes(cycle)
    orb.dispose()
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('the orb drawing', () => {
  it("draws every dot and line of the library's frame, in monochrome ink", () => {
    for (const state of ['working', 'thinking', 'composing'] as const) {
      const preset = resolvePreset(LIBRARY_STATE[state], 64)
      const expected = MODE_FRAMES[preset.mode](64, 1.25 * preset.speed, preset.opts)
      const svg = orbSvg(state, 1.25, true)
      const fills = [...svg.matchAll(/fill="#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})"/g)]

      expect(fills).toHaveLength(expected.dots.length)
      expect(svg.match(/<line /g)?.length ?? 0).toBe(expected.lines.length)
      expect(fills.every(([, r, g, b]) => r === g && g === b)).toBe(true)
    }

    expect(orbSvg('idle', 0, true)).not.toBe(orbSvg('idle', 0, false))
  })

  it('tells the three still states apart', () => {
    const [idle, waiting, error] = (['idle', 'waiting', 'error'] as const).map(s => orbSvg(s, 0, true))

    expect(new Set([idle, waiting, error]).size).toBe(3)
    expect(error).toContain(ORB_ERROR_INK.dark)
    expect(orbSvg('error', 0, false)).toContain(ORB_ERROR_INK.light)
  })
})
