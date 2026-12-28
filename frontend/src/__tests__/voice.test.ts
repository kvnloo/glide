// Talking to Hermes through the pane: the record key in, voice.* events in, and what the composer
// shows and the gateway is asked for.
import { Node } from '@stencil-hq/tern'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { App } from '../app/chat.js'
import { liveSessionId } from '../core/ids.js'
import { recordKey } from '../voice/recordKey.js'

import { busy, settle, setup } from './appSetup.js'
import { given, key, topNodes } from './fakes.js'

vi.mock('@hermes/shared/prompt-history', () => ({ append: () => undefined, load: () => [] }))

beforeEach(() => {
  delete process.env['HERMES_TERN_LAUNCH']
})

const RECORD = key('b', { ctrl: true })

/** `n` and every node under it. */
const all = (n: Node): Node[] => [n, ...n.children.flatMap(c => (c instanceof Node ? all(c) : []))]

/** The app with voice on, whose gateway opens the microphone as asked, and says it transcribes before it answers a stop. */
function talking(replies: Parameters<typeof setup>[0] = {}) {
  let recording = false
  let transcribing = false
  const pane = setup({
    'voice.record': p => {
      if (p['action'] === 'start' && transcribing) {
        return { status: 'busy' }
      }

      const was = recording
      recording = p['action'] === 'start'

      if (was && !recording) {
        transcribing = true
        pane.emit('event', { payload: { state: 'transcribing' }, session_id: p['session_id'], type: 'voice.status' })
      }

      return { status: recording ? 'recording' : 'stopped' }
    },
    ...replies
  })

  /** A voice event of the shown session, or of `sid`. */
  const hear = async (type: string, payload: Record<string, unknown>, sid = 's1') => {
    transcribing &&= payload['state'] !== 'idle'
    pane.emit('event', { payload, session_id: sid, type })
    await settle()
  }

  /** The dim text the composer draws after the draft. */
  const ghost = () =>
    topNodes(pane.tern.region('dock'))
      .flatMap(all)
      .map(n => n.props['ghost'])
      .find(g => typeof g === 'string' && g)

  const actions = () => pane.sent('voice.record').map(p => p['action'])
  const prompts = () => pane.sent('prompt.submit').map(p => p['text'])
  const said = () => JSON.stringify(pane.app.stores.transcript.entries)

  return { ...pane, actions, ghost, hear, prompts, said }
}

