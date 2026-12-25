import * as React from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'

interface Registration {
  id: string
  factory: (require: (name: string) => typeof React) => {
    inject?: readonly string[]
    apply: (ctx: { effect(enter: () => void | (() => void)): void }) => void
  }
}

/** Synchronous layout subset. Run exclusively in the disposable opaque frame. */
export function mountMain(
  moduleName: string,
  execute: (register: (entry: Registration) => void) => void,
  fail: () => void,
  options?: { probe: boolean; registered: (title: string, iconPath?: string) => void },
): () => void {
  const effects: Array<() => void> = []
  const root = createRoot(document.getElementById('root')!, { onUncaughtError: fail })
  const dispose = (): void => {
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
      if (name !== 'react') throw new Error('Module')
      return React
    })
    const pages: { key: string; component: React.ComponentType }[] = []
    const panels: { id: string; label?: unknown; component: React.ComponentType }[] = []
    const titles = new Map<string, string>()
    let activePanelId = ''
    const services = {
      slots: {
        inject: (list: string, apply: () => void) => {
          if (list === 'main' || list === 'sidebar.panellist') apply()
        },
        register: (
          slot: { name: string; key?: string; id?: string; label?: unknown },
          component: React.ComponentType,
        ) => {
          if (slot.name === 'sidebar.panellist' && typeof slot.id === 'string' && slot.id) {
            activePanelId = slot.id
            panels.push({ id: slot.id, label: slot.label, component })
          }
          if (slot.name === 'main' && slot.key) {
            activePanelId = slot.key
            pages.push({ key: slot.key, component })
          }
        },
      },
      locale: {
        register: (namespace: string, lang: string, values: Record<string, unknown>) => {
          if (
            lang.split('-')[0] === document.documentElement.lang.split('-')[0] &&
            typeof values.title === 'string'
          )
            titles.set(namespace, values.title)
          return () => titles.delete(namespace)
        },
      },
      layout: { panelInfo: { getSnapshot: () => ({ activePanelId }) } },
    }
    if (plugin.inject?.some((name) => !Object.hasOwn(services, name))) throw new Error('Service')
    plugin.apply({
      ...services,
      effect: (enter: () => void | (() => void)) => {
        const release = enter()
        if (typeof release === 'function') effects.push(release)
      },
    })
    const page = pages[0]
    const panel = panels[0]
    if (!page || pages.length !== 1 || !panel || panels.length !== 1 || panel.id !== page.key)
      throw new Error('No unique main slot')
    const label: unknown = typeof panel.label === 'function' ? (panel.label as () => unknown)() : panel.label
    const title = typeof label === 'string' ? label : ([...titles.values()][0] ?? moduleName)
    if (options?.probe) {
      // Export only a single standard stroked path. No markup or CSS crosses the frame.
      flushSync(() => root.render(React.createElement(panel.component)))
      const svg = document.querySelector('#root > svg')
      const path =
        svg?.getAttribute('viewBox') === '0 0 24 24' && svg.childElementCount === 1
          ? svg.querySelector('path')?.getAttribute('d')
          : undefined
      options.registered(title.trim().slice(0, 100), path ?? undefined)
    } else root.render(React.createElement(page.component))
    return dispose
  } catch (error) {
    dispose()
    throw error
  }
}
