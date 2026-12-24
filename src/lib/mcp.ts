// 极简 MCP 客户端（Streamable HTTP）。调用哪个工具由程序决定而不是模型，省 token；只有用户点了「整理到……」才会写入，写到哪、怎么写都是用户选的。
import type { IndexItem, Source, SourceIndex, Use, UseKind, WriteTool } from './types.ts'
import { getIndex, getSources, saveIndex, saveSource } from './store.ts'
import { uid } from './vault.ts'
import { exclusive } from './wait.ts'

interface Tool { name: string; description?: string; inputSchema?: { properties?: Record<string, { type?: unknown; items?: unknown }>; required?: string[] }; annotations?: { readOnlyHint?: boolean } }

export class NeedsLogin extends Error {}

const sessions = new Map<string, string>()
let seq = 0

async function rpc(s: Source, method: string, params: unknown, notify = false): Promise<any> {
  const h: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }
  if (method !== 'initialize') h['mcp-protocol-version'] = '2025-06-18'
  if (s.token) h.authorization = `Bearer ${s.token}`
  const sid = sessions.get(s.id)
  if (sid) h['mcp-session-id'] = sid
  const id = ++seq
  let r: Response
  try {
    r = await fetch(s.url, { method: 'POST', headers: h, credentials: 'omit', signal: AbortSignal.timeout(30_000), body: JSON.stringify({ jsonrpc: '2.0', ...(notify ? {} : { id }), method, params }) })
  } catch { throw new Error(`连不上连接器 ${s.name || s.url}`) }
  if (r.status === 401) throw new NeedsLogin('连接器需要授权')
  if (!r.ok) throw Object.assign(new Error(`连接器返回错误 ${r.status}`), { status: r.status })
  const got = r.headers.get('mcp-session-id')
  if (got) sessions.set(s.id, got)
  if (notify) return
  const body = await r.text()
  const msgs = r.headers.get('content-type')?.includes('event-stream')
    ? body.split(/\r?\n\r?\n/).map((ev) => ev.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('\n')).filter(Boolean).map((d) => JSON.parse(d))
    : [JSON.parse(body)].flat()
  const m = msgs.find((x) => x.id === id)
  if (!m) throw new Error('连接器没有返回结果')
  if (m.error) throw new Error(`连接器：${m.error.message}`)
  return m.result
}

async function open(s: Source) {
  if (sessions.has(s.id)) return
  await rpc(s, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'shunshou', version: chrome.runtime.getManifest().version } })
  await rpc(s, 'notifications/initialized', {}, true)
  if (!sessions.has(s.id)) sessions.set(s.id, '')
}

async function call(s: Source, name: string, args: unknown): Promise<string> {
  let live = await fresh(s)
  await open(live)
  let res: any
  try { res = await rpc(live, 'tools/call', { name, arguments: args }) } catch (e) {
    if (e instanceof NeedsLogin && live.oauth) live = await refresh(live)
    // 会话过期：重新握手一次
    else if ((e as { status?: number }).status !== 404) throw e
    sessions.delete(s.id)
    await open(live)
    res = await rpc(live, 'tools/call', { name, arguments: args })
  }
  const text = (res.content ?? []).filter((c: { type: string }) => c.type === 'text').map((c: { text: string }) => c.text).join('\n')
  if (res.isError) throw new Error(`连接器：${text.slice(0, 200)}`)
  return text || (res.structuredContent ? JSON.stringify(res.structuredContent) : '')
}