describe('a recording', () => {
  it('shows the words after the draft as they come, then sends both as one prompt, once', async () => {
    const p = talking()
    await p.type('look at')
    await p.press(RECORD)
    expect(p.dockText()).toContain('Listening')

    await p.hear('voice.partial', { text: 'the fail' })
    await p.hear('voice.partial', { text: 'the failing test' })
    await vi.waitFor(() => expect(p.ghost()).toBe(' the failing test'))
    expect(p.app.stores.composer.text).toBe('look at')

    await p.press(RECORD)
    expect(p.actions()).toEqual(['start', 'stop'])
    expect(p.dockText()).toContain('Transcribing')

    await p.hear('voice.transcript', { text: 'the failing test.' })
    await p.hear('voice.transcript', { text: 'the failing test.' })
    await p.hear('voice.status', { state: 'idle' })
    expect(p.sent('prompt.submit')).toEqual([expect.objectContaining({ text: 'look at the failing test.', voice_turn: true })])
    expect(p.app.stores.composer.text).toBe('')
    await vi.waitFor(() => expect(p.dockText()).not.toMatch(/Listening|Transcribing/))
  })

  it('leaves the draft as typed when it is dropped, whatever Hermes still sends', async () => {
    const p = talking()
    await p.type('half a thought')
    await p.press(RECORD)
    await p.hear('voice.partial', { text: 'never mind' })
    await p.press(key('escape'))
    expect(p.actions()).toEqual(['start', 'stop'])

    await p.hear('voice.status', { state: 'transcribing' })
    await p.hear('voice.transcript', { text: 'never mind' })
    await p.hear('voice.status', { state: 'idle' })
    expect(p.app.stores.composer.text).toBe('half a thought')
    expect(p.ghost()).toBeUndefined()
    expect(p.prompts()).toEqual([])
  })

  it('leaves the draft as typed when nothing was heard', async () => {
    const p = talking()
    await p.type('typed')
    await p.press(RECORD)
    await p.hear('voice.status', { state: 'transcribing' })
    await p.hear('voice.status', { state: 'idle' })
    expect(p.app.stores.composer.text).toBe('typed')
    expect(p.app.stores.voice.phase).toBeUndefined()
    expect(p.prompts()).toEqual([])
  })

  it('closes a microphone that opens after the user took the press back', async () => {
    const opening = Promise.withResolvers<unknown>()
    const p = talking({ 'voice.record': r => (r['action'] === 'stop' ? { status: 'stopped' } : opening.promise) })
    p.app.stores.voice.toggle()
    p.app.stores.voice.toggle()
    await p.hear('voice.status', { state: 'listening' })
    expect(p.app.stores.voice.phase).toBeUndefined()
    expect(p.actions()).toEqual(['start'])

    opening.resolve({ status: 'recording' })
    await vi.waitFor(() => expect(p.actions()).toEqual(['start', 'stop']))
  })

  it('never asks for a stop before Hermes opened the microphone: leaving the session, quitting, turning voice off', async () => {
    const ways: ((app: App) => unknown)[] = [
      app => app.stores.life.newSession(),
      app => app.quit(),
      app => app.stores.voice.command('off')
    ]

    for (const go of ways) {
      const opening = Promise.withResolvers<unknown>()
      const p = talking({
        'session.create': () => ({ session_id: 's2', subscription_id: 'sub2' }),
        'voice.record': r => (r['action'] === 'stop' ? { status: 'stopped' } : opening.promise)
      })
      await p.press(RECORD)
      void go(p.app)
      await settle()
      expect(p.actions()).toEqual(['start'])
      expect(p.sent('slash.exec')).toEqual([])

      opening.resolve({ status: 'recording' })
      await vi.waitFor(() => expect(p.sent('voice.record').at(-1)).toEqual({ action: 'stop', session_id: 's1' }))
    }
  })

  it('opens no second recording, in any session, until Hermes is done with a dropped one', async () => {
    const p = talking({ 'session.create': () => ({ session_id: 's2', subscription_id: 'sub2' }) })
    await p.press(RECORD)
    await p.press(key('escape'))
    await p.press(RECORD)
    expect(p.said()).toContain('Still finishing the last recording')
    expect(p.app.stores.voice.phase).toBeUndefined()

    await p.press(RECORD)
    expect(p.said()).toContain('Still transcribing')
    expect(p.app.stores.voice.phase).toBeUndefined()
    await p.hear('voice.transcript', { text: 'never mind' }, 's1')
    expect(p.prompts()).toEqual([])

    await p.app.stores.life.newSession()
    await p.press(RECORD)
    expect(p.app.stores.voice.phase).toBeUndefined()

    await p.hear('voice.status', { state: 'idle' }, 's1')
    expect(p.prompts()).toEqual([])
    await p.press(RECORD)
    expect(p.sent('voice.record').at(-1)).toEqual({ action: 'start', session_id: 's2' })
    expect(p.app.stores.voice.phase).toBe('listening')
  })

  it('records again when the end of a dropped one was lost', async () => {
    let open = false
    const p = talking({
      // Done transcribing at once, and its idle never reaches the pane.
      'voice.record': r => {
        if (r['action'] === 'stop' && open) {
          p.emit('event', { payload: { state: 'transcribing' }, session_id: 's1', type: 'voice.status' })
        }

        open = r['action'] === 'start'

        return { status: open ? 'recording' : 'stopped' }
      }
    })
    await p.press(RECORD)
    await p.press(key('escape'))
    await p.press(RECORD)
    expect(p.said()).toContain('Still finishing the last recording')
    await p.press(RECORD)
    expect(p.app.stores.voice.phase).toBe('listening')
  })

  it("keeps listening, and takes none of its words, when the last recording's end comes late", async () => {
    const opening = Promise.withResolvers<unknown>()
    const p = talking({ 'voice.record': r => (r['action'] === 'stop' ? { status: 'stopped' } : opening.promise) })
    await p.press(RECORD)
    await p.hear('voice.transcript', { text: 'the last one' })
    expect(p.prompts()).toEqual([])

    opening.resolve({ status: 'recording' })
    await vi.waitFor(() => expect(p.app.stores.voice.phase).toBe('listening'))
    await p.hear('voice.status', { state: 'idle' })
    expect(p.app.stores.voice.phase).toBe('listening')
    await p.press(RECORD)
    expect(p.actions()).toEqual(['start', 'stop'])
  })

  it('takes words without a recording only from an interruption', async () => {
    const p = talking()
    await p.hear('voice.transcript', { text: 'from another pane' })
    expect(p.prompts()).toEqual([])

    await p.hear('voice.interrupted', {})
    await p.hear('voice.transcript', { text: 'wait, the other file' })
    await p.hear('voice.transcript', { text: 'wait, the other file' })
    expect(p.prompts()).toEqual(['wait, the other file'])
  })

  it('drops the recording as a session switch begins: its words are not the next session’s', async () => {
    const creating = Promise.withResolvers<unknown>()
    const p = talking({ 'session.create': () => creating.promise })
    await p.press(RECORD)
    const switched = p.app.stores.life.newSession()
    await settle()
    await p.hear('voice.transcript', { text: 'for the old one' })
    await p.hear('voice.status', { state: 'idle' })
    // Nor what an interruption hears, or a new recording would.
    await p.hear('voice.interrupted', {})
    await p.hear('voice.transcript', { text: 'this neither' })
    await p.press(RECORD)

    creating.resolve({ session_id: 's2', subscription_id: 'sub2' })
    await switched
    await settle()
    expect(p.actions()).toEqual(['start', 'stop'])
    expect(p.prompts()).toEqual([])
    expect(p.app.stores.composer.text).toBe('')
  })

  it('sends the stop again once the gateway is back, and records again after it', async () => {
    let online = true
    const p = talking({
      'session.resume': () => ({ session_id: 's1', subscription_id: 'sub1' }),
      'voice.record': r => {
        if (!online) {
          throw new Error('gateway not connected')
        }

        return { status: r['action'] === 'stop' ? 'stopped' : 'recording' }
      }
    })
    await p.press(RECORD)
    online = false
    await p.press(key('escape'))
    p.emit('exit', 1)
    await settle()
    expect(p.actions()).toEqual(['start', 'stop'])

    online = true
    await p.app.stores.life.reload(liveSessionId('s1'))
    await settle()
    expect(p.actions()).toEqual(['start', 'stop', 'stop'])
    await p.press(RECORD)
    expect(p.actions()).toEqual(['start', 'stop', 'stop', 'start'])
  })

  it('never runs a command that was spoken', async () => {
    const p = talking()
    await p.press(RECORD)
    await p.hear('voice.transcript', { text: '!ls {!pwd}' })
    expect(p.prompts()).toEqual(['!ls {!pwd}'])
    expect(p.sent('shell.exec')).toEqual([])
  })

  it('takes a transcript alone for a prompt, whatever it starts with; after a typed command it is the argument', async () => {
    const p = talking()
    await p.press(RECORD)
    await p.hear('voice.transcript', { text: '/new is what I would type' })
    await p.hear('voice.status', { state: 'idle' })
    expect(p.prompts()).toEqual(['/new is what I would type'])

    given.busy(p.app.stores, busy)
    await p.type('/queue ')
    await p.press(RECORD)
    await p.hear('voice.transcript', { text: 'run the tests' })
    await vi.waitFor(() => expect(p.prompts()).toEqual(['/new is what I would type', 'run the tests']))
  })

  it('marks a prompt whose commands ran as spoken too', async () => {
    const p = talking({ 'shell.exec': () => ({ code: 0, stderr: '', stdout: 'main' }) })
    await p.type('on {!git branch}')
    await p.press(RECORD)
    await p.hear('voice.transcript', { text: 'fix the test' })
    await vi.waitFor(() => expect(p.sent('prompt.submit')).toEqual([expect.objectContaining({ text: 'on main fix the test', voice_turn: true })]))
  })

  it('waits behind a running turn, as a typed prompt does', async () => {
    const p = talking()
    given.busy(p.app.stores, busy)
    await p.press(RECORD)
    await p.hear('voice.transcript', { text: 'then run the tests' })
    expect(p.sent('prompt.submit')).toEqual([expect.objectContaining({ queued: true, text: 'then run the tests', voice_turn: true })])
  })

  it('ends voice on a stop phrase, which is no prompt', async () => {
    const p = talking()
    await p.type('draft')
    await p.press(RECORD)
    await p.hear('voice.transcript', { stop_phrase: true, text: 'stop' })
    await p.hear('voice.status', { state: 'idle' })
    expect(p.prompts()).toEqual([])
    expect(p.app.stores.composer.text).toBe('draft')
    expect(p.said()).toContain('Voice is off: you said stop')
  })

  it("ignores late or wrong-session partials when starting a new recording", async () => {
    const opening = Promise.withResolvers<unknown>()
    const p = talking({ "voice.record": r => (r["action"] === "stop" ? { status: "stopped" } : opening.promise) })
    await p.press(RECORD)
    await p.hear("voice.partial", { text: "from last recording" }, "s1")
    await p.hear("voice.partial", { text: "from another session" }, "s2")
    expect(p.app.stores.voice.partial).toBe("")
    expect(p.ghost()).toBeUndefined()

    opening.resolve({ status: "recording" })
    await vi.waitFor(() => expect(p.app.stores.voice.phase).toBe("listening"))
    await p.hear("voice.partial", { text: "other session" }, "s2")
    expect(p.app.stores.voice.partial).toBe("")
    await p.hear("voice.partial", { text: "this session" }, "s1")
    expect(p.app.stores.voice.partial).toBe("this session")

    await p.press(key("escape"))
    expect(p.app.stores.voice.partial).toBe("")
    await p.hear("voice.partial", { text: "after cancel" }, "s1")
    await p.hear("voice.status", { state: "idle" }, "s1")
    expect(p.app.stores.voice.partial).toBe("")
  })

  it("clears interrupted state across stop phrase, empty transcript, reconnect, and session switch", async () => {
    const p = talking({ "session.create": () => ({ session_id: "s2", subscription_id: "sub2" }) })

    // Stop phrase clears interrupted state
    await p.hear("voice.interrupted", {}, "s1")
    await p.hear("voice.transcript", { stop_phrase: true, text: "stop" }, "s1")
    await p.hear("voice.transcript", { text: "stale after stop" }, "s1")
    expect(p.prompts()).toEqual([])

    // Empty transcript consumes interrupted state
    await p.hear("voice.interrupted", {}, "s1")
    await p.hear("voice.transcript", { text: "   " }, "s1")
    await p.hear("voice.transcript", { text: "stale after blank" }, "s1")
    expect(p.prompts()).toEqual([])

    // Gateway disconnect clears interrupted state
    await p.hear("voice.interrupted", {}, "s1")
    p.app.stores.voice.lost()
    await p.hear("voice.transcript", { text: "stale after disconnect" }, "s1")
    expect(p.prompts()).toEqual([])

    // Session switch clears interrupted state so returning later does not deliver stale transcripts
    await p.hear("voice.interrupted", {}, "s1")
    await p.app.stores.life.newSession()
    given.session(p.app, "s1")
    p.app.stores.voice.adopted()
    await p.hear("voice.transcript", { text: "stale after switch back" }, "s1")
    expect(p.prompts()).toEqual([])
  })

  it("ignores another session's voice", async () => {
    const p = talking()
    await p.hear('voice.status', { state: 'listening' }, 'other')
    await p.hear('voice.partial', { text: 'elsewhere' }, 'other')
    await p.hear('voice.transcript', { text: 'elsewhere' }, 'other')
    expect(p.app.stores.voice.phase).toBeUndefined()
    expect(p.prompts()).toEqual([])
  })

  it('stops when the pane leaves its session', async () => {
    const p = talking({ 'session.create': () => ({ session_id: 's2', subscription_id: 'sub2' }) })
    await p.press(RECORD)
    await p.type('/new')
    await p.press(key('enter'))
    await vi.waitFor(() => expect(p.app.session.ref.live).toBe('s2'))
    expect(p.sent('voice.record')).toEqual([
      { action: 'start', session_id: 's1' },
      { action: 'stop', session_id: 's1' }
    ])
    expect(p.app.stores.voice.phase).toBeUndefined()
  })

  it('stops when the pane quits', async () => {
    const p = talking()
    await p.press(RECORD)
    p.app.quit()
    await vi.waitFor(() => expect(p.actions()).toEqual(['start', 'stop']))
  })

  it('says how to turn voice on, and what is missing when Hermes cannot record', async () => {
    const refuse = (code: number, message: string) => () => Promise.reject(Object.assign(new Error(message), { code }))
    const off = talking({ 'voice.record': refuse(4015, 'voice mode is off') })
    await off.press(RECORD)
    await vi.waitFor(() => expect(off.said()).toContain('Voice is off. /voice on turns it on.'))

    const broken = talking({
      'voice.record': refuse(5025, 'no audio'),
      'voice.toggle': () => ({ available: false, details: 'Audio capture: MISSING (no microphone)\nSTT provider: OK (local)' })
    })
    await broken.press(RECORD)
    await vi.waitFor(() => expect(broken.said()).toContain('Audio capture: MISSING (no microphone)'))
    expect(broken.said()).not.toContain('STT provider')
  })
})

