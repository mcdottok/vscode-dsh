import { describe, expect, it } from 'vitest'
import type { DshSettingsSnapshot } from './store.js'
import {
  DSH_UI_SETTING_PATHS,
  CONVERSATION_FONT_SIZE_STORAGE_KEY,
  DEFAULT_SHOW_THIRD_PARTY_PLUGIN_ENTRIES,
  SHOW_THIRD_PARTY_PLUGIN_ENTRIES_STORAGE_KEY,
  DEFAULT_SHOW_HEADER_SESSION_SWITCHER,
  SHOW_HEADER_SESSION_SWITCHER_STORAGE_KEY,
  DEFAULT_TIMELINE_NAVIGATION_OPEN,
  TIMELINE_NAVIGATION_STORAGE_KEY,
  DEFAULT_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  MAX_SIDEBAR_WIDTH,
  SIDEBAR_WIDTH_STORAGE_KEY,
  readShowThirdPartyPluginEntries,
  rememberShowThirdPartyPluginEntries,
  readShowHeaderSessionSwitcher,
  rememberShowHeaderSessionSwitcher,
  readTimelineNavigationOpen,
  rememberTimelineNavigationOpen,
  clampSidebarWidth,
  maxSidebarWidthForViewport,
  readSidebarWidth,
  rememberSidebarWidth,
  readConversationFontSize,
  rememberConversationFontSize,
  legacyConversationFontSizePx,
  TRANSCRIPT_VIEW_OPTIONS,
  dshUiPreferences,
  isDshSettingWritable,
  withDshSettingValue,
} from './ui-preferences.js'

function settingsSnapshot(
  options: {
    readonly includeCodingTools?: boolean
    readonly includeBusyEnter?: boolean
    readonly writable?: boolean
  } = {},
): DshSettingsSnapshot {
  const fields: DshSettingsSnapshot['schema']['fields'][number][] = [
    {
      path: DSH_UI_SETTING_PATHS.fontSize,
      label: 'fontSize',
      type: 'number',
      required: false,
      restartRequired: false,
    },
    {
      path: DSH_UI_SETTING_PATHS.transcriptView,
      label: 'transcriptView',
      type: 'enum',
      required: false,
      enumValues: ['compact', 'standard', 'detailed', 'verbose'],
      restartRequired: false,
    },
    {
      path: DSH_UI_SETTING_PATHS.performanceUsage,
      label: 'performanceUsage',
      type: 'enum',
      required: false,
      enumValues: ['compact', 'detailed'],
      restartRequired: false,
    },
  ]
  if (options.includeCodingTools !== false)
    fields.push({
      path: DSH_UI_SETTING_PATHS.codingTools,
      label: 'enabled',
      type: 'boolean',
      required: false,
      restartRequired: false,
    })
  if (options.includeBusyEnter === true)
    fields.push({
      path: DSH_UI_SETTING_PATHS.busyEnter,
      label: 'busyEnter',
      type: 'enum',
      required: false,
      enumValues: ['queue', 'steer'],
      restartRequired: false,
    })
  return {
    schema: {
      version: 'rc2-settings-v1',
      writable: options.writable ?? true,
      hasDocument: false,
      fields,
      namespaces: [],
    },
    values: {
      'ui-chat': { transcriptView: 'verbose', performanceUsage: 'compact' },
      'ui-settings': { enabled: true },
    },
  }
}

it.each([true, false])('reads the advertised Agent Teams default (%s) for new drafts', (enabled) => {
  const snapshot = settingsSnapshot()
  const values = { 'agent-team': { defaultEnabled: enabled } }
  expect(dshUiPreferences({ ...snapshot, values }).agentTeamDefault).toBeUndefined()
  expect(
    dshUiPreferences({
      schema: {
        ...snapshot.schema,
        fields: [
          {
            path: 'agent-team.defaultEnabled',
            label: 'defaultEnabled',
            type: 'boolean',
            required: false,
            restartRequired: false,
          },
        ],
      },
      values,
    }).agentTeamDefault,
  ).toBe(enabled)
})

