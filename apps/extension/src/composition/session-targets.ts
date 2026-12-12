import * as vscode from 'vscode'
import path from 'node:path'
import { mkdir, lstat, realpath, stat } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import type { DshBackend, WorkspaceSummary } from '@dsh-vscode/domain'
import { hasLocalWorkspaceAuthority } from '../view/session-workspace-scope.js'
import type { RequestGatewayDependencies } from './request-gateway-dependencies.js'
import { parentUnavailable } from './parent-workspaces.js'
import { sameWorkspacePath } from './workspace-state.js'

type Dependencies = Pick<
  RequestGatewayDependencies,
  'backendService' | 'currentWorkspaceFolders' | 'context' | 'workspaceUseCases'
>
const tokens = new WeakMap<DshBackend, Map<string, string>>()
const creating = new WeakMap<DshBackend, Map<string, Promise<WorkspaceSummary>>>()
function token(backend: DshBackend, key: string): string {
  let ids = tokens.get(backend)
  if (!ids) {
    ids = new Map()
    tokens.set(backend, ids)
  }
  let id = ids.get(key)
  if (!id) {
    id = randomUUID()
    ids.set(key, id)
  }
  return id
}
export function managedDirectory(context: vscode.ExtensionContext): string {
  return path.join(context.globalStorageUri.fsPath, 'ungrouped')
}
interface Target {
  readonly id: string
  readonly name: string
  readonly kind: 'workspace' | 'folder' | 'managed'
  readonly preferred: boolean
}
export function sessionTargets(deps: Dependencies, workspaces: readonly WorkspaceSummary[]): Target[] {
  const backend = deps.backendService.requireBackend()
  const local = hasLocalWorkspaceAuthority(backend.connection)
  const folders = deps.currentWorkspaceFolders()
  if (!folders.length)
    return local ? [{ id: token(backend, 'managed'), name: '', kind: 'managed', preferred: true }] : []
  const editor = vscode.window.activeTextEditor
  const active = editor && vscode.workspace.getWorkspaceFolder(editor.document.uri)
  return folders.flatMap<Target>((folder) => {
    const preferred = folders.length === 1 || active?.uri.fsPath === folder.uri.fsPath
    const existing = workspaces.find(
      (w) => w.path !== undefined && sameWorkspacePath(w.path, folder.uri.fsPath),
    )
    if (existing) return [{ id: existing.id, name: existing.name, kind: 'workspace', preferred }]
    return local && folder.uri.scheme === 'file'
      ? [{ id: token(backend, folder.uri.fsPath), name: folder.name, kind: 'folder', preferred }]
      : []
  })
}
export async function resolveFolder(
  deps: Dependencies,
  id: string,
  register: boolean,
  signal: AbortSignal,
): Promise<{ cwd: string; existing?: WorkspaceSummary }> {
  const backend = deps.backendService.requireBackend()
  const check = (): string => {
    signal.throwIfAborted()
    if (
      !vscode.workspace.isTrusted ||
      deps.backendService.requireBackend() !== backend ||
      !hasLocalWorkspaceAuthority(backend.connection)
    )
      throw parentUnavailable()
    const folders = deps.currentWorkspaceFolders()
    if (!folders.length && !register && token(backend, 'managed') === id)
      return managedDirectory(deps.context)
    const folder = folders.find((f) => f.uri.scheme === 'file' && token(backend, f.uri.fsPath) === id)
    if (!folder) throw parentUnavailable()
    return folder.uri.fsPath
  }
  const cwd = check()
  if (!deps.currentWorkspaceFolders().length) {
    await mkdir(cwd, { recursive: true })
    const root = await realpath(deps.context.globalStorageUri.fsPath)
    if ((await lstat(cwd)).isSymbolicLink() || path.relative(root, await realpath(cwd)) !== 'ungrouped')
      throw parentUnavailable()
  }
  if (!(await stat(cwd)).isDirectory()) throw parentUnavailable()
  const list = await deps.workspaceUseCases.list(signal)
  if (check() !== cwd) throw parentUnavailable()
  const existing = list.find((item) => item.path !== undefined && sameWorkspacePath(item.path, cwd))
  if (existing && deps.currentWorkspaceFolders().length) {
    if (!register) throw parentUnavailable()
    return { cwd, existing }
  }
  return { cwd }
}
export async function registerFolder(
  deps: Dependencies,
  id: string,
  signal: AbortSignal,
): Promise<WorkspaceSummary> {
  const backend = deps.backendService.requireBackend()
  let pending = creating.get(backend)
  if (!pending) {
    pending = new Map()
    creating.set(backend, pending)
  }
  const shared = pending.get(id)
  if (shared) return shared
  const job = resolveFolder(deps, id, true, signal).then(({ cwd, existing }) => {
    if (!vscode.workspace.isTrusted || deps.backendService.requireBackend() !== backend)
      throw parentUnavailable()
    return (
      existing ??
      deps.workspaceUseCases.create({ path: cwd, name: path.basename(cwd) || 'Workspace' }, signal)
    )
  })
  pending.set(id, job)
  try {
    return await job
  } finally {
    pending.delete(id)
  }
}
