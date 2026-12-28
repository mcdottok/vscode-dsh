import { cp, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readPageResource } from '../../../packages/dsh-adapter/src/versions/rc305/plugin-pages.js'
import { planCount } from './fixture.js'
import { adapterOptions, startManagedRuntime } from '../harness.js'
import { Rc305VersionAdapter } from '../../../packages/dsh-adapter/src/versions/rc305/adapter.js'
import {
  parseServerOrigin,
  type DshBackend,
  type PluginPageCall,
} from '../../../packages/domain/src/index.js'
import { PluginPages } from '../../../packages/application/src/use-cases/plugin-pages.js'
import { pageResponse } from '../../../packages/webview-protocol/src/plugin-pages.js'

export const collectionSample = '@zzerx/dsh-plugin-notes'
export const sample = '@langdex/dsh-keep-fit'
export const version = '0.3.0-rc.5'

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export interface SampleBackend {
  collection?: { bundle: string; invoke: (call: PluginPageCall) => Promise<string> }
  bundle: string
  state(): Promise<string>
  info(): Promise<string>
  save(body: string): Promise<string>
}

type Check = (backend: SampleBackend) => Promise<void>
export async function withSample(check: Check, reopen?: Check): Promise<void> {
  const source = process.env.DSH_UI_SAMPLE
  if (!source || !process.env.DSH_LIVE_RUNTIME || process.env.DSH_LIVE_RUNTIME_VERSION !== version)
    throw new Error('Select the exact test runtime and sample')
  const pkg: unknown = JSON.parse(await readFile(join(source, 'package.json'), 'utf8'))
  if (!record(pkg) || pkg.name !== sample || pkg.version !== '1.2.2')
    throw new Error('Unexpected test sample')
  const home = await mkdtemp(join(tmpdir(), 'dsh-page-'))
  const patchFile = join(home, 'sample.patch.yml')
  try {
    const target = join(home, 'node_modules', sample)
    await mkdir(target, { recursive: true })
    for (const file of ['package.json', 'index.js', 'client.js', 'icon.svg'])
      await copyFile(join(source, file), join(target, file))
    const observer = process.env.DSH_TEST_OBSERVER
    if (!observer) throw new Error('Missing test companion')
    const companion = '    - id: observer\n      name: "' + observer.replaceAll('\\', '/') + '"\n'
    const notes = process.env.DSH_UI_NOTES
    if (notes) {
      const pkg: unknown = JSON.parse(await readFile(join(notes, 'package.json'), 'utf8'))
      if (
        !process.env.DSH_UI_CONNECT ||
        !record(pkg) ||
        pkg.name !== collectionSample ||
        pkg.version !== '0.8.0'
      )
        throw new Error('Unexpected collection sample')
      const profile = join(home, 'profiles', 'web')
      await mkdir(profile, { recursive: true })
      await writeFile(
        join(profile, 'package.json'),
        JSON.stringify({
          name: 'dsh-profile-web',
          private: true,
          dependencies: { [collectionSample]: pkg.version },
          dsh: {
            profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', collectionSample] },
          },
        }),
      )
      for (const file of ['package.json', 'lib', 'locale', 'assets', 'cordis.patch.yml'])
        await cp(join(notes, file), join(profile, 'node_modules', collectionSample, file), {
          recursive: true,
        })
    }
    const plugin = '    - id: ui-probe\n      name: "' + sample + '"\n'
    // Regression: both plugins used to wait for webServer, so the first one registered unseen.
    const rows = process.env.DSH_UI_CONNECT ? plugin + companion : companion + plugin
    await writeFile(patchFile, '- insert:\n' + rows)
    await exerciseRuntime(home, patchFile, check)
    if (reopen) {
      if (process.env.DSH_UI_CONNECT) await writeFile(patchFile, '- insert:\n' + companion + plugin)
      await exerciseRuntime(home, patchFile, reopen)
    }
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 4 })
  }
}

