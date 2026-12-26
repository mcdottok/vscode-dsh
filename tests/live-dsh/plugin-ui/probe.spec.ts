import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { testCompanion } from './companion.js'
import { it, expect, vi } from 'vitest'
import { planCount } from './fixture.js'
import { withSample } from './runtime.js'
it.skipIf(process.env.DSH_LIVE_SMOKE !== '1' || !process.env.DSH_UI_SAMPLE)(
  'probes the real module graph and sample',
  async () => {
    const folder = await mkdtemp(join(tmpdir(), 'dsh-observer-'))
    try {
      vi.stubEnv('DSH_TEST_OBSERVER', await testCompanion(folder))
      await withSample(async (backend) => {
        expect(backend.bundle.length).toBeGreaterThan(10000)
        const [state] = await Promise.all([backend.state(), backend.info()])
        expect(planCount(state)).toBe(0)
      })
    } finally {
      vi.unstubAllEnvs()
      await rm(folder, { recursive: true, force: true })
    }
  },
  90000,
)
