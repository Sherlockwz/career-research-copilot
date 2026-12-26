// 一键填写的完整流程：识别 → 本地匹配 → 模型补全 → 连接器查找 → 填入
import type { Adder, ApplyItem, Conflict, Choice, Edit, FillPlan, From, FillResult, GroupType, Outcome, PageField, PageInfo, Track, Vault } from './types.ts'
import { askFill, askLookup, askTranslate, shorten, shortTitles, type FillAnswer } from './ai.ts'
import { Cut } from './llm.ts'
import { docsOf, getDoc, keepWords, listVaults, toBase64, updateVault } from './db.ts'
import { fieldLang, hasCjk, needsZh, pageLang } from './lang.ts'
import { judge, keepTo, stray, SURE } from './judge.ts'
import { accepts, adapt, COUSIN, fileName, fullLabel, levels, matchFields, stepNames, over, pickDoc, tidySections, translated as fromText, vague, signatures, written, type Chosen, type DocRef, type MatchResult, type MemoryItem } from './match.ts'
import * as page from './page.ts'
import { refreshDue } from './refresh.ts'
import { gather, named } from './sources.ts'
import { addFillStat, addZh, changeEdits, getDone, getModels, setDone, getQueue, getZh, modelReady, remember, setQueue, siteMemory, sourcesOf, type Queue } from './store.ts'
import { canonicalKey, examOf, QUALIFIED, sectionType, TYPE_LABEL } from './concepts.ts'
import { norm } from './text.ts'
import { ask, track } from './review.ts'
import { applyEdits, pin, pinned, owner, ensureBasic, groupsOf, putField, resolveRef, vaultContext, writeRef } from './vault.ts'

const revOf = (v: Vault, sources: string[]) => `${v.updatedAt}:${sources.join()}`

export interface Preview {
  info: PageInfo
  fields: PageField[]
  /** 还空着的字段 */
  open: PageField[]
  match: MatchResult
  files: { field: PageField; doc: DocRef }[]
  docs: DocRef[]
  adders: Adder[]
  /** 有「添加」，但看不出加的是哪一类 */
  loose: Adder[]
  /** 正在一条一条地加 */
  queue: Queue | null
  /** 眼前的表单就是为 queue.now 打开的 */
  alone: boolean
  /** 这一趟已经填过的，和用户没有勾的 */
  done: Set<string>
  skip: Set<string>
  /** 已经写在页面上的那几条 */
  onPage: Set<string>
  /** 网页要求从最早的开始填 */
  early: boolean
  /** 字段的中文叫法 */
  names: Map<string, string>
  /** 资料里有好几条、页面放不下的，要用户先选填哪一条 */
  which: Which[]
}
export interface Which { type: GroupType; /** 放得下几条 */ room: number; ids: string[]; /** 还一项都没填 */ blank: boolean }

const docRefs = async (vaultId: string): Promise<DocRef[]> =>
  (await docsOf(vaultId)).filter((d) => !d.held && !d.gone && d.status !== 'staged').map(({ id, name, mime, category, title, titleEn = '', createdAt, file, fileEn, who }) => ({ id, name, mime, category, title, titleEn, createdAt, file, fileEn, who }))
const EARLY = /(start|begin)\w* (with|from) .{0,24}(bachelor|earliest|first|lowest)|earliest .{0,12}first|bachelor.{0,40}(first|followed by).{0,30}master|从(本科|高中|最早|最低).{0,8}(开始|起|填)|由(远|低)(及|到)(近|高)|(^|[^倒])(正序|时间顺序)/i

