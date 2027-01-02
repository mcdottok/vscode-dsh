import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactElement,
} from 'react'
import type {
  MeterBill,
  ModelDescriptor,
  SessionProjectionValues,
  SessionSummary,
  SubagentCatalog,
  SubagentView,
} from '@dsh-vscode/domain'
import type { TimelineNode } from '@dsh-vscode/timeline'
import type { SubagentLocation } from '../../app/store/types.js'
import { useI18n } from '../../i18n.js'
import { Icon } from '../../ui/Icon.js'
import { money } from '../meter-money.js'
import {
  aggregateLoadedChildren,
  catalogBranches,
  descendantMembership,
  digestTimelinePreview,
  formatCompactDuration,
  formatContextPercent,
  formatSubagentDuration,
  formatSubagentTokens,
  isSubagentRunning,
  mergeSessionProjection,
  nodeMonogram,
  projectionCacheHitPercent,
  projectionContextDetail,
  projectionDurationMs,
  projectionModelLabel,
  projectionTokenTotal,
  projectionTurnsAndSteps,
} from './subagent-metrics.js'

export interface SubagentPreviewSnapshot {
  readonly nodes: readonly TimelineNode[]
  readonly projection?: SessionProjectionValues
}

export interface AgentTeamTopologyProps {
  readonly panelId: string
  readonly panelLabelledBy: string
  readonly parentSessionId: string
  readonly parentTitle: string
  readonly parentRunning: boolean
  readonly parentModelLabel?: string
  readonly catalog: SubagentCatalog
  readonly summaries?: readonly SessionSummary[]
  readonly projections?: Readonly<Record<string, SessionProjectionValues>>
  readonly timelineNodes?: readonly TimelineNode[]
  readonly models?: readonly ModelDescriptor[]
  readonly followUpWithoutLiveParent?: boolean
  readonly onLoadChildren: (sessionId: string) => Promise<SubagentCatalog | undefined>
  readonly onLoadPreview?: (sessionId: string) => Promise<SubagentPreviewSnapshot | undefined>
  readonly readCostBill?: (sessionId: string) => Promise<MeterBill | null>
  readonly onOpenChild: (
    entry: SubagentView,
    parentAvailable: boolean,
    ancestors: readonly SubagentLocation[],
  ) => void
}

interface TopologyNode {
  readonly key: string
  readonly id: string
  readonly isRoot: boolean
  readonly level: number
  readonly parentKey: string | undefined
  readonly entry?: SubagentCatalog['entries'][number]
  readonly ancestors: readonly SubagentLocation[]
  readonly parentAvailable: boolean
  readonly directChildCount: number
  readonly descendantTotal: number
  readonly descendantRunning: number
  readonly hasBranch: boolean
}

interface TopologyEdge {
  readonly id: string
  readonly parentKey: string
  readonly childKey: string
  readonly running: boolean
}

interface MeasuredEdge extends TopologyEdge {
  readonly path: string
  readonly x1: number
  readonly y1: number
  readonly x2: number
  readonly y2: number
}

const CATALOG_READ_CONCURRENCY = 4
const EMPTY_SUMMARIES: readonly SessionSummary[] = []
const EMPTY_PROJECTIONS: Readonly<Record<string, SessionProjectionValues>> = {}
const EMPTY_TIMELINE: readonly TimelineNode[] = []
const EMPTY_MODELS: readonly ModelDescriptor[] = []

function buildVisibleTopology(
  rootId: string,
  catalog: SubagentCatalog,
  catalogs: ReadonlyMap<string, SubagentCatalog>,
  collapsedIds: ReadonlySet<string>,
): {
  readonly nodes: readonly TopologyNode[]
  readonly edges: readonly TopologyEdge[]
  readonly allBranchIds: readonly string[]
  readonly allChildEntries: readonly SubagentView[]
} {
  const seen = new Set<string>([rootId])
  const nodes: TopologyNode[] = []
  const edges: TopologyEdge[] = []
  const allBranchIds: string[] = []
  const allChildEntries: SubagentView[] = []

  const rootAggregate = aggregateLoadedChildren(catalog, catalogs, new Set([rootId]))
  nodes.push({
    key: rootId,
    id: rootId,
    isRoot: true,
    level: 0,
    parentKey: undefined,
    ancestors: [],
    parentAvailable: catalog.parentAvailable,
    directChildCount: catalog.entries.length,
    descendantTotal: rootAggregate.total,
    descendantRunning: rootAggregate.running,
    hasBranch: false,
  })

  const visit = (
    current: SubagentCatalog,
    parentKey: string,
    level: number,
    ancestors: readonly SubagentLocation[],
    visible: boolean,
  ): void => {
    const { parentAvailable } = current
    for (const entry of current.entries) {
      if (entry.kind === 'diagnostic') {
        if (visible) {
          const key = `diagnostic:${entry.parentSessionId}:${entry.id}`
          nodes.push({
            key,
            id: entry.id,
            isRoot: false,
            level,
            parentKey,
            entry,
            ancestors,
            parentAvailable,
            directChildCount: 0,
            descendantTotal: 0,
            descendantRunning: 0,
            hasBranch: false,
          })
          edges.push({ id: `${parentKey}->${key}`, parentKey, childKey: key, running: false })
        }
        continue
      }
      if (seen.has(entry.id)) continue
      seen.add(entry.id)
      allChildEntries.push(entry)
      const branch = entry.mode !== 'external' && entry.hasChildren ? catalogs.get(entry.id) : undefined
      const hasBranch = branch !== undefined && branch.entries.length > 0
      if (hasBranch) allBranchIds.push(entry.id)
      const aggregate =
        branch === undefined
          ? { total: 0, running: 0 }
          : aggregateLoadedChildren(branch, catalogs, new Set([entry.id]))
      if (visible) {
        nodes.push({
          key: entry.id,
          id: entry.id,
          isRoot: false,
          level,
          parentKey,
          entry,
          ancestors,
          parentAvailable,
          directChildCount: branch?.entries.length ?? 0,
          descendantTotal: aggregate.total,
          descendantRunning: aggregate.running,
          hasBranch,
        })
        edges.push({
          id: `${parentKey}->${entry.id}`,
          parentKey,
          childKey: entry.id,
          running: isSubagentRunning(entry),
        })
      }
      if (branch !== undefined) {
        visit(
          branch,
          entry.id,
          level + 1,
          [...ancestors, { entry, parentAvailable }],
          visible && !collapsedIds.has(entry.id),
        )
      }
    }
  }

  visit(catalog, rootId, 1, [], true)
  return { nodes, edges, allBranchIds, allChildEntries }
}

