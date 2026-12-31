export function isPluginLocaleKey(key: string): boolean {
  return /^[A-Za-z0-9-]{1,32}$/u.test(key) && key !== 'constructor' && key !== 'prototype'
}

/** Discard only invalid translations, preserving the fallback required by the UI. */
export function normalizePluginText(value: unknown): PluginLocalizedText | undefined {
  if (typeof value === 'string') return value.length <= 4096 ? value : undefined
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const translations: Record<string, string> = {}
  let fallback: string | undefined
  for (const [key, text] of Object.entries(value)) {
    if (!isPluginLocaleKey(key) || typeof text !== 'string' || text.length > 4096 || !text.trim()) continue
    translations[key] = text
    fallback ??= text
  }
  if (fallback === undefined) return undefined
  return { ...translations, en: translations.en ?? translations.zh ?? fallback }
}

/** Display-only plugin facts, with no host paths or loader configuration. */
export type PluginLocalizedText = string | Readonly<Record<string, string> & { en: string }>
export interface PluginMetadata {
  readonly title?: PluginLocalizedText
  readonly description?: PluginLocalizedText
  readonly icon?: string
  readonly error?: string
}
export function isPluginMetadata(value: unknown): value is PluginMetadata {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const item = value as Record<string, unknown>
  return (
    (item.title === undefined || localized(item.title)) &&
    (item.description === undefined || localized(item.description)) &&
    (item.icon === undefined || typeof item.icon === 'string') &&
    (item.error === undefined || typeof item.error === 'string')
  )
}
function localized(value: unknown): value is PluginLocalizedText {
  if (typeof value === 'string') return true
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const item = value as Record<string, unknown>
  return typeof item.en === 'string' && Object.values(item).every((text) => typeof text === 'string')
}
export function pluginLocalizedText(
  value: PluginLocalizedText | undefined,
  locale: string,
): string | undefined {
  if (value === undefined || typeof value === 'string') return value
  return value[locale.toLowerCase()] ?? value[locale.split('-')[0]!] ?? value.en
}
