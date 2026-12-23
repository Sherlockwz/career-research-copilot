// chrome.storage.local：模型、数据源、填写记忆、token 用量、当前用户
import type { Edit, ModelSettings, Protocol, Provider, Source, UsageEntry, Vault } from './types.ts'
import type { MemoryItem, SiteMemory } from './match.ts'

async function get<T>(key: string, fallback: T): Promise<T> {
  return ((await chrome.storage.local.get(key))[key] as T | undefined) ?? fallback
}
const set = (key: string, value: unknown) => chrome.storage.local.set({ [key]: value })

// 同一页面内的读改写排队，避免并行解析多份文件时互相覆盖
let queue: Promise<unknown> = Promise.resolve()
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const p = queue.then(() => navigator.locks.request('zhitian-store', fn)) as Promise<T>
  queue = p.catch(() => {})
  return p
}

// ---- 模型 ----
export const getModels = () => get<ModelSettings>('models', { active: '', providers: [] })
export const changeModels = (fn: (m: ModelSettings) => void) => serial(async () => {
  const m = structuredClone(await getModels())
  fn(m)
  const all = modelKeys(m)
  if (!all.includes(m.active)) m.active = all[0] ?? ''
  await set('models', m)
})
export const modelKeys = (m: ModelSettings) => m.providers.flatMap((p) => p.models.map((x) => `${p.id}|${x}`))
export const modelName = (key: string) => key.slice(key.indexOf('|') + 1)
export function activeModel(m: ModelSettings): (Provider & { model: string }) | null {
  const p = m.providers.find((x) => m.active.startsWith(`${x.id}|`))
  return p?.apiKey && p.baseUrl ? { ...p, model: modelName(m.active) } : null
}
export const modelReady = (m: ModelSettings) => !!activeModel(m)

export const getActiveVault = () => get('activeVault', '')
export const setActiveVault = (id: string) => set('activeVault', id)

// ---- 数据源：每个用户各有各的 ----
export const getSources = () => get<Source[]>('sources', [])
export const sourcesOf = async (vaultId: string) => (await getSources()).filter((s) => s.vaultId === vaultId)
export const saveSource = (s: Source) => serial(async () => {
  const all = await getSources()
  const i = all.findIndex((x) => x.id === s.id)
  await set('sources', i < 0 ? [...all, s] : all.with(i, s))
})
export const removeSource = (id: string) => serial(async () => set('sources', (await getSources()).filter((x) => x.id !== id)))

// ---- 填写记忆：每个用户各记各的，只存「字段 → 资料引用」，不存内容 ----
export type Memory = Record<string, SiteMemory>
const memKey = (vaultId: string) => `memory:${vaultId}`
export const memoryOf = (vaultId: string) => get<Memory>(memKey(vaultId), {})
export const siteMemory = async (vaultId: string, host: string) => (await memoryOf(vaultId))[host] ?? {}
export const remember = (vaultId: string, host: string, items: Record<string, MemoryItem>) => serial(async () => {
  if (!Object.keys(items).length) return
  const all = await memoryOf(vaultId)
  const site = { ...all[host] }
  for (const [k, v] of Object.entries(items)) if (site[k]?.by !== 'user' || v.by === 'user') site[k] = v
  await set(memKey(vaultId), { ...all, [host]: site })
})
export const forget = (vaultId: string, host?: string) => serial(async () => {
  const all = host ? await memoryOf(vaultId) : {}
  if (host) delete all[host]
  await set(memKey(vaultId), all)
})
/** 删除用户时一并清掉设置里属于它的部分 */
export const dropUser = (vaultId: string) => serial(async () => {
  await set('sources', (await getSources()).filter((x) => x.vaultId !== vaultId))
  await chrome.storage.local.remove(memKey(vaultId))
})

/** 不再自动弹出填写按钮的网站 */
export const getMuted = () => get<string[]>('muted', [])
export const setMuted = (host: string, on: boolean) => serial(async () => {
  const rest = (await getMuted()).filter((h) => h !== host)
  await set('muted', on ? [...rest, host] : rest)
})

// ---- 用量 ----
export const getUsage = () => get<UsageEntry[]>('usage', [])
export const addUsage = (u: UsageEntry) => serial(async () => set('usage', [...(await getUsage()), u].slice(-3000)))
export const clearUsage = () => set('usage', [])
export interface FillStat { at: number; local: number; ai: number }
export const getFillStats = () => get<FillStat[]>('fillStats', [])
export const addFillStat = (s: FillStat) => serial(async () => set('fillStats', [...(await getFillStats()), s].slice(-3000)))

export function onStore(fn: () => void): () => void {
  const h = (_: unknown, area: string) => area === 'local' && fn()
  chrome.storage.onChanged.addListener(h)
  return () => chrome.storage.onChanged.removeListener(h)
}

/** 0.1 与 1.0 的设置 → 现在的结构 */
export async function migrateSettings(vaults: (Vault & { mcpIds?: string[] })[]): Promise<void> {
  const r: Record<string, any> = await chrome.storage.local.get(['llmSettings', 'model', 'models', 'mcp', 'sources', 'memory'])
  type Old = { baseUrl: string; apiKey: string; model: string }
  if (!r.models) {
    const from: [Protocol, Old | undefined][] = [['openai', r.model?.openai], ['anthropic', r.model?.anthropic]]
    if (r.llmSettings) from.push([r.llmSettings.provider === 'claude' ? 'anthropic' : 'openai', r.llmSettings])
    const providers = from.flatMap(([protocol, o], i): Provider[] => (o?.apiKey && o.model ? [{ id: `p${i}`, protocol, baseUrl: o.baseUrl, apiKey: o.apiKey, models: [o.model] }] : []))
    const first = providers.find((p) => p.protocol === r.model?.active) ?? providers[0]
    if (first) await set('models', { active: `${first.id}|${first.models[0]}`, providers } satisfies ModelSettings)
  }
  if (r.mcp && !r.sources) {
    await set('sources', vaults.flatMap((v) => (r.mcp as Source[]).filter((s) => v.mcpIds?.includes(s.id)).map((s) => ({ ...s, id: crypto.randomUUID().slice(0, 8), vaultId: v.id, kind: 'mcp' }))))
  }
  if (r.memory) for (const v of vaults) await set(memKey(v.id), r.memory)
  await chrome.storage.local.remove(['llmSettings', 'fieldMappings', 'currentAnalysis', 'profileRevision', 'model', 'mcp', 'memory'])
}

/** 待存的改动：后台与填写窗口都会写，用锁避免互相覆盖 */
export const changeEdits = (fn: (all: Edit[]) => Edit[]): Promise<void> =>
  navigator.locks.request('edits', async () => {
    const { edits = [] } = (await chrome.storage.session.get('edits')) as { edits?: Edit[] }
    await chrome.storage.session.set({ edits: fn(edits).slice(-60) })
  })
