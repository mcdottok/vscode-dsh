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
        headers: { Cookie: 'test=private' },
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
