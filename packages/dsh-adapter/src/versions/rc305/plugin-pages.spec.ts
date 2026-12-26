import type { PluginBundleRepository } from '@dsh-vscode/domain'
import { describe, it, expect, vi } from 'vitest'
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
  it('uses only the fixed broker, refuses escaped secrets and cancels live calls', async () => {
    const fetcher = vi.fn<typeof fetch>()
    const receipt = (): Response =>
      new Response(crypto.randomUUID(), { headers: { 'content-type': 'text/plain' } })
    const reply = (json: string): Response =>
      new Response(json, { headers: { 'content-type': 'application/json', 'Set-Cookie': 'unused=fixture' } })
    async function* follow(signal: AbortSignal): AsyncGenerator<unknown> {
      yield { type: 'baseline', graph }
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }))
    }
    const repo = new Rc305PluginPages(
      { endpoint, fetch: fetcher, authCookie: () => 'test=private-value' },
      follow,
      () => Promise.resolve({ entries: [active] }),
      vi.fn(),
    )
    const [page] = await repo.list('zh')
    const call = { method: 'POST', path: '/demo/save', body: '{"ok":true}' } as const
    fetcher.mockResolvedValueOnce(receipt()).mockResolvedValueOnce(reply('{"ok":true}'))
    expect(await repo.invoke(page!.ref, call)).toBe('{"ok":true}')
    for (const [url, options] of fetcher.mock.calls) {
      expect(url).toEqual(new URL('/__vscode_dsh/plugin-page/v1', endpoint.baseUrl))
      expect(options?.redirect).toBe('error')
      expect(new Headers(options?.headers).get('cookie')).toBe('test=private-value')
    }
    expect(fetcher.mock.calls[0]?.[1]?.body).toBeUndefined()
    fetcher.mockResolvedValueOnce(receipt()).mockResolvedValueOnce(reply('{"result":"priv\\u0061te-value"}'))
    await expect(repo.invoke(page!.ref, call)).rejects.toThrow()
    fetcher.mockResolvedValueOnce(reply('[]'))
    expect(await repo.invoke(page!.ref, { method: 'collection.list', namespace: 'items' })).toBe('[]')
    const options = fetcher.mock.calls.at(-1)?.[1]
    expect(new Headers(options?.headers).get('X-Dsh-Collection')).toBe('items')
    expect(new Headers(options?.headers).has('X-Dsh-Path')).toBe(false)
    await expect(repo.invoke(page!.ref, { method: 'collection.list', namespace: 'x/list' })).rejects.toThrow()
    const life = new AbortController()
    const list = { method: 'collection.list', namespace: 'items' } as const
    const write = {
      method: 'collection.write',
      namespace: 'items',
      change: { operation: 'create', fields: { name: 'test' } },
    } as const
    const run = (request: typeof write | typeof list): Promise<string> =>
      repo.invoke(page!.ref, request, undefined, life.signal)
    await expect(run(write)).rejects.toThrow()
    const grant = crypto.randomUUID()
    fetcher.mockResolvedValueOnce(reply(JSON.stringify({ items: [], operations: ['create'], grant })))
    expect(await run(list)).toBe('{"items":[],"operations":["create"]}')
    await expect(repo.invoke(page!.ref, write, undefined, new AbortController().signal)).rejects.toThrow()
    fetcher.mockResolvedValueOnce(reply('{"value":{"id":"one"}}'))
    expect(await run(write)).toBe('{"value":{"id":"one"}}')
    const posted = fetcher.mock.calls.at(-1)?.[1]
    expect(posted?.method).toBe('POST')
    expect(posted?.body).toBe(JSON.stringify(write.change))
    expect(new Headers(posted?.headers).get('x-dsh-grant')).toBe(grant)
    fetcher.mockResolvedValueOnce(reply('{"value":{"id":"one","name":"private-value"}}'))
    await expect(run(write)).rejects.toThrow()
    fetcher.mockResolvedValueOnce(reply('[]'))
    expect(await run(list)).toBe('[]')
    await expect(run(write)).rejects.toThrow()
    fetcher.mockResolvedValueOnce(
      reply(
        JSON.stringify({
          items: [{ id: 'a', lane: {} }, { id: 'b', workspace: '' }, { id: 'c' }],
          operations: ['delete'],
          grant,
        }),
      ),
    )
    await run(list)
    const remove = (id: string): Promise<string> =>
      repo.invoke(
        page!.ref,
        { method: 'collection.write', namespace: 'items', change: { operation: 'delete', id } },
        undefined,
        life.signal,
      )
    for (const id of ['a', 'b', 'absent']) await expect(remove(id)).rejects.toThrow()
    fetcher.mockResolvedValueOnce(reply('{"value":true}'))
    expect(await remove('c')).toBe('{"value":true}')
    await expect(remove('c')).rejects.toThrow()
    fetcher.mockResolvedValueOnce(reply(JSON.stringify({ items: [], operations: ['execute'], grant })))
    await expect(run(list)).rejects.toThrow()
    life.abort()
    await expect(run(list)).rejects.toThrow()
    const controller = new AbortController()
    fetcher.mockImplementationOnce(
      (_url, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
          controller.abort()
        }),
    )
    await expect(repo.invoke(page!.ref, call, controller.signal)).rejects.toThrow('aborted')
    repo.dispose()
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
