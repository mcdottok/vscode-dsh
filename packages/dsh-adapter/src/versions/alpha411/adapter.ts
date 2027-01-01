import { compareSemVer, type AgentPresetRoster, type AgentPresetDocument } from '@dsh-vscode/domain'
import type { AlphaLoopbackApiClient } from '../alpha/transport.js'
import { Rc172PresetRepository } from '../rc172/preset-repository.js'
import type { VersionAdapterIdentity } from '../../adapter-base.js'
import { Rc402VersionAdapter } from '../rc402/adapter.js'
import { acceptsLatestCompatibilityVersion } from '../rc212/compatibility.js'

/** dsh-v0.4.1-alpha.1 / c66d0951286d8351e85186dc50d660ae2703ba4c */
export class Alpha411VersionAdapter extends Rc402VersionAdapter {
  protected override readonly identity: VersionAdapterIdentity = {
    id: 'dsh-0.4.1-alpha.1',
    supportedVersion: '0.4.1-alpha.1',
    protocolVersion: 'alpha411',
    compatibilityPriority: 510,
    fallback: false,
  }

  protected override createPresetRepository(transport: AlphaLoopbackApiClient): Alpha411PresetRepository {
    return new Alpha411PresetRepository(transport, ['chat'])
  }

  public override supportsCompatibilityVersion(version: string): boolean {
    return (
      version.startsWith('0.4.') &&
      acceptsLatestCompatibilityVersion(version) &&
      compareSemVer(version, '0.4.1-alpha.2') === -1
    )
  }
}

export class Alpha411PresetRepository extends Rc172PresetRepository {
  public override async read(presetId: string, signal?: AbortSignal): Promise<AgentPresetDocument> {
    const document = await super.read(presetId, signal)
    return document.id === 'cordis' ? { ...document, trust: 'user' } : document
  }
  public override async list(signal?: AbortSignal): Promise<AgentPresetRoster> {
    const roster = await super.list(signal)
    // Only presets are selectable. unavailable contains historical display metadata.
    return {
      ...roster,
      presets: roster.presets.map((row) => ({
        ...row,
        agentFirst: true,
        trust: row.id === 'cordis' ? 'user' : row.trust,
      })),
    }
  }
}
