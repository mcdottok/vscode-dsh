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