type Picked = Pick<Source, 'searchTool' | 'searchArg' | 'readTool' | 'readArg' | 'tools' | 'spacesTool' | 'listTool' | 'listArg' | 'writes' | 'uses'>
/** 从工具列表里认出搜索、读取、列目录和新建页面。前三类只考虑没有声明会写入的工具 */
export function pickTools(tools: Tool[]): Picked {
  const safe = tools.filter((t) => t.annotations?.readOnlyHint !== false && !/create|update|delete|write|append|replace|add|move|trash|send/i.test(t.name))
  const props = (t: Tool) => Object.keys(t.inputSchema?.properties ?? {})
  const only = (t: Tool, arg: string) => (t.inputSchema?.required ?? []).every((r) => r === arg)
  const find = (name: RegExp, args: RegExp) => {
    const cands = safe.flatMap((t) => { const arg = props(t).find((p) => args.test(p)); return name.test(t.name) && arg && only(t, arg) ? [{ t, arg }] : [] })
    return cands.sort((a, b) => a.t.name.length - b.t.name.length)[0]
  }
  const s = find(/search|query|find/i, /^(query|q|keywords?|text|search)$/i)
  const r = find(/(^|[-_])(read|fetch|get)$|(read|fetch|get|retrieve).*(page|doc|note|content|file)/i, /^(page_?id|id|doc_?id|document_?id|file_?id|url|uri|ref|path)$/i)
  const spaces = safe.find((t) => /list.*(space|team|collection)/i.test(t.name) && !(t.inputSchema?.required ?? []).length)
  const list = safe.find((t) => /list.*(page|doc|note)/i.test(t.name) && (t.inputSchema?.required ?? []).every((r) => /space|team|collection/i.test(r)))
  const writes = tools
    .filter((t) => /create.*(page|note|doc)|capture|(add|save|new).*(note|page|doc)s?$/i.test(t.name) && !/delete|trash|database|row|column|task|comment|github|view/i.test(t.name))
    .map((t): WriteTool => ({ name: t.name, props: t.inputSchema?.properties ?? {}, required: t.inputSchema?.required ?? [] }))
    .filter((w) => writeArgs(w, { title: 't', markdown: 'm', url: 'u', space: 's' }))
    .sort((a, b) => +/capture/i.test(a.name) - +/capture/i.test(b.name))
  const uses = Object.fromEntries((Object.keys(USES) as UseKind[]).flatMap((k) => { const u = pickUse(tools, k); return u ? [[k, u]] : [] })) as Picked['uses']
  return { uses, spacesTool: spaces?.name, listTool: list?.name, listArg: list && Object.keys(list.inputSchema?.properties ?? {}).find((x) => /space|team|collection/i.test(x)), writes, searchTool: s?.t.name ?? '', searchArg: s?.arg ?? '', readTool: r?.t.name ?? '', readArg: r?.arg ?? '', tools: safe.map((t) => t.name) }
}

