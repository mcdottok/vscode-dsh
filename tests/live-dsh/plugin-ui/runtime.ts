import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readPageResource } from '../../../packages/dsh-adapter/src/versions/rc305/plugin-pages.js'
import { planCount } from './fixture.js'
import { startManagedRuntime } from '../harness.js'

export const sample = '@langdex/dsh-keep-fit'
export const version = '0.3.0-rc.5'

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export interface SampleBackend {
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
    await writeFile(
      patchFile,
      '- insert:\n    - id: observer\n      name: "' +
        observer.replaceAll('\\', '/') +
        '"\n    - id: ui-probe\n      name: "' +
        sample +
        '"\n',
    )
    await exerciseRuntime(home, patchFile, check)
    if (reopen) await exerciseRuntime(home, patchFile, reopen)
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
    const repo = backend.pluginPages
    if (!repo) throw new Error('No installed adapter capability')
    const page = (await repo.list('zh-CN')).find((row) => row.moduleName === sample)
    if (!page) throw new Error('No active page candidate')
    const bundle = await repo.source(page.ref)
    const denied = await repo.invoke(page.ref, { method: 'GET', path: '/dsh-keep-fit-api/other' }).then(
      () => false,
      () => true,
    )
    if (!denied) throw new Error('Cross-plugin nested route was admitted')
    const state = (): Promise<string> =>
      repo.invoke(page.ref, { method: 'GET', path: '/dsh-keep-fit-api/state' })
    const info = (): Promise<string> =>
      repo.invoke(page.ref, { method: 'GET', path: '/dsh-keep-fit-api/plugin.info' })
    const save = (body: string): Promise<string> =>
      repo.invoke(page.ref, { method: 'POST', path: '/dsh-keep-fit-api/plan.save', body })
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
    await check({ bundle, state, save, info })
    if (planCount(await original()) !== planCount(await state()))
      throw new Error('Original plugin state differs')
  } finally {
    abort.abort()
    await runtime.stop()
  }
}
