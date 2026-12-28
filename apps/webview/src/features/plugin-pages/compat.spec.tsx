// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi, type Mock } from 'vitest'
import { mountMain } from './compat.js'
import { frameTheme } from './frame-theme.js'

const id = '@fixture/board'
const descriptor = {
  namespace: 'items',
  service: 'items',
  method: 'list',
  parameters: [],
  invocation: { kind: 'direct' },
  result: { mode: 'src-json' },
}
interface Context {
  get(name: 'slots'): {
    inject(name: string, callback: () => void): void
    register(
      slot: { name: string; key?: string; id?: string; label?: string },
      component: () => React.ReactElement,
    ): void
  }
  remote: {
    $mount(value: unknown): unknown
    items: {
      list(): Promise<unknown>
      remove(): Promise<unknown>
      create(fields: unknown): Promise<unknown>
      update(id: string, patch: unknown): Promise<unknown>
      delete(id: string): Promise<unknown>
      watch(): AsyncGenerator<unknown>
    }
  }
  inject(names: string[], callback: () => Promise<void>): void
}
let dispose: (() => void) | undefined
beforeEach(() => {
  document.body.innerHTML = '<div id="root"></div>'
})
afterEach(() => {
  dispose?.()
  dispose = undefined
  document.body.replaceChildren()
})

interface Fixture {
  registered: Mock
  write: Mock
  list: Mock
  unsupported: Mock
  fail: Mock
  release: Mock
  service: () => Context['remote']['items'] | undefined
}

function setup(probe: boolean, owner = id, refresh?: Mock): Fixture {
  const registered = vi.fn(),
    write = vi.fn().mockResolvedValue({ value: { id: 'a' } }),
    list = vi.fn().mockResolvedValue([{ title: 'example' }]),
    unsupported = vi.fn(),
    fail = vi.fn()
  const release = vi.fn()
  let service: Context['remote']['items'] | undefined
  dispose = mountMain(
    id,
    (register) =>
      register({
        id,
        factory: (require) => {
          require('react/jsx-runtime')
          require('react-dom')
          require('@deepseek-ai/dsh-client-ui-primitives')
          return {
            inject: ['slots', 'remote'],
            apply(context) {
              const ctx = context as unknown as Context
              context.effect(() => release)
              const slots = ctx.get('slots')
              const result = ctx.remote.$mount({
                package: owner,
                descriptors: [
                  descriptor,
                  { ...descriptor, method: 'update', parameters: [{ wire: 'id' }, { wire: 'patch' }] },
                  { ...descriptor, method: 'create', parameters: [{ wire: 'input' }] },
                ],
              })
              ctx.inject(['remote.items'], async () => {
                await result
                service = ctx.remote.items
                slots.inject('main', () =>
                  slots.register({ name: 'main', key: 'board' }, () => <main>Board</main>),
                )
                slots.inject('sidebar.panellist', () =>
                  slots.register({ name: 'sidebar.panellist', id: 'board', label: 'Tasks' }, () => {
                    throw new Error('unavailable icon')
                  }),
                )
              })
            },
          }
        },
      }),
    fail,
    { probe, registered, list, write, unsupported, ...(refresh ? { refresh } : {}) },
  )
  return { registered, list, write, unsupported, fail, release, service: () => service }
}
async function flushMicrotasks(): Promise<void> {
  for (let turn = 0; turn < 12; turn++) await Promise.resolve()
}
it('shares only opaque semantic colors with the frame stylesheet', () => {
  try {
    document.body.style.setProperty('--dsh-success', '#123456')
    document.body.style.setProperty('--dsh-danger', 'url(https://example.invalid)')
    document.body.style.setProperty('--dsh-warning', 'rgba(1, 2, 3, 0)')
    const css = frameTheme()
    expect(css).toContain('--dsw-alias-state-success-primary: #123456')
    expect(css).not.toContain('example.invalid')
    expect(css).not.toContain('rgba(')
  } finally {
    for (const name of ['--dsh-success', '--dsh-danger', '--dsh-warning'])
      document.body.style.removeProperty(name)
  }
})
it('waits for paired slots and uses a fallback icon without requesting data in discovery', async () => {
  const test = setup(true)
  await vi.waitFor(() => expect(test.registered).toHaveBeenCalledWith('Tasks', undefined))
  await test.service()?.list()
  expect(test.list).not.toHaveBeenCalled()
  expect(document.querySelector('main')).toBeNull()
  dispose?.()
  dispose?.()
  expect(test.release).toHaveBeenCalledOnce()
  expect(test.fail).not.toHaveBeenCalled()
})
it('renders the registered page and shares one list read without forwarding other operations', async () => {
  const test = setup(false)
  await vi.waitFor(() => expect(document.querySelector('main')?.textContent).toBe('Board'))
  const collection = test.service()!
  const [result] = await Promise.all([collection.list(), collection.list()])
  expect(result).toEqual({ ok: true, value: [{ title: 'example' }] })
  expect(test.list).toHaveBeenCalledExactlyOnceWith('items')
  await expect(collection.remove()).resolves.toMatchObject({ ok: false })
  expect(test.unsupported).toHaveBeenCalledOnce()
  expect(test.fail).not.toHaveBeenCalled()
})
it('rejects a collection contribution from a different package', () => {
  expect(() => setup(false, '@fixture/other')).toThrow('Unsupported collection')
})
it.each([true, false])('isolates editor tabs, workspace files and timer lifetime (probe=%s)', (probe) => {
  vi.useFakeTimers()
  try {
    const tick = vi.fn(),
      registered = vi.fn(),
      standalone = vi.fn(),
      fail = vi.fn()
    dispose = mountMain(
      id,
      (load) =>
        load({
          id,
          factory: () => ({
            inject: ['slots', 'sidebarRightTabs', 'sidebarRight', 'timer', 'remote', 'remote.workspaceFiles'],
            apply(context) {
              const ctx = context as unknown as {
                slots: ReturnType<Context['get']>
                sidebarRightTabs: { register(tab: { id: string }): () => void }
                sidebarRight: object
                remote: object
                interval: (enter: () => void, delay: number) => () => void
                timeout: (enter: () => void, delay: number) => () => void
              }
              expect(ctx.remote).not.toHaveProperty('workspaceFiles')
              expect(ctx.sidebarRight).not.toHaveProperty('openResource')
              context.effect(() => ctx.sidebarRightTabs.register({ id: 'editor' }))
              ctx.slots.inject('sidebar.right.pane.tab', () => {
                throw new Error('Should not mount')
              })
              ctx.slots.register({ name: 'main', key: 'examples' }, () => <main>Examples</main>)
              ctx.slots.register({ name: 'sidebar.panellist', id: 'examples', label: 'Examples' }, () => (
                <span />
              ))
              ctx.interval(tick, 100)
              ctx.timeout(tick, 50)
            },
          }),
        }),
      fail,
      { probe, registered, standalone },
    )
    vi.advanceTimersByTime(120)
    expect(registered).toHaveBeenCalledTimes(probe ? 1 : 0)
    expect(standalone).toHaveBeenCalledTimes(probe ? 0 : 1)
    expect(tick).toHaveBeenCalledTimes(probe ? 0 : 2)
    dispose()
    vi.advanceTimersByTime(200)
    expect(tick).toHaveBeenCalledTimes(probe ? 0 : 2)
    expect(fail).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
  }
})

