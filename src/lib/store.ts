// chrome.storage.local：模型、连接器、填写记忆、token 用量、当前用户
import type { Edit, GroupType, ModelSettings, PageInfo, Protocol, Provider, Source, SourceIndex, UsageEntry, Vault } from './types.ts'
import type { MemoryItem, SiteMemory } from './match.ts'
import { exclusive } from './wait.ts'

async function get<T>(key: string, fallback: T): Promise<T> {
  return ((await chrome.storage.local.get(key))[key] as T | undefined) ?? fallback
}
const set = (key: string, value: unknown) => chrome.storage.local.set({ [key]: value })

// 同一页面内的读改写排队，避免并行解析多份文件时互相覆盖
let queue: Promise<unknown> = Promise.resolve()
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const p = queue.then(() => exclusive('zhitian-store', fn))
  queue = p.catch(() => {})
  return p
}

// ---- 模型 ----
export const getModels = () => get<ModelSettings>('models', { active: '', providers: [] })
export const changeModels = (fn: (m: ModelSettings) => void) => serial(async () => {
  const m = structuredClone(await getModels())
  fn(m)
  if (!m.providers.some((p) => m.active.startsWith(`${p.id}|`))) m.active = ''
  // 只有一个模型时不用再选
  if (!m.active && modelKeys(m).length === 1) m.active = modelKeys(m)[0]
  await set('models', m)
})
export const modelKeys = (m: ModelSettings) => m.providers.flatMap((p) => modelsOf(p).map((x) => `${p.id}|${x}`))
/** 接口给出的列表，加上手动输入过的 */
export const modelsOf = (p: Provider) => [...new Set([...(p.typed ?? []), ...p.models])]
/** 选用一个模型，之后默认就用它；列表里没有的（手动输入的）顺便记下 */
export const useModel = (key: string) => changeModels((m) => {
  const p = m.providers.find((x) => key.startsWith(`${x.id}|`))
  if (!p) return
  m.active = key
  if (!p.models.includes(modelName(key))) p.typed = [...new Set([...(p.typed ?? []), modelName(key)])]
})
export const modelName = (key: string) => key.slice(key.indexOf('|') + 1)
export function activeModel(m: ModelSettings): (Provider & { model: string }) | null {
  const p = m.providers.find((x) => m.active.startsWith(`${x.id}|`))
  return p?.baseUrl && modelName(m.active) ? { ...p, model: modelName(m.active) } : null
}
export const modelReady = (m: ModelSettings) => !!activeModel(m)

export const getActiveVault = () => get('activeVault', '')
export const setActiveVault = (id: string) => set('activeVault', id)

// ---- 连接器：每个用户各有各的 ----
export const getSources = () => get<Source[]>('sources', [])
export const sourcesOf = async (vaultId: string) => (await getSources()).filter((s) => s.vaultId === vaultId)
export const saveSource = (s: Source) => serial(async () => {
  const all = await getSources()
  const i = all.findIndex((x) => x.id === s.id)
  await set('sources', i < 0 ? [...all, s] : all.with(i, s))
})
/** 只改几个属性，不会把别处刚续期的授权覆盖回去 */
export const patchSource = (id: string, p: Partial<Source>) => serial(async () => {
  await set('sources', (await getSources()).map((x) => (x.id === id ? { ...x, ...p } : x)))
})
export const removeSource = (id: string) => serial(async () => {
  await set('sources', (await getSources()).filter((x) => x.id !== id))
  await chrome.storage.local.remove(indexKey(id))
})
const indexKey = (id: string) => `index:${id}`
export const getIndex = (id: string) => get<SourceIndex | null>(indexKey(id), null)
export const saveIndex = (id: string, x: SourceIndex) => set(indexKey(id), x)
/** 上次把页面整理到了哪个连接器 */
export const getClipTo = () => get('clipTo', '')
export const setClipTo = (id: string) => set('clipTo', id)

// ---- 还没发送的输入：切换用户、关掉页面都不丢 ----
const draftKey = (vaultId: string) => `draft:${vaultId}`
export const getDraft = (vaultId: string) => get(draftKey(vaultId), '')
export const setDraft = (vaultId: string, text: string) => (text ? set(draftKey(vaultId), text) : chrome.storage.local.remove(draftKey(vaultId)))

