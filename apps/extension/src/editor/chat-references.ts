import path from 'node:path'
import { realpath } from 'node:fs/promises'
import * as vscode from 'vscode'
import { AppError, EDITOR_CONTEXT_LIMITS, type EditorContextOwner } from '@dsh-vscode/domain'
import { isPathWithin } from '../backend/path-safety.js'
import { WorkspacePathGuard, workspaceFolderId } from './workspace-path-guard.js'
import { referenceNamespace, type StoredEditorContextInput } from './editor-context-store.js'

export type ReferenceSource = 'resources' | 'tabs' | 'terminals'
export type ReferenceSelection = {
  surfaceId?: string
  source: ReferenceSource
  targets: readonly unknown[]
  editorIndex?: number
}

function unavailable(): never {
  throw new AppError({
    code: 'INVALID_CONFIGURATION',
    message: 'Choose an open VS Code object or a resource in this trusted workspace.',
    retryable: false,
  })
}

function safeTitle(value: string, fallback: string): string {
  const title = value.trim()
  return !title || /[/\\\p{Cc}]|(?:https?|file):|(?:token|key|password|secret)=/iu.test(title)
    ? fallback
    : title.slice(0, 128)
}

function tabUri(tab: vscode.Tab): vscode.Uri | undefined {
  const input: unknown = tab.input
  if (input && typeof input === 'object' && 'uri' in input && input.uri instanceof vscode.Uri)
    return input.uri
  return undefined
}

async function choose<T>(
  items: readonly T[],
  display: (item: T) => string,
  requireSelection = false,
): Promise<T | undefined> {
  if (!items.length) return unavailable()
  if (!requireSelection && items.length === 1) return items[0]
  const picked = await vscode.window.showQuickPick(
    items.map((item, index) => ({ label: display(item), description: '#' + (index + 1), item })),
    {
      placeHolder: vscode.env.language.startsWith('zh')
        ? '选择要添加到聊天的对象'
        : 'Select the target to add to chat',
    },
  )
  return picked?.item
}

const identities = new WeakMap<object, number>()
let nextIdentity = 0
function identity(target: object): number {
  const id = identities.get(target) ?? ++nextIdentity
  identities.set(target, id)
  return id
}

