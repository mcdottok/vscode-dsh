import { describe, expect, it, vi, type Mock } from 'vitest'
import type { Rc6WorkspaceRepository } from '../src/repositories/workspace-repository.js'
import type { AlphaLoopbackApiClient } from '../src/versions/alpha/transport.js'
import { Alpha412SessionRepository } from '../src/versions/alpha412/session-repository.js'
import { isAlphaIdempotentMethod } from '../src/transport-internal.js'

function fixture(): { sessions: Alpha412SessionRepository; request: Mock; remoteRequest: Mock } {
  const request = vi.fn().mockResolvedValue(baseline(true))
  const remoteRequest = vi.fn().mockResolvedValue({
    ok: true,
    value: { deletedSessionIds: ['parent', 'child', 'side'] },
  })
  const sessions = new Alpha412SessionRepository(
    { request, remoteRequest } as unknown as AlphaLoopbackApiClient,
    {} as Rc6WorkspaceRepository,
    undefined,
    {},
  )
  return { sessions, request, remoteRequest }
}

function baseline(sessionDelete: unknown): unknown {
  return { result: { ok: true, value: { capabilities: { sessionDelete } } } }
}

describe('alpha412 native session deletion', () => {
  it('uses only the native Remote and accepts the requested session followed by descendants', async () => {
    const { sessions, request, remoteRequest } = fixture()
    const signal = new AbortController().signal
    expect(await sessions.canRemoveSessions(signal)).toBe(true)
    await sessions.remove('parent', signal)
    expect(request).toHaveBeenCalledWith('workspace.list', {}, signal)
    expect(remoteRequest).toHaveBeenCalledExactlyOnceWith(
      'workspace/deleteSession',
      { request: { sessionId: 'parent' } },
      signal,
    )
    expect(isAlphaIdempotentMethod('workspace/deleteSession')).toBe(false)
  })

  it.each([false, undefined, 'true'])(
    'rechecks before writing when capability changes to %s',
    async (value) => {
      const { sessions, request, remoteRequest } = fixture()
      expect(await sessions.canRemoveSessions()).toBe(true)
      request.mockResolvedValue(baseline(value))
      await expect(sessions.remove('parent')).rejects.toMatchObject({ code: 'CAPABILITY_UNAVAILABLE' })
      expect(remoteRequest).not.toHaveBeenCalled()
    },
  )

  it.each([[], ['other', 'parent'], ['parent', ''], ['parent', 'parent']].map((ids) => ({ ids })))(
    'rejects an invalid receipt $ids without a second write',
    async ({ ids }) => {
      const { sessions, remoteRequest } = fixture()
      remoteRequest.mockResolvedValue({ ok: true, value: { deletedSessionIds: ids } })
      await expect(sessions.remove('parent')).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' })
      expect(remoteRequest).toHaveBeenCalledOnce()
    },
  )

  it('sanitizes errors without falling back to Archive Manager', async () => {
    const { sessions, remoteRequest } = fixture()
    remoteRequest.mockRejectedValue(new Error('/private/session'))
    await expect(sessions.remove('parent')).rejects.toMatchObject({
      message: 'DSH could not confirm session deletion.',
      retryable: false,
    })
    expect(remoteRequest).toHaveBeenCalledOnce()
  })

  it('cancels between the capability read and deletion', async () => {
    const { sessions, remoteRequest } = fixture()
    const controller = new AbortController()
    const deletion = sessions.remove('parent', controller.signal)
    controller.abort()
    await expect(deletion).rejects.toMatchObject({ name: 'AbortError' })
    expect(remoteRequest).not.toHaveBeenCalled()
  })
})
