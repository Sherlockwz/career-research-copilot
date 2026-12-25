// 文件入库：先保存原件，再解析合并。解析失败不影响文件保存与后续作为附件上传。
import type { Ask, Doc, DocMeta, Extraction, From, Source, Vault } from './types.ts'
import { chunks, edit, extract, pairLine, PER_CALL, remarkLine } from './ai.ts'
import { room, type ImagePart } from './llm.ts'
import { startJob, type Hand } from './jobs.ts'
import { createVault, deleteDoc, docsOf, getDoc, listVaults, putDoc, updateDoc, updateVault } from './db.ts'
import { readDoc, sha } from './docs.ts'
import { docCategory } from './match.ts'
import { JOIN } from './note.ts'
import { norm } from './text.ts'
import { keepWhole } from './whole.ts'
import { getModels, modelReady, saveSource, sourcesOf } from './store.ts'
import { foldersOf, freePath, grounded, join as path, moved, nameOf, parentOf, SAYS_FILE, whichFiles, type FileRef } from './shelf.ts'
import { absorbInto, answerText, applyTracked, ask, pullOut, settle, type Answer } from './review.ts'
import { basicOf, groupTitle, identify, nameMismatch, owner, uid, whose, type Ops } from './vault.ts'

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

const docFrom = (d: DocMeta): From => ({ kind: 'doc', id: d.id, name: d.name, at: d.createdAt })
/** 文件名上写着另一个用户的姓名，而没有写这个用户的 */
function writtenOn(file: string, v: Vault, others: Vault[]): Doc['who'] {
  const on = (x: Vault) => whose(x).some((n) => n.length > 1 && norm(file).includes(norm(n)))
  const o = v.kind === 'org' || on(v) ? undefined : others.find((x) => x.kind !== 'org' && on(x))
  return o && owner(o).name ? owner(o) : undefined
}
/** 以前存的文件，文件名上写着别人的，不再套上这个用户的姓名 */
export async function nameOthers(vaultId: string): Promise<void> {
  const all = await listVaults()
  const v = all.find((x) => x.id === vaultId)
  if (!v) return
  for (const d of await docsOf(vaultId)) {
    if (d.who || d.same || d.status !== 'done') continue
    const who = writtenOn(d.name, v, all.filter((x) => x !== v))
    if (who) await updateDoc(d.id, (x) => { x.who = who })
  }
}
const nameIn = (ex: Extraction) => ex.groups.find((g) => g.type === 'basic')?.fields.name
async function absorb(d: DocMeta, ex: Extraction, force = false): Promise<number> {
  let held = false
  let made = 0
  let who: Doc['who']
  const others = (await listVaults()).filter((v) => v.id !== d.vaultId)
  const taken = others.map((v) => v.name)
  const from = docFrom(d)
  await updateVault(d.vaultId, (v) => {
    const b = ex.groups.find((g) => g.type === 'basic')?.fields
    const other = nameMismatch(v, ex)
    // 里面没写姓名的，看文件名上是不是写着别的用户
    who = other ? { name: other, nameEn: b?.nameEn } : b?.name ? undefined : writtenOn(d.name, v, others)
    held = !force && !d.same && !!who
    if (held) return
    identify(v, nameIn(ex), ex.kind, taken)
    const asks = v.asks?.length ?? 0
    made = absorbInto(v, ex, from).length + (v.asks?.length ?? 0) - asks
  })
  await updateDoc(d.id, (x) => { x.status = 'done'; x.held = held ? ex : undefined; x.who = held ? who : undefined })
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
  if (!d?.held) return
  await updateDoc(id, (x) => { x.same = true })
  await absorb(d, d.held, true)
}
/** 用户确认：内容不要，文件留着（选了不留原件的一起删掉） */
export async function refuseHeld(id: string) {
  const d = await getDoc(id)
  if (d) await updateVault(d.vaultId, (v) => { pullOut(v, docFrom(d)) })
  await updateDoc(id, (x) => { x.held = undefined })
  await dropOriginal(id)
}
/** 用户确认：这是另一个人的文件，移到（或新建）对应的用户资料 */
export async function moveHeld(id: string): Promise<Vault | null> {
  const d = await getDoc(id)
  const name = d?.held && (d.who?.name ?? nameIn(d.held))
  if (!d?.held || !name) return null
  const v = (await listVaults()).find((x) => x.name === name || x.groups.some((g) => g.type === 'basic' && g.fields.name === name)) ?? (await createVault(name, d.held.kind))
  const ex = d.held
  await updateVault(d.vaultId, (x) => { pullOut(x, docFrom(d)) })
  // 那边已经有同一份、也整理过了，这份就不要了
  if ((await docsOf(v.id)).some((x) => x.id !== id && x.hash === d.hash && x.status === 'done')) { await deleteDoc(id); return v }
  await updateDoc(id, (x) => { x.vaultId = v.id; x.folder = undefined })
  await absorb({ ...d, vaultId: v.id }, ex, true)
  return v
}

