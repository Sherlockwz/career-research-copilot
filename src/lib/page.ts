// 扩展页面 → 网页的桥：按需注入页面脚本，跨所有 iframe 汇总结果
import type { ApplyItem, ApplyResult, PageField, PageInfo, Track } from './types.ts'
import type { PageApi } from '../content/index.ts'

export const canAccess = (url?: string) => !!url && /^https?:/.test(url) && !/^https:\/\/(chromewebstore\.google\.com|chrome\.google\.com\/webstore)/.test(url)

/** 页面脚本还没就绪（刚更新过扩展等）时补上，已在的不受影响 */
export const ready = (tabId: number) => inject(tabId)
const inject = (tabId: number) => chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['content.js'] })

export async function scan(tabId: number): Promise<{ info: PageInfo; fields: PageField[] }> {
  await inject(tabId)
  const rs = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: () => globalThis.__zhitian?.scan() })
  const fields: PageField[] = []
  let info: PageInfo = { load: 0, host: '', path: '', title: '', heading: '' }
  for (const r of rs.sort((a, b) => a.frameId - b.frameId)) {
    const got = r.result as unknown as Awaited<ReturnType<PageApi['scan']>> | undefined
    if (!got) continue
    if (r.frameId === 0) info = got.info
    fields.push(...got.fields.map((f) => ({ ...f, id: `${r.frameId}:${f.id}` })))
  }
  return { info, fields }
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
    const [r] = await chrome.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, args, func: (i, t, v, h) => globalThis.__zhitian!.apply(i, t, v, h) })
    out.push(...((r.result ?? []) as ApplyResult[]).map((x) => ({ ...x, fieldId: `${frameId}:${x.fieldId}` })))
  }
  return out
}

/** 让页面把还没报上来的修改马上报上来 */
export async function flush(tabId: number): Promise<void> {
  await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: () => globalThis.__zhitian?.flush() })
}
export async function undo(tabId: number): Promise<void> {
  await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: () => globalThis.__zhitian?.undo() })
}
export async function locate(tabId: number, id: string): Promise<void> {
  const [frame, own] = split(id)
  await chrome.scripting.executeScript({ target: { tabId, frameIds: [frame] }, args: [own], func: (x) => globalThis.__zhitian?.locate(x) })
}
export async function fingerprint(tabId: number): Promise<string> {
  const rs = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: () => globalThis.__zhitian?.fingerprint() ?? location.href })
  return rs.map((r) => r.result).join('\n')
}
export async function pageMarkdown(tabId: number, limit: number): Promise<string> {
  await inject(tabId)
  const [r] = await chrome.scripting.executeScript({ target: { tabId }, args: [limit], func: (n) => globalThis.__zhitian?.markdown(n) ?? '' })
  return (r.result as string) ?? ''
}
export async function pageText(tabId: number, limit: number): Promise<string> {
  await inject(tabId)
  const [r] = await chrome.scripting.executeScript({ target: { tabId }, args: [limit], func: (n) => globalThis.__zhitian?.text(n) ?? '' })
  return (r.result as string) ?? ''
}
