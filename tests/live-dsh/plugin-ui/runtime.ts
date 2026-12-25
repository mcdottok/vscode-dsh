import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AlphaLoopbackApiClient } from '../../../packages/dsh-adapter/src/versions/alpha/transport.js'
import { adapterOptions, startManagedRuntime } from '../harness.js'

export const sample = '@langdex/dsh-keep-fit'
export const version = '0.3.0-rc.5'

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// rc305 packages/client/hmr/src/types.ts and packages/client/modules/src/index.ts.
// Never use a server-provided URL directly, or pass graph config to the client.
export function bundlePath(frame: unknown, moduleName: string): string {
  if (!record(frame) || frame.type !== 'baseline' || !record(frame.graph)) throw new Error('Missing baseline')
  const { release, entries } = frame.graph
  if (
    !record(release) ||
    release.version !== version ||
    !Array.isArray(entries) ||
    entries.length > 4096 ||
    !/^(?:@[a-z0-9-]+\/)?[a-z0-9-]+$/u.test(moduleName)
  )
    throw new Error('Unsupported client graph')
  if (moduleName.length > 214) throw new Error('Invalid module name')
  const rows: unknown[] = entries.filter((row: unknown) => record(row) && row.id === moduleName)
  const row = rows[0]
  if (rows.length !== 1 || !record(row) || typeof row.rev !== 'string' || !/^[a-f0-9]{12}$/u.test(row.rev))
    throw new Error('Missing or ambiguous module')
  const path = 'plugins/??' + moduleName + '/client.js&rev=' + row.rev
  if (row.url !== path) throw new Error('Unexpected bundle reference')
  return '/' + path
}

export async function readBounded(response: Response, mime: string, limit: number): Promise<string> {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Missing response')
  try {
    if (
      response.status !== 200 ||
      response.redirected ||
      response.headers.get('content-type')?.split(';')[0] !== mime
    )
      throw new Error('Invalid response type or status: ' + String(response.status))
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let result = ''
    for (;;) {
      const part = await reader.read()
      if (part.done) return result + decoder.decode()
      limit -= part.value.byteLength
      if (limit < 0) throw new Error('Response too large')
      result += decoder.decode(part.value, { stream: true })
    }
  } finally {
    try {
      await reader.cancel()
    } finally {
      reader.releaseLock()
    }
  }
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
    await writeFile(patchFile, '- insert:\n    - id: ui-probe\n      name: "' + sample + '"\n')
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
        (row) => row.moduleName === sample && row.enabled && row.fiberPhase === 'active',
      )
    )
      throw new Error('Sample not active')
    const transport = new AlphaLoopbackApiClient({ ...adapterOptions({ value: cookie }), endpoint })
    let path: string
    try {
      const stream = transport.openRemoteStream('pluginEvents/follow', {}, AbortSignal.timeout(8000))
      try {
        path = bundlePath((await stream.next()).value, sample)
      } finally {
        await stream.return(undefined)
      }
    } finally {
      await transport.close()
    }
    const request = (route: string, body?: string): Promise<Response> =>
      fetch(endpoint.baseUrl + route, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body }),
        redirect: 'error',
        signal: AbortSignal.any([abort.signal, AbortSignal.timeout(5000)]),
      })
    const bundle = await readBounded(await request(path), 'text/javascript', 1024 * 1024)
    // Test fixture only. No path, headers or destination supplied by plugin code.
    const state = async (): Promise<string> =>
      readBounded(await request('/dsh-keep-fit-api/state'), 'application/json', 256 * 1024)
    const save = async (body: string): Promise<string> =>
      readBounded(await request('/dsh-keep-fit-api/plan.save', body), 'application/json', 256 * 1024)
    const info = async (): Promise<string> =>
      readBounded(await request('/dsh-keep-fit-api/plugin.info'), 'application/json', 8192)
    await check({ bundle, state, save, info })
  } finally {
    abort.abort()
    await runtime.stop()
  }
}
