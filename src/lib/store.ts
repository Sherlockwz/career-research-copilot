// chrome.storage.local：模型配置、站点记忆、MCP 数据源、token 用量、当前信息库
import type { Edit, McpServer, ModelSettings, UsageEntry } from './types.ts'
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

export const DEFAULT_MODEL: ModelSettings = {
  active: 'openai',
  openai: { baseUrl: 'https://api.openai.com/v1', apiKey: '', model: '' },
  anthropic: { baseUrl: 'https://api.anthropic.com', apiKey: '', model: '' },
}
export const getModel = () => get('model', DEFAULT_MODEL)
export const saveModel = (m: ModelSettings) => set('model', m)
export const modelReady = (m: ModelSettings) => { const e = m[m.active]; return !!(e.baseUrl && e.apiKey && e.model) }

export const getActiveVault = () => get('activeVault', '')
export const setActiveVault = (id: string) => set('activeVault', id)

export const getMcp = () => get<McpServer[]>('mcp', [])
export const saveMcp = (s: McpServer) => serial(async () => {
  const all = await getMcp()
  const i = all.findIndex((x) => x.id === s.id)
  await set('mcp', i < 0 ? [...all, s] : all.with(i, s))
})
export const removeMcp = (id: string) => serial(async () => set('mcp', (await getMcp()).filter((x) => x.id !== id)))

// ---- 站点记忆：只存「字段 → 信息库引用」，不存任何个人内容，换人也能用 ----
export const allMemory = () => get<Record<string, SiteMemory>>('memory', {})
export const siteMemory = async (host: string) => (await allMemory())[host] ?? {}
export const remember = (host: string, items: Record<string, MemoryItem>) => serial(async () => {
  if (!Object.keys(items).length) return
  const all = await allMemory()
  const site = { ...all[host] }
  for (const [k, v] of Object.entries(items)) if (site[k]?.by !== 'user' || v.by === 'user') site[k] = v
  await set('memory', { ...all, [host]: site })
})
export const forget = (host?: string) => serial(async () => {
  const all = host ? await allMemory() : {}
  if (host) delete all[host]
  await set('memory', all)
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

/** 旧版模型设置 → 新结构 */
export async function migrateSettings(): Promise<void> {
  const r = await chrome.storage.local.get(['llmSettings', 'model'])
  const old = r.llmSettings as { provider: string; apiKey: string; baseUrl: string; model: string } | undefined
  if (old?.apiKey && !r.model) {
    const active = old.provider === 'claude' ? 'anthropic' : 'openai'
    await saveModel({ ...DEFAULT_MODEL, active, [active]: { baseUrl: old.baseUrl, apiKey: old.apiKey, model: old.model } })
  }
  await chrome.storage.local.remove(['llmSettings', 'fieldMappings', 'currentAnalysis', 'profileRevision'])
}

/** 待存的改动：后台与侧边栏都会写，用锁避免互相覆盖 */
export const changeEdits = (fn: (all: Edit[]) => Edit[]): Promise<void> =>
  navigator.locks.request('edits', async () => {
    const { edits = [] } = (await chrome.storage.session.get('edits')) as { edits?: Edit[] }
    await chrome.storage.session.set({ edits: fn(edits).slice(-60) })
  })