const PAGE = /^(page_?id|note_?id|doc(ument)?_?id|block_?id|id)$/i
const DB = /^(database_?id|db_?id|data_?source_?id|collection_?id|table_?id)$/i
const VALUES = /^(values|properties|cells|fields)$/i
const BODY = /^(markdown|content|body|text)$/i
/** 每种用法：工具名像什么，必须有哪些参数，另外认得哪些 */
const USES: Record<UseKind, { name: RegExp; not?: RegExp; need: Use['args'] extends infer A ? Partial<Record<keyof A, RegExp>> : never; may?: Partial<Record<keyof Use['args'], RegExp>> }> = {
  append: { name: /append|(add|insert).*(content|block|markdown)/i, not: /row|comment|task/i, need: { page: PAGE, body: BODY } },
  replace: { name: /(replace|rewrite|overwrite|set).*(content|page|body|markdown)/i, not: /row|github|file/i, need: { page: PAGE, body: BODY } },
  attach: { name: /attach|upload/i, need: { page: PAGE, file: /^(file_?)?name$/i, data: /^(data|base64|bytes|content)$/i }, may: { mime: /mime|content_?type/i } },
  db: { name: /(get|describe|read|retrieve).*(database|schema|table)/i, not: /row|query/i, need: { db: DB } },
  rows: { name: /(query|list).*(database|rows?|table)/i, need: { db: DB }, may: { limit: /^(limit|page_?size)$/i } },
  row: { name: /(add|create|insert|new).*(row|record)/i, not: /column/i, need: { db: DB, values: VALUES }, may: { body: BODY } },
  rowEdit: { name: /(update|edit|set).*(row|record)/i, not: /column/i, need: { db: DB, row: /^(row|record|page)_?id$/i, values: VALUES } },
}
function pickUse(tools: Tool[], k: UseKind): Use | undefined {
  const { name, not, need, may } = USES[k]
  for (const t of tools) {
    if (!name.test(t.name) || not?.test(t.name) || /delete|trash|remove/i.test(t.name)) continue
    const props = Object.keys(t.inputSchema?.properties ?? {})
    const args: Record<string, string> = {}
    for (const [role, re] of Object.entries({ ...need, ...may }) as [string, RegExp][]) { const p = props.find((x) => re.test(x) && !Object.values(args).includes(x)); if (p) args[role] = p }
    // 还要别的必填参数的，用不了
    if (Object.keys(need).every((r) => args[r]) && (t.inputSchema?.required ?? []).every((r) => Object.values(args).includes(r))) return { name: t.name, args }
  }
}
/** 用认出来的工具做一件事 */
export async function use(s: Source, k: UseKind, v: Partial<Record<keyof Use['args'], unknown>>): Promise<string> {
  const u = s.uses?.[k]
  if (!u) throw new Error(`「${s.name}」不支持这样写，或授权时只给了只读权限`)
  return call(s, u.name, Object.fromEntries((Object.entries(u.args) as [keyof Use['args'], string][]).flatMap(([role, p]) => (v[role] === undefined ? [] : [[p, v[role]]]))))
}
export interface Column { name: string; type: string; options?: string[] }
/** 数据库有哪些列 */
export async function columnsOf(s: Source, db: string): Promise<Column[]> {
  const j = JSON.parse(await use(s, 'db', { db }))
  return ((j.columns ?? j.properties ?? j.fields ?? []) as any[]).flatMap((c) => (c?.name ? [{ name: String(c.name), type: String(c.type ?? 'text'), ...(Array.isArray(c.options) ? { options: c.options.map((o: any) => String(o?.name ?? o)) } : {}) }] : []))
}
/** 数据库里的行，展开时才读 */
export async function rowsOf(s: Source, db: IndexItem): Promise<IndexItem[]> {
  return rows(await use(s, 'rows', { db: db.id, limit: 100 })).map((x) => ({ id: idOf(x), title: titleOf(x) || clean(Object.values(x.values ?? {}).find((y) => typeof y === 'string')) || '未命名', parent: db.id, space: db.space, kind: 'row' as const })).filter((x) => x.id)
}
/** 读一页的正文；服务在前面附了一段 JSON 说明的，分开来 */
export async function readBody(s: Source, id: string, title: string): Promise<{ head: Record<string, any>; body: string }> {
  const t = await read({ server: s, id, title, snippet: '' })
  const end = t.startsWith('{') ? t.search(/\n}\s*(\n|$)/) : -1
  if (end > 0) try { return { head: JSON.parse(t.slice(0, end + 2)), body: t.slice(end + 2).trim() } } catch { /* 就是正文 */ }
  return { head: {}, body: t.trim() }
}
/** 页面在对方网站上的地址。服务没有给出时，只有认得的才拼得出来 */
export const urlOf = (s: Source, id: string, said = '') => said.match(/https?:\/\/[^\s"')<>]+/)?.[0] ?? (id && s.spacesTool === 'list_spaces' && s.listTool === 'list_pages' ? `${new URL(s.url).origin}/page/${id}` : '')
export const idIn = (said: string) => said.match(/"(?:id|pageId|page_id|rowId)"\s*:\s*"([^"]+)"/)?.[1] ?? ''

export interface NewPage { title: string; markdown: string; url: string; space?: string; parent?: string }
/** 按参数名对号入座；必填参数凑不齐返回 null，说明这个工具用不了 */
export function writeArgs(w: WriteTool, p: NewPage): Record<string, unknown> | null {
  if ((w.props.pages?.type === 'array' || w.props.pages?.items) && w.required.every((r) => r === 'pages')) {
    return { pages: [{ properties: { title: p.title }, content: p.markdown }], ...(p.parent && w.props.parent ? { parent: { type: 'page_id', page_id: p.parent } } : {}) }
  }
  const out: Record<string, unknown> = {}
  const titled = Object.keys(w.props).some((k) => /^(title|name|subject)$/i.test(k))
  let body = false
  for (const k of Object.keys(w.props)) {
    if (/^(title|name|subject)$/i.test(k)) out[k] = p.title
    else if (!body && /(markdown|content|body|text)$/i.test(k)) { out[k] = titled ? p.markdown : `# ${p.title}\n\n${p.markdown}`; body = true }
    else if (/^(source_?)?(url|link)$/i.test(k)) out[k] = p.url
    else if (/parent/i.test(k)) { if (p.parent) out[k] = p.parent }
    else if (/space|team|collection/i.test(k) && p.space) out[k] = p.space
  }
  return body && w.required.every((r) => out[r] !== undefined) ? out : null
}

/** 新建一个页面，返回它的地址（服务没有给出时为空） */
export async function writePage(s: Source, p: NewPage): Promise<{ id: string; url: string }> {
  const tool = (s.writes ?? []).map((w) => ({ w, args: writeArgs(w, p) })).find((x) => x.args)
  if (!tool) throw new Error(`「${s.name}」没有可用的新建工具，或授权时只给了只读权限`)
  const text = await call(s, tool.w.name, tool.args)
  const id = idIn(text)
  const idx = await getIndex(s.id)
  if (id && idx) await saveIndex(s.id, { ...idx, items: [{ id, title: p.title, parent: p.parent, space: p.space }, ...idx.items] })
  return { id, url: urlOf(s, id, text) }
}

/** 重新读一遍工具列表：权限变了、或是旧版本接入的 */
export async function refreshTools(s: Source): Promise<Source> {
  const live = await fresh(s)
  await open(live)
  const { tools } = await rpc(live, 'tools/list', {})
  const next = { ...live, ...pickTools(tools ?? []) }
  await saveSource(next)
  return next
}

// ---- 目录：有哪些空间和页面，不花 token ----
const MAX_ITEMS = 3000
export async function buildIndex(s: Source, broad: string[]): Promise<SourceIndex> {
  const old = new Map(((await getIndex(s.id))?.items ?? []).map((x) => [x.id, x]))
  const spaces = s.spacesTool ? rows(await call(s, s.spacesTool, {}).catch(() => '')).map((x) => ({ id: idOf(x), name: titleOf(x) })).filter((x) => x.id) : []
  const items = new Map<string, IndexItem>()
  const add = (x: any, space?: string) => {
    const id = idOf(x)
    if (!id || items.has(id) || items.size >= MAX_ITEMS) return
    items.set(id, { id, title: titleOf(x) || '未命名', parent: x.parentId ?? x.parent_id ?? undefined, space, ...(/^(folder|database)$/.test(x.kind ?? x.type ?? '') ? { kind: x.kind ?? x.type } : {}), ...(typeof x.icon === 'string' && x.icon.length <= 8 ? { icon: x.icon } : {}), sum: old.get(id)?.sum })
  }
  if (s.listTool) {
    for (const sp of s.listArg ? spaces.slice(0, 20) : [undefined]) for (const x of rows(await call(s, s.listTool, sp ? { [s.listArg!]: sp.id } : {}).catch(() => ''))) add(x, sp?.id)
  } else {
    // 没有列目录的工具，用几个常见的词搜出大概
    const lists = await Promise.all(broad.map((q) => search(s, q).catch(() => [])))
    for (const h of lists.flat()) add({ id: h.id, title: h.title })
  }
  // 之前读过、这次没列出来的也留着
  for (const x of old.values()) if (x.sum && !items.has(x.id) && !s.listTool) items.set(x.id, x)
  // 一下子什么都列不出来，多半是断线或授权过期，别把原来的目录冲掉
  if (!items.size && old.size) throw new Error('没有读到目录，可能是授权过期了')
  const idx = { at: Date.now(), spaces, items: [...items.values()] }
  await saveIndex(s.id, idx)
  return idx
}
/** 页面在目录里的完整路径 */
export function pathOf(idx: SourceIndex, x: IndexItem): string {
  const by = new Map(idx.items.map((i) => [i.id, i]))
  const out = [x.title]
  for (let p = x.parent ? by.get(x.parent) : undefined, i = 0; p && i < 6; p = p.parent ? by.get(p.parent) : undefined, i++) out.unshift(p.title)
  return out.join(' / ')
}

/** 接入，或用新的授权重新连接（传入原来的 id，目录和设置都保留） */
export async function connect(vaultId: string, name: string, url: string, token: string, oauth?: Source['oauth'], id = uid()): Promise<Source> {
  const old = (await getSources()).find((x) => x.id === id)
  const s: Source = { ...(old ? { at: old.at, every: old.every, dest: old.dest } : {}), id, vaultId, kind: 'mcp', name: name || new URL(url).hostname, url, token, oauth, searchTool: '', searchArg: '', readTool: '', readArg: '', tools: [] }
  sessions.delete(id)
  await open(s)
  const { tools } = await rpc(s, 'tools/list', {})
  Object.assign(s, pickTools(tools ?? []))
  if (!s.searchTool && !s.writes?.length) throw new Error('这个 MCP 服务既不能搜索，也不能新建页面，暂时用不上')
  await saveSource(s)
  return s
}

// ---- 搜索与读取 ----
export interface McpHit { server: Source; id: string; title: string; snippet: string }

const clean = (s: unknown) => String(s ?? '').replace(/[\u0001\u0002]/g, '').replace(/\s+/g, ' ').trim()

const listIn = (j: any): any[] => (Array.isArray(j) ? j : (Object.values(j ?? {}).find(Array.isArray) as any[] | undefined) ?? []).filter((x) => x && typeof x === 'object')
const rows = (text: string): any[] => { try { return listIn(JSON.parse(text)) } catch { return [] } }
const idOf = (x: any) => String(x.pageId ?? x.page_id ?? x.id ?? x.url ?? '')
const titleOf = (x: any) => clean(x.title ?? x.name ?? x.file?.name)

export function parseHits(text: string): Omit<McpHit, 'server'>[] {
  let j: any
  try { j = JSON.parse(text) } catch { return text.trim() ? [{ id: '', title: '', snippet: text.slice(0, 3000) }] : [] }
  return listIn(j).map((x) => ({
    id: idOf(x),
    title: titleOf(x),
    snippet: clean([x.snippet ?? x.text ?? x.highlight ?? x.content ?? '', x.file?.name ? `附件：${x.file.name}` : ''].filter(Boolean).join(' ')).slice(0, 600),
  }))
}

export async function search(s: Source, query: string): Promise<McpHit[]> {
  if (!s.searchTool) return []
  return parseHits(await call(s, s.searchTool, { [s.searchArg]: query })).map((h) => ({ ...h, server: s }))
}

export async function read(h: McpHit): Promise<string> {
  if (!h.server.readTool || !h.id) return h.snippet
  return call(h.server, h.server.readTool, { [h.server.readArg]: h.id })
}

/** 页面里引用的同源附件（Nootion 的 /api/attachments/…），用同一个授权下载 */
export function attachmentLinks(markdown: string, serverUrl: string): { name: string; url: string }[] {
  const origin = new URL(serverUrl).origin
  const out = new Map<string, string>()
  for (const m of markdown.matchAll(/\[([^\]]*)\]\(((?:https?:\/\/[^\s)]+)?\/api\/attachments\/[\w-]+)[^)]*\)/g)) {
    const u = new URL(m[2], origin)
    if (u.origin === origin) out.set(u.href, m[1].replace(/^[^\p{L}\p{N}]+/u, '') || '附件')
  }
  return [...out].map(([url, name]) => ({ url, name }))
}
export async function download(s: Source, link: { name: string; url: string }): Promise<File> {
  const live = await fresh(s)
  const r = await fetch(link.url, { headers: live.token ? { authorization: `Bearer ${live.token}` } : {}, credentials: 'omit' })
  if (!r.ok) throw new Error(`下载 ${link.name} 失败（${r.status}）`)
  const b = await r.blob()
  const cd = r.headers.get('content-disposition') ?? ''
  const star = cd.match(/filename\*=UTF-8''([^;]+)/i)?.[1]
  const name = star ? decodeURIComponent(star) : cd.match(/filename="?([^";]+)/i)?.[1] ?? link.name
  return new File([b], name, { type: b.type.split(';')[0] })
}

