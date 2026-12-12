import type { VersionAdapterIdentity } from '../../adapter-base.js'
import { Alpha234VersionAdapter } from '../alpha234/adapter.js'

/** dsh-v0.3.0-rc.1 retains the models/catalog and session/follow contracts. */
export class Rc301VersionAdapter extends Alpha234VersionAdapter {
  protected override readonly identity: VersionAdapterIdentity = {
    id: 'dsh-0.3.0-rc.1',
    supportedVersion: '0.3.0-rc.1',
    protocolVersion: 'rc301',
    compatibilityPriority: 420,
    fallback: false,
  }
}
