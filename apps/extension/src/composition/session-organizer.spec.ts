import { beforeEach, expect, it, vi, type Mock } from 'vitest'
import { organizeSession } from './session-organizer.js'
import type { RequestGatewayDependencies } from './request-gateway-dependencies.js'

const native = vi.hoisted(() => ({ trusted: true, confirm: vi.fn() }))
vi.mock('vscode', () => ({
  workspace: {
    get isTrusted() {
      return native.trusted
    },
  },
  window: { showWarningMessage: native.confirm },
  env: { language: 'en' },
}))
beforeEach(() => {
  native.trusted = true
  native.confirm.mockReset().mockResolvedValue('Move session')
})

function fixture(): {
  request: (payload: Parameters<typeof organizeSession>[1]) => Promise<unknown>
  move: () => Promise<unknown>
  backend: { sessions: { setFavorite: Mock }; workspaces: { setSessionPinned: Mock } }
  source: { status: string }
  relocate: Mock
  list: Mock
  target: { id: string; name: string; path: string }
  deps: { invalidateCurrentWorkspaceSessionDetails: Mock; postEvent: Mock }
} {
  const target = { id: 'dest', name: 'Project B', path: '/b', sessionIds: [] }
  const source = { id: 's1', workspaceId: 'src', cwd: '/a', title: 'Test', status: 'completed' }
  const relocate = vi.fn()
  const list = vi.fn().mockResolvedValue([target])
  const backend = {
    sessions: { relocate, listFavorites: vi.fn().mockResolvedValue(['s1', 'outside']), setFavorite: vi.fn() },
    workspaces: { list, setSessionPinned: vi.fn() },
  }
  const deps = {
    backendService: { requireBackend: () => backend },
    readCurrentWorkspaceDirectory: () =>
      Promise.resolve({
        registry: { items: [target], archivedSessionIds: new Set(), pinnedSessionIds: ['outside', 's1'] },
        workspaces: [{ id: 'src', sessionIds: ['s1'] }],
      }),
    sessionUseCases: { list: () => Promise.resolve({ items: [source] }) },
    currentWorkspaceFolders: () => [],
    requireCurrentWorkspaceSession: vi.fn().mockResolvedValue(source),
    invalidateCurrentWorkspaceSessionDetails: vi.fn(),
    postEvent: vi.fn(),
  }
  const request = (payload: Parameters<typeof organizeSession>[1]): Promise<unknown> =>
    organizeSession(deps as unknown as RequestGatewayDependencies, payload, new AbortController().signal)
  const move = (): Promise<unknown> =>
    request({ action: 'relocateSession', workspaceId: 'dest', sessionId: 's1' })
  return { request, move, backend, source, relocate, list, target, deps }
}
it('returns scoped marks and directory names without paths and checks mutations', async () => {
  const { request, backend } = fixture()
  await expect(request({ action: 'sessionActions' })).resolves.toEqual({
    pinned: ['s1'],
    favorites: ['s1'],
    targets: [{ id: 'dest', name: 'Project B' }],
  })
  await request({ action: 'unpinSession', sessionId: 's1' })
  await request({ action: 'favoriteSession', sessionId: 's1' })
  expect(backend.workspaces.setSessionPinned).toHaveBeenCalledWith('s1', false, expect.anything())
  expect(backend.sessions.setFavorite).toHaveBeenCalledWith('s1', true, expect.anything())
})
it('moves only the confirmed source and target then retires cached ownership', async () => {
  const { move, relocate, deps } = fixture()
  await expect(move()).resolves.toEqual({ changed: true })
  expect(relocate).toHaveBeenCalledWith('s1', 'dest', expect.anything())
  expect(deps.invalidateCurrentWorkspaceSessionDetails).toHaveBeenCalledOnce()
  expect(deps.postEvent).toHaveBeenCalledWith('workspace.changed', { movedSessionId: 's1' })
})
it('leaves the source intact when the native dialog is cancelled', async () => {
  const { move, relocate } = fixture()
  native.confirm.mockResolvedValue(undefined)
  await expect(move()).resolves.toEqual({ changed: false })
  expect(relocate).not.toHaveBeenCalled()
})
it.each(['changed path', 'busy source', 'trust revoked', 'invalid id'])(
  'refuses a move with %s',
  async (reason) => {
    const { request, source, relocate, list, target } = fixture()
    if (reason === 'changed path') list.mockResolvedValue([{ ...target, path: '/other' }])
    if (reason === 'busy source') source.status = 'running'
    if (reason === 'trust revoked')
      native.confirm.mockImplementation(() => {
        native.trusted = false
        return 'Move session'
      })
    await expect(
      request({
        action: 'relocateSession',
        workspaceId: reason === 'invalid id' ? '/b' : 'dest',
        sessionId: 's1',
      }),
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' })
    expect(relocate).not.toHaveBeenCalled()
  },
)
