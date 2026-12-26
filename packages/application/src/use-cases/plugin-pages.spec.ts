import { expect, it, vi } from 'vitest'
import { PluginPages, type ConfirmPluginPageWrite } from './plugin-pages.js'
import type { PluginPageRepository } from '@dsh-vscode/domain'

const call = { method: 'GET', path: '/demo/state' } as const
const signal = new AbortController().signal
const update = {
  method: 'collection.write',
  namespace: 'items',
  change: { operation: 'update', id: 'row', fields: { title: 'edited' } },
  operationId: crypto.randomUUID(),
} as const
const remove = {
  method: 'collection.write',
  namespace: 'items',
  change: { operation: 'delete', id: 'row' },
  operationId: crypto.randomUUID(),
} as const

it('isolates surfaces, rejects probe calls and drops duplicate, superseded and late replies', async () => {
  const invoke = vi.fn<PluginPageRepository['invoke']>().mockResolvedValue('{}')
  const repository: PluginPageRepository = {
    source: () => Promise.resolve('client'),
    invoke,
    dispose: vi.fn(),
    list: () => Promise.resolve([]),
  }
  let current: PluginPageRepository | undefined = repository
  const pages = new PluginPages(() => current)
  await pages.source('side', 'ref', undefined, signal)
  await expect(pages.invoke('side', 'first', 1, call, signal)).rejects.toThrow()
  await pages.source('side', 'ref', 'first', signal)
  await expect(pages.invoke('editor', 'first', 1, call, signal)).rejects.toThrow()
  let finish!: (json: string) => void
  invoke.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  const first = pages.invoke('side', 'first', 1, call, signal)
  await expect(pages.invoke('side', 'first', 1, call, signal)).rejects.toThrow()
  await pages.source('side', 'ref', 'second', signal)
  expect(invoke.mock.calls[0]?.[2]?.aborted).toBe(true)
  finish('{}')
  await expect(first).rejects.toThrow()
  pages.close('side', 'first')
  await expect(pages.invoke('side', 'second', 1, call, signal)).resolves.toBe('{}')
  current = { ...repository }
  await expect(pages.invoke('side', 'second', 2, call, signal)).rejects.toThrow()
  current = undefined
  expect(await pages.list('en', signal)).toEqual([])
  expect(invoke).toHaveBeenCalledTimes(2)
})
it('does not admit an opening page when it closes before its bundle arrives', async () => {
  let finish!: (source: string) => void
  const repo: PluginPageRepository = {
    source: () =>
      new Promise((resolve) => {
        finish = resolve
      }),
    invoke: vi.fn(),
    dispose: vi.fn(),
    list: vi.fn(),
  }
  const pages = new PluginPages(() => repo)
  const pending = pages.source('side', 'ref', 'view', signal)
  pages.close('side')
  finish('client')
  await expect(pending).rejects.toThrow()
  await expect(pages.invoke('side', 'view', 1, call, signal)).rejects.toThrow()
})

it('confirms the first edit once per open page, but every deletion', async () => {
  const invoke = vi.fn<PluginPageRepository['invoke']>().mockResolvedValue('{"value":{"id":"row"}}')
  const pagesRepo: PluginPageRepository = {
    invoke,
    source: () => Promise.resolve('source'),
    list: vi.fn(),
    dispose: vi.fn(),
  }
  const confirm = vi.fn<ConfirmPluginPageWrite>().mockResolvedValue(true)
  const pages = new PluginPages(() => pagesRepo, confirm)
  await pages.source('sidebar', 'entry', 'one', signal)
  await expect(pages.invoke('sidebar', 'one', 1, update, signal)).resolves.toContain('"row"')
  expect(confirm).toHaveBeenCalledOnce()
  expect(confirm).toHaveBeenLastCalledWith(
    { namespace: 'items', change: update.change },
    expect.any(AbortSignal),
  )
  expect(confirm.mock.calls[0]?.[1].aborted).toBe(false)
  const second = { ...update, operationId: crypto.randomUUID() } as const
  await pages.invoke('sidebar', 'one', 2, second, signal)
  expect(confirm).toHaveBeenCalledOnce()
  confirm.mockResolvedValueOnce(false)
  await expect(pages.invoke('sidebar', 'one', 3, remove, signal)).rejects.toMatchObject({ code: 'declined' })
  expect(invoke).toHaveBeenCalledTimes(2)
  expect(confirm).toHaveBeenLastCalledWith(
    { namespace: 'items', change: remove.change },
    expect.any(AbortSignal),
  )
  await expect(pages.invoke('sidebar', 'one', 4, remove, signal)).resolves.toContain('"row"')
  expect(confirm).toHaveBeenCalledTimes(3)
  expect(invoke).toHaveBeenCalledTimes(3)
  await pages.source('sidebar', 'entry', 'two', signal)
  await pages.invoke('sidebar', 'two', 1, second, signal)
  expect(confirm).toHaveBeenCalledTimes(4)
})

