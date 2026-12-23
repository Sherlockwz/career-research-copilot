// 按用户设的周期更新连接器：网页重新读正文，MCP 重新列目录。不花 token，也不自动改资料。
import type { Source } from './types.ts'
import { buildIndex, refreshTools } from './mcp.ts'
import { getIndex, getSources, patchSource } from './store.ts'
import { fetchPage, readTab } from './web.ts'

export const BROAD = ['简历', '个人', '项目', '证书', '公司', 'resume', 'project', 'notes']
const DAY = 86_400_000
export const EVERY: [number, string][] = [[1, '每天'], [7, '每周'], [30, '每月'], [0, '不自动']]
export const everyOf = (s: Source) => s.every ?? 7
export const isDue = (s: Source, now = Date.now()) =>
  !s.offline && everyOf(s) > 0 && now - (s.seen ?? s.at ?? 0) >= everyOf(s) * DAY && now - (s.tried ?? 0) >= DAY / 4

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
export const refreshDue = async (sources?: Source[]) => { for (const s of (sources ?? (await getSources())).filter((x) => isDue(x))) await refresh(s).catch(() => {}) }