// ---- 填写记忆：每个用户各记各的，只存「字段 → 资料引用」，不存内容 ----
export type Memory = Record<string, SiteMemory>
const memKey = (vaultId: string) => `memory:${vaultId}`
export const memoryOf = (vaultId: string) => get<Memory>(memKey(vaultId), {})
export const siteMemory = async (vaultId: string, host: string) => (await memoryOf(vaultId))[host] ?? {}
export const setMemory = (vaultId: string, m: Memory) => serial(() => set(memKey(vaultId), m))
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
  const all = await getSources()
  await set('sources', all.filter((x) => x.vaultId !== vaultId))
  await chrome.storage.local.remove([memKey(vaultId), draftKey(vaultId), ...all.filter((x) => x.vaultId === vaultId).map((x) => indexKey(x.id))])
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

// ---- 整个插件一起导出 ----
export interface Settings { models: ModelSettings; usage: UsageEntry[]; fillStats: FillStat[]; muted: string[]; clipTo: string; activeVault: string; size?: unknown }
export const getSettings = async (): Promise<Settings> => ({ models: await getModels(), usage: await getUsage(), fillStats: await getFillStats(), muted: await getMuted(), clipTo: await getClipTo(), activeVault: await getActiveVault(), size: await get('size', undefined) })
export async function putSettings(s: Settings): Promise<void> {
  // 同一个接口用备份里的，这边多出来的留着
  await changeModels((m) => {
    m.providers = [...s.models.providers, ...m.providers.filter((p) => !s.models.providers.some((x) => x.id === p.id || (x.baseUrl === p.baseUrl && x.protocol === p.protocol && x.apiKey === p.apiKey)))]
    if (s.models.active) m.active = s.models.active
  })
  await serial(async () => {
    const both = <T extends { at: number }>(a: T[], b: T[]) => { const has = new Set(a.map((x) => JSON.stringify(x))); return [...a, ...b.filter((x) => !has.has(JSON.stringify(x)))].sort((x, y) => x.at - y.at).slice(-3000) }
    await chrome.storage.local.set({ usage: both(await getUsage(), s.usage), fillStats: both(await getFillStats(), s.fillStats), muted: [...new Set([...(await getMuted()), ...s.muted])], ...(s.clipTo ? { clipTo: s.clipTo } : {}), ...(s.activeVault ? { activeVault: s.activeVault } : {}), ...(s.size ? { size: s.size } : {}) })
  })
}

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
  exclusive('edits', async () => {
    const { edits = [] } = (await chrome.storage.session.get('edits')) as { edits?: Edit[] }
    await chrome.storage.session.set({ edits: fn(edits).slice(-60) })
  })

/** 一次只能填一条的网页：正在填哪一条，后面还有哪几条。换了页面也接得上 */
export interface Queue { vaultId: string; host: string; type: GroupType; now?: string; left: string[]; /** 点「添加」之前，这一页上已经有的字段 */ load?: PageInfo['load']; old?: string[]; /** 刚点过「添加」的时间，新页面据此接着填 */ go?: number; at: number }
/** 一次只能填一条的网页上，这一趟已经填过哪几条、用户没有勾哪几条。下一次默认不再勾它们 */
export interface Done { vaultId: string; host: string; did: string[]; skip: string[]; at: number }
const doneKey = (tabId: number) => `done:${tabId}`
export async function getDone(tabId: number, vaultId: string, host: string): Promise<Done> {
  const d = (await chrome.storage.session.get(doneKey(tabId)))[doneKey(tabId)] as Done | undefined
  return d && d.vaultId === vaultId && d.host === host && Date.now() - d.at < 3 * 3600_000 ? d : { vaultId, host, did: [], skip: [], at: 0 }
}
export async function setDone(tabId: number, d: Done): Promise<void> { await chrome.storage.session.set({ [doneKey(tabId)]: { ...d, at: Date.now() } }) }

const queueKey = (tabId: number) => `queue:${tabId}`
export async function getQueue(tabId: number): Promise<Queue | null> {
  const q = (await chrome.storage.session.get(queueKey(tabId)))[queueKey(tabId)] as Queue | undefined
  return q && Date.now() - q.at < 30 * 60_000 ? q : null
}
export const setQueue = (tabId: number, q: Omit<Queue, 'at'> | null): Promise<void> => (q ? chrome.storage.session.set({ [queueKey(tabId)]: { ...q, at: Date.now() } }) : chrome.storage.session.remove(queueKey(tabId)))

/** 外文字段名的中文叫法，认过一次就记住 */
/** 每个模型一次能读多少 token：接口报的，或者超了以后从报错里知道的 */
export const getSpans = () => get<Record<string, number>>('spans', {})
export const addSpans = (x: Record<string, number>) => serial(async () => set('spans', { ...(await getSpans()), ...x }))
export const getZh = () => get<Record<string, string>>('zhNames', {})
export const addZh = (x: Record<string, string>) => serial(async () => set('zhNames', Object.fromEntries(Object.entries({ ...(await getZh()), ...x }).slice(-1500))))
