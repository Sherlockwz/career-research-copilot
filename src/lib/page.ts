// 扩展页面 → 网页的桥：按需注入页面脚本，跨所有 iframe 汇总结果
import type { Adder, ApplyItem, ApplyResult, Mark, PageField, PageInfo, Track } from './types.ts'
import type {} from '../content/index.ts'
import { Late, within } from './wait.ts'

export const canAccess = (url?: string) => !!url && /^https?:/.test(url) && !/^https:\/\/(chromewebstore\.google\.com|chrome\.google\.com\/webstore)/.test(url)

/** 网页正文全部读下来，太长的由后面分批处理 */
export const ALL = 1_000_000
type Got<T> = { frameId: number; result?: T }
/** 上次见过表单的框架。网页里嵌着一直加载不完的广告、地图时，只问这几个 */
const useful = new Map<number, number[]>()
/** 放不进脚本的框架，不必每次都试 */
const bare = new Map<number, Set<string>>()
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

export async function scan(tabId: number): Promise<{ info: PageInfo; fields: PageField[]; adders: Adder[] }> {
  // 已经有脚本的框架直接用，只有出现了新的框架才再放一次
  const known = bare.get(tabId) ?? new Set<string>()
  const read = () => everywhere(tabId, () => (globalThis.__zhitian ? globalThis.__zhitian.scan() : `${performance.timeOrigin}`))
  let rs = await read()
  const lone = () => rs.filter((r) => typeof r.result !== 'object' || !r.result).map((r) => `${r.frameId}|${r.result}`)
  if (!rs.length || lone().some((k) => !known.has(k))) { await ready(tabId); rs = await read(); bare.set(tabId, new Set(lone())) }
  const fields: PageField[] = []
  let info: PageInfo = { load: 0, host: '', path: '', title: '', heading: '' }
  const rules: string[] = []
  const adders: Adder[] = []
  for (const r of rs.sort((a, b) => a.frameId - b.frameId)) {
    const got = r.result
    if (!got || typeof got === 'string') continue
    if (r.frameId === 0) info = got.info
    if (got.fields.length) rules.push(...(got.info.rules ?? []))
    fields.push(...got.fields.map((f) => ({ ...f, id: `${r.frameId}:${f.id}` })))
    adders.push(...got.adders.map((a) => ({ ...a, id: `${r.frameId}:${a.id}` })))
  }
  useful.set(tabId, [...new Set([0, ...fields.map((f) => Number(f.id.split(':')[0]))])])
  return { info: { ...info, rules }, fields, adders }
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
/** 点「添加」，返回多出来几个输入框、是不是弹窗里填 */
export async function add(tabId: number, id: string): Promise<{ added: number; dialog: boolean }> {
  const [frame, own] = split(id)
  const [r] = await within(chrome.scripting.executeScript({ target: { tabId, frameIds: [frame] }, args: [own], func: (x) => globalThis.__zhitian?.add(x) }), 8000, SLOW)
  return (r.result as { added: number; dialog: boolean } | undefined) ?? { added: 0, dialog: false }
}
/** 给页面上的字段画框 */
export async function marks(tabId: number, all: Record<string, Mark>): Promise<void> {
  const by = Map.groupBy(Object.entries(all).map(([id, m]) => [...split(id), m] as const), ([f]) => f)
  for (const frame of new Set([...(useful.get(tabId) ?? [0]), ...by.keys()])) void within(chrome.scripting.executeScript({ target: { tabId, frameIds: [frame] }, args: [Object.fromEntries((by.get(frame) ?? []).map(([, id, m]) => [id, m]))], func: (x) => globalThis.__zhitian?.marks(x) }), 3000, SLOW).catch(() => {})
}
/** 选了上一级，下一级迟迟没有选项：再提醒页面一次 */
export async function nudge(tabId: number, id: string): Promise<void> {
  const [frame, own] = split(id)
  await within(chrome.scripting.executeScript({ target: { tabId, frameIds: [frame] }, args: [own], func: (x) => globalThis.__zhitian?.nudge(x) }), 3000, SLOW).catch(() => {})
}
export async function locate(tabId: number, id: string, edit = false): Promise<void> {
  const [frame, own] = split(id)
  await chrome.scripting.executeScript({ target: { tabId, frameIds: [frame] }, args: [own, edit] as [string, boolean], func: (x, e) => globalThis.__zhitian?.locate(x, e) })
}
/** 平时只问有表单的几个框架，隔几次才全部问一遍：广告、统计之类的框架不用一直打扰 */
let turn = 0
const prints = new Map<number, Map<number, string>>()
export async function fingerprint(tabId: number, all = true): Promise<string> {
  const func = () => globalThis.__zhitian?.fingerprint() ?? location.href
  const whole = all || turn++ % 5 === 0 || !prints.has(tabId)
  // 换了一步，原来的框架可能已经不在了：重新全部问一遍
  const rs = whole ? await everywhere(tabId, func) : await within(chrome.scripting.executeScript({ target: { tabId, frameIds: useful.get(tabId) ?? [0] }, func, injectImmediately: true }), 3000, SLOW).catch((e) => { if (e instanceof Late) throw e; prints.delete(tabId); return everywhere(tabId, func) })
  const had = (!whole && prints.get(tabId)) || new Map<number, string>()
  for (const r of rs) had.set(r.frameId, String(r.result))
  prints.set(tabId, had)
  return [...had].sort((a, b) => a[0] - b[0]).map(([, x]) => x).join('\n')
}
/** 点开才加载的栏目，先逐个点开读一遍再收回去。没成也不耽误读别的 */
async function unfold(tabId: number): Promise<void> {
  await within(chrome.scripting.executeScript({ target: { tabId }, func: () => globalThis.__zhitian?.unfold().then(() => 1) }), 16_000, SLOW).catch(() => {})
}
export async function pageMarkdown(tabId: number, limit: number, pics: string[] = []): Promise<string> {
  await ready(tabId)
  await unfold(tabId)
  const [r] = await chrome.scripting.executeScript({ target: { tabId }, args: [limit, pics] as [number, string[]], func: (n, p) => globalThis.__zhitian?.markdown(n, p) ?? '' })
  return (r.result as string) ?? ''
}
/** main 是正文里的配图，默认带上 */
export interface PageImage { src: string; alt: string; w: number; h: number; main: boolean }
export async function pageImages(tabId: number): Promise<PageImage[]> {
  await ready(tabId)
  const [r] = await chrome.scripting.executeScript({ target: { tabId }, func: () => globalThis.__zhitian?.images() ?? [] })
  return (r.result as PageImage[]) ?? []
}
const FINE = /^image\/(png|jpeg|gif|webp|svg\+xml)$/
/** 取回一张图片。先由扩展取，取不到再让网页自己取；太大的缩小，不常见的格式转成 PNG */
export async function fetchImage(tabId: number, src: string): Promise<Blob> {
  const own = async (u: string) => { const r = await fetch(u, { signal: AbortSignal.timeout(20_000) }); const b = await r.blob(); if (!r.ok || !b.type.startsWith('image/')) throw new Error('不是图片'); return b }
  const b = await own(src).catch(async () => {
    const [r] = await within(chrome.scripting.executeScript({ target: { tabId }, args: [src], func: (x) => globalThis.__zhitian?.bytes(x) }), 20_000, SLOW)
    return own(r.result as string)
  })
  if (FINE.test(b.type) && b.size < 6e6) return b
  const pic = await createImageBitmap(b)
  const k = Math.min(1, 2400 / Math.max(pic.width, pic.height))
  const c = new OffscreenCanvas(Math.round(pic.width * k), Math.round(pic.height * k))
  c.getContext('2d')!.drawImage(pic, 0, 0, c.width, c.height)
  return c.convertToBlob(b.size < 6e6 ? { type: 'image/png' } : { type: 'image/jpeg', quality: 0.88 })
}
/** 让用户在网页上框一块，截下来。按 Esc 返回 null；只点一下就是整个可见区域 */
export async function snip(tabId: number): Promise<{ blob: Blob; near: string } | null> {
  const at = (await chrome.tabs.sendMessage(tabId, { type: 'snip' }, { frameId: 0 })) as { x: number; y: number; w: number; h: number; vw: number; near: string } | null
  if (!at) return null
  try {
    const tab = await chrome.tabs.get(tabId)
    const url = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' })
    const pic = await createImageBitmap(await (await fetch(url)).blob())
    const k = pic.width / at.vw
    const c = new OffscreenCanvas(Math.max(1, Math.round(at.w * k)), Math.max(1, Math.round(at.h * k)))
    c.getContext('2d')!.drawImage(pic, -Math.round(at.x * k), -Math.round(at.y * k))
    return { blob: await c.convertToBlob({ type: 'image/png' }), near: at.near }
  } finally { void chrome.tabs.sendMessage(tabId, { type: 'snipped' }, { frameId: 0 }).catch(() => {}) }
}
export async function pageText(tabId: number, limit: number, /** 折叠着的也打开看 */ all = false): Promise<string> {
  await ready(tabId)
  if (all) await unfold(tabId)
  const [r] = await chrome.scripting.executeScript({ target: { tabId }, args: [limit], func: (n) => globalThis.__zhitian?.text(n) ?? '' })
  return (r.result as string) ?? ''
}
