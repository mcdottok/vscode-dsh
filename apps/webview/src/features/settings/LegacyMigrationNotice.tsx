import type { ReactElement } from 'react'
import { Icon } from '../../ui/Icon.js'
import type { Translate } from '../../i18n.js'

export const LEGACY_MARKETPLACE_URL =
  'https://marketplace.visualstudio.com/items?itemName=mcdottok.dsh-coding-for-vscode'

export function LegacyMigrationNotice({ t }: { readonly t: Translate }): ReactElement {
  return (
    <section className="dsh-settings__legacy-migration" aria-label={t('settings.legacyMigration.title')}>
      <div className="dsh-settings__legacy-migration-head">
        <Icon name="alert" className="dsh-settings__legacy-migration-icon" />
        <strong className="dsh-settings__legacy-migration-title">
          {t('settings.legacyMigration.title')}
        </strong>
      </div>
      <p className="dsh-settings__legacy-migration-body">{t('settings.legacyMigration.description')}</p>
      <div className="dsh-settings__legacy-migration-actions">
        <a
          className="dsh-button dsh-button--compact dsh-settings__legacy-migration-action"
          href={LEGACY_MARKETPLACE_URL}
          target="_blank"
          rel="noopener noreferrer"
        >
          <Icon name="external-link" />
          {t('settings.legacyMigration.action')}
        </a>
      </div>
    </section>
  )
}
