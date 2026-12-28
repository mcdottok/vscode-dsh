import type { Context } from '@deepseek-ai/cordis'
import {
  isCollectionChange,
  isPageCollection,
  isPageRead,
  isPluginPageOperationId,
  supportsPluginPagesVersion,
  type CollectionOperation,
  type PluginPageFailureCode,
} from '@dsh-vscode/domain'
import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable, Writable } from 'node:stream'
import { finished } from 'node:stream/promises'

// Version-specific structural view of the optional Web carrier. No dependency on the
// extension's installed DSH, and no enumeration or modification of private routing tables.
interface WebRoute {
  path: string
  kind: 'exact' | 'prefix'
  auth?: unknown
  handler?: (req: IncomingMessage, res: ServerResponse, peer: unknown) => void | Promise<void>
}
interface WebServer {
  register(route: WebRoute): () => void
  match(path: string): WebRoute | undefined
}
interface Graph {
  graphFor(owner: undefined): { release?: { version?: string }; entries: { id: string; rev: string }[] }
}
interface ProvisionValue {
  readonly typertRemote?: {
    readonly service?: unknown
    readonly namespace?: unknown
    readonly serviceKey?: unknown
  }
}
interface Provision {
  readonly name?: unknown
  readonly ctx?: { readonly fiber?: { readonly uid?: number | null } }
  readonly value?: ProvisionValue
}
interface LoaderEntry {
  readonly disabled: boolean
  readonly options: { readonly name: string }
  readonly fiber?: {
    readonly uid: number | null
    readonly state: number
    readonly provisions?: Iterable<Provision>
  }
}
interface Loader {
  entries(): Iterable<LoaderEntry>
}
interface Registration {
  uid: number
  grant: string
  handler: NonNullable<WebRoute['handler']>
}
interface Grant {
  readonly grant: string
  readonly uid: number
  readonly revision: string
  readonly service: ProvisionValue
  readonly expiresAt: number
}
interface Reply {
  readonly type: string
  readonly body: Buffer
  readonly status?: number
}

const GRANT_TTL_MS = 5 * 60 * 1000
const OPERATION_KEYS = ['create', 'update', 'setPinned', 'delete'] as const
type CollectionMethod = 'list' | CollectionOperation
const signatures: Record<CollectionMethod, readonly string[]> = {
  list: [],
  create: ['input'],
  update: ['id', 'patch'],
  setPinned: ['id', 'pinned'],
  delete: ['id'],
}
interface DescriptorParameter {
  readonly name?: unknown
  readonly wire?: unknown
  readonly source?: unknown
  readonly codec?: { readonly mode?: unknown }
  readonly lookup?: unknown
}
interface Descriptor {
  readonly id?: unknown
  readonly service?: unknown
  readonly namespace?: unknown
  readonly method?: unknown
  readonly invocation?: { readonly kind?: unknown }
  readonly implementation?: unknown
  readonly mode?: unknown
  readonly cancellation?: unknown
  readonly uplink?: unknown
  readonly result?: { readonly mode?: unknown }
  readonly parameters?: readonly DescriptorParameter[]
}
interface PreparedInvocation {
  readonly descriptor?: unknown
  readonly endpoint?: unknown
  readonly args?: unknown
  readonly receiver?: { readonly typertRemote?: { readonly service?: unknown } }
  readonly invocation?: { readonly close?: () => unknown }
}
interface TypertGateway {
  resolveDescriptor(namespace: string, method: string, endpoint: string): unknown
  prepareInvocation(request: unknown, controller: AbortController): Promise<unknown>
  invokePrepared(prepared: PreparedInvocation): Promise<unknown>
}
export interface PluginPageBridgeOptions {
  readonly now?: () => number
  readonly ttlMs?: number
}

function refusal(status: number, code: PluginPageFailureCode): Reply {
  return { type: 'application/json', body: Buffer.from(JSON.stringify({ error: code })), status }
}

function errorCode(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
}

function preInvocationRefusal(error: unknown): Reply {
  const code = errorCode(error)
  if (
    code === 'gateway/bad-request' ||
    code === 'gateway/arguments-invalid' ||
    code === 'gateway/input-invalid'
  )
    return refusal(422, 'validation')
  if (
    code === 'gateway/method-unavailable' ||
    code === 'gateway/definition-unavailable' ||
    code === 'gateway/signature-invalid' ||
    code === 'gateway/ambiguous-endpoint'
  )
    return refusal(400, 'unsupported')
  return refusal(403, 'unavailable')
}

