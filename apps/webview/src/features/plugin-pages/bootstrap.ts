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
          port.postMessage({ kind: 'unsupported' })
        }
      },
      true,
    )
    const pending = new Map<number, (json: string) => void>()
    let seq = 0
    port.onmessage = ({ data: reply }: MessageEvent<{ seq: number; json: string }>) => {
      pending.get(reply.seq)?.(reply.json)
      pending.delete(reply.seq)
    }
    window.fetch = (input, init = {}) =>
      new Promise((resolve) => {
        const headers = new Headers(init.headers)
        if (
          data.probe ||
          typeof input !== 'string' ||
          pending.size >= 4 ||
          [...headers].some(([key, value]) => key !== 'content-type' || value !== 'application/json') ||
          init.credentials !== undefined ||
          init.redirect !== undefined
        ) {
          port.postMessage({ kind: 'unsupported' })
          throw new Error('Unsupported request')
        }
        const base = new URL(document.baseURI).pathname.replace(/\/+$/u, '')
        const path = base && input.startsWith(base + '/') ? input.slice(base.length) : input
        const id = ++seq
        const timer = window.setTimeout(fail, 12000)
        pending.set(id, (json) => {
          window.clearTimeout(timer)
          resolve(new Response(json, { headers: { 'content-type': 'application/json' } }))
        })
        port.postMessage({
          kind: 'call',
          seq: id,
          call: {
            path,
            method: init.method ?? 'GET',
            ...(init.body === undefined ? {} : { body: init.body }),
          },
        })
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
      const observer = new MutationObserver(() => {
        if (!root.childElementCount) return
        observer.disconnect()
        port.postMessage({ kind: 'ready' })
      })
      if (!data.probe) observer.observe(root, { childList: true, subtree: true })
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
          registered: (title, iconPath) => {
            if (data.probe) port.postMessage({ kind: 'registered', title, iconPath })
          },
        },
      )
      const cleanup = (): void => {
        observer.disconnect()
        pending.clear()
        dispose()
        port.close()
      }
      if (data.probe) cleanup()
      else window.addEventListener('pagehide', cleanup, { once: true })
    } catch {
      fail()
    }
  },
  { once: true },
)
