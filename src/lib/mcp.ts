// 极简 MCP 客户端（Streamable HTTP）。只调用搜索与读取两类工具，由程序而非模型驱动，省 token 也避免误写。
import type { Source } from './types.ts'
import { getSources, saveSource } from './store.ts'
import { uid } from './vault.ts'

interface Tool { name: string; description?: string; inputSchema?: { properties?: Record<string, { type?: string }>; required?: string[] }; annotations?: { readOnlyHint?: boolean } }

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
  } catch { throw new Error(`连不上数据源 ${s.name || s.url}`) }
  if (r.status === 401) throw new NeedsLogin('数据源需要授权')
  if (!r.ok) throw Object.assign(new Error(`数据源返回错误 ${r.status}`), { status: r.status })
  const got = r.headers.get('mcp-session-id')
  if (got) sessions.set(s.id, got)
  if (notify) return
  const body = await r.text()
  const msgs = r.headers.get('content-type')?.includes('event-stream')
    ? body.split(/\r?\n\r?\n/).map((ev) => ev.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('\n')).filter(Boolean).map((d) => JSON.parse(d))
    : [JSON.parse(body)].flat()
  const m = msgs.find((x) => x.id === id)
  if (!m) throw new Error('数据源没有返回结果')
  if (m.error) throw new Error(`数据源：${m.error.message}`)
  return m.result
}

async function open(s: Source) {
  if (sessions.has(s.id)) return
  await rpc(s, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'zhitian', version: chrome.runtime.getManifest().version } })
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
  if (res.isError) throw new Error(`数据源：${text.slice(0, 200)}`)
  return text || (res.structuredContent ? JSON.stringify(res.structuredContent) : '')
}

/** 从工具列表里认出「搜索」和「读取」。只考虑没有声明会写入的工具 */
export function pickTools(tools: Tool[]): Pick<Source, 'searchTool' | 'searchArg' | 'readTool' | 'readArg' | 'tools'> {
  const safe = tools.filter((t) => t.annotations?.readOnlyHint !== false && !/create|update|delete|write|append|replace|add|move|trash|send/i.test(t.name))
  const props = (t: Tool) => Object.keys(t.inputSchema?.properties ?? {})
  const only = (t: Tool, arg: string) => (t.inputSchema?.required ?? []).every((r) => r === arg)
  const find = (name: RegExp, args: RegExp) => {
    const cands = safe.flatMap((t) => { const arg = props(t).find((p) => args.test(p)); return name.test(t.name) && arg && only(t, arg) ? [{ t, arg }] : [] })
    return cands.sort((a, b) => a.t.name.length - b.t.name.length)[0]
  }
  const s = find(/search|query|find/i, /^(query|q|keywords?|text|search)$/i)
  const r = find(/(^|[-_])(read|fetch|get)$|(read|fetch|get|retrieve).*(page|doc|note|content|file)/i, /^(page_?id|id|doc_?id|document_?id|file_?id|url|uri|ref|path)$/i)
  return { searchTool: s?.t.name ?? '', searchArg: s?.arg ?? '', readTool: r?.t.name ?? '', readArg: r?.arg ?? '', tools: safe.map((t) => t.name) }
}

export async function connect(vaultId: string, name: string, url: string, token: string, oauth?: Source['oauth']): Promise<Source> {
  const id = uid()
  const s: Source = { id, vaultId, kind: 'mcp', name: name || new URL(url).hostname, url, token, oauth, searchTool: '', searchArg: '', readTool: '', readArg: '', tools: [] }
  sessions.delete(id)
  await open(s)
  const { tools } = await rpc(s, 'tools/list', {})
  Object.assign(s, pickTools(tools ?? []))
  if (!s.searchTool) throw new Error('这个 MCP 服务没有可用的搜索工具')
  await saveSource(s)
  return s
}

// ---- 搜索与读取 ----
export interface McpHit { server: Source; id: string; title: string; snippet: string }