// ---- OAuth 2.1（PKCE + 动态注册） ----
const b64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '')

async function json(url: string, init?: RequestInit) {
  const r = await fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(20_000), ...init })
  if (!r.ok) {
    const why = await r.json().then((j) => j.error_description ?? j.error ?? j.message ?? '', () => '')
    throw new Error(`授权失败（${r.status}）${typeof why === 'string' && why ? `：${why.slice(0, 160)}` : ''}`)
  }
  return r.json()
}

/** 依次尝试标准规定的几个位置，都没有时按约定的默认路径 */
async function discover(url: string) {
  const u = new URL(url)
  const probe = await fetch(url, { method: 'POST', credentials: 'omit', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: '{}' }).catch(() => null)
  const said = probe?.headers.get('www-authenticate')?.match(/resource_metadata="?([^",\s]+)"?/)?.[1]
  const first = async (urls: string[]) => { for (const x of urls) { const j = await json(x).catch(() => null); if (j) return j } return null }
  const tail = u.pathname.replace(/\/$/, '')
  const resource = (await first([...(said ? [said] : []), `${u.origin}/.well-known/oauth-protected-resource${tail}`, `${u.origin}/.well-known/oauth-protected-resource`])) ?? {}
  const issuer = new URL(resource.authorization_servers?.[0] ?? u.origin)
  const path = issuer.pathname.replace(/\/$/, '')
  const as = await first([
    `${issuer.origin}/.well-known/oauth-authorization-server${path}`, `${issuer.origin}/.well-known/openid-configuration${path}`,
    `${issuer.origin}${path}/.well-known/openid-configuration`, `${issuer.origin}/.well-known/oauth-authorization-server`,
  ]) ?? { authorization_endpoint: `${issuer.origin}/authorize`, token_endpoint: `${issuer.origin}/token`, registration_endpoint: `${issuer.origin}/register` }
  return { resource, as }
}

