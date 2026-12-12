import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SESSION_FILTER,
  isFilteredSessionId,
  isSessionFilterTypo,
  normalizeSessionFilter,
  parseSessionFilters,
  visibleBrowserSession,
} from './session-visibility.js'

describe('session visibility', () => {
  it('falls back to the default fragments only while the setting is unset', () => {
    expect(DEFAULT_SESSION_FILTER).toBe('')
    expect(parseSessionFilters(undefined)).toEqual([])
    expect(parseSessionFilters('')).toEqual([])
  })

  it('canonicalizes fragments into one comparable spelling', () => {
    expect(normalizeSessionFilter(' Mnemon- , , Scratch ')).toBe('mnemon-,scratch')
    expect(parseSessionFilters(' Mnemon- , , Scratch ')).toEqual(['mnemon-', 'scratch'])
  })

  it('separates a deliberate empty filter from a draft that lost every fragment', () => {
    expect(isSessionFilterTypo('')).toBe(false)
    expect(isSessionFilterTypo(' , ')).toBe(true)
    expect(isSessionFilterTypo(',,')).toBe(true)
    expect(isSessionFilterTypo(' scratch ')).toBe(false)
  })

  it('hides a Session when any fragment is part of its identifier', () => {
    expect(isFilteredSessionId('mnemon-run-v1-aa94ed74', ['mnemon-'])).toBe(true)
    expect(isFilteredSessionId('mnemon-run-v1-aa94ed74', [])).toBe(false)
    expect(isFilteredSessionId('session-8dc1', ['mnemon-'])).toBe(false)
  })

  it('uses session metadata before applying optional id filters', () => {
    expect(visibleBrowserSession({ id: 'a', origin: 'subagent', blank: false }, [])).toBe(false)
    expect(visibleBrowserSession({ id: 'a', blank: false }, ['a'])).toBe(false)
    expect(visibleBrowserSession({ id: 'a', blank: false }, [])).toBe(true)
  })
})
