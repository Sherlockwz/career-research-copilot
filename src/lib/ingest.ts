// 文件入库：先保存原件，再解析合并。解析失败不影响文件保存与后续作为附件上传。
import type { Doc, DocMeta, Extraction, Vault } from './types.ts'
import { extract } from './ai.ts'
import { createVault, docsOf, getDoc, listVaults, putDoc, updateDoc, updateVault } from './db.ts'
import { readDoc, sha } from './docs.ts'
import { docCategory } from './match.ts'
import { getModel, modelReady } from './store.ts'
import { mergeExtraction, nameMismatch, uid } from './vault.ts'

export const MAX_FILE = 25 * 1024 * 1024

/** 保存文件，返回需要解析的文件 ID；同一信息库内按内容去重，不重复花 token */
export async function addFiles(vaultId: string, files: File[]): Promise<{ ids: string[]; skipped: string[] }> {
  const have = new Map((await docsOf(vaultId)).map((d) => [d.hash, d.name]))
  const ids: string[] = []
  const skipped: string[] = []
  for (const f of files) {
    if (f.size > MAX_FILE) { skipped.push(`${f.name} 超过 25 MB`); continue }
    if (!f.size) { skipped.push(`${f.name} 是空文件`); continue }
    const hash = await sha(f)
    if (have.has(hash)) { skipped.push(`${f.name} 已经存过`); continue }
    have.set(hash, f.name)
    const d: Doc = { id: uid(), vaultId, name: f.name, mime: f.type || 'application/octet-stream', size: f.size, hash, blob: new Blob([f], { type: f.type }), category: docCategory(f.name) ?? '其他', title: '', status: 'pending', createdAt: Date.now() + ids.length }
    await putDoc(d)
    ids.push(d.id)
  }
  return { ids, skipped }
}

export async function parseDoc(id: string): Promise<void> {
  const d = await getDoc(id)
  if (!d) return
  try {
    if (!modelReady(await getModel())) {
      await updateDoc(id, (x) => { x.status = 'pending'; x.error = '配置模型后可以解析' })
      return
    }
    await updateDoc(id, (x) => { x.status = 'parsing'; x.error = undefined; x.conflicts = undefined; x.held = undefined })
    const c = await readDoc(d.name, d.mime, d.blob)
    if (!c) {
      await updateDoc(id, (x) => { x.status = 'stored'; x.error = '这种格式只保存原件，不解析内容' })
      return
    }
    const ex = await extract(d.name, c.text, c.images)
    await updateDoc(id, (x) => { x.category = ex.category === '其他' ? x.category : ex.category; x.title = ex.title; x.error = c.note })
    await absorb(d, ex)
  } catch (e) {
    await updateDoc(id, (x) => { x.status = 'error'; x.error = (e as Error).message }).catch(() => {})
  }
}

async function absorb(d: DocMeta, ex: Extraction, force = false) {
  let held = false
  let conflicts: Doc['conflicts']
  await updateVault(d.vaultId, (v) => {
    held = !force && !!nameMismatch(v, ex)
    if (!held) conflicts = mergeExtraction(v, ex, ex.title || d.name)
  })
  await updateDoc(d.id, (x) => { x.status = 'done'; x.held = held ? ex : undefined; x.conflicts = conflicts?.length ? conflicts : undefined })
}

/** 用户确认：姓名虽不同，仍属于这个信息库 */
export async function acceptHeld(id: string) {
  const d = await getDoc(id)
  if (d?.held) await absorb(d, d.held, true)
}
/** 用户确认：这是另一个人的文件，移到（或新建）对应的信息库 */
export async function moveHeld(id: string): Promise<Vault | null> {
  const d = await getDoc(id)
  const name = d?.held?.groups.find((g) => g.type === 'basic')?.fields.name
  if (!d?.held || !name) return null
  const v = (await listVaults()).find((x) => x.name === name || x.groups.some((g) => g.type === 'basic' && g.fields.name === name)) ?? (await createVault(name))
  const ex = d.held
  await updateDoc(id, (x) => { x.vaultId = v.id })
  await absorb({ ...d, vaultId: v.id }, ex, true)
  return v
}

/** 同时解析最多 3 份 */
export async function parseAll(ids: string[]) {
  const rest = [...ids]
  await Promise.all(Array.from({ length: 3 }, async () => { for (let id = rest.shift(); id; id = rest.shift()) await parseDoc(id) }))
}

/** 粘贴的文字或网页正文 */
export async function addText(vaultId: string, target: string, text: string): Promise<{ added: number; other: string | null }> {
  const ex = await extract(target, text)
  let other: string | null = null
  let added = 0
  await updateVault(vaultId, (v) => {
    other = nameMismatch(v, ex)
    if (other) return
    mergeExtraction(v, ex, ex.title || target)
    added = ex.groups.reduce((n, g) => n + Object.keys(g.fields).length, 0)
  })
  return { added, other }
}
