// 一键填写的完整流程：识别 → 本地匹配 → 模型补全 → 连接器查找 → 填入
import type { ApplyItem, Conflict, Edit, FillPlan, From, FillResult, Outcome, PageField, PageInfo, Track, Vault } from './types.ts'
import { askFill, askLookup } from './ai.ts'
import { docsOf, getDoc, toBase64, updateVault } from './db.ts'
import { accepts, adapt, fileName, fullLabel, matchFields, pickDoc, signatures, type DocRef, type MatchResult, type MemoryItem } from './match.ts'
import * as page from './page.ts'
import { refreshDue } from './refresh.ts'
import { gather, named } from './sources.ts'
import { addFillStat, getModels, modelReady, remember, siteMemory, sourcesOf } from './store.ts'
import { canonicalKey } from './concepts.ts'
import { norm } from './text.ts'
import { ask, track } from './review.ts'
import { applyEdits, basicOf, groupsOf, owner, ensureBasic, resolveRef, vaultContext, writeRef } from './vault.ts'

const revOf = (v: Vault, sources: string[]) => `${v.updatedAt}:${sources.join()}`

export interface Preview {
  info: PageInfo
  fields: PageField[]
  /** 还空着的字段 */
  open: PageField[]
  match: MatchResult
  files: { field: PageField; doc: DocRef }[]
  docs: DocRef[]
}

const docRefs = async (vaultId: string): Promise<DocRef[]> =>
  (await docsOf(vaultId)).filter((d) => !d.held && !d.gone && d.status !== 'staged').map(({ id, name, mime, category, title, titleEn = '', createdAt }) => ({ id, name, mime, category, title, titleEn, createdAt }))

/** 只读页面并做本地匹配，不联网、不花 token。填写窗口打开时自动调用 */
export async function preview(tabId: number, vault: Vault): Promise<Preview> {
  const { info, fields } = await page.scan(tabId)
  // 上一位资料填的内容视同空白，切换后可以直接改填
  const last = await filledBy(tabId)
  const others = !!last && last !== vault.id
  const open = fields.filter((f) => !f.value.trim() || (others && f.ours))
  const docs = await docRefs(vault.id)
  const memory = await siteMemory(vault.id, info.host)
  // 用全部字段匹配以保证「第几段经历」的编号正确，再只保留空字段
  const m = matchFields(fields, vault, memory, revOf(vault, (await sourcesOf(vault.id)).map((s) => s.id)))
  const blank = new Set(open.map((f) => f.id))
  const files = open.filter((f) => f.kind === 'file').flatMap((field) => { const doc = pickDoc(field, docs); return doc ? [{ field, doc }] : [] })
  return {
    info, fields, open, docs, files,
    match: { plans: m.plans.filter((p) => blank.has(p.fieldId)), unresolved: m.unresolved.filter((f) => blank.has(f.id)), missing: m.missing.filter((x) => blank.has(x.field.id)) },
  }
}

const filledBy = async (tabId: number) => ((await chrome.storage.session.get('filledBy')).filledBy as Record<number, string> | undefined)?.[tabId]
async function markFilled(tabId: number, vaultId: string) {
  const { filledBy: all = {} } = (await chrome.storage.session.get('filledBy')) as { filledBy?: Record<number, string> }
  await chrome.storage.session.set({ filledBy: { ...all, [tabId]: vaultId } })
}

export interface FillReport {
  info: PageInfo
  results: FillResult[]
  docs: DocRef[]
  warning?: string
  /** 从连接器找到、已自动存进资料的内容 */
  saved: { ref: string; label: string; value: string }[]
}
/** 页面以中文为主时用中文文件名 */
export const pageLang = (fields: PageField[]): 'zh' | 'en' => (/[\u4e00-\u9fff]/.test(fields.map((f) => f.label).join('')) ? 'zh' : 'en')

const optionKey = (f: PageField) => `${f.options.length}|${f.options.slice(0, 4).join('|')}`
const PICKS = new Set(['select', 'combo', 'radio', 'checkbox'])
/** 选了省才有市、点开过才知道有哪些选项：页面变了就再来一轮 */
const ROUNDS = 5