interface JournalEntry {
  readonly scope: string
  readonly fingerprint: string
  readonly service: object
  readonly reply: Reply
  readonly expiresAt: number
}
interface JournalJob {
  readonly scope: string
  readonly fingerprint: string
  readonly service: object
  readonly promise: Promise<Reply>
  readonly resolve: (reply: Reply) => void
}
type Claim =
  | { readonly kind: 'reply'; readonly reply: Reply }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'wait'; readonly promise: Promise<Reply> }
  | { readonly kind: 'lead'; readonly job: JournalJob }

// One terminal outcome per mutation operation id, including ambiguous failures.
// Retrying an in-flight or settled key never dispatches its side effect again.
class MutationJournal {
  private readonly entries = new Map<string, JournalEntry>()
  private readonly pending = new Map<string, JournalJob>()
  public constructor(
    private readonly now: () => number,
    private readonly ttlMs: number,
  ) {}
  private prune(): void {
    const at = this.now()
    for (const [id, row] of this.entries) if (row.expiresAt <= at) this.entries.delete(id)
  }
  private matches(
    row: JournalEntry | JournalJob,
    scope: string,
    fingerprint: string,
    service: object,
  ): boolean {
    return row.scope === scope && row.fingerprint === fingerprint && row.service === service
  }
  private claim(id: string, scope: string, fingerprint: string, service: object): Claim {
    this.prune()
    const done = this.entries.get(id)
    if (done)
      return this.matches(done, scope, fingerprint, service)
        ? { kind: 'reply', reply: done.reply }
        : { kind: 'conflict' }
    const active = this.pending.get(id)
    if (active)
      return this.matches(active, scope, fingerprint, service)
        ? { kind: 'wait', promise: active.promise }
        : { kind: 'conflict' }
    let resolve!: (reply: Reply) => void
    const promise = new Promise<Reply>((done) => {
      resolve = done
    })
    const job: JournalJob = { scope, fingerprint, service, promise, resolve }
    this.pending.set(id, job)
    return { kind: 'lead', job }
  }
  private settle(id: string, job: JournalJob, reply: Reply): void {
    if (this.pending.get(id) === job) this.pending.delete(id)
    this.prune()
    this.entries.delete(id)
    this.entries.set(id, {
      scope: job.scope,
      fingerprint: job.fingerprint,
      service: job.service,
      reply,
      expiresAt: this.now() + this.ttlMs,
    })
    while (this.entries.size > 256) {
      const oldest = this.entries.keys().next()
      if (oldest.done) break
      this.entries.delete(oldest.value)
    }
    job.resolve(reply)
  }
  public async run(
    id: string | undefined,
    scope: string,
    fingerprint: string,
    service: object,
    execute: () => Promise<Reply | undefined>,
  ): Promise<Reply | undefined> {
    if (!id) return execute()
    const claim = this.claim(id, scope, fingerprint, service)
    if (claim.kind === 'reply') return claim.reply
    if (claim.kind === 'conflict') return refusal(409, 'conflict')
    if (claim.kind === 'wait') return await claim.promise
    let reply: Reply | undefined
    try {
      reply = await execute()
      // An absent or thrown reply can happen after dispatch. Preserve that
      // uncertainty for retries instead of allowing another side effect.
      if (!reply || typeof reply !== 'object') reply = refusal(502, 'outcome-unknown')
      return reply
    } catch {
      reply = refusal(502, 'outcome-unknown')
      return reply
    } finally {
      this.settle(id, claim.job, reply ?? refusal(502, 'outcome-unknown'))
    }
  }
}

function server(value: unknown): value is WebServer {
  return (
    typeof value === 'object' &&
    value !== null &&
    'register' in value &&
    typeof value.register === 'function' &&
    'match' in value &&
    typeof value.match === 'function'
  )
}

function ownerPeer(peer: unknown): boolean {
  if (typeof peer !== 'object' || peer === null || !('principal' in peer)) return false
  const principal = peer.principal
  return (
    typeof principal === 'object' && principal !== null && 'kind' in principal && principal.kind === 'owner'
  )
}

