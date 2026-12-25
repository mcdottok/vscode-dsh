import { it, expect } from 'vitest'
import { planCount } from './fixture.js'
import { withSample } from './runtime.js'
it.skipIf(process.env.DSH_LIVE_SMOKE !== '1' || !process.env.DSH_UI_SAMPLE)(
  'probes the real module graph and sample',
  async () => {
    await withSample(async (backend) => {
      expect(backend.bundle.length).toBeGreaterThan(10000)
      expect(planCount(await backend.state())).toBe(0)
    })
  },
  90000,
)
