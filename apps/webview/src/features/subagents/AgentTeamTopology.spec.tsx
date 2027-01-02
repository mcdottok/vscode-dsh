// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  MeterBill,
  ModelDescriptor,
  SessionProjectionValues,
  SessionSummary,
  SubagentCatalog,
  SubagentView,
} from '@dsh-vscode/domain'
import type { TimelineNode } from '@dsh-vscode/timeline'
import { AgentTeamTopology } from './AgentTeamTopology.js'

function child(overrides: Partial<SubagentView> & { readonly id: string }): SubagentView {
  return {
    kind: 'child',
    parentSessionId: 'root',
    mode: 'continuable',
    activity: 'inactive',
    hasChildren: false,
    ...overrides,
  }
}

function catalog(entries: SubagentCatalog['entries'], parentAvailable = true): SubagentCatalog {
  return { entries, parentAvailable }
}

describe('AgentTeamTopology view', () => {
  afterEach(() => cleanup())

  it('expands details on single-click, navigates on double-click or open button, and highlights lineage', async () => {
    const first = child({ id: 'c1', label: '第1层智能体', activity: 'running', hasChildren: true })
    const sibling = child({ id: 'c2', label: '第1层智能体', mode: 'one-shot' })
    const nested = child({ id: 'g1', parentSessionId: 'c1', label: '第2层智能体' })

    const summaries: readonly SessionSummary[] = [
      {
        id: 'c1',
        workspaceId: 'w1',
        title: 'vscode-dsh',
        origin: 'subagent',
        parentSessionId: 'root',
        blank: false,
        status: 'running',
        createdAt: '',
        updatedAt: '',
        projection: {
          asOfSequence: 1,
          values: {
            tokenUsage: {
              uncachedInputTokens: 1000,
              cacheReadTokens: 800,
              cacheWriteTokens: 0,
              outputTokens: 200,
            },
            subagentTiming: { settledMs: 45_000 },
            sessionStats: {
              turns: 1,
              steps: 8,
              llmMs: 30_000,
              toolMs: 15_000,
              ttftMs: 500,
              ttftSteps: 1,
              decodeMs: 2_000,
              decodeTokens: 200,
            },
            contextPressure: { pressureTokens: 2000, contextWindow: 100_000 },
            modelSelection: {
              lastUsed: { provider: 'ds', model: 'v4-flash', reasoningEffort: 'high' },
            },
          },
        },
      },
      {
        id: 'g1',
        workspaceId: 'w1',
        title: 'vscode-dsh',
        origin: 'subagent',
        parentSessionId: 'c1',
        blank: false,
        status: 'completed',
        createdAt: '',
        updatedAt: '',
        projection: {
          asOfSequence: 2,
          values: {
            tokenUsage: { inputTokens: 500, outputTokens: 500 },
            subagentTiming: { settledMs: 600 },
          },
        },
      },
    ]

    const projections: Readonly<Record<string, SessionProjectionValues>> = {
      root: {
        tokenUsage: { inputTokens: 6000, outputTokens: 1000 },
        sessionStats: {
          turns: 2,
          steps: 14,
          llmMs: 400,
          toolMs: 100,
          ttftMs: 100,
          ttftSteps: 1,
          decodeMs: 200,
          decodeTokens: 1000,
        },
        contextPressure: { pressureTokens: 3100, contextWindow: 100_000 },
      },
    }

    const models: readonly ModelDescriptor[] = [
      {
        id: 'v4-flash',
        providerId: 'ds',
        label: 'DeepSeek-V4.1-Flash',
        contextWindow: 128_000,
        supportsReasoning: true,
        reasoningLevels: [{ id: 'high', label: 'High' }],
      },
    ]

    const timelineNodes: readonly TimelineNode[] = [
      {
        kind: 'team',
        id: 'team:member:t1:c1',
        activity: {
          kind: 'member',
          id: 'team:member:t1:c1',
          teamId: 't1',
          memberId: 'c1',
          name: 'layer1',
          phase: 'active',
        },
      },
    ]

    const onLoadChildren = vi.fn((id: string) =>
      Promise.resolve(id === 'c1' ? catalog([nested]) : catalog([first, sibling])),
    )
    const onLoadPreview = vi.fn((id: string) =>
      Promise.resolve(
        id === 'g1'
          ? {
              nodes: [
                {
                  kind: 'user-message' as const,
                  id: 'u1',
                  markdown: 'Inspect nested depth connectivity',
                },
                {
                  kind: 'tool' as const,
                  id: 't1',
                  tool: {
                    id: 't1',
                    name: 'read_file',
                    category: 'file' as const,
                    title: 'Read file',
                    status: 'completed' as const,
                    metadata: {},
                  },
                },
                {
                  kind: 'assistant-message' as const,
                  id: 'a1',
                  markdown: 'Depth check passed cleanly.',
                  streaming: false,
                },
              ],
            }
          : undefined,
      ),
    )
    const onOpenChild = vi.fn()

    render(
      <AgentTeamTopology
        panelId="team-panel"
        panelLabelledBy="team-tab"
        parentSessionId="root"
        parentTitle="Root Mission"
        parentRunning={false}
        catalog={catalog([first, sibling])}
        summaries={summaries}
        projections={projections}
        timelineNodes={timelineNodes}
        models={models}
        onLoadChildren={onLoadChildren}
        onLoadPreview={onLoadPreview}
        onOpenChild={onOpenChild}
      />,
    )

    expect(screen.getByText('Root Mission')).toBeDefined()
    expect(screen.getByText('3.1%')).toBeDefined()
    // Sub-second duration formats as <1s instead of 0s
    expect(screen.getByText(/<1s · 14 steps/u)).toBeDefined()

    const nestedNode = await screen.findByRole('button', { name: /^第2层智能体 ·/u })
    const layer1Node = screen.getByRole('button', { name: /^layer1 · 第1层智能体 ·/u })
    const siblingNode = screen.getByRole('button', { name: /^第1层智能体 ·/u })

    // Workspace-name summary titles must not pollute cards as subtitles
    expect(screen.queryByText('vscode-dsh')).toBeNull()
    // CJK + digit monogram keeps the digit
    expect(screen.getByText('第2')).toBeDefined()

    // Single-click expands details without opening child chat
    fireEvent.click(nestedNode)
    expect(onOpenChild).not.toHaveBeenCalled()
    expect(onLoadPreview).toHaveBeenCalledWith('g1')
    expect(await screen.findByText('Inspect nested depth connectivity')).toBeDefined()
    expect(screen.getByText('Depth check passed cleanly.')).toBeDefined()
    expect(screen.getByText('1 · latest Read file')).toBeDefined()

    // Clicking the Open chat button inside details opens the child
    fireEvent.click(screen.getByRole('button', { name: 'Open chat' }))
    expect(onOpenChild).toHaveBeenCalledWith(nested, true, [{ entry: first, parentAvailable: true }])
    onOpenChild.mockClear()

    // Single-click on layer1 shows model + cache hit breakdown and dims unrelated siblings
    fireEvent.click(layer1Node)
    expect(screen.getByText('DeepSeek-V4.1-Flash · High')).toBeDefined()
    expect(screen.getByText('2K (44% cache)')).toBeDefined()
    expect(siblingNode.closest('.dsh-team-node')?.getAttribute('data-lineage')).toBe('dimmed')

    // Double-click navigates directly
    fireEvent.doubleClick(nestedNode)
    expect(onOpenChild).toHaveBeenCalledWith(nested, true, [{ entry: first, parentAvailable: true }])

    // Collapsing a branch hides descendants and shows +count
    fireEvent.click(screen.getByRole('button', { name: 'Collapse layer1' }))
    expect(screen.queryByRole('button', { name: /^第2层智能体 ·/u })).toBeNull()
    expect(screen.getByRole('button', { name: 'Expand layer1' }).textContent).toContain('+1')

    // Expand all restores it
    fireEvent.click(screen.getByRole('button', { name: 'Expand all' }))
    expect(await screen.findByRole('button', { name: /^第2层智能体 ·/u })).toBeDefined()
  })

  it('keeps external and diagnostic entries non-interactive and supports refresh', async () => {
    const external = child({ id: 'ext-1', label: 'External Runner', mode: 'external' })
    const diagnostic = {
      kind: 'diagnostic' as const,
      id: 'lost-1',
      parentSessionId: 'root',
      reason: 'unavailable' as const,
    }
    const onLoadChildren = vi.fn().mockResolvedValue(catalog([external, diagnostic]))
    const onOpenChild = vi.fn()

    render(
      <AgentTeamTopology
        panelId="team-panel"
        panelLabelledBy="team-tab"
        parentSessionId="root"
        parentTitle="Root Mission"
        parentRunning={false}
        catalog={catalog([external, diagnostic])}
        onLoadChildren={onLoadChildren}
        onOpenChild={onOpenChild}
      />,
    )

    expect(screen.getByText('External Runner')).toBeDefined()
    expect(screen.getByText('lost-1')).toBeDefined()
    expect(screen.queryByRole('button', { name: /External Runner/u })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Refresh team' }))
    await waitFor(() => expect(onLoadChildren).toHaveBeenCalledWith('root'))
    expect(onOpenChild).not.toHaveBeenCalled()
  })

  it('displays per-node own cost and team total from Cost Meter without double counting', async () => {
    const first = child({ id: 'c1', label: 'Layer 1', hasChildren: true })
    const nested = child({ id: 'g1', parentSessionId: 'c1', label: 'Layer 2' })
    const bills: Readonly<Record<string, MeterBill>> = {
      root: { currency: 'CNY', decimals: 3, cost: 0.1, agentCost: 0.06 },
      c1: { currency: 'CNY', decimals: 3, cost: 0.06, agentCost: 0.02 },
      g1: { currency: 'CNY', decimals: 3, cost: 0.02 },
    }
    const readCostBill = vi.fn((id: string) => Promise.resolve(bills[id] ?? null))

    render(
      <AgentTeamTopology
        panelId="team-panel"
        panelLabelledBy="team-tab"
        parentSessionId="root"
        parentTitle="Root Mission"
        parentRunning={false}
        catalog={catalog([first])}
        onLoadChildren={(id) => Promise.resolve(id === 'c1' ? catalog([nested]) : catalog([first]))}
        readCostBill={readCostBill}
        onOpenChild={vi.fn()}
      />,
    )

    // Header total should be ¥0.1 (root own 0.04 + c1 own 0.04 + g1 own 0.02)
    expect(await screen.findByText('¥0.1')).toBeDefined()
    // Layer 2 own cost is ¥0.02
    expect(await screen.findByText('¥0.02')).toBeDefined()

    // Expanding Layer 1 shows own cost + inclusive total
    const layer1Button = screen.getByRole('button', { name: /^Layer 1 ·/u })
    fireEvent.click(layer1Button)
    expect(screen.getByText('¥0.04 (¥0.06 incl. subagents)')).toBeDefined()
  })

  it('stops querying child bills when Cost Meter is unavailable on the root session', async () => {
    const first = child({ id: 'c1', label: 'Layer 1' })
    const readCostBill = vi.fn().mockResolvedValue(null)

    render(
      <AgentTeamTopology
        panelId="team-panel"
        panelLabelledBy="team-tab"
        parentSessionId="root"
        parentTitle="Root Mission"
        parentRunning={false}
        catalog={catalog([first])}
        onLoadChildren={vi.fn().mockResolvedValue(catalog([first]))}
        readCostBill={readCostBill}
        onOpenChild={vi.fn()}
      />,
    )

    await waitFor(() => expect(readCostBill).toHaveBeenCalledWith('root'))
    expect(readCostBill).toHaveBeenCalledTimes(1)
  })
})
