// 两种通用协议：OpenAI Chat Completions 与 Anthropic Messages。地址任意，兼容官方、中转站和自部署。
import type { Protocol, Provider, TaskKind } from './types.ts'
import { activeModel, addUsage, changeModels, getModels } from './store.ts'

export interface ImagePart { mime: string; data: string }
export interface Ask {
  task: TaskKind
  target: string
  system: string
  user: string
  images?: ImagePart[]
  maxTokens?: number
  signal?: AbortSignal
  /** 测试连接时指定，平时用当前选中的模型 */
  using?: Endpoint
}
export type Endpoint = Pick<Provider, 'protocol' | 'baseUrl' | 'apiKey'> & { model: string }

/** 填到哪一级都行：域名、带 /v1、或完整接口地址 */
export function endpointUrl(protocol: Protocol, baseUrl: string, what: 'chat' | 'models' = 'chat'): string {
  const full = protocol === 'openai' ? '/chat/completions' : '/messages'
  let b = baseUrl.trim().replace(/[?#].*$/, '').replace(/\/+$/, '')
  if (!/^https?:\/\//.test(b)) b = `https://${b}`
  if (b.endsWith(full)) b = b.slice(0, -full.length)
  if (!/\/v\d[^/]*(\/|$)/.test(new URL(b).pathname)) b += '/v1'
  return b + (what === 'chat' ? full : '/models')
}

export const hostOf = (u: string) => { try { return new URL(endpointUrl('openai', u)).host } catch { return u } }

const headers = (p: Protocol, key: string): Record<string, string> =>
  p === 'openai'
    ? { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) }
    : { 'content-type': 'application/json', ...(key ? { 'x-api-key': key } : {}), 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' }

async function explain(r: Response, url: string): Promise<Error> {
  const raw = await r.text()
  let msg = raw
  try { const j = JSON.parse(raw); msg = j.error?.message ?? j.message ?? raw } catch { /* 非 JSON */ }
  const hint = r.status === 401 || r.status === 403 ? 'API Key 无效或无权限' : r.status === 404 ? `接口或模型不存在（${url}）` : r.status === 429 ? '请求过于频繁或额度不足' : r.status >= 500 ? '服务商暂时不可用' : '请求被拒绝'
  return Object.assign(new Error(`${hint}：${String(msg).slice(0, 240)}`), { status: r.status, detail: String(msg) })
}

async function post(url: string, init: RequestInit): Promise<Response> {
  try { return await fetch(url, init) } catch (e) {
    if ((e as Error).name === 'AbortError') throw e
    throw new Error(`连不上 ${new URL(url).host}，请检查地址和网络`)
  }
}

// 各家对可选参数支持不一。被拒绝时去掉对应参数重试，并在本次会话内记住
const unsupported = new Map<string, Set<string>>()

type Body = Record<string, unknown>
const OPTIONAL = ['response_format', 'reasoning_effort', 'output_config', 'chat_template_kwargs', 'max_tokens'] as const
/** 抽取和匹配不需要长篇思考；自己部署的这几类模型默认会先想一大段，又慢又容易把输出挤断 */
const THINKS = /qwen|qwq|glm|deepseek|hunyuan|minimax/i

function buildBody(p: Protocol, e: Endpoint, a: Ask, off: Set<string>): Body {
  const max = a.maxTokens ?? 8000
  if (p === 'openai') {
    const official = new URL(endpointUrl(p, e.baseUrl)).host === 'api.openai.com'
    const content = a.images?.length
      ? [...a.images.map((i) => ({ type: 'image_url', image_url: { url: `data:${i.mime};base64,${i.data}` } })), { type: 'text', text: a.user }]
      : a.user
    const b: Body = { model: e.model, messages: [{ role: 'system', content: a.system }, { role: 'user', content }], stream: false }
    b[official || off.has('max_tokens') ? 'max_completion_tokens' : 'max_tokens'] = max
    if (!off.has('response_format')) b.response_format = { type: 'json_object' }
    if (official && !off.has('reasoning_effort')) b.reasoning_effort = 'low'
    if (!official && THINKS.test(e.model) && !off.has('chat_template_kwargs')) b.chat_template_kwargs = { enable_thinking: false }
    return b
  }
  const content = a.images?.length
    ? [...a.images.map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.mime, data: i.data } })), { type: 'text', text: a.user }]
    : a.user
  // 系统提示词固定不变，标记缓存；抽取与匹配用低推理强度即可
  const b: Body = { model: e.model, max_tokens: max, system: [{ type: 'text', text: a.system, cache_control: { type: 'ephemeral' } }], messages: [{ role: 'user', content }] }
  if (e.model.startsWith('claude-') && !off.has('output_config')) b.output_config = { effort: 'low' }
  return b
}

