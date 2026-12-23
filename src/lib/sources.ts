// 数据源：MCP 服务（Nootion、Notion……）与普通网页（个人主页、GitHub……）。每个用户各自接入。
import type { Source, Vault } from './types.ts'
import { extract } from './ai.ts'
import { updateVault } from './db.ts'
import { addFiles, parseAll } from './ingest.ts'
import { docCategory } from './match.ts'
import { attachmentLinks, connect, download, login, NeedsLogin, read, search, type McpHit } from './mcp.ts'
import { canAccess } from './page.ts'
import { saveSource } from './store.ts'
import { identify, mergeExtraction, nameMismatch, uid } from './vault.ts'

const DAY = 86_400_000

export const normalizeUrl = (s: string) => new URL(/^https?:\/\//i.test(s.trim()) ? s.trim() : `https://${s.trim()}`).href
const looksMcp = (u: URL) => /\/(mcp|sse)\/?$/.test(u.pathname) || u.hostname.startsWith('mcp.')

/** 粘贴什么地址都行：自动分辨是 MCP 服务还是普通网页 */
export async function addSource(vaultId: string, address: string, token: string, step: (s: string) => void): Promise<Source> {
  const u = new URL(normalizeUrl(address))
  const mcp = async (url: string): Promise<Source> => {
    try { return await connect(vaultId, nameOf(new URL(url)), url, token) } catch (e) {
      if (!(e instanceof NeedsLogin)) throw e
      if (token) throw new Error('访问令牌无效或已过期')
      step('请在弹出的窗口中授权')
      const got = await login(url)
      step('正在连接')
      return connect(vaultId, nameOf(new URL(url)), url, got.token, got.oauth)
    }
  }
  step('正在连接')
  if (looksMcp(u) || token) return mcp(u.pathname === '/' ? `${u.origin}/mcp` : u.href)
  // 只填了域名：可能是 Nootion 这类自带 /mcp 的服务
  if (u.pathname === '/' && (await speaksMcp(`${u.origin}/mcp`))) return mcp(`${u.origin}/mcp`)
  step('正在读取网页')
  const page = await fetchPage(u.href)
  const s: Source = { id: uid(), vaultId, kind: 'web', name: page.title || nameOf(u), url: u.href, text: page.text, at: Date.now(), token: '', searchTool: '', searchArg: '', readTool: '', readArg: '', tools: [] }
  await saveSource(s)
  return s
}

const KNOWN: Record<string, string> = { 'mcp.notion.com': 'Notion', 'github.com': 'GitHub' }
const nameOf = (u: URL) => KNOWN[u.hostname] ?? (/nootion/i.test(u.hostname) ? 'Nootion' : u.hostname.replace(/^www\./, ''))

async function speaksMcp(url: string): Promise<boolean> {
  const r = await fetch(url, { method: 'POST', credentials: 'omit', signal: AbortSignal.timeout(8000), headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'zhitian', version: '1' } } }) }).catch(() => null)
  if (!r) return false
  if (r.status === 401) return /bearer/i.test(r.headers.get('www-authenticate') ?? '')
  return r.ok && (await r.text()).includes('"jsonrpc"')
}

/** 先直接抓取；靠脚本渲染的页面抓不到正文，再用后台标签页打开读取 */
export async function fetchPage(url: string, quiet = false): Promise<{ title: string; text: string }> {
  const r = await fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(20_000) }).catch(() => null)
  if (r?.ok && /html|text/.test(r.headers.get('content-type') ?? '')) {
    const d = new DOMParser().parseFromString(await r.text(), 'text/html')
    d.querySelectorAll('script,style,noscript,svg,nav,footer,iframe').forEach((x) => x.remove())
    d.querySelectorAll('p,div,li,tr,h1,h2,h3,h4,h5,h6,br,section').forEach((x) => x.append('\n'))
    const text = (d.body?.textContent ?? '').replace(/[ \t\u00a0]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim()
    if (text.length > 300) return { title: (d.title || '').trim().slice(0, 40), text: text.slice(0, 40_000) }
  }
  if (quiet || !canAccess(url)) throw new Error('这个地址无法读取')
  const tab = await chrome.tabs.create({ url, active: false })
  try {
    for (let i = 0; i < 50 && (await chrome.tabs.get(tab.id!)).status !== 'complete'; i++) await new Promise((ok) => setTimeout(ok, 300))
    await new Promise((ok) => setTimeout(ok, 1200))
    const [got] = await chrome.scripting.executeScript({ target: { tabId: tab.id! }, func: () => ({ title: document.title, text: document.body.innerText }) })
    const text = (got.result?.text ?? '').trim()
    if (text.length < 40) throw new Error('网页上没有读到内容，可能需要登录')
    return { title: got.result!.title.slice(0, 40), text: text.slice(0, 40_000) }
  } finally { await chrome.tabs.remove(tab.id!).catch(() => {}) }
}

// ---- 查找 ----
/** 截取关键词附近的内容，而不是整页发送。没有命中时返回空 */
export function excerpt(text: string, terms: string[], room = 500): string {
  const lower = text.toLowerCase()
  const spans: [number, number][] = []
  for (const t of terms.flatMap((x) => x.toLowerCase().split(/\s+/)).filter((x) => x.length > 1)) {
    for (let i = lower.indexOf(t), n = 0; i >= 0 && n < 3; i = lower.indexOf(t, i + room), n++) spans.push([Math.max(0, i - 120), Math.min(text.length, i + room - 120)])
  }
  spans.sort((a, b) => a[0] - b[0])
  const merged: [number, number][] = []
  for (const s of spans) { const l = merged.at(-1); if (l && s[0] <= l[1]) l[1] = Math.max(l[1], s[1]); else merged.push([...s]) }
  return merged.map(([a, b]) => text.slice(a, b)).join(' … ').slice(0, 1500)
}

