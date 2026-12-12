import * as vscode from 'vscode'
import type { BackendService } from '@dsh-vscode/application'
import {
  AdvancedAgentUseCases,
  EditorContextUseCases,
  ExportUseCases,
  InteractionUseCases,
  ModelSettingsUseCases,
  NavigationUseCases,
  ProviderSettingsUseCases,
  SessionUseCases,
  SettingsUseCases,
  WorkspaceUseCases,
} from '@dsh-vscode/application'
import { AttachmentStore } from '../attachments/attachment-store.js'
import { EditorContextProvider } from '../editor/editor-context-provider.js'
import { NavigationService } from '../navigation/navigation-service.js'
export interface UseCasesAssemblyDependencies {
  readonly backendService: BackendService
  readonly context: vscode.ExtensionContext
}

export interface UseCasesAssembly {
  readonly workspaceUseCases: WorkspaceUseCases
  readonly sessionUseCases: SessionUseCases
  readonly modelUseCases: ModelSettingsUseCases
  readonly interactionUseCases: InteractionUseCases
  readonly settingsUseCases: SettingsUseCases
  readonly providerSettingsUseCases: ProviderSettingsUseCases
  readonly advancedUseCases: AdvancedAgentUseCases
  readonly exportUseCases: ExportUseCases
  readonly attachmentTokens: AttachmentStore
  readonly editorContextProvider: EditorContextProvider
  readonly editorContextUseCases: EditorContextUseCases
  readonly navigationUseCases: NavigationUseCases
}

/** Instantiate the backend-backed use cases and the workspace-local stores. */
export function createUseCasesAssembly(deps: UseCasesAssemblyDependencies): UseCasesAssembly {
  const { backendService } = deps
  const workspaceUseCases = new WorkspaceUseCases(backendService)
  const sessionUseCases = new SessionUseCases(backendService)
  const modelUseCases = new ModelSettingsUseCases(backendService)
  const interactionUseCases = new InteractionUseCases(backendService)
  const settingsUseCases = new SettingsUseCases(backendService)
  const providerSettingsUseCases = new ProviderSettingsUseCases(backendService)
  const advancedUseCases = new AdvancedAgentUseCases(backendService)
  const exportUseCases = new ExportUseCases(backendService)
  const attachmentTokens = new AttachmentStore()
  const editorContextProvider = new EditorContextProvider({ commands: vscode.commands })
  const editorContextUseCases = new EditorContextUseCases(editorContextProvider)
  const navigationService = new NavigationService()
  const navigationUseCases = new NavigationUseCases(navigationService)
  return {
    workspaceUseCases,
    sessionUseCases,
    modelUseCases,
    interactionUseCases,
    settingsUseCases,
    providerSettingsUseCases,
    advancedUseCases,
    exportUseCases,
    attachmentTokens,
    editorContextProvider,
    editorContextUseCases,
    navigationUseCases,
  }
}
