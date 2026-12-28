import type { BackendEndpoint, PluginRepository, PluginBundleRepository } from '@dsh-vscode/domain'
import type { AlphaLoopbackApiClient } from '../alpha/transport.js'
import { Rc305PluginPages } from './plugin-pages.js'
import type { VersionAdapterIdentity } from '../../adapter-base.js'
import { Rc304VersionAdapter } from '../rc304/adapter.js'

/** dsh-v0.3.0-rc.5 / 42235f1263a2e7bd2e07617d27f498dcbb77a261 retains the rc.1 session wire. */
export class Rc305VersionAdapter extends Rc304VersionAdapter {
  protected override createPluginPages(
    transport: AlphaLoopbackApiClient,
    endpoint: BackendEndpoint,
    plugins: PluginRepository,
    bundles: PluginBundleRepository | undefined,
    invalidate: () => void,
  ): Rc305PluginPages {
    return new Rc305PluginPages(
      this.createTransportOptions(endpoint),
      (signal) => transport.openRemoteStream('pluginEvents/follow', {}, signal),
      (signal) => plugins.inventory(signal),
      invalidate,
      bundles,
    )
  }
  protected override readonly identity: VersionAdapterIdentity = {
    id: 'dsh-0.3.0-rc.5',
    supportedVersion: '0.3.0-rc.5',
    protocolVersion: 'rc305',
    compatibilityPriority: 455,
    fallback: false,
  }
}
