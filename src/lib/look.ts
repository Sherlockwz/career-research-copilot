// 联网搜索：只在分析网页时、用户点了才用。搜索词只从网页内容和用户写的话来，不带个人资料。
import type { Analysis, Found } from './ai.ts'
import { answerFrom, searchWords } from './ai.ts'
import { closeness, pieces } from './room.ts'
import { fetchPage, htmlText, tabHtml } from './web.ts'

export interface Result { title: string; url: string; text: string }
/** 搜索结果里的地址常包了一层跳转 */
function straight(href: string): string {
  try {
    const u = new URL(href.replace(/&amp;/g, '&'), 'https://www.bing.com/')
    const to = /(^|\.)bing\.com$/.test(u.hostname) && u.searchParams.get('u')
    if (to && to.startsWith('a1')) return new TextDecoder().decode(Uint8Array.from(atob(to.slice(2).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)))
    return /(^|\.)bing\.com$/.test(u.hostname) ? '' : u.href
  } catch { return '' }
}
/** 必应结果页的源码 → 一条条结果 */
export function parseResults(html: string): Result[] {
  return html.split(/<li\b[^>]*class="[^"]*\bb_algo\b[^"]*"[^>]*>/i).slice(1).flatMap((x) => {
    const m = x.match(/<h2\b[^>]*>[\s\S]*?<a\b[^>]*\bhref="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i)
    const url = m ? straight(m[1]) : ''
    if (!m || !/^https?:/.test(url)) return []
    return [{ title: htmlText(m[2]).text.replace(/\s+/g, ' ').slice(0, 120), url, text: htmlText(x.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i)?.[1] ?? '').text.slice(0, 400) }]
  })
}
async function search(words: string, signal: AbortSignal): Promise<Result[]> {
  const url = `https://www.bing.com/search?q=${encodeURIComponent(words)}`
  const r = await fetch(url, { credentials: 'omit', signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) }).catch((e) => { if (signal.aborted) throw e; return null })
  const got = r?.ok ? parseResults(await r.text()) : []
  // 直接取不到结果的，在后台标签页里打开看
  return got.length ? got : parseResults(await tabHtml(url))
}

const plain = (u: string) => u.replace(/^https?:\/\/(www\.)?|[#?].*$|\/$/g, '')
/** 搜、读、归纳。每一条都带着出处，出处里对不上的不要 */
export async function lookUp(info: { host: string; title: string; path: string }, a: Analysis, want: string, step: (s: string) => void, signal: AbortSignal): Promise<Found[]> {
  step('正在想搜什么')
  const words = await searchWords(info, a, want, signal)
  step(`正在搜索「${words[0]}」`)
  const lists = await Promise.allSettled(words.map((w) => search(w, signal)))
  signal.throwIfAborted()
  const hits: Result[] = []
  // 几次搜索轮流取，免得都是同一次的
  for (let i = 0; i < 8; i++) for (const l of lists) { const x = l.status === 'fulfilled' ? l.value[i] : undefined; if (x && hits.length < 6 && plain(x.url) !== plain(info.host + info.path) && !hits.some((h) => plain(h.url) === plain(x.url))) hits.push(x) }
  if (!hits.length) throw new Error(lists.every((l) => l.status === 'rejected') ? '连不上搜索引擎，稍后再试' : '没有搜到相关内容')
  step(`正在读 ${hits.length} 个网页`)
  const about = `${want} ${words.join(' ')}`
  const pages = await Promise.all(hits.map(async (h) => {
    const text = (await fetchPage(h.url, true).catch(() => null))?.text ?? ''
    const parts = pieces(text, 300)
    const near = closeness(parts, about)
    const best = parts.map((_, i) => i).sort((x, y) => near[y] - near[x] || x - y).slice(0, 3).sort((x, y) => x - y)
    return { ...h, text: [h.text, ...best.map((i) => parts[i])].filter(Boolean).join('\n') }
  }))
  signal.throwIfAborted()
  step('正在归纳')
  const got = await answerFrom(info, a, want, pages, signal)
  if (!got.length) throw new Error('搜到的网页里没有有用的内容')
  return got
}