/**
 * 打开一个普通窗口让用户登录并同意，等它跳回来。
 * 不用 chrome.identity.launchWebAuthFlow：中途任何一步返回错误状态码，它就直接关掉窗口，也不说原因。
 */
async function consent(url: string, redirect: string): Promise<URLSearchParams> {
  const win = await chrome.windows.create({ url, type: 'popup', width: 560, height: 780 })
  const tabId = win?.tabs?.[0]?.id
  if (tabId === undefined) throw new Error('打不开授权窗口')
  const until = Date.now() + 10 * 60_000
  const start = new URL(url)
  let signing = false
  let idle = 0
  let led = 0
  for (;;) {
    await new Promise((ok) => setTimeout(ok, 200))
    // 有的服务会在新标签页里完成登录，所以每个标签页都看
    const back = (await chrome.tabs.query({})).flatMap((t) => [t.pendingUrl, t.url].filter((x): x is string => !!x?.startsWith(redirect)).map((x) => ({ id: t.id!, x })))[0]
    if (back) {
      await chrome.tabs.remove(back.id).catch(() => {})
      if (back.id !== tabId) await chrome.tabs.remove(tabId).catch(() => {})
      return new URL(back.x).searchParams
    }
    const tab = await chrome.tabs.get(tabId).catch(() => null)
    if (!tab) throw new Error('授权窗口关掉了，还没有完成授权')
    // 有的服务（包括 Nootion）登录后会落在首页，忘了回到授权页：停稳后带回去
    const now = tab.status === 'complete' && tab.url?.startsWith('http') ? new URL(tab.url) : undefined
    const step = !!now && /login|sign|auth|sso|passport|2fa|otp|verify|consent|setup|select|account/i.test(now.pathname)
    if (step && now!.pathname !== start.pathname) signing = true
    const astray = !!now && !step && now.origin === start.origin && now.pathname !== start.pathname && (signing || now.pathname === '/')
    idle = astray ? idle + 1 : 0
    if (idle >= 7 && led < 3) { led++; idle = 0; await chrome.tabs.update(tabId, { url }) }
    if (Date.now() > until) { await chrome.tabs.remove(tabId).catch(() => {}); throw new Error('等了十分钟没有完成授权，请重试') }
  }
}