it('requires both declarations, signals local refresh and closes pending watchers', async () => {
  const test = setup(false)
  await vi.waitFor(() => expect(test.service()).toBeDefined())
  const service = test.service()!
  const fields = { name: 'card' }
  await service.list()
  await expect(service.create(fields)).resolves.toMatchObject({ ok: false })
  expect(test.write).not.toHaveBeenCalled()
  test.list.mockResolvedValue({ items: [], operations: ['create', 'delete'] })
  await expect(service.list()).resolves.toEqual({ ok: true, value: [] })
  await expect(service.delete('a')).resolves.toMatchObject({ ok: false })
  const watch = service.watch()
  const changed = watch.next()
  await expect(service.create({ ...fields, optional: undefined })).resolves.toEqual({
    ok: true,
    value: { id: 'a' },
  })
  expect(test.write).toHaveBeenCalledOnce()
  expect(test.write.mock.calls[0]?.[0]).toBe('items')
  expect(test.write.mock.calls[0]?.[1]).toEqual({ operation: 'create', fields })
  expect(test.write.mock.calls[0]?.[2]).toMatch(
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u,
  )
  await expect(changed).resolves.toMatchObject({ done: false })
  const closed = watch.next()
  dispose?.()
  await expect(closed).resolves.toMatchObject({ done: true })
  await expect(service.create(fields)).resolves.toMatchObject({ ok: false })
  expect(test.write).toHaveBeenCalledOnce()
})

