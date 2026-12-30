import type { Locale } from '../../i18n.js'

export interface RecentUpdateEntry {
  readonly version: string
  readonly groups: readonly RecentUpdateGroup[]
}

interface RecentUpdateGroup {
  readonly title: Readonly<Record<Locale, string>>
  readonly highlights: Readonly<Record<Locale, readonly string[]>>
}

/** Curated concise highlights for the latest releases shown in the What's New dialog. */
export const RECENT_UPDATES: readonly RecentUpdateEntry[] = [
  {
    version: '0.2.6',
    groups: [
      {
        title: { zh: '添加聊天引用', en: 'Add references to chat' },
        highlights: {
          zh: [
            '右键文件、文件夹或标签，选择「DSH coding: 添加到聊天」，也可按住 Shift 拖到输入框。若输入框没有高亮，请使用右键菜单。引用不会自动发送或附带文件正文、网页内容或终端输出。',
            '在「设置 → 常规 → 拓展偏好设置」中，可分别关闭右键菜单和拖拽引用。',
          ],
          en: [
            'Right-click a file, folder or tab and choose DSH coding: Add to Chat, or hold Shift while dragging it into the composer. If the composer does not highlight, use the context menu. References do not send automatically or include file contents, page contents or terminal output.',
            'Turn off the menu or drag and drop independently under Settings → General → Extension preferences.',
          ],
        },
      },

      {
        title: { zh: '侧栏插件页面', en: 'Plugin pages in the sidebar' },
        highlights: {
          zh: [
            '从侧栏打开 GitHub 趋势、智能便签等兼容页面。使用 Desktop 时，请先将 dsh-vscode-connect 更新至 0.1.19 或更高版本，再完整重启 DSH Desktop。',
            '在智能便签中编辑标题、正文和颜色。首次编辑时需授权当前页面，删除时需逐次确认。',
            '如需隐藏第三方插件入口，可在「设置 → 常规 → 拓展偏好设置」中关闭「显示第三方插件入口」。',
          ],
          en: [
            'Open compatible pages such as GitHub Trending and Smart Notes in the sidebar. For Desktop, update dsh-vscode-connect to 0.1.19 or later, then fully quit and restart DSH Desktop.',
            'Edit note titles, text, and colors. VS Code asks for permission before the first edit on a page and confirms each deletion.',
            'To hide these entries, turn off Show third-party plugin entries under Settings → General → Extension preferences.',
          ],
        },
      },
      {
        title: { zh: '会话模式与 CLI 启动', en: 'Session modes and CLI startup' },
        highlights: {
          zh: [
            '新版 DSH 默认使用智能体模式。只有一种可选模式时，输入栏会隐藏模式选择器。',
            '修复升级 DSH CLI 后启动时自动弹出浏览器的问题。仍可手动打开网页版。',
          ],
          en: [
            'Newer DSH versions default to Agent mode. The composer hides the mode picker when only one mode is available.',
            'Fixed an issue where upgrading DSH CLI could cause a browser to open at startup. You can still open the Web UI manually.',
          ],
        },
      },
      {
        title: { zh: '连接与显示', en: 'Connection and display' },
        highlights: {
          zh: [
            '修复 Desktop 更新后连接地址和配对密钥同时变化时无法自动重连的问题，以及部分多工作区环境下的侧栏白屏。',
          ],
          en: [
            'Fixed automatic reconnection when a Desktop update changes both the address and pairing key. Also fixed a blank sidebar in some multi-workspace builds.',
          ],
        },
      },
    ],
  },
  {
    version: '0.2.5',
    groups: [
      {
        title: { zh: '发送前先固定选区', en: 'Pin selections before sending' },
        highlights: {
          zh: [
            '选中文字后，点击输入框上方文件名旁的图钉。可以固定多个选区一起发送，未固定的自动选区只保留为草稿。',
            '点击回复下方的「用量」查看本轮明细。右键点击消息中的链接，可复制链接名称或地址。',
          ],
          en: [
            'Select text in the editor and click the pin next to the file name above the composer. You can send several pinned selections together. Unpinned selections stay in the draft.',
            'Click Usage below a reply for a breakdown of that turn, or right-click a link in chat to copy its name or address.',
          ],
        },
      },
      {
        title: { zh: '会话搜索与模型设置', en: 'Session search and model settings' },
        highlights: {
          zh: [
            '连接支持全文搜索的 DSH 后，可按消息内容查找会话。切换团队协作后，新会话会沿用你的选择。',
            '在支持这些功能的 DSH 中，可为工作区添加多个目录、按任务配置辅助模型，或在停止任务后从输入框恢复发送排队消息。',
          ],
          en: [
            'With a compatible DSH version, search sessions by message content and carry your Agent Teams choice over to new sessions.',
            'Where supported, add multiple folders to a workspace, choose auxiliary models by task, and resume queued messages from the composer after stopping a run.',
          ],
        },
      },
      {
        title: { zh: '跨工作区自动化', en: 'Automation across workspaces' },
        highlights: {
          zh: [
            '跨工作区管理自动化任务，搜索时区、分列选择时间或设置 Cron 规则。可预览关联会话，在自动回复前查看触发卡。',
          ],
          en: [
            'Manage tasks across workspaces, search time zones, and schedule runs with the time picker or a Cron rule. Preview linked sessions and see what triggered each automated reply.',
          ],
        },
      },
      {
        title: { zh: '文件与长会话', en: 'Files and long conversations' },
        highlights: {
          zh: [
            '本机会话可预览工作区外的文件和只读差异。回复下方优先显示 DSH 提供的本轮变更，交付文件按名称自动换行。',
            '修复部分大型会话无法打开或加载时断连的问题。向上翻页、重复点击当前会话和回复结束时，阅读位置更稳定。',
          ],
          en: [
            'Preview files and read-only diffs outside the workspace in local sessions. Replies use the DSH change list when available, and shared files wrap to fit the panel.',
            'Fixed failures and disconnects when opening large sessions. Your reading position is more stable when loading older messages, selecting the same session again, or finishing a reply.',
          ],
        },
      },
    ],
  },
  {
    version: '0.2.4',
    groups: [
      {
        title: { zh: '文件变更审阅', en: 'File change review' },
        highlights: {
          zh: [
            '输入框上方新增「待审阅文件变更」条，点击可直接打开 VS Code 双栏对比，支持按文件或全部接受与拒绝。',
            '自动记录写入前快照，拒绝变更时会核对文件内容，避免误覆盖后续手动编辑。',
            '每轮回复底部新增「本轮变更摘要卡」，展开即可查看增删行数、打开宽屏对比或直接定位当前文件。',
          ],
          en: [
            'Review live file edits from the collapsible Pending Changes bar above the composer, open native VS Code diffs, and accept or reject per file or all at once.',
            'Automatic pre-edit snapshots verify file state before reverting so later manual edits are not overwritten.',
            'Each reply with file edits now shows a collapsible Turn Changes card with line totals, wide diff view, inline preview, and quick file open.',
          ],
        },
      },
      {
        title: { zh: '新增', en: 'New' },
        highlights: {
          zh: [
            '支持一键「重启 DSH」并自动恢复连接，覆盖本地托管 CLI 与配合新版 dsh-vscode-connect 连接的 DSH Desktop，内置安装拦截与运行中任务确认保护。',
            '插件市场新增国内 npm 镜像公开目录源与本地缓存复用，并支持按 24 小时发布等待期估算更新可用时间。',
          ],
          en: [
            'Restart DSH with one click and reconnect automatically across extension-managed CLI and DSH Desktop (with the updated dsh-vscode-connect), protected against active installs, hot reloads, and running tasks.',
            'Plugin Marketplace adds a China npm mirror catalog source, reuses local cache across restarts, and estimates update availability around the 24-hour release hold.',
          ],
        },
      },
      {
        title: { zh: '优化', en: 'Improvements' },
        highlights: {
          zh: [
            '加快启动引导与会话列表加载，工作区、未读状态与上次会话并行恢复，历史冷标题在后台异步补全。',
            '优化插件管理布局：「检查更新」归位到已安装列表分组，「实验性插件」默认显示前 6 项并支持平滑展开，「已适配的插件」补充作者与 GitHub 链接。',
            '插件市场后台刷新不再打断分类、排序或翻页，图标缺失时自动回退显示 GitHub 作者头像或名称缩写。',
          ],
          en: [
            'Faster startup and session loading: workspaces, read status, and the previous session restore in parallel while older session titles backfill in the background.',
            'Cleaner Plugins layout: moved Check for Updates into the Installed section, folded Experimental Plugins after the first 6 items with smooth expand/collapse, and added author links to Adapted Plugins.',
            'Background marketplace refreshes no longer interrupt category, sort, or page switches, and missing icons fall back to GitHub owner avatars or initials.',
          ],
        },
      },
      {
        title: { zh: '修复', en: 'Fixes' },
        highlights: {
          zh: [
            '修复会话侧栏加载时当前工作区短暂掉入「其他工作区」的问题，并优化窄侧栏浮层抽屉遮挡引导文案的显示效果。',
            '修复插件市场备用源缺少分类和排序指标、同名仓库遮挡 npm 插件及排序菜单遮挡标签页的问题。',
            '插件操作条遇到短暂超时或断连时改为后台静默重试，不再在输入框上方弹出报错条，仅在连续失败时收口到顶部铃铛通知。',
          ],
          en: [
            'Fixed current workspaces briefly appearing under Other Workspaces during startup loading, and softened background startup text behind the floating sidebar.',
            'Fixed missing categories and sort metrics in fallback marketplace catalogs, duplicate repositories hiding npm plugins, and the sort menu overlapping tabs.',
            'Transient plugin action bar read failures now retry silently with backoff instead of showing a banner above the composer; persistent failures route to the header bell notice.',
          ],
        },
      },
    ],
  },
]
