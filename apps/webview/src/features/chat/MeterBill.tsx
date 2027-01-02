import {
  createContext,
  memo,
  useContext,
  useMemo,
  useRef,
  useState,
  useEffect,
  type ReactElement,
  type ReactNode,
} from 'react'
import type { MeterBill, MeterQuery } from '@dsh-vscode/domain'
import { featureResponsePayloadSchema, type FeatureRequest } from '@dsh-vscode/webview-protocol'
import { requestId } from '../../app/store/ids.js'
import { useI18n } from '../../i18n.js'
import { money } from '../meter-money.js'
import type { StatisticsRow } from './StatsDetails.js'
import { StatsPopover } from './StatsPopover.js'

type Reader = (query: Omit<MeterQuery, 'sessionId'>) => Promise<MeterBill | null>
interface SessionReader {
  readonly read: Reader
  readonly peek: () => MeterBill | null | undefined
}
const MeterContext = createContext<SessionReader | undefined>(undefined)

// The provider outlives the session-keyed stats line. Never cache turn or trajectory details.
function createSessionCache() {
  const recent = new Map<string, { at: number; bill: MeterBill | null }>()
  const pending = new Map<string, Promise<MeterBill | null>>()
  return (sessionId: string, fetchBill: Reader): SessionReader => ({
    peek() {
      const entry = recent.get(sessionId)
      return entry && Date.now() - entry.at < 60000 ? entry.bill : undefined
    },
    read(query) {
      if (query.turn || query.breakdown) return fetchBill(query)
      const current = pending.get(sessionId)
      if (current) return current
      const next = fetchBill(query).then((bill) => {
        pending.delete(sessionId)
        recent.delete(sessionId)
        recent.set(sessionId, { bill, at: Date.now() })
        if (recent.size > 32) recent.delete(recent.keys().next().value!)
        return bill
      })
      pending.set(sessionId, next)
      return next
    },
  })
}

export async function fetchSessionMeterBill(
  request: (input: FeatureRequest) => Promise<unknown>,
  sessionId: string,
  query: Omit<MeterQuery, 'sessionId'> = {},
): Promise<MeterBill | null> {
  try {
    const result = featureResponsePayloadSchema.safeParse(
      await request({
        type: 'plugin.costMeter.bill',
        requestId: requestId(),
        payload: { sessionId, ...query },
      }),
    )
    return result.success && result.data.kind === 'plugin.costMeter.bill' ? result.data.bill : null
  } catch {
    return null
  }
}

export function MeterProvider({
  scope,
  sessionId,
  request,
  children,
}: {
  scope: string | undefined
  sessionId: string | undefined
  request: (input: FeatureRequest) => Promise<unknown>
  children: ReactNode
}): ReactElement {
  const cache = useMemo(() => (scope ? createSessionCache() : undefined), [scope])
  const read = useMemo<SessionReader | undefined>(() => {
    if (!cache || !sessionId) return undefined
    return cache(sessionId, (query) => fetchSessionMeterBill(request, sessionId, query))
  }, [cache, sessionId, request])
  return <MeterContext.Provider value={read}>{children}</MeterContext.Provider>
}

