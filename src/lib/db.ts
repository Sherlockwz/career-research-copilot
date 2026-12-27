// IndexedDB：用户资料与原始文件。浏览器扩展的各页面共享同一个库，改动通过 BroadcastChannel 通知。
import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate'
import type { Doc, DocMeta, From, Kind, Source, SourceIndex, Vault } from './types.ts'
import { freeName, newVault, uid, vaultSize } from './vault.ts'
import { canonicalKey } from './concepts.ts'
import { within } from './wait.ts'
import { dropUser, getDraft, getIndex, getSettings, getSources, memoryOf, putSettings, saveIndex, saveSource, setDraft, setMemory, sourcesOf, type Memory, type Settings } from './store.ts'

const channel = new BroadcastChannel('zhitian')
export const notify = () => channel.postMessage(1)
export function onChange(fn: () => void): () => void {
  const c = new BroadcastChannel('zhitian')
  c.onmessage = fn
  return () => c.close()
}

let opening: Promise<IDBDatabase> | undefined
const db = () =>
  (opening ??= new Promise((ok, no) => {
    const r = indexedDB.open('zhitian', 1)
    r.onupgradeneeded = () => {
      r.result.createObjectStore('vaults', { keyPath: 'id' })
      r.result.createObjectStore('docs', { keyPath: 'id' }).createIndex('vaultId', 'vaultId')
    }
    r.onsuccess = () => {
      // 连接被浏览器收走后，下次重新打开
      r.result.onclose = () => { opening = undefined }
      r.result.onversionchange = () => { r.result.close(); opening = undefined }
      ok(r.result)
    }
    r.onerror = () => { opening = undefined; no(r.error) }
  }))

const done = <T>(r: IDBRequest<T>) => new Promise<T>((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error) })
const STUCK = '资料库没有响应，关掉其他开着顺手的网页后再试'

/** 读—改—写在同一事务内，多窗口同时编辑不会互相覆盖 */
const mutate = <T extends { id: string }>(store: 'vaults' | 'docs', id: string, fn: (x: T) => void): Promise<T> =>
  within(change(store, id, fn), 8000, STUCK).catch((e) => { opening = undefined; throw e })
async function change<T extends { id: string }>(store: 'vaults' | 'docs', id: string, fn: (x: T) => void): Promise<T> {
  const tx = (await db()).transaction(store, 'readwrite')
  const s = tx.objectStore(store)
  const cur = await done(s.get(id) as IDBRequest<T | undefined>)
  if (!cur) throw new Error(store === 'vaults' ? '这个用户已被删除' : '这个文件已被删除')
  fn(cur)
  await done(s.put(cur))
  notify()
  return cur
}

export const listVaults = async (): Promise<Vault[]> =>
  (await done((await db()).transaction('vaults').objectStore('vaults').getAll() as IDBRequest<Vault[]>)).map((v) => (v.kind ? v : { ...v, kind: 'person' as const })).sort((a, b) => a.createdAt - b.createdAt)

export async function putVault(v: Vault): Promise<Vault> {
  await done((await db()).transaction('vaults', 'readwrite').objectStore('vaults').put(v))
  notify()
  return v
}
export const createVault = (name = '', kind: Kind = 'person') => putVault({ ...newVault(name || '新用户', kind), ...(name ? {} : { unnamed: true }) })
/** 第一次打开时备好一个空用户，直接就能用。几个页面同时开着也只建一个；用户自己删光了的不再建 */
export async function firstVault(): Promise<void> {
  if ((await chrome.storage.local.get('emptied')).emptied) return
  const s = (await db()).transaction('vaults', 'readwrite').objectStore('vaults')
  if (await done(s.count())) return
  await done(s.put({ ...newVault('新用户'), unnamed: true }))
  notify()
}
/** 叫这个名字的用户 */
export const calledBy = (all: Vault[], name: string) => all.find((x) => x.name === name || x.groups.some((g) => g.type === 'basic' && g.fields.name === name))
export const updateVault = (id: string, fn: (v: Vault) => void) =>
  mutate<Vault>('vaults', id, (v) => { fn(v); v.updatedAt = Date.now() })

