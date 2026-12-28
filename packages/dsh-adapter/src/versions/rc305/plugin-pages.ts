import { randomUUID } from 'node:crypto'
import {
  isLoopbackEndpoint,
  isPageJson,
  isPagePath,
  isPageRead,
  isPageCollection,
  isCollectionChange,
  isCollectionId,
  collectionOperations,
  type CollectionOperation,
  type PluginPageFailureCode,
  PluginPageError,
  isPluginPageOperationId,
  pluginLocalizedText,
  pluginPageSourceBytes,
  supportsPluginPagesVersion,
  type PluginPageCall,
  type PluginPageCandidate,
  type PluginPageRepository,
  type PluginRepository,
  type PluginBundleRepository,
} from '@dsh-vscode/domain'
import type { AlphaLoopbackApiClientOptions } from '../alpha/transport.js'
import { assertValidEndpoint } from '../../transport-internal.js'

type Connection = Pick<AlphaLoopbackApiClientOptions, 'endpoint' | 'fetch' | 'authCookie'>
interface ClientModule {
  moduleName: string
  revision: string
  path: string
  ref: string
  immediate: boolean
}
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
const unavailable = (): Error => new PluginPageError('unavailable')
// A reply that arrived but fails local shape/privacy checks cannot prove a mutation was refused.
class InvalidPageReply extends Error {}
const invalidReply = (): Error => new InvalidPageReply('Plugin page reply is invalid')

