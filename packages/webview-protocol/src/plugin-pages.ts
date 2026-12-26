import { z } from 'zod'
import {
  pluginPageSourceBytes,
  isPagePath,
  isPageRead,
  isPageCollection,
  isCollectionChange,
  type CollectionChange,
  isPageJson,
  isPluginPageOperationId,
  pluginPageFailureCodes,
} from '@dsh-vscode/domain'
import { requestBase } from './request-common.js'

const ref = z.uuid()
const view = z.uuid()
const path = z.string().max(256).refine(isPagePath)
export const pageCallSchema = z.discriminatedUnion('method', [
  z.strictObject({
    method: z.literal('collection.list'),
    namespace: z.string().max(64).refine(isPageCollection),
    purpose: z.literal('refresh').optional(),
  }),
  z.strictObject({
    method: z.literal('collection.write'),
    namespace: z.string().max(64).refine(isPageCollection),
    change: z
      .custom<CollectionChange>(isCollectionChange)
      .refine((change) => new TextEncoder().encode(JSON.stringify(change)).length <= 65536),
    operationId: z.string().refine(isPluginPageOperationId).optional(),
  }),
  z.strictObject({ method: z.literal('GET'), path: z.string().max(256).refine(isPageRead) }),
  z.strictObject({
    method: z.literal('POST'),
    path,
    body: z
      .string()
      .max(65536)
      .refine((text) => isPageJson(text, 65536)),
    operationId: z.string().refine(isPluginPageOperationId).optional(),
  }),
])
const entry = z.strictObject({
  ref,
  moduleName: z
    .string()
    .min(1)
    .max(214)
    .regex(/^(?:@[a-z0-9_-]+\/)?[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/u),
  title: z
    .string()
    .min(1)
    .max(100)
    .regex(/^[^\\/:<>\p{C}]+$/u)
    .optional(),
  icon: z
    .string()
    .max(65536)
    .regex(/^data:image\/(?:png|jpeg|webp|gif|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/u)
    .optional(),
})
export const pluginPageRequests = [
  z.strictObject({
    ...requestBase,
    type: z.literal('plugin.page.list'),
    payload: z.strictObject({ locale: z.enum(['zh', 'en']) }),
  }),
  z.strictObject({
    ...requestBase,
    type: z.literal('plugin.page.source'),
    payload: z.strictObject({ ref, view: view.optional() }),
  }),
  z.strictObject({
    ...requestBase,
    type: z.literal('plugin.page.call'),
    payload: z.strictObject({ view, seq: z.number().int().min(1).max(100000), call: pageCallSchema }),
  }),
  z.strictObject({ ...requestBase, type: z.literal('plugin.page.close'), payload: z.strictObject({ view }) }),
] as const

const partLength = 1024 * 1024
const boundedSource = (source: string): boolean =>
  source.length <= pluginPageSourceBytes && new TextEncoder().encode(source).length <= pluginPageSourceBytes

// Reassemble once, in order, before computing the sandbox script hash. A partial
// script is never executed, and pieces cannot be mixed across opens.
export function pageSourceResponse(source: string): PageResponse {
  if (source.length <= partLength) return pageResponse.parse({ kind: 'source', source })
  if (source.length > pluginPageSourceBytes) throw new Error('Module too large')
  const parts: string[] = []
  for (let i = 0; i < source.length; i += partLength) parts.push(source.slice(i, i + partLength))
  return pageResponse.parse({ kind: 'source.parts', parts })
}

export const pageResponse = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('list'), entries: z.array(entry).max(32) }),
  z.strictObject({
    kind: z.literal('source'),
    source: z.string().min(1).max(partLength).refine(boundedSource),
  }),
  z.strictObject({
    kind: z.literal('source.parts'),
    parts: z
      .array(z.string().min(1).max(partLength))
      .min(2)
      .max(3)
      .refine(
        (parts) =>
          parts.length <= 3 &&
          parts.every(
            (part, i) => part.length <= partLength && (i === parts.length - 1 || part.length === partLength),
          ) &&
          boundedSource(parts.join('')),
      ),
  }),
  z.strictObject({
    kind: z.literal('data'),
    json: z
      .string()
      .max(262144)
      .refine((text) => isPageJson(text, 262144)),
  }),
  z.strictObject({ kind: z.literal('closed') }),
  z.strictObject({ kind: z.literal('error'), code: z.enum(pluginPageFailureCodes) }),
  z.strictObject({ kind: z.literal('unavailable') }),
])
export type PageRequest = z.infer<(typeof pluginPageRequests)[number]>
export type PageResponse = z.infer<typeof pageResponse>
export type PageEntry = z.infer<typeof entry>