/** 顺手记下的翻译，不算改了资料。用户核对过的长期用，没核对的每次都会提醒 */
export const keepWords = (id: string, words: Record<string, string>, read: boolean) => mutate<Vault>('vaults', id, (v) => {
  if (!read) { v.draft = { ...v.draft, ...words }; return }
  v.en = { ...v.en, ...words }
  v.draft = Object.fromEntries(Object.entries(v.draft ?? {}).filter(([k]) => !(k in words)))
})

export async function deleteVault(id: string): Promise<void> {
  await chrome.storage.local.set({ emptied: true })
  // strict：真正写进磁盘才算删完，浏览器或电脑这时突然关掉也不会退回去
  const tx = (await db()).transaction(['vaults', 'docs'], 'readwrite', { durability: 'strict' })
  tx.objectStore('vaults').delete(id)
  const docs = tx.objectStore('docs')
  for (const k of await done(docs.index('vaultId').getAllKeys(id))) docs.delete(k)
  await new Promise<void>((ok, no) => { tx.oncomplete = () => ok(); tx.onerror = tx.onabort = () => no(tx.error) })
  await dropUser(id)
  notify()
}

export const docsOf = async (vaultId: string): Promise<Doc[]> =>
  (await done((await db()).transaction('docs').objectStore('docs').index('vaultId').getAll(vaultId) as IDBRequest<Doc[]>)).sort((a, b) => b.createdAt - a.createdAt)
export const getDoc = async (id: string) => done((await db()).transaction('docs').objectStore('docs').get(id) as IDBRequest<Doc | undefined>)
export async function putDoc(d: Doc) {
  await done((await db()).transaction('docs', 'readwrite').objectStore('docs').put(d))
  notify()
}
export const updateDoc = (id: string, fn: (d: Doc) => void) => mutate<Doc>('docs', id, fn)
export async function deleteDoc(id: string) {
  await done((await db()).transaction('docs', 'readwrite').objectStore('docs').delete(id))
  notify()
}

/** 新建后什么都没放、一个字都没写的用户，离开时直接丢掉 */
export const isBlank = async (v: Vault): Promise<boolean> =>
  !!v.unnamed && !vaultSize(v) && !v.nameEn && !v.asks?.length && !v.changes?.length && !(await getDraft(v.id)).trim() && !(await docsOf(v.id)).length && !(await sourcesOf(v.id)).length

// ---- 导出与导入 ----
export const toBase64 = async (b: Blob): Promise<string> => {
  const bytes = new Uint8Array(await b.arrayBuffer())
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}
export const fromBase64 = (s: string, mime: string) => new Blob([Uint8Array.from(atob(s), (c) => c.charCodeAt(0))], { type: mime })

interface Backup {
  app: 'zhitian'
  version: 2 | 3
  users: { vault: Vault; docs: (DocMeta & { file?: string })[]; memory: Memory; sources: Source[]; indexes: Record<string, SourceIndex>; draft?: string }[]
  /** 整个插件一起导出时才有：模型接口和 Key、用量、窗口大小 */
  settings?: Settings
}

const packUser = async (vault: Vault, files: Zippable, open: boolean): Promise<Backup['users'][0]> => {
  const docs: Backup['users'][0]['docs'] = []
  for (const { blob, ...m } of await docsOf(vault.id)) {
    const file = m.gone ? undefined : `files/${m.id}/${m.name.replace(/[\\/:*?"<>|]/g, '_')}`
    if (file) files[file] = [new Uint8Array(await blob.arrayBuffer()), { level: 0 }]
    docs.push({ ...m, file })
  }
  const sources = await sourcesOf(vault.id)
  const indexes: Record<string, SourceIndex> = {}
  for (const s of sources) { const x = await getIndex(s.id); if (x) indexes[s.id] = x }
  return { vault, docs, memory: await memoryOf(vault.id), indexes, draft: (await getDraft(vault.id)) || undefined, sources: open ? sources : sources.map(({ oauth, ...s }) => ({ ...s, token: '', offline: s.kind === 'mcp' && (!!s.token || !!oauth) ? true : s.offline })) }
}
const pack = (b: Backup, files: Zippable) => {
  files['data.json'] = strToU8(JSON.stringify(b))
  return new Blob([zipSync(files, { level: 6 }) as Uint8Array<ArrayBuffer>], { type: 'application/zip' })
}
/** 导出一个用户，多半是给别人的：资料、文件、连接器和目录、填写记忆。授权和 API Key 不带 */
export async function exportUser(id: string): Promise<Blob> {
  const files: Zippable = {}
  const v = (await listVaults()).find((x) => x.id === id)!
  return pack({ app: 'zhitian', version: 2, users: [await packUser(v, files, false)] }, files)
}
/** 导出整个插件：全部用户，加上模型接口、API Key 和连接器授权 */
export async function exportAll(): Promise<Blob> {
  const files: Zippable = {}
  const users: Backup['users'] = []
  for (const v of await listVaults()) if (!(await isBlank(v))) users.push(await packUser(v, files, true))
  return pack({ app: 'zhitian', version: 3, users, settings: await getSettings() }, files)
}

