import type { VersionAdapterIdentity } from '../../adapter-base.js'
import { Rc401VersionAdapter } from '../rc401/adapter.js'

/** dsh-v0.4.0-rc.2 / 29eacede0b60be1d4943f53ab40854d55a207ffd */
export class Rc402VersionAdapter extends Rc401VersionAdapter {
  protected override readonly identity: VersionAdapterIdentity = {
    id: 'dsh-0.4.0-rc.2',
    supportedVersion: '0.4.0-rc.2',
    protocolVersion: 'rc402',
    compatibilityPriority: 500,
    fallback: false,
  }
}
