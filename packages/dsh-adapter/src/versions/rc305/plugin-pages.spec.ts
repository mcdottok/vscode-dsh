import type { PluginBundleRepository } from '@dsh-vscode/domain'
import { describe, it, expect, vi, type Mock } from 'vitest'
import { Rc305PluginPages, pageModules, readPageResource } from './plugin-pages.js'

const row = {
  id: '@example/demo',
  rev: '123456abcdef',
  url: 'plugins/??@example/demo/client.js&rev=123456abcdef',
  immediately: true,
  inject: ['@deepseek-ai/dsh-client-ui-layout'],
  config: { secret: 'hidden' },
}
const graph = { release: { version: '0.3.0-rc.5' }, entries: [row] }
const active = { entryId: 'demo', moduleName: row.id, enabled: true, fiberPhase: 'active' as const }
const endpoint = { host: '127.0.0.1', port: 8080, baseUrl: 'http://127.0.0.1:8080' }
const js = (): Response => new Response('client()', { headers: { 'content-type': 'text/javascript' } })

describe('optional page graph', () => {
  it('rejects unsupported releases, ambiguous, malformed and non-layout rows', () => {
    expect(() => pageModules({ release: { version: 'unknown' }, entries: [] })).toThrow()
    for (const entries of [
      [row, row],
      [{ ...row, rev: 'x' }],
      [{ ...row, url: 'https://invalid' }],
      [{ ...row, inject: [] }],
      [{ ...row, immediately: 'no' }],
      [{ ...row, id: '../bad' }],
    ])
      expect(pageModules({ ...graph, entries })).toEqual([])
  })
  it.each([
    '0.3.0-rc.5',
    '0.3.0-rc.6',
    '0.3.0',
    '0.4.0-alpha.1',
    '0.4.0-rc.1',
    '0.4.0-rc.1+local',
    '0.4.0-rc.2',
    '0.4.1',
    '1.0.0',
  ])('accepts the verified graph shape from the rc.5 baseline onward: %s', (version) => {
    expect(pageModules({ ...graph, release: { version } })[0]?.moduleName).toBe(row.id)
  })
  it.each(['unknown', '0.3.0-rc.4', '0.3.0-beta.99', '0.2.9', '0.4.0-rc.01', '', undefined, null])(
    'refuses the graph when its release is older, malformed or unknown: %j',
    (version) => {
      expect(() => pageModules({ ...graph, release: { version } })).toThrow()
    },
  )
  it('discovers layout, slot and plugin settings contributors with valid dependency lists', () => {
    for (const dep of ['ui-layout', 'ui-slots', 'ui-plugin-manager']) {
      const entries = [{ ...row, inject: ['@deepseek-ai/dsh-client-' + dep] }]
      expect(pageModules({ ...graph, entries })[0]?.moduleName).toBe(row.id)
    }
    for (const inject of [['@deepseek-ai/dsh-client-locale'], [...row.inject, 1], null]) {
      expect(pageModules({ ...graph, entries: [{ ...row, inject }] })).toEqual([])
    }
  })
  it('keeps the credential and graph in the adapter, revokes on rebuild and stops on disposal', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(js())
    let rebuild!: () => void
    const changed = new Promise<void>((resolve) => {
      rebuild = resolve
    })
    const invalidate = vi.fn()
    async function* follow(): AsyncGenerator<unknown> {
      yield { type: 'baseline', graph }
      await changed
      yield { type: 'rebuilt', id: row.id, rev: 'abcdef123456' }
    }
    let enabled = true
    const repo = new Rc305PluginPages(
      { endpoint, fetch: fetcher, authCookie: () => 'test=private' },
      follow,
      () => Promise.resolve({ entries: [{ ...active, enabled }] }),
      invalidate,
    )
    const [page] = await repo.list('en')
    expect(page?.ref).toBeTruthy()
    expect(page).toEqual({ moduleName: row.id, ref: page?.ref })
    await expect(repo.source(page!.ref)).resolves.toBe('client()')
    expect(fetcher).toHaveBeenCalledWith(
      new URL('/' + row.url, endpoint.baseUrl),
      expect.objectContaining({
        redirect: 'error',
        headers: { Cookie: 'test=private', 'X-Dsh-Page-Source': 'parts-v1' },
      }),
    )
    await expect(repo.invoke(page!.ref, { method: 'GET', path: '/api/session' })).rejects.toThrow()
    expect(fetcher).toHaveBeenCalledTimes(1)
    enabled = false
    expect(await repo.list('en')).toEqual([])
    rebuild()
    await vi.waitFor(() => expect(invalidate).toHaveBeenCalled())
    await expect(repo.source(page!.ref)).rejects.toThrow()
    repo.dispose()
    await expect(repo.list('en')).rejects.toThrow()
  })
  it('recognizes a shipped official contribution without a profile dependency, only for the active row', async () => {
    async function* follow(signal: AbortSignal): AsyncGenerator<unknown> {
      yield { type: 'baseline', graph: { ...graph, entries: [{ ...row, immediately: false }] } }
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }))
    }
    const bundle = {
      name: 'package',
      enabled: true,
      installed: false,
      official: true,
      optional: true,
      removable: false,
      availability: 'installation' as const,
      overrides: [],
      rows: [{ moduleName: row.id, entryId: active.entryId, rowId: 'entry' }],
    }
    const listBundles = vi.fn<PluginBundleRepository['listBundles']>()
    const repo = new Rc305PluginPages(
      { endpoint, fetch, authCookie: () => 'test=private' },
      follow,
      () => Promise.resolve({ entries: [active] }),
      vi.fn(),
      { listBundles },
    )
    for (const change of [
      { enabled: false },
      { official: false },
      { availability: 'missing' as const },
      { availability: 'profile' as const },
      { rows: [{ moduleName: row.id, entryId: 'other', rowId: 'entry' }] },
    ]) {
      listBundles.mockResolvedValueOnce([{ ...bundle, ...change }])
      await expect(repo.list('en')).resolves.toEqual([])
    }
    listBundles.mockResolvedValueOnce([bundle])
    expect((await repo.list('en'))[0]?.moduleName).toBe(row.id)
    repo.dispose()
  })
  it('requests bounded large modules only over the authenticated source route', async () => {
    const source = '测'.repeat(1024 * 1024)
    const fetcher = vi.fn<typeof fetch>()
    for (const script of [source, source + 'x'])
      fetcher.mockResolvedValueOnce(new Response(script, { headers: { 'content-type': 'text/javascript' } }))
    async function* follow(signal: AbortSignal): AsyncGenerator<unknown> {
      yield { type: 'baseline', graph }
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }))
    }
    const repo = new Rc305PluginPages(
      { endpoint, fetch: fetcher, authCookie: () => 'test=private' },
      follow,
      () => Promise.resolve({ entries: [active] }),
      vi.fn(),
    )
    const [page] = await repo.list('en')
    await expect(repo.source(page!.ref)).resolves.toBe(source)
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get('x-dsh-page-source')).toBe('parts-v1')
    await expect(repo.source(page!.ref)).rejects.toThrow()
    repo.dispose()
  })
  async function broker(
    fetcher = vi.fn<typeof fetch>(),
    cookie = 'test=private-value',
  ): Promise<{ repo: Rc305PluginPages; ref: string; fetcher: Mock<typeof fetch> }> {
    async function* follow(signal: AbortSignal): AsyncGenerator<unknown> {
      yield { type: 'baseline', graph }
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }))
    }
    const repo = new Rc305PluginPages(
      { endpoint, fetch: fetcher, authCookie: () => cookie },
      follow,
      () => Promise.resolve({ entries: [active] }),
      vi.fn(),
    )
    const [page] = await repo.list('en')
    if (!page) throw new Error('Missing fixture page')
    return { repo, ref: page.ref, fetcher }
  }
  const receipt = (value = crypto.randomUUID()): Response =>
    new Response(value, { headers: { 'content-type': 'text/plain' } })
  const ok = (value: unknown, status = 200): Response =>
    new Response(JSON.stringify(value), {
      status,
      headers: { 'content-type': 'application/json; charset=utf-8', 'set-cookie': 'unused=fixture' },
    })
  const fail = (status: number): Response =>
    new Response(JSON.stringify({ error: 'fixture' }), {
      status,
      headers: { 'content-type': 'application/json' },
    })
  const envelope = (
    grant = crypto.randomUUID(),
    values: Record<string, unknown> = {},
  ): Record<string, unknown> => ({
    items: [],
    operations: ['create', 'update', 'setPinned', 'delete'],
    grant,
    expiresAt: Date.now() + 60000,
    ...values,
  })

  it('uses the fixed broker for reads and mutations, and keeps lost replies distinct from refusals', async () => {
    const { repo, ref, fetcher } = await broker()
    try {
      const get = { method: 'GET', path: '/demo/state' } as const
      const receiptId = crypto.randomUUID()
      fetcher.mockResolvedValueOnce(receipt(receiptId)).mockResolvedValueOnce(ok({ ok: true }))
      await expect(repo.invoke(ref, get)).resolves.toBe('{"ok":true}')
      expect(fetcher.mock.calls).toHaveLength(2)
      for (const [url, options] of fetcher.mock.calls) {
        expect(url).toEqual(new URL('/__vscode_dsh/plugin-page/v1', endpoint.baseUrl))
        expect(options?.redirect).toBe('error')
        expect(new Headers(options?.headers).get('cookie')).toBe('test=private-value')
      }
      expect(fetcher.mock.calls[0]?.[1]?.method).toBeUndefined()
      expect(fetcher.mock.calls[0]?.[1]?.body).toBeUndefined()
      const read = new Headers(fetcher.mock.calls[1]?.[1]?.headers)
      expect(read.get('x-dsh-path')).toBe(get.path)
      expect(read.get('x-dsh-grant')).toBe(receiptId)
      expect(read.get('content-type')).toBe('application/json')
      expect(read.get('x-dsh-operation-id')).toBeNull()

      const operationId = crypto.randomUUID()
      const post = { method: 'POST', path: '/demo/save', body: '{"ok":true}', operationId } as const
      fetcher.mockResolvedValueOnce(receipt()).mockResolvedValueOnce(ok({ saved: true }))
      await expect(repo.invoke(ref, post)).resolves.toBe('{"saved":true}')
      const mutation = fetcher.mock.calls.at(-1)
      expect(mutation?.[1]?.method).toBe('POST')
      expect(mutation?.[1]?.body).toBe(post.body)
      const posted = new Headers(mutation?.[1]?.headers)
      expect(posted.get('x-dsh-operation-id')).toBe(operationId)
      expect(posted.get('x-dsh-grant')).toBeTruthy()
      expect(posted.get('x-dsh-path')).toBe(post.path)

      fetcher.mockResolvedValueOnce(receipt()).mockResolvedValueOnce(ok({ saved: true }))
      await repo.invoke(ref, { method: 'POST', path: '/demo/save', body: '{}' })
      expect(new Headers(fetcher.mock.calls.at(-1)?.[1]?.headers).get('x-dsh-operation-id')).toMatch(
        /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u,
      )

      fetcher.mockResolvedValueOnce(ok([]))
      await expect(repo.invoke(ref, { method: 'collection.list', namespace: 'items' })).resolves.toBe('[]')
      const collectionHeaders = new Headers(fetcher.mock.calls.at(-1)?.[1]?.headers)
      expect(collectionHeaders.get('x-dsh-collection')).toBe('items')
      expect(collectionHeaders.get('x-dsh-collection-mode')).toBeNull()
      expect(collectionHeaders.get('x-dsh-path')).toBeNull()
      expect(collectionHeaders.get('x-dsh-operation-id')).toBeNull()
      for (const invalid of [
        { method: 'collection.list', namespace: 'x/list' } as const,
        {
          method: 'collection.write',
          namespace: 'items',
          change: { operation: 'delete', id: '../x' },
        } as const,
        { method: 'GET', path: '/api/session' } as const,
      ])
        await expect(repo.invoke(ref, invalid)).rejects.toMatchObject({ code: 'validation' })

      fetcher.mockResolvedValueOnce(receipt()).mockResolvedValueOnce(
        new Response('{"result":"priv\\u0061te-value"}', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      )
      await expect(repo.invoke(ref, post)).rejects.toMatchObject({ code: 'outcome-unknown' })
      fetcher.mockResolvedValueOnce(receipt()).mockRejectedValueOnce(new Error('socket closed'))
      await expect(repo.invoke(ref, post)).rejects.toMatchObject({ code: 'outcome-unknown' })
      fetcher.mockResolvedValueOnce(receipt()).mockRejectedValueOnce(new Error('socket closed'))
      await expect(repo.invoke(ref, get)).rejects.toThrow('socket closed')
      const controller = new AbortController()
      fetcher.mockResolvedValueOnce(receipt()).mockImplementationOnce(
        (_url, options) =>
          new Promise((_resolve, reject) => {
            options?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
            controller.abort()
          }),
      )
      await expect(repo.invoke(ref, post, controller.signal)).rejects.toThrow('aborted')
    } finally {
      repo.dispose()
    }
  })

  it('negotiates a page-bound collection grant, updates permissions from replies and guards every delete', async () => {
    const { repo, ref, fetcher } = await broker()
    const life = new AbortController().signal
    const list = { method: 'collection.list', namespace: 'items' } as const
    const run = (
      request:
        | typeof list
        | { method: 'collection.write'; namespace: string; change: unknown; operationId?: string },
    ): Promise<string> => repo.invoke(ref, request as never, undefined, life)
    const write = (change: unknown) =>
      ({
        method: 'collection.write',
        namespace: 'items',
        change,
        operationId: crypto.randomUUID(),
      }) as const
    try {
      const grant = crypto.randomUUID()
      await expect(run(write({ operation: 'create', fields: { name: 'test' } }))).rejects.toMatchObject({
        code: 'unavailable',
      })
      fetcher.mockResolvedValueOnce(ok({ items: [], operations: ['create'], grant }))
      await expect(run(list)).rejects.toMatchObject({ code: 'unavailable' })
      expect(fetcher.mock.calls).toHaveLength(1)

      const items = [
        { id: 'a', lane: {} },
        { id: 'b', workspace: '' },
        { id: 'c', title: 'kept' },
        { id: 'd', schedule: {} },
      ]
      const offered = ['create']
      fetcher.mockResolvedValueOnce(ok(envelope(grant, { items, operations: offered })))
      const first = JSON.parse(await run(list)) as unknown
      expect(first).toEqual({ items, operations: offered })
      expect(JSON.stringify(first)).not.toContain(grant)
      const listed = fetcher.mock.calls.at(-1)
      const listHeaders = new Headers(listed?.[1]?.headers)
      expect(listHeaders.get('x-dsh-collection-mode')).toBe('edit-v2')
      expect(listHeaders.get('x-dsh-grant')).toBeNull()
      expect(listHeaders.get('x-dsh-operation-id')).toBeNull()

      const create = write({ operation: 'create', fields: { name: 'test' } })
      fetcher.mockResolvedValueOnce(ok({ value: { id: 'one', name: 'test' } }))
      await expect(run(create)).resolves.toBe('{"value":{"id":"one","name":"test"}}')
      const posted = fetcher.mock.calls.at(-1)?.[1]
      expect(posted?.method).toBe('POST')
      expect(posted?.body).toBe(JSON.stringify(create.change))
      const createHeaders = new Headers(posted?.headers)
      expect(createHeaders.get('x-dsh-collection')).toBe('items')
      expect(createHeaders.get('x-dsh-collection-mode')).toBe('edit-v2')
      expect(createHeaders.get('x-dsh-grant')).toBe(grant)
      expect(createHeaders.get('x-dsh-operation-id')).toBe(create.operationId)
      expect(createHeaders.get('content-type')).toBe('application/json')
      const replyCount = fetcher.mock.calls.length
      fetcher.mockResolvedValueOnce(ok({ items: [], operations: ['create'], grant }))
      await expect(run(list)).rejects.toMatchObject({ code: 'unavailable' })
      await expect(run(create)).rejects.toMatchObject({ code: 'unavailable' })
      expect(fetcher.mock.calls).toHaveLength(replyCount + 1)

      fetcher.mockResolvedValueOnce(ok(envelope(grant, { items })))
      await expect(run(list)).resolves.toContain('"items"')
      const update = {
        method: 'collection.write',
        namespace: 'items',
        change: { operation: 'update', id: 'c', fields: { title: 'edited' } },
      } as const
      fetcher.mockResolvedValueOnce(ok({ value: { id: 'c', title: 'edited' } }))
      await expect(run(update)).resolves.toBe('{"value":{"id":"c","title":"edited"}}')
      expect(new Headers(fetcher.mock.calls.at(-1)?.[1]?.headers).get('x-dsh-operation-id')).toMatch(
        /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u,
      )

      const beforeProtected = fetcher.mock.calls.length
      for (const id of ['a', 'b', 'd', 'absent']) {
        await expect(run(write({ operation: 'delete', id }))).rejects.toMatchObject({ code: 'unavailable' })
      }
      expect(fetcher.mock.calls).toHaveLength(beforeProtected)

      const mismatched = write({ operation: 'setPinned', id: 'c', pinned: true })
      fetcher.mockResolvedValueOnce(ok({ value: { id: 'other' } }))
      await expect(run(mismatched)).rejects.toMatchObject({ code: 'outcome-unknown' })

      fetcher.mockResolvedValueOnce(ok(envelope(grant, { items })))
      await run(list)
      const keep = write({ operation: 'delete', id: 'c' })
      fetcher.mockResolvedValueOnce(ok({ value: false }))
      await expect(run(keep)).resolves.toBe('{"value":false}')
      const removed = write({ operation: 'delete', id: 'c' })
      fetcher.mockResolvedValueOnce(ok({ value: true }))
      await expect(run(removed)).resolves.toBe('{"value":true}')
      const afterRemove = fetcher.mock.calls.length
      await expect(run(write({ operation: 'delete', id: 'c' }))).rejects.toMatchObject({
        code: 'unavailable',
      })
      expect(fetcher.mock.calls).toHaveLength(afterRemove)

      fetcher.mockResolvedValueOnce(ok({ items, operations: ['execute'], grant }))
      await expect(run(list)).rejects.toMatchObject({ code: 'unavailable' })
      fetcher.mockResolvedValueOnce(ok([]))
      await expect(run(list)).resolves.toBe('[]')
      await expect(run(write({ operation: 'delete', id: 'c' }))).rejects.toMatchObject({
        code: 'unavailable',
      })
    } finally {
      repo.dispose()
    }
  })

  it('rejects malformed v2 envelopes, expires local grants and renews them only from a fresh list', async () => {
    let current = 1_000_000
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => current)
    const { repo, ref, fetcher } = await broker()
    const lifetime = new AbortController().signal
    const list = { method: 'collection.list', namespace: 'items' } as const
    const write = (operationId = crypto.randomUUID()) =>
      ({
        method: 'collection.write',
        namespace: 'items',
        change: { operation: 'update', id: 'c', fields: { title: 'edited' } },
        operationId,
      }) as const
    const run = (request: ReturnType<typeof write> | typeof list): Promise<string> =>
      repo.invoke(ref, request, undefined, lifetime)
    try {
      const grant = crypto.randomUUID()
      const valid = { items: [{ id: 'c' }], operations: ['update'], grant, expiresAt: current + 60000 }
      for (const malformed of [
        { items: [], operations: ['update'], grant },
        { ...valid, extra: true },
        { ...valid, operations: ['update', 'execute'] },
        { ...valid, operations: ['update', 'update'] },
        { ...valid, grant: grant.toUpperCase() },
        { ...valid, grant: '00000000-0000-0000-0000-000000000000' },
        { ...valid, expiresAt: String(valid.expiresAt) },
        { ...valid, expiresAt: 0 },
        { ...valid, expiresAt: valid.expiresAt + 0.5 },
        { ...valid, items: [{ id: 'c', text: grant }] },
      ]) {
        fetcher.mockResolvedValueOnce(ok(malformed))
        await expect(run(list)).rejects.toMatchObject({ code: 'unavailable' })
      }
      fetcher.mockResolvedValueOnce(ok(valid))
      await expect(run(list)).resolves.toBe(
        JSON.stringify({ items: valid.items, operations: valid.operations }),
      )
      current = valid.expiresAt - 1
      fetcher.mockResolvedValueOnce(ok({ value: { id: 'c', title: 'edited' } }))
      await expect(run(write())).resolves.toContain('"edited"')

      current = valid.expiresAt
      const beforeExpired = fetcher.mock.calls.length
      await expect(run(write())).rejects.toMatchObject({ code: 'expired' })
      await expect(run(write())).rejects.toMatchObject({ code: 'unavailable' })
      expect(fetcher.mock.calls).toHaveLength(beforeExpired)

      const renewed = crypto.randomUUID()
      fetcher.mockResolvedValueOnce(ok({ ...valid, grant: renewed, expiresAt: current + 60000 }))
      await expect(run(list)).resolves.toContain('"c"')
      const next = write()
      fetcher.mockResolvedValueOnce(ok({ value: { id: 'c', title: 'renewed' } }))
      await expect(run(next)).resolves.toContain('"renewed"')
      expect(new Headers(fetcher.mock.calls.at(-1)?.[1]?.headers).get('x-dsh-grant')).toBe(renewed)

      fetcher.mockResolvedValueOnce(fail(410))
      const beforeRefused = fetcher.mock.calls.length
      await expect(run(write())).rejects.toMatchObject({ code: 'expired' })
      expect(fetcher.mock.calls).toHaveLength(beforeRefused + 1)
      await expect(run(write())).rejects.toMatchObject({ code: 'unavailable' })
      expect(fetcher.mock.calls).toHaveLength(beforeRefused + 1)

      fetcher.mockResolvedValueOnce(fail(503))
      await expect(run(list)).rejects.toMatchObject({ code: 'unavailable' })
    } finally {
      clock.mockRestore()
      repo.dispose()
    }
  })

  it('maps known broker refusals and treats malformed or ambiguous mutation replies as unknown outcomes', async () => {
    const { repo, ref, fetcher } = await broker()
    try {
      const post = { method: 'POST', path: '/demo/save', body: '{"ok":true}' } as const
      const get = { method: 'GET', path: '/demo/state' } as const
      const refusals = [
        [400, 'unsupported'],
        [403, 'unavailable'],
        [409, 'conflict'],
        [410, 'expired'],
        [422, 'validation'],
        [500, 'outcome-unknown'],
        [502, 'outcome-unknown'],
        [503, 'outcome-unknown'],
        [504, 'outcome-unknown'],
        [201, 'outcome-unknown'],
      ] as const
      for (const [status, code] of refusals) {
        fetcher.mockResolvedValueOnce(receipt()).mockResolvedValueOnce(fail(status))
        await expect(repo.invoke(ref, { ...post, operationId: crypto.randomUUID() })).rejects.toMatchObject({
          code,
        })
      }
      for (const [status, code] of [
        [400, 'unsupported'],
        [403, 'unavailable'],
        [409, 'conflict'],
        [410, 'expired'],
        [422, 'validation'],
        [503, 'unavailable'],
      ] as const) {
        fetcher.mockResolvedValueOnce(receipt()).mockResolvedValueOnce(fail(status))
        await expect(repo.invoke(ref, get)).rejects.toMatchObject({ code })
      }
      for (const response of [
        new Response('not-json', { status: 200, headers: { 'content-type': 'application/json' } }),
        new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'text/plain' } }),
        new Response('{"cookie":"private-value"}', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      ]) {
        fetcher.mockResolvedValueOnce(receipt()).mockResolvedValueOnce(response)
        await expect(repo.invoke(ref, { ...post, operationId: crypto.randomUUID() })).rejects.toMatchObject({
          code: 'outcome-unknown',
        })
      }
    } finally {
      repo.dispose()
    }
  })
  it('does not contact an unauthenticated or remote instance', async () => {
    const follow = vi.fn<() => AsyncGenerator<unknown>>()
    for (const connection of [
      { endpoint, fetch },
      {
        endpoint: { host: 'example.org', port: 8080, baseUrl: 'http://example.org:8080' },
        fetch,
        authCookie: () => 'test=fixture',
      },
    ]) {
      const repo = new Rc305PluginPages(connection, follow, vi.fn(), vi.fn())
      await expect(repo.list('en')).rejects.toThrow()
    }
    expect(follow).not.toHaveBeenCalled()
  })
  it('rejects wrong MIME, oversize, non-success and malformed UTF-8', async () => {
    for (const response of [
      new Response('x'),
      js(),
      new Response('', { status: 302 }),
      new Response(new Uint8Array([255]), { headers: { 'content-type': 'text/javascript' } }),
    ])
      await expect(readPageResource(response, 'text/javascript', 2)).rejects.toThrow()
  })
})
