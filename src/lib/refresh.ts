// 按用户设的周期更新连接器：网页重新读正文，MCP 重新列目录。不花 token，也不自动改资料。
import type { Source } from './types.ts'
import { buildIndex, refreshTools } from './mcp.ts'
import { getIndex, getSources, patchSource } from './store.ts'
import { fetchPage, readTab } from './web.ts'

export const BROAD = ['简历', '个人', '项目', '证书', '公司', 'resume', 'project', 'notes']
const DAY = 86_400_000
export const EVERY: [number, string][] = [[-2, '每次使用插件时'], [-1, '每次打开浏览器时'], [1, '每天'], [7, '每周'], [30, '每月'], [0, '只手动更新']]
export const everyOf = (s: Source) => s.every ?? 7
/** opened：这次打开浏览器的时间。using：用户正在用插件，不是后台定时 */
export function isDue(s: Source, { now = Date.now(), opened = 0, using = false } = {}): boolean {
  const every = everyOf(s)
  if (s.offline || !every) return false
  const seen = s.seen ?? s.at ?? 0
  const rest = now - (s.tried ?? 0)
  if (every === -2) return using && rest >= 600_000
  if (every === -1) return seen < opened && rest >= 600_000
  return now - seen >= every * DAY && rest >= DAY / 4
}
/** 浏览器关掉后 session 存储会清空，借此知道这次是什么时候打开的 */
async function openedAt(): Promise<number> {
  const { opened } = (await chrome.storage.session.get('opened')) as { opened?: number }
  if (opened) return opened
  const now = Date.now()
  await chrome.storage.session.set({ opened: now })
  return now
}

/** 更新一个，返回内容有没有变化。同一个不会被几个窗口同时更新 */
export async function refresh(s: Source): Promise<boolean> {
  return navigator.locks.request(`refresh-${s.id}`, { ifAvailable: true }, async (lock) => {
    if (!lock) return false
    await patchSource(s.id, { tried: Date.now() })
    try {
      let news = false
      if (s.kind === 'web') {
        const p = s.signedIn ? await readTab(s.url) : await fetchPage(s.url)
        news = !!s.text && p.text !== s.text
        await patchSource(s.id, { text: p.text })
      } else {
        const old = await getIndex(s.id)
        const before = new Set(old?.items.map((x) => x.id))
        if (!s.writes) await refreshTools(s).catch(() => {})
        const now = await buildIndex((await getSources()).find((x) => x.id === s.id) ?? s, BROAD)
        news = !!old && now.items.some((x) => !before.has(x.id))
      }
      await patchSource(s.id, { seen: Date.now(), trouble: undefined, ...(news ? { news } : {}) })
      return news
    } catch (e) {
      await patchSource(s.id, { trouble: (e as Error).message })
      throw e
    }
  })
}
export const refreshDue = async (sources?: Source[], using = false) => {
  const opened = await openedAt()
  for (const s of (sources ?? (await getSources())).filter((x) => isDue(x, { opened, using }))) await refresh(s).catch(() => {})
}
