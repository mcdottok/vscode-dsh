import { describe, expect, it, vi } from 'vitest'
import type { Rc6WorkspaceRepository } from '../src/repositories/workspace-repository.js'
import type { AlphaLoopbackApiClient } from '../src/versions/alpha/transport.js'
import { Alpha402SessionRepository } from '../src/versions/alpha402/session-repository.js'

const done = { type: 'done', available: true, complete: true, hasMore: false }
const matches = (sessionId: string): Record<string, unknown> => ({
  type: 'matches',
  items: [{ sessionId, field: 'thinking', snippet: 'private', highlights: [{ start: 0, end: 1 }] }],
})
function fixture(
  frames: unknown[],
  abort?: AbortController,
): {
  sessions: Alpha402SessionRepository
  openRemoteStream: () => AsyncGenerator<unknown>
  closed: () => void
} {
  const closed = vi.fn()
  const openRemoteStream = vi.fn(async function* () {
    try {
      for (const frame of frames) {
        abort?.abort()
        yield await Promise.resolve(frame)
      }
    } finally {
      closed()
    }
  })
  const request = vi.fn((method: string) => {
    if (method !== 'session.list') throw new Error(method)
    return Promise.resolve({
      result: {
        ok: true,
        value: {
          items: ['active', 'archived'].map((sessionId) => ({
            sessionId,
            workspaceId: 'w',
            updatedAt: 1,
            running: false,
            blank: false,
          })),
        },
      },
    })
  })
  const workspaces = {
    listWithArchiveState: () => Promise.resolve({ items: [], archivedSessionIds: new Set(['archived']) }),
  }
  const sessions = new Alpha402SessionRepository(
    { request, openRemoteStream } as unknown as AlphaLoopbackApiClient,
    workspaces as unknown as Rc6WorkspaceRepository,
    undefined,
    {},
  )
  return { sessions, openRemoteStream, closed }
}

describe('alpha402 session search', () => {
  it.each([
    [false, 'exclude', ['active']],
    [true, 'only', ['archived']],
    [undefined, 'include', ['active', 'archived']],
  ] as const)('keeps archive scope %s and consumes multiple batches', async (archived, scope, ids) => {
    const { sessions, openRemoteStream, closed } = fixture([
      matches('outside'),
      matches('active'),
      matches('archived'),
      { ...done, hasMore: true },
    ])
    const page = await sessions.list({ search: 'needle', ...(archived === undefined ? {} : { archived }) })
    expect(openRemoteStream).toHaveBeenCalledExactlyOnceWith(
      'session/searchStream',
      { request: { query: 'needle', archived: scope } },
      undefined,
    )
    expect(page.items.map((item) => item.id)).toEqual(ids)
    expect(JSON.stringify(page)).not.toContain('private')
    expect(page.searchHasMore).toBe(true)
    expect(closed).toHaveBeenCalledOnce()
  })
  it('isolates bad matches across frames without leaking excerpts', async () => {
    const page = await fixture([
      { type: 'matches', items: [{ sessionId: 'archived' }] },
      matches('active'),
      done,
    ]).sessions.list({ search: 'x' })
    expect(page.items.map((item) => item.id)).toEqual(['active'])
    expect(JSON.stringify(page)).not.toContain('private')
  })
  it('accepts a disabled index', async () => {
    expect(await fixture([{ ...done, available: false }]).sessions.list({ search: 'x' })).toMatchObject({
      items: [],
      searchHasMore: false,
    })
  })
  it.each(
    [
      [matches('active')],
      [matches('active'), { type: 'matches', items: Array(20).fill(null) }, done],
      [{ type: 'matches', items: [{}] }, done],
      [{ ...done, hasMore: 1 }],
      [...Array.from({ length: 21 }, (_, i) => matches(String(i))), done],
    ].map((frames) => ({ frames })),
  )('rejects malformed, oversized or truncated results', async ({ frames }) => {
    await expect(fixture(frames).sessions.list({ search: 'x' })).rejects.toMatchObject({
      code: 'PROTOCOL_ERROR',
    })
  })
  it('closes the stream on cancellation', async () => {
    const controller = new AbortController()
    const { sessions, closed } = fixture([matches('active'), done], controller)
    await expect(sessions.list({ search: 'x' }, controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(closed).toHaveBeenCalledOnce()
  })
})