/** 只读页面并做本地匹配，不联网、不花 token。填写窗口打开时自动调用 */
export async function preview(tabId: number, vault: Vault, chosen: Chosen[] = []): Promise<Preview> {
  const got = await page.scan(tabId)
  const { info } = got
  let fields = tidySections(got.fields)
  const adders = got.adders.filter((a) => !a.loose)
  const loose = got.adders.filter((a) => a.loose)
  // 上一位资料填的内容视同空白，切换后可以直接改填
  const last = await filledBy(tabId)
  const others = !!last && last !== vault.id
  const docs = await docRefs(vault.id)
  const memory = await siteMemory(vault.id, info.host)
  const rev = revOf(vault, (await sourcesOf(vault.id)).map((s) => s.id))
  const match = (fs: PageField[], pick: Chosen[]) => matchFields(others ? fs.map((f) => (f.ours ? { ...f, value: '' } : f)) : fs, vault, memory, rev, info.rules, adders, pick)
  const past = await getDone(tabId, vault.id, info.host)
  const over = new Set([...past.did, ...past.skip])
  const q = await getQueue(tabId)
  const queue = q?.vaultId === vault.id && q.host === info.host ? q : null
  let alone = false
  // 用全部字段匹配以保证「第几段经历」的编号正确，再只保留空字段
  let m: MatchResult | undefined
  // 弹窗后面原来就有的字段照旧，只有新出来的才是这一条的
  const old = new Set(queue?.load === info.load ? queue?.old : [])
  const fresh = fields.filter((f) => !old.has(f.id))
  // 网页写明了是另一类经历的，不是刚才点「添加」打开的那张表
  const elsewhere = fresh.filter((f) => { const t = f.kind !== 'file' && sectionType(f.section); return t && queue && stray(queue.type, t) }).length
  if (queue?.now && fresh.some((f) => f.kind !== 'file') && elsewhere * 2 < fresh.filter((f) => f.kind !== 'file').length && !usable({ adders, loose }, queue.type)) {
    // 只为一条打开的表单：没写明是哪一块的，都算这一类
    const here = fields.map((f) => { if (old.has(f.id)) return f; const t = sectionType(f.section); return t === queue.type || t === 'family' || QUALIFIED.test(f.section) ? f : { ...f, section: TYPE_LABEL[queue.type] } })
    const got = match(here, [{ type: queue.type, ids: [queue.now], alone: true }])
    // 用户去了别的页面，就不是这张表了
    const mine = fresh.filter((f) => got.block.has(f.id)).length
    if (mine && mine >= fresh.filter((f) => got.names.has(f.id) && !got.block.has(f.id)).length) { fields = here; m = got; alone = true }
  }
  // 要一条一条加的，填过的不再排进来
  const next = adders.filter((a, i, all) => !chosen.some((c) => c.type === a.type) && all.findIndex((x) => x.type === a.type) === i).flatMap((a): Chosen[] => { const gs = groupsOf(vault, a.type); return gs.some((g) => over.has(g.id)) ? [{ type: a.type, ids: gs.filter((g) => !over.has(g.id)).map((g) => g.id) }] : [] })
  m ??= match(fields, [...chosen, ...next])
  // 网页自动带出来的值不算填好；停在第一项的下拉框，资料里有才去改
  const known = new Set(m.plans.map((p) => p.fieldId))
  const open = fields.filter((f) => !f.value.trim() || (others && f.ours) || f.auto === 'linked' || (f.auto === 'first' && known.has(f.id)))
  const blank = new Set(open.map((f) => f.id))
  const files = open.filter((f) => f.kind === 'file').flatMap((field) => { const doc = pickDoc(field, docs); return doc ? [{ field, doc }] : [] })
  const zh = await getZh()
  const names = new Map(m.names)
  for (const f of fields) { const n = zh[norm(f.label)]; if (n && !names.has(f.id)) names.set(f.id, n) }
  const all = [...adders, ...loose]
  const which = alone ? [] : [...m.forms].flatMap(([type, { gaps, blank }]): Which[] => {
    if (gaps < 1 || adders.some((a) => a.type === type && !a.off)) return []
    const near = COUSIN[type]
    // 页面写明了是哪种考试，只问那一种的
    const ids = [...groupsOf(vault, type), ...(near && !m.forms.has(near) ? groupsOf(vault, near) : [])].filter((g) => type !== 'exam' || !m.test || examOf(g.fields.title ?? '') === m.test).map((g) => g.id)
    return ids.length > gaps ? [{ type, room: gaps, ids, blank }] : []
  })
  return {
    info, fields, open, docs, files, adders, loose, queue, alone, names, which, done: new Set(past.did), skip: new Set(past.skip),
    onPage: new Set(all.length ? vault.groups.filter((g) => all.some((a) => written(vault, g, a.text))).map((g) => g.id) : []),
    early: all.length > 0 && !fields.length && EARLY.test(await page.pageText(tabId, 4000)),
    match: { ...m, plans: m.plans.filter((p) => blank.has(p.fieldId)), unresolved: m.unresolved.filter((f) => blank.has(f.id)), missing: m.missing.filter((x) => blank.has(x.field.id)), foreign: m.foreign.filter((x) => blank.has(x.field.id)), unsure: m.unsure.filter((x) => blank.has(x.field.id)) },
  }
}
/** 现在点得到这一类的「添加」 */
export const usable = (p: Pick<Preview, 'adders' | 'loose'>, type: GroupType): boolean => p.adders.some((a) => a.type === type && !a.off) || p.loose.some((a) => !a.off)
/** 外文字段名起个中文叫法，记住以后都不用再问 */
export async function nameFields(pre: Preview): Promise<boolean> {
  const labels = [...new Set(pre.fields.filter((f) => f.label && !hasCjk(f.label) && !pre.names.has(f.id)).map((f) => f.label))].slice(0, 40)
  if (!labels.length || !modelReady(await getModels())) return false
  const got = await shortTitles(labels, 'fill').catch(() => [])
  const add = Object.fromEntries(labels.flatMap((l, i) => (got[i] && hasCjk(got[i]) ? [[norm(l), got[i]]] : [])))
  if (Object.keys(add).length) await addZh(add)
  return Object.keys(add).length > 0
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
  /** 弹窗里只能一段一段填：保存这一段之后还有几段 */
  more?: { type: GroupType; left: number }
  /** 从连接器找到、已自动存进资料的内容 */
  saved: { ref: string; label: string; value: string }[]
}

