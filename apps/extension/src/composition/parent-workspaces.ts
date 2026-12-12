import { createHash } from 'node:crypto'
import { realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import * as vscode from 'vscode'
import { AppError, type ConnectedBackend, type WorkspaceSummary } from '@dsh-vscode/domain'
import { hasLocalWorkspaceAuthority } from '../view/session-workspace-scope.js'

const STORAGE_KEY = 'dsh.pinnedParentWorkspaces'

function directoryPath(value: string | undefined): string | undefined {
  if (value === undefined || !path.isAbsolute(value)) return undefined
  try {
    const resolved = realpathSync.native(value)
    return statSync(resolved).isDirectory() ? resolved : undefined
  } catch {
    return undefined
  }
}

function parentOf(parent: string, child: string): boolean {
  const relative = path.relative(parent, child)
  return (
    relative !== '' &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  )
}

export function workspaceFolderPathFromSession(
  cwd: string,
  folder: vscode.WorkspaceFolder,
): string | undefined {
  if (folder.uri.scheme !== 'file') return undefined
  const parent = directoryPath(cwd)
  const child = directoryPath(folder.uri.fsPath)
  if (parent === undefined || child === undefined) return undefined
  const relative = path.relative(parent, child)
  if (relative === '' || parentOf(parent, child)) return relative.split(path.sep).join('/')
  return undefined
}

export function sessionDirectoryRelation(
  cwd: string | undefined,
  folders: readonly vscode.WorkspaceFolder[],
): 'parent' | 'child' | 'other' | undefined {
  if (
    cwd === undefined ||
    folders.some(({ uri }) => uri.scheme === 'file' && path.relative(cwd, uri.fsPath) === '')
  )
    return undefined
  const directory = directoryPath(cwd)
  if (directory === undefined) return 'other'
  const roots = localDirectories(folders)
  return directoryRelation(directory, roots) ?? 'other'
}

function directoryRelation(directory: string, roots: readonly string[]): 'parent' | 'child' | undefined {
  if (roots.some((root) => path.relative(directory, root) === '')) return undefined
  if (roots.some((root) => parentOf(directory, root))) return 'parent'
  if (roots.some((root) => parentOf(root, directory))) return 'child'
  return undefined
}

function localDirectories(folders: readonly vscode.WorkspaceFolder[]): string[] {
  return folders
    .filter(({ uri }) => uri.scheme === 'file')
    .map(({ uri }) => directoryPath(uri.fsPath))
    .filter((root): root is string => root !== undefined)
}

export function createParentWorkspaces(
  storage: vscode.Memento,
  folders: () => readonly vscode.WorkspaceFolder[],
  connection: () => ConnectedBackend | undefined,
): ParentWorkspaces {
  // workspaceState isolates VS Code windows. Separate DSH origins within that storage.
  const storageKey = (): string => {
    const backend = connection()
    return (
      STORAGE_KEY +
      '.' +
      createHash('sha256')
        .update(JSON.stringify([backend?.ownership, backend?.connectionSource, backend?.endpoint.baseUrl]))
        .digest('hex')
    )
  }
  type Pin = { readonly id: string; readonly directory: string; readonly relatedOnly?: boolean }
  // Legacy pins had no origin. Bind them once to the first verified local
  // connection in this VS Code workspace. Never import them on every switch.
  const legacyKey = STORAGE_KEY + '.legacyOrigin'
  let legacyOwner = storage.get<string>(legacyKey)
  const read = (): readonly Pin[] => {
    const key = storageKey()
    const saved = storage.get<readonly Pin[]>(key)
    if (saved) return saved
    const legacy = storage.get<readonly Pin[]>(STORAGE_KEY, [])
    if (!legacy.length || !vscode.workspace.isTrusted || !hasLocalWorkspaceAuthority(connection())) return []
    if (!legacyOwner) {
      legacyOwner = key
      void Promise.resolve(storage.update(legacyKey, key)).catch(() => undefined)
    }
    // Carry the old scope through later writes until the user explicitly pins this project.
    return legacyOwner === key ? legacy.map((pin) => ({ ...pin, relatedOnly: true })) : []
  }
  let write: Promise<void> = Promise.resolve()
  const relations = (workspaces: readonly WorkspaceSummary[]): WorkspaceDirectoryRelations => {
    const parents = new Map<string, string>()
    const children = new Map<string, string>()
    const others = new Map<string, string>()
    if (!vscode.workspace.isTrusted || !hasLocalWorkspaceAuthority(connection()))
      return { parents, children, others }
    const roots = localDirectories(folders())
    if (roots.length === 0) return { parents, children, others }
    for (const workspace of workspaces) {
      const directory = directoryPath(workspace.path)
      if (directory === undefined) continue
      const relation = directoryRelation(directory, roots)
      if (relation === 'parent') parents.set(workspace.id, directory)
      else if (relation === 'child') children.set(workspace.id, directory)
      else if (!roots.some((root) => path.relative(root, directory) === ''))
        others.set(workspace.id, directory)
    }
    return { parents, children, others }
  }
  const pinnableDirectory = (workspace: WorkspaceSummary): string | undefined => {
    const { parents, children, others } = relations([workspace])
    return parents.get(workspace.id) ?? children.get(workspace.id) ?? others.get(workspace.id)
  }
  return {
    relations,
    pinned: (workspaces) => {
      const pins = read()
      if (pins.length === 0) return []
      const stored = new Map(pins.map((pin) => [pin.id, pin]))
      const possible = workspaces.filter(({ id }) => stored.has(id))
      const { parents, children, others } = relations(possible)
      return possible.flatMap<WorkspaceSummary>((workspace) => {
        const { id } = workspace
        const pin = stored.get(id)
        if (!pin?.directory) return []
        if (parents.get(id) === pin.directory) return [{ ...workspace, pinnedFolder: 'parent' }]
        if (children.get(id) === pin.directory) return [{ ...workspace, pinnedFolder: 'child' }]
        if (!pin.relatedOnly && others.get(id) === pin.directory)
          return [{ ...workspace, pinnedFolder: 'other' }]
        return []
      })
    },
    setPinned: async (workspace, enabled, signal, stillConnected) => {
      const key = storageKey()
      const directory = enabled ? pinnableDirectory(workspace) : undefined
      if (enabled && directory === undefined) throw parentUnavailable()
      const operation = write.then(async () => {
        signal.throwIfAborted()
        if (
          key !== storageKey() ||
          !stillConnected() ||
          (enabled && pinnableDirectory(workspace) !== directory)
        )
          throw parentUnavailable()
        const pins = read()
        const remaining = pins.filter(({ id }) => id !== workspace.id)
        if (enabled && directory !== undefined) {
          const existing = pins.find((pin) => pin.id === workspace.id && pin.directory === directory)
          if (existing && (!existing.relatedOnly || !relations([workspace]).others.has(workspace.id)))
            return false
          await storage.update(key, [...remaining, { id: workspace.id, directory }])
        } else {
          if (remaining.length === pins.length) return false
          await storage.update(key, remaining)
        }
        return true
      })
      write = operation.then(
        () => undefined,
        () => undefined,
      )
      return operation
    },
  }
}

interface WorkspaceDirectoryRelations {
  readonly others: ReadonlyMap<string, string>
  readonly parents: ReadonlyMap<string, string>
  readonly children: ReadonlyMap<string, string>
}

export interface ParentWorkspaces {
  relations(workspaces: readonly WorkspaceSummary[]): WorkspaceDirectoryRelations
  pinned(workspaces: readonly WorkspaceSummary[]): readonly WorkspaceSummary[]
  setPinned(
    workspace: WorkspaceSummary,
    enabled: boolean,
    signal: AbortSignal,
    stillConnected: () => boolean,
  ): Promise<boolean>
}

export function parentUnavailable(): AppError {
  return new AppError({
    code: 'PERMISSION_DENIED',
    message: 'The requested workspace is no longer available in this window.',
    retryable: false,
  })
}
