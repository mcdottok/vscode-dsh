import type { MeterBill, MeterQuery, CostMeterSummary } from '@dsh-vscode/domain'
import { unwrapRpcResultValue } from '../rc6/rpc.js'
import { meterSettings, projectMeterOperations, projectMeterBill, projectCostMeter } from './cost-meter.js'
import { Alpha214PluginBundleRepository } from '../alpha214/plugin-manager-repository.js'
import type { PluginManagerWireProfile } from '../rc172/plugin-manager-repository.js'

/** 0.2.2 reports bundles unsupported on the running platform as a management error. */
export class Rc221PluginBundleRepository extends Alpha214PluginBundleRepository {
  protected override readonly wireProfile: PluginManagerWireProfile = {
    restartReason: true,
    alreadyInstalled: true,
    unsupportedPlatform: true,
  }

  /**
   * The upstream official on-demand catalog builds install targets from
   * getDshRuntimeVersion(). Installed bundle versions may differ from the Host.
   */
  public async readRuntimeVersion(signal?: AbortSignal): Promise<string | undefined> {
    const bundles = await this.listBundles(signal)
    const versions = new Set<string>()
    for (const bundle of bundles) {
      const target = bundle.installTarget
      if (bundle.official === true && target !== undefined) versions.add(target.version)
    }
    return versions.size === 1 ? [...versions][0] : undefined
  }

  // Only keep validated display preferences, never the raw plugin state or a session bill.
  private billing?: { settings: ReturnType<typeof meterSettings>; expires: number }

  public async readMeterBill(query: MeterQuery, signal?: AbortSignal): Promise<MeterBill | null> {
    const timeout = AbortSignal.timeout(5000)
    const readSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
    try {
      if (!this.billing || this.billing.expires <= Date.now()) await this.readCostMeter(readSignal)
      readSignal.throwIfAborted()
      const config = this.billing?.settings
      const { sessionId, turn } = query
      if (!config || (turn ? config.hideTurnCost : config.hideSessionCostDock)) return null
      if (query.breakdown) {
        const endpoint = 'costMeter/getSessionTrajectory'
        // Request the metadata only by paging beyond the maximum stored step count.
        const result = await this.transport.remoteRequest(
          endpoint,
          {
            query: {
              sessionId,
              displayCurrency: config.currency,
              basis: config.showTotalWithPlan ? 'total' : 'api',
              offset: 10_000_000,
            },
          },
          readSignal,
        )
        readSignal.throwIfAborted()
        return projectMeterOperations(unwrapRpcResultValue<unknown>(result, endpoint), config, sessionId)
      }
      const endpoint = turn ? 'costMeter/getTurnCost' : 'costMeter/getSessionCost'
      const args = turn
        ? { sessionId, startSeq: turn.startSeq, endSeq: turn.endSeq, displayCurrency: config.currency }
        : { sessionId }
      const result = await this.transport.remoteRequest(endpoint, args, readSignal)
      readSignal.throwIfAborted()
      return projectMeterBill(unwrapRpcResultValue<unknown>(result, endpoint), config, !!turn)
    } catch {
      signal?.throwIfAborted()
      return null
    }
  }

  public async readCostMeter(signal?: AbortSignal): Promise<CostMeterSummary | null> {
    const timeout = AbortSignal.timeout(5000)
    const readSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
    try {
      delete this.billing
      const plugins = await this.listPlugins(readSignal)
      if (!plugins.some((p) => p.moduleName === 'dsh-cost-meter' && p.enabled && p.fiberPhase === 'active')) {
        this.billing = { settings: null, expires: Date.now() + 30000 }
        return null
      }
      const endpoint = 'costMeter/getLocalState'
      const result = await this.transport.remoteRequest(endpoint, {}, readSignal)
      readSignal.throwIfAborted()
      const state = unwrapRpcResultValue<unknown>(result, endpoint)
      this.billing = { settings: meterSettings(state), expires: Date.now() + 30000 }
      return projectCostMeter(state, Date.now())
    } catch {
      signal?.throwIfAborted()
      return null
    }
  }
}
