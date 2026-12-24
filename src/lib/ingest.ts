// 文件入库：先保存原件，再解析合并。解析失败不影响文件保存与后续作为附件上传。
import type { Ask, Doc, DocMeta, Extraction, From, Source, Vault } from './types.ts'
import { edit, extract, pairLine, remarkLine } from './ai.ts'
import { startJob, type Hand } from './jobs.ts'
import { createVault, deleteDoc, docsOf, getDoc, listVaults, putDoc, updateDoc, updateVault } from './db.ts'
import { readDoc, sha } from './docs.ts'
import { docCategory } from './match.ts'
import { JOIN } from './note.ts'
import { norm } from './text.ts'
import { keepWhole } from './whole.ts'
import { getModels, modelReady, saveSource } from './store.ts'
import { absorbInto, answerText, applyTracked, ask, settle, type Answer } from './review.ts'
import { basicOf, identify, nameMismatch, uid } from './vault.ts'

export const MAX_FILE = 25 * 1024 * 1024

/** 收下文件，先放着等用户写说明、决定留不留原件；同一用户内按内容去重，不重复花 token */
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
    const d: Doc = { id: uid(), vaultId, name: f.name, mime: f.type || 'application/octet-stream', size: f.size, hash, blob: new Blob([f], { type: f.type }), category: docCategory(f.name) ?? '其他', title: '', status: 'staged', createdAt: Date.now() + ids.length }
    await putDoc(d)
    ids.push(d.id)
  }
  return { ids, skipped }
}

/** 确认待处理的文件：写了共同说明的，补到每一份上 */
export async function confirmDocs(ids: string[], common = ''): Promise<void> {
  for (const id of ids) await updateDoc(id, (d) => { if (d.status === 'staged') { d.status = 'pending'; d.remark = [d.remark?.trim(), common.trim()].filter(Boolean).join('；') || undefined } })
}

/** 同一份文件不会被两个窗口同时解析；整个页面同时最多读两份。停止后回到待整理，备注还在 */
export async function parseDoc(d: DocMeta): Promise<void> {
  let on = false
  const done = await startJob({ id: `doc:${d.id}`, vaultId: d.vaultId, name: d.name, icon: 'file', lane: 'read', size: 2 }, (h) =>
    navigator.locks.request(`parse-${d.id}`, { ifAvailable: true }, async (lock) => { if (lock) { on = true; return parse(d.id, h) } }))
  if (!done && (on || (await getDoc(d.id))?.status === 'pending')) await updateDoc(d.id, (x) => { x.status = 'staged'; x.error = undefined }).catch(() => {})
}

async function parse(id: string, { signal, step }: Hand): Promise<string | undefined> {
  const d = await getDoc(id)
  if (!d) return
  try {
    if (!modelReady(await getModels())) {
      await updateDoc(id, (x) => { x.status = 'pending'; x.error = '选好模型后可以解析' })
      return
    }
    await updateDoc(id, (x) => { x.status = 'parsing'; x.error = undefined; x.conflicts = undefined; x.held = undefined })
    const c = await readDoc(d.name, d.mime, d.blob, { signal, on: step })
    signal.throwIfAborted()
    if (!c && d.once) throw new Error('这种格式不能解析，原件先留着')
    if (!c) {
      await updateDoc(id, (x) => { x.status = 'stored'; x.error = '这种格式只保存原件，不解析内容' })
      return
    }
    const v = (await listVaults()).find((x) => x.id === d.vaultId)
    const got = await extract(d.name, c.text, c.images, remarkLine(d.remark ?? '') + (v ? pairLine(v, c.text) : ''), {
      signal,
      on: (r) => step([r.parts > 1 ? `第 ${r.part} / ${r.parts} 部分` : '', r.found ? `找到 ${r.found} 项` : '', r.last].filter(Boolean).join('，')),
    })
    signal.throwIfAborted()
    // 模型爱概括，正文照原文抄回来
    const first = keepWhole(got, c.text, d.name, false)
    // 还有整段没收进来的，只把漏掉的原文再整理一次
    if (norm(first.lost).length >= 30) {
      step('正在补上漏掉的内容')
      const more = await extract(d.name, first.lost, [], '这是同一份资料里上次漏掉的部分，只整理这里写着的，每一句都要收进去\n', { signal }).catch((e) => { if (signal.aborted) throw e; return null })
      const basic = got.groups.find((g) => g.type === 'basic')?.fields ?? {}
      if (more) got.groups.push(...more.groups.flatMap((g) => {
        const fields = g.type === 'basic' ? Object.fromEntries(Object.entries(g.fields).filter(([k]) => !basic[k])) : g.fields
        return Object.keys(fields).length ? [{ ...g, fields }] : []
      }))
    }
    const { lost: _, ...ex } = keepWhole(got, c.text, d.name)
    await updateDoc(id, (x) => { x.category = ex.category === '其他' ? x.category : ex.category; x.title = ex.title; x.titleEn = ex.titleEn; x.error = [c.note, ex.note].filter(Boolean).join('；') || undefined })
    const n = await absorb(d, ex)
    return [n ? '' : '没有新的内容', c.note, ex.note].filter(Boolean).join('；')
  } catch (e) {
    if (signal.aborted) throw e
    await updateDoc(id, (x) => { x.status = 'error'; x.error = (e as Error).message }).catch(() => {})
  }
}

