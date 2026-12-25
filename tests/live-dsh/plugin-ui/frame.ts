import { mountMain } from './compat.js'

const nonce = document.currentScript instanceof HTMLScriptElement ? (document.currentScript.nonce ?? '') : ''
const failed = (): void => parent.postMessage({ type: 'failed' }, '*')
window.addEventListener('error', failed)
window.addEventListener('unhandledrejection', failed)

async function waitFor(check: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error('No rendered result')
}

async function run(port: MessagePort, source: string, id: string, write: boolean): Promise<void> {
  if (Reflect.has(window, 'acquireVsCodeApi') || Reflect.has(window, 'require') || self.origin !== 'null')
    throw new Error('Unexpected authority')
  let denied = false
  try {
    void parent.document
  } catch {
    denied = true
  }
  if (!denied) throw new Error('DOM')
  const direct = await fetch('data:text/plain,blocked').then(
    () => true,
    () => false,
  )
  if (direct) throw new Error('CSP')
  port.postMessage('isolated')
  let sequence = 0
  const pending = new Map<number, (reply: string) => void>()
  port.onmessage = ({ data }: MessageEvent<{ seq: number; json: string }>) => {
    pending.get(data.seq)?.(data.json)
    pending.delete(data.seq)
  }
  window.fetch = (input: RequestInfo | URL, init: RequestInit = {}) =>
    new Promise((resolve, reject) => {
      if (typeof input !== 'string' || pending.size > 3) throw new Error('Unsupported request')
      const seq = ++sequence
      const timer = window.setTimeout(() => {
        pending.delete(seq)
        reject(new Error('Timeout'))
      }, 6000)
      pending.set(seq, (json) => {
        window.clearTimeout(timer)
        resolve(new Response(json, { headers: { 'content-type': 'application/json' } }))
      })
      const base = new URL(document.baseURI).pathname.replace(/\/+$/u, '')
      const path = base && input.startsWith(base + '/') ? input.slice(base.length) : input
      port.postMessage({ seq, path, method: init.method ?? 'GET', body: init.body ?? null })
    })
  // srcdoc inherits the parent's stylesheet restrictions. Authorize only style elements in this frame.
  const create = document.createElement.bind(document)
  document.createElement = new Proxy(create, {
    apply(target, receiver, args: [string]) {
      const node = Reflect.apply(target, receiver, args)
      if (node instanceof HTMLStyleElement) node.nonce = nonce
      return node
    },
  })
  // A failing apply must release its effects before the next registration in this realm.
  let released = false
  let rejected = false
  const error = new Error('Deliberate fixture failure')
  try {
    mountMain(
      'broken',
      (load) =>
        load({
          id: 'broken',
          factory: () => ({
            apply(ctx) {
              ctx.effect(() => () => {
                released = true
              })
              throw error
            },
          }),
        }),
      failed,
    )
  } catch (reason) {
    rejected = reason === error
  }
  if (!released || !rejected) throw new Error('Missing cleanup')
  for (const missing of ['module', 'service', 'main']) {
    let refused = false
    try {
      mountMain(
        'unsupported',
        (load) =>
          load({
            id: 'unsupported',
            factory: (require) => {
              if (missing === 'module') require('missing')
              return { inject: missing === 'service' ? ['missing'] : [], apply: () => undefined }
            },
          }),
        failed,
      )
    } catch (reason) {
      refused =
        reason instanceof Error &&
        reason.message === { module: 'Module', service: 'Service', main: 'No unique main slot' }[missing]
    }
    if (!refused) throw new Error('Unexpected support')
  }
  const dispose = mountMain(
    id,
    (load) => {
      Object.defineProperty(window, '__ModuleLoader__', { value: { load } })
      const script = create('script')
      script.nonce = nonce
      script.textContent = source
      document.head.append(script)
      script.remove()
    },
    failed,
  )
  try {
    port.postMessage('mounted')
    await waitFor(() => !!document.querySelector('.kf-field-name input'))
    const card = document.querySelector('.kf-card')
    if (!card || getComputedStyle(card).display !== 'flex' || card.getBoundingClientRect().height === 0)
      throw new Error('Style')
    if (write) {
      const input = document.querySelector('.kf-field-name input')
      const save = [...document.querySelectorAll('button')].find(
        (button) => button.textContent === '保存计划',
      )
      if (!(input instanceof HTMLInputElement) || !save) throw new Error('Form')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'UI probe')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 50))
      save.click()
    }
    await waitFor(() =>
      [...document.querySelectorAll('.kf-card b')].some((el) => el.textContent === 'UI probe'),
    )
  } finally {
    dispose()
  }
  port.postMessage('done')
  port.close()
}

window.addEventListener(
  'message',
  ({ source, ports, data }: MessageEvent<{ source: string; id: string; write: boolean }>) => {
    if (source !== parent || !ports[0]) return
    void run(ports[0], data.source, data.id, data.write).catch(failed)
  },
  { once: true },
)