/** 页面上每个字段对应资料里的哪一项，用户改了就知道该存到哪里 */
function tracksOf(vault: Vault, pre: Preview, refOf: (f: PageField) => string | undefined): Track[] {
  const steps = levels(pre.fields)
  const names = stepNames(pre.fields)
  const sigs = signatures(pre.fields)
  const lang = pageLang(pre.fields)
  // 省、市各存各的；籍贯、户口的不和现住址混在一起
  const place = (f: PageField) => (steps.has(f.id) && !pre.match.home.has(f.id) && !/籍贯|户|出生|家庭|native|hukou|birth|home|permanent|family/i.test(f.label) ? `basic.${steps.get(f.id)}` : undefined)
  return pre.fields.filter((f) => f.kind !== 'file').map((f) => ({ fieldId: f.id, sig: sigs.get(f.id)!, label: nameOf(f, names), ...pin(vault, place(f) ?? refOf(f) ?? pre.match.home.get(f.id)), ...(fieldLang(f, lang, pre.info.rules) === 'en' ? { en: true } : {}) }))
}
/** 填写窗口开着时，用户自己填的也记下来，新出现的字段也算 */
export async function watch(tabId: number, vault: Vault, pre: Preview, r?: FillReport): Promise<void> {
  const refs = new Map<string, string | undefined>([...pre.match.missing.map((m): [string, string | undefined] => [m.field.id, m.ref]), ...pre.match.foreign.map((x): [string, string] => [x.field.id, x.ref]), ...pre.match.plans.map((p): [string, string | undefined] => [p.fieldId, p.ref]), ...(r?.results ?? []).filter((x) => x.ref).map((x): [string, string | undefined] => [x.field.id, x.ref])])
  if (pre.fields.length) await page.apply(tabId, [], tracksOf(vault, pre, (f) => refs.get(f.id)), vault.id, pre.info.host).catch(() => {})
}

const short = (s: string) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > 24 ? `${t.slice(0, 24)}…` : t }
const optionKey = (f: PageField) => `${f.options.length}|${f.options.slice(0, 4).join('|')}`
/** 上传框里推荐哪个文件、叫什么名字。只推荐，不替用户传 */
const suggest = (vault: Vault, f: PageField, d: DocRef, fields: PageField[]): Choice => ({ value: fileName(owner(vault), d, hasCjk(f.label) ? 'zh' : pageLang(fields)), doc: d.id })
/** 页面上显示的字段名。几个下拉框共用一个标签时，写明是哪一级 */
export function nameOf(f: PageField, steps: Map<string, string>): string { const l = steps.get(f.id); return l ? `${fullLabel(f)}（${l}）` : fullLabel(f) }
/** 上一级已经选好、自己还没有选项的下拉框，和它的上一级 */
export function waiting(fields: PageField[]): { field: PageField; after: PageField }[] {
  const steps = levels(fields)
  return fields.flatMap((field, i) => {
    const after = fields[i - 1]
    return after && field.kind === 'select' && !field.options.length && steps.has(field.id) && steps.has(after.id) && after.label === field.label && after.options.length && after.value ? [{ field, after }] : []
  })
}
const PICKS = new Set(['select', 'combo', 'radio', 'checkbox'])
/** 要往哪个按钮下面添加哪几条 */
export interface AddPlan { adder: string; type: GroupType; ids: string[] }
const nap = (ms: number) => new Promise((ok) => setTimeout(ok, ms))
/** 把「添加」点够几次。一次只能填一条的（弹窗、另开一页）先开第一条，其余的记下来，等用户保存后接着来 */
async function grow(tabId: number, vault: Vault, pre: Preview, plans: AddPlan[], chosen: Chosen[], step: (s: string) => void, signal: AbortSignal): Promise<{ pre: Preview; more?: FillReport['more']; warning?: string }> {
  for (const { adder, type, ids } of plans) {
    for (let i = 0; i < 10; i++) {
      const at = i ? pre.adders.find((a) => a.type === type && !a.off) : [...pre.adders, ...pre.loose].find((a) => a.id === adder)
      if (!at || at.off) break
      const { have, want } = at.loose || at.type !== type ? { have: i, want: ids.length } : pre.match.entries.get(type) ?? { have: 0, want: 0 }
      if (have >= want) break
      signal.throwIfAborted()
      step(`正在添加${TYPE_LABEL[type]}`)
      const [now, ...left] = at.loose || at.type !== type ? ids.slice(i) : pre.match.rest.get(type) ?? []
      if (!now) break
      const queue = { vaultId: vault.id, host: pre.info.host, type, now, left, load: pre.info.load, old: pre.fields.map((f) => f.id) }
      // 点了以后整个网页可能会换掉，先记下来
      await setQueue(tabId, { ...queue, go: Date.now() })
      const got = await page.add(tabId, at.id).catch(() => ({ added: 0, dialog: false }))
      let next = await preview(tabId, vault, chosen).catch(() => pre)
      for (let t = 0; t < 14 && !got.added && next.fields.length <= pre.fields.length && next.info.load === pre.info.load; t++) { await nap(400); signal.throwIfAborted(); next = await preview(tabId, vault, chosen).catch(() => next) }
      if (next.info.load !== pre.info.load) for (let t = 0; t < 14 && !next.fields.length; t++) { await nap(400); signal.throwIfAborted(); next = await preview(tabId, vault, chosen).catch(() => next) }
      if (next.fields.length <= pre.fields.length && !got.added) { await setQueue(tabId, null); return { pre: next, warning: '点了「添加」，网页没有反应，请手动点开再填写' } }
      if (got.dialog || !next.adders.some((a) => a.type === type && !a.off)) {
        await setQueue(tabId, queue)
        return { pre: await preview(tabId, vault, chosen), more: { type, left: left.length } }
      }
      await setQueue(tabId, null)
      const grew = (next.match.entries.get(type)?.have ?? 0) > have
      pre = next
      if (!grew) break
    }
  }
  return { pre }
}
/** 选了省才有市、点开过才知道有哪些选项：页面变了就再来一轮 */
const ROUNDS = 8