export async function runFill(tabId: number, vault: Vault, remark: string, step: (s: string) => void, signal: AbortSignal): Promise<FillReport> {
  step('正在识别页面')
  // 换了资料：先撤掉上一位的内容，避免两个人的信息混在一张表里
  const last = await filledBy(tabId)
  if (last && last !== vault.id) await page.undo(tabId).catch(() => {})

  const note = remark.trim()
  const sources = await sourcesOf(vault.id)
  void refreshDue(sources)
  const ready = modelReady(await getModels())
  const rev = revOf(vault, sources.map((s) => s.id))
  const known = norm(vaultContext(vault, true))
  const plans = new Map<string, FillPlan>()
  const notes = new Map<string, string>()
  const refs = new Map<string, string>()
  const keep = new Set<string>()
  const results = new Map<string, FillResult>()
  /** 每个字段上一次处理时的选项，选项没变就不重复处理 */
  const tried = new Map<string, string>()
  let warning: string | undefined
  let local = 0
  let pre = await preview(tabId, vault)
  const first = pre

  for (let round = 0; round < ROUNDS; round++) {
    const { info, docs } = pre
    const sigs = signatures(pre.fields)
    const todo = pre.open.filter((f) => tried.get(f.id) !== optionKey(f))
    if (!todo.length) break
    todo.forEach((f) => { tried.set(f.id, optionKey(f)); plans.delete(f.id); notes.delete(f.id) })
    const now = new Set(todo.map((f) => f.id))
    for (const p of pre.match.plans) if (now.has(p.fieldId)) plans.set(p.fieldId, p)
    for (const { field, doc } of pre.files) if (now.has(field.id)) plans.set(field.id, { fieldId: field.id, docId: doc.id, confidence: 0.9, by: 'rule' })
    const missing = pre.match.missing.filter((m) => now.has(m.field.id))
    for (const m of missing) {
      notes.set(m.field.id, m.what === m.field.label ? '资料里没有这一项' : m.what.startsWith('资料') ? m.what.replace(/^资料：/, '') : `资料里没有「${m.what}」`)
      if (m.ref) refs.set(m.field.id, m.ref)
    }
    local += todo.filter((f) => plans.has(f.id)).length

    // ---- 本地认不出的交给模型 ----
    const memory = await siteMemory(vault.id, info.host)
    const searches = new Map<string, string>()
    // 有备注时，本地能填的也交给模型按备注重新判断，模型没给答案的仍用本地结果
    const asks = note ? todo : [
      ...pre.match.unresolved.filter((f) => now.has(f.id)),
      // 有选项的题，资料里没有直接写明也常能推出来，例如称谓、是否本国居民
      ...missing.filter((m) => PICKS.has(m.field.kind) && m.field.options.length && (!m.asked || round > 0)).map((m) => m.field),
      // 本地认不出用途的上传框，有同格式文件时才值得问
      ...todo.filter((f) => f.kind === 'file' && !plans.has(f.id) && memory[sigs.get(f.id)!]?.rev !== rev && docs.some((d) => accepts(f.accept, d.name, d.mime))),
    ]
    if (asks.length && !ready) {
      warning = '选一个模型，可以识别更多字段'
      asks.forEach((f) => plans.has(f.id) || notes.set(f.id, notes.get(f.id) ?? '需要模型识别'))
    } else if (asks.length) {
      step(`模型正在匹配 ${asks.length} 个字段`)
      try {
        const learned: Record<string, MemoryItem> = {}
        // 字段很多时分批，单批过长模型容易漏
        for (let i = 0; i < asks.length; i += 50) {
          const batch = asks.slice(i, i + 50)
          const got = await askFill(info, batch, vault, docs, note, signal)
          got.searches.forEach((q, id) => searches.set(id, q))
          for (const f of batch) {
            const p = toPlan(f, got.answers.get(f.id), vault, docs, known)
            if (p) {
              plans.set(f.id, p)
              if (p.ref && !note) learned[sigs.get(f.id)!] = { ref: p.ref, at: Date.now(), by: 'ai' }
            } else if (!plans.has(f.id)) {
              notes.set(f.id, notes.get(f.id) ?? '资料里没有相关内容')
              // 自绘下拉框要点开后才知道选项，先不下结论
              if (!note && !searches.has(f.id) && !(f.kind === 'combo' && !f.options.length)) learned[sigs.get(f.id)!] = { ref: '', rev, at: Date.now(), by: 'ai' }
            }
          }
        }
        await remember(vault.id, info.host, learned)
      } catch (e) {
        if (signal.aborted) throw e
        warning = `模型没有帮上忙：${(e as Error).message}`
        asks.forEach((f) => plans.has(f.id) || notes.set(f.id, '模型调用失败'))
      }
    }

    // ---- 连接器查找：搜索与读取由程序完成，只把相关片段交给模型一次 ----
    if (sources.length && ready && round === 0) {
      for (const m of missing) if (m.ref?.startsWith('basic.') && !plans.has(m.field.id)) searches.set(m.field.id, m.field.label || m.what)
      const targets = todo.filter((f) => f.kind !== 'file' && searches.has(f.id) && (!!note || (!plans.has(f.id) && f.kind !== 'long'))).slice(0, 12)
      if (targets.length) {
        const from = named(sources, note)
        step(`正在 ${from.map((s) => s.name).join('、').slice(0, 24)} 中查找`)
        try {
          const snippets = await gather(from, [...new Set(targets.map((f) => searches.get(f.id)!))].slice(0, 8), note ? 1200 : 500)
          if (snippets.length) {
            const got = await askLookup(info.host, targets, owner(vault).name, note, snippets, signal)
            for (const f of targets) {
              const raw = got.answers.get(f.id)
              const value = raw && adapt(f, raw)
              // 必须能在片段里找到原文，防止编造；长文本允许归纳
              if (value && (f.kind === 'long' || f.options.length || f.kind === 'date' || snippets.some((s) => norm(s).includes(norm(raw))))) {
                plans.set(f.id, { fieldId: f.id, value, ref: refs.get(f.id), confidence: 0.7, by: 'mcp' })
                if (got.keep.has(f.id) && f.kind !== 'long') keep.add(f.id)
              }
            }
          }
          for (const f of targets) if (!plans.has(f.id)) notes.set(f.id, '资料和连接器里都没有找到')
        } catch (e) {
          if (signal.aborted) throw e
          warning ??= (e as Error).message
        }
      }
    }

    step('正在填写')
    signal.throwIfAborted()
    const items: ApplyItem[] = []
    for (const f of todo) {
      const p = plans.get(f.id)
      if (!p) continue
      if (p.docId) {
        const d = await getDoc(p.docId)
        if (d) items.push({ fieldId: f.id, review: false, file: { name: fileName(owner(vault), { ...d, titleEn: d.titleEn ?? '' }, pageLang(pre.fields)), mime: d.mime, data: await toBase64(d.blob) } })
      } else items.push({ fieldId: f.id, value: p.value, review: unsure(p) })
    }
    const tracks: Track[] = pre.fields.filter((f) => f.kind !== 'file').map((f) => ({ fieldId: f.id, sig: sigs.get(f.id)!, label: fullLabel(f), ref: plans.get(f.id)?.ref ?? refs.get(f.id) }))
    await markFilled(tabId, vault.id)
    const applied = new Map((await page.apply(tabId, items, tracks, vault.id, info.host)).map((r) => [r.fieldId, r]))

    for (const field of todo) {
      const p = plans.get(field.id)
      const a = applied.get(field.id)
      const out = (outcome: Outcome, note: string, value?: string) => results.set(field.id, { field, outcome, value, ref: p?.ref, note })
      if (!p || !a) out('empty', field.value.trim() ? '这里还是上一位的内容，请手动清除' : notes.get(field.id) ?? '没有匹配到内容')
      else if (!a.ok) out('empty', p.value ? `页面没有接受「${p.value.slice(0, 24)}」，请手动填写` : '附件没有加上', p.value)
      else {
        const why = p.by === 'mcp' ? (keep.has(p.fieldId) ? '来自连接器，已存进资料' : '来自连接器') : p.by === 'ai' && !p.ref ? (field.kind === 'long' ? '模型撰写的草稿' : '模型推断') : unsure(p) ? '匹配把握不大' : ''
        out(unsure(p) ? 'review' : 'filled', why, a.shown || p.value)
      }
    }

    // 有联动或刚看到选项时，等页面更新后再来一轮
    const linked = items.some((i) => PICKS.has(todo.find((f) => f.id === i.fieldId)!.kind)) || [...applied.values()].some((a) => a.options)
    if (!linked) break
    let next: Preview | null = null
    for (let i = 0; i < 5 && !next; i++) {
      await new Promise((ok) => setTimeout(ok, 260))
      signal.throwIfAborted()
      const p = await preview(tabId, vault)
      if (p.info.load !== info.load) break
      if (p.open.some((f) => tried.get(f.id) !== optionKey(f))) next = p
    }
    if (!next) break
    pre = next
  }
  await addFillStat({ at: Date.now(), local, ai: Math.max(0, plans.size - local) })

  // 连接器找到的长期事实直接存进资料，下次不用再找；界面上可以撤回
  const sigs = signatures(first.fields)
  const found = [...plans.values()].filter((p) => p.by === 'mcp' && keep.has(p.fieldId) && results.get(p.fieldId)?.outcome !== 'empty')
  const saved = found.length ? await saveEdits(vault.id, found.map((p): Edit => { const f = results.get(p.fieldId)!.field; return { host: first.info.host, sig: sigs.get(f.id)!, label: fullLabel(f), long: false, value: p.value!, ref: p.ref, vaultId: vault.id } }), { kind: 'conn', name: sources.map((s) => s.name).join('、').slice(0, 40), at: Date.now() }) : []
  return { info: pre.info, results: [...results.values()], docs: pre.docs, warning, saved }
}
const unsure = (p: FillPlan) => p.confidence < 0.72

