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
    version: '0.2.7',
    groups: [
      {
        title: { zh: '智能体编队与费用联动', en: 'Agent Team topology and Cost Meter' },
        highlights: {
          zh: [
            '新增「编队」主视图标签页，以带平滑父子连线的紧凑树形拓扑展示主控与多层级子智能体。单击节点原地展开模型、步数、缓存命中与任务进展详情，双击直接进入对应子智能体对话。',
            '启用 dsh-cost-meter 后，编队视图会自动显示单节点与编队累计费用；对话中也可查看本轮费用、会话总额及按操作分类的费用估算，侧边栏用量卡片提前预加载。',
            '开启智能体编队模式时，输入框模型选择器会在模型名与推理挡位之间显示编队图标并高亮推理挡位。',
          ],
          en: [
            'Added a dedicated Team tab with a compact top-down topology graph and curved parent-child connectors. Click any node to expand model, step, cache, and progress details inline, or double-click to open that subagent chat.',
            'With dsh-cost-meter enabled, Team nodes and the header display per-node and total costs alongside turn costs, session totals, category breakdowns, and preloaded sidebar summaries.',
            'When Agent Teams is enabled, the composer model picker shows a team indicator icon and highlights the reasoning effort to match official DSH.',
          ],
        },
      },
      {
        title: { zh: '界面偏好与侧栏体验', en: 'Preferences and sidebar' },
        highlights: {
          zh: [
            '在「设置 → 常规 → 拓展偏好设置」中，可分别开关顶栏快捷会话切换按钮与时间线导航；会话侧栏支持拖动右边缘自由调节宽度（双击恢复默认）。',
            '会话侧栏的「如何删除会话」改为锚定浮层卡片，输入框「完全权限」选择器改为与同栏一致的中性样式。',
          ],
          en: [
            'Toggle the header session switcher button and timeline navigation independently under Settings → General → Extension preferences, and drag the session sidebar edge to resize it (double-click to reset).',
            'Moved the delete-session help text into an anchored popover and aligned the Full Access picker with neutral toolbar styling.',
          ],
        },
      },
      {
        title: { zh: '新版 DSH 与稳定性', en: 'Newer DSH and reliability' },
        highlights: {
          zh: [
            '适配新版 DSH 原生永久删除并保留已释放的历史会话，旧版继续支持 Archive Manager。',
            '改进长会话向上翻页，支持单条消息与插件列表局部重试，并隔离损坏记录和 DSH Desktop 侧边对话等暂不支持的来源。',
          ],
          en: [
            'Added native permanent session deletion for newer DSH versions while preserving released sessions and keeping Archive Manager support for older hosts.',
            'Improved upward paging in long conversations, added isolated retries for message and plugin list errors, and skipped corrupt records or unsupported origins such as DSH Desktop side conversations.',
          ],
        },
      },
    ],
  },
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
]
