import type {
  ModelDescriptor,
  SessionProjectionValues,
  SessionSummary,
  SubagentCatalog,
  SubagentView,
} from '@dsh-vscode/domain'
import type { TimelineNode } from '@dsh-vscode/timeline'
import {
  readContextPressure,
  readSessionStatsProjection,
  readTokenUsageProjection,
} from '../../app/session-metrics.js'
import type { Translate } from '../../i18n.js'

export function isSubagentRunning(entry: SubagentView): boolean {
  return entry.activity === 'running'
}

export function childEntries(catalog: SubagentCatalog): readonly SubagentView[] {
  return catalog.entries.filter((entry): entry is SubagentView => entry.kind === 'child')
}

export function catalogBranches(catalog: SubagentCatalog): string[] {
  return childEntries(catalog)
    .filter((entry) => entry.hasChildren && entry.mode !== 'external')
    .map((entry) => entry.id)
}

export function descendantMembership(summaries: readonly SessionSummary[], rootId: string): string {
  const childrenByParent = new Map<string, string[]>()
  for (const summary of summaries) {
    if (summary.origin !== 'subagent' || summary.parentSessionId === undefined) continue
    const siblings = childrenByParent.get(summary.parentSessionId)
    if (siblings === undefined) childrenByParent.set(summary.parentSessionId, [summary.id])
    else siblings.push(summary.id)
  }
  const descendants = new Set([rootId])
  for (const id of descendants) for (const child of childrenByParent.get(id) ?? []) descendants.add(child)
  descendants.delete(rootId)
  return JSON.stringify([...descendants].sort())
}

function record(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined
}

function nonNegativeInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

export function mergeSessionProjection(
  summary: SessionSummary | undefined,
  live: SessionProjectionValues | undefined,
  preview?: SessionProjectionValues,
): SessionProjectionValues | undefined {
  const base = summary?.projection?.values
  if (base === undefined && live === undefined && preview === undefined) return undefined
  return { ...base, ...preview, ...live }
}

export function formatSubagentTokens(value: number): string {
  const scaled = (next: number): string =>
    next >= 100 ? String(Math.round(next)) : String(Math.round(next * 10) / 10)
  if (value < 1_000) return String(value)
  if (value < 1_000_000) return `${scaled(value / 1_000)}K`
  return `${scaled(value / 1_000_000)}M`
}

export function projectionTokenTotal(values: SessionProjectionValues | undefined): number | undefined {
  if (values === undefined) return undefined
  const parsed = readTokenUsageProjection(values.tokenUsage)
  if (parsed !== undefined) {
    return (
      parsed.totalTokens ??
      parsed.inputTokens +
        parsed.outputTokens +
        (parsed.cacheReadTokens ?? 0) +
        (parsed.cacheWriteTokens ?? 0)
    )
  }
  const raw = record(values.tokenUsage)
  if (raw === undefined) return undefined
  const declared = nonNegativeInteger(raw.totalTokens)
  if (declared !== undefined) return declared
  const input = nonNegativeInteger(raw.uncachedInputTokens ?? raw.inputTokens)
  const output = nonNegativeInteger(raw.outputTokens)
  const cacheRead = nonNegativeInteger(raw.cacheReadTokens)
  const cacheWrite = nonNegativeInteger(raw.cacheWriteTokens)
  if (input === undefined && output === undefined && cacheRead === undefined && cacheWrite === undefined) {
    return undefined
  }
  return (input ?? 0) + (output ?? 0) + (cacheRead ?? 0) + (cacheWrite ?? 0)
}

export function projectionCacheHitPercent(values: SessionProjectionValues | undefined): number | undefined {
  if (values === undefined) return undefined
  const parsed = readTokenUsageProjection(values.tokenUsage)
  if (parsed === undefined || parsed.cacheReadTokens === undefined) return undefined
  const promptTotal = parsed.inputTokens + parsed.cacheReadTokens + (parsed.cacheWriteTokens ?? 0)
  if (promptTotal <= 0) return undefined
  return Math.round((parsed.cacheReadTokens / promptTotal) * 100)
}