/** 一段很长的文字（整份简历）当作文件保存和解析 */
export const textFile = (text: string) => new File([text], `粘贴的文字 ${new Date().toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).replace(/[/:]/g, '-')}.txt`, { type: 'text/plain' })

type Said = { made: number; asked: number; reply: string }
type Look = (queries: string[]) => Promise<string[] | null>
const getVault = async (id: string) => { const v = (await listVaults()).find((x) => x.id === id); if (!v) throw new Error('这个用户已被删除'); return v }
/** 把模型给的改动写进资料，返回改了几处、问了几个 */
async function put(vaultId: string, ops: Ops, from: From, origin: string): Promise<{ made: number; asked: number }> {
  const taken = (await listVaults()).filter((v) => v.id !== vaultId).map((v) => v.name)
  let made = 0
  let asked = 0
  await updateVault(vaultId, (v) => {
    const n = v.asks?.length ?? 0
    made = applyTracked(v, ops, from, origin.slice(0, 600)).length
    asked = (v.asks?.length ?? 0) - n
    identify(v, basicOf(v).name, v.kind, taken)
  })
  return { made, asked }
}
const told = (n: { made: number; asked: number }, reply: string): Said => ({ ...n, reply: n.made || n.asked ? '' : reply })
/** 用户用一句话改资料。内容在上传过的文件里就去看文件，在连接器里就去找。返回改动数、提问数和模型的说明 */
export async function say(vaultId: string, text: string, from: From, look: Look, origin = text, { signal, step }: Partial<Hand> = {}, /** 是在回答提问，不是新说的一句话 */ reply = false): Promise<Said> {
  const vault = await getVault(vaultId)
  // 整理文件时问的，文件刚读过，不用再读一遍
  const files = reply && from.kind !== 'say' ? [] : (await docsOf(vaultId)).filter((d) => !d.gone && !d.held && d.status !== 'staged')
  const about = (id: string) => vault.groups.filter((g) => g.type !== 'basic' && g.from?.some((f) => f.id === id)).map(groupTitle).slice(0, 12).join('、')
  const refs = files.map((d): FileRef => ({ id: d.id, name: d.name, title: d.title, category: d.category, folder: d.folder, remark: d.remark, about: about(d.id) }))
  let ops = await edit(vault, text, { files: refs.map((f) => [f.folder ? `${f.folder}/${f.name}` : f.name, [f.title, f.about, f.remark].filter(Boolean).join('，').slice(0, 120)].join('|')) }, signal)
  const changed = [...ops.set.map(([, x]) => x), ...ops.add.flatMap((g) => Object.values(g.fields))]
  const conn = /连接器|笔记|网页|主页/.test(text) || (await sourcesOf(vaultId)).some((s) => text.toLowerCase().includes(s.name.toLowerCase()))
  const says = SAYS_FILE.test(text)
  // 用户自己写明了新内容的直接改；里面有用户没说过的，就是该去看文件的
  const direct = (changed.length > 0 || ops.remove.length > 0) && changed.every((x) => grounded(x, text) && (!says || /\d/.test(x) || norm(text).includes(norm(x))))
  const nothing = !changed.length && !ops.remove.length && !ops.asks.length
  if (files.length && !conn && (ops.files.length || ops.search.length || nothing || (says && !direct))) {
    const ids = whichFiles(text, ops.search, ops.files.flatMap((n) => refs[n - 1]?.id ?? []), refs)
    // 只有几份时都看一遍，多了就问是哪份
    if (!ids.length && says && files.length <= 3) ids.push(...files.map((d) => d.id))
    if (ids.length) {
      const got = await readFor(vaultId, text, ids, from, origin, { signal, step })
      if (got.made || got.asked || !ops.search.length) return got
      const more = await fromConnectors()
      return more ?? got
    }
    if (says) {
      await updateVault(vaultId, (v) => { v.asks = [...(v.asks ?? []), { id: uid(), from, at: Date.now(), q: '要看哪份文件？', options: [...files.map((d) => d.name), '都不看'], multi: true, read: { text, ids: files.map((d) => d.id) } }] })
      return { made: 0, asked: 1, reply: '' }
    }
  }
  async function fromConnectors(): Promise<Said | undefined> {
    const found = await look(ops.search)
    if (!found?.length) return
    const next = await edit(await getVault(vaultId), text, { snippets: found }, signal)
    signal?.throwIfAborted()
    return told(await put(vaultId, next, from, origin), next.reply)
  }
  if (ops.search.length) {
    const got = await fromConnectors()
    if (got) return got
    if ((await sourcesOf(vaultId)).length) return { made: 0, asked: 0, reply: files.length && !conn ? '文件和连接器里都没有找到相关内容' : '连接器里没有找到相关内容' }
  }
  signal?.throwIfAborted()
  return told(await put(vaultId, ops, from, origin), ops.reply)
}