/** 读进来但还没有存的备份 */
export interface Incoming extends Pick<Backup, 'users' | 'settings'> { blobOf: (d: DocMeta & { file?: string; data?: string }) => Blob }
/** 也认得 1.1 及以前的 JSON 备份 */
export async function readBackup(file: Blob): Promise<Incoming> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  const bad = new Error('这不是从这里导出的文件')
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    const zip = unzipSync(bytes)
    if (!zip['data.json']) throw bad
    const b = JSON.parse(strFromU8(zip['data.json'])) as Backup
    if (b.app !== 'zhitian' || !Array.isArray(b.users)) throw bad
    return { users: b.users, settings: b.settings, blobOf: (d) => new Blob(d.file && zip[d.file] ? [zip[d.file] as Uint8Array<ArrayBuffer>] : [], { type: d.mime }) }
  }
  let b: any
  try { b = JSON.parse(strFromU8(bytes)) } catch { throw bad }
  if (b.app !== 'zhitian' || !Array.isArray(b.vaults)) throw bad
  return {
    users: b.vaults.map((vault: Vault) => ({ vault, docs: (b.docs ?? []).filter((d: DocMeta) => d.vaultId === vault.id), memory: {}, sources: [], indexes: {} })),
    blobOf: (d) => fromBase64(d.data!, d.mime),
  }
}
/** 备份里的这个用户，现在是不是已经有了 */
const sameUser = (all: Vault[], v: Vault) => all.find((x) => x.id === v.id) ?? all.find((x) => !x.unnamed && x.name === v.name && x.kind === (v.kind ?? 'person'))
export async function clashes(b: Incoming): Promise<Vault[]> {
  const all = await listVaults()
  const blank = new Set<string>()
  for (const v of all) if (await isBlank(v)) blank.add(v.id)
  return b.users.flatMap((u) => sameUser(all.filter((v) => !blank.has(v.id)), u.vault) ?? [])
}

/** 存进来。已有的用户：replace 为用备份里的替换（这边多出来的文件和连接器留着），否则另存一份 */
export async function importBackup(b: Incoming, replace: boolean): Promise<Vault[]> {
  const out: Vault[] = []
  for (const u of b.users) {
    const all = await listVaults()
    const hit = sameUser(all, u.vault)
    const old = replace ? hit : undefined
    const id = old?.id ?? (hit ? uid() : u.vault.id)
    const here = old ? { docs: await docsOf(id), sources: await sourcesOf(id) } : { docs: [], sources: [] }
    const used = new Set((await getSources()).map((s) => s.id))
    // 编号被别的用户占着时换新的，「来自」和连接器目录里的引用跟着换
    const to = new Map<string, string>()
    for (const d of u.docs) to.set(d.id, here.docs.find((x) => x.hash === d.hash)?.id ?? ((await getDoc(d.id)) ? uid() : d.id))
    for (const s of u.sources ?? []) to.set(s.id, here.sources.find((x) => x.id === s.id || x.url === s.url)?.id ?? (used.has(s.id) ? uid() : s.id))
    const moved = (f: From): From => ({ ...f, id: f.id && (to.get(f.id) ?? f.id), ...(f.was ? { was: f.was.map(moved) } : {}) })
    const each = <T, R>(o: Record<string, T> | undefined, f: (x: T) => R) => o && Object.fromEntries(Object.entries(o).map(([k, x]) => [k, f(x)]))
    const vault: Vault = {
      ...u.vault, kind: u.vault.kind ?? 'person', id, name: old || !hit ? u.vault.name : freeName(u.vault.name, all.map((v) => v.name)), createdAt: old?.createdAt ?? (hit ? Date.now() + out.length : u.vault.createdAt), updatedAt: Date.now(),
      groups: u.vault.groups.map((g) => ({ ...g, ...(g.from ? { from: g.from.map(moved) } : {}), ...(g.src ? { src: each(g.src, moved) } : {}), ...(g.parts ? { parts: each(g.parts, (p) => each(p, (fs) => fs.map(moved))!) } : {}) })),
    }
    vault.changes = vault.changes?.map((c) => ({ ...c, from: moved(c.from) }))
    vault.asks = vault.asks?.map((a) => ({ ...a, from: moved(a.from) }))
    for (const d of u.docs) {
      const { file: _, data: __, ...m } = d as DocMeta & { file?: string; data?: string }
      await putDoc({ ...m, id: to.get(d.id)!, vaultId: id, blob: b.blobOf(d) })
    }
    for (const s of u.sources ?? []) {
      const now = here.sources.find((x) => x.id === to.get(s.id))
      // 备份里没带授权而这边有的，用这边的
      const auth = now && !s.token && !s.oauth ? { token: now.token, oauth: now.oauth, offline: now.offline } : {}
      await saveSource({ ...s, ...auth, id: to.get(s.id)!, vaultId: id })
      if (u.indexes?.[s.id]) await saveIndex(to.get(s.id)!, u.indexes[s.id])
    }
    if (Object.keys(u.memory ?? {}).length) await setMemory(id, old ? { ...(await memoryOf(id)), ...u.memory } : u.memory)
    if (u.draft) await setDraft(id, u.draft)
    out.push(await putVault(vault))
  }
  if (b.settings) await putSettings(b.settings)
  // 刚装好时自动建的空用户，有了真的就不要了
  for (const v of await listVaults()) if (!out.some((x) => x.id === v.id) && (await isBlank(v))) await deleteVault(v.id)
  return out
}

