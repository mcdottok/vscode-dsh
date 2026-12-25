import { it, expect } from 'vitest'
import { pageCallSchema, pageResponse } from './plugin-pages.js'
import { webviewRequestSchema } from './schemas.js'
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
  for (const item of [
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
