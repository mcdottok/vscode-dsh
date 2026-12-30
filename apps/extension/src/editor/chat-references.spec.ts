import path from 'node:path'
import * as vscode from 'vscode'
import { describe, expect, it, vi } from 'vitest'
import { prepareReferences, type ReferenceSelection } from './chat-references.js'
import { EditorContextStore } from './editor-context-store.js'

vi.mock('vscode', () => {
  class Uri {
    readonly authority = ''
    readonly query = ''
    constructor(
      readonly fsPath: string,
      readonly scheme = 'file',
      readonly fragment = '',
    ) {}
    static file(value: string): Uri {
      return new Uri(value)
    }
    with(): Uri {
      return new Uri(this.fsPath, this.scheme)
    }
    toString(): string {
      return this.scheme + ':' + this.fsPath
    }
  }
  return {
    Uri,
    FileType: { File: 1, Directory: 2 },
    env: { language: 'en' },
    window: { showQuickPick: vi.fn() },
  }
})
const owner = { ownerId: 'owner', ownerViewId: 'view', contextStoreGeneration: 1 }
const root = path.resolve('.')
const directory = vscode.Uri.file(path.join(root, 'apps'))
const file = vscode.Uri.file(path.join(root, 'package.json'))
const folder = { name: 'project', uri: vscode.Uri.file(root) }
type MockTerminal = { name: string; processId: Promise<number>; shellIntegration: { cwd: vscode.Uri } }
function fixture(): {
  store: EditorContextStore
  workspace: { isTrusted: boolean }
  tabs: unknown[]
  terminal: MockTerminal
  terminals: MockTerminal[]
  capture: (selection: ReferenceSelection) => Promise<string[]>
  send: (contextRefs: string[]) => Promise<string[]>
} {
  const store = new EditorContextStore()
  const terminal = { name: 'Build', processId: Promise.resolve(4321), shellIntegration: { cwd: directory } }
  const terminals = [terminal]
  const tabs = [
    { input: { uri: file }, label: 'package.json', isActive: false },
    { input: undefined, label: 'https://example.test/secret', isActive: true },
  ]
  const group = { viewColumn: 2, isActive: true, tabs }
  for (const tab of tabs) Object.assign(tab, { group })
  const workspace = {
    isTrusted: true,
    workspaceFolders: [folder],
    getWorkspaceFolder: (uri: vscode.Uri) => (uri.fsPath.startsWith(root) ? folder : undefined),
    fs: { stat: vi.fn((uri: vscode.Uri) => Promise.resolve({ type: uri.fsPath === file.fsPath ? 1 : 2 })) },
  }
  const window = { terminals, tabGroups: { all: [group] } }
  const capture = async (selection: ReferenceSelection): Promise<string[]> => {
    const inputs = await prepareReferences(
      selection,
      owner,
      workspace as unknown as typeof vscode.workspace,
      window as unknown as typeof vscode.window,
    )
    return store.captureBatch(inputs).map((item) => item.ref.contextRef)
  }
  const send = async (contextRefs: string[]): Promise<string[]> => {
    const items = await store.resolveForPrompt({
      ...owner,
      contextRefs,
      sessionId: 'chat',
      backendInstanceId: 'service',
      connectionGeneration: 1,
      promptPathFor: (value) => {
        if (value.endsWith('.txt')) throw Error('not a real file')
        return value === '.' ? '..' : '../' + value
      },
    })
    return items.map((item) => Buffer.from(item.attachment.uri.split(',')[1]!, 'base64').toString('utf8'))
  }
  return { capture, send, workspace, store, tabs, terminal, terminals }
}
describe('chat references', () => {
  it('isolates references between chat surfaces and clears them on disposal', async () => {
    const { capture, store } = fixture()
    const refs = await capture({ source: 'resources', targets: [file], surfaceId: 'editor' })
    const sidebar = { ...owner, surfaceId: 'sidebar' }
    expect(await store.list(sidebar)).toHaveLength(0)
    expect(await store.list({ ...owner, surfaceId: 'editor' })).toHaveLength(1)
    expect(() => store.release(refs, sidebar)).toThrow()
    store.clearReferences('editor')
    expect(store.size).toBe(0)
  })
  it('adds and deduplicates file, folder and root references without opening a document', async () => {
    const { capture, send, store } = fixture()
    const targets = [file, directory, folder.uri, file]
    const refs = await capture({ source: 'resources', targets })
    expect(await capture({ source: 'resources', targets })).toEqual(refs)
    expect(store.size).toBe(3)
    expect(await send(refs)).toEqual([
      'VS Code reference (file): "../package.json" {}',
      'VS Code reference (folder): "../apps" {}',
      'VS Code reference (folder): ".." {}',
    ])
  })
  it('keeps a real file and a terminal with the same virtual path separate', async () => {
    const { capture, store, terminal } = fixture()
    await capture({ source: 'terminals', targets: [terminal] })
    const [item] = await store.list(owner)
    const pathName = item!.ref.relativePath
    store.capture({
      ...owner,
      workspaceFolderId: item!.ref.workspaceFolderId,
      kind: 'file',
      relativePath: pathName,
      label: pathName,
      reference: { kind: 'file' },
      bytes: Buffer.from('{}'),
      mimeType: 'text/plain',
    })
    expect(store.size).toBe(2)
  })
  it('preserves a draft on untrusted or invalid multi-selection', async () => {
    const { capture, workspace, store } = fixture()
    await capture({ source: 'resources', targets: [file] })
    await expect(
      capture({ source: 'resources', targets: [directory, vscode.Uri.file(path.resolve('..', 'outside'))] }),
    ).rejects.toThrow()
    workspace.isTrusted = false
    await expect(capture({ source: 'resources', targets: [directory] })).rejects.toThrow()
    expect(store.size).toBe(1)
  })
  it('binds the clicked inactive tab and invalidates it on close', async () => {
    const { capture, send, store, tabs } = fixture()
    const refs = await capture({ source: 'tabs', targets: [file], editorIndex: 0 })
    expect((await store.list(owner))[0]?.ref.referenceKind).toBe('tab')
    tabs.shift()
    expect((await store.list(owner))[0]?.stale).toBe(true)
    await expect(send(refs)).rejects.toMatchObject({ code: 'CONTEXT_STALE' })
  })
  it('keeps terminal identity out of previews and uses only the relative cwd when sending', async () => {
    const { capture, send, store, terminal, terminals } = fixture()
    const refs = await capture({ source: 'terminals', targets: [terminal] })
    const drag = Object.assign(vscode.Uri.file('term'), { scheme: 'vscode-terminal', fragment: 'Build' })
    expect(await capture({ source: 'terminals', targets: [drag] })).toEqual(refs)
    expect(JSON.stringify(await store.list(owner))).not.toContain('"pid"')
    await expect(store.preview(refs[0]!, owner)).rejects.toThrow()
    const [text] = await send(refs)
    expect(text).toContain('"pid":4321')
    expect(text).toContain('"cwdInWorkspace":"apps"')
    expect(text).not.toContain(root)
    terminals.pop()
    expect((await store.list(owner))[0]?.stale).toBe(true)
  })
  it('omits browser URLs and marks closed browser tabs stale', async () => {
    const { capture, send, store, tabs } = fixture()
    const browser = Object.assign(vscode.Uri.file('browser'), { scheme: 'vscode-browser' })
    const refs = await capture({ source: 'tabs', targets: [browser], editorIndex: 1 })
    const [text] = await send(refs)
    expect(text).toContain('"group":2')
    expect(text).not.toContain('example.test')
    tabs.pop()
    expect((await store.list(owner))[0]?.stale).toBe(true)
  })
})
