import * as vscode from 'vscode'
import { AppError, type SessionDetail } from '@dsh-vscode/domain'
import type { WebviewRequest } from '@dsh-vscode/webview-protocol'
import type { RequestGatewayDependencies } from './request-gateway-dependencies.js'
import { listScopedSessions } from './session-directory.js'

type Request = Extract<WebviewRequest, { type: 'workspace.browser' }>['payload']

function unavailable(): AppError {
  return new AppError({
    code: 'PERMISSION_DENIED',
    message: 'The session or workspace is no longer available for this operation.',
    retryable: false,
  })
}

export async function organizeSession(
  deps: RequestGatewayDependencies,
  request: Request,
  signal: AbortSignal,
): Promise<unknown> {
  const backend = deps.backendService.requireBackend()
  const verify = (): void => {
    signal.throwIfAborted()
    if (!vscode.workspace.isTrusted || deps.backendService.requireBackend() !== backend) throw unavailable()
  }
  verify()
  const directory = await deps.readCurrentWorkspaceDirectory?.(signal)
  if (!directory) throw unavailable()
  const { registry } = directory
  const { sessions, workspaces } = backend
  const { action, sessionId } = request
  if (action === 'sessionActions') {
    // Intersect registry-wide metadata with the same catalog this window can see.
    const page = await listScopedSessions(deps, {}, signal, directory)
    const visible = new Set(page.items.filter((s) => s.origin !== 'subagent').map((s) => s.id))
    const favorites = await sessions.listFavorites?.(signal).catch(() => undefined)
    verify()
    return {
      ...(registry.pinnedSessionIds === undefined || !workspaces.setSessionPinned
        ? {}
        : { pinned: registry.pinnedSessionIds.filter((id) => visible.has(id)) }),
      ...(favorites === undefined ? {} : { favorites: favorites.filter((id) => visible.has(id)) }),
      targets:
        favorites !== undefined && sessions.relocate
          ? registry.items.map(({ id, name }) => ({ id, name }))
          : [],
    }
  }
  if (!sessionId || sessionId.trim() !== sessionId) throw unavailable()
  const loadSource = async (): Promise<SessionDetail> => {
    const source = await deps.requireCurrentWorkspaceSession(sessionId, signal, {
      fresh: true,
      rebaseline: false,
    })
    verify()
    if (source.id !== sessionId || source.origin === 'subagent' || source.blank) throw unavailable()
    return source
  }
  const source = await loadSource()
  if (action === 'pinSession' || action === 'unpinSession') {
    if (!workspaces.setSessionPinned || !registry.pinnedSessionIds) throw unavailable()
    await workspaces.setSessionPinned(sessionId, action === 'pinSession', signal)
  } else if (action === 'favoriteSession' || action === 'unfavoriteSession') {
    if (!sessions.setFavorite) throw unavailable()
    await sessions.setFavorite(sessionId, action === 'favoriteSession', signal)
  } else if (action === 'relocateSession') {
    const target = registry.items.find((item) => item.id === request.workspaceId)
    if (
      !sessions.relocate ||
      !target?.path ||
      target.id.trim() !== target.id ||
      source.workspaceId === target.id ||
      source.status === 'running' ||
      source.status === 'awaiting-input'
    )
      throw unavailable()
    const zh = vscode.env.language.startsWith('zh')
    const confirm = zh ? '移动会话' : 'Move session'
    const accepted = await vscode.window.showWarningMessage(
      zh ? '将会话移动到其他工作区？' : 'Move this conversation to another workspace?',
      {
        modal: true,
        detail: [
          source.title,
          zh
            ? '归档管理器会移动会话记录。后续任务将在以下目录运行。'
            : 'Archive Manager will move the session history. Future tasks will run in the following directory.',
          target.name,
          target.path,
        ].join('\n'),
      },
      confirm,
    )
    if (accepted !== confirm) return { changed: false }
    verify()
    const current = await loadSource()
    const latest = (await workspaces.list(signal)).find((item) => item.id === target.id)
    verify()
    if (
      !latest ||
      latest.path !== target.path ||
      latest.name !== target.name ||
      current.workspaceId !== source.workspaceId ||
      current.cwd !== source.cwd ||
      current.status === 'running' ||
      current.status === 'awaiting-input'
    )
      throw unavailable()
    await sessions.relocate(sessionId, target.id, signal)
    verify()
    deps.invalidateCurrentWorkspaceSessionDetails?.()
    await deps.postEvent('workspace.changed', { movedSessionId: sessionId })
  } else throw unavailable()
  verify()
  return { changed: true }
}