/** 有的服务不管要不要都按流式返回，把一段一段拼回来 */
function unstream(raw: string): any {
  const parts = raw.split('\n').filter((l) => l.startsWith('data:')).flatMap((l) => { try { return [JSON.parse(l.slice(5))] } catch { return [] } })
  if (!parts.length) return null
  const pick = (k: 'content' | 'reasoning_content') => parts.map((p) => p.choices?.[0]?.delta?.[k] ?? p.choices?.[0]?.message?.[k] ?? '').join('')
  const text = pick('content') || parts.map((p) => p.delta?.text ?? '').join('')
  const usage = parts.findLast((p) => p.usage)?.usage
  return { usage, stop_reason: parts.findLast((p) => p.delta?.stop_reason)?.delta.stop_reason, content: [{ type: 'text', text }], choices: [{ finish_reason: parts.findLast((p) => p.choices?.[0]?.finish_reason)?.choices[0].finish_reason, message: { content: text, reasoning_content: pick('reasoning_content') } }] }
}

/** 输出写到一半被截断 */
export class Cut extends Error {}
/** 返回的内容不成形，重试多半能好 */
export class Garbled extends Error {}

export async function ask(a: Ask): Promise<{ text: string; input: number; output: number }> {
  const e = a.using ?? activeModel(await getModels())
  if (!e) throw new Error('还没有选模型')
  const p = e.protocol
  const url = endpointUrl(p, e.baseUrl)
  const memo = `${url}|${e.model}`
  const off = unsupported.get(memo) ?? new Set<string>()
  unsupported.set(memo, off)

  let j: any
  for (let tries = 0; ; tries++) {
    const r = await post(url, { method: 'POST', headers: headers(p, e.apiKey), body: JSON.stringify(buildBody(p, e, a, off)), signal: a.signal })
    if (r.ok) {
      const raw = await r.text()
      try { j = JSON.parse(raw) } catch { j = unstream(raw) }
      if (!j) throw /^\s*</.test(raw) ? new Error(`这个地址返回的是网页，不是模型接口（${url}）`) : new Garbled('模型服务返回的内容不完整')
      // 有的服务出错也回 200
      if (j.error && !j.choices && !j.content) throw new Error(`模型服务报错：${String(j.error.message ?? j.error).slice(0, 240)}`)
      break
    }
    const err = await explain(r, url) as Error & { status: number; detail: string }
    const bad = OPTIONAL.find((k) => !off.has(k) && (err.detail.includes(k) || (k === 'output_config' && /effort/.test(err.detail))))
    if ((err.status !== 400 && err.status !== 422) || !bad || tries >= 3) throw err
    off.add(bad)
  }

  const u = j.usage ?? {}
  const cached = p === 'openai' ? u.prompt_tokens_details?.cached_tokens ?? u.prompt_cache_hit_tokens ?? 0 : u.cache_read_input_tokens ?? 0
  const input = p === 'openai' ? u.prompt_tokens ?? 0 : (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + cached
  const output = (p === 'openai' ? u.completion_tokens : u.output_tokens) ?? 0
  await addUsage({ at: Date.now(), task: a.task, model: e.model, target: a.target, input, cached, output })

  const stop = p === 'openai' ? j.choices?.[0]?.finish_reason : j.stop_reason
  const text: string = p === 'openai'
    ? flat(j.choices?.[0]?.message?.content) || j.choices?.[0]?.message?.reasoning_content || ''
    : (j.content ?? []).filter((b: { type: string }) => b.type === 'text').map((b: { text: string }) => b.text).join('')
  if (stop === 'refusal' || stop === 'content_filter') throw new Error('模型拒绝处理这份内容')
  if (stop === 'length' || stop === 'max_tokens') throw new Cut('模型输出超出长度上限，内容不完整')
  if (!text.trim()) throw new Garbled('模型没有返回内容')
  return { text, input, output }
}

const flat = (c: unknown): string => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => x?.text ?? '').join('') : '')

