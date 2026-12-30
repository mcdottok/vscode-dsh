import { describe, expect, it } from 'vitest'

import { managedWebArguments, managedWebNoOpenSupport } from '../src/launch-contract.js'

describe('managed Web Profile launch contract', () => {
  it.each([
    ['0.0.1-rc.1', false],
    ['0.0.1-rc.2', false],
    ['0.0.1-rc.5', false],
    ['0.1.0-rc.2', false],
    ['0.1.0-rc.3', false],
    ['0.1.0-rc.6', false],
    ['0.1.0-rc.7', false],
    ['0.1.0-rc.8', true],
    ['0.1.1-rc.1', true],
    ['0.1.1-rc.2', true],
    ['0.1.2-rc.1', true],
    ['0.1.2-alpha.1', true],
    ['0.1.2-alpha.2', true],
    ['0.1.2-alpha.3', true],
    ['0.1.2-alpha.4', true],
    ['0.1.2-alpha.5', true],
    ['0.1.3-alpha.1', true],
    ['0.1.3-alpha.2', true],
    ['0.1.5-alpha.1', true],
    ['0.1.5-alpha.2', true],
    ['0.1.5-rc.1', true],
    ['0.1.5-rc.2', true],
    ['0.1.5-rc.3', true],
    ['0.1.7-alpha.1', true],
    ['0.1.7-alpha.2', true],
    ['0.1.7-rc.1', true],
    ['0.1.7-rc.2', true],
    ['0.2.0-rc.1', true],
    ['0.2.0-rc.2', true],
    ['0.2.1-alpha.1', true],
    ['0.2.1-alpha.2', true],
    ['0.2.1-rc.2', true],
    ['0.2.1-rc.3', true],
    ['0.2.1-rc.4', true],
    ['0.2.1-rc.5', true],
    ['0.2.2-rc.1', true],
    ['0.2.2-rc.2', true],
    ['0.2.2-rc.3', true],
    ['0.2.2-rc.4', true],
    ['0.2.2-rc.5', true],
    ['0.2.1-rc.6', true],
    ['0.1.0-rc.99', true],
    ['0.1.0-rc.7+local', false],
    ['0.1.0-rc.8+local', true],
    ['0.1.0-rc.10', true],
    ['0.1.0', true],
  ])('uses --no-open according to CLI SemVer: %s', (version, noOpen) => {
    const args = managedWebArguments(version, 4317)

    expect(args).toContain('--profile')
    expect(args).toContain('--host')
    expect(args).toContain('--port')
    expect(args.includes('--no-open')).toBe(noOpen)
  })

  it('normalizes a version label before selecting a versioned flag', () => {
    expect(managedWebArguments('DeepSeek Harness 0.1.0-rc.8', 0)).toContain('--no-open')
    expect(managedWebArguments('DeepSeek Harness 0.2.1-rc.5', 0)).toContain('--no-open')
    expect(managedWebArguments('future-development-build', 0)).not.toContain('--no-open')
  })

  it.each([
    '0.2.1-rc.4',
    '0.2.1-rc.6',
    '0.2.1-rc.8',
    '0.2.2',
    '0.3.2',
    '0.4.0-rc.2',
    '0.4.1-alpha.1',
    '9.0.0-alpha.1',
  ])('uses the %s launch flag independently of protocol support and probe failures', (version) => {
    expect(managedWebNoOpenSupport(version)).toBe(true)
    expect(managedWebArguments(version, 4317, false)).toEqual([
      '--profile',
      'web',
      '--no-open',
      '--host',
      '127.0.0.1',
      '--port',
      '4317',
    ])
  })

  it.each(['future-development-build', '0.4.0-rc.01', ''])(
    'allows the CLI probe to confirm --no-open for an unknown %s',
    (version) => {
      expect(managedWebNoOpenSupport(version)).toBeUndefined()
      expect(managedWebArguments(version, 4317, true)).toContain('--no-open')
      expect(managedWebArguments(version, 4317, false)).not.toContain('--no-open')
    },
  )

  it('keeps known legacy and known supported flags independent of a probe result', () => {
    expect(managedWebNoOpenSupport('0.1.0-rc.7')).toBe(false)
    expect(managedWebArguments('0.1.0-rc.7', 4317, true)).not.toContain('--no-open')
    expect(managedWebNoOpenSupport('0.2.1-rc.5')).toBe(true)
    expect(managedWebArguments('0.2.1-rc.5', 4317, false)).toContain('--no-open')
  })
})
