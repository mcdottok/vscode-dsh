import * as vscode from 'vscode'
import { randomBytes, createHash } from 'node:crypto'
import { planCount, SampleGate } from './fixture.js'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { sample, withSample, type SampleBackend } from './runtime.js'

function hash(script: string): string {
  return "'sha256-" + createHash('sha256').update(script).digest('base64') + "'"
}

function documentHtml(script: string, nonce: string, inner?: string): string {
  const rule = "'nonce-" + nonce + "'"
  const csp =
    "default-src 'none'; frame-src 'none'; connect-src 'none'; base-uri 'none'; form-action 'none'; style-src-attr 'unsafe-inline'; style-src-elem " +
    rule +
    '; script-src ' +
    (inner === undefined ? rule : hash(script) + ' ' + hash(inner))
  return (
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' +
    csp +
    '"></head><body><div id="root"></div><script nonce="' +
    nonce +
    '">' +
    script +
    '</script></body></html>'
  )
}

async function exercise(backend: SampleBackend, write: boolean): Promise<void> {
  const [outer, frame] = await Promise.all(
    ['outer.js', 'frame.js'].map((file) => readFile(join(__dirname, file), 'utf8')),
  )
  if (!outer || !frame) throw new Error('Missing test scripts')
  const panel = vscode.window.createWebviewPanel('probe', 'Plugin UI probe', vscode.ViewColumn.One, {
    enableScripts: true,
    localResourceRoots: [],
  })
  const nonce = randomBytes(24).toString('base64')
  const view = panel.webview
  let resolve!: () => void
  let reject!: (error: unknown) => void
  const promise = new Promise<void>((accept, deny) => {
    resolve = accept
    reject = deny
  })
  let stage = 'created'
  const gate = new SampleGate(backend, write)
  const timer = setTimeout(() => reject(new Error('Page timed out at ' + stage)), 18000)
  const handle = async (message: unknown): Promise<void> => {
    if (message === 'ready' && stage === 'created') {
      stage = 'ready'
      await view.postMessage({
        source: backend.bundle,
        html: documentHtml(frame, nonce, backend.bundle),
        id: sample,
        write,
      })
      return
    }
    if (
      (message === 'loaded' && stage === 'ready') ||
      (message === 'isolated' && stage === 'loaded') ||
      (message === 'mounted' && stage === 'isolated')
    ) {
      stage = message
      return
    }
    if (stage === 'mounted' && message === 'done' && gate.complete()) {
      resolve()
      return
    }
    if (stage !== 'mounted') throw new Error('Unexpected frame event at ' + stage)
    const reply = await gate.request(message)
    await view.postMessage(reply)
  }
  const listener = view.onDidReceiveMessage((message: unknown) => {
    void handle(message).catch(reject)
  })
  try {
    view.html = documentHtml(outer, nonce)
    await promise
  } finally {
    gate.close()
    clearTimeout(timer)
    listener.dispose()
    panel.dispose()
  }
}

export async function run(): Promise<void> {
  console.log('DSH_PROBE_START')
  await withSample(
    async (backend) => {
      if (planCount(await backend.state()) !== 0) throw new Error('Expected fresh state')
      console.log('DSH_PROBE_WRITE')
      await exercise(backend, true)
      if (planCount(await backend.state()) !== 1) throw new Error('Missing saved plan')
    },
    async (backend) => {
      if (planCount(await backend.state()) !== 1) throw new Error('Plan missing after restart')
      console.log('DSH_PROBE_REOPEN')
      await exercise(backend, false)
    },
  )
  console.log('DSH_PROBE_COMPLETE')
  await writeFile(join(__dirname, 'complete'), 'ok')
}