function activeUid(ctx: Context, name: unknown, revision: unknown): number | undefined {
  if (typeof name !== 'string' || name.length > 214 || typeof revision !== 'string') return undefined
  const graph = ctx.get('clientModules', false) as unknown
  const loader = ctx.get('loader', false) as unknown
  if (
    typeof graph !== 'object' ||
    graph === null ||
    !('graphFor' in graph) ||
    typeof graph.graphFor !== 'function' ||
    typeof loader !== 'object' ||
    loader === null ||
    !('entries' in loader) ||
    typeof loader.entries !== 'function'
  )
    return undefined
  const current = (graph as Graph).graphFor(undefined)
  if (!supportsPluginPagesVersion(current.release?.version)) return undefined
  const modules = current.entries.filter((m) => m.id === name)
  const entries = [...(loader as Loader).entries()].filter((item) => item.options.name === name)
  const entry = entries[0]
  const uid = entry?.fiber?.uid
  // rc305 FiberState.ACTIVE. A uid is unique within this registry, including reloads.
  if (
    modules.length !== 1 ||
    modules[0]?.rev !== revision ||
    entries.length !== 1 ||
    !entry ||
    entry.disabled ||
    entry.fiber?.state !== 2 ||
    typeof uid !== 'number'
  )
    return undefined
  return uid
}

function binding(ctx: Context, uid: number, namespace: string): Provision | undefined {
  const loader = ctx.get('loader', false) as Loader | undefined
  if (typeof loader?.entries !== 'function') return undefined
  const entry = [...loader.entries()].find((row) => row.fiber?.uid === uid)
  const matches = [...(entry?.fiber?.provisions ?? [])].filter(
    (provision) =>
      provision.name === namespace &&
      provision.ctx?.fiber?.uid === uid &&
      provision.value !== undefined &&
      provision.value.typertRemote?.service === provision.value &&
      provision.value.typertRemote.namespace === namespace &&
      provision.value.typertRemote.serviceKey === namespace,
  )
  return matches.length === 1 ? matches[0] : undefined
}

function isGateway(value: unknown): value is TypertGateway {
  return (
    typeof value === 'object' &&
    value !== null &&
    'resolveDescriptor' in value &&
    typeof value.resolveDescriptor === 'function' &&
    'prepareInvocation' in value &&
    typeof value.prepareInvocation === 'function' &&
    'invokePrepared' in value &&
    typeof value.invokePrepared === 'function'
  )
}

function matchesDescriptor(
  descriptor: unknown,
  namespace: string,
  method: CollectionMethod,
): descriptor is Descriptor {
  if (typeof descriptor !== 'object' || descriptor === null) return false
  const d = descriptor as Descriptor
  const names = signatures[method]
  return (
    d.id === 'src:' + namespace + '#' + namespace + '/' + method &&
    d.service === namespace &&
    d.namespace === namespace &&
    d.method === method &&
    d.invocation?.kind === 'direct' &&
    d.implementation === undefined &&
    d.mode === undefined &&
    d.cancellation === undefined &&
    d.uplink === undefined &&
    d.result?.mode === 'src-json' &&
    Array.isArray(d.parameters) &&
    d.parameters.length === names.length &&
    names.every((name, index) => {
      const param = d.parameters?.[index]
      return (
        param?.name === name &&
        param.wire === name &&
        param.source === 'json' &&
        param.codec?.mode === 'src-json' &&
        param.lookup === undefined
      )
    })
  )
}

function supported(gateway: TypertGateway, namespace: string, method: CollectionMethod): boolean {
  try {
    return matchesDescriptor(
      gateway.resolveDescriptor(namespace, method, namespace + '/' + method),
      namespace,
      method,
    )
  } catch {
    return false
  }
}

function changeArgs(
  change: unknown,
): { readonly method: CollectionOperation; readonly args: Record<string, unknown> } | undefined {
  if (!isCollectionChange(change)) return undefined
  switch (change.operation) {
    case 'create':
      return { method: 'create', args: { input: { ...change.fields } } }
    case 'update':
      return { method: 'update', args: { id: change.id, patch: { ...change.fields } } }
    case 'setPinned':
      return { method: 'setPinned', args: { id: change.id, pinned: change.pinned } }
    case 'delete':
      return { method: 'delete', args: { id: change.id } }
  }
}

