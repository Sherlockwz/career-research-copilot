// AI 的改动先写进资料并记下来，由用户逐条接受或拒绝；拿不准和有冲突的不写，变成提问。
import { norm } from './text.ts'
import type { Ask, Change, Conflict, Extraction, From, Group, Vault } from './types.ts'
import { paperOf, TYPE_LABEL } from './concepts.ts'
import { applyOps, askPapers, moveStray, everyField, fieldName, groupTitle, itemize, itemKey, itemsOf, LIST, mergeExtraction, byHand, originOf, putField, readField, sectionTitle, uid, type Ops } from './vault.ts'

const same = (a: From, b: From) => a.kind === b.kind && (a.id ?? a.name) === (b.id ?? b.name)

/** 执行 fn，把它对资料做的每一处改动记成待确认 */
export function track(v: Vault, from: From, fn: () => void): Change[] {
  const before = new Map(v.groups.map((g) => [g.id, structuredClone(g)]))
  const old = live(v)
  fn()
  const made: Change[] = []
  const base = { from, at: Date.now() }
  for (const g of v.groups) {
    const b = before.get(g.id)
    if (!b) { made.push({ ...base, id: uid(), kind: 'add', group: g.id }); continue }
    const prior = { ...g.src }
    for (const [k, x] of everyField(g)) {
      const was = readField(b, k)
      if (x.trim() === was) continue
      if (LIST.test(k) && was) itemize(g, k, was, originOf(b, k), from)
      else g.src = { ...g.src, [k]: from.kind === 'say' ? byHand(was ? originOf(b, k) : [], from) : from }
    }
    // 整条都是这轮新增、还没确认的，不再逐字段记
    if (old.some((c) => c.group === g.id && c.kind === 'add')) continue
    for (const key of new Set([...everyField(b), ...everyField(g)].map(([k]) => k))) {
      const [was, now] = [readField(b, key), readField(g, key)]
      if (was === now) continue
      const prev = old.find((c) => c.group === g.id && c.key === key)
      if (prev) old.splice(old.indexOf(prev), 1)
      const first = prev ? prev.old ?? '' : was
      if (first !== now) made.push({ ...base, id: uid(), kind: 'set', group: g.id, key, old: first || undefined, now, was: prev ? prev.was : b.from ?? [], wasSrc: prev ? prev.wasSrc : prior[key] })
    }
  }
  const left = new Set(v.groups.map((g) => g.id))
  for (const [id, snap] of before) {
    if (left.has(id)) continue
    const added = old.some((c) => c.group === id && c.kind === 'add')
    for (let i = old.length - 1; i >= 0; i--) if (old[i].group === id) old.splice(i, 1)
    if (!added) made.push({ ...base, id: uid(), kind: 'del', group: id, snap })
  }
  v.changes = [...old, ...made]
  return made
}

/** 还等着确认的改动。用户后来自己改过的不再算 */
export function live(v: Vault): Change[] {
  return (v.changes ?? []).filter((c) => {
    const g = v.groups.find((x) => x.id === c.group)
    if (c.kind === 'del') return !g
    return !!g && (c.kind === 'add' || readField(g, c.key!) === c.now)
  })
}

export function accept(v: Vault, ids: string[]): void {
  const on = new Set(ids)
  const rest = live(v).filter((c) => !on.has(c.id))
  // 接受过其中一处，来源就保留
  for (const c of live(v)) if (on.has(c.id)) for (const x of rest) if (x.group === c.group && same(x.from, c.from)) x.was = undefined
  v.changes = rest
}

/** 这份文件不是这个人的：以前从它写进来的内容列成待确认的删除；别处也写过的、手动改过的留着 */
export function pullOut(v: Vault, from: From): Change[] {
  const own = (xs: From[]) => xs.length > 0 && xs.every((f) => f.kind === from.kind && f.id === from.id)
  // 还没接受的直接还原
  reject(v, live(v).filter((c) => c.from.kind === from.kind && c.from.id === from.id).map((c) => c.id))
  v.asks = v.asks?.filter((a) => !(a.from.kind === from.kind && a.from.id === from.id))
  return track(v, from, () => {
    for (const g of v.groups) for (const [k, x] of everyField(g)) {
      const parts = g.parts?.[k]
      if (!parts) { if (own(originOf(g, k))) putField(g, k, undefined); continue }
      const list = LIST.test(k)
      const keep = (list ? itemsOf(x) : x.split('\n')).filter((i) => !own(parts[list ? itemKey(i) : norm(i)] ?? originOf(g, k)))
      putField(g, k, keep.join(list ? '、' : '\n') || undefined)
    }
    v.groups = v.groups.filter((g) => g.type === 'basic' || everyField(g).length)
  })
}

export function reject(v: Vault, ids: string[]): void {
  const on = new Set(ids)
  const all = live(v)
  const rest = all.filter((c) => !on.has(c.id))
  for (const c of all) {
    if (!on.has(c.id)) continue
    if (c.kind === 'add') v.groups = v.groups.filter((g) => g.id !== c.group)
    else if (c.kind === 'del') v.groups.push(c.snap!)
    else {
      const g = v.groups.find((x) => x.id === c.group)!
      putField(g, c.key!, c.old)
      const { [c.key!]: _, ...src } = g.src ?? {}
      g.src = c.wasSrc ? { ...src, [c.key!]: c.wasSrc } : src
      if (c.was && !rest.some((x) => x.group === c.group && same(x.from, c.from))) g.from = c.was.length ? c.was : undefined
    }
  }
  v.changes = rest
}