describe('DSH UI preferences', () => {
  it('uses rc.2 defaults only for fields declared by the accepted schema', () => {
    const snapshot = settingsSnapshot()
    const preferences = dshUiPreferences(snapshot)

    expect(preferences.fontSize).toBe(13)
    expect(preferences.transcriptView).toBe('verbose')
    expect(preferences.performanceUsage).toBe('compact')
    expect(preferences.codingToolsEnabled).toBe(true)
    expect(
      dshUiPreferences(settingsSnapshot({ includeCodingTools: false })).codingToolsEnabled,
    ).toBeUndefined()
  })

  it('defaults invalid or unset performance usage to detailed while leaving an absent field unsupported', () => {
    const snapshot = settingsSnapshot()
    expect(
      dshUiPreferences({
        ...snapshot,
        values: { ...snapshot.values, 'ui-chat': { performanceUsage: 'future-mode' } },
      }).performanceUsage,
    ).toBe('detailed')
    expect(dshUiPreferences({ ...snapshot, values: {} }).performanceUsage).toBe('detailed')
    expect(
      dshUiPreferences({
        ...snapshot,
        schema: {
          ...snapshot.schema,
          fields: snapshot.schema.fields.filter(
            (field) => field.path !== DSH_UI_SETTING_PATHS.performanceUsage,
          ),
        },
      }).performanceUsage,
    ).toBeUndefined()
    const compact = withDshSettingValue(snapshot, DSH_UI_SETTING_PATHS.performanceUsage, 'compact')
    expect(dshUiPreferences(compact!).performanceUsage).toBe('compact')
  })

  it('accepts every current transcript mode, normalizes legacy values, and leaves missing fields unsupported', () => {
    const snapshot = settingsSnapshot()

    for (const mode of TRANSCRIPT_VIEW_OPTIONS) {
      const selected = {
        ...snapshot,
        values: { ...snapshot.values, 'ui-chat': { transcriptView: mode } },
      }
      expect(dshUiPreferences(selected).transcriptView).toBe(mode)
    }

    expect(
      dshUiPreferences({
        ...snapshot,
        values: { ...snapshot.values, 'ui-chat': { transcriptView: 'normal' } },
      }).transcriptView,
    ).toBe('standard')
    expect(
      dshUiPreferences({
        ...snapshot,
        values: { ...snapshot.values, 'ui-chat': { transcriptView: 'expanded' } },
      }).transcriptView,
    ).toBe('detailed')
    expect(
      dshUiPreferences({
        ...snapshot,
        schema: {
          ...snapshot.schema,
          fields: snapshot.schema.fields.filter(
            (field) => field.path !== DSH_UI_SETTING_PATHS.transcriptView,
          ),
        },
      }).transcriptView,
    ).toBeUndefined()

    const selected = withDshSettingValue(snapshot, DSH_UI_SETTING_PATHS.transcriptView, 'compact')
    expect(dshUiPreferences(selected!).transcriptView).toBe('compact')
  })

  it('reads the busy-send behavior only when the Host schema describes it', () => {
    const snapshot = settingsSnapshot({ includeBusyEnter: true })
    const changed = withDshSettingValue(snapshot, DSH_UI_SETTING_PATHS.busyEnter, 'steer')

    expect(dshUiPreferences(snapshot).busyEnter).toBe('queue')
    expect(dshUiPreferences(changed!).busyEnter).toBe('steer')
    expect(dshUiPreferences(settingsSnapshot()).busyEnter).toBeUndefined()
  })

  it('keeps schema write capability separate from the resolved preference value', () => {
    const snapshot = settingsSnapshot({ writable: false })
    expect(dshUiPreferences(snapshot).codingToolsEnabled).toBe(true)
    expect(isDshSettingWritable(snapshot, DSH_UI_SETTING_PATHS.codingTools, 'boolean')).toBe(false)
  })

  it('does not resolve Developer Tools from a schema declaration without a value', () => {
    const snapshot = settingsSnapshot()

    expect(
      dshUiPreferences({
        ...snapshot,
        values: { ...snapshot.values, 'ui-settings': {} },
      }).codingToolsEnabled,
    ).toBeUndefined()
    expect(
      dshUiPreferences({
        ...snapshot,
        values: { ...snapshot.values, 'ui-settings': { enabled: false } },
      }).codingToolsEnabled,
    ).toBe(false)
  })

  it('updates a local snapshot only for a successfully writable, advertised field', () => {
    const snapshot = settingsSnapshot()
    const updated = withDshSettingValue(snapshot, DSH_UI_SETTING_PATHS.codingTools, false)

    expect(updated).toBeDefined()
    expect(dshUiPreferences(updated!).codingToolsEnabled).toBe(false)
    expect(dshUiPreferences(snapshot).codingToolsEnabled).toBe(true)
    expect(withDshSettingValue(snapshot, 'missing.setting', true)).toBeUndefined()
    expect(
      withDshSettingValue(settingsSnapshot({ writable: false }), DSH_UI_SETTING_PATHS.codingTools, false),
    ).toBeUndefined()
  })
})

