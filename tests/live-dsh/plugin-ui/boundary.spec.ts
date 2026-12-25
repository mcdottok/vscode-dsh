import { it, expect, vi, type Mock } from 'vitest'
import { SampleGate } from './fixture.js'
import { bundlePath, readBounded, version } from './runtime.js'

it('projects just the exact release single-package resource from the baseline', () => {
  const id = '@fixture/page'
  const row = {
    id,
    rev: '0123456789ab',
    url: 'plugins/??@fixture/page/client.js&rev=0123456789ab',
    config: { hidden: 'never forward' },
  }
  const baseline = (entries: unknown[], release = version): unknown => ({
    type: 'baseline',
    graph: { release: { version: release }, entries },
  })
  expect(bundlePath(baseline([row]), id)).toEqual('/' + row.url)
  for (const frame of [
    null,
    baseline([]),
    baseline([row, row]),
    baseline([row], 'unknown'),
    baseline([{ ...row, rev: 1 }]),
    baseline([{ ...row, url: '//example.invalid' }]),
    baseline([{ ...row, url: row.url + '&more' }]),
  ]) {
    expect(() => bundlePath(frame, id)).toThrow()
  }
})

it('limits bytes before decoding and releases rejected resources', async () => {
  const cancel = vi.fn()
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(new TextEncoder().encode('示例'))
    },
    cancel,
  })
  const response = new Response(stream, { headers: { 'content-type': 'text/javascript' } })
  await expect(readBounded(response, 'text/javascript', 5)).rejects.toThrow('too large')
  expect(cancel).toHaveBeenCalledOnce()
  expect(stream.locked).toBe(false)
  for (const value of [
    new Response('html'),
    new Response('redirect', { status: 302 }),
    new Response(new Uint8Array([255]), { headers: { 'content-type': 'text/javascript' } }),
  ]) {
    await expect(readBounded(value, 'text/javascript', 30)).rejects.toThrow()
  }
})

const get = { seq: 1, method: 'GET', path: '/dsh-keep-fit-api/state', body: null }
const post = {
  seq: 2,
  method: 'POST',
  path: '/dsh-keep-fit-api/plan.save',
  body: JSON.stringify({ plan: { name: 'UI probe' } }),
}
const ok = '{"ok":true}'
type Reply = Mock<() => Promise<string>>
function backend(): { bundle: string; state: Reply; save: Reply; info: Reply } {
  const serve = (): Promise<string> => Promise.resolve(ok)
  return { bundle: '', state: vi.fn(serve), save: vi.fn(serve), info: vi.fn(serve) }
}

it('only permits the three fixture operations and a single test write', async () => {
  const host = backend()
  const gate = new SampleGate(host, true)
  for (const message of [
    { ...get, headers: {} },
    { ...get, method: 'PUT' },
    { ...get, body: '{}' },
    ...[
      '/api',
      '//example.invalid',
      'https://example.invalid',
      '/dsh-keep-fit-api/sync.save',
      get.path + '?write=1',
      get.path + '/../state',
    ].map((path) => ({ ...get, path })),
  ]) {
    await expect(gate.request(message)).rejects.toThrow()
  }
  expect(host.state).not.toHaveBeenCalled()
  await gate.request(get)
  for (const body of [
    '{',
    '[]',
    '{}',
    JSON.stringify({
      plan: { name: 'UI probe', items: Array.from({ length: 15 }).reduce<unknown>((value) => [value], 0) },
    }),
    JSON.stringify({ plan: { name: 'UI probe', token: 'fixture' } }),
    JSON.stringify({ plan: { name: 'UI probe', note: 'x'.repeat(8192) } }),
  ]) {
    await expect(gate.request({ ...post, body })).rejects.toThrow()
  }
  await gate.request(post)
  await expect(gate.request(post)).rejects.toThrow()
  await expect(gate.request({ ...post, seq: 3 })).rejects.toThrow()
  await gate.request({ ...get, seq: 3 })
  expect(gate.complete()).toBe(true)
  expect(host.save).toHaveBeenCalledOnce()
})

it('drops late responses and rejects prior sequences after reopening', async () => {
  const host = backend()
  let release!: (value: string) => void
  host.state.mockImplementationOnce(
    () =>
      new Promise((accept) => {
        release = accept
      }),
  )
  const old = new SampleGate(host, true)
  const pending = old.request(get)
  old.close()
  release(ok)
  await expect(pending).rejects.toThrow()
  await expect(old.request(post)).rejects.toThrow()
  const current = new SampleGate(host, false)
  await expect(current.request(post)).rejects.toThrow()
  await current.request(get)
  await expect(current.request(post)).rejects.toThrow()
  expect(host.save).not.toHaveBeenCalled()
  expect(current.complete()).toBe(true)
})
