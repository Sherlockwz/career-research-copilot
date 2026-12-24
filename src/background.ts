// Service worker：在网页与填写窗口之间传话、响应图标与快捷键、暂存用户改动
import type { Edit, PageField, WidgetRequest } from './lib/types.ts'
import { listVaults, migrateLegacy } from './lib/db.ts'
import { refreshDue } from './lib/refresh.ts'
import { changeEdits, getActiveVault, getMuted, getQueue, migrateSettings, setActiveVault, setMuted } from './lib/store.ts'
import { chooseFile } from './content/choose.ts'

// API Key 存在 storage.local，禁止页面脚本读取
void chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  if (!(await chrome.storage.local.get('migrated')).migrated) {
    const v = await migrateLegacy().catch(() => null)
    if (v && !(await getActiveVault())) await setActiveVault(v.id)
    await chrome.storage.local.set({ migrated: true })
  }
  await migrateSettings(await listVaults())
  if (reason === 'install') await chrome.runtime.openOptionsPage()
  // 安装或更新前就打开的网页也能直接用
  if (reason === 'install' || reason === 'update') {
    for (const t of await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] })) void inject(t.id!).catch(() => {})
  }
})

// 每小时看一眼有没有到期该更新的连接器
void chrome.alarms.get('refresh').then((a) => { if (!a) void chrome.alarms.create('refresh', { delayInMinutes: 5, periodInMinutes: 60 }) })
chrome.runtime.onStartup.addListener(() => void refreshDue())
chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'refresh') void refreshDue() })

const inject = (tabId: number) => chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['content.js'] })
const reqKey = (tabId: number) => `req:${tabId}`

/** 打开填写窗口。窗口只认这里登记过的请求，网页自己嵌入它不会显示任何内容 */
async function open(tabId: number, req: WidgetRequest, near?: unknown) {
  await chrome.storage.session.set({ [reqKey(tabId)]: req })
  const alive = await chrome.tabs.sendMessage(tabId, { type: 'mount', near }, { frameId: 0 })
  if (alive) await chrome.runtime.sendMessage({ type: 'request', tabId }).catch(() => {})
}

async function fromToolbar(tab: chrome.tabs.Tab | undefined, go: boolean) {
  try {
    await inject(tab!.id!)
    await setMuted(new URL(tab!.url!).host, false)
    await open(tab!.id!, { mode: 'fill', go, at: Date.now() })
  } catch { await chrome.runtime.openOptionsPage() }
}
chrome.action.onClicked.addListener((tab) => void fromToolbar(tab, false))
chrome.commands.onCommand.addListener((c, tab) => { if (c === 'fill-page') void fromToolbar(tab, true) })


type Msg =
  | { type: 'edit'; edit: Edit }
  | { type: 'open'; field?: PageField; near?: unknown }
  | { type: 'count'; count: unknown }
  | { type: 'boot' }
  | { type: 'resume' }
  | { type: 'choose'; key: string; file: { name: string; mime: string; data: string } }
  | { type: 'mute' }
  | { type: 'hello' }
  | { type: 'size'; w: number; h: number; x?: number; y?: number }

chrome.runtime.onMessage.addListener((m: Msg, sender, reply) => {
  const tabId = sender.tab?.id
  if (sender.id !== chrome.runtime.id || tabId === undefined) return
  const host = sender.tab?.url ? new URL(sender.tab.url).host : ''
  const run = async (): Promise<unknown> => {
    switch (m.type) {
      case 'edit': {
        const e = m.edit
        return changeEdits((all) => {
          const rest = all.filter((x) => !(x.sig === e.sig && x.host === e.host && x.vaultId === e.vaultId))
          return e.value.trim() ? [...rest, e] : rest
        })
      }
      case 'open':
        return open(tabId, m.field ? { mode: 'pick', field: { ...m.field, id: `${sender.frameId}:${m.field.id}` }, at: Date.now() } : { mode: 'fill', at: Date.now() }, sender.frameId === 0 ? m.near : undefined)
      case 'count':
        return chrome.tabs.sendMessage(tabId, { type: 'count', frameId: sender.frameId, count: m.count }, { frameId: 0 })
      // 网页自己的脚本才能接到的上传框，要在网页那一侧接
      case 'choose': {
        const [r] = await chrome.scripting.executeScript({ target: { tabId, frameIds: [sender.frameId ?? 0] }, world: 'MAIN', func: chooseFile, args: [m.key, m.file] })
        return r?.result
      }
      case 'boot':
        return { muted: (await getMuted()).includes(host), size: (await chrome.storage.local.get('size')).size }
      // 点「添加」后换了一页，或者保存后回到了列表：窗口跟过来
      case 'resume': {
        const q = await getQueue(tabId)
        if (!q || q.host !== host) return
        return open(tabId, { mode: 'fill', go: !!q.go && Date.now() - q.go < 20_000, at: Date.now() })
      }
      case 'size':
        return chrome.storage.local.set({ size: { w: m.w, h: m.h, x: m.x, y: m.y } })
      case 'mute':
        return setMuted(host, true)
      case 'hello': {
        const k = reqKey(tabId)
        const req = (await chrome.storage.session.get(k))[k]
        await chrome.storage.session.remove(k)
        return { tabId, req }
      }
    }
  }
  if (!['edit', 'open', 'count', 'boot', 'resume', 'choose', 'mute', 'hello', 'size'].includes(m.type)) return
  run().then((x) => reply(x ?? null), () => reply(null))
  return true
})