export async function prepareReferences(
  selection: ReferenceSelection,
  owner: EditorContextOwner,
  workspace: typeof vscode.workspace,
  window: typeof vscode.window,
  signal?: AbortSignal,
): Promise<StoredEditorContextInput[]> {
  if (
    !workspace.isTrusted ||
    !selection.targets.length ||
    selection.targets.length > EDITOR_CONTEXT_LIMITS.maxItems
  )
    return unavailable()
  const guard = new WorkspacePathGuard(workspace)
  const allTabs = (): vscode.Tab[] => window.tabGroups.all.flatMap((group) => group.tabs)
  const current = window.activeTextEditor?.document.uri
  const base = (current && workspace.getWorkspaceFolder(current)) ?? workspace.workspaceFolders?.[0]
  const inputs = new Map<string, StoredEditorContextInput>()
  for (const target of selection.targets) {
    signal?.throwIfAborted()
    const uri = target instanceof vscode.Uri ? target : undefined
    let folder = base
    let relativePath: string
    let label: string
    let metadata: Record<string, unknown> = {}
    let reference: NonNullable<StoredEditorContextInput['reference']>
    let check: () => Promise<void>
    if (selection.source === 'terminals' || uri?.scheme === 'vscode-terminal') {
      const terminals = window.terminals
      const exact = terminals.find((item) => item === target)
      if (!exact && uri?.scheme !== 'vscode-terminal') return unavailable()
      const matching = terminals.filter((item) => item.name === uri?.fragment)
      const terminal =
        exact ??
        (await choose(
          matching.length ? matching : terminals,
          (item) => safeTitle(item.name, 'Terminal'),
          !matching.length,
        ))
      if (!terminal) return []
      const name = safeTitle(terminal.name, 'Terminal')
      const cwd = terminal.shellIntegration?.cwd
      const cwdFolder = cwd?.scheme === 'file' ? workspace.getWorkspaceFolder(cwd) : undefined
      folder = cwdFolder ?? base
      const pid = await terminal.processId.then(
        (value) => value,
        () => undefined,
      )
      metadata = {
        name,
        ...(typeof pid === 'number' && pid > 0 ? { pid } : {}),
        ...(cwd && cwdFolder
          ? {
              cwdInWorkspace:
                path.relative(cwdFolder.uri.fsPath, cwd.fsPath).split(path.sep).join('/') || '.',
            }
          : {}),
      }
      relativePath = 'terminal-' + identity(terminal) + '.txt'
      label = name
      reference = { kind: 'terminal', target: terminal }
      check = () =>
        window.terminals.includes(terminal) ? Promise.resolve() : Promise.reject(new Error('Terminal closed'))
    } else {
      if (!uri || !['file', 'vscode-browser'].includes(uri.scheme)) return unavailable()
      const browser = uri.scheme === 'vscode-browser'
      let tab: vscode.Tab | undefined
      if (selection.source === 'tabs' || browser) {
        const matching = allTabs().filter((item) => {
          const resource = tabUri(item)
          if (resource)
            return resource.with({ fragment: '' }).toString() === uri.with({ fragment: '' }).toString()
          return false
        })
        const candidates = matching.length
          ? matching
          : allTabs().filter(
              (item) => item.input === undefined && (browser || item.label === path.basename(uri.fsPath)),
            )
        const indexed = candidates.filter((item) => item.group.tabs.indexOf(item) === selection.editorIndex)
        tab = await choose(
          indexed.length ? indexed : candidates,
          (item) => safeTitle(item.label, 'Tab') + ' · ' + item.group.viewColumn,
        )
        if (!tab) return []
        metadata = {
          title: safeTitle(tab.label, browser ? 'Browser' : 'Tab'),
          group: tab.group.viewColumn,
          active: tab.isActive && tab.group.isActive,
        }
      }
      const chosen = tab
      if (browser && chosen) {
        relativePath = 'browser-' + identity(chosen) + '.txt'
        label = safeTitle(chosen.label, 'Browser')
        reference = { kind: 'browser', target: chosen }
        check = () =>
          allTabs().includes(chosen) ? Promise.resolve() : Promise.reject(new Error('Tab closed'))
      } else {
        if (uri.scheme !== 'file' || uri.query || uri.authority) return unavailable()
        const file = uri.with({ fragment: '' })
        const root = workspace.getWorkspaceFolder(file)
        if (!root || root.uri.scheme !== 'file') return unavailable()
        folder = root
        const isRoot = path.relative(root.uri.fsPath, file.fsPath) === ''
        relativePath = isRoot ? 'workspace-root' : guard.relativePath(root, file)
        const stat = await workspace.fs.stat(file)
        const type = stat.type
        if (type !== vscode.FileType.File && type !== vscode.FileType.Directory) return unavailable()
        label = isRoot ? root.name : relativePath
        reference = {
          kind: chosen ? 'tab' : type === vscode.FileType.Directory ? 'folder' : 'file',
          ...(chosen ? { target: chosen } : {}),
          ...(isRoot ? { root: true } : {}),
        }
        check = async () => {
          if (chosen && !allTabs().includes(chosen)) return unavailable()
          if (
            workspace.getWorkspaceFolder(file)?.uri.toString() !== root.uri.toString() ||
            (await workspace.fs.stat(file)).type !== type
          )
            return unavailable()
          const [actualRoot, actualFile] = await Promise.all([
            realpath(root.uri.fsPath),
            realpath(file.fsPath),
          ])
          if (!isPathWithin(actualRoot, actualFile)) return unavailable()
        }
      }
    }
    if (!folder) return unavailable()
    const id = workspaceFolderId(folder)
    const bytes = Buffer.from(JSON.stringify(metadata))
    const readCurrent = async (): Promise<{ bytes: Uint8Array }> => {
      if (!workspace.isTrusted) return unavailable()
      await check()
      return { bytes }
    }
    await readCurrent()
    inputs.set([id, referenceNamespace(reference), relativePath].join('\n'), {
      ...owner,
      workspaceFolderId: id,
      kind: 'file',
      reference: {
        ...reference,
        ...(selection.surfaceId === undefined ? {} : { surfaceId: selection.surfaceId }),
      },
      relativePath,
      label: label.slice(0, 512),
      bytes,
      mimeType: 'text/plain',
      readCurrent,
    })
  }
  return [...inputs.values()]
}