/** 小模型写的 JSON 常有小毛病：说明文字、尾逗号、字符串里直接换行、全角引号。能修的修好，缺了内容的不猜 */
export function parseJson(text: string): any {
  const t = text.replace(/<think(ing)?>[\s\S]*?<\/think(ing)?>/gi, '').replace(/^[\s\S]*<\/think(ing)?>/i, '')
  let empty: object | undefined
  for (let a = t.indexOf('{'); a >= 0;) {
    const { value, end } = readObject(t, a)
    if (value && Object.keys(value).length) return value
    empty ??= value
    // 前面的说明文字里可能也有花括号，跳过它再找；没写完的不往里层找，免得把一小块当成全部
    a = end ? t.indexOf('{', end) : -1
  }
  if (empty) return empty
  throw new Garbled('模型返回的格式无法识别')
}
function readObject(t: string, from: number): { value?: any; end?: number } {
  let out = ''
  let str = false
  const open: string[] = []
  for (let i = from; i < t.length; i++) {
    const c = t[i]
    if (str) {
      if (c === '\\') {
        // \ 后面跟着不合法的字符时，当成普通反斜杠
        if (/["\\/bfnrtu]/.test(t[i + 1] ?? '')) { out += c + t[++i] } else out += '\\\\'
      } else if (c === '"') {
        // 正文里没转义的引号：后面不是逗号、冒号或括号，就不是结尾
        if (/^\s*([,:}\]]|$)/.test(t.slice(i + 1, i + 12))) { str = false; out += c } else out += '\\"'
      } else out += c === '\n' ? '\\n' : c === '\r' ? '' : c === '\t' ? '\\t' : c < ' ' ? ' ' : c
      continue
    }
    if (c === '"') { str = true; out += c; continue }
    if (c === '/' && t[i + 1] === '/') { while (i < t.length && t[i] !== '\n') i++; continue }
    if (c === '{' || c === '[') open.push(c === '{' ? '}' : ']')
    if (c === '}' || c === ']') { if (open.pop() !== c) return {}; out = out.replace(/,\s*$/, '') }
    out += c
    if (!open.length) { try { return { value: JSON.parse(out), end: i + 1 } } catch { return { end: i + 1 } } }
  }
  return {}
}

const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms))
/** 要 JSON。格式不对、服务刚启动没准备好时自动再要一次，用户不必手动重试 */
export async function askJson(a: Ask): Promise<any> {
  try { return parseJson((await ask(a)).text) } catch (e) {
    const status = (e as { status?: number }).status ?? 0
    if (a.signal?.aborted || !(e instanceof Garbled || status >= 500)) throw e
    if (status) await wait(2000)
    try { return parseJson((await ask({ ...a, user: `${a.user}\n\n（只输出一个完整的 JSON 对象，不要解释，不要代码块）` })).text) } catch (e2) {
      throw e2 instanceof Garbled ? new Error('模型连续两次没有按格式返回，换一个模型再试') : e2
    }
  }
}

export async function listModels({ protocol: p, ...e }: Pick<Provider, 'protocol' | 'baseUrl' | 'apiKey'>): Promise<string[]> {
  const url = endpointUrl(p, e.baseUrl, 'models') + (p === 'anthropic' ? '?limit=1000' : '')
  const r = await post(url, { headers: headers(p, e.apiKey) })
  if (!r.ok) throw await explain(r, url)
  const j = await r.json().catch(() => ({}))
  return (Array.isArray(j.data) ? j.data : []).map((m: { id: string }) => m.id).filter(Boolean)
}

/** 重新取一次某个接口的模型列表。正在用的模型不在列表里时也留着 */
export async function reloadModels(id: string): Promise<number> {
  const p = (await getModels()).providers.find((x) => x.id === id)
  if (!p) return 0
  const list = await listModels(p)
  await changeModels((m) => {
    const x = m.providers.find((y) => y.id === id)
    if (!x) return
    x.at = Date.now()
    if (list.length) x.models = list
    const on = m.active.startsWith(`${id}|`) ? m.active.slice(id.length + 1) : ''
    x.typed = [...new Set([...(x.typed ?? []), on])].filter((y) => y && !x.models.includes(y))
  })
  return list.length
}
/** 一天自动取一次 */
export async function refreshModels(): Promise<void> {
  for (const p of (await getModels()).providers) if (Date.now() - (p.at ?? 0) > 86_400_000) await reloadModels(p.id).catch(() => {})
}
