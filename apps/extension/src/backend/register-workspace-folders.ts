import type { WorkspaceSummary } from '@dsh-vscode/domain'
/** Reading the directory must never register a folder, including after Desktop deletes it. */
export function matchedWorkspaceFolders(
  folders: readonly string[],
  workspaces: readonly WorkspaceSummary[],
  samePath: (left: string, right: string) => boolean,
): readonly WorkspaceSummary[] {
  return workspaces.filter(
    ({ path }) => path !== undefined && folders.some((folder) => samePath(path, folder)),
  )
}
