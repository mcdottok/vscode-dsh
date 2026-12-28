/** Small, dependency-free SemVer 2.0.0 comparison for runtime compatibility gates. */

const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/u
const NUMERIC_IDENTIFIER = /^(?:0|[1-9]\d*)$/u

/** First DSH version whose client module graph exposes the verified plugin-page host contract. */
export const PLUGIN_PAGES_BASELINE_VERSION = '0.3.0-rc.5'

interface PrereleaseIdentifier {
  readonly numeric: boolean
  readonly value: string
}

interface ParsedSemVer {
  readonly core: readonly [string, string, string]
  readonly prerelease: readonly PrereleaseIdentifier[]
}

function parseSemVer(version: string): ParsedSemVer | undefined {
  const match = SEMVER.exec(version)
  if (!match) return undefined
  const prerelease = match[4]
    ? match[4].split('.').map((value) => ({ numeric: NUMERIC_IDENTIFIER.test(value), value }))
    : []
  return { core: [match[1]!, match[2]!, match[3]!], prerelease }
}

function compareNumeric(left: string, right: string): number {
  if (left.length !== right.length) return left.length < right.length ? -1 : 1
  return left === right ? 0 : left < right ? -1 : 1
}

/**
 * Compare two complete SemVer strings, including prerelease precedence. Build metadata
 * is validated but ignored. Returns undefined for anything that is not a valid SemVer;
 * callers must not treat an unparseable value as a compatible version.
 */
export function compareSemVer(left: string, right: string): number | undefined {
  if (typeof left !== 'string' || typeof right !== 'string') return undefined
  const a = parseSemVer(left)
  const b = parseSemVer(right)
  if (!a || !b) return undefined
  for (let index = 0; index < 3; index += 1) {
    const order = compareNumeric(a.core[index]!, b.core[index]!)
    if (order !== 0) return order
  }
  if (a.prerelease.length === 0 || b.prerelease.length === 0) {
    return a.prerelease.length === b.prerelease.length ? 0 : a.prerelease.length === 0 ? 1 : -1
  }
  const shared = Math.min(a.prerelease.length, b.prerelease.length)
  for (let index = 0; index < shared; index += 1) {
    const x = a.prerelease[index]!
    const y = b.prerelease[index]!
    if (x.value === y.value) continue
    if (x.numeric && y.numeric) return compareNumeric(x.value, y.value)
    if (x.numeric !== y.numeric) return x.numeric ? -1 : 1
    return x.value < y.value ? -1 : 1
  }
  return a.prerelease.length === b.prerelease.length ? 0 : a.prerelease.length < b.prerelease.length ? -1 : 1
}

/**
 * Plugin pages require the 0.3.0-rc.5 client module graph shape or newer. Newer
 * versions remain eligible for best-effort protocol probing; this predicate only
 * decides whether the adapter may expose the plugin-page repository.
 */
export function supportsPluginPagesVersion(version: unknown): version is string {
  if (typeof version !== 'string') return false
  const order = compareSemVer(version, PLUGIN_PAGES_BASELINE_VERSION)
  return order !== undefined && order >= 0
}
