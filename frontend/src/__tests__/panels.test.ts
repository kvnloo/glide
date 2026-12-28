import type { Node } from '@stencil-hq/tern'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { settle, setup } from './appSetup.js'
import { given, must, topNodes } from './fakes.js'

vi.mock('@hermes/shared/prompt-history', () => ({ append: () => undefined, load: () => [] }))

beforeEach(() => {
  delete process.env['HERMES_TERN_LAUNCH']
})

type Pane = ReturnType<typeof setup>

const send = (pane: Pane, payload: unknown, { plugin = 'demo', sid = 's1' } = {}) => {
  pane.emit('event', { payload, session_id: sid, type: `plugin.${plugin}.glide.panel` })

  return settle()
}

const panels = (pane: Pane) => topNodes(pane.tern.region('dock')).filter(n => n.props['role'] === 'hermes.panel')
const all = (n: Node): Node[] => [n, ...n.children.flatMap(all)]

/** Clicks the node of the first panel that `pick` finds. */
async function click(pane: Pane, pick: (n: Node) => boolean) {
  const found = must(panels(pane).flatMap(all).find(pick), 'the node')
  void must(found.handlers?.onClick, 'its click')({ act: 'click', ev: 'action', id: 'x', raw: {}, sf: 'hermes' })
  await settle()
}

const button = (label: string) => (n: Node) => n.props['role'] === 'omp.btn' && n.props['title'] === label

