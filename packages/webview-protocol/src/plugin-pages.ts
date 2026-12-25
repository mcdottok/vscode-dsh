import { z } from 'zod'
import { isPagePath, isPageJson } from '@dsh-vscode/domain'
import { requestBase } from './request-common.js'

const ref = z.uuid()
const view = z.uuid()
const path = z.string().max(256).refine(isPagePath)
export const pageCallSchema = z.discriminatedUnion('method', [
  z.strictObject({ method: z.literal('GET'), path }),
  z.strictObject({
    method: z.literal('POST'),
    path,
    body: z
      .string()
      .max(65536)
      .refine((text) => isPageJson(text, 65536)),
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

export const pageResponse = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('list'), entries: z.array(entry).max(32) }),
  z.strictObject({ kind: z.literal('source'), source: z.string().min(1).max(1048576) }),
  z.strictObject({
    kind: z.literal('data'),
    json: z
      .string()
      .max(262144)
      .refine((text) => isPageJson(text, 262144)),
  }),
  z.strictObject({ kind: z.literal('closed') }),
  z.strictObject({ kind: z.literal('unavailable') }),
])
export type PageRequest = z.infer<(typeof pluginPageRequests)[number]>
export type PageResponse = z.infer<typeof pageResponse>
export type PageEntry = z.infer<typeof entry>
