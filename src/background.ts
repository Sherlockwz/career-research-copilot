// Service worker：只负责打开侧边栏、响应快捷键、暂存用户改动。模型与数据源调用都在扩展页面里进行。
import type { Edit } from './lib/types.ts'
import { migrateLegacy } from './lib/db.ts'
import { changeEdits, getActiveVault, migrateSettings, setActiveVault } from './lib/store.ts'

// API Key 存在 storage.local，禁止页面脚本读取
void chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  await migrateSettings()
  if (!(await chrome.storage.local.get('migrated')).migrated) {
    const v = await migrateLegacy().catch(() => null)
    if (v && !(await getActiveVault())) await setActiveVault(v.id)
    await chrome.storage.local.set({ migrated: true })
  }
  if (reason === 'install') await chrome.runtime.openOptionsPage()
})

chrome.commands.onCommand.addListener((command, tab) => {
  if (command !== 'fill-page' || !tab?.windowId) return
  // open 必须在用户手势内同步调用
  void chrome.sidePanel.open({ windowId: tab.windowId })
  void chrome.storage.session.set({ fillRequest: Date.now() })
})

chrome.runtime.onMessage.addListener((msg: { type: string; edit: Edit }, sender) => {
  if (msg.type !== 'edit' || sender.id !== chrome.runtime.id) return
  const e = msg.edit
  void changeEdits((all) => {
    const rest = all.filter((x) => !(x.sig === e.sig && x.host === e.host && x.vaultId === e.vaultId))
    return e.value.trim() ? [...rest, e] : rest
  })
})