describe('third-party plugin entries preference', () => {
  it('defaults to showing entries and remembers both choices', () => {
    const values = new Map<string, string>()
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value)
      },
    }
    expect(DEFAULT_SHOW_THIRD_PARTY_PLUGIN_ENTRIES).toBe(true)
    expect(readShowThirdPartyPluginEntries(storage)).toBe(true)
    rememberShowThirdPartyPluginEntries(false, storage)
    expect(readShowThirdPartyPluginEntries(storage)).toBe(false)
    expect(values.get(SHOW_THIRD_PARTY_PLUGIN_ENTRIES_STORAGE_KEY)).toBe('false')
    rememberShowThirdPartyPluginEntries(true, storage)
    expect(readShowThirdPartyPluginEntries(storage)).toBe(true)
    expect(values.get(SHOW_THIRD_PARTY_PLUGIN_ENTRIES_STORAGE_KEY)).toBe('true')
  })

  it('only hides entries for the stored false value and tolerates unavailable storage', () => {
    for (const value of [null, '', '0', 'FALSE', 'false ', 'true', 'invalid']) {
      expect(readShowThirdPartyPluginEntries({ getItem: () => value, setItem: () => {} })).toBe(true)
    }
    expect(readShowThirdPartyPluginEntries(undefined)).toBe(true)
    const storage = {
      getItem: (): string => {
        throw new Error('storage unavailable')
      },
      setItem: (): void => {
        throw new Error('storage unavailable')
      },
    }
    expect(readShowThirdPartyPluginEntries(storage)).toBe(true)
    expect(() => rememberShowThirdPartyPluginEntries(false, storage)).not.toThrow()
  })
})

describe('header session switcher and timeline navigation preferences', () => {
  it('defaults both switches to enabled and persists toggling', () => {
    const values = new Map<string, string>()
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value)
      },
    }
    expect(DEFAULT_SHOW_HEADER_SESSION_SWITCHER).toBe(true)
    expect(DEFAULT_TIMELINE_NAVIGATION_OPEN).toBe(true)
    expect(readShowHeaderSessionSwitcher(storage)).toBe(true)
    expect(readTimelineNavigationOpen(storage)).toBe(true)

    rememberShowHeaderSessionSwitcher(false, storage)
    rememberTimelineNavigationOpen(false, storage)
    expect(values.get(SHOW_HEADER_SESSION_SWITCHER_STORAGE_KEY)).toBe('false')
    expect(values.get(TIMELINE_NAVIGATION_STORAGE_KEY)).toBe('false')
    expect(readShowHeaderSessionSwitcher(storage)).toBe(false)
    expect(readTimelineNavigationOpen(storage)).toBe(false)

    rememberShowHeaderSessionSwitcher(true, storage)
    rememberTimelineNavigationOpen(true, storage)
    expect(readShowHeaderSessionSwitcher(storage)).toBe(true)
    expect(readTimelineNavigationOpen(storage)).toBe(true)
  })

  it('tolerates invalid values and unavailable storage', () => {
    const broken = {
      getItem: (): string => {
        throw new Error('storage unavailable')
      },
      setItem: (): void => {
        throw new Error('storage unavailable')
      },
    }
    expect(readShowHeaderSessionSwitcher(broken)).toBe(true)
    expect(readTimelineNavigationOpen(broken)).toBe(true)
    expect(() => rememberShowHeaderSessionSwitcher(false, broken)).not.toThrow()
    expect(() => rememberTimelineNavigationOpen(false, broken)).not.toThrow()
  })
})