export async function login(url: string): Promise<{ token: string; oauth: Source['oauth'] }> {
  const { resource, as } = await discover(url)
  const redirect = chrome.identity.getRedirectURL('mcp')
  if (!as.registration_endpoint) throw new Error('这个服务不允许应用自动登记，请在它的设置里生成访问令牌，填到下面')
  const client = await json(as.registration_endpoint, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: '顺手', redirect_uris: [redirect], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }),
  }).catch((e) => { throw new Error(/fetch|404|405/.test((e as Error).message) ? '这个服务没有提供网页授权，请改用访问令牌' : (e as Error).message) })
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)))
  const state = b64url(crypto.getRandomValues(new Uint8Array(16)))
  const auth = new URL(as.authorization_endpoint)
  // 读和新建都申请，用户可以在授权页改成只读；删除、管理类的不要
  const scope = (resource.scopes_supported ?? as.scopes_supported)?.filter((x: string) => /read|write|offline|insert|create/i.test(x) && !/delete|admin/i.test(x)).join(' ')
  for (const [k, v] of Object.entries({
    response_type: 'code', client_id: client.client_id, redirect_uri: redirect, state, resource: resource.resource ?? url, code_challenge_method: 'S256',
    code_challenge: b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))), ...(scope ? { scope } : {}),
  })) auth.searchParams.set(k, v)
  const q = await consent(auth.href, redirect)
  if (q.get('error')) throw new Error(q.get('error') === 'access_denied' ? '你在授权页选择了拒绝' : `对方返回：${q.get('error_description') ?? q.get('error')}`)
  if (q.get('state') !== state || !q.get('code')) throw new Error('授权没有完成，请重试')
  return exchange(as.token_endpoint, client.client_id, { grant_type: 'authorization_code', code: q.get('code')!, redirect_uri: redirect, code_verifier: verifier })
}

