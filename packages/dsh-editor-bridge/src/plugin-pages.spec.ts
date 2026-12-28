import type { Context } from '@deepseek-ai/cordis'
import { EventEmitter } from 'node:events'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { observePluginPages } from './plugin-pages'

const moduleName = '@example/notes'
const revision = 'abc123def456'
const namespace = 'notes'
const uid = 7
const brokerPath = '/__vscode_dsh/plugin-page/v1'
const ownerInstance = '11111111-1111-4111-8111-111111111111'
const otherInstance = '22222222-2222-4222-8222-222222222222'
const thirdInstance = '33333333-3333-4333-8333-333333333333'
const fourthInstance = '44444444-4444-4444-8444-444444444444'
const uuidPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u
type Method = 'list' | 'create' | 'update' | 'setPinned' | 'delete'
const signatures: Record<Method, readonly string[]> = {
  list: [],
  create: ['input'],
  update: ['id', 'patch'],
  setPinned: ['id', 'pinned'],
  delete: ['id'],
}
function isMethod(value: string): value is Method {
  return value in signatures
}
function descriptor(namespaceValue: string, method: Method): unknown {
  return {
    id: 'src:' + namespaceValue + '#' + namespaceValue + '/' + method,
    service: namespaceValue,
    namespace: namespaceValue,
    method,
    invocation: { kind: 'direct' },
    result: { mode: 'src-json' },
    parameters: signatures[method].map((name) => ({
      name,
      wire: name,
      source: 'json',
      codec: { mode: 'src-json' },
    })),
  }
}
interface HandlerRequest {
  readonly namespace: string
  readonly method: string
  readonly args: Record<string, unknown>
}
interface HandlerRecord extends HandlerRequest {
  readonly signal: AbortSignal
}
type RouteKind = 'exact' | 'prefix'
interface RouteLike {
  readonly path: string
  readonly kind: RouteKind
  readonly auth?: 'required'
  readonly handler?: (req: IncomingMessage, res: ServerResponse, peer: unknown) => unknown
}
type InvokeLike = (method: string, args: Record<string, unknown>) => unknown
interface HarnessGateway {
  resolveDescriptor(namespaceValue: string, method: string): unknown
  prepareInvocation(request: unknown, controller: AbortController): Promise<unknown>
  invokePrepared(invocation: unknown): Promise<unknown>
}
interface Harness {
  graph: { release: { version: string } }
  loaderEntry: { disabled: boolean }
  gateway: HarnessGateway
  routes: RouteLike[]
  calls: HandlerRecord[]
  state: { clock: number; readonly dispatches: number; readonly closed: number }
  setInvoke(value: InvokeLike | undefined): void
  setPrepare(value: ((request: HandlerRecord) => void | Promise<void>) | undefined): void
  call(
    headers: Record<string, string>,
    method?: string,
    body?: string,
    peer?: unknown,
    remoteAddress?: string,
  ): Promise<{ status: number; headers: Record<string, unknown>; body: Buffer }>
  publish(route: RouteLike): void
  receipt(path?: string): Promise<string>
  list(grantOnly?: boolean): Promise<Record<string, unknown>>
  write(operationId: string, change: unknown, grant: string): Promise<{ status: number; body: Buffer }>
  ttlMs: number
}
function deferred<T>(): {
  readonly promise: Promise<T>
  readonly resolve: (value: T) => void
  readonly reject: (reason: unknown) => void
} {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

class CapturedResponse extends EventEmitter {
  public statusCode = 200
  public destroyed = false
  public writableEnded = false
  private status: number | undefined
  private readonly headers: Record<string, unknown> = {}
  private readonly chunks: Buffer[] = []
  public writeHead(status: number, headers?: Record<string, unknown>): this {
    this.status = status
    if (headers) Object.assign(this.headers, headers)
    return this
  }
  public setHeader(key: string, value: unknown): this {
    this.headers[key.toLowerCase()] = value
    return this
  }
  public end(chunk?: Buffer | string): this {
    if (typeof chunk === 'string') this.chunks.push(Buffer.from(chunk))
    else if (chunk !== undefined) this.chunks.push(chunk)
    this.writableEnded = true
    return this
  }
  public snapshot(): { status: number; headers: Record<string, unknown>; body: Buffer } {
    return {
      status: this.status ?? this.statusCode,
      headers: { ...this.headers },
      body: Buffer.concat(this.chunks),
    }
  }
}
function json(response: { body: Buffer }): Record<string, unknown> {
  return JSON.parse(response.body.toString('utf8')) as Record<string, unknown>
}

function harness(options: { ttlMs?: number; version?: string } = {}): Harness {
  let clock = 1000
  const ttlMs = options.ttlMs ?? 5000
  const service: Record<string, unknown> = {}
  service.typertRemote = { service, namespace, serviceKey: namespace }
  const provision = { name: namespace, ctx: { fiber: { uid } }, value: service }
  const loaderEntry = {
    disabled: false,
    options: { name: moduleName },
    fiber: { uid, state: 2 as number, provisions: [provision] },
  }
  const graph = {
    release: { version: options.version ?? '0.3.0-rc.5' },
    entries: [{ id: moduleName, rev: revision }],
    graphFor(_owner: undefined) {
      return graph
    },
  }
  const routes: RouteLike[] = []
  const rawWeb = {
    register(route: RouteLike): () => void {
      routes.push(route)
      return () => {
        const index = routes.indexOf(route)
        if (index >= 0) routes.splice(index, 1)
      }
    },
    match(path: string): RouteLike | undefined {
      return routes.find((route) =>
        route.kind === 'exact'
          ? route.path === path
          : path === route.path || path.startsWith(route.path + '/'),
      )
    },
  }
  const calls: HandlerRecord[] = []
  let dispatches = 0
  let closed = 0
  const prepared = new WeakMap<object, HandlerRecord>()
  const items: Record<string, unknown>[] = [{ id: 'note-1', title: 'One', pinned: false }]
  let nextId = 2
  function defaultInvoke(method: string, args: Record<string, unknown>): unknown {
    switch (method) {
      case 'list':
        return items.map((item) => ({ ...item }))
      case 'create': {
        const input = args.input as Record<string, unknown>
        const row = { id: 'note-' + nextId++, ...input }
        items.push(row)
        return { ...row }
      }
      case 'update': {
        const row = items.find((item) => item.id === args.id)
        if (!row) return undefined
        Object.assign(row, args.patch as Record<string, unknown>)
        return { ...row }
      }
      case 'setPinned': {
        const row = items.find((item) => item.id === args.id)
        if (!row) return undefined
        row.pinned = args.pinned
        return { ...row }
      }
      case 'delete': {
        const index = items.findIndex((item) => item.id === args.id)
        if (index < 0) return false
        items.splice(index, 1)
        return true
      }
      default:
        return undefined
    }
  }
  let invokeOverride: InvokeLike | undefined
  let prepareOverride: ((request: HandlerRecord) => void | Promise<void>) | undefined
  const gateway = {
    resolveDescriptor(namespaceValue: string, method: string): unknown {
      return isMethod(method) ? descriptor(namespaceValue, method) : undefined
    },
    async prepareInvocation(request: unknown, _controller: AbortController): Promise<unknown> {
      const record = request as HandlerRecord
      if (prepareOverride) await prepareOverride(record)
      calls.push(record)
      if (!isMethod(record.method))
        throw Object.assign(new Error('missing method'), { code: 'gateway/method-unavailable' })
      const method = record.method
      const preparedInvocation = {
        descriptor: descriptor(record.namespace, method),
        endpoint: record.namespace + '/' + method,
        args: signatures[method].map((name) => record.args[name]),
        receiver: service,
        invocation: {
          close: () => {
            closed += 1
          },
        },
      }
      prepared.set(preparedInvocation, record)
      return preparedInvocation
    },
    async invokePrepared(invocation: unknown): Promise<unknown> {
      dispatches += 1
      const record = prepared.get(invocation as object)
      if (!record) throw new Error('unknown invocation')
      return await (invokeOverride ?? defaultInvoke)(record.method, record.args)
    },
  }
  type Listener = (
    scope: { fiber: { uid: number } },
    key: PropertyKey,
    error: unknown,
    next: () => unknown,
  ) => unknown
  let listener: Listener | undefined
  interface ContextLike {
    get(name: string, optional?: boolean): unknown
    effect(callback: () => unknown): () => void
  }
  const read = (name: string): unknown => {
    if (name === 'clientModules') return graph
    if (name === 'loader') return { entries: () => [loaderEntry] }
    if (name === 'typertGateway') return gateway
    // Cordis returns a fresh tracked proxy on every service read. Route identity
    // must not depend on those wrapper objects being reference-equal.
    if (name === 'webServer') return new Proxy(rawWeb, {})
    return undefined
  }
  const inner: ContextLike = {
    get: read,
    effect(callback) {
      callback()
      return () => undefined
    },
  }
  const context = {
    get(name: string, _optional?: boolean): unknown {
      return read(name)
    },
    on(event: string, callback: Listener): () => void {
      if (event === 'internal/get') listener = callback
      return () => undefined
    },
    inject(_names: string[], callback: (ctx: ContextLike) => void): void {
      callback(inner)
    },
  }
  observePluginPages(context as unknown as Context, { now: () => clock, ttlMs })
  if (!listener) throw new Error('bridge did not observe internal/get')
  const captured = listener
  const broker = rawWeb.match(brokerPath)
  if (!broker?.handler) throw new Error('bridge route was not registered')
  const brokerHandler = broker.handler
  const ownerPeer = { principal: { kind: 'owner' } }
  async function call(
    headers: Record<string, string>,
    method = 'GET',
    body?: string,
    peer: unknown = ownerPeer,
    remoteAddress = '127.0.0.1',
  ): Promise<{ status: number; headers: Record<string, unknown>; body: Buffer }> {
    const finalHeaders: Record<string, string> = {
      'x-dsh-module': moduleName,
      'x-dsh-revision': revision,
      ...headers,
    }
    if (body !== undefined && finalHeaders['content-length'] === undefined)
      finalHeaders['content-length'] = String(Buffer.byteLength(body))
    const req = Readable.from(body === undefined ? [] : [Buffer.from(body)])
    Object.assign(req, {
      method,
      url: brokerPath,
      headers: finalHeaders,
      socket: { remoteAddress },
    })
    const res = new CapturedResponse()
    await brokerHandler(req as unknown as IncomingMessage, res as unknown as ServerResponse, peer)
    return res.snapshot()
  }
  function publish(route: RouteLike): void {
    const consumer = captured({ fiber: { uid } }, 'webServer', undefined, () => rawWeb) as {
      register(value: RouteLike): () => void
    }
    consumer.register(route)
  }
  async function receipt(path = '/activity'): Promise<string> {
    const response = await call({ 'x-dsh-path': path })
    expect(response.status).toBe(200)
    expect(response.headers['content-type']).toBe('text/plain')
    const value = response.body.toString('utf8')
    expect(value).toMatch(uuidPattern)
    return value
  }
  async function list(grantOnly = false): Promise<Record<string, unknown>> {
    const response = await call({ 'x-dsh-collection': namespace, 'x-dsh-collection-mode': 'edit-v2' })
    expect(response.status).toBe(200)
    const value = json(response)
    if (grantOnly) {
      expect(value).not.toHaveProperty('grant')
      expect(value).not.toHaveProperty('expiresAt')
    }
    return value
  }
  function write(
    operationId: string,
    change: unknown,
    grant: string,
  ): Promise<{ status: number; body: Buffer }> {
    return call(
      {
        'x-dsh-collection': namespace,
        'x-dsh-collection-mode': 'edit-v2',
        'x-dsh-grant': grant,
        'x-dsh-operation-id': operationId,
        'content-type': 'application/json',
      },
      'POST',
      JSON.stringify(change),
    )
  }
  const result = {
    graph,
    loaderEntry,
    provision,
    service,
    gateway,
    routes,
    calls,
    items,
    state: {
      get clock(): number {
        return clock
      },
      set clock(value: number) {
        clock = value
      },
      get dispatches(): number {
        return dispatches
      },
      get closed(): number {
        return closed
      },
    },
    setInvoke(value: InvokeLike | undefined) {
      invokeOverride = value
    },
    setPrepare(value: ((request: HandlerRecord) => void | Promise<void>) | undefined) {
      prepareOverride = value
    },
    call,
    publish,
    receipt,
    list,
    write,
    ttlMs,
  }
  return result
}

describe('embedded plugin page bridge', () => {
  it.each([
    ['missing release', undefined],
    ['missing version', {}],
    ['unknown', { version: 'unknown' }],
    ['empty', { version: '' }],
    ['older rc.4', { version: '0.3.0-rc.4' }],
    ['older beta', { version: '0.3.0-beta.99' }],
    ['malformed prerelease', { version: '0.4.0-rc.01' }],
  ] as const)('leaves unrelated host observers untouched for %s', (_label, release) => {
    let listeners = 0
    let injections = 0
    const ctx = {
      get: (name: string) =>
        name === 'clientModules' ? { graphFor: () => ({ release, entries: [] }) } : undefined,
      on: () => {
        listeners += 1
        return () => undefined
      },
      inject: () => {
        injections += 1
      },
    }
    observePluginPages(ctx as unknown as Context)
    expect(listeners).toBe(0)
    expect(injections).toBe(0)
  })

  it.each([
    '0.3.0-rc.5',
    '0.3.0-rc.6',
    '0.3.0',
    '0.4.0-alpha.1',
    '0.4.0-rc.1',
    '0.4.0-rc.1+sha.abc',
    '0.4.0-rc.2',
    '0.4.0',
    '0.4.1',
    '1.0.0',
  ])('protects active page routes on compatible graph %s and rechecks when it changes', async (version) => {
    const h = harness({ version })
    h.publish({
      kind: 'exact',
      path: '/activity',
      handler(_req, res) {
        res.writeHead(200)
        res.end('{}')
      },
    })
    expect(await h.receipt()).toMatch(uuidPattern)
    h.graph.release.version = '0.3.0-rc.4'
    const response = await h.call({ 'x-dsh-path': '/activity' })
    expect(response.status).toBe(403)
    expect(response.body.length).toBe(0)
  })

  it('issues timed grants and journals confirmed SRC writes for a compatible rc.1 graph', async () => {
    const h = harness({ version: '0.4.0-rc.1' })
    const listed = await h.list()
    expect(typeof listed.grant).toBe('string')
    if (typeof listed.grant !== 'string') throw new Error('missing grant')
    const created = await h.write(
      ownerInstance,
      { operation: 'create', fields: { title: 'Two' } },
      listed.grant,
    )
    expect(created.status).toBe(200)
    expect(json(created)).toEqual({ value: { id: 'note-2', title: 'Two' } })
    expect(h.state.dispatches).toBe(2)
  })
  it('keeps the receipt on the bridge, isolates handler headers and projects sensitive GET fields', async () => {
    const h = harness()
    let observed: IncomingMessage['headers'] | undefined
    h.publish({
      kind: 'exact',
      path: '/activity',
      auth: 'required',
      handler(req, res) {
        observed = { ...req.headers }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            title: 'Activity',
            token: 'private-token',
            credentials: { token: 'raw-token', configured: true },
            baseURL: 'http://localhost:5173',
          }),
        )
      },
    })
    const grant = await h.receipt()
    expect(observed).toBeUndefined()
    const response = await h.call({
      'x-dsh-path': '/activity',
      'x-dsh-grant': grant,
      'content-type': 'application/json',
      cookie: 'session=secret',
    })
    expect(response.status).toBe(200)
    expect(response.headers['content-type']).toBe('application/json')
    expect(response.headers['cache-control']).toBe('no-store')
    expect(json(response)).toEqual({
      title: 'Activity',
      credentials: { ref: '', configured: true, writable: false },
      baseURL: '',
    })
    expect(observed).toEqual({ host: '127.0.0.1', 'content-type': 'application/json', 'content-length': '0' })
    expect(response.body.toString('utf8')).not.toContain('private-token')
  })

  it('rejects non-owner peers, cross-origin or fetch-metadata reads and non-loopback sockets', async () => {
    const h = harness()
    let reads = 0
    h.publish({
      kind: 'exact',
      path: '/activity',
      auth: 'required',
      handler(_req, res) {
        reads += 1
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end('{}')
      },
    })
    const grant = await h.receipt()
    const headers = { 'x-dsh-path': '/activity', 'x-dsh-grant': grant }
    for (const response of [
      await h.call(headers, 'GET', undefined, { principal: { kind: 'guest' } }),
      await h.call({ ...headers, origin: 'https://example.invalid' }),
      await h.call({ ...headers, 'sec-fetch-site': 'same-origin' }),
      await h.call(headers, 'GET', undefined, undefined, '203.0.113.8'),
    ]) {
      expect(response.status).toBe(403)
      expect(response.body.length).toBe(0)
    }
    expect(reads).toBe(0)
  })

  it('lists supported collection operations and returns a private timed edit-v2 envelope', async () => {
    const h = harness()
    const listed = await h.list()
    const { grant: issuedGrant, ...publicList } = listed
    expect(publicList).toEqual({
      items: [{ id: 'note-1', title: 'One', pinned: false }],
      operations: ['create', 'update', 'setPinned', 'delete'],
      expiresAt: h.state.clock + h.ttlMs,
    })
    expect(issuedGrant).toMatch(uuidPattern)
    expect(h.calls).toHaveLength(1)
    expect(h.calls[0]?.method).toBe('list')
    expect(h.calls[0]?.args).toEqual({})
    expect(h.state.closed).toBe(0)
    expect(h.state.dispatches).toBe(1)
  })

  it('creates, updates and deletes through direct SRC collections and replays only the same operation fingerprint', async () => {
    const h = harness()
    const { grant } = await h.list()
    if (typeof grant !== 'string') throw new Error('missing grant')
    const createChange = { operation: 'create', fields: { title: 'Two', color: '#ff0000' } }
    const created = await h.write(ownerInstance, createChange, grant)
    expect(created.status).toBe(200)
    expect(json(created)).toEqual({ value: { id: 'note-2', title: 'Two', color: '#ff0000' } })
    expect(h.calls).toHaveLength(2)
    expect(h.calls[1]?.args).toEqual({ input: { title: 'Two', color: '#ff0000' } })
    expect(h.state.dispatches).toBe(2)
    // A lost response can be replayed without creating another record.
    const replayed = await h.write(ownerInstance, createChange, grant)
    expect(replayed.status).toBe(200)
    expect(json(replayed)).toEqual(json(created))
    expect(h.calls).toHaveLength(2)
    expect(h.state.dispatches).toBe(2)
    const conflict = await h.write(
      ownerInstance,
      { operation: 'create', fields: { title: 'Different' } },
      grant,
    )
    expect(conflict.status).toBe(409)
    expect(json(conflict)).toEqual({ error: 'conflict' })
    expect(h.calls).toHaveLength(2)
    const updated = await h.write(
      otherInstance,
      { operation: 'update', id: 'note-2', fields: { title: 'Three' } },
      grant,
    )
    expect(updated.status).toBe(200)
    expect(json(updated)).toEqual({ value: { id: 'note-2', title: 'Three', color: '#ff0000' } })
    expect(h.calls.at(-1)?.args).toEqual({ id: 'note-2', patch: { title: 'Three' } })
    const pinned = await h.write(thirdInstance, { operation: 'setPinned', id: 'note-2', pinned: true }, grant)
    expect(pinned.status).toBe(200)
    expect(json(pinned)).toEqual({ value: { id: 'note-2', title: 'Three', color: '#ff0000', pinned: true } })
    expect(h.calls.at(-1)?.args).toEqual({ id: 'note-2', pinned: true })
    const deleted = await h.write(fourthInstance, { operation: 'delete', id: 'note-2' }, grant)
    expect(deleted.status).toBe(200)
    expect(json(deleted)).toEqual({ value: true })
    expect(h.calls.at(-1)?.args).toEqual({ id: 'note-2' })
    expect(h.state.dispatches).toBe(5)
  })

  it('expires grants at the inclusive boundary, rotates them on list and never extends them on write', async () => {
    const h = harness({ ttlMs: 1000 })
    const start = h.state.clock
    const first = await h.list()
    if (typeof first.grant !== 'string') throw new Error('missing grant')
    expect(first.expiresAt).toBe(start + 1000)
    h.state.clock = start + 999
    expect(
      (await h.write(ownerInstance, { operation: 'setPinned', id: 'note-1', pinned: true }, first.grant))
        .status,
    ).toBe(200)
    expect(h.calls).toHaveLength(2)
    h.state.clock = start + 1000
    const expired = await h.write(otherInstance, { operation: 'delete', id: 'note-1' }, first.grant)
    expect(expired.status).toBe(410)
    expect(json(expired)).toEqual({ error: 'expired' })
    expect(h.calls).toHaveLength(2)
    const second = await h.list()
    if (typeof second.grant !== 'string') throw new Error('missing rotated grant')
    expect(second.grant).not.toBe(first.grant)
    expect(second.expiresAt).toBe(start + 2000)
    expect(json(expired)).toEqual({ error: 'expired' })
    expect(
      (
        await h.write(
          thirdInstance,
          { operation: 'update', id: 'note-1', fields: { title: 'Four' } },
          first.grant,
        )
      ).status,
    ).toBe(403)
    expect(h.calls).toHaveLength(3)
    expect(
      (
        await h.write(
          thirdInstance,
          { operation: 'update', id: 'note-1', fields: { title: 'Four' } },
          second.grant,
        )
      ).status,
    ).toBe(200)
    expect(h.calls).toHaveLength(4)
  })

  it('shares one in-flight write for an identical replay and rejects a different body under the same id', async () => {
    const h = harness()
    const { grant } = await h.list()
    if (typeof grant !== 'string') throw new Error('missing grant')
    const release = deferred<unknown>()
    const started = deferred<void>()
    let invoked = 0
    h.setInvoke(async (method) => {
      if (method !== 'create') return { id: 'note-9', title: 'Together' }
      invoked += 1
      started.resolve()
      return await release.promise
    })
    const change = { operation: 'create', fields: { title: 'Together' } }
    const first = h.write(ownerInstance, change, grant)
    await started.promise
    expect(invoked).toBe(1)
    expect(h.state.dispatches).toBe(2)
    const conflict = await h.write(
      ownerInstance,
      { operation: 'create', fields: { title: 'Not together' } },
      grant,
    )
    expect(conflict.status).toBe(409)
    expect(json(conflict)).toEqual({ error: 'conflict' })
    const replay = h.write(ownerInstance, change, grant)
    await Promise.resolve()
    expect(invoked).toBe(1)
    release.resolve({ id: 'note-9', title: 'Together' })
    const [one, two] = await Promise.all([first, replay])
    expect(one.status).toBe(200)
    expect(two.status).toBe(200)
    expect(json(one)).toEqual({ value: { id: 'note-9', title: 'Together' } })
    expect(json(two)).toEqual(json(one))
    expect(invoked).toBe(1)
    expect(h.calls).toHaveLength(2)
    const cached = await h.write(ownerInstance, change, grant)
    expect(cached.status).toBe(200)
    expect(json(cached)).toEqual(json(one))
    expect(invoked).toBe(1)
  })

  it('caches an ambiguous write failure with the operation id and does not dispatch it again', async () => {
    const h = harness()
    const { grant } = await h.list()
    if (typeof grant !== 'string') throw new Error('missing grant')
    h.setInvoke(() => {
      throw new Error('socket closed after commit')
    })
    const change = { operation: 'create', fields: { title: 'Maybe saved' } }
    const uncertain = await h.write(ownerInstance, change, grant)
    expect(uncertain.status).toBe(502)
    expect(json(uncertain)).toEqual({ error: 'outcome-unknown' })
    expect(h.calls).toHaveLength(2)
    expect(h.state.dispatches).toBe(2)
    const replay = await h.write(ownerInstance, change, grant)
    expect(replay.status).toBe(502)
    expect(json(replay)).toEqual({ error: 'outcome-unknown' })
    expect(h.calls).toHaveLength(2)
    expect(h.state.dispatches).toBe(2)
    expect(h.state.closed).toBe(0)
  })

  it('maps and retains a recognized pre-dispatch validation refusal for an operation id', async () => {
    const h = harness()
    const { grant } = await h.list()
    if (typeof grant !== 'string') throw new Error('missing grant')
    let attempts = 0
    h.setPrepare(() => {
      attempts += 1
      throw Object.assign(new Error('bad arguments'), { code: 'gateway/bad-request' })
    })
    const change = { operation: 'create', fields: { title: 'Invalid for service' } }
    const refused = await h.write(ownerInstance, change, grant)
    expect(refused.status).toBe(422)
    expect(json(refused)).toEqual({ error: 'validation' })
    expect(attempts).toBe(1)
    const replay = await h.write(ownerInstance, change, grant)
    expect(replay.status).toBe(422)
    expect(json(replay)).toEqual({ error: 'validation' })
    expect(attempts).toBe(1)
    expect(h.state.dispatches).toBe(1)
  })

  it('rejects malformed, expired-without-receipt, unsupported and invalid collection requests before dispatch', async () => {
    const h = harness()
    expect((await h.call({ 'x-dsh-collection': '1bad', 'x-dsh-collection-mode': 'edit-v2' })).status).toBe(
      400,
    )
    const { grant, operations } = await h.list()
    expect(operations).toEqual(['create', 'update', 'setPinned', 'delete'])
    if (typeof grant !== 'string') throw new Error('missing grant')
    const before = h.calls.length
    const missingId = await h.call(
      {
        'x-dsh-collection': namespace,
        'x-dsh-collection-mode': 'edit-v2',
        'x-dsh-grant': grant,
        'content-type': 'application/json',
      },
      'POST',
      JSON.stringify({ operation: 'delete', id: 'note-1' }),
    )
    expect(missingId.status).toBe(422)
    expect(json(missingId)).toEqual({ error: 'validation' })
    const badChange = await h.write(ownerInstance, { operation: 'delete', id: 'constructor' }, grant)
    expect(badChange.status).toBe(422)
    expect(json(badChange)).toEqual({ error: 'validation' })
    const badField = await h.write(ownerInstance, { operation: 'create', fields: { admin: true } }, grant)
    expect(badField.status).toBe(422)
    expect(json(badField)).toEqual({ error: 'validation' })
    const forged = await h.write(ownerInstance, { operation: 'delete', id: 'note-1' }, otherInstance)
    expect(forged.status).toBe(403)
    expect(json(forged)).toEqual({ error: 'unavailable' })
    expect(h.calls).toHaveLength(before)
    // Removing a resolved method updates both the capability list and the write gate.
    const originalResolve = h.gateway.resolveDescriptor.bind(h.gateway)
    h.gateway.resolveDescriptor = (namespaceValue: string, method: string) =>
      method === 'delete' ? undefined : originalResolve(namespaceValue, method)
    expect((await h.list()).operations).toEqual(['create', 'update', 'setPinned'])
    const beforeUnsupportedWrite = h.calls.length
    const unsupported = await h.write(ownerInstance, { operation: 'delete', id: 'note-1' }, grant)
    expect(unsupported.status).toBe(400)
    expect(json(unsupported)).toEqual({ error: 'unsupported' })
    expect(h.calls).toHaveLength(beforeUnsupportedWrite)
  })

  it('revokes an active grant when its module is disabled without interfering with the journal', async () => {
    const h = harness()
    const { grant } = await h.list()
    if (typeof grant !== 'string') throw new Error('missing grant')
    h.loaderEntry.disabled = true
    const denied = await h.write(ownerInstance, { operation: 'delete', id: 'note-1' }, grant)
    expect(denied.status).toBe(403)
    expect(json(denied)).toEqual({ error: 'unavailable' })
    expect(h.calls).toHaveLength(1)
    expect(h.state.dispatches).toBe(1)
  })

  it('makes typed ordinary POSTs idempotent and keeps private handler failures ambiguous', async () => {
    const h = harness()
    let saves = 0
    let failures = 0
    h.publish({
      kind: 'exact',
      path: '/activity/save',
      auth: 'required',
      handler(_req, res) {
        saves += 1
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ saved: saves }))
      },
    })
    h.publish({
      kind: 'exact',
      path: '/activity/fail',
      auth: 'required',
      handler(_req, res) {
        failures += 1
        res.statusCode = 503
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({ error: 'private upstream detail' }))
      },
    })
    const grant = await h.receipt('/activity/save')
    const headers = {
      'x-dsh-path': '/activity/save',
      'x-dsh-grant': grant,
      'x-dsh-operation-id': ownerInstance,
      'content-type': 'application/json',
    }
    const first = await h.call(headers, 'POST', '{"title":"one"}')
    expect(first.status).toBe(200)
    expect(json(first)).toEqual({ saved: 1 })
    expect(saves).toBe(1)
    const replay = await h.call(headers, 'POST', '{"title":"one"}')
    expect(replay.status).toBe(200)
    expect(json(replay)).toEqual({ saved: 1 })
    expect(saves).toBe(1)
    const conflict = await h.call(headers, 'POST', '{"title":"two"}')
    expect(conflict.status).toBe(409)
    expect(json(conflict)).toEqual({ error: 'conflict' })
    expect(saves).toBe(1)
    const next = await h.call({ ...headers, 'x-dsh-operation-id': otherInstance }, 'POST', '{"title":"one"}')
    expect(next.status).toBe(200)
    expect(json(next)).toEqual({ saved: 2 })
    expect(saves).toBe(2)
    const failGrant = await h.receipt('/activity/fail')
    const failure = await h.call(
      {
        ...headers,
        'x-dsh-path': '/activity/fail',
        'x-dsh-grant': failGrant,
        'x-dsh-operation-id': thirdInstance,
      },
      'POST',
      '{"title":"one"}',
    )
    expect(failures).toBe(1)
    expect(failure.status).toBe(502)
    expect(json(failure)).toEqual({ error: 'outcome-unknown' })
    const failureReplay = await h.call(
      {
        ...headers,
        'x-dsh-path': '/activity/fail',
        'x-dsh-grant': failGrant,
        'x-dsh-operation-id': thirdInstance,
      },
      'POST',
      '{"title":"one"}',
    )
    expect(failureReplay.status).toBe(502)
    expect(json(failureReplay)).toEqual({ error: 'outcome-unknown' })
    expect(failures).toBe(1)
    expect(failure.body.toString('utf8')).not.toContain('private upstream detail')
  })

  it('marks GET-only API prefixes on the synthetic request without exposing bridge credentials', async () => {
    const h = harness()
    let observed: IncomingMessage['headers'] | undefined
    h.publish({
      kind: 'prefix',
      path: '/api/public/status',
      auth: 'required',
      handler(req, res) {
        observed = { ...req.headers }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ healthy: true, token: 'must not escape' }))
      },
    })
    const grant = await h.receipt('/api/public/status/read')
    const response = await h.call({
      'x-dsh-path': '/api/public/status/read',
      'x-dsh-grant': grant,
      'content-type': 'application/json',
    })
    expect(response.status).toBe(200)
    expect(json(response)).toEqual({ healthy: true })
    expect(observed).toEqual({
      host: '127.0.0.1',
      'content-type': 'application/json',
      'content-length': '0',
      'x-dsh-status': '1',
    })
    expect(h.routes.some((route) => route.kind === 'prefix')).toBe(true)
  })
})
