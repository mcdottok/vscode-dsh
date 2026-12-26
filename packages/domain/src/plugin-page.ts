/** Total UTF-8 budget for one verified module, independent of JSON API limits. */
export const pluginPageSourceBytes = 3 * 1024 * 1024

/** A revocable reference into one backend's active, unambiguous Web module graph. */
export interface PluginPageCandidate {
  readonly ref: string
  readonly moduleName: string
  readonly title?: string
  readonly icon?: string
}

export type PluginPageJson =
  null | boolean | number | string | readonly PluginPageJson[] | { readonly [key: string]: PluginPageJson }
export type PluginPageCall =
  | { readonly method: 'collection.list'; readonly namespace: string }
  | { readonly method: 'GET'; readonly path: string }
  | { readonly method: 'POST'; readonly path: string; readonly body: string }

export interface PluginPageRepository {
  list(locale: string, signal?: AbortSignal): Promise<readonly PluginPageCandidate[]>
  source(ref: string, signal?: AbortSignal): Promise<string>
  invoke(ref: string, call: PluginPageCall, signal?: AbortSignal): Promise<string>
  dispose(): void
}

export function isPagePath(path: string): boolean {
  return (
    path.length <= 256 &&
    /^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)*$/u.test(path) &&
    !/^\/(?:api|plugins|auth|__vscode_dsh)(?:\/|$)/iu.test(path)
  )
}

export function isPageCollection(name: string): boolean {
  return /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/u.test(name) && !/^(?:constructor|prototype|then)$/iu.test(name)
}

/** Only GET on a namespaced plugin prefix. The broker must also prove the registered prefix owner. */
export function isPageRead(path: string): boolean {
  return (
    isPagePath(path) ||
    (path.length <= 256 &&
      /^\/api\/[a-z0-9_-]+\/[a-z0-9_-]+\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/u.test(path))
  )
}

/** The page data plane is JSON only. Reject privileged data, including nested fields. */
export function isPageJson(text: string, limit: number): boolean {
  if (!text || text.length > limit) return false
  let nodes = 0
  function valid(value: unknown, depth: number): value is PluginPageJson {
    if (++nodes > 12000 || depth > 16) return false
    if (typeof value === 'string')
      return (
        value.length <= 65536 &&
        !/(?:\b(?:file:|[a-z]:[\\/]|bearer\s+|https?:\/\/(?:localhost|127\.|\[::1\]))|^[/\\]|<\s*script\b|(?:javascript|data):)/iu.test(
          value,
        )
      )
    if (value === null || typeof value === 'boolean') return true
    if (typeof value === 'number') return Number.isFinite(value)
    if (Array.isArray(value)) return value.every((entry: unknown) => valid(entry, depth + 1))
    return (
      typeof value === 'object' &&
      Object.entries(value).every(
        ([key, item]) =>
          key.length <= 128 &&
          !/(?:__proto__|constructor|prototype|authorization|cookie|token|password|secret|api[-_]?key|endpoint|stacktrace)/iu.test(
            key,
          ) &&
          valid(item, depth + 1),
      )
    )
  }
  try {
    const value: unknown = JSON.parse(text)
    return typeof value === 'object' && value !== null && valid(value, 0)
  } catch {
    return false
  }
}