/** 带着用户的话去看这几份文件，一份一份来，改动记在各自的文件名下 */
export async function readFor(vaultId: string, text: string, ids: string[], said: From, origin: string, { signal, step }: Partial<Hand> = {}): Promise<Said> {
  let made = 0
  let asked = 0
  const notes: string[] = []
  const seen: string[] = []
  for (const [i, id] of ids.entries()) {
    const d = await getDoc(id)
    if (!d) continue
    const at = ids.length > 1 ? `，${i + 1} / ${ids.length}` : ''
    step?.(`正在看「${d.name}」${at}`)
    try {
      const c = await readDoc(d.name, d.mime, d.blob, { signal, on: step })
      if (!c) { notes.push(`「${d.name}」这种格式读不了`); continue }
      const parts: { text: string; images: ImagePart[] }[] = c.text.replace(/\s/g, '').length >= 40 || !c.images.length ? chunks(c.text, Math.max(1200, Math.min(9000, Math.floor(await room(8000) * 0.5)))).map((t) => ({ text: t, images: [] })) : []
      for (let k = 0; k < c.images.length; k += PER_CALL) parts.push({ text: '', images: c.images.slice(k, k + PER_CALL) })
      if (!parts.length) { notes.push(`「${d.name}」里没有读到内容`); continue }
      let lost = 0
      for (const [k, p] of parts.entries()) {
        signal?.throwIfAborted()
        step?.(`正在看「${d.name}」${parts.length > 1 ? `第 ${k + 1} / ${parts.length} 部分` : ''}${at}`)
        const ops = await edit(await getVault(vaultId), text, { doc: { name: d.name, ...p } }, signal)
        signal?.throwIfAborted()
        if (!p.images.length) {
          // 数字在文件里找不到原文的不写进去
          const real = (x: string) => grounded(x, `${c.text}\n${text}`)
          const n = ops.set.length
          ops.set = ops.set.filter(([, x]) => real(x))
          lost += n - ops.set.length
          for (const g of ops.add) for (const [key, x] of Object.entries(g.fields)) if (!real(x)) { delete g.fields[key]; lost++ }
          ops.add = ops.add.filter((g) => Object.keys(g.fields).length)
        }
        const got = await put(vaultId, ops, { kind: 'doc', id: d.id, name: d.name, at: d.createdAt, said: { name: said.name, at: said.at } }, origin)
        made += got.made
        asked += got.asked
      }
      seen.push(d.name)
      if (lost) notes.push(`「${d.name}」有 ${lost} 项找不到原文，没有写进资料`)
    } catch (e) {
      if (signal?.aborted) throw e
      notes.push(`「${d.name}」没有读成：${(e as Error).message}`)
    }
  }
  if (!made && !asked && seen.length) notes.unshift(`看了「${seen.join('」「')}」，没有需要更新的内容`)
  return { made, asked, reply: notes.join('；') }
}

