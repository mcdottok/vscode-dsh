import { mountMain } from './compat.js'

const nonce = document.currentScript instanceof HTMLScriptElement ? (document.currentScript.nonce ?? '') : ''
document.currentScript?.remove()

interface Startup {
  moduleName: string
  source: string
  probe: boolean
}

window.addEventListener(
  'message',
  ({ source, ports, data }: MessageEvent<Startup>) => {
    const port = ports[0]
    if (
      source !== parent ||
      !port ||
      self.origin !== 'null' ||
      Reflect.has(window, 'acquireVsCodeApi') ||
      Reflect.has(window, 'require')
    )
      return
    const fail = (): void => port.postMessage({ kind: 'failed' })
    // Direct transports are outside the compatibility contract, including WebRTC.
    for (const name of [
      'RTCPeerConnection',
      'webkitRTCPeerConnection',
      'WebTransport',
      'WebSocket',
      'EventSource',
      'XMLHttpRequest',
      'Worker',
      'SharedWorker',
    ]) {
      Object.defineProperty(window, name, { value: undefined, configurable: false, writable: false })
    }
    window.addEventListener('error', fail)
    window.addEventListener('unhandledrejection', fail)
    window.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !event.defaultPrevented) port.postMessage({ kind: 'dismiss' })
    })
    document.addEventListener(
      'click',
      (event) => {
        if (event.target instanceof Element && event.target.closest('a[href],input[type=file]')) {
          event.preventDefault()
          port.postMessage({ kind: 'limited' })
        }
      },
      true,
    )
    type Reply = { seq: number; json?: string; error?: string }
    const pending = new Map<number, { timer: number; done: (reply: Reply) => void }>()
    let seq = 0
    const failures = new Set([
      'unsupported',
      'validation',
      'conflict',
      'unavailable',
      'outcome-unknown',
      'expired',
      'declined',
    ])
    const respond = (reply: Reply): Response => {
      if (reply.json !== undefined)
        return new Response(reply.json, { status: 200, headers: { 'content-type': 'application/json' } })
      if (reply.error !== undefined && failures.has(reply.error)) {
        const status =
          reply.error === 'validation'
            ? 422
            : reply.error === 'conflict'
              ? 409
              : reply.error === 'expired'
                ? 410
                : reply.error === 'outcome-unknown'
                  ? 504
                  : reply.error === 'unsupported'
                    ? 400
                    : reply.error === 'declined'
                      ? 403
                      : 503
        return new Response(JSON.stringify({ error: reply.error }), {
          status,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(null, { status: 403 })
    }
    const limited = (): void => {
      if (!data.probe) port.postMessage({ kind: 'limited' })
    }
    port.onmessage = ({ data: reply }: MessageEvent<Reply>) => {
      if (!reply || typeof reply !== 'object' || typeof reply.seq !== 'number') return
      const waiting = pending.get(reply.seq)
      if (!waiting) return
      pending.delete(reply.seq)
      window.clearTimeout(waiting.timer)
      waiting.done(reply)
    }
    const request = (call: unknown, approval = false, background = false): Promise<Response> =>
      new Promise((resolve, reject) => {
        if (data.probe || pending.size >= 4) {
          reject(new Error('Unavailable'))
          return
        }
        const id = ++seq
        const method =
          call && typeof call === 'object' && 'method' in call && typeof call.method === 'string'
            ? call.method
            : ''
        const mutation = method === 'POST' || method === 'collection.write'
        const timer = window.setTimeout(
          () => {
            const waiting = pending.get(id)
            if (!waiting) return
            pending.delete(id)
            // A lost write reply is ambiguous, not proof that nothing happened. Keep
            // the page alive so it can reconcile or retry the same operation id.
            waiting.done({ seq: id, error: background || !mutation ? 'unavailable' : 'outcome-unknown' })
          },
          approval ? 75000 : 12000,
        )
        pending.set(id, { timer, done: (reply) => resolve(respond(reply)) })
        port.postMessage({ kind: 'call', seq: id, call })
      })
    const unwrap = async (response: Response): Promise<unknown> => {
      if (response.ok) return response.json()
      let code = 'unavailable'
      try {
        const body: unknown = await response.json()
        if (
          body &&
          typeof body === 'object' &&
          'error' in body &&
          typeof body.error === 'string' &&
          failures.has(body.error)
        )
          code = body.error
      } catch {
        // A legacy carrier may return an empty or non-JSON refusal.
      }
      throw new Error(code)
    }
    window.fetch = (input, init = {}) =>
      new Promise((resolve) => {
        const headers = new Headers(init.headers)
        const base = new URL(document.baseURI).pathname.replace(/\/+$/u, '')
        const path =
          typeof input === 'string' && base && input.startsWith(base + '/') ? input.slice(base.length) : input
        const marker = typeof path === 'string' && /^\/api\/[a-z0-9_-]+\/([a-z0-9_-]+)\//u.exec(path)?.[1]
        if (
          data.probe ||
          typeof input !== 'string' ||
          pending.size >= 4 ||
          [...headers].some(
            ([key, value]) =>
              !(key === 'content-type' && value === 'application/json') &&
              !(marker && key === 'x-dsh-' + marker && value === '1' && (init.method ?? 'GET') === 'GET'),
          ) ||
          init.credentials !== undefined ||
          init.redirect !== undefined
        ) {
          limited()
          resolve(new Response(null, { status: 403 }))
          return
        }
        resolve(
          request({
            path,
            method: init.method ?? 'GET',
            ...(init.body === undefined ? {} : { body: init.body }),
          }),
        )
      })
    const create = document.createElement.bind(document)
    document.createElement = new Proxy(create, {
      apply(target, receiver, args: [string]) {
        const node = Reflect.apply(target, receiver, args)
        if (node instanceof HTMLStyleElement) node.nonce = nonce
        return node
      },
    })
    try {
      const root = document.getElementById('root')!
      let ready = false
      let privateFields = false
      const observer = new MutationObserver(() => {
        if (!root.childElementCount) return
        if (!ready) {
          ready = true
          port.postMessage({ kind: 'ready' })
        }
        const passwords = root.querySelectorAll<HTMLInputElement>('input[type="password"]')
        for (const field of passwords) {
          if (!field.disabled) field.disabled = true
        }
        if (privateFields !== passwords.length > 0) {
          privateFields = passwords.length > 0
          port.postMessage({ kind: privateFields ? 'private' : 'private-closed' })
        }
      })
      if (!data.probe)
        observer.observe(root, { childList: true, subtree: true, attributeFilter: ['type', 'disabled'] })
      const dispose = mountMain(
        data.moduleName,
        (load) => {
          Object.defineProperty(window, '__ModuleLoader__', { value: { load } })
          const script = create('script')
          script.nonce = nonce
          script.textContent = data.source
          document.head.append(script)
          script.remove()
        },
        fail,
        {
          probe: data.probe,
          unsupported: limited,
          standalone: () => port.postMessage({ kind: 'standalone' }),
          write: async (namespace, change, operationId) => {
            return unwrap(
              await request(
                { method: 'collection.write', namespace, change, ...(operationId ? { operationId } : {}) },
                true,
              ),
            )
          },
          list: async (namespace) => unwrap(await request({ method: 'collection.list', namespace })),
          refresh: async (namespace) =>
            unwrap(await request({ method: 'collection.list', namespace, purpose: 'refresh' }, false, true)),
          registered: (title, iconPath) => {
            if (data.probe) {
              port.postMessage({ kind: 'registered', title, iconPath })
              queueMicrotask(() => cleanup())
            }
          },
        },
      )
      const cleanup = (): void => {
        observer.disconnect()
        for (const waiting of pending.values()) window.clearTimeout(waiting.timer)
        pending.clear()
        dispose()
        port.close()
      }
      window.addEventListener('pagehide', cleanup, { once: true })
    } catch {
      fail()
    }
  },
  { once: true },
)
