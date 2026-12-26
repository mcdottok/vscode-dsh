import { transcriptWindowFixture } from '../view/transcript-window.fixture.js'
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { AgentConfiguration, DshBackend, SessionDetail, WorkspaceSummary } from '@dsh-vscode/domain'
import { AppError } from '@dsh-vscode/domain'
import { BackendService, ModelSettingsUseCases, SessionUseCases } from '@dsh-vscode/application'

const host = vi.hoisted(() => ({ isTrusted: true }))
vi.mock('vscode', () => ({
  workspace: {
    get isTrusted() {
      return host.isTrusted
    },
  },
}))

import {
  createRequestGateway,
  type RequestGateway,
  type RequestGatewayDependencies,
} from './request-handler.js'
import { WebviewSurfaceRegistry } from '../view/webview-surface-registry.js'

const configuration: AgentConfiguration = {
  preset: 'missing',
  toolMode: 'native',
  permissionPreset: 'workspace-write',
  planMode: false,
  model: { providerId: 'local', modelId: 'chosen', reasoningLevel: 'high' },
}
const session: SessionDetail = {
  id: 'session',
  workspaceId: 'workspace',
  title: 'Session',
  blank: true,
  status: 'idle',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  cwd: '/project/private',
  configuration,
}
const workspace: WorkspaceSummary = {
  id: 'workspace',
  name: 'Workspace',
  createdAt: session.createdAt,
  updatedAt: session.updatedAt,
  sessionCount: 1,
}

function harness(teamDefault = false): {
  readonly update: Mock<DshBackend['settings']['update']>
  readonly gateway: RequestGateway
  readonly sent: unknown[]
  readonly list: Mock<DshBackend['presets']['list']>
  readonly create: Mock<DshBackend['sessions']['create']>
  readonly setConfiguration: Mock<DshBackend['sessions']['setConfiguration']>
  readonly setAgentTeamMode: Mock<NonNullable<DshBackend['sessions']['setAgentTeamMode']>>
  readonly publish: Mock<NonNullable<DshBackend['events']['publish']>>
  readonly guard: Mock<RequestGatewayDependencies['requireCurrentWorkspaceSession']>
} {
  const list = vi.fn<DshBackend['presets']['list']>().mockResolvedValue({
    presets: [{ id: 'deployed-default', trust: 'system', isDefault: true }],
    authorable: false,
  })
  const create = vi.fn<DshBackend['sessions']['create']>().mockResolvedValue(session)
  const setConfiguration = vi.fn<DshBackend['sessions']['setConfiguration']>().mockResolvedValue(undefined)
  const setAgentTeamMode = vi
    .fn<NonNullable<DshBackend['sessions']['setAgentTeamMode']>>()
    .mockResolvedValue({ enabled: false, sequence: 11 })
  const publish = vi.fn<NonNullable<DshBackend['events']['publish']>>()
  const guard = vi
    .fn<RequestGatewayDependencies['requireCurrentWorkspaceSession']>()
    .mockResolvedValue(session)
  const update = vi.fn<DshBackend['settings']['update']>().mockResolvedValue(undefined)
  const service = new BackendService()
  service.attach(
    {
      events: { subscribe: () => () => undefined, publish },
      presets: { list },
      connection: {
        capabilities: {
          compatibilityMode: 'exact',
          features: new Set(teamDefault ? ['agent-team-default'] : []),
        },
      },
      settings: {
        update,
        readSnapshot: () =>
          Promise.resolve({
            schema: {
              writable: true,
              fields: [{ path: 'agent-team.defaultEnabled', type: 'boolean' }],
              namespaces: [{ ns: 'agent-team', revision: 9 }],
            },
            values: {},
          }),
      },
      sessions: { create, setConfiguration, setAgentTeamMode },
    } as unknown as DshBackend,
    () => undefined,
  )
  const sent: unknown[] = []
  const gateway = createRequestGateway({
    postTo: () => Promise.resolve(true),
    postEvent: () => Promise.resolve(true),
    postEventTo: () => Promise.resolve(true),
    surfaces: new WebviewSurfaceRegistry(),
    transcript: transcriptWindowFixture(),
    backendService: service,
    modelUseCases: new ModelSettingsUseCases(service),
    sessionUseCases: new SessionUseCases(service),
    ensureCurrentWorkspace: () => Promise.resolve(workspace),
    requireCurrentWorkspaceSession: guard,
    currentWorkspaceFolders: () => [{ uri: { fsPath: '/project' }, name: 'project', index: 0 }],
    workspaceFolderIdForSession: () => 'folder',
    post: (message: unknown) => {
      sent.push(message)
      return Promise.resolve(true)
    },
    diagnostics: { log: () => {} },
    context: { extensionUri: { fsPath: '/extension' }, subscriptions: [] },
  } as unknown as RequestGatewayDependencies)
  return { update, gateway, sent, list, create, setConfiguration, setAgentTeamMode, publish, guard }
}