function validJson(bytes: Buffer): boolean {
  let nodes = 0
  function valid(value: unknown, depth: number): boolean {
    if (depth > 16 || ++nodes > 12000) return false
    if (typeof value === 'number') return Number.isFinite(value)
    if (typeof value === 'string')
      return (
        value.length <= 65536 &&
        !/(?:\b(?:file:|[a-z]:[\\/]|bearer\s+|https?:\/\/(?:localhost|127\.|\[::1\]))|^[/\\]|<\s*script\b|(?:javascript|data):)/iu.test(
          value,
        )
      )
    if (value === null || typeof value === 'boolean') return true
    if (typeof value !== 'object') return false
    if (Array.isArray(value)) return value.every((child) => valid(child, depth + 1))
    return Object.entries(value).every(
      ([key, child]) =>
        key.length <= 128 &&
        !/(?:__proto__|constructor|prototype|authorization|cookie|token|password|secret|api[-_]?key|endpoint|stacktrace)/iu.test(
          key,
        ) &&
        valid(child, depth + 1),
    )
  }
  try {
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    return !!value && typeof value === 'object' && valid(value, 0)
  } catch {
    return false
  }
}

// GET status documents often mix business data, machine paths and credential
// metadata. Remove those fields here, before any bytes reach the editor.
// Writes and the projected result still go through the strict JSON validator.
function publicRead(bytes: Buffer): Reply | undefined {
  let nodes = 0
  function project(value: unknown, depth: number): unknown {
    if (++nodes > 12000 || depth > 16 || (typeof value === 'number' && !Number.isFinite(value)))
      throw new Error('Invalid document')
    if (typeof value === 'string') {
      if (value.length > 65536) throw new Error('Invalid string')
      if (/(?:^[/\\]|\b(?:[a-z]:[\\/]|file:)|https?:\/\/[^\s/]*@)/iu.test(value)) return ''
      return value
    }
    if (!value || typeof value !== 'object') return value
    if (Array.isArray(value)) return value.map((child) => project(child, depth + 1))
    const result: Record<string, unknown> = {}
    for (const [key, child] of Object.entries(value)) {
      if (key.length > 128 || /(?:__proto__|constructor|prototype)/iu.test(key))
        throw new Error('Invalid field')
      const item = project(child, depth + 1)
      if (/^credentials?$/iu.test(key)) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue
        result[key] = {
          ref: '',
          configured: (item as Record<string, unknown>).configured === true,
          writable: false,
        }
        continue
      }
      if (
        /(?:authorization|cookie|token|password|secret|api[-_]?key|endpoint|stacktrace|username|credentialRef|webhook|proxy)|^(?:url|baseURL|effectiveBaseURL|ref|dataFile|dataDir|configFile|remotePath|autoError)$/iu.test(
          key,
        )
      ) {
        if (typeof child === 'string' && /^(?:ref|webhookURL|baseURL|effectiveBaseURL|proxy)$/iu.test(key))
          result[key] = ''
        continue
      }
      result[key] = item
    }
    return result
  }
  try {
    const raw: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    const populated = raw !== null && typeof raw === 'object' && Object.keys(raw).length > 0
    const value = project(raw, 0)
    if (populated && !value) return undefined
    if (
      populated &&
      typeof value === 'object' &&
      value !== null &&
      !Array.isArray(value) &&
      !Object.keys(value).length
    )
      return undefined
    const result = Buffer.from(JSON.stringify(value))
    if (result.length <= 262144 && validJson(result)) return { type: 'application/json', body: result }
  } catch {
    return undefined
  }
  return undefined
}

async function readBody(req: IncomingMessage, signal: AbortSignal): Promise<Buffer | undefined> {
  const length = Number(req.headers['content-length'])
  if (
    !Number.isSafeInteger(length) ||
    length < 1 ||
    length > 65536 ||
    req.headers['content-type'] !== 'application/json'
  )
    return undefined
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    signal.throwIfAborted()
    const piece: Buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array)
    size += piece.length
    if (size > length) return undefined
    chunks.push(piece)
  }
  const body = Buffer.concat(chunks)
  if (size === length && validJson(body)) return body
  return undefined
}

interface CollectionRequest {
  readonly ctx: Context
  readonly name: unknown
  readonly revision: unknown
  readonly namespace: unknown
  readonly peer: unknown
  readonly signal: AbortSignal
  readonly grants: WeakMap<Provision, Grant>
  readonly edit: unknown
  readonly grant: unknown
  readonly change: unknown
  readonly operationId: string | undefined
  readonly journal: MutationJournal
  readonly now: () => number
  readonly ttlMs: number
}

