import type { ConnectedBackend, DshBackend } from '@dsh-vscode/domain'
import { describe, expect, it, vi } from 'vitest'

import { Alpha1VersionAdapter } from '../src/versions/alpha/adapter.js'
import { Alpha401VersionAdapter } from '../src/versions/alpha401/adapter.js'
import { Rc305VersionAdapter } from '../src/versions/rc305/adapter.js'
import { Rc401VersionAdapter } from '../src/versions/rc401/adapter.js'
import { endpoint, transportOptions } from './support/contract-harness.js'

type Adapter = { createBackend(backend: ConnectedBackend): Promise<DshBackend> }
const options = (): ReturnType<typeof transportOptions> => transportOptions(vi.fn<typeof fetch>())

function connected(dshVersion: string): ConnectedBackend {
  return {
    endpoint,
    ownership: 'external',
    capabilities: { protocolVersion: 'fixture', dshVersion, features: new Set() },
  }
}

/** Assemble only; no transport operation should be needed to decide page-repository availability. */
async function pages(adapter: Adapter, dshVersion: string): Promise<DshBackend['pluginPages']> {
  const backend = await adapter.createBackend(connected(dshVersion))
  try {
    return backend.pluginPages
  } finally {
    await backend.close()
  }
}

describe('plugin page repository forward compatibility', () => {
  it.each(['0.4.0-rc.1', '0.4.0-rc.1+sha.local', '0.4.0-rc.2', '0.4.1', '0.5.0', '1.0.0'])(
    'exposes the shared page repository when the selected rc.401 adapter connects to %s',
    async (version) => {
      expect(await pages(new Rc401VersionAdapter(options()), version)).toBeDefined()
    },
  )

  it('keeps the verified 0.3.0-rc.5 baseline available and exposes newer graphs through inherited adapters', async () => {
    expect(await pages(new Rc305VersionAdapter(options()), '0.3.0-rc.5')).toBeDefined()
    expect(await pages(new Alpha401VersionAdapter(options()), '0.4.0-alpha.1')).toBeDefined()
  })

  it.each(['0.3.0-rc.4', '0.3.0-beta.99', '0.2.9', 'unknown', '0.4.0-rc.01', ''])(
    'withholds plugin pages when the connected runtime reports %j',
    async (version) => {
      expect(await pages(new Rc401VersionAdapter(options()), version)).toBeUndefined()
      expect(await pages(new Rc305VersionAdapter(options()), version)).toBeUndefined()
    },
  )

  it('decides from the connected runtime version rather than adapter inheritance', async () => {
    expect(await pages(new Alpha1VersionAdapter(options()), '0.4.0-rc.1')).toBeDefined()
    expect(await pages(new Alpha1VersionAdapter(options()), '0.1.2-alpha.1')).toBeUndefined()
  })
})
