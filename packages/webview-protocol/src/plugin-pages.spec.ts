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

it('accepts only canonical operation ids on mutations and typed non-diagnostic errors', () => {
  const operationId = crypto.randomUUID()
  const write = { method: 'collection.write', namespace: 'items', change: { operation: 'delete', id: 'row' } }
  const post = { method: 'POST', path: '/demo/save', body: '{"ok":true}' }
  for (const item of [
    { ...write, operationId },
    { ...post, operationId },
    { ...write, operationId: undefined },
  ])
    expect(pageCallSchema.safeParse(item).success).toBe(true)
  for (const bad of [
    operationId.toUpperCase(),
    '00000000-0000-0000-0000-000000000000',
    operationId.slice(1),
    operationId + '0',
  ])
    for (const item of [write, post])
      expect(pageCallSchema.safeParse({ ...item, operationId: bad }).success).toBe(false)
  for (const item of [
    { method: 'GET', path: '/demo/state', operationId },
    { method: 'collection.list', namespace: 'items', operationId },
    { ...write, purpose: 'refresh' },
    { ...post, purpose: 'refresh' },
    { method: 'collection.list', namespace: 'items', purpose: 'poll' },
  ])
    expect(pageCallSchema.safeParse(item).success).toBe(false)
  expect(
    pageCallSchema.safeParse({ method: 'collection.list', namespace: 'items', purpose: 'refresh' }).success,
  ).toBe(true)
  for (const code of [
    'unsupported',
    'validation',
    'conflict',
    'unavailable',
    'outcome-unknown',
    'expired',
    'declined',
  ]) {
    expect(pageResponse.parse({ kind: 'error', code })).toEqual({ kind: 'error', code })
  }
  for (const response of [
    { kind: 'error' },
    { kind: 'error', code: 'forbidden' },
    { kind: 'error', code: 'VALIDATION' },
    { kind: 'error', code: 'unavailable', message: 'backend stack' },
  ]) {
    expect(pageResponse.safeParse(response).success).toBe(false)
  }
})
