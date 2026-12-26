// 两种通用协议：OpenAI Chat Completions 与 Anthropic Messages。地址任意，兼容官方、中转站和自部署。
import type { Protocol, Provider, TaskKind } from './types.ts'
import { tokens } from './room.ts'
import { activeModel, addSpans, addUsage, changeModels, getModels, getSpans } from './store.ts'

export interface ImagePart { mime: string; data: string }
export interface Ask {
  task: TaskKind
  target: string
  system: string
  user: string
  images?: ImagePart[]
  maxTokens?: number
  signal?: AbortSignal
  /** 要的是一段文字，不是 JSON：只写了思考、没写正文的不算 */
  plain?: boolean
  /** 模型写到哪了：已经写出的全部文字；还在思考时 text 为空 */
  on?: (text: string) => void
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
const OPTIONAL = ['response_format', 'reasoning_effort', 'output_config', 'chat_template_kwargs', 'max_tokens', 'stream_options'] as const
/** 抽取和匹配不需要长篇思考；自己部署的这几类模型默认会先想一大段，又慢又容易把输出挤断 */
const THINKS = /qwen|qwq|glm|deepseek|hunyuan|minimax/i

function buildBody(p: Protocol, e: Endpoint, a: Ask, off: Set<string>, max: number): Body {
  if (p === 'openai') {
    const official = new URL(endpointUrl(p, e.baseUrl)).host === 'api.openai.com'
    const content = a.images?.length
      ? [...a.images.map((i) => ({ type: 'image_url', image_url: { url: `data:${i.mime};base64,${i.data}` } })), { type: 'text', text: a.user }]
      : a.user
    const b: Body = { model: e.model, messages: [{ role: 'system', content: a.system }, { role: 'user', content }], stream: !off.has('stream') }
    if (b.stream && !off.has('stream_options')) b.stream_options = { include_usage: true }
    b[official || off.has('max_tokens') ? 'max_completion_tokens' : 'max_tokens'] = max
    // 自己部署的服务按 JSON 约束输出时常常很慢甚至卡住，格式由 parseJson 兜底
    if (official && !off.has('response_format')) b.response_format = { type: 'json_object' }
    if (official && !off.has('reasoning_effort')) b.reasoning_effort = 'low'
    if (!official && THINKS.test(e.model) && !off.has('chat_template_kwargs')) b.chat_template_kwargs = { enable_thinking: false }
    return b
  }
  const content = a.images?.length
    ? [...a.images.map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.mime, data: i.data } })), { type: 'text', text: a.user }]
    : a.user
  // 系统提示词固定不变，标记缓存；抽取与匹配用低推理强度即可
  const b: Body = { model: e.model, max_tokens: max, system: [{ type: 'text', text: a.system, cache_control: { type: 'ephemeral' } }], messages: [{ role: 'user', content }], stream: !off.has('stream') }
  if (e.model.startsWith('claude-') && !off.has('output_config')) b.output_config = { effort: 'low' }
  return b
}

/** 有的服务不管要不要都按流式返回，把一段一段拼回来 */
function unstream(raw: string): any {
  const parts = raw.split('\n').filter((l) => l.startsWith('data:')).flatMap((l) => { try { return [JSON.parse(l.slice(5))] } catch { return [] } })
  if (!parts.length) return null
  const pick = (k: 'content' | 'reasoning_content') => parts.map((p) => p.choices?.[0]?.delta?.[k] ?? p.choices?.[0]?.message?.[k] ?? '').join('')
  const text = pick('content') || parts.map((p) => p.delta?.text ?? '').join('')
  const usage = Object.assign({}, ...parts.map((p) => p.message?.usage ?? {}), ...parts.map((p) => p.usage ?? {}))
  const error = parts.find((p) => p.error)?.error
  if (error && !text) return { error }
  return { usage, stop_reason: parts.findLast((p) => p.delta?.stop_reason)?.delta.stop_reason, content: [{ type: 'text', text }], choices: [{ finish_reason: parts.findLast((p) => p.choices?.[0]?.finish_reason)?.choices[0].finish_reason, message: { content: text, reasoning_content: pick('reasoning_content') } }] }
}