function useBill(
  enabled: boolean,
  revision: string,
  {
    startSeq,
    endSeq,
    breakdown = false,
  }: { startSeq?: number | undefined; endSeq?: number | undefined; breakdown?: boolean } = {},
): MeterBill | null | undefined {
  const source = useContext(MeterContext)
  const read = source?.read
  const previous = useRef<Reader | undefined>(undefined)
  const summary = startSeq === undefined && !breakdown
  const [saved, setSaved] = useState<{
    read: Reader
    revision: string
    startSeq: number | undefined
    endSeq: number | undefined
    bill: MeterBill | null
  }>()
  useEffect(() => {
    if (!enabled || !read) return
    let active = true
    const load = (): void => {
      void read(
        startSeq !== undefined && endSeq !== undefined
          ? { turn: { startSeq, endSeq } }
          : breakdown
            ? { breakdown: true }
            : {},
      ).then((bill) => {
        if (active) setSaved({ read, startSeq, endSeq, bill, revision })
      })
    }
    // Load immediately on a switch. Only debounce counter updates within the same session.
    const timer = summary && previous.current === read ? window.setTimeout(load, 300) : undefined
    previous.current = read
    if (timer === undefined) load()
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [enabled, read, startSeq, endSeq, revision, breakdown, summary])
  if (!source) return null
  return enabled &&
    saved &&
    saved.read === read &&
    (!breakdown || saved.revision === revision) &&
    saved.startSeq === startSeq &&
    saved.endSeq === endSeq
    ? saved.bill
    : summary
      ? source.peek()
      : undefined
}

export function useTurnCostRows(open: boolean, startSeq?: number, endSeq?: number): StatisticsRow[] {
  const bill = useBill(open && startSeq !== undefined && endSeq !== undefined && endSeq > startSeq, '', {
    startSeq,
    endSeq,
  })
  const { t, locale } = useI18n()
  if (!bill) return []
  return [{ label: t('meter.turn'), value: '≈ ' + money(bill.cost, bill.currency, bill.decimals, locale) }]
}

export const SessionCost = memo(function SessionCost({
  revision,
  open,
  onOpenChange,
}: {
  revision: string
  open: boolean
  onOpenChange: (open: boolean) => void
}): ReactElement | null {
  const { t, locale } = useI18n()
  const bill = useBill(true, revision)
  const detail = useBill(open && !!bill, revision, { breakdown: true })
  if (bill === undefined)
    return (
      <StatsPopover
        sessionCost
        label={t('meter.session', { amount: '—' })}
        compactLabel="—"
        title={t('meter.details')}
        summary={undefined}
        icon="chart"
        rows={[]}
        open={false}
        onOpenChange={onOpenChange}
      />
    )
  if (!bill) return null
  const format = (value: number): string => money(value, bill.currency, bill.decimals, locale)
  const amount = format(bill.cost)
  const rows: StatisticsRow[] = []
  if (bill.agentCost !== undefined) {
    rows.push(
      { label: t('meter.own'), value: format(bill.cost - bill.agentCost) },
      { label: t('meter.agents'), value: format(bill.agentCost) },
    )
  }
  if (detail?.operations?.length && detail.cost > 0) {
    const estimate = (value: number): string => money(value, detail.currency, detail.decimals, locale)
    const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 })
    const steps = detail.operations.reduce((sum, item) => sum + item.steps, 0)
    rows.push(
      { label: t('meter.estimate'), value: estimate(detail.cost) },
      { label: t('meter.average', { count: steps }), value: estimate(detail.cost / steps) },
    )
    const items = detail.operations
    // Keep the popover compact even when a session uses many tool categories.
    const add = (kind: string, count: number, cost: number): void => {
      rows.push({
        label: t('meter.category', { name: t(`meter.operation.${kind}`), count }),
        value: estimate(cost) + ' · ' + percent.format(cost / detail.cost),
      })
    }
    const visible = items.length > 6 ? items.filter((item) => item.kind !== 'other').slice(0, 5) : items
    for (const item of visible) add(item.kind, item.steps, item.cost)
    if (visible.length < items.length) {
      const rest = items.filter((item) => !visible.includes(item))
      add(
        'other',
        rest.reduce((sum, item) => sum + item.steps, 0),
        rest.reduce((sum, item) => sum + item.cost, 0),
      )
    }
  } else {
    rows.push({
      label: t('meter.categories'),
      value: detail === undefined ? t('meter.loading') : t('meter.unavailable'),
    })
  }
  return (
    <StatsPopover
      sessionCost
      label={t('meter.session', { amount })}
      compactLabel={amount}
      title={t('meter.details')}
      summary={amount}
      icon="chart"
      rows={rows}
      open={open}
      onOpenChange={onOpenChange}
    />
  )
})