// The receipt remains between the editor Host and this exact live provision.
async function collection(input: CollectionRequest): Promise<Reply | undefined> {
  const { ctx, name, revision, namespace, peer, signal, grants, edit, grant, change, operationId, journal } =
    input
  const typed = edit === 'edit-v2'
  if (typeof namespace !== 'string' || !isPageCollection(namespace))
    return typed ? refusal(400, 'unsupported') : undefined
  const uid = activeUid(ctx, name, revision)
  if (uid === undefined) return typed ? refusal(403, 'unavailable') : undefined
  const revisionText = typeof revision === 'string' ? revision : ''
  const owner = binding(ctx, uid, namespace)
  const gateway: unknown = ctx.get('typertGateway', false)
  const service = owner?.value
  if (!owner || !service || !isGateway(gateway)) return typed ? refusal(403, 'unavailable') : undefined
  const parsed = change === undefined ? undefined : changeArgs(change)
  if (change !== undefined && !parsed) return typed ? refusal(422, 'validation') : undefined
  const method: CollectionMethod = parsed?.method ?? 'list'
  const args: Record<string, unknown> = parsed?.args ?? {}
  const previous = grants.get(owner)
  const bound =
    previous?.uid === uid && previous.revision === revisionText && previous.service === service
      ? previous
      : undefined
  const permission = bound && bound.expiresAt > input.now() ? bound : undefined
  // Only the recognised receipt that actually aged out is "expired". A forged,
  // rotated or rebound receipt is simply unavailable for editing.
  if (change !== undefined && (!permission || permission.grant !== grant)) {
    if (!typed) return undefined
    return bound && bound.grant === grant ? refusal(410, 'expired') : refusal(403, 'unavailable')
  }
  if (
    (change !== undefined || typed) &&
    (!supported(gateway, namespace, 'list') ||
      (change !== undefined && !supported(gateway, namespace, method)))
  )
    return typed ? refusal(400, 'unsupported') : undefined
  const incomplete = (): Reply | undefined =>
    typed
      ? refusal(change !== undefined ? 502 : 403, change !== undefined ? 'outcome-unknown' : 'unavailable')
      : undefined
  const identity = [uid, revisionText, namespace, method].join('\0')
  const fingerprint = JSON.stringify(args)
  return journal.run(
    change !== undefined && typed ? operationId : undefined,
    identity,
    fingerprint,
    service,
    async () => {
      signal.throwIfAborted()
      const endpoint = namespace + '/' + method
      const request = { peer, namespace, method, args, signal }
      let prepared: PreparedInvocation
      try {
        prepared = (await gateway.prepareInvocation(request, new AbortController())) as PreparedInvocation
      } catch (error) {
        if (signal.aborted || !typed) throw error
        return preInvocationRefusal(error)
      }
      const live = (): boolean =>
        !signal.aborted &&
        activeUid(ctx, name, revisionText) === uid &&
        binding(ctx, uid, namespace) === owner &&
        owner.value === service
      let admitted = false
      try {
        const descriptor = prepared.descriptor
        admitted =
          live() &&
          prepared.endpoint === endpoint &&
          matchesDescriptor(descriptor, namespace, method) &&
          Array.isArray(prepared.args) &&
          descriptor.parameters !== undefined &&
          prepared.args.length === descriptor.parameters.length &&
          prepared.args.every(
            (item: unknown, index: number) => item === args[descriptor.parameters?.[index]?.wire as string],
          ) &&
          prepared.receiver?.typertRemote?.service === service
        if (!admitted) return typed ? refusal(400, 'unsupported') : undefined
      } finally {
        if (!admitted) await prepared.invocation?.close?.()
      }
      let result: unknown
      try {
        result = await gateway.invokePrepared(prepared)
      } catch (error) {
        if (signal.aborted || !typed) throw error
        if (errorCode(error) === 'gateway/bad-request') return refusal(422, 'validation')
        return refusal(
          change !== undefined ? 502 : 503,
          change !== undefined ? 'outcome-unknown' : 'unavailable',
        )
      }
      if (!live()) return incomplete()
      if (change !== undefined) {
        if (
          method === 'delete'
            ? typeof result !== 'boolean'
            : !result ||
              typeof result !== 'object' ||
              Array.isArray(result) ||
              typeof (result as { id?: unknown }).id !== 'string' ||
              (method !== 'create' && (result as { id?: unknown }).id !== (change as { id?: unknown }).id)
        )
          return incomplete()
      } else if (!Array.isArray(result) || result.length > 12000) return incomplete()
      const items: unknown = change !== undefined ? { value: result } : result
      // Bound the list before serializing it. Do not invoke arbitrary toJSON hooks.
      let nodes = 0
      let budget = 262144
      function fits(value: unknown, depth: number): boolean {
        if (++nodes > 12000 || depth > 16 || --budget < 0) return false
        if (typeof value === 'string')
          return value.length <= 65536 && (budget -= Buffer.byteLength(value)) >= 0
        if (value === null || typeof value === 'boolean' || typeof value === 'undefined') return true
        if (typeof value === 'number') return Number.isFinite(value)
        if (typeof value !== 'object' || typeof (value as { toJSON?: unknown }).toJSON === 'function')
          return false
        if (Array.isArray(value))
          return value.length <= 12000 && value.every((child) => fits(child, depth + 1))
        for (const key of Object.keys(value)) {
          if (
            key.length > 128 ||
            (budget -= Buffer.byteLength(key)) < 0 ||
            !fits((value as Record<string, unknown>)[key], depth + 1)
          )
            return false
        }
        return true
      }
      if (!fits(items, 0)) return incomplete()
      const serialized = JSON.stringify(items)
      if (typeof serialized !== 'string') return incomplete()
      const bytes = Buffer.from(serialized)
      if (bytes.length > 262144 || !live()) return incomplete()
      const reply = publicRead(bytes)
      if (!reply) return incomplete()
      if (change !== undefined || !edit || !supported(gateway, namespace, 'list')) return reply
      const operations = OPERATION_KEYS.filter((key) => supported(gateway, namespace, key))
      if ((!operations.length && !typed) || !live()) return reply
      const receipt = permission?.grant ?? randomUUID()
      const expiresAt = input.now() + input.ttlMs
      const itemsValue: unknown = JSON.parse(reply.body.toString('utf8'))
      const envelope: unknown = typed
        ? { items: itemsValue, operations, grant: receipt, expiresAt }
        : { items: itemsValue, operations, grant: receipt }
      const body = Buffer.from(JSON.stringify(envelope))
      if (body.length > 262144) return typed ? refusal(403, 'unavailable') : reply
      grants.set(owner, { grant: receipt, uid, revision: revisionText, service, expiresAt })
      return { type: reply.type, body }
    },
  )
}

