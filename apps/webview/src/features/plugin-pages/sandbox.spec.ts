// @vitest-environment jsdom
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PageRequest, PageResponse } from '@dsh-vscode/webview-protocol'
import { runPage, type PageNotice, type PageSender, type PageStatus } from './sandbox.js'

type PageCall = Extract<PageRequest, { type: 'plugin.page.call' }>['payload']['call']
class FakePort {
  onmessage: ((event: { data: unknown }) => void) | undefined
  readonly postMessage = vi.fn()
  readonly close = vi.fn()
}
class FakeChannel {
  readonly port1 = new FakePort()
  readonly port2 = new FakePort()
  constructor() {
    channels.push(this)
  }
}
let channels: FakeChannel[] = []
let signals: AbortController[] = []
const entry = { moduleName: '@fixture/board', title: 'Board', ref: 'fixture-entry' }
const list = (operations: string[], jsonItems: unknown[] = []) =>
  ({ kind: 'data', json: JSON.stringify({ items: jsonItems, operations }) }) as const
const write = (): Extract<PageCall, { method: 'collection.write' }> => ({
  method: 'collection.write',
  namespace: 'items',
  change: { operation: 'update', id: 'a', fields: { title: 'edited' } },
  operationId: randomUUID(),
})

interface Harness {
  readonly calls: PageCall[]
  readonly replies: Array<PageResponse | Promise<PageResponse>>
  readonly send: ReturnType<typeof vi.fn<PageSender>>
  readonly port: FakePort
  readonly port2: FakePort
  readonly frame: HTMLIFrameElement
  readonly notice: ReturnType<typeof vi.fn<(value: PageNotice | undefined) => void>>
  readonly status: ReturnType<typeof vi.fn<(value: PageStatus) => void>>
  readonly dismiss: ReturnType<typeof vi.fn<() => void>>
  readonly signal: AbortController
  seq: number
}

async function openPage(responses: PageResponse[] = []): Promise<Harness> {
  const calls: PageCall[] = [],
    replies: Array<PageResponse | Promise<PageResponse>> = [...responses],
    notice = vi.fn<(value: PageNotice | undefined) => void>(),
    status = vi.fn<(value: PageStatus) => void>(),
    dismiss = vi.fn<() => void>()
  let appended: HTMLIFrameElement | undefined
  const send = vi.fn<PageSender>(async (request) => {
    if (request.type === 'plugin.page.source') return { kind: 'source', source: 'fixture-plugin()' }
    if (request.type === 'plugin.page.close') return { kind: 'closed' }
    if (request.type === 'plugin.page.call') {
      calls.push(request.payload.call)
      return replies.shift() ?? { kind: 'unavailable' }
    }
    throw new Error('Unexpected page request')
  })
  const signal = new AbortController()
  signals.push(signal)
  const container = { append: (frame: HTMLIFrameElement) => (appended = frame) } as unknown as HTMLElement
  const page = runPage(entry, 'en', send, signal.signal, {
    container,
    view: 'fixture-view',
    status,
    notice,
    dismiss,
  })
  await vi.waitFor(() => expect(appended).toBeDefined())
  const frame = appended!
  frame.onload?.(new Event('load'))
  const channel = channels.at(-1)!
  channel.port1.onmessage?.({ data: { kind: 'ready' } })
  await expect(page).resolves.toEqual(entry)
  return {
    calls,
    replies,
    send,
    port: channel.port1,
    port2: channel.port2,
    frame,
    notice,
    status,
    dismiss,
    signal,
    seq: 0,
  }
}
function dispatch(page: Harness, call: PageCall, seq = ++page.seq): void {
  page.port.onmessage?.({ data: { kind: 'call', seq, call } })
}
async function reply(page: Harness, value: unknown): Promise<void> {
  await vi.waitFor(() => expect(page.port.postMessage).toHaveBeenLastCalledWith(value))
}

