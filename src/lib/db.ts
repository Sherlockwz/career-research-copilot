// IndexedDB：用户资料与原始文件。浏览器扩展的各页面共享同一个库，改动通过 BroadcastChannel 通知。
import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate'
import type { Doc, DocMeta, From, Kind, Source, SourceIndex, Vault } from './types.ts'
import { freeName, newVault, uid, vaultSize } from './vault.ts'
import { canonicalKey } from './concepts.ts'
import { dropUser, getDraft, getIndex, memoryOf, saveIndex, saveSource, setDraft, setMemory, sourcesOf, type Memory } from './store.ts'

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
    r.onsuccess = () => ok(r.result)
    r.onerror = () => no(r.error)
  }))

const done = <T>(r: IDBRequest<T>) => new Promise<T>((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error) })

/** 读—改—写在同一事务内，多窗口同时编辑不会互相覆盖 */
async function mutate<T extends { id: string }>(store: 'vaults' | 'docs', id: string, fn: (x: T) => void): Promise<T> {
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
export const updateVault = (id: string, fn: (v: Vault) => void) =>
  mutate<Vault>('vaults', id, (v) => { fn(v); v.updatedAt = Date.now() })

/** 顺手记下的翻译，不算改了资料 */
export const keepEnglish = (id: string, en: Record<string, string>) => mutate<Vault>('vaults', id, (v) => { v.en = { ...v.en, ...en } })

export async function deleteVault(id: string): Promise<void> {
  const tx = (await db()).transaction(['vaults', 'docs'], 'readwrite')
  tx.objectStore('vaults').delete(id)
  const docs = tx.objectStore('docs')
  for (const k of await done(docs.index('vaultId').getAllKeys(id))) docs.delete(k)
  await new Promise<void>((ok, no) => { tx.oncomplete = () => ok(); tx.onerror = () => no(tx.error) })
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
  version: 2
  users: { vault: Vault; docs: (DocMeta & { file?: string })[]; memory: Memory; sources: Source[]; indexes: Record<string, SourceIndex>; draft?: string }[]
}

/** 导出一个或全部用户：资料、文件、连接器和目录、填写记忆。授权和 API Key 不带，避免随文件泄露 */
export async function exportUsers(ids?: string[]): Promise<Blob> {
  const files: Zippable = {}
  const users: Backup['users'] = []
  for (const vault of (await listVaults()).filter((v) => !ids || ids.includes(v.id))) {
    const docs: Backup['users'][0]['docs'] = []
    for (const { blob, ...m } of await docsOf(vault.id)) {
      const file = m.gone ? undefined : `files/${m.id}/${m.name.replace(/[\\/:*?"<>|]/g, '_')}`
      if (file) files[file] = [new Uint8Array(await blob.arrayBuffer()), { level: 0 }]
      docs.push({ ...m, file })
    }
    const sources = await sourcesOf(vault.id)
    const indexes: Record<string, SourceIndex> = {}
    for (const s of sources) { const x = await getIndex(s.id); if (x) indexes[s.id] = x }
    users.push({ vault, docs, memory: await memoryOf(vault.id), indexes, draft: (await getDraft(vault.id)) || undefined, sources: sources.map(({ oauth: _, ...s }) => ({ ...s, token: '', offline: s.kind === 'mcp' && (!!s.token || !!_) ? true : s.offline })) })
  }
  files['data.json'] = strToU8(JSON.stringify({ app: 'zhitian', version: 2, users } satisfies Backup))
  return new Blob([zipSync(files, { level: 6 }) as Uint8Array<ArrayBuffer>], { type: 'application/zip' })
}

/** 作为新用户加进来，不覆盖现有的。也认得 1.1 及以前的 JSON 备份 */
export async function importUsers(file: Blob): Promise<Vault[]> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  const bad = new Error('这不是从这里导出的文件')
  let users: Backup['users']
  let blobOf: (d: DocMeta & { file?: string; data?: string }) => Blob
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    const zip = unzipSync(bytes)
    if (!zip['data.json']) throw bad
    const b = JSON.parse(strFromU8(zip['data.json'])) as Backup
    if (b.app !== 'zhitian' || !Array.isArray(b.users)) throw bad
    users = b.users
    blobOf = (d) => new Blob(d.file && zip[d.file] ? [zip[d.file] as Uint8Array<ArrayBuffer>] : [], { type: d.mime })
  } else {
    let b: any
    try { b = JSON.parse(strFromU8(bytes)) } catch { throw bad }
    if (b.app !== 'zhitian' || !Array.isArray(b.vaults)) throw bad
    users = b.vaults.map((vault: Vault) => ({ vault, docs: (b.docs ?? []).filter((d: DocMeta) => d.vaultId === vault.id), memory: {}, sources: [], indexes: {} }))
    blobOf = (d) => fromBase64(d.data!, d.mime)
  }
  const out: Vault[] = []
  const taken = (await listVaults()).map((v) => v.name)
  for (const u of users) {
    const id = uid()
    // 所有编号都换新的，「来自」和连接器目录里的引用跟着换
    const to = new Map<string, string>()
    for (const x of [...u.docs, ...(u.sources ?? [])]) to.set(x.id, uid())
    const moved = (f: From): From => ({ ...f, id: f.id && (to.get(f.id) ?? f.id) })
    const vault: Vault = { ...u.vault, kind: u.vault.kind ?? 'person', id, name: freeName(u.vault.name, taken), createdAt: Date.now() + out.length, groups: u.vault.groups.map((g) => ({ ...g, ...(g.from ? { from: g.from.map(moved) } : {}), ...(g.src ? { src: Object.fromEntries(Object.entries(g.src).map(([k, f]) => [k, moved(f)])) } : {}) })) }
    vault.changes = vault.changes?.map((c) => ({ ...c, from: moved(c.from) }))
    vault.asks = vault.asks?.map((a) => ({ ...a, from: moved(a.from) }))
    for (const d of u.docs) {
      const { file: _, data: __, ...m } = d as DocMeta & { file?: string; data?: string }
      await putDoc({ ...m, id: to.get(d.id)!, vaultId: id, blob: blobOf(d) })
    }
    for (const s of u.sources ?? []) {
      await saveSource({ ...s, id: to.get(s.id)!, vaultId: id })
      if (u.indexes?.[s.id]) await saveIndex(to.get(s.id)!, u.indexes[s.id])
    }
    if (Object.keys(u.memory ?? {}).length) await setMemory(id, u.memory)
    if (u.draft) await setDraft(id, u.draft)
    taken.push(vault.name)
    out.push(await putVault(vault))
  }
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
