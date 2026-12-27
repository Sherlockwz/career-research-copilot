// 连接器：MCP 服务（Nootion、Notion……）与普通网页（个人主页、GitHub……）。每个用户各自接入。
import type { From, IndexItem, Source, SourceIndex, Vault } from './types.ts'
import { choosePages, clip, extract, pairLine, remarkLine, revise, rowFrom, trim } from './ai.ts'
import { listVaults, toBase64, updateVault } from './db.ts'
import { addFiles } from './ingest.ts'
import type { Hand } from './jobs.ts'
import { docCategory } from './match.ts'
import { attachmentLinks, buildIndex, columnsOf, connect, idIn, readBody, urlOf, use, download, login, NeedsLogin, pathOf, read, refreshTools, search, writePage, type McpHit } from './mcp.ts'
import { fitRow, JOIN, keepMedia, mayChange } from './note.ts'
import { ALL, pageMarkdown } from './page.ts'
import { arrange, besides, onlyMarks, type Part, type Pic } from './pics.ts'
import { BROAD } from './refresh.ts'
import { absorbInto } from './review.ts'
import { getIndex, getModels, modelReady, patchSource, saveIndex, saveSource, sourcesOf } from './store.ts'
import { norm } from './text.ts'
import { identify, nameMismatch, owner, uid, whose } from './vault.ts'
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
/** 只读一次的网址：是 MCP 服务就照常接入；网页读出来先不存，整理完再问要不要加进连接器 */
export async function openLink(vaultId: string, address: string, token: string, step: (s: string) => void): Promise<{ s: Source; saved: boolean }> {
  const url = normalizeUrl(address)
  const had = (await sourcesOf(vaultId)).find((x) => x.kind === 'web' && same(x.url, url))
  const s = await attach(vaultId, address, token, step, false)
  if (s.kind === 'mcp') { await patchSource(s.id, { every: -1, seen: Date.now(), tried: Date.now() }); return { s, saved: true } }
  if (!had) return { s, saved: false }
  const p = { text: s.text, seen: Date.now(), tried: Date.now(), trouble: undefined }
  await patchSource(had.id, p)
  return { s: { ...had, ...p }, saved: true }
}
const same = (a: string, b: string) => a.replace(/[/#]+$/, '') === b.replace(/[/#]+$/, '')
async function attach(vaultId: string, address: string, token: string, step: (s: string) => void, save = true): Promise<Source> {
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
  if (save) await saveSource(s)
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
export async function absorbSource(vault: Vault, s: Source, note: string, { step, signal }: Hand, /** 还没加进连接器 */ loose = false): Promise<string> {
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
    const chosen = list.length <= 6 ? list : (await choosePages(s.name, list.map((x, i) => `${i + 1}|${pathOf(at, x).slice(0, 90)}${x.sum ? `|${x.sum.slice(0, 40)}` : ''}`), owner(vault).name, note, signal)).map((n) => list[n - 1])
    read_ = chosen.map((x) => ({ server: s, id: x.id, title: x.title, snippet: '' }))
    if (!read_.length) return note ? `${s.name} 的目录里没有找到和说明相关的页面` : `${s.name} 里没有看到适合填表的内容，可以在备注里说说要整理什么`
    step(`正在阅读 ${read_.length} 个页面`)
    const pages = await Promise.all(read_.map(async (h) => ({ h, t: await read(h).catch(() => '') })))
    text = pages.filter((p) => p.t).map((p) => `## ${p.h.title}\n${p.t}`).join('\n\n')
    const links = pages.flatMap((p) => attachmentLinks(p.t, s.url)).filter((l) => docCategory(l.name)).slice(0, 8)
    for (const l of links) try { files.push(await download(s, l)) } catch { /* 个别附件失败不影响整理 */ }
  }
  if (!text) return '没有读到内容'
  step('正在整理')
  const hint = `${!owner(vault).name ? '' : `资料的主人是「${owner(vault).name}」，只整理属于这个主人的内容\n`}${remarkLine(note)}${s.kind === 'mcp' ? '另外给每个“## 标题”写一句 30 字内的内容概括，放在 "notes":{"标题":"概括"}\n' : ''}`
  const ex = await extract(s.name, text, [], hint + pairLine(vault, text), { notes, signal, on: (r) => step([r.parts > 1 ? `第 ${r.part} / ${r.parts} 部分` : '正在整理', r.found ? `找到 ${r.found} 项` : '', r.last].filter(Boolean).join('，')) })
  signal.throwIfAborted()
  if (idx) {
    const sums = new Map(read_.map((h) => [h.id, notes[h.title]]))
    await saveIndex(s.id, { ...idx, items: idx.items.map((x) => (sums.get(x.id) ? { ...x, sum: sums.get(x.id) } : x)) })
  }
  let other: string | null = null
  let made = 0
  let asked = 0
  const from: From = { kind: 'conn', id: s.id, name: s.name, at: Date.now(), ...(s.kind === 'web' ? { url: s.url } : {}) }
  const taken = (await listVaults()).filter((v) => v.id !== vault.id).map((v) => v.name)
  await updateVault(vault.id, (v) => {
    const n = v.asks?.length ?? 0
    other = nameMismatch(v, ex)
    if (other) v.asks = [...(v.asks ?? []), { id: uid(), from, at: Date.now(), q: `「${s.name}」里写的主人是「${other}」，现有资料是「${whose(v)[0]}」，要存进来吗？`, options: ['是同一个，存进来', '不存'], hold: ex }]
    else { identify(v, ex.groups.find((g) => g.type === 'basic')?.fields.name, ex.kind, taken); made = absorbInto(v, ex, from).length }
    asked = (v.asks?.length ?? 0) - n
    if (loose && !other && mayChange(s.url) && !v.asks?.some((a) => a.join && same(a.join.url, s.url))) v.asks = [...(v.asks ?? []), { id: uid(), from, at: Date.now(), q: '这个网页以后可能会更新，要加进连接器吗？', options: JOIN.map(([t]) => t), join: { ...s, at: Date.now() } }]
  })
  if (!loose) await patchSource(s.id, { at: Date.now(), news: undefined })
  // 附件不自动解析，放到待处理里由用户决定
  const got = files.length ? (await addFiles(vault.id, files)).ids.length : 0
  // 改动和提问自己会显示出来，这里只说看不到的
  return [made || asked ? '' : `${read_.length ? `读了 ${read_.length} 个页面，` : ''}没有新的内容`, ex.note, got ? `带回 ${got} 份附件` : ''].filter(Boolean).join('；')
}

// ---- 把网页整理到连接器 ----
export const writable = (s: Source) => !!s.writes?.length && !s.offline

/** 写法：新建子页面、接在末尾、并进原文；数据库里新增一行、更新一行 */
export type How = 'child' | 'append' | 'merge' | 'row' | 'rowEdit'
export const HOW: Record<How, string> = { child: '新建页面', append: '接在末尾', merge: '并入原文', row: '新增一行', rowEdit: '更新这一行' }
/** 选中的位置能怎么写。item 为空时是空间的根 */
export function ways(s: Source, item?: IndexItem): How[] {
  const u = s.uses ?? {}
  if (item?.kind === 'database') return u.row && u.db ? ['row'] : []
  if (item?.kind === 'row') return [...(u.rowEdit && u.db ? ['rowEdit' as const] : []), ...(u.append ? ['append' as const] : [])]
  return [...(s.writes?.length ? ['child' as const] : []), ...(item && item.kind !== 'folder' ? [...(u.append ? ['append' as const] : []), ...(u.replace && s.readTool ? ['merge' as const] : [])] : [])]
}

/** src 是网页上的图片，按 srcs 里的顺序编号；截图没有 */
export interface Shot extends Pic { name: string; get: () => Promise<Blob> }
export interface Clipping {
  tabId: number
  source: Source
  /** s:空间 或 p:页面 */
  dest: string
  item?: IndexItem
  how: How
  note: string
  info: { host: string; title: string; url: string }
  images: Shot[]
  /** 网页上全部图片的地址，编号就是顺序 */
  srcs?: string[]
  /** 接在页面内容后面的，例如分析结果。没写备注时原样写进去，写了就按备注取舍 */
  extra?: string
}
export interface Clipped { title: string; url: string; path: string; how: How; note?: string; /** 把原文写回去 */ undo?: () => Promise<void> }

export async function clipPage(c: Clipping, step: (s: string) => void, signal: AbortSignal): Promise<Clipped> {
  const { source: s, info, how, note, item } = c
  const smart = modelReady(await getModels())
  if (!smart && (how === 'merge' || how === 'row' || how === 'rowEdit')) throw new Error('先选一个模型')
  step('正在读取页面')
  let text = await pageMarkdown(c.tabId, ALL, c.srcs)
  const beside = besides(text)
  for (const p of c.images) if (p.n) p.near ||= beside.get(p.n)
  text = onlyMarks(text, c.images.flatMap((p) => p.n ?? []))
  if (text.length < 20 && !c.images.length && !c.extra) throw new Error('页面上没有足够的文字')
  signal.throwIfAborted()
  if (c.extra && note && smart) {
    step('正在按备注取舍分析结果')
    c = { ...c, extra: await trim(info.host, c.extra, note, signal).then((x) => (x && !/^##\s*分析/.test(x) ? `## 分析\n\n${x}` : x)).catch((e) => { if (signal.aborted) throw e; return c.extra }) }
  }
  const from = `来源：[${(info.title || info.host).replace(/[[\]]/g, '')}](${info.url})，${new Date().toLocaleDateString('zh-CN')}`
  const idx = await getIndex(s.id)
  const path = item ? (idx ? pathOf(idx, item) : item.title) : idx?.spaces.find((x) => `s:${x.id}` === c.dest)?.name ?? ''
  const base = async () => {
    if (!smart || text.length < 20) return { title: info.title || info.host, markdown: text }
    step('正在整理内容')
    return clip(info, text, note, signal, step)
  }
  let out: Clipped
  let page = item?.id ?? ''
  let lost = 0
  let sent = 0
  let why = ''
  /** 传一张图片，它会排在页面最后；返回附件的编号 */
  const attach = async (p: Shot): Promise<string> => {
    step(`正在传图片 ${++sent}`)
    try {
      const b = await p.get()
      const type = b.type || 'image/png'
      const ext = type.split('/')[1]?.replace('jpeg', 'jpg').replace('svg+xml', 'svg') ?? 'png'
      return idIn(await use(s, 'attach', { page, file: `${p.name.replace(/[\\/:*?"<>|]/g, ' ').slice(0, 60)}.${ext}`, mime: type, data: await toBase64(b) }))
    } catch (e) { lost++; why = (e as Error).message; return '' }
  }
  /** 图片只能加在页面最后，所以写一段文字、传一张图片，再写下一段 */
  const inOrder = async (parts: Part<Shot>[], first: (body: string) => Promise<unknown>) => {
    const whole = !s.uses?.append
    await first(whole ? parts.map((x) => x.text).filter(Boolean).join('\n\n') : parts[0].text)
    for (const [i, p] of parts.entries()) {
      if (i && !whole && p.text) await use(s, 'append', { page, body: p.text }).catch(() => use(s, 'append', { page, body: p.text })).catch((e) => { throw new Error(`只写进去了前面一部分：${(e as Error).message}`) })
      if (p.pic) await attach(p.pic)
    }
  }
  const lay = (md: string) => { const parts = arrange(md, c.images); return c.extra ? [...parts.slice(0, -1), ...(parts.at(-1)!.pic ? [parts.at(-1)!, { text: c.extra }] : [{ text: [parts.at(-1)!.text, c.extra].filter(Boolean).join('\n\n') }])] : parts }
  /** 来源写在最后 */
  const signed = (parts: Part<Shot>[]): Part<Shot>[] => (parts.at(-1)!.pic ? [...parts, { text: from }] : [...parts.slice(0, -1), { text: [parts.at(-1)!.text, from].filter(Boolean).join('\n\n') }])
  if (how === 'child') {
    const p = await base()
    signal.throwIfAborted()
    step(`正在写入 ${s.name}`)
    let got = { id: '', url: '' }
    await inOrder(signed(lay(p.markdown)), async (body) => { got = await writePage(s, { title: p.title, markdown: body, url: info.url, space: item?.space ?? (c.dest.startsWith('s:') ? c.dest.slice(2) : idx?.spaces[0]?.id), parent: item?.id }); page = got.id })
    out = { title: p.title, url: got.url, path, how }
  } else if (how === 'append') {
    const p = await base()
    signal.throwIfAborted()
    step(`正在写入 ${s.name}`)
    let said = ''
    await inOrder(signed(lay(`## ${p.title}\n\n${p.markdown}`)), async (body) => { said = await use(s, 'append', { page, body }) })
    out = { title: item!.title, url: urlOf(s, page, said), path, how }
  } else if (how === 'merge') {
    step(`正在读「${item!.title}」`)
    const { body } = await readBody(s, page, item!.title)
    step('正在合并内容')
    const next = keepMedia(body, await revise(info.host, item!.title, body, text, note, signal, step), new URL(s.url).origin)
    // 没说要删减，结果却短了一大截，多半是模型漏了内容
    if (body.length > 400 && next.length < body.length * 0.7 && !/删|精简|缩短|只留|只要|去掉|重写/.test(note)) throw new Error('模型合并时丢了原来的内容，没有写入。换一个模型，或改用「接在末尾」')
    signal.throwIfAborted()
    step(`正在写入 ${s.name}`)
    const parts = next.includes(info.url) ? lay(next) : signed(lay(next))
    const said = await use(s, 'replace', { page, body: parts.map((x) => x.text).filter(Boolean).join('\n\n') })
    // 原文不能拆开写，中途断了会缺一截：先整页写好、传完图片，再一次把图片挪到位置上
    const ids = new Map<Shot, string>()
    for (const p of parts) if (p.pic) { const id = await attach(p.pic); if (id) ids.set(p.pic, id) }
    if (ids.size) {
      const now = (await readBody(s, page, item!.title)).body.split('\n')
      const at = new Map([...ids].map(([p, id]) => [p, now.findLast((l) => /^\s*!\[[^\]]*\]\([^)]*\)\s*$/.test(l) && l.includes(id))?.trim()]))
      if ([...at.values()].every(Boolean)) await use(s, 'replace', { page, body: parts.flatMap((x) => [x.text, x.pic ? at.get(x.pic) ?? '' : '']).filter(Boolean).join('\n\n') })
    }
    out = { title: item!.title, url: urlOf(s, page, said), path, how, undo: async () => { await use(s, 'replace', { page, body: body || ' ' }) } }
  } else {
    const db = how === 'row' ? page : item!.parent!
    step('正在看数据库有哪些列')
    const cols = await columnsOf(s, db)
    const now = how === 'rowEdit' && s.readTool ? (await readBody(s, page, item!.title)).head.values as Record<string, unknown> | undefined ?? {} : undefined
    step('正在整理内容')
    const got = await rowFrom(info, cols, now, text, note, signal, step)
    const values = fitRow(cols, got.values)
    signal.throwIfAborted()
    if (!Object.keys(values).length) throw new Error('页面里没有能填进这些列的内容')
    step(`正在写入 ${s.name}`)
    const parts = signed(lay(got.markdown))
    let said = ''
    if (how === 'row') await inOrder(parts, async (body) => { said = await use(s, how, { db, values, body }); page = idIn(said) || page })
    else {
      said = await use(s, how, { db, row: page, values })
      if ((got.markdown || c.extra || parts.some((x) => x.pic)) && s.uses?.append) await inOrder(parts, (body) => (body ? use(s, 'append', { page, body }) : Promise.resolve()))
    }
    const title = cols.find((x) => x.type === 'title')?.name
    out = { title: how === 'row' ? String((title && values[title]) || info.title || info.host) : item!.title, url: urlOf(s, page, said), path, how, note: `填了 ${Object.keys(values).join('、')}`, ...(now && Object.keys(now).length ? { undo: async () => { await use(s, 'rowEdit', { db, row: page, values: Object.fromEntries(Object.keys(values).map((k) => [k, now[k] ?? null])) }) } } : {}) }
  }
  if (lost) out.note = [out.note, `${lost} 张图片没有传上去：${why}`].filter(Boolean).join('；')
  await patchSource(s.id, { dest: c.dest })
  return out
}
export { refreshTools }
