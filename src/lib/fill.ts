// 一键填写的完整流程：识别 → 本地匹配 → 模型补全 → 数据源查找 → 填入
import type { ApplyItem, Edit, FillPlan, FillResult, McpServer, PageField, PageInfo, Track, Vault } from './types.ts'
import { askFill, askLookup } from './ai.ts'
import { docsOf, getDoc, toBase64, updateVault } from './db.ts'
import { accepts, adapt, fullLabel, matchFields, pickDoc, signatures, type DocRef, type MatchResult, type MemoryItem } from './match.ts'
import { read, search, type McpHit } from './mcp.ts'
import * as page from './page.ts'
import { addFillStat, changeEdits, getMcp, getModel, modelReady, remember, siteMemory } from './store.ts'
import { norm } from './text.ts'
import { applyEdits, basicOf, groupsOf, resolveRef, vaultContext } from './vault.ts'

const revOf = (v: Vault) => `${v.id}:${v.updatedAt}:${v.mcpIds.join()}`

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
  (await docsOf(vaultId)).map(({ id, name, mime, category, title, createdAt }) => ({ id, name, mime, category, title, createdAt }))

/** 只读页面并做本地匹配，不联网、不花 token。侧边栏打开时自动调用 */
export async function preview(tabId: number, vault: Vault): Promise<Preview> {
  const { info, fields } = await page.scan(tabId)
  // 上一位信息库填的内容视同空白，切换后可以直接改填
  const last = await filledBy(tabId)
  const others = !!last && last !== vault.id
  const open = fields.filter((f) => !f.value.trim() || (others && f.ours))
  const docs = await docRefs(vault.id)
  const memory = await siteMemory(info.host)
  // 用全部字段匹配以保证「第几段经历」的编号正确，再只保留空字段
  const m = matchFields(fields, vault, memory, revOf(vault))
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

export interface FillReport { info: PageInfo; results: FillResult[]; docs: DocRef[]; warning?: string }

export async function runFill(tabId: number, vault: Vault, step: (s: string) => void, signal: AbortSignal): Promise<FillReport> {
  step('正在识别页面')
  // 换了信息库：先撤掉上一位的内容，避免两个人的信息混在一张表里
  const last = await filledBy(tabId)
  if (last && last !== vault.id) await page.undo(tabId).catch(() => {})
  const pre = await preview(tabId, vault)
  const { info, open, docs } = pre
  const sigs = signatures(pre.fields)
  const byId = new Map(open.map((f) => [f.id, f]))
  const plans = new Map<string, FillPlan>(pre.match.plans.map((p) => [p.fieldId, p]))
  for (const { field, doc } of pre.files) plans.set(field.id, { fieldId: field.id, docId: doc.id, confidence: 0.9, by: 'rule' })
  const notes = new Map(pre.match.missing.map((m) => [m.field.id, m.what === m.field.label ? '信息库里没有这一项' : m.what.startsWith('信息库') ? m.what : `信息库里没有「${m.what}」`]))
  const refs = new Map(pre.match.missing.flatMap((m) => (m.ref ? [[m.field.id, m.ref] as const] : [])))
  const local = plans.size
  let warning: string | undefined

  const ready = modelReady(await getModel())
  const memory = await siteMemory(info.host)
  const rev = revOf(vault)
  const searches = new Map<string, string>()
  const asks = [
    ...pre.match.unresolved,
    // 本地认不出用途的上传框，有同格式文件时才值得问
    ...open.filter((f) => f.kind === 'file' && !plans.has(f.id) && memory[sigs.get(f.id)!]?.rev !== rev && docs.some((d) => accepts(f.accept, d.name, d.mime))),
  ]
  if (asks.length && !ready) {
    warning = '配置模型后，可以识别更多字段'
    asks.forEach((f) => notes.set(f.id, '需要模型识别'))
  } else if (asks.length) {
    step(`模型正在匹配 ${asks.length} 个字段`)
    try {
      const learned: Record<string, MemoryItem> = {}
      const known = norm(vaultContext(vault, true))
      // 字段很多时分批，单批过长模型容易漏
      for (let i = 0; i < asks.length; i += 50) {
        const batch = asks.slice(i, i + 50)
        const got = await askFill(info, batch, vault, docs, signal)
        got.searches.forEach((q, id) => searches.set(id, q))
        for (const f of batch) {
          const p = toPlan(f, got.answers.get(f.id), vault, docs, known)
          if (p) {
            plans.set(f.id, p)
            if (p.ref) learned[sigs.get(f.id)!] = { ref: p.ref, at: Date.now(), by: 'ai' }
          } else {
            notes.set(f.id, '信息库里没有相关内容')
            if (!searches.has(f.id)) learned[sigs.get(f.id)!] = { ref: '', rev, at: Date.now(), by: 'ai' }
          }
        }
      }
      await remember(info.host, learned)
    } catch (e) {
      if (signal.aborted) throw e
      warning = `模型没有帮上忙：${(e as Error).message}`
      asks.forEach((f) => plans.has(f.id) || notes.set(f.id, '模型调用失败'))
    }
  }

  // 数据源查找：搜索与读取由程序完成，只把相关片段交给模型一次
  const servers = (await getMcp()).filter((s) => vault.mcpIds.includes(s.id))
  if (servers.length && ready) {
    const wanted = open.filter((f) => !plans.has(f.id) && f.kind !== 'file' && f.kind !== 'long')
    for (const m of pre.match.missing) if (m.ref?.startsWith('basic.')) searches.set(m.field.id, m.field.label || m.what)
    const targets = wanted.filter((f) => searches.has(f.id)).slice(0, 12)
    if (targets.length) {
      step(`正在 ${servers.map((s) => s.name).join('、')} 中查找`)
      try {
        const snippets = await gather(servers, [...new Set(targets.map((f) => searches.get(f.id)!))].slice(0, 8))
        if (snippets.length) {
          const b = basicOf(vault)
          const got = await askLookup(info.host, targets, b.name || b.nameEn || vault.name, snippets, signal)
          for (const f of targets) {
            const raw = got.get(f.id)
            const value = raw && adapt(f, raw)
            // 必须能在片段里找到原文，防止编造
            if (value && (f.options.length || f.kind === 'date' || snippets.some((s) => norm(s).includes(norm(raw))))) plans.set(f.id, { fieldId: f.id, value, ref: refs.get(f.id), confidence: 0.7, by: 'mcp' })
            else notes.set(f.id, '信息库和数据源里都没有找到')
          }
        }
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
      if (d) items.push({ fieldId: f.id, review: false, file: { name: d.name, mime: d.mime, data: await toBase64(d.blob) } })
    } else items.push({ fieldId: f.id, value: p.value, review: review(p) })
  }
  const tracks: Track[] = pre.fields.filter((f) => f.kind !== 'file').map((f) => ({ fieldId: f.id, sig: sigs.get(f.id)!, label: fullLabel(f), ref: plans.get(f.id)?.ref ?? refs.get(f.id) }))
  await markFilled(tabId, vault.id)
  const applied = new Map((await page.apply(tabId, items, tracks, vault.id, info.host)).map((r) => [r.fieldId, r]))
  await addFillStat({ at: Date.now(), local, ai: plans.size - local })

  // 数据源找到的事实进入「待存」列表，由用户决定是否写进信息库
  const found = [...plans.values()].filter((p) => p.by === 'mcp' && applied.get(p.fieldId)?.ok)
  if (found.length) {
    const fresh = found.map((p): Edit => { const f = byId.get(p.fieldId)!; return { host: info.host, sig: sigs.get(f.id)!, label: fullLabel(f), long: false, value: p.value!, ref: p.ref, vaultId: vault.id } })
    await changeEdits((all) => [...all.filter((e) => !fresh.some((x) => x.sig === e.sig && x.host === e.host && x.vaultId === e.vaultId)), ...fresh])
  }

  const results = open.map((field): FillResult => {
    const p = plans.get(field.id)
    const a = applied.get(field.id)
    if (!p || !a) return { field, outcome: 'empty', note: field.value.trim() ? '这里还是上一位的内容，请手动清除' : notes.get(field.id) ?? '没有匹配到内容' }
    if (!a.ok) return { field, outcome: 'empty', value: p.value, ref: p.ref, note: p.value ? `页面没有接受「${p.value.slice(0, 24)}」，请手动填写` : '附件没有加上' }
    const why = p.by === 'mcp' ? '来自数据源' : p.by === 'ai' && !p.ref ? (field.kind === 'long' ? '模型撰写的草稿' : '模型推断') : review(p) ? '匹配把握不大' : ''
    return { field, outcome: review(p) ? 'review' : 'filled', value: a.shown || p.value, ref: p.ref, note: why }
  })
  return { info, results, docs, warning }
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

const MAX_PAGES = 6
/** 截取关键词附近的内容，而不是整页发送 */
export function excerpt(text: string, terms: string[], room = 500): string {
  const lower = text.toLowerCase()
  const spans: [number, number][] = []
  for (const t of terms.flatMap((x) => x.toLowerCase().split(/\s+/)).filter((x) => x.length > 1)) {
    for (let i = lower.indexOf(t), n = 0; i >= 0 && n < 3; i = lower.indexOf(t, i + room), n++) spans.push([Math.max(0, i - 120), Math.min(text.length, i + room - 120)])
  }
  if (!spans.length) return text.slice(0, room)
  spans.sort((a, b) => a[0] - b[0])
  const merged: [number, number][] = []
  for (const s of spans) { const l = merged.at(-1); if (l && s[0] <= l[1]) l[1] = Math.max(l[1], s[1]); else merged.push([...s]) }
  return merged.map(([a, b]) => text.slice(a, b)).join(' … ').slice(0, 1500)
}

async function gather(servers: McpServer[], queries: string[]): Promise<string[]> {
  const pages = new Map<string, { hit: McpHit; terms: Set<string> }>()
  const failures: Error[] = []
  await Promise.all(servers.flatMap((s) => queries.map(async (q) => {
    try {
      for (const h of (await search(s, q)).slice(0, 3)) {
        const k = `${s.id}|${h.id || h.snippet.slice(0, 40)}`
        const e = pages.get(k) ?? { hit: h, terms: new Set<string>() }
        e.terms.add(q)
        pages.set(k, e)
      }
    } catch (e) { failures.push(e as Error) }
  })))
  if (!pages.size && failures.length) throw failures[0]
  const top = [...pages.values()].sort((a, b) => b.terms.size - a.terms.size).slice(0, MAX_PAGES)
  return Promise.all(top.map(async ({ hit, terms }) => `《${hit.title}》${excerpt(await read(hit).catch(() => hit.snippet), [...terms])}`))
}

/** 用户指定文件，附加到某个上传框 */
export async function attachDoc(tabId: number, vaultId: string, host: string, field: PageField, docId: string): Promise<boolean> {
  const d = await getDoc(docId)
  if (!d) return false
  const [r] = await page.apply(tabId, [{ fieldId: field.id, review: false, file: { name: d.name, mime: d.mime, data: await toBase64(d.blob) } }], [], vaultId, host)
  return !!r?.ok
}

/** 用户改成了信息库里已有的另一个值：说明字段对应关系记错了，直接修正记忆，不打扰用户 */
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

/** 把用户在页面上改过的值写进信息库，并记住这个字段以后用哪一项 */
export async function saveEdits(vaultId: string, edits: Edit[]): Promise<void> {
  let refs: (string | undefined)[] = []
  await updateVault(vaultId, (v) => { refs = applyEdits(v, edits) })
  const mem = new Map<string, Record<string, MemoryItem>>()
  edits.forEach((e, i) => { if (refs[i]) mem.set(e.host, { ...mem.get(e.host), [e.sig]: { ref: refs[i]!, at: Date.now(), by: 'user' } }) })
  for (const [host, items] of mem) await remember(host, items)
}
