import * as vscode from 'vscode'
import { randomBytes } from 'node:crypto'
import { planCount, SampleGate } from './fixture.js'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pageCallSchema } from '../../../packages/webview-protocol/src/plugin-pages.js'
import { collectionSample, sample, withSample, type SampleBackend } from './runtime.js'

function documentHtml(script: string, nonce: string): string {
  const rule = "'nonce-" + nonce + "'"
  const csp =
    "default-src 'none'; frame-src 'none'; connect-src 'none'; base-uri 'none'; form-action 'none'; style-src-attr 'unsafe-inline'; style-src-elem " +
    rule +
    '; script-src ' +
    rule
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

async function exercise(backend: SampleBackend, write: boolean, notes = false): Promise<void> {
  const outer = await readFile(join(__dirname, 'outer.js'), 'utf8')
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
  const collection = notes ? backend.collection : undefined
  let writes = 0
  const gate = new SampleGate(backend, write)
  const timer = setTimeout(() => reject(new Error('Page timed out at ' + stage)), 18000)
  const handle = async (message: unknown): Promise<void> => {
    if (collection && message === 'collection-ready') {
      await view.postMessage(write ? 'create-fixture' : 'reopen-fixture')
      return
    }
    if (message === 'ready' && stage === 'created') {
      stage = 'ready'
      await view.postMessage({
        source: collection?.bundle ?? backend.bundle,
        id: collection ? collectionSample : sample,
      })
      return
    }
    if ((message === 'loaded' && stage === 'ready') || (message === 'isolated' && stage === 'loaded')) {
      stage = message
      return
    }
    if (stage === 'isolated' && message === 'done' && (collection ? writes === 1 : gate.complete())) {
      resolve()
      return
    }
    if (stage !== 'isolated' && stage !== 'loaded') throw new Error('Unexpected frame event at ' + stage)
    if (collection) {
      if (!message || typeof message !== 'object' || !('seq' in message) || !('call' in message))
        throw new Error('Unexpected collection message')
      const call = pageCallSchema.parse(message.call)
      if (!('namespace' in call) || call.namespace !== 'notes') throw new Error('Unexpected collection')
      if (
        call.method === 'collection.write' &&
        (writes++ ||
          !(write
            ? call.change.operation === 'create' && call.change.fields.title === 'Sandbox memo'
            : call.change.operation === 'update' && call.change.fields.text === 'Updated text'))
      )
        throw new Error('Unexpected write')
      const json = await collection.invoke(call)
      await view.postMessage({ seq: message.seq, json })
      return
    }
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
      if (backend.collection) await exercise(backend, true, true)
      if (planCount(await backend.state()) !== 1) throw new Error('Missing saved plan')
    },
    async (backend) => {
      if (planCount(await backend.state()) !== 1) throw new Error('Plan missing after restart')
      console.log('DSH_PROBE_REOPEN')
      await exercise(backend, false)
      if (backend.collection) {
        const snapshot = await backend.collection.invoke({ method: 'collection.list', namespace: 'notes' })
        if (!snapshot.includes('Sandbox memo') || !snapshot.includes('Sample text'))
          throw new Error('Missing saved collection record')
        await exercise(backend, false, true)
        const edited = await backend.collection.invoke({ method: 'collection.list', namespace: 'notes' })
        if (!edited.includes('Sandbox memo') || !edited.includes('Updated text'))
          throw new Error('Missing edit')
      }
    },
  )
  console.log('DSH_PROBE_COMPLETE')
  await writeFile(join(__dirname, 'complete'), 'ok')
}
