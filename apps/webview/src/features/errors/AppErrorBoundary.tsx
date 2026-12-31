import type { ErrorInfo, ReactNode } from 'react'
import { Component } from 'react'
import { ContentFlow } from '../../components/common/ContentFlow.js'
import { useI18n } from '../../i18n.js'

export interface AppErrorBoundaryProps {
  readonly children: ReactNode
  readonly section?: 'message' | 'plugins'
}

interface AppErrorBoundaryState {
  readonly failed: boolean
}

export class AppErrorBoundary extends Component<AppErrorBoundaryProps, AppErrorBoundaryState> {
  public override state: AppErrorBoundaryState = { failed: false }

  public static getDerivedStateFromError(): AppErrorBoundaryState {
    return { failed: true }
  }

  public override componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Do not forward error objects or component stacks: they can contain user
    // paths and prompt text. The visible recovery action is sufficient here.
  }

  public override render(): ReactNode {
    if (!this.state.failed) return this.props.children
    if (this.props.section)
      return <SectionFallback section={this.props.section} onRetry={() => this.setState({ failed: false })} />
    return <ErrorFallback />
  }
}

function SectionFallback({
  section,
  onRetry,
}: {
  readonly section: 'message' | 'plugins'
  readonly onRetry: () => void
}): ReactNode {
  const { t } = useI18n()
  return (
    <div role="alert">
      {section === 'message' ? t('errorBoundary.message') : t('errorBoundary.plugins')}{' '}
      <button type="button" onClick={onRetry}>
        {t('errorBoundary.retry')}
      </button>
    </div>
  )
}

function ErrorFallback(): ReactNode {
  const { t } = useI18n()
  return (
    <section className="dsh-error-boundary" role="alert">
      <h1>{t('errorBoundary.title')}</h1>
      <ContentFlow as="p">{t('errorBoundary.description')}</ContentFlow>
      <button type="button" onClick={() => window.location.reload()}>
        {t('errorBoundary.reload')}
      </button>
    </section>
  )
}