const clean = (s: unknown) => String(s ?? '').replace(/[\u0001\u0002]/g, '').replace(/\s+/g, ' ').trim()

export function parseHits(text: string): Omit<McpHit, 'server'>[] {
  let j: any
  try { j = JSON.parse(text) } catch { return text.trim() ? [{ id: '', title: '', snippet: text.slice(0, 3000) }] : [] }
  const list: any[] = Array.isArray(j) ? j : Object.values(j ?? {}).find(Array.isArray) ?? []
  return list.filter((x) => x && typeof x === 'object').map((x) => ({
    id: String(x.pageId ?? x.page_id ?? x.id ?? x.url ?? ''),
    title: clean(x.title ?? x.name ?? x.file?.name),
    snippet: clean([x.snippet ?? x.text ?? x.highlight ?? x.content ?? '', x.file?.name ? `附件：${x.file.name}` : ''].filter(Boolean).join(' ')).slice(0, 600),
  }))
}

export async function search(s: Source, query: string): Promise<McpHit[]> {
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
  const r = await fetch(url, { credentials: 'omit', ...init })
  if (!r.ok) throw new Error(`授权失败（${r.status}）`)
  return r.json()
}

export async function login(url: string): Promise<{ token: string; oauth: Source['oauth'] }> {
  const u = new URL(url)
  const probe = await fetch(url, { method: 'POST', credentials: 'omit', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => null)
  const metaUrl = probe?.headers.get('www-authenticate')?.match(/resource_metadata="([^"]+)"/)?.[1] ?? `${u.origin}/.well-known/oauth-protected-resource${u.pathname}`
  const resource = await json(metaUrl).catch(() => ({ authorization_servers: [u.origin] }))
  const issuer = new URL(resource.authorization_servers?.[0] ?? u.origin)
  const path = issuer.pathname.replace(/\/$/, '')
  const as = await json(`${issuer.origin}/.well-known/oauth-authorization-server${path}`).catch(() => { throw new Error('这个服务不支持网页授权，请改用访问令牌') })
  const redirect = chrome.identity.getRedirectURL('mcp')
  if (!as.registration_endpoint) throw new Error('这个服务不支持自动注册，请改用访问令牌')
  const client = await json(as.registration_endpoint, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: '智填', redirect_uris: [redirect], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }),
  })
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)))
  const state = b64url(crypto.getRandomValues(new Uint8Array(16)))
  const auth = new URL(as.authorization_endpoint)
  const scope = resource.scopes_supported?.filter((x: string) => /read|offline/i.test(x)).join(' ')
  for (const [k, v] of Object.entries({
    response_type: 'code', client_id: client.client_id, redirect_uri: redirect, state, resource: resource.resource ?? url, code_challenge_method: 'S256',
    code_challenge: b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))), ...(scope ? { scope } : {}),
  })) auth.searchParams.set(k, v)
  const back = await chrome.identity.launchWebAuthFlow({ url: auth.href, interactive: true }).catch(() => undefined)
  if (!back) throw new Error('授权已取消')
  const q = new URL(back).searchParams
  if (q.get('state') !== state || !q.get('code')) throw new Error(q.get('error_description') ?? '授权未完成')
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
const refresh = (s: Source) => navigator.locks.request(`zhitian-oauth-${s.id}`, async () => {
  const cur = (await getSources()).find((x) => x.id === s.id) ?? s
  if (cur.token !== s.token || !cur.oauth?.refreshToken) return cur
  const t = await exchange(cur.oauth.tokenEndpoint, cur.oauth.clientId, { grant_type: 'refresh_token', refresh_token: cur.oauth.refreshToken })
    .catch(() => { throw new Error(`「${s.name}」的授权已过期，请删除后重新连接`) })
  const next = { ...cur, ...t }
  await saveSource(next)
  return next
})
async function fresh(s: Source): Promise<Source> {
  const cur = (await getSources()).find((x) => x.id === s.id) ?? s
  return cur.oauth && cur.oauth.expiresAt < Date.now() + 60_000 ? refresh(cur) : cur
}
