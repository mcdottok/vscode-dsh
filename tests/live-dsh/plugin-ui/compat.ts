import * as React from 'react'
import { createRoot } from 'react-dom/client'

interface Registration {
  id: string
  factory: (require: (name: string) => typeof React) => {
    inject?: readonly string[]
    apply: (ctx: { effect(enter: () => void | (() => void)): void }) => void
  }
}

/** Small, synchronous main slot subset. This module runs only inside the disposable test frame. */
export function mountMain(
  moduleName: string,
  execute: (register: (entry: Registration) => void) => void,
  fail: () => void,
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
    const pages: React.ComponentType[] = []
    let activePanelId = ''
    const services = {
      slots: {
        inject: (list: string, apply: () => void) => {
          if (list === 'main' || list === 'sidebar.panellist') apply()
        },
        register: (slot: { name: string; key?: string; id?: string }, component: React.ComponentType) => {
          if (slot.name === 'sidebar.panellist' && slot.id) activePanelId = slot.id
          if (slot.name === 'main' && slot.key) {
            activePanelId = slot.key
            pages.push(component)
          }
        },
      },
      locale: { register: () => () => undefined },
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
    if (!page || pages.length !== 1) throw new Error('No unique main slot')
    root.render(React.createElement(page))
    return dispose
  } catch (error) {
    dispose()
    throw error
  }
}