async function exchange(tokenEndpoint: string, clientId: string, params: Record<string, string>) {
  const t = await json(tokenEndpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: clientId, ...params }) })
  return {
    token: t.access_token as string,
    oauth: { clientId, tokenEndpoint, refreshToken: (t.refresh_token ?? params.refresh_token ?? '') as string, expiresAt: Date.now() + (t.expires_in ?? 3600) * 1000 },
  }
}

// 刷新令牌通常只能用一次，多个页面同时刷新要排队，并先看别人是否已经刷新过
const refresh = (s: Source) => exclusive(`zhitian-oauth-${s.id}`, async () => {
  const cur = (await getSources()).find((x) => x.id === s.id) ?? s
  if (cur.token !== s.token || !cur.oauth?.refreshToken) return cur
  const t = await exchange(cur.oauth.tokenEndpoint, cur.oauth.clientId, { grant_type: 'refresh_token', refresh_token: cur.oauth.refreshToken })
    .catch(() => { throw new Error(`「${s.name}」的授权已过期，请到连接器里重新连接`) })
  const next = { ...cur, ...t }
  await saveSource(next)
  return next
}, 15_000, 30_000)
async function fresh(s: Source): Promise<Source> {
  const cur = (await getSources()).find((x) => x.id === s.id) ?? s
  if (cur.offline) throw new Error(`「${s.name}」还没有授权，请到连接器里重新连接`)
  return cur.oauth && cur.oauth.expiresAt < Date.now() + 60_000 ? refresh(cur) : cur
}