/** 旧版（求职科研助手 0.1.x）的个人资料，首次启动时转成一个用户 */
export async function migrateLegacy(): Promise<Vault | null> {
  if (!(await indexedDB.databases()).some((d) => d.name === 'career-copilot')) return null
  const old = await done(indexedDB.open('career-copilot'))
  const p = old.objectStoreNames.contains('kv')
    ? await done(old.transaction('kv').objectStore('kv').get('profile') as IDBRequest<Record<string, any> | undefined>)
    : undefined
  old.close()
  if (!p) return null
  const flat = (x: unknown) => (Array.isArray(x) ? x.join('\n') : typeof x === 'string' ? x : '')
  const v = newVault(p.basic?.name || '我')
  const pick = (o: Record<string, unknown>, map: Record<string, string>) =>
    Object.fromEntries(Object.entries(map).map(([to, from]) => [to, from.split('|').map((k) => flat(o[k])).find(Boolean) ?? '']).filter(([, x]) => x))
  for (const [k, x] of Object.entries(p.basic ?? {})) if (flat(x)) v.groups[0].fields[{ location: 'city', portfolio: 'homepage' }[k] ?? canonicalKey('basic', k)] ??= flat(x)
  const sum = p.summaries?.[0]
  if (sum) v.groups[0].fields.summary = sum.zh || sum.en || ''
  const add = (type: Vault['groups'][number]['type'], fields: Record<string, string>) =>
    Object.keys(fields).length && v.groups.push({ id: uid(), type, fields, from: [{ kind: 'doc', name: '旧版数据', at: Date.now() }] })
  for (const e of p.education ?? []) add('education', pick(e, { school: 'school|schoolEn', degree: 'degree', major: 'major|majorEn', gpa: 'gpa', startDate: 'startDate', endDate: 'endDate', city: 'city', courses: 'courses', description: 'description' }))
  for (const e of p.experiences ?? []) {
    const named = e.type === 'project' || e.type === 'research'
    add(e.type ?? 'work', pick(e, { [named ? 'title' : 'organization']: 'organization|organizationEn', role: 'role|roleEn', startDate: 'startDate', endDate: 'endDate', city: 'city', description: 'highlights|highlightsEn', link: 'link' }))
  }
  for (const e of p.publications ?? []) add('publication', pick(e, { title: 'title', authors: 'authors', venue: 'venue', date: 'year', link: 'link' }))
  const skills = (p.skills ?? []).flatMap((s: { items?: string[] }) => s.items ?? []).join('、')
  if (skills) add('skill', { items: skills })
  for (const e of p.languages ?? []) add('language', pick(e, { language: 'language', level: 'level' }))
  return putVault(v)
}