beforeEach(() => {
  channels = []
  signals = []
  const digest = vi.fn(() => Promise.resolve(new Uint8Array(32).buffer))
  vi.stubGlobal('crypto', { subtle: { digest }, randomUUID })
  vi.stubGlobal('MessageChannel', FakeChannel)
  vi.stubGlobal('__DSH_PLUGIN_BOOTSTRAP__', 'fixture-bootstrap()')
  const nonce = document.createElement('script')
  nonce.setAttribute('nonce', 'fixtureNonce0123456789')
  document.head.append(nonce)
})
afterEach(() => {
  for (const signal of signals) signal.abort()
  document.head.replaceChildren()
  vi.unstubAllGlobals()
})

describe('sandboxed plugin page transport', () => {
  it('reports typed write outcomes without blocking the page and requires a fresh list after expiry', async () => {
    const page = await openPage([list(['update'])])
    dispatch(page, { method: 'collection.list', namespace: 'items' })
    await reply(page, { seq: 1, json: list(['update']).json })
    page.notice.mockClear()

    for (const code of ['validation', 'conflict', 'outcome-unknown'] as const) {
      page.replies.push({ kind: 'error', code })
      const seq = ++page.seq
      dispatch(page, write(), seq)
      await reply(page, { seq, error: code })
      expect(page.notice).toHaveBeenLastCalledWith(code)
    }
    page.replies.push({ kind: 'error', code: 'expired' })
    const expiredSeq = ++page.seq
    dispatch(page, write(), expiredSeq)
    await reply(page, { seq: expiredSeq, error: 'expired' })
    expect(page.notice).toHaveBeenLastCalledWith('expired')
    const dispatched = page.calls.length
    const deniedSeq = ++page.seq
    dispatch(page, write(), deniedSeq)
    await reply(page, { seq: deniedSeq })
    expect(page.calls).toHaveLength(dispatched)
    expect(page.calls.some((call) => call === write())).toBe(false)

    page.replies.push(list(['update']))
    const relistSeq = ++page.seq
    dispatch(page, { method: 'collection.list', namespace: 'items' }, relistSeq)
    await reply(page, { seq: relistSeq, json: list(['update']).json })
    const notices = page.notice.mock.calls.length
    page.replies.push({ kind: 'error', code: 'declined' })
    const declinedSeq = ++page.seq
    dispatch(page, write(), declinedSeq)
    await reply(page, { seq: declinedSeq, error: 'declined' })
    expect(page.notice).toHaveBeenCalledTimes(notices)
    page.replies.push({ kind: 'data', json: JSON.stringify({ value: { id: 'a', title: 'saved' } }) })
    const savedSeq = ++page.seq
    dispatch(page, write(), savedSeq)
    await reply(page, { seq: savedSeq, json: JSON.stringify({ value: { id: 'a', title: 'saved' } }) })
    page.replies.push({ kind: 'error', code: 'unavailable' })
    const unavailableSeq = ++page.seq
    dispatch(page, write(), unavailableSeq)
    await reply(page, { seq: unavailableSeq, error: 'unavailable' })
    expect(page.notice).toHaveBeenLastCalledWith('limited')
    expect(page.status).toHaveBeenCalledExactlyOnceWith('ready')
    expect(page.frame.hidden).toBe(false)
    expect(page.dismiss).not.toHaveBeenCalled()
  })

  it('serializes collection writes, rejects wrong namespaces and restores idle state after the reply', async () => {
    const page = await openPage([list(['update'])])
    dispatch(page, { method: 'collection.list', namespace: 'items' })
    await reply(page, { seq: 1, json: list(['update']).json })
    page.notice.mockClear()
    dispatch(page, { ...write(), namespace: 'other' })
    await reply(page, { seq: 2 })
    expect(page.notice).toHaveBeenLastCalledWith('limited')
    expect(page.calls).toHaveLength(1)

    let finish!: (result: PageResponse) => void
    page.replies.push(new Promise((resolve) => (finish = resolve)))
    dispatch(page, write())
    await vi.waitFor(() => expect(page.calls).toHaveLength(2))
    page.notice.mockClear()
    dispatch(page, { method: 'collection.list', namespace: 'items', purpose: 'refresh' })
    await reply(page, { seq: 4, error: 'unavailable' })
    dispatch(page, { method: 'GET', path: '/api/demo/items/state' })
    await reply(page, { seq: 5 })
    expect(page.notice).toHaveBeenLastCalledWith('limited')
    expect(page.calls).toHaveLength(2)
    const saved = JSON.stringify({ value: { id: 'a' } })
    finish({ kind: 'data', json: saved })
    await reply(page, { seq: 3, json: saved })
    page.replies.push(list(['update']))
    dispatch(page, { method: 'collection.list', namespace: 'items', purpose: 'refresh' })
    await reply(page, { seq: 6, json: list(['update']).json })
    expect(page.calls).toHaveLength(3)
  })

  it('keeps typed background refresh failures out of the foreground notice and allows recovery', async () => {
    const page = await openPage([list(['update'])])
    dispatch(page, { method: 'collection.list', namespace: 'items' })
    await reply(page, { seq: 1, json: list(['update']).json })
    page.notice.mockClear()
    page.replies.push({ kind: 'error', code: 'expired' })
    dispatch(page, { method: 'collection.list', namespace: 'items', purpose: 'refresh' })
    await reply(page, { seq: 2, error: 'unavailable' })
    expect(page.notice).not.toHaveBeenCalled()
    page.replies.push({ kind: 'error', code: 'conflict' })
    dispatch(page, { method: 'collection.list', namespace: 'items', purpose: 'refresh' })
    await reply(page, { seq: 3, error: 'conflict' })
    expect(page.notice).not.toHaveBeenCalled()
    const saved = JSON.stringify({ value: { id: 'a' } })
    page.replies.push({ kind: 'data', json: saved })
    dispatch(page, write())
    await reply(page, { seq: 4, json: saved })
    expect(page.calls).toHaveLength(4)
  })

  it('locks writes after API or empty-list reads and only reads back the typed refusal', async () => {
    const get = { method: 'GET', path: '/api/demo/items/state' } as const
    const first = await openPage([{ kind: 'data', json: '{}' }])
    dispatch(first, get)
    await reply(first, { seq: 1, json: '{}' })
    expect(first.notice).toHaveBeenCalledExactlyOnceWith('readonly')
    dispatch(first, write())
    await reply(first, { seq: 2 })
    expect(first.notice).toHaveBeenCalledExactlyOnceWith('readonly')
    expect(first.calls).toHaveLength(1)

    const second = await openPage([list([])])
    dispatch(second, { method: 'collection.list', namespace: 'items' })
    await reply(second, { seq: 1, json: list([]).json })
    expect(second.notice).toHaveBeenLastCalledWith('readonly')
    dispatch(second, write())
    await reply(second, { seq: 2 })
    expect(second.calls).toHaveLength(1)
    expect(second.status).toHaveBeenCalledExactlyOnceWith('ready')
  })

  it('fails closed on an out-of-order call and releases the frame, channel and host view', async () => {
    const page = await openPage()
    const remove = vi.spyOn(page.frame, 'remove')
    dispatch(page, { method: 'GET', path: '/api/demo/items/state' }, 2)
    await vi.waitFor(() => expect(page.status).toHaveBeenCalledWith('failed'))
    expect(page.signal.signal.aborted).toBe(false)
    expect(remove).toHaveBeenCalledOnce()
    expect(page.port.close).toHaveBeenCalledOnce()
    expect(page.port2.close).toHaveBeenCalledOnce()
    expect(page.calls).toHaveLength(0)
    await vi.waitFor(() =>
      expect(page.send).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'plugin.page.close', payload: { view: 'fixture-view' } }),
      ),
    )
  })
})
