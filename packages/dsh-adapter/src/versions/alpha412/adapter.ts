import { compareSemVer, type BackendEndpoint } from '@dsh-vscode/domain'
import type { VersionAdapterIdentity } from '../../adapter-base.js'
import type { Rc6SessionRepositoryOptions } from '../../repositories/session-repository.js'
import type { Rc6WorkspaceRepository } from '../../repositories/workspace-repository.js'
import type { AlphaLoopbackApiClient, AlphaLoopbackApiClientOptions } from '../alpha/transport.js'
import { Alpha412SessionRepository } from './session-repository.js'
import { Alpha411VersionAdapter } from '../alpha411/adapter.js'
import { acceptsLatestCompatibilityVersion } from '../rc212/compatibility.js'

/** dsh-v0.4.1-alpha.2 / 361c7c02f1cdfd9afb63042cbbdf7f909d127754 */
export class Alpha412VersionAdapter extends Alpha411VersionAdapter {
  protected override readonly identity: VersionAdapterIdentity = {
    id: 'dsh-0.4.1-alpha.2',
    supportedVersion: '0.4.1-alpha.2',
    protocolVersion: 'alpha412',
    compatibilityPriority: 520,
    fallback: false,
  }

  protected override createTransportOptions(endpoint: BackendEndpoint): AlphaLoopbackApiClientOptions {
    return { ...super.createTransportOptions(endpoint), sessionRemoval: 'permanent' }
  }

  protected override createSessionRepository(
    transport: AlphaLoopbackApiClient,
    workspaces: Rc6WorkspaceRepository,
    options: Rc6SessionRepositoryOptions,
  ): Alpha412SessionRepository {
    return new Alpha412SessionRepository(transport, workspaces, this.options.samePath, options)
  }

  public override supportsCompatibilityVersion(version: string): boolean {
    return (
      acceptsLatestCompatibilityVersion(version) && (compareSemVer(version, this.supportedVersion) ?? -1) >= 0
    )
  }
}