export function projectionTurnsAndSteps(values: SessionProjectionValues | undefined): {
  readonly turns?: number
  readonly steps?: number
} {
  if (values === undefined) return {}
  const stats = readSessionStatsProjection(values.sessionStats)
  if (stats !== undefined) {
    return {
      ...(stats.turns > 0 ? { turns: stats.turns } : {}),
      ...(stats.steps > 0 ? { steps: stats.steps } : {}),
    }
  }
  const raw = record(values.sessionStats)
  const turns = nonNegativeInteger(raw?.turns)
  const steps = nonNegativeInteger(raw?.steps)
  return {
    ...(turns !== undefined && turns > 0 ? { turns } : {}),
    ...(steps !== undefined && steps > 0 ? { steps } : {}),
  }
}

export function projectionStepCount(values: SessionProjectionValues | undefined): number | undefined {
  return projectionTurnsAndSteps(values).steps
}

export function projectionContextDetail(
  values: SessionProjectionValues | undefined,
  models: readonly ModelDescriptor[] = [],
):
  | {
      readonly percent: number
      readonly pressureTokens: number
      readonly contextWindow: number
    }
  | undefined {
  if (values === undefined) return undefined
  const pressure = readContextPressure(values.contextPressure, values.contextBreakdown)
  const pressureTokens = pressure?.pressureTokens ?? pressure?.projectedTokens
  if (pressureTokens === undefined) return undefined
  let contextWindow = pressure?.contextWindow
  if (contextWindow === undefined && models.length > 0) {
    const selection = record(values.modelSelection)
    const route = record(selection?.next) ?? record(selection?.lastUsed)
    const modelId = route?.model ?? route?.modelId
    const providerId = route?.provider ?? route?.providerId
    if (typeof modelId === 'string') {
      const matched = models.find(
        (entry) =>
          entry.id === modelId && (typeof providerId !== 'string' || entry.providerId === providerId),
      )
      contextWindow = matched?.contextWindow
    }
  }
  if (contextWindow === undefined || contextWindow <= 0) return undefined
  return {
    percent: Math.min(100, Math.max(0, (pressureTokens / contextWindow) * 100)),
    pressureTokens,
    contextWindow,
  }
}

export function projectionContextPercent(
  values: SessionProjectionValues | undefined,
  models: readonly ModelDescriptor[] = [],
): number | undefined {
  return projectionContextDetail(values, models)?.percent
}

export function projectionModelLabel(
  values: SessionProjectionValues | undefined,
  models: readonly ModelDescriptor[] = [],
  fallbackLabel?: string,
): string | undefined {
  const selection = record(values?.modelSelection)
  const route = record(selection?.next) ?? record(selection?.lastUsed)
  const modelId = route?.model ?? route?.modelId
  const providerId = route?.provider ?? route?.providerId
  const effort = route?.reasoningEffort ?? route?.reasoningLevel
  if (typeof modelId === 'string' && modelId.trim() !== '') {
    const matched = models.find(
      (entry) => entry.id === modelId && (typeof providerId !== 'string' || entry.providerId === providerId),
    )
    const base = matched?.label ?? modelId
    const effortLabel =
      typeof effort === 'string' && effort.trim() !== ''
        ? (matched?.reasoningLevels?.find((level) => level.id === effort)?.label ?? effort)
        : undefined
    return effortLabel === undefined ? base : `${base} · ${effortLabel}`
  }
  const fallback = fallbackLabel?.trim()
  return fallback === undefined || fallback === '' ? undefined : fallback
}

export function formatContextPercent(percent: number): string {
  if (percent < 10) return `${Math.round(percent * 10) / 10}%`
  return `${Math.round(percent)}%`
}

export function projectionDurationMs(
  values: SessionProjectionValues | undefined,
  activity: SubagentView['activity'],
  now: number,
): number | undefined {
  const timing = record(values?.subagentTiming)
  if (timing !== undefined) {
    const settledMs = nonNegativeInteger(timing.settledMs)
    if (settledMs !== undefined) {
      if (timing.active === undefined) return settledMs
      const active = record(timing.active)
      const since = nonNegativeInteger(active?.since)
      const through = nonNegativeInteger(active?.through)
      if (since !== undefined && through !== undefined) {
        const end = activity === 'running' ? now : through
        return settledMs + Math.max(0, end - since)
      }
      return settledMs
    }
  }
  const stats = readSessionStatsProjection(values?.sessionStats)
  if (stats !== undefined && stats.llmMs + stats.toolMs > 0) {
    return stats.llmMs + stats.toolMs
  }
  return undefined
}