/** 按条目归成一块一块，方便整块接受或拒绝 */
export interface Block { id: string; /** 同一条资料先后被改过几回的，各算各的 */ key: string; title: string; section: string; kind: Change['kind']; from: From; changes: Change[]; fields: [string, string][] }
export function blocks(v: Vault): Block[] {
  const by = new Map<string, Block>()
  for (const c of live(v)) {
    const g = (c.snap ?? v.groups.find((x) => x.id === c.group)) as Group
    const key = `${c.group}|${c.from.said?.at ?? c.from.id ?? c.from.at}`
    const b = by.get(key) ?? { id: c.group, key, section: sectionTitle(v, g), title: g.type === 'basic' ? '' : groupTitle(g), kind: c.kind, from: c.from, changes: [], fields: [] }
    b.changes.push(c)
    if (c.kind !== 'set') b.fields = everyField(g).map(([k, x]) => [fieldName(g, k, x, v.kind), x])
    by.set(key, b)
  }
  return [...by.values()]
}

// ---- 提问 ----
const LONG = /^~?(description|answer|courses|items|summary)$/
/** 两处说法对不上：不替用户决定，问一句 */
function clash(v: Vault, c: Conflict, from: From): Ask {
  const g = v.groups.find((x) => x.id === c.group)
  const type = g?.type ?? 'basic'
  const where = g && type !== 'basic' ? `「${groupTitle(g)}」的` : ''
  const long = LONG.test(c.key)
  return {
    id: uid(), from, at: Date.now(), q: `${where}${fieldName(g ?? { type }, c.key, c.incoming, v.kind) || TYPE_LABEL[type]}，${from.kind === 'say' ? '你说的' : `「${from.name}」里写的`}和现有资料不一样，用哪个？`,
    options: [`保留现在的：${c.current}`, `换成新的：${c.incoming}`, ...(long ? ['两段都留'] : [])], fix: { group: c.group, key: c.key, current: c.current, incoming: c.incoming },
  }
}
export function ask(v: Vault, from: From, conflicts: Conflict[], asks: Extraction['asks'] = [], say?: string): void {
  const have = v.asks ?? []
  const add = [
    ...conflicts.filter((c) => !have.some((a) => a.fix?.group === c.group && a.fix.key === c.key && a.fix.incoming === c.incoming)).map((c) => clash(v, c, from)),
    ...(asks ?? []).filter((a) => !have.some((x) => x.q === a.q)).map((a): Ask => ({ ...a, id: uid(), from, at: Date.now(), say })),
  ]
  if (add.length) v.asks = [...have, ...add]
}

export interface Answer { id: string; picks: number[]; text: string }
/** 冲突题按用户的选择直接改，不用模型；返回还需要模型处理的题 */
export function settle(v: Vault, answers: Answer[]): { ask: Ask; answer: Answer }[] {
  const rest: { ask: Ask; answer: Answer }[] = []
  for (const answer of answers) {
    const a = v.asks?.find((x) => x.id === answer.id)
    if (!a) continue
    const text = answer.text.trim()
    if (a.move) {
      if (!answer.picks.length && !text) continue
      const to = a.move.to[answer.picks[0]]
      // 自己写了归到哪里的，交给模型
      if (!to) { rest.push({ ask: a, answer: { ...answer, text } }); continue }
      moveStray(v, a.move.key, to)
      v.asks = v.asks!.filter((x) => x !== a)
      continue
    }
    if (a.name) {
      const g = v.groups.find((x) => x.id === a.name)
      const title = text || a.options[answer.picks[0]]
      if (!title) continue
      if (g) g.fields.title = paperOf(title) ?? title
      v.asks = v.asks!.filter((x) => x !== a)
      continue
    }
    if (!a.fix) { if (text || answer.picks.length) rest.push({ ask: a, answer: { ...answer, text } }); continue }
    if (!text && !answer.picks.length) continue
    const g = v.groups.find((x) => x.id === a.fix!.group)
    const value = text || [undefined, a.fix.incoming, `${a.fix.current}\n${a.fix.incoming}`][answer.picks[0]]
    if (g && value) {
      const both = !text && answer.picks[0] === 2
      const prior = originOf(g, a.fix.key)
      putField(g, a.fix.key, value)
      // 两段都留：每一行还能看出是哪份文件写的
      if (both) g.parts = { ...g.parts, [a.fix.key]: { ...Object.fromEntries(a.fix.current.split('\n').map((x) => [norm(x), g.parts?.[a.fix!.key]?.[norm(x)] ?? prior])), ...Object.fromEntries(a.fix.incoming.split('\n').map((x) => [norm(x), [a.from]])) } }
      else g.src = { ...g.src, [a.fix.key]: text ? byHand([...prior, a.from], { kind: 'say', name: '你', at: Date.now() }) : a.from }
    }
    v.asks = v.asks!.filter((x) => x !== a)
  }
  return rest
}
export const answerText = (xs: { ask: Ask; answer: Answer }[]) => xs.map(({ ask: a, answer }) =>
  `${a.say ? `我之前说：${a.say}\n` : ''}关于「${a.from.name}」，你问：${a.q}\n${a.about ? `相关原文：${a.about}\n` : ''}我的回答：${[...answer.picks.map((i) => a.options[i]), answer.text].filter(Boolean).join('；')}`).join('\n\n')

/** 合并整理结果：改动记为待确认，冲突和疑问变成提问 */
export function absorbInto(v: Vault, ex: Extraction, from: From): Change[] {
  let conflicts: Conflict[] = []
  const made = track(v, from, () => { conflicts = mergeExtraction(v, ex, from) })
  ask(v, from, conflicts, ex.asks)
  askPapers(v)
  return made
}
export function applyTracked(v: Vault, ops: Ops, from: From, say?: string): Change[] {
  let conflicts: Conflict[] = []
  const made = track(v, from, () => { conflicts = applyOps(v, ops, from) })
  ask(v, from, conflicts, ops.asks, say)
  return made
}
