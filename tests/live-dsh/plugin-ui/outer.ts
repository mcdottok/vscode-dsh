import { runPage, type PageSender } from '../../../apps/webview/src/features/plugin-pages/sandbox.js'
declare function acquireVsCodeApi(): { postMessage: (value: unknown) => void }
const host = acquireVsCodeApi()
const pending = new Map<number, (json: string) => void>()
const controller = new AbortController()
const fail = (): void => host.postMessage('failed')
async function exercise(source: string, moduleName: string): Promise<void> {
  const notes = moduleName === '@zzerx/dsh-plugin-notes'
  const entry = { ref: crypto.randomUUID(), moduleName }
  const send: PageSender = (request) => {
    if (request.type === 'plugin.page.source') return Promise.resolve({ kind: 'source', source })
    if (request.type === 'plugin.page.close') return Promise.resolve({ kind: 'closed' })
    if (request.type !== 'plugin.page.call') throw new Error('Unexpected')
    const { seq, call } = request.payload

    return new Promise((resolve) => {
      pending.set(seq, (json) => resolve({ kind: 'data', json }))
      if ('namespace' in call) {
        if (!notes) throw new Error('Unexpected collection')
        host.postMessage({ seq, call })
        return
      }
      host.postMessage({
        seq,
        method: call.method,
        path: call.path,
        body: call.method === 'POST' ? call.body : null,
      })
    })
  }
  const registered = await runPage(entry, 'zh', send, controller.signal)
  if (
    (!notes && (registered.title !== '健身打卡' || !registered.iconPath)) ||
    document.querySelector('iframe')
  )
    throw new Error('Missing slot or retained probe')
  host.postMessage('loaded')
  const container = document.getElementById('root')!
  container.style.height = '640px'
  container.style.width = '360px'
  await runPage(registered, 'zh', send, controller.signal, {
    container,
    view: crypto.randomUUID(),
    dismiss: fail,
    confirmWrite: (change) =>
      Promise.resolve(
        notes &&
          ((change.operation === 'create' && change.fields.title === 'Sandbox memo') ||
            (change.operation === 'update' && change.fields.text === 'Updated text')),
      ),
    status: (value) => {
      if (value !== 'ready') fail()
    },
  })
}
window.addEventListener('message', (event: MessageEvent<unknown>) => {
  if (
    event.source !== null &&
    event.source === document.querySelector('iframe')?.contentWindow &&
    event.origin === 'null'
  ) {
    if (event.data === 'collection-ready') host.postMessage('collection-ready')
    if (event.data === 'done') {
      controller.abort()
      if (document.querySelector('iframe')) return fail()
    }
    if (event.data === 'isolated' || event.data === 'done' || event.data === 'failed')
      host.postMessage(event.data)
    return
  }
  if (event.origin !== self.origin || event.origin === 'null') return
  const data = event.data
  if (data === 'create-fixture' || data === 'reopen-fixture')
    document.querySelector('iframe')?.contentWindow?.postMessage(data, '*')
  if (!data || typeof data !== 'object') return
  if ('source' in data && typeof data.source === 'string' && 'id' in data && typeof data.id === 'string')
    void exercise(data.source, data.id).catch(fail)
  if ('seq' in data && typeof data.seq === 'number' && 'json' in data && typeof data.json === 'string') {
    pending.get(data.seq)?.(data.json)
    pending.delete(data.seq)
  }
})
host.postMessage('ready')