// Only the small Node JSON handler contract. No client socket, raw headers or response cookies.
async function invoke(
  route: WebRoute,
  method: string,
  path: string,
  body: Buffer | undefined,
  peer: unknown,
  signal: AbortSignal,
  typed = false,
): Promise<Reply | undefined> {
  const input = Readable.from(body ? [body] : []) as Readable & {
    url: string
    method: string
    signal: AbortSignal
    headers: Record<string, string>
  }
  const resource = route.path.split('/')[3]
  const marker = path.startsWith('/api/') && resource ? { ['x-dsh-' + resource]: '1' } : {}
  input.url = path
  input.method = method
  input.signal = signal
  input.headers = {
    ...marker,
    host: '127.0.0.1',
    'content-type': 'application/json',
    'content-length': String(body?.length ?? 0),
  }
  const chunks: Buffer[] = []
  let size = 0
  let type: unknown
  const output = new Writable({
    write(chunk, _encoding, done) {
      const piece: Buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array)
      size += piece.length
      if (size > 262144) return done(new Error('Response too large'))
      chunks.push(Buffer.from(piece))
      done()
    },
  }) as Writable & {
    statusCode: number
    setHeader(key: string, value: unknown): unknown
    writeHead(status: number, headers?: Record<string, unknown>): unknown
  }
  output.statusCode = 200
  output.setHeader = (key: string, value: unknown) => {
    if (key.toLowerCase() === 'content-type') type = value
    return output
  }
  output.writeHead = (status: number, headers?: Record<string, unknown>) => {
    output.statusCode = status
    for (const [key, value] of Object.entries(headers ?? {})) output.setHeader(key, value)
    return output
  }
  const complete = finished(output, { signal, cleanup: true })
  const handler = route.handler
  if (typeof handler !== 'function') {
    input.destroy()
    output.destroy()
    return undefined
  }
  try {
    // No await between checking the final route owner and entering its handler.
    const run = async (): Promise<void> =>
      handler.call(route, input as unknown as IncomingMessage, output as unknown as ServerResponse, peer)
    try {
      await Promise.all([complete, run()])
    } catch (error) {
      if (signal.aborted || !typed || method !== 'POST') throw error
      // A handler can fail after committing. Do not present that as a clean refusal.
      return refusal(502, 'outcome-unknown')
    }
    if (output.statusCode !== 200) {
      if (!typed || method !== 'POST') return undefined
      if (output.statusCode === 400 || output.statusCode === 422)
        return refusal(output.statusCode, 'validation')
      if (output.statusCode === 409) return refusal(409, 'conflict')
      // Only a recognized argument refusal is proof that a mutation did not run.
      // Unexpected statuses after entering the handler remain ambiguous.
      return refusal(502, 'outcome-unknown')
    }
    if (typeof type !== 'string' || type.split(';')[0]?.trim().toLowerCase() !== 'application/json')
      return typed && method === 'POST' ? refusal(502, 'outcome-unknown') : undefined
    const bytes = Buffer.concat(chunks)
    if (method === 'GET') return publicRead(bytes)
    if (validJson(bytes)) return { type: 'application/json', body: bytes }
    return typed ? refusal(502, 'outcome-unknown') : undefined
  } finally {
    input.destroy()
    output.destroy()
  }
}

