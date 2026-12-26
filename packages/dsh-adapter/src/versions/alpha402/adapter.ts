import type { BackendCandidate, BackendCapabilities } from '@dsh-vscode/domain'
import type { VersionAdapterIdentity } from '../../adapter-base.js'
import type { Rc6SessionRepositoryOptions } from '../../repositories/session-repository.js'
import type { Rc6WorkspaceRepository } from '../../repositories/workspace-repository.js'
import type { AlphaLoopbackApiClient } from '../alpha/transport.js'
import { Alpha401VersionAdapter } from '../alpha401/adapter.js'
import { acceptsLatestCompatibilityVersion } from '../rc212/compatibility.js'
import { Alpha402SessionRepository } from './session-repository.js'

/** dsh-v0.4.0-alpha.2 / 22f5e5ba5fe4990824a6d5101e75d752763d9ac0 */
export class Alpha402VersionAdapter extends Alpha401VersionAdapter {
  protected override readonly identity: VersionAdapterIdentity = {
    id: 'dsh-0.4.0-alpha.2',
    supportedVersion: '0.4.0-alpha.2',
    protocolVersion: 'alpha402',
    compatibilityPriority: 470,
    fallback: false,
  }

  public override supportsCompatibilityVersion(version: string): boolean {
    return !version.startsWith('0.3.') && acceptsLatestCompatibilityVersion(version)
  }

  public override async probe(
    candidate: BackendCandidate,
    signal?: AbortSignal,
  ): Promise<BackendCapabilities | undefined> {
    const result = await super.probe(candidate, signal)
    return result?.compatibilityMode === 'exact'
      ? { ...result, features: new Set([...result.features, 'agent-team-default']) }
      : result
  }

  protected override createSessionRepository(
    transport: AlphaLoopbackApiClient,
    workspaces: Rc6WorkspaceRepository,
    options: Rc6SessionRepositoryOptions,
  ): Alpha402SessionRepository {
    return new Alpha402SessionRepository(transport, workspaces, this.options.samePath, options)
  }
}
