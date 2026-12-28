import {
  pageCallSchema,
  type PageEntry,
  type PageRequest,
  type PageResponse,
} from '@dsh-vscode/webview-protocol'
import { requestId } from '../../app/store/ids.js'
import { frameTheme } from './frame-theme.js'

declare const __DSH_PLUGIN_BOOTSTRAP__: string
export type PageSender = (request: PageRequest, signal?: AbortSignal) => Promise<PageResponse>
export type PageNotice =
  | 'standalone'
  | 'private'
  | 'readonly'
  | 'limited'
  | 'validation'
  | 'conflict'
  | 'expired'
  | 'outcome-unknown'
export type PageStatus = 'loading' | 'ready' | 'failed' | 'denied' | 'unsupported'
export type SidebarPage = PageEntry & { iconPath?: string }
export interface OpenPage {
  entry: SidebarPage
  generation: string
  view: string
  status: PageStatus
}
interface RenderTarget {
  container: HTMLElement
  view: string
  dismiss: () => void
  status: (status: PageStatus) => void
  notice?: (notice: PageNotice | undefined) => void
}

async function hash(source: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source))
  return "'sha256-" + btoa(String.fromCharCode(...new Uint8Array(bytes))) + "'"
}

/** Only our bundled bootstrap goes into srcdoc. Plugin bytes travel over the one-use private port. */
export async function frameDocument(
  bootstrap: string,
  source: string,
  nonce: string,
  locale: 'en' | 'zh',
): Promise<string> {
  if (!/^[a-zA-Z0-9+/_=-]{16,128}$/u.test(nonce) || /<\/script/iu.test(bootstrap))
    throw new Error('Invalid bootstrap')
  const policy = [
    "default-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-src 'none'",
    "connect-src 'none'",
    'img-src data:',
    "style-src-attr 'unsafe-inline'",
    "style-src-elem 'nonce-" + nonce + "'",
    'script-src ' + (await hash(bootstrap)) + ' ' + (await hash(source)),
  ].join('; ')
  const dark =
    document.documentElement.dataset.dshTheme === 'dark' ||
    (document.documentElement.dataset.dshTheme !== 'light' &&
      document.body.matches('.vscode-dark, .vscode-high-contrast'))
  const theme = dark ? 'dark' : 'light'
  return (
    '<!doctype html><html lang="' +
    (locale === 'zh' ? 'zh-CN' : 'en') +
    '" data-theme="' +
    theme +
    '"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' +
    policy +
    '"><style nonce="' +
    nonce +
    '">:root{color-scheme:' +
    theme +
    '}' +
    frameTheme() +
    'html,body,#root{height:100%;margin:0}body{font:13px system-ui;color:CanvasText;background:Canvas}</style></head><body' +
    (dark ? ' data-ds-dark-theme' : '') +
    '><div id="root"></div><script nonce="' +
    nonce +
    '">' +
    bootstrap +
    '</script></body></html>'
  )
}