function request(type: 'session.create' | 'session.configure'): unknown {
  return {
    protocolVersion: 1,
    message: {
      type,
      requestId: 'configuration-request',
      payload: {
        ...(type === 'session.create' ? { workspaceId: 'workspace' } : { sessionId: 'session' }),
        configuration,
      },
    },
  }
}

describe('session configuration routes', () => {
  beforeEach(() => {
    host.isTrusted = true
  })

  it.each([true, false])(
    'persists a confirmed Team choice (%s) without undoing it on revision conflicts',
    async (enabled) => {
      const { gateway, setAgentTeamMode, update, sent, guard } = harness(true)
      const send = (requestId: string): Promise<void> =>
        gateway.router.handle({
          protocolVersion: 1,
          message: {
            type: 'session.setAgentTeamMode',
            requestId,
            payload: { sessionId: session.id, enabled },
          },
        })
      setAgentTeamMode.mockResolvedValue({ enabled, sequence: 12 })
      await send('team-save')
      expect(update).toHaveBeenCalledExactlyOnceWith(
        'agent-team.defaultEnabled',
        enabled,
        9,
        guard.mock.calls[0]?.[1],
      )
      expect(sent[0]).toMatchObject({ ok: true, payload: { defaultSaved: true } })
      update.mockRejectedValueOnce(new Error('stale'))
      await send('team-conflict')
      expect(sent[1]).toMatchObject({ ok: true, payload: { defaultSaved: false } })
      setAgentTeamMode.mockResolvedValueOnce({ enabled: !enabled, sequence: 13 })
      await send('team-mismatch')
      expect(sent[2]).toMatchObject({ ok: false })
      expect(update).toHaveBeenCalledTimes(2)
    },
  )

  it('changes Team mode for the owned root Session only', async () => {
    const { gateway, guard, sent, setAgentTeamMode, publish, update } = harness()
    const message = {
      type: 'session.setAgentTeamMode',
      requestId: 'team-1',
      payload: { sessionId: session.id, enabled: false },
    }
    await gateway.router.handle({ protocolVersion: 1, message })
    expect(setAgentTeamMode).toHaveBeenCalledExactlyOnceWith(session.id, false, guard.mock.calls[0]?.[1])
    expect(publish).toHaveBeenCalledExactlyOnceWith({
      type: 'session.projection',
      sessionId: session.id,
      key: 'agentTeam',
      sequence: 11,
      value: { enabled: false },
    })
    expect(sent[0]).toMatchObject({ ok: true })

    guard.mockResolvedValueOnce({ ...session, origin: 'subagent' })
    await gateway.router.handle({ protocolVersion: 1, message: { ...message, requestId: 'team-2' } })
    expect(setAgentTeamMode).toHaveBeenCalledTimes(1)
    expect(publish).toHaveBeenCalledTimes(1)
    expect(update).not.toHaveBeenCalled()
    expect(sent[1]).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } })
  })

  it.each(['session.create', 'session.configure'] as const)(
    '%s preserves Host scope and uses preset defaults only for session creation',
    async (type) => {
      const { gateway, sent, list, create, setConfiguration, guard } = harness()
      await gateway.router.handle(request(type))

      const signal = type === 'session.create' ? list.mock.calls[0]?.[0] : guard.mock.calls[0]?.[1]
      expect(signal).toBeInstanceOf(AbortSignal)
      const resolved = { ...configuration, preset: 'deployed-default' }
      if (type === 'session.create') {
        expect(create).toHaveBeenCalledExactlyOnceWith(
          { workspaceId: 'workspace', configuration: resolved },
          signal,
        )
        expect(setConfiguration).not.toHaveBeenCalled()
        expect(sent[0]).toMatchObject({ ok: true, payload: { id: 'session', workspaceFolderId: 'folder' } })
        expect(JSON.stringify(sent)).not.toContain('/project/private')
      } else {
        expect(guard).toHaveBeenCalledExactlyOnceWith('session', signal)
        expect(setConfiguration).toHaveBeenCalledExactlyOnceWith('session', configuration, signal)
        expect(list).not.toHaveBeenCalled()
        expect(create).not.toHaveBeenCalled()
        expect(sent[0]).toMatchObject({ ok: true })
      }
    },
  )

  it('refuses a foreign session before reading its roster or writing configuration', async () => {
    const { gateway, sent, list, setConfiguration, guard } = harness()
    guard.mockRejectedValue(
      new AppError({ code: 'PERMISSION_DENIED', message: 'Foreign session', retryable: false }),
    )

    await gateway.router.handle(request('session.configure'))

    expect(sent[0]).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } })
    expect(list).not.toHaveBeenCalled()
    expect(setConfiguration).not.toHaveBeenCalled()
  })

  it('refuses an untrusted workspace before resolving or creating a session', async () => {
    const { gateway, sent, list, create } = harness()
    host.isTrusted = false

    await gateway.router.handle(request('session.create'))

    expect(sent[0]).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } })
    expect(list).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })
})