function ownBillCost(bill: MeterBill): number {
  return bill.agentCost !== undefined ? Math.max(0, bill.cost - bill.agentCost) : bill.cost
}

/** Compact top-down agent team topology graph with inline details on click and jump on double-click. */
export const AgentTeamTopology = memo(function AgentTeamTopology(
  props: AgentTeamTopologyProps,
): ReactElement {
  const { t, locale } = useI18n()
  const { catalog, onLoadChildren, onLoadPreview, parentSessionId, readCostBill } = props
  const summaries = props.summaries ?? EMPTY_SUMMARIES
  const projections = props.projections ?? EMPTY_PROJECTIONS
  const timelineNodes = props.timelineNodes ?? EMPTY_TIMELINE
  const models = props.models ?? EMPTY_MODELS

  const [catalogs, setCatalogs] = useState<ReadonlyMap<string, SubagentCatalog>>(() => new Map())
  const [collapsedIds, setCollapsedIds] = useState<ReadonlySet<string>>(() => new Set())
  const [expandedKey, setExpandedKey] = useState<string | undefined>(undefined)
  const [previews, setPreviews] = useState<ReadonlyMap<string, SubagentPreviewSnapshot>>(() => new Map())
  const [loadingPreviewIds, setLoadingPreviewIds] = useState<ReadonlySet<string>>(() => new Set())
  const [bills, setBills] = useState<ReadonlyMap<string, MeterBill>>(() => new Map())
  const [refreshTick, setRefreshTick] = useState(0)
  const [refreshing, setRefreshing] = useState(false)
  const [hoveredKey, setHoveredKey] = useState<string | undefined>(undefined)
  const [now, setNow] = useState(() => Date.now())
  const [measuredEdges, setMeasuredEdges] = useState<readonly MeasuredEdge[]>([])

  const requestsRef = useRef(new Map<string, Promise<SubagentCatalog | undefined>>())
  const previewRequestsRef = useRef(new Map<string, Promise<SubagentPreviewSnapshot | undefined>>())
  const billsRef = useRef(bills)
  billsRef.current = bills
  const canvasRef = useRef<HTMLDivElement>(null)
  const nodeRefs = useRef(new Map<string, HTMLDivElement>())

  const membership = useMemo(
    () => descendantMembership(summaries, parentSessionId),
    [parentSessionId, summaries],
  )

  const readCatalog = useCallback(
    (id: string): Promise<SubagentCatalog | undefined> => {
      const existing = requestsRef.current.get(id)
      if (existing !== undefined) return existing
      const request = Promise.resolve()
        .then(() => onLoadChildren(id))
        .catch(() => undefined)
        .finally(() => requestsRef.current.delete(id))
      requestsRef.current.set(id, request)
      return request
    },
    [onLoadChildren],
  )

  const readPreview = useCallback(
    (id: string): void => {
      if (onLoadPreview === undefined || previewRequestsRef.current.has(id)) return
      setLoadingPreviewIds((current) => new Set(current).add(id))
      const request = Promise.resolve(onLoadPreview(id))
        .then((snapshot) => {
          if (snapshot !== undefined) {
            setPreviews((current) => new Map(current).set(id, snapshot))
          }
          return snapshot
        })
        .catch(() => undefined)
        .finally(() => {
          previewRequestsRef.current.delete(id)
          setLoadingPreviewIds((current) => {
            if (!current.has(id)) return current
            const next = new Set(current)
            next.delete(id)
            return next
          })
        })
      previewRequestsRef.current.set(id, request)
    },
    [onLoadPreview],
  )

  useEffect(() => {
    const seen = new Set([parentSessionId])
    const queue = catalogBranches(catalog)
    let cancelled = false
    const loadAll = async (): Promise<void> => {
      if (refreshTick > 0) {
        setRefreshing(true)
        setPreviews(new Map())
        await readCatalog(parentSessionId)
      }
      while (!cancelled && queue.length > 0) {
        const batch = queue.splice(0, CATALOG_READ_CONCURRENCY).filter((id) => {
          if (seen.has(id)) return false
          seen.add(id)
          return true
        })
        if (batch.length === 0) continue
        const loaded = await Promise.all(batch.map(async (id) => [id, await readCatalog(id)] as const))
        if (cancelled) return
        const branches = loaded.filter(
          (item): item is readonly [string, SubagentCatalog] => item[1] !== undefined,
        )
        for (const [, branch] of branches) queue.push(...catalogBranches(branch))
        if (branches.length > 0) {
          setCatalogs((current) => new Map([...current, ...branches]))
        }
      }
      if (!cancelled) setRefreshing(false)
    }
    void loadAll()
    return () => {
      cancelled = true
    }
  }, [catalog, membership, parentSessionId, readCatalog, refreshTick])

  const summariesById = useMemo(() => {
    const map = new Map<string, SessionSummary>()
    for (const summary of summaries) map.set(summary.id, summary)
    return map
  }, [summaries])

  const teamMemberNames = useMemo(() => {
    const map = new Map<string, string>()
    for (const node of timelineNodes) {
      if (node.kind === 'team' && node.activity.kind === 'member') {
        const trimmed = node.activity.name.trim()
        if (trimmed !== '') map.set(node.activity.memberId, trimmed)
      }
    }
    return map
  }, [timelineNodes])

  const topology = useMemo(
    () => buildVisibleTopology(parentSessionId, catalog, catalogs, collapsedIds),
    [catalog, catalogs, collapsedIds, parentSessionId],
  )

  const billTargetKey = useMemo(
    () =>
      [
        parentSessionId,
        ...topology.allChildEntries.filter((entry) => entry.mode !== 'external').map((entry) => entry.id),
      ].join(','),
    [parentSessionId, topology.allChildEntries],
  )

  useEffect(() => {
    if (readCostBill === undefined) return
    let cancelled = false
    const force = refreshTick > 0
    const childIds = billTargetKey === '' ? [] : billTargetKey.split(',').slice(1)

    const loadBills = async (): Promise<void> => {
      const rootBill = force ? undefined : billsRef.current.get(parentSessionId)
      if (rootBill === undefined) {
        const fetched = await readCostBill(parentSessionId).catch(() => null)
        if (cancelled) return
        if (fetched === null) {
          if (force) setBills(new Map())
          return
        }
        setBills((current) => {
          const next = force ? new Map<string, MeterBill>() : new Map(current)
          next.set(parentSessionId, fetched)
          return next
        })
      }
      const pending = childIds.filter((id) => force || !billsRef.current.has(id))
      if (pending.length === 0) return
      const queue = [...pending]
      while (!cancelled && queue.length > 0) {
        const batch = queue.splice(0, CATALOG_READ_CONCURRENCY)
        const loaded = await Promise.all(
          batch.map(async (id) => [id, await readCostBill(id).catch(() => null)] as const),
        )
        if (cancelled) return
        const valid = loaded.filter((item): item is readonly [string, MeterBill] => item[1] !== null)
        if (valid.length > 0) {
          setBills((current) => new Map([...current, ...valid]))
        }
      }
    }

    void loadBills()
    return () => {
      cancelled = true
    }
  }, [billTargetKey, parentSessionId, readCostBill, refreshTick])

  const levels = useMemo(() => {
    const byLevel = new Map<number, TopologyNode[]>()
    for (const node of topology.nodes) {
      const list = byLevel.get(node.level)
      if (list === undefined) byLevel.set(node.level, [node])
      else list.push(node)
    }
    return [...byLevel.entries()].sort((left, right) => left[0] - right[0])
  }, [topology.nodes])

  const stats = useMemo(() => {
    let running = props.parentRunning ? 1 : 0
    let childDurationMs = 0
    let hasChildDuration = false
    let totalTokens = 0
    let hasTokens = false

    const rootProjection = mergeSessionProjection(
      summariesById.get(parentSessionId),
      projections[parentSessionId],
    )
    const rootTokens = projectionTokenTotal(rootProjection)
    if (rootTokens !== undefined) {
      hasTokens = true
      totalTokens += rootTokens
    }

    const rootBill = bills.get(parentSessionId)
    let costSum = rootBill === undefined ? 0 : ownBillCost(rootBill)
    let costCurrency = rootBill?.currency
    let costDecimals = rootBill?.decimals

    for (const entry of topology.allChildEntries) {
      if (isSubagentRunning(entry)) running += 1
      const merged = mergeSessionProjection(
        summariesById.get(entry.id),
        projections[entry.id],
        previews.get(entry.id)?.projection,
      )
      const duration = projectionDurationMs(merged, entry.activity, now)
      if (duration !== undefined) {
        hasChildDuration = true
        childDurationMs += duration
      }
      const tokens = projectionTokenTotal(merged)
      if (tokens !== undefined) {
        hasTokens = true
        totalTokens += tokens
      }
      const childBill = bills.get(entry.id)
      if (childBill !== undefined) {
        costSum += ownBillCost(childBill)
        costCurrency ??= childBill.currency
        costDecimals ??= childBill.decimals
      }
    }

    const totalCostAmount = rootBill?.agentCost !== undefined ? Math.max(rootBill.cost, costSum) : costSum
    const totalCost =
      costCurrency !== undefined && costDecimals !== undefined
        ? { amount: totalCostAmount, currency: costCurrency, decimals: costDecimals }
        : undefined

    return {
      totalAgents: topology.allChildEntries.length + 1,
      running,
      totalDurationMs: hasChildDuration ? childDurationMs : undefined,
      totalTokens: hasTokens ? totalTokens : undefined,
      totalCost,
    }
  }, [
    bills,
    now,
    parentSessionId,
    previews,
    projections,
    props.parentRunning,
    summariesById,
    topology.allChildEntries,
  ])

  useEffect(() => {
    if (stats.running === 0) return
    const timer = window.setInterval(() => setNow(Date.now()), 1_000)
    return () => window.clearInterval(timer)
  }, [stats.running])

  const measureEdges = useCallback((): void => {
    const canvas = canvasRef.current
    if (canvas === null) return
    const canvasRect = canvas.getBoundingClientRect()
    if (canvasRect.width === 0 || canvasRect.height === 0) return
    const nextEdges: MeasuredEdge[] = []
    for (const edge of topology.edges) {
      const parentEl = nodeRefs.current.get(edge.parentKey)
      const childEl = nodeRefs.current.get(edge.childKey)
      if (parentEl === undefined || childEl === undefined) continue
      const parentRect = parentEl.getBoundingClientRect()
      const childRect = childEl.getBoundingClientRect()
      if (parentRect.width === 0 || childRect.width === 0) continue
      const x1 = parentRect.left - canvasRect.left + parentRect.width / 2
      const y1 = parentRect.bottom - canvasRect.top
      const x2 = childRect.left - canvasRect.left + childRect.width / 2
      const y2 = childRect.top - canvasRect.top
      const midY = y1 + (y2 - y1) * 0.5
      nextEdges.push({
        ...edge,
        x1,
        y1,
        x2,
        y2,
        path: `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${x1.toFixed(1)} ${midY.toFixed(1)}, ${x2.toFixed(1)} ${midY.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`,
      })
    }
    setMeasuredEdges(nextEdges)
  }, [topology.edges])

  useLayoutEffect(() => {
    measureEdges()
    const canvas = canvasRef.current
    if (canvas === null || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => measureEdges())
    observer.observe(canvas)
    for (const nodeEl of nodeRefs.current.values()) observer.observe(nodeEl)
    return () => observer.disconnect()
  }, [expandedKey, levels, loadingPreviewIds, measureEdges, previews])

  const activeFocusKey = hoveredKey ?? expandedKey
  const lineageSet = useMemo(() => {
    if (activeFocusKey === undefined) return undefined
    const related = new Set<string>([activeFocusKey, parentSessionId])
    const target = topology.nodes.find((node) => node.key === activeFocusKey)
    if (target !== undefined) {
      for (const ancestor of target.ancestors) related.add(ancestor.entry.id)
    }
    if (activeFocusKey === parentSessionId) {
      for (const node of topology.nodes) related.add(node.key)
      return related
    }
    for (const node of topology.nodes) {
      if (node.ancestors.some((ancestor) => ancestor.entry.id === activeFocusKey)) {
        related.add(node.key)
      }
    }
    return related
  }, [activeFocusKey, parentSessionId, topology.nodes])

  const allBranchesCollapsed =
    topology.allBranchIds.length > 0 && topology.allBranchIds.every((id) => collapsedIds.has(id))

  const toggleBranchCollapse = useCallback((id: string): void => {
    setCollapsedIds((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  const toggleAllCollapse = useCallback((): void => {
    if (allBranchesCollapsed) setCollapsedIds(new Set())
    else setCollapsedIds(new Set(topology.allBranchIds))
  }, [allBranchesCollapsed, topology.allBranchIds])

  const toggleNodeDetail = useCallback(
    (event: MouseEvent, key: string, childEntry?: SubagentView): void => {
      // Double-click navigates directly; ignore the second click so the card does not flicker.
      if (event.detail >= 2) return
      const next = expandedKey === key ? undefined : key
      setExpandedKey(next)
      if (
        next !== undefined &&
        childEntry !== undefined &&
        childEntry.mode !== 'external' &&
        !previews.has(childEntry.id)
      ) {
        readPreview(childEntry.id)
      }
    },
    [expandedKey, previews, readPreview],
  )

  const setNodeRef = useCallback(
    (key: string) =>
      (element: HTMLDivElement | null): void => {
        if (element === null) nodeRefs.current.delete(key)
        else nodeRefs.current.set(key, element)
      },
    [],
  )

  const leadTitle = props.parentTitle.trim() || t('subagents.rootLead')
  const leadDigest = useMemo(() => digestTimelinePreview(timelineNodes), [timelineNodes])

  const renderDetailRows = (options: {
    readonly modelLabel?: string
    readonly turns?: number
    readonly steps?: number
    readonly tokens?: number
    readonly cacheHitPercent?: number
    readonly context?: ReturnType<typeof projectionContextDetail>
    readonly bill?: MeterBill
    readonly digest?: ReturnType<typeof digestTimelinePreview>
    readonly loading?: boolean
    readonly directChildCount: number
    readonly descendantTotal: number
    readonly openAction?: () => void
  }): ReactElement => {
    const {
      modelLabel,
      turns,
      steps,
      tokens,
      cacheHitPercent,
      context,
      bill,
      digest,
      loading,
      directChildCount,
      descendantTotal,
      openAction,
    } = options
    const tokenSummary =
      tokens === undefined
        ? undefined
        : cacheHitPercent === undefined
          ? formatSubagentTokens(tokens)
          : t('subagents.topology.tokensWithCache', {
              tokens: formatSubagentTokens(tokens),
              cache: cacheHitPercent,
            })
    const costSummary =
      bill === undefined
        ? undefined
        : bill.agentCost !== undefined && bill.agentCost > 0
          ? t('subagents.topology.costWithAgents', {
              own: money(ownBillCost(bill), bill.currency, bill.decimals, locale),
              total: money(bill.cost, bill.currency, bill.decimals, locale),
            })
          : money(ownBillCost(bill), bill.currency, bill.decimals, locale)
    const turnsStepsSummary =
      turns !== undefined && steps !== undefined
        ? t('subagents.topology.turnsSteps', { turns, steps })
        : steps !== undefined
          ? t('subagents.topology.steps', { count: steps })
          : undefined
    const contextSummary =
      context === undefined
        ? undefined
        : `${formatSubagentTokens(context.pressureTokens)} / ${formatSubagentTokens(context.contextWindow)} (${formatContextPercent(context.percent)})`

    return (
      <div className="dsh-team-node__detail">
        <dl className="dsh-team-node__facts">
          {modelLabel === undefined ? null : (
            <div className="dsh-team-node__fact">
              <dt>{t('subagents.topology.detailModel')}</dt>
              <dd>{modelLabel}</dd>
            </div>
          )}
          {turnsStepsSummary === undefined ? null : (
            <div className="dsh-team-node__fact">
              <dt>{t('subagents.topology.detailExecution')}</dt>
              <dd>{turnsStepsSummary}</dd>
            </div>
          )}
          {tokenSummary === undefined ? null : (
            <div className="dsh-team-node__fact">
              <dt>{t('subagents.topology.detailUsage')}</dt>
              <dd>{tokenSummary}</dd>
            </div>
          )}
          {costSummary === undefined ? null : (
            <div className="dsh-team-node__fact">
              <dt>{t('subagents.topology.detailCost')}</dt>
              <dd>{costSummary}</dd>
            </div>
          )}
          {contextSummary === undefined ? null : (
            <div className="dsh-team-node__fact">
              <dt>{t('subagents.topology.detailContext')}</dt>
              <dd>{contextSummary}</dd>
            </div>
          )}
          {directChildCount > 0 ? (
            <div className="dsh-team-node__fact">
              <dt>{t('subagents.topology.detailChildren')}</dt>
              <dd>
                {descendantTotal > directChildCount
                  ? t('subagents.topology.childrenNested', {
                      direct: directChildCount,
                      total: descendantTotal,
                    })
                  : t('subagents.topology.childrenDirect', { count: directChildCount })}
              </dd>
            </div>
          ) : null}
          {digest !== undefined && digest.toolCount > 0 ? (
            <div className="dsh-team-node__fact">
              <dt>{t('subagents.topology.detailTools')}</dt>
              <dd>
                {digest.latestTool === undefined
                  ? t('subagents.topology.toolCalls', { count: digest.toolCount })
                  : t('subagents.topology.toolCallsLatest', {
                      count: digest.toolCount,
                      tool: digest.latestTool,
                    })}
              </dd>
            </div>
          ) : null}
        </dl>

        {loading === true ? (
          <div className="dsh-team-node__loading">{t('subagents.loading')}</div>
        ) : (
          <>
            {digest?.prompt === undefined ? null : (
              <div className="dsh-team-node__snippet">
                <span className="dsh-team-node__snippet-label">{t('subagents.topology.detailTask')}</span>
                <p>{digest.prompt}</p>
              </div>
            )}
            {digest?.reply === undefined ? null : (
              <div className="dsh-team-node__snippet">
                <span className="dsh-team-node__snippet-label">{t('subagents.topology.detailLatest')}</span>
                <p>{digest.reply}</p>
              </div>
            )}
          </>
        )}

        {openAction === undefined ? null : (
          <div className="dsh-team-node__detail-actions">
            <span className="dsh-team-node__dblclick-hint">{t('subagents.topology.doubleClickHint')}</span>
            <button type="button" className="dsh-team-node__enter-btn" onClick={openAction}>
              <span>{t('subagents.topology.openChat')}</span>
              <Icon name="chevron-right" />
            </button>
          </div>
        )}
      </div>
    )
  }

  return (
    <section
      id={props.panelId}
      role="tabpanel"
      aria-labelledby={props.panelLabelledBy}
      aria-label={t('subagents.topology.aria')}
      className="dsh-team-topology"
    >
      <header className="dsh-team-topology__header">
        <div className="dsh-team-topology__summary">
          <span className="dsh-team-topology__pill">
            <Icon name="agent-team" />
            <span>{t('subagents.topology.agentCount', { count: stats.totalAgents })}</span>
          </span>
          <span className="dsh-team-topology__pill" data-running={stats.running > 0 ? 'true' : undefined}>
            <span
              className="dsh-subagent-tree__status-dot"
              data-state={stats.running > 0 ? 'ongoing' : 'done'}
              aria-hidden="true"
            />
            <span>
              {stats.running > 0
                ? t('subagents.count.running', { count: stats.running })
                : t('subagents.activity.inactive')}
            </span>
          </span>
          {stats.totalDurationMs === undefined ? null : (
            <span className="dsh-team-topology__meta" title={t('subagents.topology.totalDuration')}>
              {formatSubagentDuration(stats.totalDurationMs, t)}
            </span>
          )}
          {stats.totalTokens === undefined ? null : (
            <span className="dsh-team-topology__meta" title={t('subagents.topology.totalTokens')}>
              {t('subagents.tokens', { count: formatSubagentTokens(stats.totalTokens) })}
            </span>
          )}
          {stats.totalCost === undefined ? null : (
            <span
              className="dsh-team-topology__meta dsh-team-topology__meta--cost"
              title={t('subagents.topology.totalCost')}
            >
              {money(stats.totalCost.amount, stats.totalCost.currency, stats.totalCost.decimals, locale)}
            </span>
          )}
        </div>
        <div className="dsh-team-topology__actions">
          {topology.allBranchIds.length > 0 ? (
            <button type="button" className="dsh-team-topology__text-btn" onClick={toggleAllCollapse}>
              {allBranchesCollapsed ? t('subagents.expandAll') : t('subagents.collapseAll')}
            </button>
          ) : null}
          <button
            type="button"
            className="dsh-icon-button dsh-team-topology__refresh"
            aria-label={t('subagents.topology.refresh')}
            title={t('subagents.topology.refresh')}
            disabled={refreshing}
            onClick={() => setRefreshTick((value) => value + 1)}
          >
            <Icon name="refresh" />
          </button>
        </div>
      </header>

      <div className="dsh-team-topology__viewport">
        <div ref={canvasRef} className="dsh-team-topology__canvas">
          {measuredEdges.length > 0 ? (
            <svg className="dsh-team-topology__edges" aria-hidden="true">
              {measuredEdges.map((edge) => {
                const state =
                  lineageSet !== undefined
                    ? lineageSet.has(edge.parentKey) && lineageSet.has(edge.childKey)
                      ? 'active'
                      : 'dimmed'
                    : edge.running
                      ? 'running'
                      : 'idle'
                return (
                  <g key={edge.id} className="dsh-team-topology__edge" data-state={state}>
                    <path d={edge.path} fill="none" />
                    <circle cx={edge.x1} cy={edge.y1} r="2.5" />
                    <circle cx={edge.x2} cy={edge.y2} r="2.5" />
                  </g>
                )
              })}
            </svg>
          ) : null}

          <div className="dsh-team-topology__levels">
            {levels.map(([level, levelNodes]) => (
              <div key={level} className="dsh-team-topology__level" data-level={level}>
                {levelNodes.map((node) => {
                  const lineageState =
                    lineageSet === undefined ? undefined : lineageSet.has(node.key) ? 'related' : 'dimmed'
                  const isExpanded = expandedKey === node.key

                  if (node.isRoot) {
                    const summary = summariesById.get(parentSessionId)
                    const merged = mergeSessionProjection(summary, projections[parentSessionId])
                    const durationMs = projectionDurationMs(
                      merged,
                      props.parentRunning ? 'running' : 'inactive',
                      now,
                    )
                    const { turns, steps } = projectionTurnsAndSteps(merged)
                    const tokens = projectionTokenTotal(merged)
                    const cacheHitPercent = projectionCacheHitPercent(merged)
                    const context = projectionContextDetail(merged, models)
                    const modelLabel = projectionModelLabel(
                      merged,
                      models,
                      props.parentModelLabel ?? summary?.modelLabel,
                    )
                    const rootBill = bills.get(parentSessionId)
                    const rootCostText =
                      rootBill === undefined
                        ? undefined
                        : money(ownBillCost(rootBill), rootBill.currency, rootBill.decimals, locale)
                    const compactDuration =
                      durationMs === undefined ? undefined : formatCompactDuration(durationMs)
                    const metricParts = [
                      compactDuration,
                      steps === undefined ? undefined : t('subagents.topology.steps', { count: steps }),
                      tokens === undefined ? undefined : formatSubagentTokens(tokens),
                      rootCostText,
                    ].filter((part): part is string => part !== undefined)

                    return (
                      <div
                        key={node.key}
                        className="dsh-team-node-wrap"
                        data-expanded={isExpanded ? 'true' : undefined}
                      >
                        <div
                          ref={setNodeRef(node.key)}
                          className="dsh-team-node dsh-team-node--lead"
                          data-running={props.parentRunning ? 'true' : undefined}
                          data-lineage={lineageState}
                          data-expanded={isExpanded ? 'true' : undefined}
                          onMouseEnter={() => setHoveredKey(node.key)}
                          onMouseLeave={() =>
                            setHoveredKey((current) => (current === node.key ? undefined : current))
                          }
                        >
                          <button
                            type="button"
                            className="dsh-team-node__trigger"
                            aria-expanded={isExpanded}
                            aria-label={`${leadTitle} · ${t('subagents.topology.leadTag')}`}
                            onClick={(event) => toggleNodeDetail(event, node.key)}
                          >
                            <div className="dsh-team-node__head">
                              <span className="dsh-team-node__avatar dsh-team-node__avatar--lead">
                                {t('subagents.topology.leadShort')}
                              </span>
                              <span
                                className="dsh-subagent-tree__status-dot"
                                data-state={props.parentRunning ? 'ongoing' : 'done'}
                                aria-hidden="true"
                              />
                              <strong className="dsh-team-node__title" title={leadTitle}>
                                {leadTitle}
                              </strong>
                              <span className="dsh-team-node__badge dsh-team-node__badge--lead">
                                {t('subagents.topology.leadTag')}
                              </span>
                            </div>
                            {metricParts.length > 0 || context !== undefined ? (
                              <div className="dsh-team-node__foot">
                                <span className="dsh-team-node__metrics">{metricParts.join(' · ')}</span>
                                {context === undefined ? null : (
                                  <span
                                    className="dsh-team-node__context"
                                    data-level={
                                      context.percent >= 90
                                        ? 'high'
                                        : context.percent >= 75
                                          ? 'warn'
                                          : 'normal'
                                    }
                                  >
                                    {formatContextPercent(context.percent)}
                                  </span>
                                )}
                              </div>
                            ) : null}
                          </button>
                          {isExpanded
                            ? renderDetailRows({
                                ...(modelLabel === undefined ? {} : { modelLabel }),
                                ...(turns === undefined ? {} : { turns }),
                                ...(steps === undefined ? {} : { steps }),
                                ...(tokens === undefined ? {} : { tokens }),
                                ...(cacheHitPercent === undefined ? {} : { cacheHitPercent }),
                                ...(context === undefined ? {} : { context }),
                                ...(rootBill === undefined ? {} : { bill: rootBill }),
                                digest: leadDigest,
                                directChildCount: node.directChildCount,
                                descendantTotal: node.descendantTotal,
                              })
                            : null}
                        </div>
                      </div>
                    )
                  }

                  const entry = node.entry
                  if (entry === undefined || entry.kind === 'diagnostic') {
                    const reason = entry === undefined ? '' : t(`subagents.diagnostic.${entry.reason}`)
                    return (
                      <div key={node.key} className="dsh-team-node-wrap">
                        <div
                          ref={setNodeRef(node.key)}
                          className="dsh-team-node dsh-team-node--disabled"
                          data-state="error"
                          data-lineage={lineageState}
                          title={reason}
                        >
                          <div className="dsh-team-node__head">
                            <span className="dsh-team-node__avatar dsh-team-node__avatar--error">!</span>
                            <span
                              className="dsh-subagent-tree__status-dot"
                              data-state="error"
                              aria-hidden="true"
                            />
                            <strong className="dsh-team-node__title">{node.id}</strong>
                          </div>
                          <div className="dsh-team-node__subtitle">{reason}</div>
                        </div>
                      </div>
                    )
                  }

                  const running = isSubagentRunning(entry)
                  const external = entry.mode === 'external'
                  const clickable = !external
                  const summary = summariesById.get(entry.id)
                  const preview = previews.get(entry.id)
                  const merged = mergeSessionProjection(summary, projections[entry.id], preview?.projection)
                  const memberName = teamMemberNames.get(entry.id)
                  const rawLabel = entry.label?.trim() || undefined
                  const primaryName = memberName ?? rawLabel ?? entry.id
                  // Only show subtitle when a distinct team member name separates identity from task label.
                  const subtitle =
                    memberName !== undefined && rawLabel !== undefined && rawLabel !== memberName
                      ? rawLabel
                      : undefined

                  const modeLabel = external
                    ? t('subagents.mode.external')
                    : entry.mode === 'continuable'
                      ? t('subagents.mode.continuable')
                      : t('subagents.mode.oneShot')
                  const durationMs = projectionDurationMs(merged, entry.activity, now)
                  const { turns, steps } = projectionTurnsAndSteps(merged)
                  const tokens = projectionTokenTotal(merged)
                  const cacheHitPercent = projectionCacheHitPercent(merged)
                  const context = projectionContextDetail(merged, models)
                  const modelLabel = projectionModelLabel(merged, models, summary?.modelLabel)
                  const childBill = bills.get(entry.id)
                  const childCostText =
                    childBill === undefined
                      ? undefined
                      : money(ownBillCost(childBill), childBill.currency, childBill.decimals, locale)
                  const durationCompact =
                    durationMs === undefined ? undefined : formatCompactDuration(durationMs)
                  const durationFull =
                    durationMs === undefined ? undefined : formatSubagentDuration(durationMs, t)
                  const metricParts = [
                    durationCompact,
                    steps === undefined ? undefined : t('subagents.topology.steps', { count: steps }),
                    tokens === undefined ? undefined : formatSubagentTokens(tokens),
                    childCostText,
                  ].filter((part): part is string => part !== undefined)

                  const ariaLabel = [
                    primaryName,
                    subtitle,
                    modeLabel,
                    running ? t('subagents.activity.running') : t('subagents.activity.inactive'),
                    durationFull,
                    steps === undefined ? undefined : t('subagents.topology.steps', { count: steps }),
                    tokens === undefined
                      ? undefined
                      : t('subagents.tokens', { count: formatSubagentTokens(tokens) }),
                  ]
                    .filter(Boolean)
                    .join(' · ')

                  const isCollapsed = collapsedIds.has(entry.id)
                  const openChild = (): void => props.onOpenChild(entry, node.parentAvailable, node.ancestors)

                  const triggerInner = (
                    <>
                      <div className="dsh-team-node__head">
                        <span
                          className="dsh-team-node__avatar"
                          data-state={external ? 'external' : running ? 'running' : 'ready'}
                        >
                          {nodeMonogram(primaryName)}
                        </span>
                        <span
                          className="dsh-subagent-tree__status-dot"
                          data-state={running ? 'ongoing' : 'done'}
                          aria-hidden="true"
                        />
                        <strong className="dsh-team-node__title" title={primaryName}>
                          {primaryName}
                        </strong>
                        <span className="dsh-team-node__badge">{modeLabel}</span>
                      </div>
                      {subtitle === undefined ? null : (
                        <div className="dsh-team-node__subtitle" title={subtitle}>
                          {subtitle}
                        </div>
                      )}
                      <div className="dsh-team-node__foot">
                        <span className="dsh-team-node__metrics">
                          {metricParts.length > 0
                            ? metricParts.join(' · ')
                            : running
                              ? t('subagents.activity.running')
                              : t('subagents.activity.inactive')}
                        </span>
                        <span className="dsh-team-node__foot-right">
                          {context === undefined ? null : (
                            <span
                              className="dsh-team-node__context"
                              data-level={
                                context.percent >= 90 ? 'high' : context.percent >= 75 ? 'warn' : 'normal'
                              }
                            >
                              {formatContextPercent(context.percent)}
                            </span>
                          )}
                          {clickable ? (
                            <span
                              className="dsh-team-node__expand-icon"
                              data-expanded={isExpanded ? 'true' : undefined}
                              aria-hidden="true"
                            >
                              <Icon name="chevron-right" />
                            </span>
                          ) : null}
                        </span>
                      </div>
                    </>
                  )

                  return (
                    <div
                      key={node.key}
                      className="dsh-team-node-wrap"
                      data-has-branch={node.hasBranch ? 'true' : undefined}
                      data-expanded={isExpanded ? 'true' : undefined}
                    >
                      <div
                        ref={setNodeRef(node.key)}
                        className={`dsh-team-node${clickable ? ' dsh-team-node--interactive' : ' dsh-team-node--disabled'}`}
                        data-running={running ? 'true' : undefined}
                        data-lineage={lineageState}
                        data-expanded={isExpanded ? 'true' : undefined}
                        onMouseEnter={() => setHoveredKey(node.key)}
                        onMouseLeave={() =>
                          setHoveredKey((current) => (current === node.key ? undefined : current))
                        }
                      >
                        {clickable ? (
                          <button
                            type="button"
                            className="dsh-team-node__trigger"
                            aria-expanded={isExpanded}
                            aria-label={ariaLabel}
                            title={t('subagents.topology.nodeTooltip', { summary: ariaLabel })}
                            onFocus={() => setHoveredKey(node.key)}
                            onBlur={() =>
                              setHoveredKey((current) => (current === node.key ? undefined : current))
                            }
                            onClick={(event) => toggleNodeDetail(event, node.key, entry)}
                            onDoubleClick={openChild}
                          >
                            {triggerInner}
                          </button>
                        ) : (
                          <div className="dsh-team-node__trigger" aria-label={ariaLabel} title={ariaLabel}>
                            {triggerInner}
                          </div>
                        )}
                        {clickable && isExpanded
                          ? renderDetailRows({
                              ...(modelLabel === undefined ? {} : { modelLabel }),
                              ...(turns === undefined ? {} : { turns }),
                              ...(steps === undefined ? {} : { steps }),
                              ...(tokens === undefined ? {} : { tokens }),
                              ...(cacheHitPercent === undefined ? {} : { cacheHitPercent }),
                              ...(context === undefined ? {} : { context }),
                              ...(childBill === undefined ? {} : { bill: childBill }),
                              ...(preview === undefined
                                ? {}
                                : { digest: digestTimelinePreview(preview.nodes) }),
                              loading: loadingPreviewIds.has(entry.id) && preview === undefined,
                              directChildCount: node.directChildCount,
                              descendantTotal: node.descendantTotal,
                              openAction: openChild,
                            })
                          : null}
                      </div>
                      {node.hasBranch ? (
                        <button
                          type="button"
                          className="dsh-team-node__branch-toggle"
                          data-collapsed={isCollapsed ? 'true' : undefined}
                          data-running={node.descendantRunning > 0 ? 'true' : undefined}
                          aria-expanded={!isCollapsed}
                          aria-label={
                            isCollapsed
                              ? t('subagents.branch.expand', { label: primaryName })
                              : t('subagents.branch.collapse', { label: primaryName })
                          }
                          title={
                            isCollapsed
                              ? t('subagents.branch.expand', { label: primaryName })
                              : t('subagents.branch.collapse', { label: primaryName })
                          }
                          onClick={() => toggleBranchCollapse(entry.id)}
                        >
                          <Icon name="chevron-right" />
                          <span>
                            {isCollapsed ? `+${node.descendantTotal}` : String(node.directChildCount)}
                          </span>
                        </button>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  )
})
