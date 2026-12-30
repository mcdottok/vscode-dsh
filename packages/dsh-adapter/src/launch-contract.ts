import { compareSemVer } from '@dsh-vscode/domain'
import { normalizeDshVersion } from './contracts.js'

/** First CLI with --no-open. Protocol adapter registration is independent. */
const WEB_NO_OPEN_BASELINE = '0.1.0-rc.8'

/**
 * The port a DSH Web Profile serves on when no port was chosen.
 *
 * Discovery offers it as a `default-port` candidate, and anything deciding
 * "is an instance I do not own already running?" reads it from here instead of
 * repeating the literal.
 */
export const DEFAULT_DSH_WEB_PORT = 3_080

/**
 * Build the managed Web Profile argument vector for one DSH CLI version.
 *
 * Only non-SemVer builds need an isolated CLI help probe.
 */
export function managedWebArguments(
  version: string,
  port: number,
  probedNoOpen?: boolean,
): readonly string[] {
  const useNoOpen = managedWebNoOpenSupport(version) ?? probedNoOpen === true
  return [
    '--profile',
    'web',
    ...(useNoOpen ? ['--no-open'] : []),
    '--host',
    '127.0.0.1',
    '--port',
    String(port),
  ]
}

/** Undefined means the CLI version could not be compared. */
export function managedWebNoOpenSupport(version: string): boolean | undefined {
  const normalized = normalizeDshVersion(version)
  if (normalized === undefined) return undefined
  const order = compareSemVer(normalized, WEB_NO_OPEN_BASELINE)
  return order === undefined ? undefined : order >= 0
}
