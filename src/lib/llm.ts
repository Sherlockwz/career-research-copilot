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
    ? { 'content-type': 'application/json', authorization: `Bearer ${key}` }
    : { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' }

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
const OPTIONAL = ['response_format', 'reasoning_effort', 'output_config', 'max_tokens'] as const

function buildBody(p: Protocol, e: Endpoint, a: Ask, off: Set<string>): Body {
  const max = a.maxTokens ?? 8000
  if (p === 'openai') {
    const official = new URL(endpointUrl(p, e.baseUrl)).host === 'api.openai.com'
    const content = a.images?.length
      ? [...a.images.map((i) => ({ type: 'image_url', image_url: { url: `data:${i.mime};base64,${i.data}` } })), { type: 'text', text: a.user }]
      : a.user
    const b: Body = { model: e.model, messages: [{ role: 'system', content: a.system }, { role: 'user', content }] }
    b[official || off.has('max_tokens') ? 'max_completion_tokens' : 'max_tokens'] = max
    if (!off.has('response_format')) b.response_format = { type: 'json_object' }
    if (official && !off.has('reasoning_effort')) b.reasoning_effort = 'low'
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
      j = await r.json().catch(() => { throw new Error('接口返回的不是 JSON，请检查地址是否正确') })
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
    ? j.choices?.[0]?.message?.content ?? ''
    : (j.content ?? []).filter((b: { type: string }) => b.type === 'text').map((b: { text: string }) => b.text).join('')
  if (stop === 'refusal' || stop === 'content_filter') throw new Error('模型拒绝处理这份内容')
  if (stop === 'length' || stop === 'max_tokens') throw new Error('模型输出超出长度上限，内容不完整')
  if (!text) throw new Error('模型没有返回内容')
  return { text, input, output }
}

export function parseJson(text: string): any {
  const t = text.replace(/<think>[\s\S]*?<\/think>/g, '')
  const a = t.indexOf('{')
  const b = t.lastIndexOf('}')
  try { return JSON.parse(t.slice(a, b + 1)) } catch { throw new Error('模型返回的格式无法识别，请重试或换一个模型') }
}

export const askJson = async (a: Ask) => parseJson((await ask(a)).text)

export async function listModels({ protocol: p, ...e }: Pick<Provider, 'protocol' | 'baseUrl' | 'apiKey'>): Promise<string[]> {
  const url = endpointUrl(p, e.baseUrl, 'models') + (p === 'anthropic' ? '?limit=1000' : '')
  const r = await post(url, { headers: headers(p, e.apiKey) })
  if (!r.ok) throw await explain(r, url)
  const j = await r.json().catch(() => ({}))
  return (Array.isArray(j.data) ? j.data : []).map((m: { id: string }) => m.id).filter(Boolean)
}

/** 模型列表一天取一次，存起来供选择 */
export async function refreshModels(): Promise<void> {
  for (const p of (await getModels()).providers) {
    if (Date.now() - (p.at ?? 0) < 86_400_000) continue
    const list = await listModels(p).catch(() => [])
    await changeModels((m) => { const x = m.providers.find((y) => y.id === p.id); if (x) { x.at = Date.now(); x.models = [...new Set([...x.models, ...list])] } })
  }
}
