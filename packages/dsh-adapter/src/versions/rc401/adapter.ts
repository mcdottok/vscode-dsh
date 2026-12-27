import type { VersionAdapterIdentity } from '../../adapter-base.js'
import { Alpha403VersionAdapter } from '../alpha403/adapter.js'
import { acceptsLatestCompatibilityVersion } from '../rc212/compatibility.js'

/** dsh-v0.4.0-rc.1 / a27af8b2726eccfcbdbffc1c79b5100248bb81bc */
export class Rc401VersionAdapter extends Alpha403VersionAdapter {
  protected override readonly identity: VersionAdapterIdentity = {
    id: 'dsh-0.4.0-rc.1',
    supportedVersion: '0.4.0-rc.1',
    protocolVersion: 'rc401',
    compatibilityPriority: 490,
    fallback: false,
  }

  public override supportsCompatibilityVersion(version: string): boolean {
    return !version.startsWith('0.3.') && acceptsLatestCompatibilityVersion(version)
  }
}
