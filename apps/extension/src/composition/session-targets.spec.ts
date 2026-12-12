import { it, expect, vi } from 'vitest'
import path from 'node:path'
import { registerFolder, resolveFolder, sessionTargets } from './session-targets.js'
vi.mock('vscode', () => ({ workspace: { isTrusted: true }, window: {} }))
function fixture(): {
  deps: Parameters<typeof sessionTargets>[0]
  signal: AbortSignal
  id: string
  cwd: string
  folders: { name: string; uri: { scheme: string; fsPath: string } }[]
  create: ReturnType<typeof vi.fn>
  list: ReturnType<typeof vi.fn>
  replace: () => void
} {
  const cwd = process.cwd()
  const folders = [{ name: 'Current', uri: { scheme: 'file', fsPath: cwd } }]
  const connection = {
    ownership: 'managed',
    endpoint: { host: '127.0.0.1', port: 5000, baseUrl: 'http://127.0.0.1:5000' },
  }
  let backend = { connection }
  const list = vi.fn().mockResolvedValue([])
  const create = vi.fn().mockResolvedValue({ id: 'w', path: cwd })
  const deps = {
    backendService: { requireBackend: () => backend },
    currentWorkspaceFolders: () => folders,
    workspaceUseCases: { create, list },
  } as unknown as Parameters<typeof sessionTargets>[0]
  const signal = new AbortController().signal
  const id = sessionTargets(deps, [])[0]!.id
  return {
    deps,
    signal,
    id,
    cwd,
    folders,
    create,
    list,
    replace: () => {
      backend = { connection }
    },
  }
}
it('lists and resolves opaque targets without registering, and refuses stale or forged ids', async () => {
  const { deps, id, signal, cwd, folders, create, replace } = fixture()
  expect(JSON.stringify(sessionTargets(deps, []))).not.toContain(JSON.stringify(cwd))
  expect(await resolveFolder(deps, id, false, signal)).toEqual({ cwd })
  expect(create).not.toHaveBeenCalled()
  await expect(resolveFolder(deps, cwd, false, signal)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' })
  folders[0]!.uri.fsPath = path.dirname(cwd)
  await expect(resolveFolder(deps, id, false, signal)).rejects.toThrow()
  folders[0]!.uri.fsPath = cwd
  replace()
  await expect(resolveFolder(deps, id, false, signal)).rejects.toThrow()
  folders.length = 0
  expect(sessionTargets(deps, [])).toMatchObject([{ kind: 'managed' }])
  expect(create).not.toHaveBeenCalled()
})
it('coalesces registration, rechecks the registry and refuses a changed draft target', async () => {
  const { deps, id, signal, cwd, create, list } = fixture()
  await Promise.all([registerFolder(deps, id, signal), registerFolder(deps, id, signal)])
  expect(create).toHaveBeenCalledOnce()
  list.mockResolvedValue([{ id: 'w', path: cwd }])
  expect(await registerFolder(deps, id, signal)).toMatchObject({ id: 'w' })
  await expect(resolveFolder(deps, id, false, signal)).rejects.toThrow()
  expect(create).toHaveBeenCalledOnce()
})