/** 把模型的回答转成可执行的填写；引用不存在、选项对不上的一律丢弃 */
export function toPlan(f: PageField, answer: string | undefined, vault: Vault, docs: DocRef[], known: string): FillPlan | null {
  if (!answer) return null
  if (f.kind === 'file') {
    const d = docs[Number(answer.match(/^#(\d+)$/)?.[1]) - 1]
    return d && accepts(f.accept, d.name, d.mime) ? { fieldId: f.id, docId: d.id, confidence: 0.85, by: 'ai' } : null
  }
  if (/^@[\w]+\./.test(answer)) {
    const ref = answer.slice(1)
    const value = resolveRef(vault, ref)
    const v = value && adapt(f, value)
    return v ? { fieldId: f.id, value: v, ref, confidence: 0.85, by: 'ai' } : null
  }
  if (answer.startsWith('#') || answer.startsWith('@')) return null
  const v = adapt(f, answer)
  if (!v) return null
  const grounded = f.kind !== 'long' && known.includes(norm(answer)) && norm(answer).length >= 2
  return { fieldId: f.id, value: v, confidence: grounded ? 0.8 : 0.6, by: 'ai' }
}

/** 用户指定文件和文件名，附加到某个上传框 */
export async function attachDoc(tabId: number, vault: Vault, field: PageField, docId: string, name: string): Promise<boolean> {
  const d = await getDoc(docId)
  if (!d) return false
  const [r] = await page.apply(tabId, [{ fieldId: field.id, review: false, file: { name, mime: d.mime, data: await toBase64(d.blob) } }], [], vault.id, '')
  return !!r?.ok
}

/** 用户改成了资料里已有的另一个值：说明字段对应关系记错了，直接修正记忆，不打扰用户 */
export function findRef(v: Vault, value: string): string | null {
  const want = norm(value)
  if (want.length < 2) return null
  for (const [k, x] of Object.entries(basicOf(v))) if (norm(x) === want) return `basic.${k}`
  for (const type of new Set(v.groups.map((g) => g.type))) {
    if (type === 'basic' || type === 'qa') continue
    const i = groupsOf(v, type).findIndex((g) => Object.values(g.fields).some((x) => norm(x) === want))
    if (i >= 0) return `${type}.${i}.${Object.entries(groupsOf(v, type)[i].fields).find(([, x]) => norm(x) === want)![0]}`
  }
  return null
}

/** 把用户在页面上改过的值写进资料，并记住这个字段以后用哪一项。auto 为程序从连接器找到的：记为待确认，和已有内容对不上的只提问 */
export async function saveEdits(vaultId: string, edits: Edit[], auto?: From): Promise<FillReport['saved']> {
  let refs: (string | undefined)[] = []
  await updateVault(vaultId, (v) => {
    if (!auto) { refs = applyEdits(v, edits); return }
    const clash: Conflict[] = []
    const g = ensureBasic(v)
    edits = edits.filter((e) => {
      const key = e.ref?.startsWith('basic.') ? e.ref.slice(6) : e.ref ? '' : canonicalKey('basic', e.label, v.kind)
      const current = key && g.fields[key]?.trim()
      if (!current || norm(current) === norm(e.value)) return true
      clash.push({ group: g.id, key, current, incoming: e.value })
      return false
    })
    track(v, auto, () => { refs = applyEdits(v, edits) })
    ask(v, auto, clash)
  })
  const mem = new Map<string, Record<string, MemoryItem>>()
  edits.forEach((e, i) => { if (refs[i]) mem.set(e.host, { ...mem.get(e.host), [e.sig]: { ref: refs[i]!, at: Date.now(), by: 'user' } }) })
  for (const [host, items] of mem) await remember(vaultId, host, items)
  return edits.flatMap((e, i) => (refs[i] ? [{ ref: refs[i]!, label: e.label, value: e.value }] : []))
}

/** 撤回自动存入的内容；之后被改过的不动 */
export const unsave = (vaultId: string, saved: FillReport['saved']) => updateVault(vaultId, (v) => { for (const s of saved) if (resolveRef(v, s.ref) === s.value) writeRef(v, s.ref, '') })