const FIRST = 240_000
const IDLE = 75_000
/** 小模型有时会陷在一句话里反复写，等不到结束 */
function looping(t: string): boolean {
  const tail = t.slice(-90)
  return t.length > 1500 && tail.trim().length > 20 && t.slice(-1400).split(tail).length > 6
}
/** 一边收一边看：太久没有动静、或者一直在重复，就不再等 */
async function receive(r: Response, a: Ask, stop: AbortController): Promise<string> {
  if (!r.body) return r.text()
  const reader = r.body.getReader()
  const dec = new TextDecoder()
  let raw = '', rest = '', text = ''
  let begun = false
  let checked = 0
  let told = 0
  let why: Error | undefined
  for (;;) {
    const t = setTimeout(() => { why = new Garbled(begun ? '模型写到一半没有动静了' : '等了四分钟，模型还没有开始回答'); stop.abort() }, begun ? IDLE : FIRST)
    let got: ReadableStreamReadResult<Uint8Array>
    try { got = await reader.read() } catch (e) {
      if (why) throw why
      if (a.signal?.aborted) throw e
      throw new Garbled('和模型服务的连接断了')
    } finally { clearTimeout(t) }
    if (got.done) return raw + dec.decode()
    const s = dec.decode(got.value, { stream: true })
    raw += s
    const lines = (rest + s).split('\n')
    rest = lines.pop()!
    for (const l of lines) if (l.startsWith('data:')) try {
      const d = JSON.parse(l.slice(5))
      const x = d.choices?.[0]?.delta?.content ?? d.delta?.text
      if (x || d.choices?.[0]?.delta?.reasoning_content || d.choices?.[0]?.delta?.reasoning || d.delta?.thinking) begun = true
      if (typeof x === 'string') text += x
    } catch { /* [DONE] 等 */ }
    // 进度一秒看几次就够了。每来一个字就把全文重新看一遍，写得越长越卡
    if (begun && Date.now() - told > 200) { told = Date.now(); a.on?.(text) }
    if (text.length - checked > 400) { checked = text.length; if (looping(text)) { stop.abort(); throw new Garbled('模型一直在重复同一句话') } }
  }
}
/** 服务没有报用量时估一个大概 */
const guess = (s: string) => { const cjk = s.match(/[\u3400-\u9fff]/g)?.length ?? 0; return Math.round(cjk * 0.8 + (s.length - cjk) / 4) }

