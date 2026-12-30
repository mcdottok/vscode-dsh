import type { FeatureRequest } from '@dsh-vscode/webview-protocol'
type Drop = Extract<FeatureRequest, { type: 'editor.references.drop' }>['payload']

const internalList = 'application/vnd.code.uri-list'
const internalTypes = [internalList, 'resourceurls', 'codefiles', 'codeeditors', 'terminals']

export function isReferenceDrag(transfer: DataTransfer, shiftKey = false): boolean {
  const types = Array.from(transfer.types, (type) => type.toLowerCase())
  if (types.some((type) => internalTypes.includes(type))) return true
  if (types.includes('files')) return false
  // A cross-frame drag can expose only standard types. While hovering, the
  // actual strings are protected until drop. Never read them in dragover.
  return types.includes('text/uri-list') || (shiftKey && (types.includes('text/plain') || !types.length))
}

function localUri(value: string): string | undefined {
  if (/[\p{Cc}]/u.test(value)) return undefined
  const windows = /^[a-z]:[\\/]/iu.test(value)
  if (!windows && !/^\/[^/]/u.test(value)) return undefined
  const path = windows ? '/' + value.replaceAll('\\', '/') : value
  const parts = path.split('/')
  if (parts.some((part) => part === '.' || part === '..')) return undefined
  return 'file://' + parts.map((part, i) => (windows && i === 1 ? part : encodeURIComponent(part))).join('/')
}

/** CodeEditors can embed unsaved buffer contents. Only read resource lists. */
export function referenceDrop(transfer: DataTransfer): Drop | undefined {
  const types = new Map(Array.from(transfer.types, (type) => [type.toLowerCase(), type]))
  const source = types.has('terminals')
    ? 'terminals'
    : types.has('codeeditors') && !types.has('codefiles')
      ? 'tabs'
      : 'resources'
  try {
    // VS Code's standard URI list may contain just the first selected item.
    const formats =
      source === 'terminals'
        ? ['terminals']
        : [internalList, 'codefiles', 'resourceurls', 'text/uri-list', 'text/plain']
    for (const format of formats) {
      const type = types.get(format)
      if (!type) continue
      const raw = transfer.getData(type)
      if (!raw) continue
      if (raw.length > 32768) return undefined
      const paths = format === 'codefiles' || format === 'text/plain'
      const values: unknown =
        format === internalList || format === 'text/uri-list' || format === 'text/plain'
          ? raw.split(/\r?\n/u).filter((line) => line && (paths || !line.startsWith('#')))
          : JSON.parse(raw)
      if (!Array.isArray(values)) return undefined
      const uris = new Set<string>()
      for (const value of values) {
        if (typeof value !== 'string') return undefined
        const uri = paths ? localUri(value) : value
        if (!uri || uri.length > 4096 || !/^(file|vscode-browser|vscode-terminal):/u.test(uri))
          return undefined
        uris.add(uri)
        if (uris.size > 8) return undefined
      }
      if (uris.size) return { source, uris: [...uris] }
    }
  } catch {
    return undefined
  }
  return undefined
}