export function runPage(
  entry: PageEntry,
  locale: 'zh' | 'en',
  send: PageSender,
  signal: AbortSignal,
  target?: RenderTarget,
): Promise<SidebarPage> {
  return new Promise<SidebarPage>((resolve, reject) => {
    const controller = new AbortController()
    const frame = document.createElement('iframe')
    frame.setAttribute('sandbox', 'allow-scripts')
    frame.referrerPolicy = 'no-referrer'
    frame.title = entry.title ?? entry.moduleName
    frame.hidden = !target
    frame.setAttribute(
      'allow',
      "camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; display-capture 'none'",
    )
    const channel = new MessageChannel()
    const port = channel.port1
    let finished = false
    let pending = 0
    let seq = 0
    let hostSeq = 0
    let receivedData = false
    let readonly = false
    let collection: string | undefined
    let changing = false
    const operations = new Set<string>()
    let privateFields = false
    let restricted = false
    const limited = (): void => {
      restricted = true
      if (!readonly && !privateFields) target?.notice?.('limited')
    }
    const denied = (id: number, background = false): void => {
      if (controller.signal.aborted) return
      if (background) {
        port.postMessage({ seq: id, error: 'unavailable' })
        return
      }
      if (!receivedData && pending === 0) return fail('denied')
      port.postMessage({ seq: id })
      limited()
    }
    const stop = (): void => {
      if (controller.signal.aborted) return
      controller.abort()
      window.clearTimeout(timer)
      signal.removeEventListener('abort', stop)
      frame.remove()
      port.close()
      channel.port2.close()
      if (target)
        void send({
          type: 'plugin.page.close',
          requestId: requestId(),
          payload: { view: target.view },
        }).catch(() => undefined)
      if (!finished) reject(new Error('Page unavailable'))
    }
    const fail = (status: PageStatus = 'failed'): void => {
      if (controller.signal.aborted) return
      stop()
      target?.status(status)
    }
    const timer = window.setTimeout(() => fail(), target ? 15000 : 6500)
    signal.addEventListener('abort', stop, { once: true })
    if (signal.aborted) return stop()
    port.onmessage = ({ data }: MessageEvent<unknown>) => {
      if (controller.signal.aborted) return
      if (!data || typeof data !== 'object' || !('kind' in data)) return fail()
      if (!target) {
        if (
          data.kind !== 'registered' ||
          !('title' in data) ||
          typeof data.title !== 'string' ||
          data.title.length > 100
        )
          return fail()
        finished = true
        const title = /[\\/:<>\p{C}]/u.test(data.title) ? '' : data.title
        const iconPath = 'iconPath' in data ? data.iconPath : undefined
        resolve({
          ...entry,
          title: title || entry.title || entry.moduleName,
          ...(typeof iconPath === 'string' &&
          iconPath.length <= 2048 &&
          /^[Mm][MLHVCSQTAZmlhvcsqtaz0-9., eE+-]+$/u.test(iconPath)
            ? { iconPath }
            : {}),
        })
        stop()
        return
      }
      if (data.kind === 'ready' && !finished) {
        finished = true
        window.clearTimeout(timer)
        target.status('ready')
        resolve(entry)
        return
      }
      if (data.kind === 'dismiss') return target.dismiss()
      if (data.kind === 'unsupported') return fail('unsupported')
      if (data.kind === 'standalone') {
        readonly = true
        target.notice?.('standalone')
        return
      }
      if (data.kind === 'limited') return limited()
      if (data.kind === 'private' || data.kind === 'private-closed') {
        privateFields = data.kind === 'private'
        if (!readonly) target.notice?.(privateFields ? 'private' : restricted ? 'limited' : undefined)
        return
      }
      if (
        data.kind !== 'call' ||
        !('seq' in data) ||
        !('call' in data) ||
        data.seq !== seq + 1 ||
        pending >= 4
      )
        return fail()
      const id = ++seq
      const parsed = pageCallSchema.safeParse(data.call)
      if (!parsed.success) return denied(id)
      const call = parsed.data
      const background = call.method === 'collection.list' && call.purpose === 'refresh'
      if (changing) return denied(id, background)
      if (call.method === 'POST' && (readonly || collection)) return denied(id)
      if (call.method === 'collection.list') {
        if (collection && collection !== call.namespace) return denied(id)
        collection = call.namespace
      }
      if (call.method === 'GET' && call.path.startsWith('/api/')) {
        readonly = true
        target.notice?.('readonly')
      }
      if (call.method === 'collection.write') {
        if (
          !finished ||
          readonly ||
          pending ||
          collection !== call.namespace ||
          !operations.has(call.change.operation)
        )
          return denied(id)
        changing = true
      }
      pending++
      const dispatch = async (): Promise<PageResponse> => {
        return send(
          {
            type: 'plugin.page.call',
            requestId: requestId(),
            payload: { view: target.view, seq: ++hostSeq, call },
          },
          controller.signal,
        )
      }
      void dispatch()
        .catch(() => undefined)
        .then((response) => {
          pending--
          if (call.method === 'collection.write') changing = false
          if (controller.signal.aborted) return
          if (response?.kind === 'error') {
            if (background) {
              port.postMessage({
                seq: id,
                error: response.code === 'expired' ? 'unavailable' : response.code,
              })
              return
            }
            if (response.code === 'expired') operations.clear()
            if (
              response.code === 'validation' ||
              response.code === 'conflict' ||
              response.code === 'expired' ||
              response.code === 'outcome-unknown'
            ) {
              restricted = true
              if (!readonly && !privateFields) target.notice?.(response.code)
            } else if (response.code !== 'declined') limited()
            port.postMessage({ seq: id, error: response.code })
            return
          }
          if (response?.kind !== 'data') return denied(id, background)
          if (call.method === 'collection.list') {
            const result: unknown = JSON.parse(response.json)
            operations.clear()
            if (
              result &&
              typeof result === 'object' &&
              'operations' in result &&
              Array.isArray(result.operations)
            ) {
              for (const name of result.operations as unknown[])
                if (typeof name === 'string') operations.add(name)
            }
            if (!operations.size && !readonly) {
              readonly = true
              target.notice?.('readonly')
            }
          }
          // Optional service probes may fail while the initial collection is loading.
          if (
            (call.method === 'collection.write' || (call.method === 'collection.list' && !receivedData)) &&
            !readonly &&
            !privateFields
          ) {
            restricted = false
            target.notice?.(undefined)
          }
          receivedData = true
          port.postMessage({ seq: id, json: response.json })
        })
        .catch(() => fail())
    }
    const start = async (): Promise<void> => {
      const result = await send(
        {
          type: 'plugin.page.source',
          requestId: requestId(),
          payload: { ref: entry.ref, ...(target ? { view: target.view } : {}) },
        },
        controller.signal,
      )
      if (result.kind !== 'source' && result.kind !== 'source.parts') return fail()
      const source = result.kind === 'source' ? result.source : result.parts.join('')
      const nonce = document.querySelector<HTMLScriptElement>('script[nonce]')?.nonce ?? ''
      const html = await frameDocument(__DSH_PLUGIN_BOOTSTRAP__, source, nonce, locale)
      if (controller.signal.aborted) return
      frame.onload = () => {
        if (controller.signal.aborted) return
        frame.onload = () => fail()
        frame.contentWindow?.postMessage({ source, moduleName: entry.moduleName, probe: !target }, '*', [
          channel.port2,
        ])
      }
      frame.srcdoc = html
      ;(target?.container ?? document.body).append(frame)
    }
    void start().catch(() => fail())
  })
}
