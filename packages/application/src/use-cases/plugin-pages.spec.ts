import { expect, it, vi } from 'vitest'
import { PluginPages } from './plugin-pages.js'
import type { PluginPageRepository } from '@dsh-vscode/domain'

const call = { method: 'GET', path: '/demo/state' } as const
const signal = new AbortController().signal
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

it('binds edits to one open page and refuses overlapping or replayed writes', async () => {
  const invoke = vi.fn<PluginPageRepository['invoke']>()
  const pagesRepo: PluginPageRepository = {
    invoke,
    source: () => Promise.resolve('source'),
    list: vi.fn(),
    dispose: vi.fn(),
  }
  const pages = new PluginPages(() => pagesRepo)
  await pages.source('sidebar', 'entry', 'one', signal)
  let finish!: (json: string) => void
  invoke.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  const edit = {
    method: 'collection.write',
    namespace: 'items',
    change: { operation: 'delete', id: 'row' },
  } as const
  const pending = pages.invoke('sidebar', 'one', 1, edit, signal)
  const lifetime = invoke.mock.calls[0]?.[3]
  await expect(pages.invoke('sidebar', 'one', 2, edit, signal)).rejects.toThrow()
  await expect(pages.invoke('sidebar', 'one', 2, edit, signal)).rejects.toThrow()
  pages.close('sidebar')
  expect(lifetime?.aborted).toBe(true)
  finish('{"value":true}')
  await expect(pending).rejects.toThrow()
  expect(invoke).toHaveBeenCalledOnce()
})