function headerText(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function sendReply(res: ServerResponse, reply: Reply | undefined): void {
  if (reply) {
    res.writeHead(reply.status ?? 200, {
      'cache-control': 'no-store',
      'content-type': reply.type,
      'content-length': String(reply.body.length),
    })
    res.end(reply.body)
    return
  }
  res.writeHead(403, { 'cache-control': 'no-store' })
  res.end()
}

export function observePluginPages(ctx: Context, options: PluginPageBridgeOptions = {}): void {
  const modules = ctx.get('clientModules', false) as Graph | undefined
  if (
    typeof modules?.graphFor !== 'function' ||
    !supportsPluginPagesVersion(modules.graphFor(undefined).release?.version)
  )
    return
  const now = options.now ?? Date.now
  const ttlMs = options.ttlMs ?? GRANT_TTL_MS
  const owners = new WeakMap<WebRoute, Registration>()
  const grants = new WeakMap<Provision, Grant>()
  const journal = new MutationJournal(now, ttlMs)
  // Cordis resolves each read for the consuming fiber. Observe only register, keep the
  // service and disposers intact, and never backfill registrations we missed.
  ctx.on('internal/get', (scope, key, _error, next): unknown => {
    const value: unknown = next()
    if (key !== 'webServer' || !server(value)) return value
    return new Proxy(value, {
      get(target, prop, receiver): unknown {
        if (prop !== 'register') return Reflect.get(target, prop, receiver)
        return (route: WebRoute) => {
          const release = target.register(route)
          const uid = scope.fiber.uid
          if (typeof uid !== 'number' || typeof route.handler !== 'function') return release
          const registration = { uid, grant: randomUUID(), handler: route.handler }
          owners.set(route, registration)
          return () => {
            if (owners.get(route) === registration) owners.delete(route)
            release()
          }
        }
      },
    })
  })
  ctx.inject(['webServer', 'clientModules', 'loader'], (inner) => {
    const web: unknown = inner.get('webServer')
    const graph = inner.get('clientModules') as Graph
    const loader = inner.get('loader') as Loader
    if (!server(web) || typeof graph.graphFor !== 'function' || typeof loader.entries !== 'function') return
    const path = '/__vscode_dsh/plugin-page/v1'
    const dispatch = async (
      req: IncomingMessage,
      peer: unknown,
      signal: AbortSignal,
    ): Promise<Reply | undefined> => {
      const { headers } = req
      const name = headers['x-dsh-module']
      const revision = headers['x-dsh-revision']
      const target = headers['x-dsh-path']
      if (
        !ownerPeer(peer) ||
        headers.origin !== undefined ||
        headers['sec-fetch-site'] !== undefined ||
        !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '') ||
        headers['transfer-encoding'] !== undefined ||
        headers['content-encoding'] !== undefined ||
        (req.method === 'GET' && Number(headers['content-length'] ?? 0) !== 0)
      )
        return undefined
      const granted = headers['x-dsh-grant']
      const namespace = headers['x-dsh-collection']
      if (namespace !== undefined) {
        const mode = headers['x-dsh-collection-mode']
        const typed = mode === 'edit-v2'
        const edit = mode === 'edit-v1' || typed
        if (target !== undefined || (mode !== undefined && !edit))
          return typed ? refusal(400, 'unsupported') : undefined
        const operationHeader = headerText(headers['x-dsh-operation-id'])
        const operationId = isPluginPageOperationId(operationHeader) ? operationHeader : undefined
        if (typed && req.method === 'POST' && !operationId) return refusal(422, 'validation')
        let change: unknown
        if (req.method === 'POST' && edit && typeof granted === 'string') {
          const body = await readBody(req, signal)
          if (!body) return typed ? refusal(422, 'validation') : undefined
          try {
            change = JSON.parse(body.toString('utf8')) as unknown
          } catch {
            return typed ? refusal(422, 'validation') : undefined
          }
        } else if (req.method !== 'GET' || granted !== undefined)
          return typed ? refusal(400, 'unsupported') : undefined
        return collection({
          ctx: inner,
          name,
          revision,
          namespace,
          peer,
          signal,
          grants,
          edit: mode,
          grant: granted,
          change,
          operationId,
          journal,
          now,
          ttlMs,
        })
      }
      if (headers['x-dsh-collection-mode'] !== undefined) return undefined
      if (typeof target !== 'string' || !isPageRead(target)) return undefined
      if (target.startsWith('/api/') && req.method !== 'GET') return undefined
      if (req.method !== 'GET' && req.method !== 'POST') return undefined
      let body: Buffer | undefined
      if (req.method === 'POST') {
        if (typeof granted !== 'string' || !granted) return undefined
        body = await readBody(req, signal)
        if (!body) return undefined
      }
      signal.throwIfAborted()
      if (typeof name !== 'string' || typeof revision !== 'string') return undefined
      const uid = activeUid(ctx, name, revision)
      const route = web.match(target)
      const registration = route && owners.get(route)
      if (
        uid === undefined ||
        !route ||
        !registration ||
        registration.uid !== uid ||
        route.handler !== registration.handler ||
        (route.auth !== undefined && route.auth !== 'required')
      )
        return undefined
      if (
        target.startsWith('/api/') &&
        (route.kind !== 'prefix' ||
          route.auth !== 'required' ||
          route.path !== target.split('/').slice(0, 4).join('/'))
      )
        return undefined
      if (granted === undefined && req.method === 'GET')
        return { type: 'text/plain', body: Buffer.from(registration.grant) }
      if (granted !== registration.grant || headers['content-type'] !== 'application/json') return undefined
      const operationHeader = headerText(headers['x-dsh-operation-id'])
      const operationId =
        req.method === 'POST' && isPluginPageOperationId(operationHeader) ? operationHeader : undefined
      const reply = operationId
        ? await journal.run(
            operationId,
            [uid, revision, target].join('\0'),
            'POST\0' + (body === undefined ? '' : body.toString('utf8')),
            registration,
            () => invoke(route, req.method ?? '', target, body, peer, signal, true),
          )
        : await invoke(route, req.method ?? '', target, body, peer, signal)
      signal.throwIfAborted()
      const liveWeb: unknown = ctx.get('webServer', false)
      if (
        activeUid(ctx, name, revision) !== uid ||
        !server(liveWeb) ||
        liveWeb.match(target) !== route ||
        owners.get(route) !== registration ||
        route.handler !== registration.handler
      ) {
        return req.method === 'POST' && operationId ? refusal(502, 'outcome-unknown') : undefined
      }
      return reply
    }
    inner.effect(() =>
      web.register({
        kind: 'exact',
        path,
        auth: 'required',
        handler: async (req, res, peer) => {
          const controller = new AbortController()
          const abort = (): void => controller.abort()
          req.once('aborted', abort)
          res.once('close', abort)
          let reply: Reply | undefined
          try {
            reply = await dispatch(req, peer, controller.signal)
          } catch {
            reply = undefined
          } finally {
            req.off('aborted', abort)
            res.off('close', abort)
          }
          if (res.writableEnded || res.destroyed) return
          sendReply(res, reply)
        },
      }),
    )
  })
}
