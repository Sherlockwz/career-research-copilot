// 一键填写的完整流程：识别 → 本地匹配 → 模型补全 → 连接器查找 → 填入
import type { Adder, ApplyItem, Conflict, Choice, Edit, FillPlan, From, FillResult, GroupType, Outcome, PageField, PageInfo, Track, Vault } from './types.ts'
import { askFill, askLookup } from './ai.ts'
import { docsOf, getDoc, keepWords, listVaults, toBase64, updateVault } from './db.ts'
import { fieldLang, hasCjk, needsZh, pageLang } from './lang.ts'
import { judge, SURE } from './judge.ts'
import { accepts, adapt, fileName, fullLabel, levels, matchFields, stepNames, pickDoc, vague, signatures, type DocRef, type MatchResult, type MemoryItem } from './match.ts'
import * as page from './page.ts'
import { refreshDue } from './refresh.ts'
import { gather, named } from './sources.ts'
import { addFillStat, changeEdits, getModels, modelReady, remember, siteMemory, sourcesOf } from './store.ts'
import { canonicalKey, TYPE_LABEL } from './concepts.ts'
import { norm } from './text.ts'
import { ask, track } from './review.ts'
import { applyEdits, owner, ensureBasic, groupsOf, putField, resolveRef, vaultContext, writeRef } from './vault.ts'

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
}

const docRefs = async (vaultId: string): Promise<DocRef[]> =>
  (await docsOf(vaultId)).filter((d) => !d.held && !d.gone && d.status !== 'staged').map(({ id, name, mime, category, title, titleEn = '', createdAt, file, fileEn }) => ({ id, name, mime, category, title, titleEn, createdAt, file, fileEn }))