it('does not remember a declined first edit and preserves native confirmation failures', async () => {
  const invoke = vi.fn<PluginPageRepository['invoke']>().mockResolvedValue('{"value":{"id":"row"}}')
  const pagesRepo: PluginPageRepository = {
    invoke,
    source: () => Promise.resolve('source'),
    list: vi.fn(),
    dispose: vi.fn(),
  }
  const confirm = vi.fn<ConfirmPluginPageWrite>().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  const pages = new PluginPages(() => pagesRepo, confirm)
  await pages.source('sidebar', 'entry', 'one', signal)
  await expect(pages.invoke('sidebar', 'one', 1, update, signal)).rejects.toMatchObject({ code: 'declined' })
  expect(invoke).not.toHaveBeenCalled()
  await expect(pages.invoke('sidebar', 'one', 2, update, signal)).resolves.toContain('"row"')
  expect(confirm).toHaveBeenCalledTimes(2)
  const failure = new Error('native dialog unavailable')
  confirm.mockRejectedValueOnce(failure)
  const deletion = { ...remove, operationId: crypto.randomUUID() } as const
  await expect(pages.invoke('sidebar', 'one', 3, deletion, signal)).rejects.toMatchObject({
    code: 'unavailable',
    cause: failure,
  })
  expect(invoke).toHaveBeenCalledOnce()
})

it('aborts a pending native confirmation without dispatching a write', async () => {
  const invoke = vi.fn<PluginPageRepository['invoke']>().mockResolvedValue('{"value":{"id":"row"}}')
  const pagesRepo: PluginPageRepository = {
    invoke,
    source: () => Promise.resolve('source'),
    list: vi.fn(),
    dispose: vi.fn(),
  }
  let decide!: (approved: boolean) => void
  const confirm = vi.fn<ConfirmPluginPageWrite>(
    (_prompt, pendingSignal) =>
      new Promise((resolve) => {
        decide = resolve
        pendingSignal.addEventListener('abort', () => decide(true), { once: true })
      }),
  )
  const pages = new PluginPages(() => pagesRepo, confirm)
  const request = new AbortController()
  await pages.source('sidebar', 'entry', 'one', signal)
  const pending = pages.invoke('sidebar', 'one', 1, update, request.signal)
  await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce())
  const modalSignal = confirm.mock.calls[0]?.[1]
  pages.close('sidebar', 'one')
  await expect(pending).rejects.toThrow()
  expect(modalSignal?.aborted).toBe(true)
  expect(invoke).not.toHaveBeenCalled()
  await pages.source('sidebar', 'entry', 'two', signal)
  const second = pages.invoke('sidebar', 'two', 1, update, request.signal)
  request.abort()
  await expect(second).rejects.toThrow()
  expect(invoke).not.toHaveBeenCalled()
})

it('binds edits to one open page and refuses overlapping calls or replayed sequences', async () => {
  const invoke = vi.fn<PluginPageRepository['invoke']>()
  const pagesRepo: PluginPageRepository = {
    invoke,
    source: () => Promise.resolve('source'),
    list: vi.fn(),
    dispose: vi.fn(),
  }
  const confirm = vi.fn<ConfirmPluginPageWrite>().mockResolvedValue(true)
  const pages = new PluginPages(() => pagesRepo, confirm)
  await pages.source('sidebar', 'entry', 'one', signal)
  let finish!: (json: string) => void
  invoke.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  const pending = pages.invoke('sidebar', 'one', 1, remove, signal)
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledOnce())
  const lifetime = invoke.mock.calls[0]?.[3]
  await expect(pages.invoke('sidebar', 'one', 2, call, signal)).rejects.toMatchObject({ code: 'conflict' })
  await expect(pages.invoke('sidebar', 'one', 2, remove, signal)).rejects.toMatchObject({
    code: 'unavailable',
  })
  pages.close('sidebar')
  expect(lifetime?.aborted).toBe(true)
  finish('{"value":true}')
  await expect(pending).rejects.toThrow()
  expect(invoke).toHaveBeenCalledOnce()
})

it('rejects a write behind pending reads and a second edit awaiting confirmation', async () => {
  let finish!: (json: string) => void
  const invoke = vi.fn<PluginPageRepository['invoke']>().mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  const pagesRepo: PluginPageRepository = {
    invoke,
    source: () => Promise.resolve('source'),
    list: vi.fn(),
    dispose: vi.fn(),
  }
  const confirm = vi.fn<ConfirmPluginPageWrite>().mockResolvedValue(true)
  const pages = new PluginPages(() => pagesRepo, confirm)
  await pages.source('sidebar', 'entry', 'one', signal)
  const read = pages.invoke('sidebar', 'one', 1, call, signal)
  await expect(pages.invoke('sidebar', 'one', 2, update, signal)).rejects.toMatchObject({ code: 'conflict' })
  finish('{}')
  await expect(read).resolves.toBe('{}')
  expect(confirm).not.toHaveBeenCalled()
  invoke.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
  const pending = pages.invoke('sidebar', 'one', 3, remove, signal)
  await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce())
  await expect(pages.invoke('sidebar', 'one', 4, update, signal)).rejects.toMatchObject({ code: 'conflict' })
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(2))
  finish('{"value":true}')
  await expect(pending).resolves.toBe('{"value":true}')
  expect(invoke).toHaveBeenCalledTimes(2)
})
