// IndexedDB：用户资料与原始文件。浏览器扩展的各页面共享同一个库，改动通过 BroadcastChannel 通知。
import type { Doc, DocMeta, Kind, Vault } from './types.ts'
import { newVault, uid } from './vault.ts'
import { canonicalKey } from './concepts.ts'
import { dropUser } from './store.ts'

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

// ---- 备份 ----
export const toBase64 = async (b: Blob): Promise<string> => {
  const bytes = new Uint8Array(await b.arrayBuffer())
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}
export const fromBase64 = (s: string, mime: string) => new Blob([Uint8Array.from(atob(s), (c) => c.charCodeAt(0))], { type: mime })

interface Backup { app: 'zhitian'; version: 1; vaults: Vault[]; docs: (DocMeta & { data: string })[] }

export async function exportBackup(): Promise<Blob> {
  const vaults = await listVaults()
  const docs: Backup['docs'] = []
  for (const v of vaults) for (const { blob, ...m } of await docsOf(v.id)) docs.push({ ...m, data: await toBase64(blob) })
  return new Blob([JSON.stringify({ app: 'zhitian', version: 1, vaults, docs } satisfies Backup)], { type: 'application/json' })
}

/** 以新 ID 导入，不覆盖现有用户资料 */
export async function importBackup(text: string): Promise<number> {
  const b = JSON.parse(text) as Backup
  if (b.app !== 'zhitian' || !Array.isArray(b.vaults)) throw new Error('这不是智填的备份文件')
  for (const v of b.vaults) {
    const id = uid()
    await putVault({ ...v, kind: v.kind ?? 'person', id })
    for (const { data, ...m } of (b.docs ?? []).filter((d) => d.vaultId === v.id)) await putDoc({ ...m, id: uid(), vaultId: id, blob: fromBase64(data, m.mime) })
  }
  return b.vaults.length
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
    Object.keys(fields).length && v.groups.push({ id: uid(), type, fields, source: '旧版数据' })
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
