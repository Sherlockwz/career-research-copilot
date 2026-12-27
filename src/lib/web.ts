// 普通网页：抓取正文、用登录状态读取。后台脚本里也要用，所以不依赖 DOM。
import { NeedsLogin } from './mcp.ts'
import { canAccess } from './page.ts'

const ENTITY: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', middot: '·', mdash: '—', ndash: '–', hellip: '…', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’' }
const decode = (s: string) => s.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (all, x, d, n) => { const c = x ? parseInt(x, 16) : +d; return n ? ENTITY[n.toLowerCase()] ?? all : c > 0 && c < 0x110000 ? String.fromCodePoint(c) : '' })
/** 网页源码 → 正文文字 */
export function htmlText(html: string): { title: string; text: string; locked: boolean } {
  const body = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|noscript|svg|nav|footer|iframe|head|template)\b[\s\S]*?<\/\1\s*>/gi, ' ')
  return {
    title: decode(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '').replace(/\s+/g, ' ').trim(),
    text: decode(body.replace(/\s+/g, ' ').replace(/<(?:br|\/?(?:p|div|li|ul|ol|tr|h[1-6]|section|article|table|dt|dd|blockquote|pre|header|main))\b[^>]*>/gi, '\n').replace(/<[^>]+>/g, '')).replace(/[ \t\u00a0]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim(),
    locked: /<input[^>]+type\s*=\s*["']?password/i.test(html),
  }
}

/** 先直接抓取；靠脚本渲染的页面抓不到正文，再用后台标签页打开读取 */
export async function fetchPage(url: string, quiet = false): Promise<{ title: string; text: string }> {
  const r = await fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(20_000) }).catch(() => null)
  if (r?.ok && /html|text/.test(r.headers.get('content-type') ?? '')) {
    const p = htmlText(await r.text())
    if (p.locked && !quiet) return readTab(url)
    if (p.text.length > 300) return { title: p.title.slice(0, 40), text: p.text.slice(0, 40_000) }
  }
  if (quiet || !canAccess(url)) throw new Error('这个地址无法读取')
  return readTab(url)
}

const peek = async (tabId: number) => (await chrome.scripting.executeScript({ target: { tabId }, func: () => ({ title: document.title, text: document.body?.innerText.trim() ?? '', locked: !!document.querySelector('input[type=password]') }) }).catch(() => []))[0]?.result
/** 在后台标签页里打开，用的是浏览器当前的登录状态 */
export async function readTab(url: string): Promise<{ title: string; text: string }> {
  const tab = await chrome.tabs.create({ url, active: false })
  try {
    for (let i = 0; i < 50 && (await chrome.tabs.get(tab.id!)).status !== 'complete'; i++) await new Promise((ok) => setTimeout(ok, 300))
    await new Promise((ok) => setTimeout(ok, 1200))
    const got = await peek(tab.id!)
    const now = (await chrome.tabs.get(tab.id!)).url ?? url
    if (!got || got.locked || (/login|signin|sign-in|sso|passport/i.test(new URL(now).pathname) && now !== url)) throw new NeedsLogin('这个页面需要登录')
    if (got.text.length < 40) throw new Error('网页上没有读到内容')
    return { title: got.title.slice(0, 40), text: got.text.slice(0, 40_000) }
  } finally { await chrome.tabs.remove(tab.id!).catch(() => {}) }
}

/** 在后台标签页里打开，取回源码 */
export async function tabHtml(url: string): Promise<string> {
  const tab = await chrome.tabs.create({ url, active: false })
  try {
    for (let i = 0; i < 40 && (await chrome.tabs.get(tab.id!)).status !== 'complete'; i++) await new Promise((ok) => setTimeout(ok, 300))
    await new Promise((ok) => setTimeout(ok, 800))
    return (await chrome.scripting.executeScript({ target: { tabId: tab.id! }, func: () => document.documentElement.outerHTML }))[0]?.result ?? ''
  } finally { await chrome.tabs.remove(tab.id!).catch(() => {}) }
}

/** 让用户在弹出的窗口里登录，回到目标页面后读取正文 */
export async function signIn(url: string): Promise<{ title: string; text: string }> {
  const win = await chrome.windows.create({ url, type: 'popup', width: 760, height: 820 })
  const id = win?.tabs?.[0]?.id
  if (id === undefined) throw new Error('打不开登录窗口')
  const want = new URL(url)
  for (const end = Date.now() + 10 * 60_000; Date.now() < end; await new Promise((ok) => setTimeout(ok, 700))) {
    const t = await chrome.tabs.get(id).catch(() => null)
    if (!t) throw new Error('登录窗口关掉了，还没有读到内容')
    if (t.status !== 'complete' || !t.url?.startsWith('http')) continue
    const now = new URL(t.url)
    const got = now.origin === want.origin ? await peek(id) : undefined
    if (!got || got.locked || got.text.length < 40 || /login|signin|sign-in|sso|passport|auth/i.test(now.pathname)) continue
    // 登录后常落在首页，再带到要读的那一页
    if (now.pathname.replace(/\/$/, '') !== want.pathname.replace(/\/$/, '')) { await chrome.tabs.update(id, { url }); await new Promise((ok) => setTimeout(ok, 1200)); continue }
    await chrome.tabs.remove(id).catch(() => {})
    return { title: got.title.slice(0, 40), text: got.text.slice(0, 40_000) }
  }
  await chrome.tabs.remove(id).catch(() => {})
  throw new Error('等了十分钟没有登录完成，请重试')
}