async function exerciseRuntime(home: string, patchFile: string, check: Check): Promise<void> {
  const abort = new AbortController()
  const runtime = await startManagedRuntime({
    dshHome: home,
    patchFile,
    nodeExecutable: process.env.DSH_UI_NODE ?? process.execPath,
  })
  let desktop: DshBackend | undefined
  const pages = new PluginPages(() => (desktop ?? runtime.backend).pluginPages)
  try {
    const { backend, launchUrl } = runtime
    const { endpoint } = backend.connection
    if (!launchUrl || new URL(launchUrl).origin !== endpoint.baseUrl) throw new Error('Missing owned login')
    const login = await fetch(launchUrl, { redirect: 'manual', signal: AbortSignal.timeout(5000) })
    await login.body?.cancel()
    const cookie = login.headers.getSetCookie()[0]?.split(';')[0]
    if (!cookie) throw new Error('Missing login cookie')
    const inventory = await backend.plugins.inventory()
    if (
      !inventory.entries.some(
        (row) => row.moduleName.endsWith('test-companion.mjs') && row.fiberPhase === 'active',
      )
    )
      throw new Error(
        'Companion not active ' +
          String(inventory.entries.find((row) => row.moduleName.endsWith('test-companion.mjs'))?.fiberPhase),
      )
    if (
      !inventory.entries.some(
        (row) => row.moduleName === sample && row.enabled && row.fiberPhase === 'active',
      )
    )
      throw new Error('Sample not active')
    if (process.env.DSH_UI_CONNECT) {
      const address = await fetch(endpoint.baseUrl + '/api/vscode-desktop-connect', {
        method: 'POST',
        headers: { cookie },
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      })
      if (address.status !== 200) throw new Error('Desktop test carrier unavailable')
      const launch: unknown = await address.json()
      if (!record(launch) || typeof launch.url !== 'string') throw new Error('Missing test login')
      const target = new URL(launch.url)
      const origin = parseServerOrigin(target.origin)
      if (
        !origin ||
        origin.host !== '127.0.0.1' ||
        target.protocol !== 'http:' ||
        origin.port === endpoint.port
      )
        throw new Error('Expected dedicated local test carrier')
      const session = await fetch(target, { redirect: 'manual', signal: AbortSignal.timeout(5000) })
      await session.body?.cancel()
      const value = session.headers.getSetCookie()[0]?.split(';')[0]
      if (session.status !== 303 || !value) throw new Error('Desktop login failed')
      const adapter = new Rc305VersionAdapter(adapterOptions({ value }))
      desktop = await adapter.createBackend({
        ...backend.connection,
        endpoint: origin,
        ownership: 'external',
      })
    }
    const directory = await pages.list('zh-CN', abort.signal)
    let collection: SampleBackend['collection']
    if (process.env.DSH_UI_NOTES) {
      const row = directory.find((item) => item.moduleName === collectionSample)
      if (!row)
        throw new Error(
          'No active collection: ' +
            String(inventory.entries.find((item) => item.moduleName === collectionSample)?.fiberPhase),
        )
      let sequence = 0
      collection = {
        bundle: await pages.source('notes', row.ref, 'notes-view', abort.signal),
        invoke: async (call) => {
          const json = await pages.invoke('notes', 'notes-view', ++sequence, call, abort.signal)
          pageResponse.parse({ kind: 'data', json })
          return json
        },
      }
    }
    const page = directory.find((row) => row.moduleName === sample)
    if (!page) throw new Error('No active page candidate')
    const bundle = await pages.source('sidebar', page.ref, 'test-view', abort.signal)
    let seq = 0
    const invoke = async (call: PluginPageCall): Promise<string> => {
      const json = await pages.invoke('sidebar', 'test-view', ++seq, call, abort.signal)
      pageResponse.parse({ kind: 'data', json })
      return json
    }
    const denied = await invoke({ method: 'GET', path: '/dsh-keep-fit-api/other' }).then(
      () => false,
      () => true,
    )
    if (!denied) throw new Error('Cross-plugin nested route was admitted')
    const state = (): Promise<string> => invoke({ method: 'GET', path: '/dsh-keep-fit-api/state' })
    const info = (): Promise<string> => invoke({ method: 'GET', path: '/dsh-keep-fit-api/plugin.info' })
    if (desktop) {
      const status = await invoke({ method: 'GET', path: '/dsh-keep-fit-api/sync.status' })
      const document: unknown = JSON.parse(status)
      if (
        !record(document) ||
        !record(document.sync) ||
        !record(document.sync.config) ||
        typeof document.sync.config.configured !== 'boolean' ||
        !record(document.sync.local) ||
        /"(?:username|credentialRef|dataFile|dataDir|configFile|url|remotePath|hasPassword)"\s*:/iu.test(
          status,
        )
      )
        throw new Error('Expected redacted sync status')
    }
    const save = (body: string): Promise<string> =>
      invoke({ method: 'POST', path: '/dsh-keep-fit-api/plan.save', body })
    const original = async (): Promise<string> =>
      readPageResource(
        await fetch(endpoint.baseUrl + '/dsh-keep-fit-api/state', {
          headers: { cookie },
          redirect: 'error',
          signal: AbortSignal.any([abort.signal, AbortSignal.timeout(5000)]),
        }),
        'application/json',
        262144,
      )
    const shadow = await fetch(endpoint.baseUrl + '/dsh-keep-fit-api/other', {
      headers: { cookie },
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    })
    if ((await readPageResource(shadow, 'application/json', 256)) !== '{"fixture":true}')
      throw new Error('Shadow fixture absent')
    await check({ ...(collection ? { collection } : {}), bundle, state, save, info })
    if (planCount(await original()) !== planCount(await state()))
      throw new Error('Original plugin state differs')
  } finally {
    pages.close('notes')
    pages.close('sidebar')
    abort.abort()
    try {
      await desktop?.close()
    } finally {
      await runtime.stop()
    }
  }
}