it('waits for list permissions when a user saves before the initial read settles', async () => {
  const test = setup(false)
  await vi.waitFor(() => expect(test.service()).toBeDefined())
  const service = test.service()!
  let reply!: (value: unknown) => void
  test.list.mockReturnValue(
    new Promise((resolve) => {
      reply = resolve
    }),
  )
  const read = service.list()
  const create = service.create({ title: 'early' })
  expect(test.write).not.toHaveBeenCalled()
  reply({ items: [], operations: ['create'] })
  await read
  await expect(create).resolves.toMatchObject({ ok: true })
  expect(test.write).toHaveBeenCalledOnce()
})

it('shares simultaneous identical updates without replaying writes or merging other records', async () => {
  const test = setup(false)
  await vi.waitFor(() => expect(test.service()).toBeDefined())
  const service = test.service()!
  test.list.mockResolvedValue({ items: [{ id: 'a' }], operations: ['update'] })
  await service.list()
  let reply!: (value: unknown) => void
  test.write.mockReturnValueOnce(
    new Promise((resolve) => {
      reply = resolve
    }),
  )
  const first = service.update('a', { text: 'value' })
  const second = service.update('a', { text: 'value' })
  await expect(service.update('b', { text: 'value' })).resolves.toMatchObject({ ok: false })
  await expect(service.update('a', { text: 'other' })).resolves.toMatchObject({ ok: false })
  reply({ value: { id: 'a' } })
  for (const call of [first, second]) await expect(call).resolves.toMatchObject({ ok: true })
  expect(test.write).toHaveBeenCalledOnce()
  await service.update('a', { text: 'value' })
  expect(test.write).toHaveBeenCalledTimes(2)
})

it('polls only with an active watcher, reports external data changes and follows server permissions', async () => {
  const before = { items: [{ id: 'a', title: 'before' }], operations: ['update'] }
  const after = { items: [{ id: 'a', title: 'after' }], operations: [] }
  const later = { items: [{ id: 'a', title: 'later' }], operations: ['update'] }
  const refresh = vi.fn().mockResolvedValue(before)
  const test = setup(false, id, refresh)
  await vi.waitFor(() => expect(document.querySelector('main')?.textContent).toBe('Board'))
  const service = test.service()!
  test.list.mockResolvedValue(before)
  await service.list()
  vi.useFakeTimers()
  try {
    await vi.advanceTimersByTimeAsync(4000)
    await flushMicrotasks()
    expect(refresh).not.toHaveBeenCalled()
    refresh.mockResolvedValueOnce(after)
    const watch = service.watch()
    const changed = watch.next()
    await vi.advanceTimersByTimeAsync(2000)
    await flushMicrotasks()
    await expect(changed).resolves.toMatchObject({ done: false })
    expect(refresh).toHaveBeenCalledExactlyOnceWith('items')
    await expect(service.update('a', { title: 'lost permission' })).resolves.toEqual({
      ok: false,
      error: { message: 'Unsupported' },
    })
    expect(test.write).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(4000)
    await flushMicrotasks()
    expect(refresh).toHaveBeenCalledOnce()

    const unchanged = watch.next()
    refresh.mockResolvedValueOnce(after)
    await vi.advanceTimersByTimeAsync(2000)
    await flushMicrotasks()
    expect(refresh).toHaveBeenCalledTimes(2)
    let settled = false
    void unchanged.then(() => (settled = true))
    await flushMicrotasks()
    expect(settled).toBe(false)
    refresh.mockResolvedValueOnce(later)
    await vi.advanceTimersByTimeAsync(2000)
    await flushMicrotasks()
    await expect(unchanged).resolves.toMatchObject({ done: false })
    expect(refresh).toHaveBeenCalledTimes(3)
    await watch.return(undefined)
    await expect(service.update('a', { title: 'restored' })).resolves.toMatchObject({ ok: true })
    expect(test.write).toHaveBeenCalledOnce()
  } finally {
    dispose?.()
    vi.useRealTimers()
  }
})

