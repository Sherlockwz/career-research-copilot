// 扩展页面 → 网页的桥：按需注入页面脚本，跨所有 iframe 汇总结果
import type { ApplyItem, ApplyResult, PageField, PageInfo, Track } from './types.ts'
import type {} from '../content/index.ts'
import { Late, within } from './wait.ts'

export const canAccess = (url?: string) => !!url && /^https?:/.test(url) && !/^https:\/\/(chromewebstore\.google\.com|chrome\.google\.com\/webstore)/.test(url)

type Got<T> = { frameId: number; result?: T }
/** 上次见过表单的框架。网页里嵌着一直加载不完的广告、地图时，只问这几个 */
const useful = new Map<number, number[]>()
const SLOW = '网页没有响应，刷新页面后再试'
/** 在所有框架里执行。有的框架永远不回应：等一会儿就单独去问主页面和有表单的那几个 */
async function everywhere<T>(tabId: number, func: () => T, ms = 3000): Promise<Got<Awaited<T>>[]> {
  type R = Got<Awaited<T>>[]
  try {
    return (await within(chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func, injectImmediately: true }), ms, SLOW)) as R
  } catch (e) {
    if (!(e instanceof Late)) throw e
    const got = await Promise.all((useful.get(tabId) ?? [0]).map((f) => within(chrome.scripting.executeScript({ target: { tabId, frameIds: [f] }, func, injectImmediately: true }), ms, SLOW).catch(() => [])))
    if (!got.flat().length) throw e
    return got.flat() as R
  }
}
/** 页面脚本还没就绪（刚更新过扩展等）时补上，已在的不受影响 */
export async function ready(tabId: number): Promise<void> {
  try { await within(chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['content.js'], injectImmediately: true }), 3000, SLOW) } catch (e) {
    if (!(e instanceof Late)) throw e
    await within(chrome.scripting.executeScript({ target: { tabId, frameIds: useful.get(tabId) ?? [0] }, files: ['content.js'], injectImmediately: true }), 3000, SLOW)
  }
}

export async function scan(tabId: number): Promise<{ info: PageInfo; fields: PageField[] }> {
  await ready(tabId)
  const rs = await everywhere(tabId, () => globalThis.__zhitian?.scan())
  const fields: PageField[] = []
  let info: PageInfo = { load: 0, host: '', path: '', title: '', heading: '' }
  const rules: string[] = []
  for (const r of rs.sort((a, b) => a.frameId - b.frameId)) {
    const got = r.result
    if (!got) continue
    if (r.frameId === 0) info = got.info
    if (got.fields.length) rules.push(...(got.info.rules ?? []))
    fields.push(...got.fields.map((f) => ({ ...f, id: `${r.frameId}:${f.id}` })))
  }
  useful.set(tabId, [...new Set([0, ...fields.map((f) => Number(f.id.split(':')[0]))])])
  return { info: { ...info, rules }, fields }
}

const split = (id: string): [number, string] => [Number(id.split(':')[0]), id.slice(id.indexOf(':') + 1)]

export async function apply(tabId: number, items: ApplyItem[], tracks: Track[], vaultId: string, host: string): Promise<ApplyResult[]> {
  const frames = new Map<number, { items: ApplyItem[]; tracks: Track[] }>()
  const at = (id: string) => { const f = split(id)[0]; if (!frames.has(f)) frames.set(f, { items: [], tracks: [] }); return frames.get(f)! }
  for (const i of items) at(i.fieldId).items.push({ ...i, fieldId: split(i.fieldId)[1] })
  for (const t of tracks) at(t.fieldId).tracks.push({ ...t, fieldId: split(t.fieldId)[1] })
  const out: ApplyResult[] = []
  for (const [frameId, a] of frames) {
    // 参数需可 JSON 序列化，去掉 undefined
    const args = JSON.parse(JSON.stringify([a.items, a.tracks, vaultId, host])) as [ApplyItem[], Track[], string, string]
    const [r] = await within(chrome.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, args, func: (i, t, v, h) => globalThis.__zhitian!.apply(i, t, v, h) }), 60_000, SLOW)
    out.push(...((r.result ?? []) as ApplyResult[]).map((x) => ({ ...x, fieldId: `${frameId}:${x.fieldId}` })))
  }
  return out
}

/** 让页面把还没报上来的修改马上报上来。只等一小会儿，等不到就用已经报上来的 */
export async function flush(tabId: number): Promise<void> {
  await everywhere(tabId, () => globalThis.__zhitian?.flush().then(() => 1), 1500).catch(() => {})
}
export async function undo(tabId: number): Promise<void> {
  await everywhere(tabId, () => globalThis.__zhitian?.undo())
}
/** 用户核对过、说没问题的 */
export async function confirm(tabId: number, ids: string[]): Promise<void> {
  const by = Map.groupBy(ids.map(split), ([f]) => f)
  for (const [frame, xs] of by) await within(chrome.scripting.executeScript({ target: { tabId, frameIds: [frame] }, args: [xs.map(([, x]) => x)], func: (x) => globalThis.__zhitian?.confirm(x) }), 3000, SLOW)
}
export async function locate(tabId: number, id: string): Promise<void> {
  const [frame, own] = split(id)
  await chrome.scripting.executeScript({ target: { tabId, frameIds: [frame] }, args: [own], func: (x) => globalThis.__zhitian?.locate(x) })
}
export async function fingerprint(tabId: number): Promise<string> {
  const rs = await everywhere(tabId, () => globalThis.__zhitian?.fingerprint() ?? location.href)
  return rs.map((r) => r.result).join('\n')
}
export async function pageMarkdown(tabId: number, limit: number): Promise<string> {
  await ready(tabId)
  const [r] = await chrome.scripting.executeScript({ target: { tabId }, args: [limit], func: (n) => globalThis.__zhitian?.markdown(n) ?? '' })
  return (r.result as string) ?? ''
}
export async function pageText(tabId: number, limit: number): Promise<string> {
  await ready(tabId)
  const [r] = await chrome.scripting.executeScript({ target: { tabId }, args: [limit], func: (n) => globalThis.__zhitian?.text(n) ?? '' })
  return (r.result as string) ?? ''
}