/** 输出写到一半被截断 */
export class Cut extends Error {}
/** 一次给得太多，模型装不下 */
export class Full extends Error {}
const FULL = /context.{0,24}(length|window|size|limit)|(prompt|input|messages?).{0,24}(too long|exceed)|too many (input )?tokens|exceeds?.{0,30}context|上下文|n_ctx/i
const spanKey = (e: Pick<Endpoint, 'baseUrl' | 'model'>) => `${hostOf(e.baseUrl)}|${e.model}`
/** 没说一次能读多少的，先当成这么多，超了再按报错里写的改 */
const SPAN = 32_000
/** 再能装，一次给得太多也会读漏、变慢 */
const MOST = 60_000
/** 眼下的模型一次最多给多少，已经留出了写回答的 */
export async function room(out: number): Promise<number> {
  const e = activeModel(await getModels())
  const span = e ? (await getSpans())[spanKey(e)] ?? (e.protocol === 'anthropic' ? 200_000 : SPAN) : SPAN
  // 模型本身就小的，回答也只能短一点
  return Math.max(800, Math.min(span, MOST) * 0.92 - Math.min(out, span * 0.4))
}
/** 装不下时已经记住了它能装多少，重新分一次再来 */
export async function refit<T>(run: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) try { return await run() } catch (e) { if (!(e instanceof Full) || i >= 3) throw e }
}
/** 模型看不了图片 */
export class Blind extends Error {}
const BLIND = '这个模型看不了图片，换一个能看图的模型再试'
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

  const key = spanKey(e)
  const want = a.maxTokens ?? 8000
  const need = tokens(a.system + a.user) + (a.images?.length ?? 0) * 1200
  let span: number | undefined = (await getSpans())[key]
  let tight = false

  let j: any
  for (let tries = 0; ; tries++) {
    const stop = new AbortController()
    const signal = a.signal ? AbortSignal.any([a.signal, stop.signal]) : stop.signal
    // 有的服务要等模型读完全部内容才回应
    let late = false
    const t = setTimeout(() => { late = true; stop.abort() }, FIRST)
    const r = await post(url, { method: 'POST', headers: headers(p, e.apiKey), body: JSON.stringify(buildBody(p, e, a, off, span ? Math.max(600, Math.min(want, Math.floor(span * 0.97 - need))) : want)), signal }).catch((x) => { throw late ? new Error('等了四分钟，模型还没有开始回答') : x }).finally(() => clearTimeout(t))
    if (r.ok) {
      const raw = await receive(r, a, stop)
      try { j = JSON.parse(raw) } catch { j = unstream(raw) }
      if (!j) throw /^\s*</.test(raw) ? new Error(`这个地址返回的是网页，不是模型接口（${url}）`) : new Garbled('模型服务返回的内容不完整')
      // 有的服务出错也回 200
      if (j.error && !j.choices && !j.content) throw new Error(`模型服务报错：${String(j.error.message ?? j.error).slice(0, 240)}`)
      break
    }
    const err = await explain(r, url) as Error & { status: number; detail: string }
    if (err.status !== 401 && err.status !== 429 && FULL.test(err.detail)) {
      const told = Number(err.detail.replace(/(\d),(?=\d{3})/g, '$1').match(/(?:context[ _](?:length|window|size|limit)|n_ctx|上下文|maximum)\D{0,40}(\d{4,7})/i)?.[1])
      const most: number = Math.min(span ?? Infinity, need)
      span = told || Math.floor(most * 0.7)
      await addSpans({ [key]: span })
      // 只是给回答留的地方太大，缩小就行
      if (told && !tight && need + 600 < span * 0.97) { tight = true; continue }
      throw new Full('内容太长，这个模型一次读不完，换一个能读更长内容的模型再试')
    }
    const said = (k: string) => new RegExp(`\\b${k}\\b`).test(err.detail)
    if ((err.status === 400 || err.status === 422) && !off.has('stream') && said('stream') && !said('stream_options')) { off.add('stream'); continue }
    const bad = OPTIONAL.find((k) => !off.has(k) && (err.detail.includes(k) || (k === 'output_config' && /effort/.test(err.detail))))
    if (a.images?.length && err.status < 500 && /image|vision|multi-?modal|图片|视觉/i.test(err.detail)) throw new Blind(BLIND)
    if ((err.status !== 400 && err.status !== 422) || !bad || tries >= 4) throw err
    off.add(bad)
  }

  const u = j.usage ?? {}
  const wrote = p === 'openai' ? flat(j.choices?.[0]?.message?.content) : (j.content ?? []).map((b: { text?: string }) => b.text ?? '').join('')
  const cached = p === 'openai' ? u.prompt_tokens_details?.cached_tokens ?? u.prompt_cache_hit_tokens ?? 0 : u.cache_read_input_tokens ?? 0
  const input = p === 'openai' ? u.prompt_tokens ?? guess(a.system + a.user) + (a.images?.length ?? 0) * 1000 : (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + cached
  const output = (p === 'openai' ? u.completion_tokens : u.output_tokens) ?? guess(wrote)
  if (a.images?.length && !wrote && /image|vision/i.test(JSON.stringify(j.error ?? ''))) throw new Blind(BLIND)
  await addUsage({ at: Date.now(), task: a.task, model: e.model, target: a.target, input, cached, output })

  const stop = p === 'openai' ? j.choices?.[0]?.finish_reason : j.stop_reason
  const text: string = p === 'openai'
    ? flat(j.choices?.[0]?.message?.content) || (a.plain ? '' : j.choices?.[0]?.message?.reasoning_content) || ''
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
      throw e2 instanceof Garbled ? new Error(`${e2.message}，换一个模型再试`) : e2
    }
  }
}

export async function listModels({ protocol: p, ...e }: Pick<Provider, 'protocol' | 'baseUrl' | 'apiKey'>): Promise<string[]> {
  const url = endpointUrl(p, e.baseUrl, 'models') + (p === 'anthropic' ? '?limit=1000' : '')
  const r = await post(url, { headers: headers(p, e.apiKey) })
  if (!r.ok) throw await explain(r, url)
  const j = await r.json().catch(() => ({}))
  const list: Record<string, any>[] = Array.isArray(j.data) ? j.data : []
  const spans = Object.fromEntries(list.flatMap((m) => { const n = Number(m.max_model_len ?? m.context_length ?? m.context_window ?? m.max_context_length ?? m.max_input_tokens ?? m.meta?.n_ctx); return m.id && n >= 1000 ? [[spanKey({ baseUrl: e.baseUrl, model: m.id }), n]] : [] }))
  if (Object.keys(spans).length) await addSpans(spans)
  return list.map((m) => m.id).filter(Boolean)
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
