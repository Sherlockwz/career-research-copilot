// 一键填写的完整流程：识别 → 本地匹配 → 模型补全 → 数据源查找 → 填入
import type { ApplyItem, Edit, FillPlan, FillResult, PageField, PageInfo, Track, Vault } from './types.ts'
import { askFill, askLookup } from './ai.ts'
import { docsOf, getDoc, toBase64, updateVault } from './db.ts'
import { accepts, adapt, fileName, fullLabel, matchFields, pickDoc, signatures, type DocRef, type MatchResult, type MemoryItem } from './match.ts'
import * as page from './page.ts'
import { gather, named, refreshStale } from './sources.ts'
import { addFillStat, getModels, modelReady, remember, siteMemory, sourcesOf } from './store.ts'
import { norm } from './text.ts'
import { applyEdits, basicOf, groupsOf, resolveRef, vaultContext, writeRef } from './vault.ts'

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
  (await docsOf(vaultId)).filter((d) => !d.held).map(({ id, name, mime, category, title, titleEn = '', createdAt }) => ({ id, name, mime, category, title, titleEn, createdAt }))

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
  /** 从数据源找到、已自动存进资料的内容 */
  saved: { ref: string; label: string; value: string }[]
}
/** 页面以中文为主时用中文文件名 */
export const pageLang = (fields: PageField[]): 'zh' | 'en' => (/[\u4e00-\u9fff]/.test(fields.map((f) => f.label).join('')) ? 'zh' : 'en')

