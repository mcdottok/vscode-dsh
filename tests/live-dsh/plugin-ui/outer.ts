declare function acquireVsCodeApi(): { postMessage: (value: unknown) => void }
const host = acquireVsCodeApi()
const frame = document.createElement('iframe')
const channel = new MessageChannel()
frame.sandbox.add('allow-scripts')
frame.referrerPolicy = 'no-referrer'
frame.title = 'DSH UI probe'
frame.width = '360'
frame.height = '640'
channel.port1.onmessage = (event: MessageEvent<unknown>) => {
  if (event.data === 'done') {
    frame.remove()
    channel.port1.close()
  }
  host.postMessage(event.data)
}
window.addEventListener('message', (event: MessageEvent<unknown>) => {
  if (event.source !== null && event.source === frame.contentWindow) {
    host.postMessage('failed')
    return
  }
  if (event.origin !== self.origin || event.origin === 'null') return
  if (
    typeof event.data === 'object' &&
    event.data !== null &&
    'html' in event.data &&
    typeof event.data.html === 'string'
  ) {
    frame.onload = () => {
      host.postMessage('loaded')
      frame.contentWindow?.postMessage(event.data, '*', [channel.port2])
    }
    frame.srcdoc = event.data.html
    document.body.append(frame)
  } else channel.port1.postMessage(event.data)
})
host.postMessage('ready')