/** 提交回答：冲突题直接改，其余的连同问题一起交给模型更新资料 */
export async function answerAsks(vaultId: string, answers: Answer[], look: Look, hand: Partial<Hand> = {}): Promise<Said> {
  let rest: { ask: Ask; answer: Answer }[] = []
  const held: { ex: Extraction; from: From }[] = []
  const join: Source[] = []
  const read: { q: Ask; ids: string[] }[] = []
  await updateVault(vaultId, (v) => {
    for (const a of answers) {
      const q = v.asks?.find((x) => x.id === a.id)
      if (q?.join && a.picks.length) {
        const every = JOIN[a.picks[0]]?.[1]
        if (every != null) join.push({ ...q.join, vaultId, every, seen: q.at, tried: q.at })
        v.asks = v.asks!.filter((x) => x !== q)
        continue
      }
      if (q?.read && a.picks.length) {
        const ids = a.picks.flatMap((i) => q.read!.ids[i] ?? [])
        if (ids.length) read.push({ q, ids })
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
  const only = rest.length === answers.length
  const sum: Said = { made: 0, asked: 0, reply: '' }
  for (const { q, ids } of read) {
    const got = await readFor(vaultId, q.read!.text, ids, q.from, q.read!.text, hand)
    sum.made += got.made
    sum.asked += got.asked
    sum.reply = [sum.reply, got.reply].filter(Boolean).join('；')
  }
  if (!rest.length) return sum
  const got = await say(vaultId, answerText(rest), rest[0].ask.from, look, '', hand, true)
  const done = new Set(rest.map((r) => r.ask.id))
  await updateVault(vaultId, (v) => { v.asks = v.asks?.filter((x) => !done.has(x.id)) })
  if (only && !got.made && !got.asked && !got.reply) got.reply = '资料没有变化'
  return { made: sum.made + got.made, asked: sum.asked + got.asked, reply: [sum.reply, got.reply].filter(Boolean).join('；') }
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

// ---- 文件夹 ----
/** 新建一个，返回它的路径 */
export async function newFolder(vaultId: string, parent = ''): Promise<string> {
  const docs = await docsOf(vaultId)
  let made = ''
  await updateVault(vaultId, (v) => { made = freePath(foldersOf(v.folders, docs), parent, '新建文件夹'); v.folders = [...(v.folders ?? []), made] })
  return made
}
/** 改名或换地方，返回新的路径。放不进自己里面 */
export async function placeFolder(vaultId: string, from: string, parent: string, name = nameOf(from)): Promise<string> {
  const docs = await docsOf(vaultId)
  if (parent === from || parent.startsWith(`${from}/`) || path(parent, name) === from) return from
  let to = from
  await updateVault(vaultId, (v) => {
    const all = foldersOf(v.folders, docs)
    to = freePath(all.filter((x) => x !== from), parent, name)
    v.folders = all.map((x) => moved(x, from, to))
  })
  for (const d of docs) if (d.folder && moved(d.folder, from, to) !== d.folder) await updateDoc(d.id, (x) => { x.folder = moved(x.folder!, from, to) })
  return to
}
/** 删掉文件夹，里面的文件和子文件夹挪到上一层 */
export async function dropFolder(vaultId: string, dir: string): Promise<void> {
  const docs = await docsOf(vaultId)
  const up = parentOf(dir)
  const lift = (p: string) => (p === dir ? up : p.startsWith(`${dir}/`) ? path(up, p.slice(dir.length + 1)) : p)
  await updateVault(vaultId, (v) => { v.folders = [...new Set(foldersOf(v.folders, docs).map(lift).filter(Boolean))] })
  for (const d of docs) if (d.folder && lift(d.folder) !== d.folder) await updateDoc(d.id, (x) => { x.folder = lift(x.folder!) || undefined })
}
export const placeDoc = (id: string, folder: string) => updateDoc(id, (d) => { d.folder = folder || undefined })
/** 还没放进文件夹的，按类别归好。返回动过的文件 */
export async function sortDocs(docs: DocMeta[]): Promise<string[]> {
  const todo = docs.filter((d) => !d.folder && d.category && d.category !== '其他')
  for (const d of todo) await placeDoc(d.id, d.category.replaceAll('/', ' '))
  return todo.map((d) => d.id)
}