/** 只读页面并做本地匹配，不联网、不花 token。填写窗口打开时自动调用 */
export async function preview(tabId: number, vault: Vault): Promise<Preview> {
  const { info, fields, adders } = await page.scan(tabId)
  // 上一位资料填的内容视同空白，切换后可以直接改填
  const last = await filledBy(tabId)
  const others = !!last && last !== vault.id
  const docs = await docRefs(vault.id)
  const memory = await siteMemory(vault.id, info.host)
  // 用全部字段匹配以保证「第几段经历」的编号正确，再只保留空字段
  const m = matchFields(fields, vault, memory, revOf(vault, (await sourcesOf(vault.id)).map((s) => s.id)), info.rules, adders)
  // 网页自动带出来的值不算填好；停在第一项的下拉框，资料里有才去改
  const known = new Set(m.plans.map((p) => p.fieldId))
  const open = fields.filter((f) => !f.value.trim() || (others && f.ours) || f.auto === 'linked' || (f.auto === 'first' && known.has(f.id)))
  const blank = new Set(open.map((f) => f.id))
  const files = open.filter((f) => f.kind === 'file').flatMap((field) => { const doc = pickDoc(field, docs); return doc ? [{ field, doc }] : [] })
  return {
    info, fields, open, docs, files, adders,
    match: { entries: m.entries, plans: m.plans.filter((p) => blank.has(p.fieldId)), unresolved: m.unresolved.filter((f) => blank.has(f.id)), missing: m.missing.filter((x) => blank.has(x.field.id)), foreign: m.foreign.filter((x) => blank.has(x.field.id)) },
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
  /** 弹窗里只能一段一段填：保存这一段之后还有几段 */
  more?: { type: GroupType; left: number }
  /** 从连接器找到、已自动存进资料的内容 */
  saved: { ref: string; label: string; value: string }[]
}

/** 页面上每个字段对应资料里的哪一项，用户改了就知道该存到哪里 */
function tracksOf(pre: Preview, refOf: (f: PageField) => string | undefined): Track[] {
  const steps = levels(pre.fields)
  const names = stepNames(pre.fields)
  const sigs = signatures(pre.fields)
  const lang = pageLang(pre.fields)
  // 省、市各存各的；籍贯、户口的不和现住址混在一起
  const place = (f: PageField) => (steps.has(f.id) && !/籍贯|户|出生|native|hukou|birth/i.test(f.label) ? `basic.${steps.get(f.id)}` : undefined)
  return pre.fields.filter((f) => f.kind !== 'file').map((f) => ({ fieldId: f.id, sig: sigs.get(f.id)!, label: nameOf(f, names), ref: place(f) ?? refOf(f), ...(fieldLang(f, lang, pre.info.rules) === 'en' ? { en: true } : {}) }))
}
/** 填写窗口开着时，用户自己填的也记下来，新出现的字段也算 */
export async function watch(tabId: number, vault: Vault, pre: Preview, r?: FillReport): Promise<void> {
  const refs = new Map<string, string | undefined>([...pre.match.missing.map((m): [string, string | undefined] => [m.field.id, m.ref]), ...pre.match.foreign.map((x): [string, string] => [x.field.id, x.ref]), ...pre.match.plans.map((p): [string, string | undefined] => [p.fieldId, p.ref]), ...(r?.results ?? []).filter((x) => x.ref).map((x): [string, string | undefined] => [x.field.id, x.ref])])
  if (pre.fields.length) await page.apply(tabId, [], tracksOf(pre, (f) => refs.get(f.id)), vault.id, pre.info.host).catch(() => {})
}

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
/** 资料里有几段，就替用户把「添加」点够几次。弹窗里填的一次只开一段，等用户保存 */
async function grow(tabId: number, vault: Vault, pre: Preview, step: (s: string) => void, signal: AbortSignal): Promise<{ pre: Preview; more?: FillReport['more'] }> {
  for (const type of new Set(pre.adders.filter((a) => !a.off).map((a) => a.type))) {
    for (let i = 0; i < 8; i++) {
      const at = pre.adders.find((a) => a.type === type && !a.off)
      const { have = 0, want = 0 } = pre.match.entries.get(type) ?? {}
      if (!at || have >= want) break
      signal.throwIfAborted()
      step(`正在添加${TYPE_LABEL[type]}，第 ${have + 1} 段`)
      const got = await page.add(tabId, at.id)
      if (!got.added) break
      const now = await preview(tabId, vault)
      const grew = (now.match.entries.get(type)?.have ?? 0) > have
      pre = now
      if (got.dialog) return { pre, more: { type, left: want - 1 } }
      if (!grew) break
    }
  }
  return { pre }
}
/** 选了省才有市、点开过才知道有哪些选项：页面变了就再来一轮 */
const ROUNDS = 8

export async function runFill(tabId: number, vault: Vault, remark: string, step: (s: string) => void, signal: AbortSignal, /** 只补这几个字段，其余的上次已经处理过 */ only?: (f: PageField) => boolean): Promise<FillReport> {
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
  let pre = await preview(tabId, vault)
  let more: FillReport['more']
  // 备注里说了只要哪一段的，不自动多加
  if (!only && !/只|仅|最近|不要|不用|only|latest/i.test(note)) ({ pre, more } = await grow(tabId, vault, pre, step, signal))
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
    for (const x of foreign) { refs.set(x.field.id, x.ref); notes.set(x.field.id, `资料里是「${x.value.slice(0, 24)}」，要翻译成${fieldLang(x.field, lang, info.rules) === 'en' ? '英文' : '中文'}`) }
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
    const memory = await siteMemory(vault.id, info.host)
    const searches = new Map<string, string>()
    // 有备注时，本地能填的也交给模型按备注重新判断，模型没给答案的仍用本地结果
    const asks = (note ? todo : [
      ...pre.match.unresolved.filter((f) => now.has(f.id)),
      ...foreign.map((x) => x.field),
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
        for (let i = 0; i < asks.length; i += 50) {
          const batch = asks.slice(i, i + 50)
          const got = await askFill(info, batch, vault, docs, note, lang, signal)
          got.searches.forEach((q, id) => searches.set(id, q))
          for (const f of batch) {
            const j = judge(f, got.answers.get(f.id), got.options.get(f.id) ?? [], { vault, docs, known, note, lang: fieldLang(f, lang, info.rules) })
            if (j.choices.length) choices.set(f.id, j.choices)
            const p = j.plan
            if (p?.docId) {
              const d = docs.find((x) => x.id === p.docId)
              if (d) choices.set(f.id, [suggest(vault, f, d, pre.fields)])
            } else if (p) {
              plans.set(f.id, p)
              choices.delete(f.id)
              if (p.from && p.from.length <= 200) words[p.from] = p.value!
              if (p.ref && !note) learned[sigs.get(f.id)!] = { ref: p.ref, at: Date.now(), by: 'ai' }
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
    const tracks = tracksOf(pre, (f) => plans.get(f.id)?.ref ?? refs.get(f.id))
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
    for (let i = 0; i < (hold ? 32 : slow ? 9 : 5) && !next; i++) {
      await new Promise((ok) => setTimeout(ok, 260))
      signal.throwIfAborted()
      const p = await preview(tabId, vault)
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
  return { info: pre.info, results: [...results.values()], docs: pre.docs, warning, saved, more }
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
  } else await changeEdits((all) => [...all.filter((x) => !(x.sig === sig && x.host === pre.info.host && x.vaultId === vault.id)), { host: pre.info.host, sig, label, long: field.kind === 'long', value: c.value, vaultId: vault.id, /** 模型写的草稿多半只适合这一次，默认不勾 */ ...(field.kind === 'long' ? { off: true } : {}) }])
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
