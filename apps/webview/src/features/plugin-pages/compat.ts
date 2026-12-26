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
  write?: (namespace: string, change: unknown, operationId: string) => Promise<unknown>
  refresh?: (namespace: string) => Promise<unknown>
  unsupported?: () => void
  standalone?: () => void
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

type FailureCode =
  'unsupported' | 'validation' | 'conflict' | 'unavailable' | 'outcome-unknown' | 'expired' | 'declined'
const failures = new Set<FailureCode>([
  'unsupported',
  'validation',
  'conflict',
  'unavailable',
  'outcome-unknown',
  'expired',
  'declined',
])

function failureCode(error: unknown): FailureCode {
  const code = error instanceof Error ? error.message : undefined
  return code && failures.has(code as FailureCode) ? (code as FailureCode) : 'unavailable'
}

function failureMessage(code: FailureCode): string {
  if (code === 'unsupported') return 'Unsupported'
  const zh = document.documentElement.lang.toLowerCase().startsWith('zh')
  if (code === 'validation')
    return zh
      ? '保存失败，请检查填写的内容后重试。'
      : 'The change was rejected. Check the values and try again.'
  if (code === 'conflict')
    return zh
      ? '操作发生冲突，请刷新后重试。'
      : 'This change conflicted with another operation. Refresh and try again.'
  if (code === 'expired')
    return zh
      ? '编辑授权已过期，请重新打开此页面。'
      : 'Editing permission expired. Reopen this page to continue.'
  if (code === 'outcome-unknown')
    return zh
      ? '未收到可靠回复，修改可能已生效。请刷新核对后再决定是否重试。'
      : 'No reliable reply arrived. The change may have been applied. Refresh to verify before retrying.'
  if (code === 'declined') return zh ? '未批准此次修改。' : 'The change was not approved.'
  return zh
    ? '插件服务暂时不可用，请稍后重试。'
    : 'The plugin service is temporarily unavailable. Try again later.'
}

// randomUUID is available only in secure contexts. getRandomValues is the
// bounded fallback for an opaque frame that inherited a non-secure document.
function mutationId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6]! & 0x0f) | 0x40
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

function fingerprint(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(fingerprint).join(',') + ']'
  if (record(value))
    return (
      '{' +
      Object.keys(value)
        .sort()
        .map((key) => JSON.stringify(key) + ':' + fingerprint(value[key]))
        .join(',') +
      '}'
    )
  return JSON.stringify(value) ?? 'undefined'
}

/** Accept only an explicitly declared, direct, argument-free JSON list.
 * The client declaration never authorizes the operation. The server independently checks ownership. */
