/** Total UTF-8 budget for one verified module, independent of JSON API limits. */
export const pluginPageSourceBytes = 3 * 1024 * 1024

/** A revocable reference into one backend's active, unambiguous Web module graph. */
export interface PluginPageCandidate {
  readonly ref: string
  readonly moduleName: string
  readonly title?: string
  readonly icon?: string
}

/** Coarse, non-diagnostic outcomes safe to cross the plugin/editor boundary. */
export const pluginPageFailureCodes = [
  'unsupported',
  'validation',
  'conflict',
  'unavailable',
  'outcome-unknown',
  'expired',
  'declined',
] as const
export type PluginPageFailureCode = (typeof pluginPageFailureCodes)[number]

export function isPluginPageFailureCode(value: unknown): value is PluginPageFailureCode {
  return typeof value === 'string' && (pluginPageFailureCodes as readonly string[]).includes(value)
}

export class PluginPageError extends Error {
  readonly code: PluginPageFailureCode
  constructor(code: PluginPageFailureCode, options?: ErrorOptions) {
    super(code, options)
    this.name = 'PluginPageError'
    this.code = code
  }
}

/** Caller-chosen key for one logical mutation. Reusing it allows a lost reply to be retried safely. */
export function isPluginPageOperationId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(value)
  )
}

export type PluginPageJson =
  null | boolean | number | string | readonly PluginPageJson[] | { readonly [key: string]: PluginPageJson }
export const collectionOperations = ['create', 'update', 'setPinned', 'delete'] as const
export type CollectionOperation = (typeof collectionOperations)[number]
export interface CollectionFields {
  readonly title?: string
  readonly name?: string
  readonly text?: string
  readonly content?: string
  readonly description?: string
  readonly color?: string
  readonly completed?: boolean
  readonly pinned?: boolean
  readonly archived?: boolean
}

export type CollectionChange =
  | { readonly operation: 'create'; readonly fields: CollectionFields }
  | { readonly operation: 'update'; readonly id: string; readonly fields: CollectionFields }
  | { readonly operation: 'setPinned'; readonly id: string; readonly pinned: boolean }
  | { readonly operation: 'delete'; readonly id: string }

export function isCollectionId(id: string): boolean {
  return (
    /^[a-zA-Z0-9_-][a-zA-Z0-9_.:-]{0,127}$/u.test(id) && !/^(?:constructor|prototype|__proto__)$/iu.test(id)
  )
}

/** Only flat display fields. No configuration, task, scheduling or resource arguments. */
export function isCollectionChange(value: unknown): value is CollectionChange {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !('operation' in value)) return false
  const { operation } = value
  const count = Object.keys(value).length
  if (
    operation !== 'create' &&
    (!('id' in value) || typeof value.id !== 'string' || !isCollectionId(value.id))
  )
    return false
  if (operation === 'delete') return count === 2
  if (operation === 'setPinned') return count === 3 && 'pinned' in value && typeof value.pinned === 'boolean'
  if (operation !== 'create' && operation !== 'update') return false
  if (count !== (operation === 'create' ? 2 : 3) || !('fields' in value)) return false
  const fields = value.fields
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return false
  const entries = Object.entries(fields)
  return (
    entries.length > 0 &&
    entries.length <= 9 &&
    entries.every(([key, item]: [string, unknown]) => {
      if (['pinned', 'completed', 'archived'].includes(key)) return typeof item === 'boolean'
      if (typeof item !== 'string') return false
      if (key === 'color') return /^#?[a-zA-Z0-9_-]{1,32}$/u.test(item)
      return ['title', 'name', 'text', 'content', 'description'].includes(key) && item.length <= 65536
    }) &&
    isPageJson(JSON.stringify(value), 65536)
  )
}

export type PluginPageCall =
  | {
      readonly method: 'collection.write'
      readonly namespace: string
      readonly change: CollectionChange
      readonly operationId?: string | undefined
    }
  | {
      readonly method: 'collection.list'
      readonly namespace: string
      readonly purpose?: 'refresh' | undefined
    }
  | { readonly method: 'GET'; readonly path: string }
  | {
      readonly method: 'POST'
      readonly path: string
      readonly body: string
      readonly operationId?: string | undefined
    }

export interface PluginPageRepository {
  list(locale: string, signal?: AbortSignal): Promise<readonly PluginPageCandidate[]>
  source(ref: string, signal?: AbortSignal): Promise<string>
  invoke(ref: string, call: PluginPageCall, signal?: AbortSignal, lifetime?: AbortSignal): Promise<string>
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