describe('live panels', () => {
  it("shows a plugin's panel, changes it in place, and takes it away", async () => {
    const pane = setup()
    await send(pane, { id: 'run', rows: [{ state: 'running', text: 'Header' }, { state: 'done', text: 'Footer' }], title: 'Fixing' })
    await send(pane, { id: 'other', title: 'Second' })

    expect(pane.dockText()).toContain('Fixing')
    expect(pane.dockText()).toContain('1 of 2 done')

    await send(pane, { body: 'Look **now**', id: 'run', title: 'Fixed' })
    expect(panels(pane).map(p => all(p).find(n => n.props['role'] === 'hermes.panel.title')?.props['text'])).toEqual(['Fixed', 'Second'])

    await send(pane, { id: 'run' })
    await send(pane, { id: 'other', title: '' })
    expect(panels(pane)).toEqual([])
  })

  it('draws nothing for a panel of another session, or one it cannot read', async () => {
    const pane = setup()
    await send(pane, { id: 'a', title: 'Not here' }, { sid: 's2' })
    await send(pane, { title: 'no id' })
    await send(pane, 'nonsense')
    expect(panels(pane)).toEqual([])

    // One bad line or button does not take the panel with it.
    await send(pane, { actions: [{ label: 'x', url: 'javascript:alert(1)' }, { call: '../other', label: 'y' }, { label: 'Say', say: 'hi' }], id: 'a', rows: [7, { text: 'ok' }], title: 'Here' })
    expect(panels(pane).flatMap(all).filter(n => n.props['role'] === 'omp.btn').map(n => n.props['title'])).toEqual(['Say'])
    expect(JSON.stringify(panels(pane))).toContain('"ok"')
    expect(pane.dockText()).not.toContain('of 1 done')
  })

  it("a button calls the sending plugin's own method once at a time, in this session, and says when it fails", async () => {
    let fail: (error: Error) => void = () => undefined
    const pane = setup({ 'plugin.demo.keep': () => new Promise((_, reject) => (fail = reject)) })
    await send(pane, { actions: [{ call: 'keep', label: 'Keep', params: { n: 2, session_id: 'forged' } }], id: 'a', title: 'Ready?' })

    await click(pane, button('Keep'))
    await click(pane, button('Keep'))
    expect(pane.sent('plugin.demo.keep')).toEqual([{ n: 2, session_id: 's1' }])

    fail(new Error('too late'))
    await vi.waitFor(() => expect(pane.app.transcript.entries.at(-1)).toMatchObject({ text: expect.stringContaining('Keep: too late'), tone: 'error' }))
    await settle()
    await click(pane, button('Keep'))
    expect(pane.sent('plugin.demo.keep')).toHaveLength(2)
  })

  it('a button can put words in the composer', async () => {
    const pane = setup()
    await send(pane, { actions: [{ label: 'Close, but…', say: 'close, but ' }], id: 'a', title: 'Now testing' })
    await click(pane, button('Close, but…'))

    expect(pane.app.stores.composer.text).toBe('close, but ')
  })

  it('a closed panel stays closed through updates, until the plugin starts it anew', async () => {
    const pane = setup()
    await send(pane, { id: 'a', title: 'One' })
    await click(pane, n => n.props['role'] === 'hermes.panel.close')
    await send(pane, { id: 'a', title: 'One more' })
    expect(panels(pane)).toEqual([])

    await send(pane, { id: 'a' })
    await send(pane, { id: 'a', title: 'Again' })
    expect(panels(pane)).toHaveLength(1)
  })

  it('shows three at most, and when more is listed than fits, what still needs eyes', async () => {
    const pane = setup()

    for (const id of ['1', '2', '3', '4']) {
      await send(pane, { id, title: `P${id}` })
    }

    expect(pane.dockText()).not.toContain('P1')
    expect(panels(pane)).toHaveLength(3)

    const rows = Array.from({ length: 20 }, (_, i) => ({ state: i === 17 ? 'failed' : 'done', text: `r${i}` }))
    await send(pane, { id: '4', rows, title: 'Many' })
    const list = panels(pane).flatMap(all).find(n => n.kind === 'checklist')
    expect(JSON.stringify(list?.props['phases'])).toContain('r17')
    expect(pane.dockText()).toContain('+14 more')
  })

  it("another session shows none of the last one's panels", async () => {
    const pane = setup()
    await send(pane, { id: 'a', title: 'Old' })
    given.session(pane.app, 's2')
    pane.app.stores.panels.adopt()

    expect(pane.app.stores.panels.shown()).toEqual([])
  })

  it("ignores a stale button call that settles after leaving and returning to the same session", async () => {
    const pending: Array<ReturnType<typeof Promise.withResolvers<unknown>>> = []
    const pane = setup({
      "plugin.demo.keep": () => {
        const d = Promise.withResolvers<unknown>()
        pending.push(d)
        return d.promise
      }
    })
    await send(pane, { actions: [{ call: "keep", label: "Keep" }], id: "a", title: "Ready?" })
    await click(pane, button("Keep"))
    expect(pending).toHaveLength(1)

    // Leave s1 and return to s1
    given.session(pane.app, "s2")
    pane.app.stores.panels.adopt()
    given.session(pane.app, "s1")
    pane.app.stores.panels.adopt()

    await send(pane, { actions: [{ call: "keep", label: "Keep" }], id: "a", title: "Ready again" })
    await click(pane, button("Keep"))
    expect(pending).toHaveLength(2)

    // First call fails late: must not post an error or clear busy for the active second call
    must(pending[0]).reject(new Error("stale failure"))
    await settle()
    expect(pane.app.transcript.entries.filter(e => e.kind === "notice" && e.text.includes("stale failure"))).toEqual([])
    expect(pane.app.stores.panels.busy("demo/a")).toBe(true)

    must(pending[1]).resolve({})
    await settle()
    expect(pane.app.stores.panels.busy("demo/a")).toBe(false)
  })

  it("shows a plugin's card as its own line", async () => {
    const pane = setup()
    pane.emit('event', { payload: { card_id: 'share-1', plugin_id: 'demo', text: 'Shared.' }, session_id: 's1', type: 'plugin.card' })
    await settle()

    expect(pane.app.transcript.entries.at(-1)).toMatchObject({ kind: 'notice', text: 'Shared.' })
  })
})