it('keeps the previous permissions after a failed background refresh and pauses polling while hidden', async () => {
  const initial = { items: [{ id: 'a' }], operations: ['update'] }
  const resolved = { items: [{ id: 'a', title: 'server changed' }], operations: ['update'] }
  const refresh = vi
    .fn()
    .mockResolvedValue(initial)
    .mockRejectedValueOnce(new Error('temporary transport failure'))
  const test = setup(false, id, refresh)
  await vi.waitFor(() => expect(document.querySelector('main')?.textContent).toBe('Board'))
  const service = test.service()!
  test.list.mockResolvedValue(initial)
  await service.list()
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  vi.useFakeTimers()
  try {
    const watch = service.watch()
    let changed = watch.next()
    await vi.advanceTimersByTimeAsync(5000)
    await flushMicrotasks()
    expect(refresh).not.toHaveBeenCalled()
    visibility.mockReturnValue('visible')
    await vi.advanceTimersByTimeAsync(2000)
    await flushMicrotasks()
    expect(refresh).toHaveBeenCalledExactlyOnceWith('items')
    let settled = false
    void changed.then(() => (settled = true))
    await flushMicrotasks()
    expect(settled).toBe(false)
    test.write.mockResolvedValueOnce({ value: { id: 'a' } })
    await expect(service.update('a', { title: 'still allowed' })).resolves.toMatchObject({ ok: true })
    await expect(changed).resolves.toMatchObject({ done: false })
    expect(test.write).toHaveBeenCalledOnce()
    await watch.return(undefined)
    const next = service.watch()
    changed = next.next()
    await vi.advanceTimersByTimeAsync(2000)
    await flushMicrotasks()
    expect(refresh).toHaveBeenCalledTimes(2)
    let rebaselined = false
    void changed.then(() => (rebaselined = true))
    await flushMicrotasks()
    expect(rebaselined).toBe(false)
    refresh.mockResolvedValueOnce(resolved)
    await vi.advanceTimersByTimeAsync(2000)
    await flushMicrotasks()
    await expect(changed).resolves.toMatchObject({ done: false })
    expect(refresh).toHaveBeenCalledTimes(3)
    await next.return(undefined)
  } finally {
    dispose?.()
    vi.useRealTimers()
    visibility.mockRestore()
  }
})

it('reuses one operation id only for an ambiguous write, and generates fresh ids for new intents', async () => {
  const test = setup(false)
  document.documentElement.lang = 'en'
  try {
    await vi.waitFor(() => expect(test.service()).toBeDefined())
    const service = test.service()!
    test.list.mockResolvedValue({ items: [{ id: 'a' }], operations: ['update'] })
    await service.list()
    const operationIds = (): string[] => test.write.mock.calls.map((call) => call[2] as string)
    const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u

    test.write.mockRejectedValueOnce(new Error('outcome-unknown'))
    await expect(service.update('a', { title: 'retry me' })).resolves.toEqual({
      ok: false,
      error: {
        code: 'outcome-unknown',
        message:
          'No reliable reply arrived. The change may have been applied. Refresh to verify before retrying.',
      },
    })
    test.write.mockRejectedValueOnce(new Error('transport offline'))
    await expect(service.update('a', { title: 'retry me' })).resolves.toMatchObject({
      ok: false,
      error: { code: 'unavailable' },
    })
    test.write.mockResolvedValueOnce({ value: { id: 'a' } })
    await expect(service.update('a', { title: 'retry me' })).resolves.toEqual({
      ok: true,
      value: { id: 'a' },
    })
    expect(operationIds()).toHaveLength(3)
    expect(new Set(operationIds()).size).toBe(1)
    expect(operationIds()[0]).toMatch(uuid)
    await expect(service.update('a', { title: 'retry me' })).resolves.toMatchObject({ ok: true })
    expect(operationIds()).toHaveLength(4)
    expect(operationIds()[3]).not.toBe(operationIds()[0])

    test.write.mockResolvedValueOnce({})
    await expect(service.update('a', { title: 'missing value' })).resolves.toMatchObject({
      ok: false,
      error: { code: 'outcome-unknown' },
    })
    test.write.mockResolvedValueOnce({ value: { id: 'a' } })
    await expect(service.update('a', { title: 'missing value' })).resolves.toMatchObject({ ok: true })
    expect(operationIds()[4]).toBe(operationIds()[5])

    document.documentElement.lang = 'zh-CN'
    test.write.mockRejectedValueOnce(new Error('validation'))
    await expect(service.update('a', { title: 'bad input' })).resolves.toEqual({
      ok: false,
      error: { code: 'validation', message: '保存失败，请检查填写的内容后重试。' },
    })
    test.write.mockResolvedValueOnce({ value: { id: 'a' } })
    await expect(service.update('a', { title: 'bad input' })).resolves.toMatchObject({ ok: true })
    expect(operationIds()[6]).not.toBe(operationIds()[7])
    expect(test.fail).not.toHaveBeenCalled()
  } finally {
    document.documentElement.lang = ''
  }
})