describe('/voice', () => {
  /** A gateway that keeps the session's mode, as Hermes does. */
  function gateway(voice: Record<string, unknown> = {}) {
    let mode = 'off'

    return {
      'config.get': (p: Record<string, unknown>) => (p['key'] === 'voice' ? { value: mode } : p['key'] === 'full' ? { config: { voice } } : {}),
      'slash.exec': (p: Record<string, unknown>) => {
        mode = p['command'] === 'voice on' ? 'voice_only' : 'off'

        return { output: 'Voice messages…' }
      },
      'voice.toggle': () => ({ available: true, details: 'Audio capture: OK', enabled: false, tts: false })
    }
  }

  const reply = (text: string, status = 'complete') => ['message.complete', { status, text }] as const

  it('turns voice on with the configured key, and off again', async () => {
    const p = talking(gateway({ record_key: 'alt+r' }))
    await p.app.stores.voice.command('on')
    expect(p.said()).toContain('Voice is on. Alt+R starts and stops a recording.')

    await p.press(key('r', { alt: true }))
    expect(p.actions()).toEqual(['start'])

    await p.app.stores.voice.command('off')
    expect(p.actions()).toEqual(['start', 'stop'])
    expect(p.sent('slash.exec').map(r => r['command'])).toEqual(['voice on', 'voice off'])
  })

  it('reads finished replies aloud until told to stop', async () => {
    const p = talking(gateway())
    await p.app.stores.voice.command('on')
    await p.hear(...reply('silent'))
    await p.app.stores.voice.command('tts')
    await p.hear(...reply('Done.'))
    await p.hear(...reply('cut', 'interrupted'))
    await p.app.stores.voice.command('tts')
    await p.hear(...reply('silent again'))
    expect(p.sent('voice.tts')).toEqual([{ text: 'Done.' }, { stop: true }])
  })

  it('reads no reply that finishes during a recording', async () => {
    const opening = Promise.withResolvers<unknown>()
    const p = talking({ ...gateway(), 'voice.record': r => (r['action'] === 'stop' ? { status: 'stopped' } : opening.promise) })
    await p.app.stores.voice.command('on')
    await p.app.stores.voice.command('tts')
    await p.press(RECORD)
    await p.hear(...reply('while it opens'))
    opening.resolve({ status: 'recording' })
    await vi.waitFor(() => expect(p.app.stores.voice.phase).toBe('listening'))
    await p.hear(...reply('while it listens'))
    await p.hear('voice.status', { state: 'transcribing' })
    await p.hear(...reply('while it transcribes'))
    await p.hear('voice.status', { state: 'idle' })
    await p.hear(...reply('after'))
    expect(p.sent('voice.tts')).toEqual([{ text: 'after' }])
  })

  it("does not mutate or notify the new session when /voice off or /voice tts finishes after a switch", async () => {
    const settingOff = Promise.withResolvers<unknown>()
    const stoppingTts = Promise.withResolvers<unknown>()
    let nextSession = 2
    const base = gateway()
    const p = talking({
      ...base,
      "session.create": () => {
        const id = nextSession++
        return { session_id: `s${id}`, subscription_id: `sub${id}` }
      },
      "slash.exec": r => (r["command"] === "voice off" ? settingOff.promise : base["slash.exec"](r)),
      "voice.tts": r => (r["stop"] ? stoppingTts.promise : {})
    })

    await p.app.stores.voice.command("on")
    const offCmd = p.app.stores.voice.command("off")
    await settle()
    await p.app.stores.life.newSession()
    const beforeOff = p.app.stores.transcript.entries.length
    settingOff.resolve({ output: "off" })
    await offCmd
    expect(p.app.stores.transcript.entries.length).toBe(beforeOff)

    await p.app.stores.voice.command("on")
    await p.app.stores.voice.command("tts")
    const ttsCmd = p.app.stores.voice.command("tts")
    await settle()
    await p.app.stores.life.newSession()
    const beforeTts = p.app.stores.transcript.entries.length
    stoppingTts.resolve({})
    await ttsCmd
    expect(p.app.stores.transcript.entries.length).toBe(beforeTts)
  })

  it('ends voice when a stop phrase is typed: the pane waits for no turn', async () => {
    const p = talking({ 'prompt.submit': () => ({ voice_stopped: true }) })
    await p.type('stop')
    await p.press(key('enter'))
    await vi.waitFor(() => expect(p.said()).toContain('Voice is off: you said stop'))
    expect(p.app.stores.activity.busy).toBeFalsy()
  })
})

describe('recordKey', () => {
  it("reads Hermes' spellings, and keeps Ctrl+B for what the pane cannot give it", () => {
    expect(recordKey('Control + Space')).toMatchObject({ label: 'Ctrl+Space', name: 'space', with: ['ctrl'] })
    expect(recordKey('option+r').label).toBe('Alt+R')
    expect(recordKey('ctrl+ret')).toMatchObject({ label: 'Ctrl+Enter', name: 'enter', with: ['ctrl'] })

    // Interrupt, this pane's sidebar, no modifier, two modifiers, nothing.
    for (const raw of ['ctrl+c', 'alt+s', 'f5', 'ctrl+alt+r', undefined]) {
      expect(recordKey(raw).label).toBe('Ctrl+B')
    }
  })
})
