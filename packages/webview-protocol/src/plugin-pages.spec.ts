import { it, expect } from 'vitest'
import { pageCallSchema, pageResponse, pageSourceResponse } from './plugin-pages.js'
import { webviewRequestSchema } from './schemas.js'
it('requires canonical source parts and bounds the combined UTF-8 bytes', () => {
  const chunk = 'x'.repeat(1024 * 1024)
  const larger = chunk + '脚本'
  expect(pageSourceResponse('ok')).toEqual({ kind: 'source', source: 'ok' })
  expect(pageSourceResponse(larger)).toEqual({ kind: 'source.parts', parts: [chunk, '脚本'] })
  for (const parts of [
    [chunk],
    ['x', 'y'],
    [chunk, ''],
    [chunk, chunk + 'y'],
    [chunk, chunk, chunk, 'y'],
    ['测'.repeat(chunk.length), 'a'],
  ])
    expect(pageResponse.safeParse({ kind: 'source.parts', parts }).success).toBe(false)
  expect(() => pageSourceResponse('测'.repeat(chunk.length) + 'y')).toThrow()
})

it('only accepts explicit page messages and bounded local JSON requests', () => {
  const get = { method: 'GET', path: '/demo/state' }
  const post = { method: 'POST', path: '/demo/plan.save', body: '{"rows":[1,2]}' }
  const view = crypto.randomUUID()
  const request = { type: 'plugin.page.call', requestId: 'r1', payload: { view, seq: 1, call: post } }
  expect(webviewRequestSchema.safeParse(request).success).toBe(true)
  expect(
    webviewRequestSchema.safeParse({ ...request, payload: { ...request.payload, endpoint: 'host' } }).success,
  ).toBe(false)
  expect(pageCallSchema.safeParse(get).success).toBe(true)
  const list = { method: 'collection.list', namespace: 'items' }
  const namespaced = '/api/publisher/board/state'
  expect(pageCallSchema.safeParse(list).success).toBe(true)
  expect(pageCallSchema.safeParse({ ...get, path: namespaced }).success).toBe(true)
  for (const item of [
    { ...list, namespace: 'items/list' },
    { ...list, namespace: 'constructor' },
    { ...list, args: {} },
    { ...post, path: namespaced },
    { ...get, path: '/api/items/list' },
    { ...get, headers: { Cookie: 'denied' } },
    { ...get, body: '{}' },
    { ...post, method: 'PATCH' },
    ...[
      'https://outside/',
      '//elsewhere',
      '/api/session',
      '/auth',
      '/plugins/static',
      '/x/../y',
      '/x/%2e',
      '/x?path',
      '/x#y',
      '/x\\y',
      '/' + 'a'.repeat(257),
    ].map((path) => ({ ...get, path })),
    ...[
      'bad',
      '{"nested":{"password":"x"}}',
      '{"test":"C:\\\\private"}',
      '{"path":"/home/fixture"}',
      '{"test":"<script>"}',
      '{"n":1e999}',
      '['.repeat(24) + ']'.repeat(24),
      JSON.stringify({ body: 'a'.repeat(65536) }),
    ].map((body) => ({ ...post, body })),
  ])
    expect(pageCallSchema.safeParse(item).success).toBe(false)
  for (const response of [
    { kind: 'data', json: '{"cookie":"x"}' },
    { kind: 'data', json: '{}', headers: {} },
    { kind: 'source', source: 'x'.repeat(1048577) },
    { kind: 'list', entries: [{ moduleName: '../x', ref: view }] },
  ])
    expect(pageResponse.safeParse(response).success).toBe(false)
})

it('restricts mutations to bounded flat collection edits', () => {
  const call = { method: 'collection.write', namespace: 'items' }
  const fields = { title: 'row', text: 'sample' }
  for (const change of [
    { operation: 'create', fields },
    { operation: 'update', id: 'row-1', fields },
    { operation: 'delete', id: 'row-1' },
    { operation: 'setPinned', id: 'row-1', pinned: false },
  ]) {
    expect(pageCallSchema.safeParse({ ...call, change }).success).toBe(true)
  }
  for (const change of [
    { operation: 'taskExecute', id: '1' },
    { operation: 'delete', id: '../x' },
    { operation: 'update', fields },
    { operation: 'create', fields: {} },
    { operation: 'create', fields, token: 'x' },
    ...[
      { workspace: 'w' },
      { schedule: {} },
      { lane: { clear: true } },
      { secret: 'x' },
      { text: 'x'.repeat(65536) },
      { text: '测'.repeat(22000) },
      { text: 'file:///x' },
      { color: 'url(x)' },
      { text: [] },
      { pinned: 1 },
    ].map((fields) => ({ operation: 'create', fields })),
  ]) {
    expect(pageCallSchema.safeParse({ ...call, change }).success).toBe(false)
  }
})
