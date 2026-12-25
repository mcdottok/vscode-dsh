// @vitest-environment jsdom
import { render, screen, fireEvent, cleanup, renderHook, waitFor } from '@testing-library/react'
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
  expect(result.current).toEqual([entry])
  rerender({ active: true, state: { ...store, backend: { kind: 'idle' } } })
  expect(result.current).toBeUndefined()
  expect(runPage).toHaveBeenCalledTimes(2)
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
