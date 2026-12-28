import { describe, expect, it } from 'vitest'

import { compareSemVer, supportsPluginPagesVersion } from './dsh-version.js'

describe('DSH semantic version compatibility', () => {
  it.each([
    ['0.4.0-rc.1', '0.4.0-rc.1', 0],
    ['0.4.0-rc.1+build.1', '0.4.0-rc.1+other', 0],
    ['0.4.0', '0.3.99', 1],
    ['1.0.0', '0.999.999', 1],
    ['0.3.0', '0.3.0-rc.99', 1],
    ['0.4.0-rc.10', '0.4.0-rc.2', 1],
    ['0.3.0-rc.99', '0.4.0-alpha.1', -1],
    ['0.3.0-rc.5', '0.3.0-rc.5-alpha', -1],
    ['0.3.0-rc.5.1', '0.3.0-rc.5', 1],
    ['0.4.0-alpha', '0.4.0-alpha.1', -1],
    ['0.4.0-alpha.1', '0.4.0-alpha.beta', -1],
    ['0.4.0-alpha.beta', '0.4.0-beta', -1],
    ['0.4.0-beta.2', '0.4.0-beta.11', -1],
    ['0.4.0-beta.11', '0.4.0-rc.1', -1],
    ['0.4.0-RC.1', '0.4.0-rc.1', -1],
  ] as const)('orders %s against %s', (left, right, expected) => {
    expect(compareSemVer(left, right)).toBe(expected)
    expect(compareSemVer(right, left)).toBe(expected === 0 ? 0 : -expected)
  })

  it.each([
    '',
    'unknown',
    ' 0.4.0-rc.1',
    '0.4.0-rc.1 ',
    'v0.4.0',
    '0.4',
    '00.4.0',
    '0.04.0',
    '0.4.00',
    '0.4.0-',
    '0.4.0+',
    '0.4.0-rc..1',
    '0.4.0-rc.01',
    '0.4.0+meta..1',
    '0.4.0-rc_1',
  ])('rejects malformed version %j instead of guessing an order', (version) => {
    expect(compareSemVer(version, '0.3.0-rc.5')).toBeUndefined()
    expect(compareSemVer('0.4.0-rc.1', version)).toBeUndefined()
    expect(supportsPluginPagesVersion(version)).toBe(false)
  })

  it.each([
    '0.3.0-rc.5',
    '0.3.0-rc.5+local.1',
    '0.3.0-rc.6',
    '0.3.0-rc.10',
    '0.3.0',
    '0.4.0-alpha.1',
    '0.4.0-rc.1',
    '0.4.0-rc.1+sha.abc',
    '0.4.0-rc.2',
    '0.4.0',
    '0.4.1',
    '0.5.0',
    '1.0.0',
  ])('keeps page support open from the rc.5 baseline for %s', (version) => {
    expect(supportsPluginPagesVersion(version)).toBe(true)
  })

  it.each([
    '0.3.0-rc.4',
    '0.3.0-rc.4+build.5',
    '0.3.0-beta.99',
    '0.3.0-0',
    '0.2.99',
    '0.2.3',
    '0.1.2-alpha.1',
  ])('keeps versions below the rc.5 baseline disabled for %s', (version) => {
    expect(supportsPluginPagesVersion(version)).toBe(false)
  })

  it.each([undefined, null, 400, {}, ['0.4.0-rc.1']])(
    'requires a string version instead of coercing %j',
    (version) => {
      expect(supportsPluginPagesVersion(version)).toBe(false)
    },
  )
})