/** Web boot graph is not a capability grant. Discard config, isolation and all supplied URLs. */
export function pageModules(graph: unknown): ClientModule[] {
  if (
    !record(graph) ||
    !record(graph.release) ||
    !supportsPluginPagesVersion(graph.release.version) ||
    !Array.isArray(graph.entries) ||
    graph.entries.length > 4096
  )
    throw unavailable()
  const modules = new Map<string, ClientModule>()
  const seen = new Set<string>()
  for (const row of graph.entries as unknown[]) {
    if (!record(row) || typeof row.id !== 'string') continue
    const id = row.id
    if (seen.has(id)) {
      modules.delete(id)
      continue
    }
    seen.add(id)
    if (
      id.length > 214 ||
      !/^(?:@[a-z0-9_-]+\/)?[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/u.test(id) ||
      (row.immediately !== undefined && typeof row.immediately !== 'boolean') ||
      !Array.isArray(row.inject) ||
      !row.inject.every((dep: unknown) => typeof dep === 'string') ||
      !row.inject.some((dep: string) =>
        /^@deepseek-ai\/dsh-client-ui-(?:layout|slots|plugin-manager)$/u.test(dep),
      ) ||
      typeof row.rev !== 'string' ||
      !/^[a-f0-9]{12}$/u.test(row.rev)
    )
      continue
    const path = 'plugins/??' + id + '/client.js&rev=' + row.rev
    if (row.url === path)
      modules.set(id, {
        moduleName: id,
        revision: row.rev,
        path: '/' + path,
        ref: randomUUID(),
        immediate: row.immediately === true,
      })
  }
  return [...modules.values()]
}

export async function readPageResource(response: Response, mime: string, limit: number): Promise<string> {
  const reader = response.body?.getReader()
  if (!reader) throw unavailable()
  try {
    if (
      response.status !== 200 ||
      response.redirected ||
      response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== mime
    )
      throw unavailable()
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let result = ''
    for (;;) {
      const part = await reader.read()
      if (part.done) return result + decoder.decode()
      limit -= part.value.byteLength
      if (limit < 0) throw unavailable()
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

// A configured gateway can distinguish a known refusal from an ambiguous invocation.
// Older gateways use only 200/403/504 and retain the conservative fallback below.
function failureStatus(status: number, mutates: boolean): PluginPageFailureCode | undefined {
  switch (status) {
    case 400:
      return 'unsupported'
    case 403:
      return 'unavailable'
    case 409:
      return 'conflict'
    case 410:
      return 'expired'
    case 422:
      return 'validation'
    case 500:
    case 502:
    case 503:
    case 504:
      return mutates ? 'outcome-unknown' : 'unavailable'
    default:
      return undefined
  }
}
async function readPageReply(response: Response, mutates: boolean): Promise<string> {
  const code = response.redirected ? undefined : failureStatus(response.status, mutates)
  if (code !== undefined) {
    try {
      await response.body?.cancel()
    } catch {
      // The status is already known; release failure must not mask it.
    }
    throw new PluginPageError(code)
  }
  // A delivered response with an unrecognized status cannot prove that a mutation was not applied.
  if (mutates && response.status !== 200 && !response.redirected) {
    try {
      await response.body?.cancel()
    } catch {
      // The status is already known; release failure must not mask it.
    }
    throw new PluginPageError('outcome-unknown')
  }
  try {
    return await readPageResource(response, 'application/json', 262144)
  } catch (error) {
    if (mutates && response.status === 200)
      throw new InvalidPageReply('Plugin page reply is invalid', { cause: error })
    throw error
  }
}

interface Generation {
  abort: AbortController
  modules: Promise<ClientModule[]>
  issued: Map<string, string>
}

export class Rc305PluginPages implements PluginPageRepository {
  private readonly grants = new WeakMap<
    AbortSignal,
    {
      ref: string
      namespace: string
      grant: string
      operations: CollectionOperation[]
      ids: Set<string>
      expiresAt: number
    }
  >()
  private current: Generation | undefined
  private closed = false
  public constructor(
    private readonly connection: Connection,
    private readonly follow: (signal: AbortSignal) => AsyncGenerator<unknown>,
    private readonly inventory: PluginRepository['inventory'],
    private readonly invalidate: () => void,
    private readonly bundles?: Pick<PluginBundleRepository, 'listBundles'>,
  ) {
    assertValidEndpoint(connection.endpoint)
  }

  private generation(): Generation {
    if (
      this.closed ||
      !isLoopbackEndpoint(this.connection.endpoint) ||
      !this.connection.authCookie?.(this.connection.endpoint)
    )
      throw unavailable()
    if (this.current) return this.current
    const abort = new AbortController()
    const stream = this.follow(abort.signal)
    abort.signal.addEventListener(
      'abort',
      () => {
        void stream.return(undefined).catch(() => undefined)
      },
      { once: true },
    )
    const timeout = setTimeout(() => abort.abort(), 8000)
    const modules = stream
      .next()
      .then((first) => {
        if (first.done || !record(first.value) || first.value.type !== 'baseline') throw unavailable()
        const rows = pageModules(first.value.graph)
        // Every graph replacement, rebuild, malformed increment and stream end revokes all handles.
        void stream.next().then(
          () => this.revoke(abort, true),
          () => this.revoke(abort, true),
        )
        return rows
      })
      .catch(() => {
        this.revoke(abort, false)
        throw unavailable()
      })
      .finally(() => clearTimeout(timeout))
    this.current = { abort, modules, issued: new Map() }
    return this.current
  }
  private revoke(abort: AbortController, notify: boolean): void {
    if (this.current?.abort !== abort) return
    this.current = undefined
    abort.abort()
    if (notify && !this.closed) this.invalidate()
  }
  public dispose(): void {
    this.closed = true
    if (this.current) this.revoke(this.current.abort, false)
  }

  public async list(locale: string, signal?: AbortSignal): Promise<PluginPageCandidate[]> {
    const gen = this.generation()
    const combined = bounded(gen, signal)
    const [rows, inventory, installed] = await Promise.all([
      gen.modules,
      this.inventory(combined),
      this.bundles?.listBundles(combined).catch(() => []),
    ])
    combined.throwIfAborted()
    const issued = new Map<string, string>()
    const entries = rows
      .flatMap((client) => {
        const { moduleName, immediate } = client
        const matches = inventory.entries.filter((entry) => entry.moduleName === moduleName)
        const row = matches[0]
        if (matches.length !== 1 || !row?.enabled || row.fiberPhase !== 'active') return []
        // installed describes a profile dependency. Shipped official bundles can
        // be selected directly from the installation without one.
        const bundle = installed?.find(
          (item) =>
            item.enabled &&
            item.availability !== 'missing' &&
            (item.installed || (item.official && item.availability === 'installation')) &&
            item.rows.some((plugin) => plugin.moduleName === moduleName && plugin.entryId === row.entryId),
        )
        if (!immediate && !bundle) return []
        if (gen.issued.get(client.ref) !== row.entryId) client.ref = randomUUID()
        const ref = client.ref
        issued.set(ref, row.entryId)
        const title = pluginLocalizedText(
          row.meta?.title ?? bundle?.title,
          locale === 'zh' ? 'zh-CN' : locale,
        )
        const icon = row.meta?.icon ?? bundle?.icon
        return [
          {
            moduleName,
            ref,
            ...(title && title.length <= 100 && !/[\\/:<>\p{C}]/u.test(title) ? { title } : {}),
            ...(icon &&
            icon.length <= 65536 &&
            /^data:image\/(?:png|jpeg|webp|gif|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/u.test(icon)
              ? { icon }
              : {}),
          },
        ]
      })
      .slice(0, 32)
    gen.issued = issued
    return entries
  }
  private async active(
    ref: string,
    signal?: AbortSignal,
  ): Promise<{ row: ClientModule; combined: AbortSignal; cookie: string }> {
    const gen = this.current
    if (!gen) throw unavailable()
    const combined = bounded(gen, signal)
    const row = (await gen.modules).find((item) => item.ref === ref)
    if (!row || !gen.issued.has(ref)) throw unavailable()
    const matches = (await this.inventory(combined)).entries.filter(
      (entry) => entry.moduleName === row.moduleName,
    )
    const entry = matches[0]
    if (
      matches.length !== 1 ||
      !entry?.enabled ||
      entry.fiberPhase !== 'active' ||
      entry.entryId !== gen.issued.get(ref)
    ) {
      gen.issued.delete(ref)
      throw unavailable()
    }
    const cookie = this.connection.authCookie?.(this.connection.endpoint)
    combined.throwIfAborted()
    if (!cookie) throw unavailable()
    return { row, combined, cookie }
  }
  public async source(ref: string, signal?: AbortSignal): Promise<string> {
    const { row, combined, cookie } = await this.active(ref, signal)
    const response = await this.connection.fetch(new URL(row.path, this.connection.endpoint.baseUrl), {
      signal: combined,
      redirect: 'error',
      headers: { Cookie: cookie, 'X-Dsh-Page-Source': 'parts-v1' },
    })
    const source = await readPageResource(response, 'text/javascript', pluginPageSourceBytes)
    combined.throwIfAborted()
    if (!source || hasPrivateValue(source, cookie, this.connection.endpoint.baseUrl)) throw unavailable()
    return source
  }
  public async invoke(
    ref: string,
    call: PluginPageCall,
    signal?: AbortSignal,
    lifetime?: AbortSignal,
  ): Promise<string> {
    lifetime?.throwIfAborted()
    if (
      'namespace' in call
        ? !isPageCollection(call.namespace) ||
          (call.method === 'collection.write' && !isCollectionChange(call.change))
        : call.method === 'GET'
          ? !isPageRead(call.path)
          : call.method !== 'POST' ||
            !isPagePath(call.path) ||
            !isPageJson(call.body, 65536) ||
            Buffer.byteLength(call.body) > 65536
    )
      throw new PluginPageError('validation')
    if ('operationId' in call && call.operationId !== undefined && !isPluginPageOperationId(call.operationId))
      throw new PluginPageError('validation')
    let permission = lifetime && this.grants.get(lifetime)
    if (permission && permission.expiresAt <= Date.now()) {
      if (lifetime) this.grants.delete(lifetime)
      if (call.method === 'collection.write') throw new PluginPageError('expired')
      permission = undefined
    }
    if (call.method === 'collection.list' && lifetime) this.grants.delete(lifetime)
    if (
      call.method === 'collection.write' &&
      (!permission ||
        permission.ref !== ref ||
        permission.namespace !== call.namespace ||
        !permission.operations.includes(call.change.operation) ||
        ('id' in call.change && !permission.ids.has(call.change.id)))
    )
      throw unavailable()
    const callerSignal = lifetime ? AbortSignal.any([lifetime, ...(signal ? [signal] : [])]) : signal
    const { row, combined, cookie } = await this.active(ref, callerSignal)
    const url = new URL('/__vscode_dsh/plugin-page/v1', this.connection.endpoint.baseUrl)
    const mutationId =
      call.method === 'POST' || call.method === 'collection.write'
        ? { 'X-Dsh-Operation-Id': call.operationId ?? randomUUID() }
        : {}
    const headers = {
      Cookie: cookie,
      'X-Dsh-Module': row.moduleName,
      'X-Dsh-Revision': row.revision,
      ...('namespace' in call
        ? { 'X-Dsh-Collection': call.namespace, ...(lifetime ? { 'X-Dsh-Collection-Mode': 'edit-v2' } : {}) }
        : { 'X-Dsh-Path': call.path }),
    }
    const options = { redirect: 'error', signal: combined } as const
    if ('namespace' in call) {
      const writing = call.method === 'collection.write'
      const body = writing ? JSON.stringify(call.change) : undefined
      if (
        body &&
        (Buffer.byteLength(body) > 65536 || hasPrivateValue(body, cookie, this.connection.endpoint.baseUrl))
      )
        throw unavailable()
      const writeGrant = writing ? permission?.grant : undefined
      if (writing && (!permission || !body || !writeGrant)) throw unavailable()
      // Only the final mutating request is retry-unsafe. Keep known refusals distinct;
      // a lost/ambiguous answer must never invite an automatic replay.
      try {
        const response = await this.connection.fetch(
          url,
          writing && body && writeGrant
            ? {
                ...options,
                method: 'POST',
                headers: {
                  ...headers,
                  ...mutationId,
                  'X-Dsh-Grant': writeGrant,
                  'Content-Type': 'application/json',
                },
                body,
              }
            : { ...options, headers, ...mutationId },
        )
        const json = await readPageReply(response, writing)
        combined.throwIfAborted()
        if (!isPageJson(json, 262144)) throw invalidReply()
        const result: unknown = JSON.parse(json)
        const canonical = JSON.stringify(result)
        if (hasPrivateValue(canonical, cookie, this.connection.endpoint.baseUrl)) throw invalidReply()
        if (writing) {
          if (
            !permission ||
            canonical.includes(permission.grant) ||
            !record(result) ||
            Object.keys(result).length !== 1
          )
            throw invalidReply()
          const { value } = result
          if (call.change.operation === 'delete') {
            if (typeof value !== 'boolean') throw invalidReply()
            if (value) permission.ids.delete(call.change.id)
          } else {
            if (
              !record(value) ||
              typeof value.id !== 'string' ||
              !isCollectionId(value.id) ||
              ('id' in call.change && call.change.id !== value.id)
            )
              throw invalidReply()
            if (editable(value)) permission.ids.add(value.id)
            else permission.ids.delete(value.id)
          }
          return canonical
        }
        if (Array.isArray(result)) return canonical
        if (
          !lifetime ||
          !record(result) ||
          Object.keys(result).length !== 4 ||
          !Array.isArray(result.items) ||
          !Array.isArray(result.operations) ||
          result.operations.length > collectionOperations.length ||
          typeof result.grant !== 'string' ||
          !/^([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/u.test(result.grant) ||
          typeof result.expiresAt !== 'number' ||
          !Number.isSafeInteger(result.expiresAt) ||
          result.expiresAt <= 0
        )
          throw invalidReply()
        const { items, grant, operations: offered, expiresAt } = result
        const operations = collectionOperations.filter((op) => offered.includes(op))
        if (operations.length !== result.operations.length || JSON.stringify(items).includes(grant))
          throw invalidReply()
        const ids = new Set<string>()
        for (const item of items as unknown[]) if (editable(item)) ids.add(item.id)
        this.grants.set(lifetime, { ref, namespace: call.namespace, grant, operations, ids, expiresAt })
        return JSON.stringify({ items, operations })
      } catch (error) {
        if (error instanceof PluginPageError) {
          if (error.code === 'expired' && lifetime) this.grants.delete(lifetime)
          throw error
        }
        if (writing && !callerSignal?.aborted) throw new PluginPageError('outcome-unknown', { cause: error })
        if (error instanceof InvalidPageReply) throw new PluginPageError('unavailable', { cause: error })
        throw error
      }
    }
    // The private receipt binds this call to a particular registration. Never fetch the requested path.
    const grant = await this.connection.fetch(url, { ...options, headers })
    const receipt = await readPageResource(grant, 'text/plain', 36)
    if (!/^[a-f0-9-]{36}$/u.test(receipt)) throw unavailable()
    combined.throwIfAborted()
    const mutating = call.method === 'POST'
    try {
      const response = await this.connection.fetch(url, {
        ...options,
        method: call.method,
        headers: { ...headers, ...mutationId, 'X-Dsh-Grant': receipt, 'Content-Type': 'application/json' },
        ...(call.method === 'POST' ? { body: call.body } : {}),
      })
      const json = await readPageReply(response, mutating)
      combined.throwIfAborted()
      if (!isPageJson(json, 262144)) throw invalidReply()
      const canonical = JSON.stringify(JSON.parse(json) as unknown)
      if (hasPrivateValue(canonical, cookie, this.connection.endpoint.baseUrl) || canonical.includes(receipt))
        throw invalidReply()
      return canonical
    } catch (error) {
      if (error instanceof PluginPageError) throw error
      if (mutating && !callerSignal?.aborted) throw new PluginPageError('outcome-unknown', { cause: error })
      if (error instanceof InvalidPageReply) throw new PluginPageError('unavailable', { cause: error })
      throw error
    }
  }
}

// Authorize only plain records returned by this view, never task or workspace rows.
function editable(item: unknown): item is { id: string } {
  return (
    record(item) &&
    typeof item.id === 'string' &&
    isCollectionId(item.id) &&
    !('lane' in item) &&
    !('schedule' in item) &&
    !('workspace' in item)
  )
}

function hasPrivateValue(text: string, cookie: string, origin: string): boolean {
  if (text.includes(origin) || text.includes(cookie)) return true
  return cookie.split(';').some((pair) => {
    const value = pair.slice(pair.indexOf('=') + 1).trim()
    return value.length > 0 && text.includes(value)
  })
}

function bounded(gen: Generation, signal?: AbortSignal): AbortSignal {
  return AbortSignal.any([gen.abort.signal, AbortSignal.timeout(10000), ...(signal ? [signal] : [])])
}