function collectionName(value: unknown, moduleName: string): { key: string; declared: Set<string> } {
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
    if (names.size === 1) {
      const key = [...names][0]!
      const declared = new Set<string>()
      for (const row of value.descriptors as unknown[]) {
        if (
          record(row) &&
          row.namespace === key &&
          row.service === key &&
          typeof row.method === 'string' &&
          ['create', 'update', 'delete', 'setPinned'].includes(row.method) &&
          record(row.invocation) &&
          row.invocation.kind === 'direct' &&
          row.mode === undefined &&
          record(row.result) &&
          row.result.mode === 'src-json' &&
          Array.isArray(row.parameters) &&
          row.parameters.length === (['create', 'delete'].includes(row.method) ? 1 : 2)
        )
          declared.add(row.method)
      }
      return { key, declared }
    }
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
      const { key, declared } = collectionName(contribution, moduleName)
      if (namespace) throw new Error('Duplicate namespace')
      namespace = key
      const unsupported = (): Promise<unknown> => {
        if (!options?.probe) options?.unsupported?.()
        return Promise.resolve({ ok: false, error: { message: 'Unsupported' } })
      }
      let pending: Promise<unknown> | undefined
      let writing: { signature: string; result: Promise<unknown> } | undefined
      let mounted = true
      let baseline: string | undefined
      let pollTimer: number | undefined
      let polling = false
      let mutationEpoch = 0
      const writable = new Set<string>()
      const uncertain = new Map<string, string>()
      const waits = new Set<(changed: boolean) => void>()
      function notify(changed: boolean): void {
        for (const wake of waits) wake(changed)
      }
      function stopPoll(): void {
        if (pollTimer === undefined) return
        window.clearTimeout(pollTimer)
        pollTimer = undefined
      }
      function schedulePoll(): void {
        if (
          pollTimer !== undefined ||
          polling ||
          options?.probe ||
          disposed ||
          !mounted ||
          waits.size === 0 ||
          !options?.refresh ||
          writing ||
          pending
        )
          return
        pollTimer = window.setTimeout(() => {
          pollTimer = undefined
          void pollOnce()
        }, 2000)
      }
      const pollOnce = async (): Promise<void> => {
        const refresh = options?.refresh
        if (
          options?.probe ||
          disposed ||
          !mounted ||
          !refresh ||
          waits.size === 0 ||
          polling ||
          writing ||
          pending
        ) {
          schedulePoll()
          return
        }
        if (document.visibilityState === 'hidden') {
          schedulePoll()
          return
        }
        polling = true
        const epoch = mutationEpoch
        try {
          const result = await refresh(key)
          if (!mounted || disposed || epoch !== mutationEpoch || writing || pending) return
          if (!record(result) || !Array.isArray(result.items) || !Array.isArray(result.operations)) return
          writable.clear()
          for (const name of result.operations as unknown[])
            if (typeof name === 'string' && declared.has(name)) writable.add(name)
          const next = fingerprint(result.items)
          const changed = baseline !== undefined && baseline !== next
          baseline = next
          if (changed) notify(true)
        } catch {
          // An interrupted background refresh must not discard the last known snapshot.
        } finally {
          polling = false
          schedulePoll()
        }
      }
      const list = (): Promise<unknown> => {
        if (options?.probe || !options?.list || disposed || !mounted || writing) return unsupported()
        if (!pending) writable.clear()
        return (pending ??= options
          .list(key)
          .then((result) => {
            writable.clear()
            if (record(result) && Array.isArray(result.items) && Array.isArray(result.operations)) {
              for (const name of result.operations as unknown[])
                if (typeof name === 'string' && declared.has(name)) writable.add(name)
              baseline = fingerprint(result.items)
              return { ok: true, value: result.items }
            }
            baseline = fingerprint(result)
            return { ok: true, value: result }
          })
          .catch(unsupported)
          .finally(() => {
            pending = undefined
            schedulePoll()
          }))
      }
      async function* watch(signal?: AbortSignal): AsyncGenerator<{ changedAt: number }> {
        while (mounted && !disposed && !signal?.aborted && waits.size < 16) {
          const changed = await new Promise<boolean>((resolve) => {
            const cancel = (): void => wake(false)
            const wake = (value: boolean): void => {
              waits.delete(wake)
              signal?.removeEventListener('abort', cancel)
              resolve(value)
            }
            waits.add(wake)
            signal?.addEventListener('abort', cancel, { once: true })
            schedulePoll()
          })
          if (!changed || !mounted || disposed || signal?.aborted) return
          yield { changedAt: Date.now() }
        }
      }
      const mutate = async (operation: string, args: unknown[]): Promise<unknown> => {
        // Some clients enable Save before the initial list (including permissions) arrives.
        if (pending) await pending
        if (
          options?.probe ||
          !options?.write ||
          !mounted ||
          disposed ||
          pending ||
          !writable.has(operation) ||
          args.length !== (operation === 'create' || operation === 'delete' ? 1 : 2)
        )
          return unsupported()
        const [id, second] = args
        const fields = operation === 'create' ? id : second
        const change =
          operation === 'delete'
            ? { operation, id }
            : operation === 'setPinned'
              ? { operation, id, pinned: second }
              : {
                  operation,
                  ...(operation === 'update' ? { id } : {}),
                  fields: record(fields)
                    ? Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined))
                    : fields,
                }
        let signature: string
        try {
          signature = fingerprint(change)
          if (operation === 'update' && signature.length > 65536) return unsupported()
        } catch {
          return unsupported()
        }
        // Autosave and Save can share an in-flight update patch. Never coalesce creates or deletes.
        if (writing)
          return operation === 'update' && writing.signature === signature ? writing.result : unsupported()
        const retryKey = operation + '|' + signature
        let operationId: string
        try {
          operationId = uncertain.get(retryKey) ?? mutationId()
        } catch {
          return unsupported()
        }
        const write = options.write
        const result = Promise.resolve()
          .then(() => write(key, change, operationId))
          .then((reply) => {
            if (!mounted || disposed) return unsupported()
            if (!record(reply) || !Object.hasOwn(reply, 'value')) throw new Error('outcome-unknown')
            uncertain.delete(retryKey)
            if (reply.value !== false) {
              baseline = undefined
              mutationEpoch += 1
              notify(true)
            }
            return { ok: true, value: reply.value }
          })
          .catch((error: unknown) => {
            const code = failureCode(error)
            if (code === 'outcome-unknown' || code === 'unavailable') uncertain.set(retryKey, operationId)
            else uncertain.delete(retryKey)
            if (code === 'unsupported' && !mounted) return unsupported()
            return { ok: false, error: { message: failureMessage(code), code } }
          })
        writing = { signature, result }
        try {
          return await result
        } finally {
          writing = undefined
          schedulePoll()
        }
      }
      const collection = { list, watch }
      remote[key] = new Proxy(collection, {
        get: (target, prop) => {
          if (prop === 'list' || prop === 'watch') return target[prop]
          if (typeof prop !== 'string' || prop === 'then') return undefined
          if (['create', 'update', 'setPinned', 'delete'].includes(prop))
            return (...args: unknown[]) => mutate(prop, args)
          return unsupported
        },
      })
      const unmount = (): void => {
        mounted = false
        stopPoll()
        notify(false)
        uncertain.clear()
        delete remote[key]
      }
      effects.push(unmount)
      return unmount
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