export async function runFill(tabId: number, vault: Vault, remark: string, step: (s: string) => void, signal: AbortSignal): Promise<FillReport> {
  step('正在识别页面')
  // 换了资料：先撤掉上一位的内容，避免两个人的信息混在一张表里
  const last = await filledBy(tabId)
  if (last && last !== vault.id) await page.undo(tabId).catch(() => {})
  const pre = await preview(tabId, vault)
  const { info, open, docs } = pre
  const sigs = signatures(pre.fields)
  const byId = new Map(open.map((f) => [f.id, f]))
  const plans = new Map<string, FillPlan>(pre.match.plans.map((p) => [p.fieldId, p]))
  for (const { field, doc } of pre.files) plans.set(field.id, { fieldId: field.id, docId: doc.id, confidence: 0.9, by: 'rule' })
  const notes = new Map(pre.match.missing.map((m) => [m.field.id, m.what === m.field.label ? '资料里没有这一项' : m.what.startsWith('资料') ? m.what : `资料里没有「${m.what}」`]))
  const refs = new Map(pre.match.missing.flatMap((m) => (m.ref ? [[m.field.id, m.ref] as const] : [])))
  const local = plans.size
  let warning: string | undefined

  const note = remark.trim()
  const sources = await sourcesOf(vault.id)
  refreshStale(sources)
  const ready = modelReady(await getModels())
  const memory = await siteMemory(vault.id, info.host)
  const rev = revOf(vault, sources.map((s) => s.id))
  const searches = new Map<string, string>()
  // 有备注时，本地能填的也交给模型按备注重新判断，模型没给答案的仍用本地结果
  const asks = note ? open : [
    ...pre.match.unresolved,
    // 本地认不出用途的上传框，有同格式文件时才值得问
    ...open.filter((f) => f.kind === 'file' && !plans.has(f.id) && memory[sigs.get(f.id)!]?.rev !== rev && docs.some((d) => accepts(f.accept, d.name, d.mime))),
  ]
  if (asks.length && !ready) {
    warning = '配置模型后，可以识别更多字段'
    asks.forEach((f) => plans.has(f.id) || notes.set(f.id, '需要模型识别'))
  } else if (asks.length) {
    step(`模型正在匹配 ${asks.length} 个字段`)
    try {
      const learned: Record<string, MemoryItem> = {}
      const known = norm(vaultContext(vault, true))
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
            notes.set(f.id, '资料里没有相关内容')
            if (!note && !searches.has(f.id)) learned[sigs.get(f.id)!] = { ref: '', rev, at: Date.now(), by: 'ai' }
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

  // 数据源查找：搜索与读取由程序完成，只把相关片段交给模型一次
  const keep = new Set<string>()
  if (sources.length && ready) {
    for (const m of pre.match.missing) if (m.ref?.startsWith('basic.') && !plans.has(m.field.id)) searches.set(m.field.id, m.field.label || m.what)
    const targets = open.filter((f) => f.kind !== 'file' && searches.has(f.id) && (!!note || (!plans.has(f.id) && f.kind !== 'long'))).slice(0, 12)
    if (targets.length) {
      const from = named(sources, note)
      step(`正在 ${from.map((s) => s.name).join('、').slice(0, 24)} 中查找`)
      try {
        const snippets = await gather(from, [...new Set(targets.map((f) => searches.get(f.id)!))].slice(0, 8), note ? 1200 : 500)
        if (snippets.length) {
          const got = await askLookup(info.host, targets, basicOf(vault).name || vault.name, note, snippets, signal)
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
        for (const f of targets) if (!plans.has(f.id)) notes.set(f.id, '资料和数据源里都没有找到')
      } catch (e) {
        if (signal.aborted) throw e
        warning ??= (e as Error).message
      }
    }
  }

  step('正在填写')
  signal.throwIfAborted()
  const review = (p: FillPlan) => p.confidence < 0.72
  const items: ApplyItem[] = []
  for (const f of open) {
    const p = plans.get(f.id)
    if (!p) continue
    if (p.docId) {
      const d = await getDoc(p.docId)
      if (d) items.push({ fieldId: f.id, review: false, file: { name: fileName(vault, { ...d, titleEn: d.titleEn ?? '' }, pageLang(pre.fields)), mime: d.mime, data: await toBase64(d.blob) } })
    } else items.push({ fieldId: f.id, value: p.value, review: review(p) })
  }
  const tracks: Track[] = pre.fields.filter((f) => f.kind !== 'file').map((f) => ({ fieldId: f.id, sig: sigs.get(f.id)!, label: fullLabel(f), ref: plans.get(f.id)?.ref ?? refs.get(f.id) }))
  await markFilled(tabId, vault.id)
  const applied = new Map((await page.apply(tabId, items, tracks, vault.id, info.host)).map((r) => [r.fieldId, r]))
  await addFillStat({ at: Date.now(), local, ai: plans.size - local })

  // 数据源找到的长期事实直接存进资料，下次不用再找；界面上可以撤回
  const found = [...plans.values()].filter((p) => p.by === 'mcp' && keep.has(p.fieldId) && applied.get(p.fieldId)?.ok)
  const saved = found.length ? await saveEdits(vault.id, found.map((p): Edit => { const f = byId.get(p.fieldId)!; return { host: info.host, sig: sigs.get(f.id)!, label: fullLabel(f), long: false, value: p.value!, ref: p.ref, vaultId: vault.id } })) : []

  const results = open.map((field): FillResult => {
    const p = plans.get(field.id)
    const a = applied.get(field.id)
    if (!p || !a) return { field, outcome: 'empty', note: field.value.trim() ? '这里还是上一位的内容，请手动清除' : notes.get(field.id) ?? '没有匹配到内容' }
    if (!a.ok) return { field, outcome: 'empty', value: p.value, ref: p.ref, note: p.value ? `页面没有接受「${p.value.slice(0, 24)}」，请手动填写` : '附件没有加上' }
    const why = p.by === 'mcp' ? (keep.has(p.fieldId) ? '来自数据源，已存进资料' : '来自数据源') : p.by === 'ai' && !p.ref ? (field.kind === 'long' ? '模型撰写的草稿' : '模型推断') : review(p) ? '匹配把握不大' : ''
    return { field, outcome: review(p) ? 'review' : 'filled', value: a.shown || p.value, ref: p.ref, note: why }
  })
  return { info, results, docs, warning, saved }
}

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

/** 用户指定文件，附加到某个上传框 */
export async function attachDoc(tabId: number, vault: Vault, field: PageField, docId: string, lang: 'zh' | 'en'): Promise<string | null> {
  const d = await getDoc(docId)
  if (!d) return null
  const name = fileName(vault, { ...d, titleEn: d.titleEn ?? '' }, lang)
  const [r] = await page.apply(tabId, [{ fieldId: field.id, review: false, file: { name, mime: d.mime, data: await toBase64(d.blob) } }], [], vault.id, '')
  return r?.ok ? name : null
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

/** 把用户在页面上改过的值写进资料，并记住这个字段以后用哪一项 */
export async function saveEdits(vaultId: string, edits: Edit[]): Promise<FillReport['saved']> {
  let refs: (string | undefined)[] = []
  await updateVault(vaultId, (v) => { refs = applyEdits(v, edits) })
  const mem = new Map<string, Record<string, MemoryItem>>()
  edits.forEach((e, i) => { if (refs[i]) mem.set(e.host, { ...mem.get(e.host), [e.sig]: { ref: refs[i]!, at: Date.now(), by: 'user' } }) })
  for (const [host, items] of mem) await remember(vaultId, host, items)
  return edits.flatMap((e, i) => (refs[i] ? [{ ref: refs[i]!, label: e.label, value: e.value }] : []))
}

/** 撤回自动存入的内容；之后被改过的不动 */
export const unsave = (vaultId: string, saved: FillReport['saved']) => updateVault(vaultId, (v) => { for (const s of saved) if (resolveRef(v, s.ref) === s.value) writeRef(v, s.ref, '') })