export async function runFill(tabId: number, vault: Vault, remark: string, step: (s: string) => void, signal: AbortSignal, /** 只补这几个字段，其余的上次已经处理过 */ only?: (f: PageField) => boolean, /** 用户选好要添加的几条 */ add?: AddPlan[], /** 用户选好填哪几条 */ mine: Chosen[] = []): Promise<FillReport> {
  step('正在识别页面')
  // 换了资料：先撤掉上一位的内容，避免两个人的信息混在一张表里
  const last = await filledBy(tabId)
  if (last && last !== vault.id) await page.undo(tabId).catch(() => {})

  const note = remark.trim()
  const sources = await sourcesOf(vault.id)
  void refreshDue(sources, true)
  const ready = modelReady(await getModels())
  const rev = revOf(vault, sources.map((s) => s.id))
  const known = norm(vaultContext(vault, true, { both: true }))
  const plans = new Map<string, FillPlan>()
  const notes = new Map<string, string>()
  const refs = new Map<string, string>()
  const keep = new Set<string>()
  /** 拿不准的：不填，列出来让用户选 */
  const choices = new Map<string, Choice[]>()
  const words: Record<string, string> = {}
  /** 填上之后又被网页冲掉的，原样再填，不再问模型。最多两次 */
  const lost = new Map<string, FillPlan>()
  const again = new Map<string, number>()
  const results = new Map<string, FillResult>()
  /** 每个字段上一次处理时的选项，选项没变就不重复处理 */
  const tried = new Map<string, string>()
  let warning: string | undefined
  let local = 0
  const chosen: Chosen[] = [...mine.filter((c) => !add?.some((a) => a.type === c.type)), ...(add ?? []).map(({ type, ids }) => ({ type, ids }))]
  let pre = await preview(tabId, vault, chosen)
  let more: FillReport['more']
  // 刚从「添加」跳到新的一页，等表单出来
  if (!add && pre.queue?.now && pre.queue.go) {
    for (let i = 0; i < 20 && !pre.fields.length; i++) { await nap(400); signal.throwIfAborted(); pre = await preview(tabId, vault, chosen) }
    const { go: _, at: __, ...q } = pre.queue ?? {} as Queue
    if (pre.queue) await setQueue(tabId, q)
  }
  if (pre.alone) more = { type: pre.queue!.type, left: pre.queue!.left.length }
  // 备注里说了只要哪一段的，不自动多加
  const plan = add ?? (only || pre.queue?.now || /只|仅|最近|不要|不用|only|latest/i.test(note) ? [] : pre.adders.filter((a, i, all) => !a.off && all.findIndex((x) => x.type === a.type) === i).map((a) => ({ adder: a.id, type: a.type, ids: pre.match.rest.get(a.type) ?? [] })))
  if (plan.length) {
    const got = await grow(tabId, vault, pre, plan, chosen, step, signal)
    pre = got.pre
    more = got.more
    warning = got.warning
  }
  const first = pre

  for (let round = 0; round < ROUNDS; round++) {
    const { info, docs } = pre
    const sigs = signatures(pre.fields)
    const lang = pageLang(pre.fields)
    const todo = pre.open.filter((f) => tried.get(f.id) !== optionKey(f) && (!only || only(f)))
    if (!todo.length) break
    todo.forEach((f) => { tried.set(f.id, optionKey(f)); plans.delete(f.id); notes.delete(f.id); choices.delete(f.id) })
    const now = new Set(todo.map((f) => f.id))
    // 本地匹配把握不大的先不填：有模型就请它判断，仍不确定就问用户
    const weak = new Map<string, FillPlan>()
    for (const p of pre.match.plans) if (now.has(p.fieldId)) { if (p.confidence < SURE) { weak.set(p.fieldId, p); choices.set(p.fieldId, [{ value: p.value!, ref: p.ref }]) } else plans.set(p.fieldId, p) }
    const foreign = pre.match.foreign.filter((x) => now.has(x.field.id))
    for (const x of foreign) { refs.set(x.field.id, x.ref); const to = fieldLang(x.field, lang, info.rules); notes.set(x.field.id, `资料里是「${short(x.value)}」，${hasCjk(x.value) === (to === 'zh') ? '超过这里的字数，要精简' : `要翻译成${to === 'en' ? '英文' : '中文'}`}`) }
    for (const x of pre.match.unsure) if (now.has(x.field.id)) { choices.set(x.field.id, x.choices); notes.set(x.field.id, x.note) }
    for (const { field, doc } of pre.files) if (now.has(field.id)) choices.set(field.id, [suggest(vault, field, doc, pre.fields)])
    const missing = pre.match.missing.filter((m) => now.has(m.field.id))
    for (const m of missing) {
      notes.set(m.field.id, m.what === m.field.label ? '资料里没有这一项' : m.what.startsWith('资料') ? m.what.replace(/^资料：/, '') : `资料里没有「${m.what}」`)
      if (m.ref) refs.set(m.field.id, m.ref)
      if (m.maybe) choices.set(m.field.id, [{ value: m.maybe, ref: m.ref }])
    }
    for (const [id, p] of lost) if (now.has(id)) { plans.set(id, p); choices.delete(id) }
    local += todo.filter((f) => plans.has(f.id)).length

    // ---- 本地认不出的交给模型 ----
    // 用户选定了填哪一条的，或者这一批字段都说得清是哪一条的
    const pointed = (at: (string | undefined)[]) => [...new Set([...chosen.map((c) => c.type), ...(pre.alone ? [pre.queue!.type] : []), ...(at.includes(undefined) ? [] : at.map((x) => x!.split('.')[0] as GroupType))])].filter((t) => at.some((x) => x?.startsWith(`${t}.`)))
    const memory = await siteMemory(vault.id, info.host)
    const searches = new Map<string, string>()
    // 有备注时，本地能填的也交给模型按备注重新判断，模型没给答案的仍用本地结果
    const asks = (note ? todo : [
      ...pre.match.unresolved.filter((f) => now.has(f.id)),
      ...todo.filter((f) => weak.has(f.id)),
      // 有选项的题，资料里没有直接写明也常能推出来，例如称谓、是否本国居民
      ...missing.filter((m) => PICKS.has(m.field.kind) && m.field.options.length && (!m.asked || round > 0)).map((m) => m.field),
      // 本地认不出用途的上传框，有同格式文件时才值得问
      ...todo.filter((f) => f.kind === 'file' && !choices.has(f.id) && memory[sigs.get(f.id)!]?.rev !== rev && docs.some((d) => accepts(f.accept, d.name, d.mime))),
    ]).filter((f) => !lost.has(f.id))
    lost.clear()
    if (asks.length && !ready) {
      warning = '选一个模型，可以识别更多字段'
      asks.forEach((f) => plans.has(f.id) || choices.has(f.id) || notes.set(f.id, notes.get(f.id) ?? '需要模型识别'))
    } else if (asks.length) {
      step(`模型正在匹配 ${asks.length} 个字段`)
      try {
        const learned: Record<string, MemoryItem> = {}
        // 字段很多时分批，单批过长模型容易漏
        const batches = Array.from({ length: Math.ceil(asks.length / 50) }, (_, i) => asks.slice(i * 50, i * 50 + 50))
        for (let batch = batches.shift(); batch; batch = batches.shift()) {
          const at = [...new Set(batch.map((f) => pre.match.slot.get(f.id)))]
          let got: FillAnswer
          try { got = await askFill(info, batch, vault, docs, note, lang, signal, at, pointed(at)) } catch (e) {
            // 写到一半断掉：分成两半再问
            if (!(e instanceof Cut) || batch.length < 2) throw e
            const half = Math.ceil(batch.length / 2)
            batches.unshift(batch.slice(0, half), batch.slice(half))
            continue
          }
          // 草稿写长了的，精简后再给用户看
          for (const f of batch) if (f.kind === 'long') for (const a of [got.answers.get(f.id), ...(got.options.get(f.id) ?? [])]) {
            const to = fieldLang(f, lang, info.rules)
            if (a && !/^[@#]/.test(a.text) && over(f, a.text) && hasCjk(a.text) === (to === 'zh')) { step('正在按字数精简'); a.text = await shorten(info.host, to, f, a.text, signal).catch((e) => { if (signal.aborted) throw e; return a.text }) || a.text }
          }
          got.searches.forEach((q, id) => searches.set(id, q))
          for (const f of batch) {
            const slot = pre.match.slot.get(f.id)
            const j = judge(f, keepTo(f, slot, got.answers.get(f.id), vault), (got.options.get(f.id) ?? []).flatMap((x) => keepTo(f, slot, x, vault) ?? []), { vault, docs, known, note, lang: fieldLang(f, lang, info.rules) })
            if (j.choices.length) choices.set(f.id, j.choices)
            const p = j.plan
            if (p?.docId) {
              const d = docs.find((x) => x.id === p.docId)
              if (d) choices.set(f.id, [suggest(vault, f, d, pre.fields)])
            } else if (p) {
              plans.set(f.id, p)
              choices.delete(f.id)
              if (p.from && p.from.length <= 200) words[p.from] = p.value!
              // 选项是推断出来的，不代表这个字段就是那一项
              if (p.ref && !note && !(f.options.length && adapt(f, resolveRef(vault, p.ref) ?? '') !== p.value)) learned[sigs.get(f.id)!] = { ref: p.ref, at: Date.now(), by: 'ai' }
            } else if (!plans.has(f.id) && !choices.has(f.id)) {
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

    // ---- 资料里有、只是语言不对的：译好直接填上，请用户看一眼 ----
    const toDo = foreign.filter((x) => !plans.has(x.field.id))
    if (toDo.length && !ready) warning = '选一个模型，可以翻译和识别更多字段'
    for (const want of ready ? (['en', 'zh'] as const) : []) {
      const rest = toDo.filter((x) => (fieldLang(x.field, lang, info.rules) === 'en') === (want === 'en'))
      if (!rest.length) continue
      const says = (n: number) => step(rest.length > 1 ? `正在翻译 ${Math.min(n + 1, rest.length)} / ${rest.length}` : '正在翻译')
      says(0)
      const { got, error } = await askTranslate(info.host, want, rest.map((x) => ({ field: x.field, text: x.value })), { signal, step: says })
      if (error) warning = `有 ${got.filter((x) => !x.text).length} 项没有翻译成：${error.message}`
      rest.forEach(({ field: f, ref, value: from }, i) => {
        const { text, tight } = got[i]
        const value = text && adapt(f, text)
        if (!value) { if (tight || text) notes.set(f.id, '精简后还是超过这里的字数'); return }
        if (hasCjk(value) !== (want === 'zh')) { choices.set(f.id, [{ value, ref }]); return }
        const digits = from.replace(/[,，\s]/g, '')
        // 译文里冒出原文没有的数字，不直接填
        if ((value.replace(/,(?=\d{3})/g, '').match(/\d{2,}/g) ?? []).some((n) => !digits.includes(n))) { choices.set(f.id, [{ value, ref }]); notes.set(f.id, '译文里的数字和原文对不上'); return }
        const same = hasCjk(from) === hasCjk(value)
        choices.delete(f.id)
        plans.set(f.id, { fieldId: f.id, value, ref, confidence: 0.85, by: 'ai', check: tight ? same ? '按字数限制精简过' : '翻译后按字数限制精简过' : fromText(from), ...(same ? {} : { from }) })
        if (from.length <= 200 && !tight && !same) words[from] = value
      })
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
            const got = await askLookup(info.host, targets, owner(vault).name, note, snippets, lang, signal)
            for (const f of targets) {
              const raw = got.answers.get(f.id)
              const value = raw && adapt(f, raw)
              if (!value || vague(f, value) || (!f.options.length && f.kind !== 'date' && fieldLang(f, lang, info.rules) === 'en' && hasCjk(value))) continue
              // 能在片段里找到原文才直接填，其余的（归纳、翻译、对应到选项）让用户选
              if (!snippets.some((s) => norm(s).includes(norm(raw)))) choices.set(f.id, [{ value }])
              else {
                plans.set(f.id, { fieldId: f.id, value, ref: refs.get(f.id), confidence: 0.8, by: 'mcp', check: '来自连接器' })
                choices.delete(f.id)
                if (got.keep.has(f.id) && f.kind !== 'long') keep.add(f.id)
              }
            }
          }
          for (const f of targets) if (!plans.has(f.id) && !choices.has(f.id)) notes.set(f.id, '资料和连接器里都没有找到')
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
      items.push({ fieldId: f.id, value: p.value, review: !!p.check })
    }
    const tracks = tracksOf(vault, pre, (f) => plans.get(f.id)?.ref ?? refs.get(f.id))
    await markFilled(tabId, vault.id)
    const applied = new Map((await page.apply(tabId, items, tracks, vault.id, info.host)).map((r) => [r.fieldId, r]))

    for (const field of todo) {
      const p = plans.get(field.id)
      const a = applied.get(field.id)
      const out = (outcome: Outcome, note: string, value?: string) => results.set(field.id, { field, outcome, value, ref: p?.ref, note })
      if (!p && choices.has(field.id)) results.set(field.id, { field, outcome: 'ask', note: notes.get(field.id) ?? '', choices: choices.get(field.id) })
      // 选了上一级之后网页自己带出来的，多半不对，不能当成填好了
      else if (!p && field.auto) out('ask', `网页自动选的${notes.get(field.id) ? `，${notes.get(field.id)}` : '，资料里没有依据'}`, field.value)
      else if (!p && waiting(pre.fields).some((x) => x.field.id === field.id)) out('empty', '选项还没有加载出来，出来后会接着填')
      else if (!p || !a) out('empty', field.value.trim() ? '这里还是上一位的内容，请手动清除' : notes.get(field.id) ?? '没有匹配到内容')
      else if (!a.ok) out('empty', `页面没有接受「${p.value!.slice(0, 24)}」，请手动填写`, p.value)
      else {
        results.set(field.id, { field, outcome: p.check ? 'ask' : 'filled', value: a.shown || p.value, ref: p.ref, note: p.by === 'mcp' && keep.has(p.fieldId) ? '来自连接器，已存进资料' : p.check ?? '', ...(p.from ? { from: p.from } : {}) })
      }
    }

    // 有联动或刚看到选项时，等页面更新后再来一轮
    const linked = items.some((i) => PICKS.has(todo.find((f) => f.id === i.fieldId)!.kind)) || [...applied.values()].some((a) => a.options)
    if (!linked) break
    let next: Preview | null = null
    // 逐级选的下拉框，下一级常要等网页去取，多等一会儿
    const slow = levels(pre.fields).size > 0 || pre.open.some((f) => f.kind === 'select' && !f.options.length)
    let hold = false
    let seen = ''
    for (let i = 0; i < (hold ? 32 : slow ? 9 : 5) && !next; i++) {
      await new Promise((ok) => setTimeout(ok, 260))
      signal.throwIfAborted()
      // 页面没有动静就不重新识别；最后一次和该提醒页面的那次总要看
      const print = await page.fingerprint(tabId, false).catch(() => '')
      if (i && print && print === seen && i !== 8 && i !== (hold ? 31 : slow ? 8 : 4)) continue
      seen = print
      const p = await preview(tabId, vault, chosen)
      if (p.info.load !== info.load) break
      for (const f of p.fields) {
        const was = plans.get(f.id)
        const got = applied.get(f.id)
        if (!was || !got?.ok || f.ours || (f.value && f.auto !== 'linked') || norm(f.value) === norm(got.shown) || (again.get(f.id) ?? 0) >= 2) continue
        again.set(f.id, (again.get(f.id) ?? 0) + 1)
        if (f.options.length && !f.options.includes(was.value!)) { tried.delete(f.id); continue }
        lost.set(f.id, was)
        tried.delete(f.id)
      }
      if (p.open.some((f) => tried.get(f.id) !== optionKey(f) && (!only || only(f)))) next = p
      // 上一级刚选好，下一级还是空的：网页正在取，等到它来
      const due = waiting(p.fields).filter((x) => applied.get(x.after.id)?.ok)
      hold = due.length > 0
      if (i === 8) for (const x of due) await page.nudge(tabId, x.after.id)
    }
    if (!next) break
    pre = next
  }
  if (Object.keys(words).length) await keepWords(vault.id, words, false)
  await addFillStat({ at: Date.now(), local, ai: Math.max(0, plans.size - local) })

  // 连接器找到的长期事实直接存进资料，下次不用再找；界面上可以撤回
  const sigs = signatures(first.fields)
  const found = [...plans.values()].filter((p) => p.by === 'mcp' && keep.has(p.fieldId) && results.get(p.fieldId)?.outcome !== 'empty')
  const saved = found.length ? await saveEdits(vault.id, found.map((p): Edit => { const f = results.get(p.fieldId)!.field; return { host: first.info.host, sig: sigs.get(f.id)!, label: nameOf(f, stepNames(first.fields)), long: false, value: p.value!, ref: p.ref, vaultId: vault.id } }), { kind: 'conn', name: sources.map((s) => s.name).join('、').slice(0, 40), at: Date.now() }) : []
  // 一次只填一条的表单：记下填过的是哪一条
  const once = [...(pre.alone ? [pre.queue!.now!] : []), ...mine.filter((c) => first.which.some((w) => w.type === c.type) || first.match.forms.has(c.type)).flatMap((c) => c.ids)]
  if (once.length && [...results.values()].some((r) => r.outcome === 'filled' || r.value)) await done(tabId, vault.id, pre.info.host, once)
  return { info: pre.info, results: [...results.values()], docs: pre.docs, warning, saved, more }
}
/** 记下这几条填过了；back 是撤掉、不算填过的 */
export async function done(tabId: number, vaultId: string, host: string, did: string[], back: string[] = []): Promise<void> {
  const d = await getDone(tabId, vaultId, host)
  await setDone(tabId, { ...d, did: [...new Set([...d.did.filter((x) => !back.includes(x)), ...did])] })
}
/** 用户在「添加」里勾了哪几条、没勾哪几条 */
export async function picked(tabId: number, vaultId: string, host: string, on: string[], off: string[]): Promise<void> {
  const d = await getDone(tabId, vaultId, host)
  await setDone(tabId, { ...d, did: d.did.filter((x) => !on.includes(x)), skip: [...new Set([...d.skip.filter((x) => !on.includes(x)), ...off.filter((x) => !d.did.includes(x))])] })
}
/** 用户从选项里挑了一个：填进页面，记住对应关系；资料里没有的，列为可以存进资料的内容 */
export async function choose(tabId: number, vault: Vault, pre: Preview, field: PageField, c: Choice): Promise<string | null> {
  if (c.doc) {
    const why = await attachDoc(tabId, vault, field, c.doc, c.value)
    if (why) throw new Error(why)
    return c.value
  }
  const sig = signatures(pre.fields).get(field.id)!
  const en = fieldLang(field, pageLang(pre.fields), pre.info.rules) === 'en'
  const label = nameOf(field, stepNames(pre.fields))
  const [r] = await page.apply(tabId, [{ fieldId: field.id, value: c.value, review: false }], [{ fieldId: field.id, sig, label, ref: c.ref, ...(en ? { en } : {}) }], vault.id, pre.info.host)
  if (!r?.ok) return null
  const source = c.ref && resolveRef(vault, c.ref)
  const translated = !!source && hasCjk(source) !== hasCjk(c.value) && !field.options.length && field.kind !== 'date'
  if (source && (translated || field.options.length || adapt(field, source) === c.value)) {
    await remember(vault.id, pre.info.host, { [sig]: { ref: c.ref!, at: Date.now(), by: 'user' } })
    if (translated && source.length <= 200) await keepWords(vault.id, { [source]: c.value }, true)
  } else await changeEdits((all) => [...all.filter((x) => !(x.sig === sig && x.host === pre.info.host && x.vaultId === vault.id)), { host: pre.info.host, sig, label, long: field.kind === 'long', value: c.value, vaultId: vault.id, ...(pre.match.home.has(field.id) ? pin(vault, pre.match.home.get(field.id)) : {}), /** 模型写的草稿多半只适合这一次，默认不勾 */ ...(field.kind === 'long' ? { off: true } : {}) }])
  return r.shown || c.value
}

/** 用户看过已经填上的内容，说没问题：页面上的框变成绿色，对应关系和译法以后直接用 */
export async function approve(tabId: number, vault: Vault, pre: Preview, xs: FillResult[]): Promise<void> {
  await page.confirm(tabId, xs.map((x) => x.field.id))
  const sigs = signatures(pre.fields)
  const words = Object.fromEntries(xs.flatMap((x) => (x.from && x.value ? [[x.from, x.value]] : [])))
  if (Object.keys(words).length) await keepWords(vault.id, words, true)
  await remember(vault.id, pre.info.host, Object.fromEntries(xs.flatMap((x) => (x.ref && sigs.has(x.field.id) ? [[sigs.get(x.field.id)!, { ref: x.ref, at: Date.now(), by: 'user' as const }]] : []))))
}

/** 用户指定文件和文件名，附加到某个上传框。没成功时返回原因 */
export async function attachDoc(tabId: number, vault: Vault, field: PageField, docId: string, name: string): Promise<string> {
  const d = await getDoc(docId)
  if (!d) return '这份文件已经被删除'
  await page.ready(tabId)
  const [r] = await page.apply(tabId, [{ fieldId: field.id, review: false, like: field.label, file: { name, mime: d.mime, data: await toBase64(d.blob) } }], [], vault.id, '')
  return r?.ok ? '' : r?.why || '网页没有接受这个文件，请手动上传'
}

/** 把用户在页面上改过的值写进资料，并记住这个字段以后用哪一项。auto 为程序从连接器找到的：记为待确认，和已有内容对不上的只提问 */
export async function saveEdits(vaultId: string, edits: Edit[], auto?: From): Promise<FillReport['saved']> {
  const mem = new Map<string, Record<string, MemoryItem>>()
  /** 记住这个框用哪一项。写的语言和页面的不一样时，下次还照这种语言填 */
  const learn = (e: Edit, ref: string) => {
    const wrote = hasCjk(e.value) ? 'zh' as const : /[a-z]{3}/i.test(e.value) ? 'en' as const : undefined
    mem.set(e.host, { ...mem.get(e.host), [e.sig]: { ref, at: Date.now(), by: 'user', ...(wrote && wrote !== (e.en ? 'en' : 'zh') ? { lang: wrote } : {}) } })
  }
  const keepMem = async () => { for (const [host, items] of mem) await remember(vaultId, host, items) }
  // 英文页面上把中文改成了英文写法（或反过来）：存成同一条内容的另一种语言，不覆盖原来的
  if (!auto) {
    const v = (await listVaults()).find((x) => x.id === vaultId)
    const words: Record<string, string> = {}
    const other: { ref: string; value: string; host: string }[] = []
    edits = edits.filter((e) => {
      if (v) e = pinned(v, [e])[0]
      const old = v && e.ref && !e.long && resolveRef(v, e.ref)
      if (!old || hasCjk(old) === hasCjk(e.value) || hasCjk(e.value) === !!e.en || ![old, e.value].every((x) => hasCjk(x) || /[a-z]{2}/i.test(x)) || (!e.en && !needsZh(e.ref!, old))) return true
      learn(e, e.ref!)
      if (/^basic\.\w*name$/i.test(e.ref!)) words[old] = e.value
      else other.push({ ref: e.ref!, value: e.value, host: e.host })
      return false
    })
    if (Object.keys(words).length) await keepWords(vaultId, words, true)
    if (other.length) await updateVault(vaultId, (x) => {
      for (const { ref, value, host } of other) {
        const m = ref.match(/^(\w+)\.(?:(\d+)\.)?(.+)$/)!
        const g = m[1] === 'basic' ? ensureBasic(x) : groupsOf(x, m[1] as GroupType)[+(m[2] ?? 0)]
        if (!g) continue
        putField(g, `~${m[3]}`, value)
        g.src = { ...g.src, [`~${m[3]}`]: { kind: 'page', name: host, at: Date.now() } }
      }
    })
    if (!edits.length) { await keepMem(); return [] }
  }
  let refs: string[] = []
  await updateVault(vaultId, (v) => {
    edits = pinned(v, edits)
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
  edits.forEach((e, i) => { if (refs[i]) learn(e, refs[i]) })
  await keepMem()
  return edits.flatMap((e, i) => (refs[i] ? [{ ref: refs[i]!, label: e.label, value: e.value }] : []))
}

/** 撤回自动存入的内容；之后被改过的不动 */
export const unsave = (vaultId: string, saved: FillReport['saved']) => updateVault(vaultId, (v) => { for (const s of saved) if (resolveRef(v, s.ref) === s.value) writeRef(v, s.ref, '') })
