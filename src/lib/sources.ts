// 连接器：MCP 服务（Nootion、Notion……）与普通网页（个人主页、GitHub……）。每个用户各自接入。
import type { From, Source, SourceIndex, Vault } from './types.ts'
import { choosePages, clip, extract, pairLine, remarkLine } from './ai.ts'
import { listVaults, updateVault } from './db.ts'
import { addFiles } from './ingest.ts'
import { docCategory } from './match.ts'
import { attachmentLinks, buildIndex, connect, download, login, NeedsLogin, pathOf, read, refreshTools, search, writePage, type McpHit } from './mcp.ts'
import { pageMarkdown } from './page.ts'
import { BROAD } from './refresh.ts'
import { absorbInto } from './review.ts'
import { getIndex, getModels, modelReady, patchSource, saveIndex, saveSource } from './store.ts'
import { norm } from './text.ts'
import { basicOf, identify, nameMismatch, owner, uid } from './vault.ts'
import { fetchPage, signIn } from './web.ts'

const DAY = 86_400_000

export const normalizeUrl = (s: string) => new URL(/^https?:\/\//i.test(s.trim()) ? s.trim() : `https://${s.trim()}`).href
const looksMcp = (u: URL) => /\/(mcp|sse)\/?$/.test(u.pathname) || u.hostname.startsWith('mcp.')

/** 粘贴什么地址都行：自动分辨是 MCP 服务还是普通网页，需要授权就打开对方的授权页。只接入，不读内容 */
export async function addSource(vaultId: string, address: string, token: string, step: (s: string) => void, every = -1): Promise<Source> {
  const s = await attach(vaultId, address, token, step)
  const p = { every, seen: Date.now(), tried: Date.now() }
  await patchSource(s.id, p)
  return { ...s, ...p }
}
async function attach(vaultId: string, address: string, token: string, step: (s: string) => void): Promise<Source> {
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
  // 地址本身就是 MCP；只填了域名时，看它有没有带着 /mcp（Nootion 等自建服务）
  const guess = u.pathname === '/' ? `${u.origin}/mcp` : u.href
  if (await speaksMcp(guess)) return mcp(guess)
  step('正在读取网页')
  let signedIn = false
  const page = await fetchPage(u.href).catch(async (e) => {
    if (!(e instanceof NeedsLogin)) throw e
    step('这个页面要登录，请在弹出的窗口里登录，完成后会自动继续')
    signedIn = true
    return signIn(u.href)
  })
  const s: Source = { id: uid(), vaultId, kind: 'web', name: page.title || nameOf(u), url: u.href, ...(signedIn ? { signedIn } : {}), text: page.text, token: '', searchTool: '', searchArg: '', readTool: '', readArg: '', tools: [] }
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

/** 用新的授权重新连接，目录和已整理的资料都保留 */
export async function reconnect(s: Source, token: string): Promise<Source> {
  if (s.kind === 'web') {
    const page = await fetchPage(s.url).catch((e) => { if (e instanceof NeedsLogin) return signIn(s.url); throw e })
    const next = { ...s, text: page.text, seen: Date.now(), tried: Date.now(), trouble: undefined, offline: undefined }
    await saveSource(next)
    return next
  }
  const got = token ? { token, oauth: undefined } : await login(s.url)
  return connect(s.vaultId, s.name, s.url, got.token, got.oauth, s.id)
}

// ---- 目录 ----
/** 记下连接器里大概有哪些内容，由程序列出，不花 token */
export const indexSource = (s: Source): Promise<SourceIndex | null> => (s.kind === 'mcp' ? buildIndex(s, BROAD) : Promise.resolve(null))

/** 在目录里直接找：标题最重要，其次是读过后记下的概括 */
export function rank(idx: Pick<SourceIndex, 'items'>, queries: string[]): { id: string; title: string; score: number }[] {
  const terms = [...new Set(queries.flatMap((q) => [q, ...q.split(/\s+/)]).map(norm).filter((t) => t.length > 1))]
  return idx.items.map((x) => {
    const [t, s] = [norm(x.title), norm(x.sum ?? '')]
    return { id: x.id, title: x.title, score: terms.reduce((n, k) => n + (t.includes(k) ? 3 : 0) + (s.includes(k) ? 2 : 0), 0) }
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score)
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

/** 备注里点名了某个连接器时，只查它 */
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
  // 目录里已经知道在哪的，直接去读
  for (const s of sources) {
    const idx = s.kind === 'mcp' && s.readTool ? await getIndex(s.id) : null
    if (idx) for (const h of rank(idx, queries).slice(0, 3)) pages.set(`${s.id}|${h.id}`, { hit: { server: s, id: h.id, title: h.title, snippet: '' }, terms: new Set(queries) })
  }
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

// ---- 整理进资料 ----
const TOPICS = { person: ['简历', '个人信息', '教育经历', '实习 工作', '项目', '获奖 证书', 'resume'], org: ['公司简介', '营业执照', '产品', '资质', '开户 税号'] }

/** 按用户说明，把连接器里的相关内容整理进资料。先看目录挑页面，只读挑中的 */
export async function absorbSource(vault: Vault, s: Source, note: string, step: (s: string) => void): Promise<string> {
  let text = s.text ?? ''
  const files: File[] = []
  const notes: Record<string, string> = {}
  let idx: SourceIndex | null = null
  let read_: McpHit[] = []
  if (s.kind === 'mcp') {
    step(`正在看 ${s.name} 里有什么`)
    idx = await getIndex(s.id)
    if (!idx || Date.now() - idx.at > DAY || !idx.items.length) idx = await buildIndex(s, note ? [...note.split(/[\s,，、。；;]+/).filter((x) => x.length > 1).slice(0, 4), ...BROAD] : BROAD)
    // 目录太长时先用说明里的词筛一遍
    const near = new Set(rank(idx, note ? note.split(/[\s,，、。；;的和]+/) : TOPICS[vault.kind]).map((x) => x.id))
    const list = idx.items.length <= 400 ? idx.items : [...idx.items.filter((x) => near.has(x.id)), ...idx.items.filter((x) => !near.has(x.id))].slice(0, 400)
    const at = idx
    const chosen = list.length <= 6 ? list : (await choosePages(s.name, list.map((x, i) => `${i + 1}|${pathOf(at, x).slice(0, 90)}${x.sum ? `|${x.sum.slice(0, 40)}` : ''}`), owner(vault).name, note)).map((n) => list[n - 1])
    read_ = chosen.map((x) => ({ server: s, id: x.id, title: x.title, snippet: '' }))
    if (!read_.length) return note ? `${s.name} 的目录里没有找到和说明相关的页面` : `${s.name} 里没有看到适合填表的内容，可以在备注里说说要整理什么`
    step(`正在阅读 ${read_.length} 个页面`)
    const pages = await Promise.all(read_.map(async (h) => ({ h, t: await read(h).catch(() => '') })))
    text = pages.filter((p) => p.t).map((p) => `## ${p.h.title}\n${p.t.slice(0, 6000)}`).join('\n\n')
    const links = pages.flatMap((p) => attachmentLinks(p.t, s.url)).filter((l) => docCategory(l.name)).slice(0, 8)
    for (const l of links) try { files.push(await download(s, l)) } catch { /* 个别附件失败不影响整理 */ }
  }
  if (!text) return '没有读到内容'
  step('正在整理')
  const hint = `${!owner(vault).name ? '' : `资料的主人是「${owner(vault).name}」，只整理属于这个主人的内容\n`}${remarkLine(note)}${s.kind === 'mcp' ? '另外给每个“## 标题”写一句 30 字内的内容概括，放在 "notes":{"标题":"概括"}\n' : ''}`
  const ex = await extract(s.name, text, [], hint + pairLine(vault, text), notes)
  if (idx) {
    const sums = new Map(read_.map((h) => [h.id, notes[h.title]]))
    await saveIndex(s.id, { ...idx, items: idx.items.map((x) => (sums.get(x.id) ? { ...x, sum: sums.get(x.id) } : x)) })
  }
  let other: string | null = null
  let made = 0
  let asked = 0
  const from: From = { kind: 'conn', id: s.id, name: s.name, at: Date.now() }
  const taken = (await listVaults()).filter((v) => v.id !== vault.id).map((v) => v.name)
  await updateVault(vault.id, (v) => {
    const n = v.asks?.length ?? 0
    other = nameMismatch(v, ex)
    if (other) v.asks = [...(v.asks ?? []), { id: uid(), from, at: Date.now(), q: `「${s.name}」里写的主人是「${other}」，现有资料是「${basicOf(v).name}」，要存进来吗？`, options: ['是同一个，存进来', '不存'], hold: ex }]
    else { identify(v, ex.groups.find((g) => g.type === 'basic')?.fields.name, ex.kind, taken); made = absorbInto(v, ex, from).length }
    asked = (v.asks?.length ?? 0) - n
  })
  await patchSource(s.id, { at: Date.now(), news: undefined })
  // 附件不自动解析，放到待处理里由用户决定
  const got = files.length ? (await addFiles(vault.id, files)).ids.length : 0
  return `${s.name}：${read_.length ? `读了 ${read_.length} 个页面，` : ''}${made ? `改了 ${made} 处资料` : asked ? '' : '没有新的内容'}${asked ? `${made ? '，' : ''}有 ${asked} 个问题要问你` : ''}${got ? `；带回 ${got} 份附件，确认后再解析` : ''}`
}

// ---- 把网页整理到连接器 ----
export const writable = (s: Source) => !!s.writes?.length && !s.offline
/** 可以放到哪里：各个空间的根，或某个页面下面 */
export const places = (idx: SourceIndex | null) => (!idx ? [] : [
  ...idx.spaces.map((x) => ({ id: `s:${x.id}`, label: x.name, hint: '空间' })),
  ...idx.items.map((x) => ({ id: `p:${x.id}`, label: x.title, hint: pathOf(idx, x).split(' / ').slice(0, -1).join(' / ') })),
])
export async function clipPage(tabId: number, s: Source, dest: string, note: string, info: { host: string; title: string; url: string }, step: (s: string) => void, ready?: { title: string; markdown: string }): Promise<{ title: string; url: string }> {
  let page = ready
  if (!page) {
    step('正在读取页面')
    const text = await pageMarkdown(tabId, 40_000)
    if (text.length < 20) throw new Error('页面上没有足够的文字')
    page = { title: info.title || info.host, markdown: text }
    if (modelReady(await getModels())) { step('正在整理内容'); page = await clip(info, text, note) }
  }
  step(`正在写入 ${s.name}`)
  const idx = await getIndex(s.id)
  const item = dest.startsWith('p:') ? idx?.items.find((x) => x.id === dest.slice(2)) : undefined
  const url = await writePage(s, {
    title: page.title, markdown: `${page.markdown}\n\n来源：[${(info.title || info.host).replace(/[[\]]/g, '')}](${info.url})，${new Date().toLocaleDateString('zh-CN')}`, url: info.url,
    space: item?.space ?? (dest.startsWith('s:') ? dest.slice(2) : idx?.spaces[0]?.id), parent: item?.id,
  })
  await patchSource(s.id, { dest })
  return { title: page.title, url }
}
export { refreshTools }
