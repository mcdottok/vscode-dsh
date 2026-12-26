// @vitest-environment jsdom
import { act, render, screen, fireEvent, cleanup, renderHook, waitFor } from '@testing-library/react'
import { it, expect, afterEach, vi } from 'vitest'
import { PluginPageDrawer, usePageDirectory } from './PluginPages.js'
import { runPage, type OpenPage } from './sandbox.js'
import type { AppStore } from '../../app/store.js'
import { createInitialState } from '../../app/store/initial-state.js'
vi.mock('./sandbox.js', () => ({ runPage: vi.fn() }))
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})
const entry = { moduleName: 'example', title: 'Activity', ref: 'fixture' }
const page: OpenPage = { entry, view: 'one', generation: '0-0-en', status: 'loading' }
function fixture(): AppStore {
  return {
    ...createInitialState({}),
    backend: { kind: 'connected' },
    pageDirectory: { entries: [entry], generation: page.generation },
    openPluginPage: vi.fn(),
    setDrawer: vi.fn(),
    updatePluginPage: vi.fn(),
    setPageDirectory: vi.fn(),
    sendPage: vi
      .fn()
      .mockResolvedValue({ kind: 'list', entries: [entry, { moduleName: 'unavailable', ref: 'other' }] }),
  } as unknown as AppStore
}
it('probes only when visible, skips an incompatible plugin and clears on disconnect', async () => {
  const store = fixture()
  vi.mocked(runPage).mockResolvedValueOnce(entry).mockRejectedValueOnce(new Error('Missing module'))
  const publish = vi.spyOn(store, 'setPageDirectory')
  const state: AppStore = { ...store, pageDirectory: undefined }
  const { result, rerender } = renderHook(
    ({ active, state }) => usePageDirectory(store, state, active, 'en'),
    { initialProps: { active: false, state } },
  )
  expect(store.sendPage).not.toHaveBeenCalled()
  rerender({ active: true, state })
  await waitFor(() => expect(publish).toHaveBeenCalledWith(page.generation, [entry]))
  rerender({ active: true, state: store })
  expect(result.current?.entries).toEqual([entry])
  rerender({ active: true, state: { ...store, backend: { kind: 'idle' } } })
  expect(result.current).toBeUndefined()
  expect(runPage).toHaveBeenCalledTimes(2)
})
it('retries missing Desktop resources on reopen without claiming a sidebar registration', async () => {
  const store = fixture()
  const publish = vi.spyOn(store, 'setPageDirectory')
  const state: AppStore = { ...store, pageDirectory: undefined }
  vi.mocked(runPage).mockRejectedValue(new Error('Module unavailable'))
  const { rerender } = renderHook(({ active, current }) => usePageDirectory(store, current, active, 'en'), {
    initialProps: { active: true, current: state },
  })
  await waitFor(() => expect(publish).toHaveBeenCalledWith(page.generation, [], 'unavailable'))
  const current: AppStore = {
    ...store,
    pageDirectory: { generation: page.generation, entries: [], status: 'unavailable' },
  }
  rerender({ active: false, current })
  rerender({ active: true, current })
  await waitFor(() => expect(store.sendPage).toHaveBeenCalledTimes(2))
})
it('keeps non-page plugins hidden when scripts load successfully', async () => {
  const store = fixture()
  const publish = vi.spyOn(store, 'setPageDirectory')
  vi.mocked(store.sendPage)
    .mockResolvedValueOnce({ kind: 'list', entries: [entry] })
    .mockResolvedValue({ kind: 'source', source: 'register()' })
  vi.mocked(runPage).mockImplementation(async (candidate, _locale, send) => {
    await send({ type: 'plugin.page.source', requestId: 'probe', payload: { ref: candidate.ref } })
    throw new Error('No main slot')
  })
  renderHook(() => usePageDirectory(store, { ...store, pageDirectory: undefined }, true, 'en'))
  await waitFor(() => expect(publish).toHaveBeenCalledWith(page.generation, []))
})
it('keeps an open page visible with a scoped restriction and clears it on navigation', () => {
  const store = fixture()
  vi.mocked(runPage).mockImplementation((candidate, _locale, _send, _signal, target) => {
    if (target?.view === 'one') target.notice?.('private')
    return Promise.resolve(candidate)
  })
  const { rerender } = render(
    <PluginPageDrawer store={store} state={store} page={{ ...page, status: 'ready' }} />,
  )
  expect(screen.getByRole('status').textContent).toContain('credentials')
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByRole('dialog').querySelector('.dsh-plugin-page__body')?.hasAttribute('hidden')).toBe(
    false,
  )
  rerender(<PluginPageDrawer store={store} state={store} page={{ ...page, view: 'two', status: 'ready' }} />)
  expect(screen.queryByRole('status')).toBeNull()
})
it('renders the page shell, isolates errors, retries and aborts old instances on navigation and reconnect', () => {
  const store = fixture()
  vi.mocked(runPage).mockResolvedValue(entry)
  const open = vi.spyOn(store, 'openPluginPage'),
    close = vi.spyOn(store, 'setDrawer')
  const { rerender } = render(<PluginPageDrawer store={store} state={store} page={page} />)
  expect(screen.getByRole('dialog', { name: entry.title })).toBeTruthy()
  expect(screen.getByRole('status').textContent).toContain('Loading')
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close plugin page' }))
  rerender(<PluginPageDrawer store={store} state={store} page={{ ...page, status: 'denied' }} />)
  expect(screen.getByRole('alert').textContent).toContain('route')
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(open).toHaveBeenCalledWith(entry)
  expect(runPage).toHaveBeenCalledTimes(1)
  const reopened = { ...page, view: 'two' }
  rerender(<PluginPageDrawer store={store} state={store} page={reopened} />)
  expect(vi.mocked(runPage).mock.calls[0]?.[3].aborted).toBe(true)
  rerender(<PluginPageDrawer store={store} state={{ ...store, connectionEpoch: 1 }} page={reopened} />)
  expect(vi.mocked(runPage).mock.calls[1]?.[3].aborted).toBe(true)
  expect(screen.getByRole('alert')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Close plugin page' }))
  expect(close).toHaveBeenCalledWith(undefined)
})

it('requests page-scoped editing and cancels a pending deletion on exit', async () => {
  const store = fixture()
  vi.mocked(runPage).mockResolvedValue(entry)
  const { unmount } = render(
    <PluginPageDrawer store={store} state={store} page={{ ...page, status: 'ready' }} />,
  )
  const [, , , signal, target] = vi.mocked(runPage).mock.calls[0]!
  let decision: Promise<boolean> | undefined
  act(() => {
    decision = target?.confirmWrite?.({ operation: 'create', fields: { name: 'row' } }, signal)
  })
  expect(screen.getByRole('alert').textContent).toContain(entry.moduleName)
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }))
  fireEvent.click(screen.getByRole('button', { name: 'Allow editing' }))
  await expect(decision).resolves.toBe(true)
  act(() => {
    decision = target?.confirmWrite?.({ operation: 'delete', id: 'row-1' }, signal)
  })
  expect(screen.getByRole('alert').textContent).toContain('row-1')
  expect(screen.getByRole('button', { name: 'Confirm deletion' })).toBeTruthy()
  unmount()
  await expect(decision).resolves.toBe(false)
})
