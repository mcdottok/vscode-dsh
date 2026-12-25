import type { Context } from '@deepseek-ai/cordis'
import { isPagePath } from '@dsh-vscode/domain'
import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'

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
interface Loader {
  entries(): Iterable<{
    disabled: boolean
    options: { name: string }
    fiber?: { uid: number | null; state: number }
  }>
}
interface Registration {
  uid: number
  grant: string
  handler: NonNullable<WebRoute['handler']>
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

export function observePluginPages(ctx: Context): void {
  const modules = ctx.get('clientModules', false) as Graph | undefined
  if (
    typeof modules?.graphFor !== 'function' ||
    modules.graphFor(undefined).release?.version !== '0.3.0-rc.5'
  )
    return
  const owners = new WeakMap<WebRoute, Registration>()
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
    inner.effect(() =>
      web.register({
        kind: 'exact',
        path,
        auth: 'required',
        handler: (req, res, peer) => {
          const reject = (): void => {
            res.writeHead(403, { 'cache-control': 'no-store' })
            res.end()
          }
          const { headers } = req
          const name = headers['x-dsh-module']
          const revision = headers['x-dsh-revision']
          const target = headers['x-dsh-path']
          if (
            !ownerPeer(peer) ||
            headers.origin !== undefined ||
            headers['sec-fetch-site'] !== undefined ||
            !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '') ||
            typeof name !== 'string' ||
            name.length > 214 ||
            typeof revision !== 'string' ||
            typeof target !== 'string' ||
            !isPagePath(target) ||
            (req.method !== 'GET' && req.method !== 'POST') ||
            req.url !== path
          )
            return reject()
          const current = graph.graphFor(undefined)
          if (current.release?.version !== '0.3.0-rc.5') return reject()
          const modules = current.entries.filter((m) => m.id === name)
          const entries = [...loader.entries()].filter((item) => item.options.name === name)
          const entry = entries[0]
          // rc305 FiberState.ACTIVE. A uid is unique within this registry, including reloads.
          if (
            modules.length !== 1 ||
            modules[0]?.rev !== revision ||
            entries.length !== 1 ||
            !entry ||
            entry.disabled ||
            entry.fiber?.state !== 2
          )
            return reject()
          const route = web.match(target)
          const registration = route && owners.get(route)
          if (
            !route ||
            !registration ||
            entry.fiber.uid !== registration.uid ||
            route.handler !== registration.handler ||
            (route.auth !== undefined && route.auth !== 'required')
          )
            return reject()
          const grant = headers['x-dsh-grant']
          if (grant === undefined && req.method === 'GET') {
            res.writeHead(200, { 'cache-control': 'no-store', 'content-type': 'text/plain' })
            res.end(registration.grant)
            return
          }
          if (
            grant !== registration.grant ||
            headers['content-type'] !== 'application/json' ||
            (req.method === 'POST' &&
              (!headers['content-length'] || Number(headers['content-length']) > 65536))
          )
            return reject()
          // No second URL lookup after checking the final exact/longest-prefix match.
          delete headers['x-dsh-grant']
          delete headers['x-dsh-module']
          delete headers['x-dsh-path']
          delete headers['x-dsh-revision']
          req.url = target
          return registration.handler.call(route, req, res, peer)
        },
      }),
    )
  })
}

function ownerPeer(peer: unknown): boolean {
  if (typeof peer !== 'object' || peer === null || !('principal' in peer)) return false
  const principal = peer.principal
  return (
    typeof principal === 'object' && principal !== null && 'kind' in principal && principal.kind === 'owner'
  )
}