describe('sidebar width preference', () => {
  it('persists clamped widths and leaves margin room for docked and overlay viewports', () => {
    const values = new Map<string, string>()
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value)
      },
    }
    expect(readSidebarWidth(storage)).toBe(DEFAULT_SIDEBAR_WIDTH)
    rememberSidebarWidth(340.4, storage)
    expect(values.get(SIDEBAR_WIDTH_STORAGE_KEY)).toBe('340')
    expect(readSidebarWidth(storage)).toBe(340)

    rememberSidebarWidth(999, storage)
    expect(readSidebarWidth(storage)).toBe(MAX_SIDEBAR_WIDTH)
    rememberSidebarWidth(100, storage)
    expect(readSidebarWidth(storage)).toBe(MIN_SIDEBAR_WIDTH)

    expect(maxSidebarWidthForViewport(900, true)).toBe(520)
    expect(maxSidebarWidthForViewport(700, true)).toBe(340)
    expect(maxSidebarWidthForViewport(360, false)).toBe(312)
    expect(clampSidebarWidth(480, { viewportWidth: 700, docked: true })).toBe(340)
    expect(clampSidebarWidth(480, { viewportWidth: 360, docked: false })).toBe(312)
  })

  it('falls back to default width on invalid or unavailable storage', () => {
    for (const invalid of ['', '0', '-10', 'NaN', 'wide']) {
      expect(readSidebarWidth({ getItem: () => invalid, setItem: () => {} })).toBe(DEFAULT_SIDEBAR_WIDTH)
    }
    const broken = {
      getItem: (): string => {
        throw new Error('storage unavailable')
      },
      setItem: (): void => {
        throw new Error('storage unavailable')
      },
    }
    expect(readSidebarWidth(broken)).toBe(DEFAULT_SIDEBAR_WIDTH)
    expect(() => rememberSidebarWidth(320, broken)).not.toThrow()
  })
})

describe('local conversation font size', () => {
  it('persists pixel sizes and restores legacy named preferences', () => {
    const values = new Map<string, string>()
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value)
      },
    }
    rememberConversationFontSize(16, storage)
    expect(readConversationFontSize(storage)).toBe(16)
    expect(values.get(CONVERSATION_FONT_SIZE_STORAGE_KEY)).toBe('16')
    for (const [name, pixels] of [
      ['small', 12],
      ['medium', 13],
      ['large', 17],
    ] as const) {
      values.set(CONVERSATION_FONT_SIZE_STORAGE_KEY, name)
      expect(legacyConversationFontSizePx(readConversationFontSize(storage))).toBe(pixels)
    }
  })

  it('falls back safely for invalid sizes or unavailable local storage', () => {
    for (const invalid of ['11', '18', '13.5', 'NaN', '', 'unknown']) {
      expect(readConversationFontSize({ getItem: () => invalid, setItem: () => {} })).toBe('medium')
    }
    const storage = {
      getItem: (): string => {
        throw new Error('storage unavailable')
      },
      setItem: (): void => {
        throw new Error('storage unavailable')
      },
    }
    expect(readConversationFontSize(storage)).toBe('medium')
    expect(() => rememberConversationFontSize(16, storage)).not.toThrow()
  })
})
