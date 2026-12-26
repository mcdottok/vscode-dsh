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
        if (backend.collection) {
          const { invoke } = backend.collection
          const list = { method: 'collection.list', namespace: 'notes' } as const
          const write = { method: 'collection.write', namespace: 'notes' } as const
          expect(JSON.parse(await invoke(list))).toMatchObject({
            items: [],
            operations: ['create', 'update', 'setPinned', 'delete'],
          })
          const created: unknown = JSON.parse(
            await invoke({
              ...write,
              change: { operation: 'create', fields: { title: 'Sample memo', text: 'Sample details' } },
            }),
          )
          if (
            !created ||
            typeof created !== 'object' ||
            !('value' in created) ||
            !created.value ||
            typeof created.value !== 'object' ||
            !('id' in created.value) ||
            typeof created.value.id !== 'string'
          )
            throw new Error('Missing id')
          const { id } = created.value
          await invoke({
            ...write,
            change: { operation: 'update', id, fields: { title: 'Renamed', text: 'Updated' } },
          })
          await invoke({ ...write, change: { operation: 'setPinned', id, pinned: true } })
          expect(JSON.parse(await invoke(list))).toMatchObject({
            items: [{ id, title: 'Renamed', text: 'Updated', pinned: true }],
          })
          await invoke({ ...write, change: { operation: 'delete', id } })
          expect(JSON.parse(await invoke(list))).toMatchObject({ items: [] })
        }
      })
    } finally {
      vi.unstubAllEnvs()
      await rm(folder, { recursive: true, force: true })
    }
  },
  90000,
)
