import * as React from 'react'
import * as ReactDOM from 'react-dom'
import * as jsx from 'react/jsx-runtime'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'

interface Registration {
  id: string
  factory: (require: (name: string) => unknown) => {
    inject?: readonly string[]
    apply: (ctx: { effect(enter: () => void | (() => void)): void }) => void
  }
}

interface PageOptions {
  probe: boolean
  registered: (title: string, iconPath?: string) => void
  list?: (namespace: string) => Promise<unknown>
  unsupported?: () => void
  standalone?: () => void
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Accept only an explicitly declared, direct, argument-free JSON list.
 * The client declaration never authorizes the operation. The server independently checks ownership. */
function collectionName(value: unknown, moduleName: string): string {
  if (record(value) && value.package === moduleName && Array.isArray(value.descriptors)) {
    const names = new Set<string>()
    for (const row of value.descriptors as unknown[]) {
      if (
        record(row) &&
        typeof row.namespace === 'string' &&
        row.service === row.namespace &&
        /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/u.test(row.namespace) &&
        row.method === 'list' &&
        record(row.invocation) &&
        row.invocation.kind === 'direct' &&
        row.mode === undefined &&
        Array.isArray(row.parameters) &&
        !row.parameters.length &&
        record(row.result) &&
        row.result.mode === 'src-json'
      )
        names.add(row.namespace)
    }
    if (names.size === 1) return [...names][0]!
  }
  throw new Error('Unsupported collection')
}

/** Minimal layout subset. Run exclusively in the disposable opaque frame. */
export function mountMain(
  moduleName: string,
  execute: (register: (entry: Registration) => void) => void,
  fail: () => void,
  options?: PageOptions,
): () => void {
  const effects: Array<() => void> = []
  let missingIcon = false
  const root = createRoot(document.getElementById('root')!, {
    onUncaughtError: () => {
      if (options?.probe) missingIcon = true
      else fail()
    },
  })
  let disposed = false
  const dispose = (): void => {
    if (disposed) return
    disposed = true
    try {
      root.unmount()
    } finally {
      for (const release of effects.reverse()) {
        try {
          release()
        } catch {
          fail()
        }
      }
    }
  }
  try {
    const registrations: Registration[] = []
    execute((row) => registrations.push(row))
    const entry = registrations[0]
    if (registrations.length !== 1 || entry?.id !== moduleName) throw new Error('Registration')
    const plugin = entry.factory((name) => {
      if (name === 'react') return React
      if (name === 'react-dom') return ReactDOM
      if (name === 'react/jsx-runtime') return jsx
      // Some bundles import optional icons even when the main page needs none.
      if (name === '@deepseek-ai/dsh-client-ui-primitives') {
        missingIcon = true
        return Object.freeze({})
      }
      throw new Error('Module')
    })
    const pages: { key: string; component: React.ComponentType }[] = []
    const panels: { id: string; label?: unknown; component: React.ComponentType }[] = []
    const titles = new Map<string, string>()
    const panelInfo = { activePanelId: '' }
    const subscribe = (): (() => void) => () => undefined
    const empty = Object.freeze({})
    const lang = document.documentElement.lang
    let namespace: string | undefined
    const remote: Record<string, unknown> = Object.create(null) as Record<string, unknown>
    remote.$mount = (contribution: unknown) => {
      const key = collectionName(contribution, moduleName)
      if (namespace) throw new Error('Duplicate namespace')
      namespace = key
      const unsupported = (): Promise<unknown> => {
        if (!options?.probe) options?.unsupported?.()
        return Promise.resolve({ ok: false, error: { message: 'Unsupported' } })
      }
      let pending: Promise<unknown> | undefined
      const list = (): Promise<unknown> => {
        if (options?.probe || !options?.list || disposed) return unsupported()
        return (pending ??= options
          .list(key)
          .then((value) => ({ ok: true, value }))
          .finally(() => {
            pending = undefined
          }))
      }
      // No event stream. All iterators share a single wait, settled on disposal.
      const closed = new Promise<IteratorReturnResult<undefined>>((resolve) => {
        effects.push(() => resolve({ done: true, value: undefined }))
      })
      const collection = {
        list,
        watch: () => ({
          [Symbol.asyncIterator]: () => ({ next: () => closed }),
        }),
      }
      remote[key] = new Proxy(collection, {
        get: (target, prop) =>
          prop === 'list' || prop === 'watch'
            ? target[prop]
            : typeof prop === 'string' && prop !== 'then'
              ? unsupported
              : undefined,
      })
      return () => {
        delete remote[key]
      }
    }
    // Panel-only clients can also declare editor tabs. Never mount the tabs or
    // expose files, a session id or a resource opener in the standalone frame.
    const timers = new Map<number, () => void>()
    effects.push(() => {
      for (const cancel of timers.values()) cancel()
    })
    const schedule = (repeat: boolean, callback: () => void, delay: number): (() => void) => {
      if (options?.probe || disposed) return () => undefined
      if (timers.size >= 64 || typeof callback !== 'function' || !Number.isFinite(delay))
        throw new Error('Unsupported timer')
      const run = (): void => {
        if (!repeat) timers.delete(id)
        if (!disposed) callback()
      }
      const id = repeat ? window.setInterval(run, Math.max(50, delay)) : window.setTimeout(run, delay)
      const cancel = (): void => {
        if (timers.get(id) !== cancel) return
        timers.delete(id)
        window.clearTimeout(id)
      }
      timers.set(id, cancel)
      return cancel
    }
    const timer = {
      timeout: (callback: () => void, delay: number) => schedule(false, callback, delay),
      interval: (callback: () => void, delay: number) => schedule(true, callback, delay),
    }
    const services = {
      timer,
      sidebarRightTabs: { register: () => () => undefined },
      sidebarRight: empty,
      slots: {
        inject: (list: string, apply: () => void) => {
          if (list === 'main' || list === 'sidebar.panellist') apply()
          return () => undefined
        },
        register: (
          slot: { name: string; key?: string; id?: string; label?: unknown },
          component: React.ComponentType,
        ) => {
          if (slot.name === 'sidebar.panellist' && typeof slot.id === 'string' && slot.id) {
            panelInfo.activePanelId = slot.id
            panels.push({ id: slot.id, label: slot.label, component })
          }
          if (slot.name === 'main' && slot.key) {
            panelInfo.activePanelId = slot.key
            pages.push({ key: slot.key, component })
          }
          return () => undefined
        },
      },
      locale: {
        lang,
        getLocale: () => ({ active: lang }),
        register: (namespace: string, lang: string, values: Record<string, unknown>) => {
          if (
            lang.split('-')[0] === document.documentElement.lang.split('-')[0] &&
            typeof values.title === 'string'
          )
            titles.set(namespace, values.title)
          return () => titles.delete(namespace)
        },
      },
      layout: { panelInfo: { getSnapshot: () => panelInfo, subscribe } },
      configForms: { get: () => ({ getSnapshot: () => empty, subscribe }) },
      remote,
      typert: empty,
    }
    const standalone =
      plugin.inject?.includes('remote.workspaceFiles') && plugin.inject.includes('sidebarRightTabs')
    if (
      plugin.inject?.some(
        (name) => !Object.hasOwn(services, name) && !(standalone && name === 'remote.workspaceFiles'),
      )
    )
      throw new Error('Service')
    if (standalone && !options?.probe) options?.standalone?.()
    const track = (value: unknown): void => {
      if (typeof value === 'function') {
        const release = value as () => void
        if (disposed) release()
        else effects.push(release)
      } else if (value instanceof Promise) void value.then(track, fail)
    }
    const ctx = {
      ...services,
      ...timer,
      get: (key: string) =>
        Object.hasOwn(services, key) ? services[key as keyof typeof services] : undefined,
      inject: (keys: string[], enter: (context: unknown) => unknown) => {
        if (
          !disposed &&
          keys.every((key) => Object.hasOwn(services, key) || (namespace && key === 'remote.' + namespace))
        )
          track(enter(ctx))
      },
      effect: (enter: () => unknown) => track(enter()),
    }
    const render = (): void => {
      if (disposed) return
      const page = pages[0]
      const panel = panels[0]
      if (!page || pages.length !== 1 || !panel || panels.length !== 1 || panel.id !== page.key)
        throw new Error('No unique main slot')
      const label: unknown =
        typeof panel.label === 'function' ? (panel.label as () => unknown)() : panel.label
      const title = typeof label === 'string' ? label : ([...titles.values()][0] ?? moduleName)
      if (options?.probe) {
        // Export only a single standard stroked path. No markup or CSS crosses the frame.
        if (!missingIcon) flushSync(() => root.render(React.createElement(panel.component)))
        const svg = missingIcon ? undefined : document.querySelector('#root > svg')
        const path =
          svg?.getAttribute('viewBox') === '0 0 24 24' && svg.childElementCount === 1
            ? svg.querySelector('path')?.getAttribute('d')
            : undefined
        options.registered(title.trim().slice(0, 100), path ?? undefined)
      } else root.render(React.createElement(page.component))
    }
    track(plugin.apply(ctx))
    if (namespace) {
      // $mount is awaited by clients before installing the slots.
      void Promise.resolve().then(render).catch(fail)
    } else render()
    return dispose
  } catch (error) {
    dispose()
    throw error
  }
}