export function formatSubagentDuration(ms: number, t: Translate): string {
  if (ms > 0 && ms < 1_000) return '<1s'
  const totalSeconds = Math.floor(Math.max(0, ms) / 1_000)
  const minutes = Math.floor(totalSeconds / 60)
  const hours = Math.floor(minutes / 60)
  if (hours > 0) return t('duration.hoursMinutes', { hours, minutes: String(minutes % 60).padStart(2, '0') })
  if (minutes > 0)
    return t('duration.minutesSeconds', { minutes, seconds: String(totalSeconds % 60).padStart(2, '0') })
  return t('duration.seconds', { seconds: totalSeconds })
}

export function formatCompactDuration(ms: number): string | undefined {
  if (ms <= 0) return undefined
  if (ms < 1_000) return '<1s'
  const totalSeconds = Math.floor(ms / 1_000)
  const minutes = Math.floor(totalSeconds / 60)
  const hours = Math.floor(minutes / 60)
  if (hours > 0) return `${hours}h${String(minutes % 60).padStart(2, '0')}m`
  if (minutes > 0) return `${minutes}m${String(totalSeconds % 60).padStart(2, '0')}s`
  return `${totalSeconds}s`
}

export function nodeMonogram(label: string): string {
  const trimmed = label.trim()
  if (trimmed === '') return 'AG'
  const cjk = /^[\u4e00-\u9fff][\u4e00-\u9fff0-9]?/u.exec(trimmed)
  if (cjk !== null) return cjk[0]
  const alphaNum = trimmed.match(/[A-Za-z]+|\d+/gu)
  if (alphaNum !== null && alphaNum.length >= 2) {
    const first = alphaNum[0] ?? ''
    const second = alphaNum[1] ?? ''
    if (/^\d+$/u.test(second)) return `${first.slice(0, 1).toUpperCase()}${second.slice(0, 2)}`
    return `${first.slice(0, 1)}${second.slice(0, 1)}`.toUpperCase()
  }
  return trimmed.slice(0, 2).toUpperCase()
}

export interface TimelinePreviewDigest {
  readonly prompt?: string
  readonly reply?: string
  readonly toolCount: number
  readonly latestTool?: string
}

function compactSnippet(raw: string, maxLength = 140): string | undefined {
  const cleaned = raw
    .replace(/```[\s\S]*?```/gu, ' [code] ')
    .replace(/`([^`]+)`/gu, '$1')
    .replace(/\s+/gu, ' ')
    .trim()
  if (cleaned === '') return undefined
  return cleaned.length > maxLength ? `${cleaned.slice(0, maxLength - 1)}…` : cleaned
}

export function digestTimelinePreview(nodes: readonly TimelineNode[] | undefined): TimelinePreviewDigest {
  if (nodes === undefined || nodes.length === 0) return { toolCount: 0 }
  let prompt: string | undefined
  let reply: string | undefined
  let toolCount = 0
  let latestTool: string | undefined

  for (const node of nodes) {
    if (node.kind === 'user-message' && prompt === undefined) {
      prompt = compactSnippet(node.markdown)
    } else if (node.kind === 'assistant-message') {
      const next = compactSnippet(node.markdown)
      if (next !== undefined) reply = next
    } else if (node.kind === 'tool') {
      toolCount += 1
      const title = node.tool.title.trim() || node.tool.name.trim()
      if (title !== '') latestTool = title
    }
  }
  return {
    ...(prompt === undefined ? {} : { prompt }),
    ...(reply === undefined ? {} : { reply }),
    toolCount,
    ...(latestTool === undefined ? {} : { latestTool }),
  }
}

export interface SubagentAggregate {
  readonly total: number
  readonly running: number
}

export function aggregateLoadedChildren(
  catalog: SubagentCatalog,
  catalogs: ReadonlyMap<string, SubagentCatalog>,
  seen: Set<string>,
): SubagentAggregate {
  let total = 0
  let running = 0
  for (const entry of childEntries(catalog)) {
    if (seen.has(entry.id)) continue
    seen.add(entry.id)
    total += 1
    if (isSubagentRunning(entry)) running += 1
    const branch = catalogs.get(entry.id)
    if (!entry.hasChildren || entry.mode === 'external' || branch === undefined) continue
    const nested = aggregateLoadedChildren(branch, catalogs, seen)
    total += nested.total
    running += nested.running
  }
  return { total, running }
}