const nameIn = (ex: Extraction) => ex.groups.find((g) => g.type === 'basic')?.fields.name
async function absorb(d: DocMeta, ex: Extraction, force = false): Promise<number> {
  let held = false
  let made = 0
  const taken = (await listVaults()).filter((v) => v.id !== d.vaultId).map((v) => v.name)
  const from = { kind: 'doc' as const, id: d.id, name: d.name, at: d.createdAt }
  await updateVault(d.vaultId, (v) => {
    held = !force && !!nameMismatch(v, ex)
    if (held) return
    identify(v, nameIn(ex), ex.kind, taken)
    const asks = v.asks?.length ?? 0
    made = absorbInto(v, ex, from).length + (v.asks?.length ?? 0) - asks
  })
  await updateDoc(d.id, (x) => { x.status = 'done'; x.held = held ? ex : undefined })
  if (d.once) await dropOriginal(d.id)
  return held ? 1 : made
}

/** 不留原件：内容已经整理完就删掉，还有没回答的问题时只留问题 */
export async function dropOriginal(id: string) {
  const d = await getDoc(id)
  if (!d?.once || d.status !== 'done') return
  if (d.held) await updateDoc(id, (x) => { x.gone = true; x.blob = new Blob([]); x.size = 0 })
  else await deleteDoc(id)
}

/** 用户确认：姓名虽不同，仍属于这个用户资料 */
export async function acceptHeld(id: string) {
  const d = await getDoc(id)
  if (d?.held) await absorb(d, d.held, true)
}
/** 用户确认：内容不要，文件留着（选了不留原件的一起删掉） */
export async function refuseHeld(id: string) {
  await updateDoc(id, (x) => { x.held = undefined })
  await dropOriginal(id)
}
/** 用户确认：这是另一个人的文件，移到（或新建）对应的用户资料 */
export async function moveHeld(id: string): Promise<Vault | null> {
  const d = await getDoc(id)
  const name = d?.held && nameIn(d.held)
  if (!d?.held || !name) return null
  const v = (await listVaults()).find((x) => x.name === name || x.groups.some((g) => g.type === 'basic' && g.fields.name === name)) ?? (await createVault(name, d.held.kind))
  const ex = d.held
  await updateDoc(id, (x) => { x.vaultId = v.id })
  await absorb({ ...d, vaultId: v.id }, ex, true)
  return v
}

/** 一段很长的文字（整份简历）当作文件保存和解析 */
export const textFile = (text: string) => new File([text], `粘贴的文字 ${new Date().toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).replace(/[/:]/g, '-')}.txt`, { type: 'text/plain' })

/** 用户用一句话改资料。返回改动数、提问数和模型的说明 */
export async function say(vaultId: string, text: string, from: From, look: (queries: string[]) => Promise<string[] | null>, origin = text, signal?: AbortSignal): Promise<{ made: number; asked: number; reply: string }> {
  const get = async () => { const v = (await listVaults()).find((x) => x.id === vaultId); if (!v) throw new Error('这个用户已被删除'); return v }
  let ops = await edit(await get(), text, [], signal)
  if (ops.search.length) {
    const found = await look(ops.search)
    if (found?.length) ops = await edit(await get(), text, found, signal)
    else if (found) return { made: 0, asked: 0, reply: '连接器里没有找到相关内容' }
  }
  signal?.throwIfAborted()
  const taken = (await listVaults()).filter((v) => v.id !== vaultId).map((v) => v.name)
  let made = 0
  let asked = 0
  await updateVault(vaultId, (v) => {
    const n = v.asks?.length ?? 0
    made = applyTracked(v, ops, from, origin.slice(0, 600)).length
    asked = (v.asks?.length ?? 0) - n
    identify(v, basicOf(v).name, v.kind, taken)
  })
  return { made, asked, reply: ops.reply }
}

/** 提交回答：冲突题直接改，其余的连同问题一起交给模型更新资料 */
export async function answerAsks(vaultId: string, answers: Answer[], look: (queries: string[]) => Promise<string[] | null>, signal?: AbortSignal): Promise<{ made: number; asked: number; reply: string }> {
  let rest: { ask: Ask; answer: Answer }[] = []
  const held: { ex: Extraction; from: From }[] = []
  const join: Source[] = []
  await updateVault(vaultId, (v) => {
    for (const a of answers) {
      const q = v.asks?.find((x) => x.id === a.id)
      if (q?.join && a.picks.length) {
        const every = JOIN[a.picks[0]]?.[1]
        if (every != null) join.push({ ...q.join, vaultId, every, seen: q.at, tried: q.at })
        v.asks = v.asks!.filter((x) => x !== q)
        continue
      }
      if (!q?.hold || !a.picks.length) continue
      if (a.picks[0] === 0) held.push({ ex: q.hold, from: q.from })
      v.asks = v.asks!.filter((x) => x !== q)
    }
    rest = settle(v, answers)
    for (const h of held) absorbInto(v, h.ex, h.from)
  })
  for (const s of join) await saveSource(s)
  if (!rest.length) return { made: 0, asked: 0, reply: '' }
  const got = await say(vaultId, answerText(rest), rest[0].ask.from, look, '', signal)
  const done = new Set(rest.map((r) => r.ask.id))
  await updateVault(vaultId, (v) => { v.asks = v.asks?.filter((x) => !done.has(x.id)) })
  return got
}

/** 1.1 留下的冲突，搬到统一的提问里 */
export async function adoptConflicts(d: Doc) {
  const old = d.conflicts
  if (!old?.length) return
  await updateDoc(d.id, (x) => { x.conflicts = undefined })
  await updateVault(d.vaultId, (v) => {
    const g = v.groups.find((x) => x.type === 'basic')
    if (g) ask(v, { kind: 'doc', id: d.id, name: d.name, at: d.createdAt }, old.map((c) => ({ ...c, group: g.id })))
  })
}