/** 备注里点名了某个数据源时，只查它 */
export function named(sources: Source[], note: string): Source[] {
  const n = note.toLowerCase()
  const hit = sources.filter((s) => n.includes(s.name.toLowerCase()) || (s.kind === 'web' && /主页|网站|网页/.test(note)) || (s.kind === 'mcp' && /笔记/.test(note)))
  return hit.length ? hit : sources
}

const MAX_PAGES = 6
/** 搜索与读取都由程序完成，返回值得给模型看的片段 */
export async function gather(sources: Source[], queries: string[], room = 500): Promise<string[]> {
  const pages = new Map<string, { hit: McpHit; terms: Set<string> }>()
  const failures: Error[] = []
  await Promise.all(sources.filter((s) => s.kind === 'mcp').flatMap((s) => queries.map(async (q) => {
    try {
      for (const h of (await search(s, q)).slice(0, 3)) {
        const k = `${s.id}|${h.id || h.snippet.slice(0, 40)}`
        const e = pages.get(k) ?? { hit: h, terms: new Set<string>() }
        e.terms.add(q)
        pages.set(k, e)
      }
    } catch (e) { failures.push(e as Error) }
  })))
  const web = sources.filter((s) => s.kind === 'web' && s.text).flatMap((s) => { const x = excerpt(s.text!, queries, room); return x ? [`《${s.name}》${x}`] : [] })
  if (!pages.size && !web.length && failures.length) throw failures[0]
  const top = [...pages.values()].sort((a, b) => b.terms.size - a.terms.size).slice(0, MAX_PAGES)
  const notes = await Promise.all(top.map(async ({ hit, terms }) => {
    const text = await read(hit).catch(() => hit.snippet)
    return `《${hit.title}》${excerpt(text, [...terms], room) || text.slice(0, room)}`
  }))
  return [...notes, ...web]
}

/** 网页一周后视为过时，在后台重新读取，不耽误当前填写 */
export function refreshStale(sources: Source[]): void {
  for (const s of sources) {
    if (s.kind !== 'web' || Date.now() - (s.at ?? 0) < 7 * DAY) continue
    void fetchPage(s.url, true).then((p) => saveSource({ ...s, text: p.text, at: Date.now() })).catch(() => {})
  }
}

// ---- 整理进资料 ----
const TOPICS = { person: ['简历', '个人信息', '教育经历', '实习 工作', '项目', '获奖 证书', 'resume'], org: ['公司简介', '营业执照', '产品', '资质', '开户 税号'] }

/** 把数据源里关于这个用户的内容整理进资料，并收下相关附件 */
export async function absorbSource(vault: Vault, s: Source, step: (s: string) => void): Promise<string> {
  let text = s.text ?? ''
  const files: File[] = []
  if (s.kind === 'mcp') {
    step(`正在搜索 ${s.name}`)
    const hits = new Map<string, McpHit>()
    for (const list of await Promise.all(TOPICS[vault.kind].map((q) => search(s, q).catch(() => [])))) for (const h of list.slice(0, 2)) hits.set(h.id || h.snippet, h)
    if (!hits.size) return `${s.name} 里没有搜到相关内容，填表时仍会按需查找`
    step(`正在阅读 ${Math.min(hits.size, 8)} 个页面`)
    const pages = await Promise.all([...hits.values()].slice(0, 8).map(async (h) => ({ h, t: await read(h).catch(() => '') })))
    text = pages.filter((p) => p.t).map((p) => `## ${p.h.title}\n${p.t.slice(0, 6000)}`).join('\n\n')
    const links = pages.flatMap((p) => attachmentLinks(p.t, s.url)).filter((l) => docCategory(l.name)).slice(0, 8)
    for (const l of links) try { files.push(await download(s, l)) } catch { /* 个别附件失败不影响整理 */ }
  }
  if (!text) return '没有读到内容'
  step('正在整理')
  const owner = vault.unnamed ? '' : `资料的主人是「${vault.name}」，只整理属于这个主人的内容\n`
  const ex = await extract(s.name, text, [], owner)
  let other: string | null = null
  let before = 0
  let after = 0
  await updateVault(vault.id, (v) => {
    other = nameMismatch(v, ex)
    if (other) return
    before = size(v)
    identify(v, ex)
    mergeExtraction(v, ex, s.name)
    after = size(v)
  })
  await saveSource({ ...s, at: Date.now() })
  if (other) return `${s.name} 的主人像是「${other}」，没有存入`
  let saved = 0
  if (files.length) {
    const { ids } = await addFiles(vault.id, files)
    saved = ids.length
    await parseAll(ids)
  }
  return `${s.name}：${after > before ? `新增 ${after - before} 项资料` : '没有新的内容'}${saved ? `，收下 ${saved} 份附件` : ''}`
}
const size = (v: Vault) => v.groups.reduce((n, g) => n + Object.values(g.fields).filter(Boolean).length, 0)
