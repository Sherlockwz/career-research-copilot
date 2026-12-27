// 用户资料的纯数据操作：取值、排序、合并、冲突检测
import type { Conflict, Doubt, Edit, Extraction, From, Group, GroupType, Kind, Vault } from './types.ts'
import { share } from './whole.ts'
import { closeness, packs, tokens } from './room.ts'
import { canonicalKey, CONCEPTS, examOf, QUALIFIED, isKnown, keyLabel, PAPER_NAMES, paperOf, TYPE_LABEL } from './concepts.ts'
import { hasCjk, type Lang } from './lang.ts'
import { likePerson, samePerson } from './person.ts'
import { norm, parseDate, placeOf, sameWord } from './text.ts'

export const uid = () => crypto.randomUUID().slice(0, 8)

export function newVault(name: string, kind: Kind = 'person'): Vault {
  const now = Date.now()
  return { id: uid(), name, kind, groups: [{ id: uid(), type: 'basic', fields: {} }], createdAt: now, updatedAt: now }
}

export const basicOf = (v: Vault): Record<string, string> => v.groups.find((g) => g.type === 'basic')?.fields ?? {}

const time = (g: Group) => {
  const f = g.fields
  const end = f.endDate ?? f.date ?? ''
  if (/至今|现在|present|now/i.test(end)) return 999912
  const d = parseDate(end) ?? parseDate(f.startDate ?? '')
  return d ? d.y * 100 + (d.m ?? 0) : 0
}

/** 某类经历，最近的在前；没有日期的保持原顺序 */
export const groupsOf = (v: Vault, type: GroupType): Group[] =>
  v.groups.filter((g) => g.type === type).sort((a, b) => time(b) - time(a))

const COMPOUND = /^(欧阳|司马|上官|诸葛|东方|皇甫|尉迟|公孙|慕容|令狐|长孙|宇文|司徒|夏侯|端木|百里|南宫|独孤)/

/** 某一份证件那一条 */
export const paper = (v: Vault, name: string): Group | undefined => v.groups.find((g) => g.type === 'document' && (paperOf(g.fields.title ?? '') ?? g.fields.title) === name)

function derive(v: Vault, key: string): string | undefined {
  if (v.kind === 'org') return undefined
  const b = basicOf(v)
  const name = b.name?.trim() ?? ''
  const cjk = /^[\u4e00-\u9fff·]+$/.test(name)
  switch (key) {
    case 'lastName':
      return cjk ? name.match(COMPOUND)?.[0] ?? name[0] : name.split(/\s+/).length > 1 ? name.split(/\s+/).at(-1) : undefined
    case 'firstName':
      return cjk ? name.slice((name.match(COMPOUND)?.[0] ?? name[0]).length) : name.split(/\s+/).length > 1 ? name.split(/\s+/).slice(0, -1).join(' ') : undefined
    case 'age': {
      const d = parseDate(b.birthday ?? '')
      if (!d?.m || !d.d) return undefined
      const now = new Date()
      const before = now.getMonth() + 1 < d.m || (now.getMonth() + 1 === d.m && now.getDate() < d.d)
      return String(now.getFullYear() - d.y - (before ? 1 : 0))
    }
    case 'province':
      return placeOf(b.address ?? '').province
    case 'city': {
      const r = placeOf(b.address ?? '')
      return /^(香港|澳门)/.test(r.province ?? '') ? r.province : r.city
    }
    case '区县':
      return placeOf(b.address ?? '').district
    case 'idNumber':
      return paper(v, '居民身份证')?.fields.number?.trim()
    case 'passport':
      return paper(v, '护照')?.fields.number?.trim()
    case 'idType':
      if (!resolveRef(v, 'basic.idNumber')) return ['居民身份证', '护照'].find((x) => paper(v, x))
      return /^\d{17}[\dXx]$/.test(resolveRef(v, 'basic.idNumber') ?? '') ? '居民身份证' : undefined
    case 'phoneCode':
      return /^(\+?86)?1\d{10}$/.test((b.phone ?? '').replace(/[\s-]/g, '')) ? '+86' : undefined
  }
}

/** 按引用取值：basic.email / education.0.school */
export function resolveRef(v: Vault, ref: string): string | undefined {
  const m = ref.match(/^(\w+)\.(?:(\d+)\.)?(.+)$/)
  if (!m) return undefined
  const [, type, idx, key] = m
  if (type === 'basic') {
    const g = v.groups.find((x) => x.type === 'basic')
    const k = g?.fields[key]?.trim() ? key : g?.aka?.[key] ?? key
    return g?.fields[k]?.trim() || derive(v, k)
  }
  const g = groupsOf(v, type as GroupType)[+(idx ?? 0)]
  return g?.fields[key]?.trim() || g?.alt?.[key]?.trim() || undefined
}

// ---- 同一条内容的两种语言：fields 是先有的那种，alt 是另一种，键写作「~school」 ----
export const readField = (g: Group, key: string) => (key[0] === '~' ? g.alt?.[key.slice(1)] : g.fields[key])?.trim() ?? ''
export function putField(g: Group, key: string, value: string | undefined): void {
  if (key[0] !== '~') { if (value) g.fields[key] = value; else delete g.fields[key]; return }
  const { [key.slice(1)]: _, ...rest } = g.alt ?? {}
  g.alt = value ? { ...g.alt, [key.slice(1)]: value } : rest
  if (!Object.keys(g.alt).length) delete g.alt
}
export const everyField = (g: Pick<Group, 'fields' | 'alt'>): [string, string][] => [...Object.entries(g.fields), ...Object.entries(g.alt ?? {}).map(([k, x]): [string, string] => [`~${k}`, x])].filter(([, x]) => x.trim())
export const fieldName = (g: Pick<Group, 'type' | 'names'>, key: string, value: string, kind?: Kind): string => (key[0] === '~' ? `${fieldName(g, key.slice(1), value, kind)}（${hasCjk(value) ? '中文' : '英文'}）` : g.names?.[key] ?? (isKnown(g.type, key, kind) ? keyLabel(g.type, key, kind) : key.replace(/([a-z])([A-Z])/g, '$1 $2')))
/** 改一项的标题。新名字说的是标准项、而那一项还空着，就直接并过去；否则只换显示的名字 */
export function renameField(v: Vault, g: Group, key: string, name: string): void {
  const k = key.replace(/^~/, '')
  const to = canonicalKey(g.type, name, v.kind)
  if (to !== k && isKnown(g.type, to, v.kind) && !readField(g, to) && !readField(g, `~${to}`)) return moveField(v, g, k, to)
  g.names = { ...g.names, [k]: name }
  if (!name || name === keyLabel(g.type, k, v.kind)) delete g.names[k]
}
function moveField(v: Vault, g: Group, from: string, to: string): void {
  for (const p of ['', '~']) {
    const [a, b] = [p + from, p + to]
    putField(g, b, readField(g, a) || undefined)
    putField(g, a, undefined)
    if (g.src?.[a]) { g.src[b] = g.src[a]; delete g.src[a] }
    if (g.parts?.[a]) { g.parts[b] = g.parts[a]; delete g.parts[a] }
    for (const c of v.changes ?? []) if (c.group === g.id && c.key === a) c.key = b
    for (const q of v.asks ?? []) if (q.fix?.group === g.id && q.fix.key === a) q.fix.key = b
  }
  if (g.names) delete g.names[from]
  g.aka = { ...g.aka, [from]: to }
}
/** 从网页存进来时没认出来的标题（Ethnic Group），现在认得的并到标准项里。返回有没有改动 */
export function tidyKeys(v: Vault): boolean {
  let done = [tidyPapers(v), tidyNumbers(v), askStrays(v)].some(Boolean)
  for (const g of v.groups) if (g.type === 'basic') for (const k of Object.keys(g.fields)) {
    if (isKnown(g.type, k, v.kind) || g.names?.[k]) continue
    const to = canonicalKey(g.type, k, v.kind)
    if (to === k) continue
    const cur = readField(g, to)
    if (cur && norm(cur) !== norm(g.fields[k]) && !sameWord(cur, g.fields[k])) continue
    if (cur) { delete g.fields[k]; g.aka = { ...g.aka, [k]: to } } else moveField(v, g, k, to)
    done = true
  }
  return done
}
const PAPER_KEYS = /^(issueDate|expiryDate|validFrom|validUntil|startDate|endDate|签发日期|有效期至?|到期日期?|失效日期|起始日期|截止日期)$/
/** 以前只写着「证件有效期」、没说是哪份证件的，改成一份证件一条；看不出是哪份的，问用户 */
function tidyPapers(v: Vault): boolean {
  let done = false
  for (const g of v.groups) {
    if (g.type !== 'other' || !/证件|身份证|护照|有效期/.test(g.section ?? '') || !Object.keys(g.fields).some((k) => PAPER_KEYS.test(k))) continue
    const name = paperOf([g.fields.title, g.section, ...(g.from ?? []).map((x) => x.name)].join(' '))
    g.type = 'document'
    delete g.section
    for (const [from, to] of [['validFrom', 'issueDate'], ['startDate', 'issueDate'], ['起始日期', 'issueDate'], ['签发日期', 'issueDate'], ['validUntil', 'expiryDate'], ['endDate', 'expiryDate'], ['有效期', 'expiryDate'], ['有效期至', 'expiryDate'], ['到期日', 'expiryDate'], ['到期日期', 'expiryDate'], ['失效日期', 'expiryDate'], ['截止日期', 'expiryDate']]) if (g.fields[from]?.trim() && !g.fields[to]) moveField(v, g, from, to)
    if (name) g.fields.title = name
    else delete g.fields.title
    done = true
  }
  if (done) askPapers(v)
  return done
}
/** 身份证号、护照号归到那一份证件下面 */
const NUMBERS = { idNumber: '居民身份证', passport: '护照' } as const
function tidyNumbers(v: Vault): boolean {
  if (v.kind === 'org') return false
  let done = false
  const b = v.groups.find((g) => g.type === 'basic')
  for (const [k, name] of Object.entries(NUMBERS)) {
    const x = b?.fields[k]?.trim()
    // 还等着用户确认的先不动
    if (!b || !x || v.changes?.some((c) => c.group === b.id && c.key === k) || v.asks?.some((a) => a.fix?.group === b.id && a.fix.key === k)) continue
    let g = paper(v, name)
    if (g?.fields.number && norm(g.fields.number) !== norm(x)) continue
    if (!g) v.groups.push((g = { id: uid(), type: 'document', fields: { title: name }, from: b.src?.[k] ? [b.src[k]] : b.from }))
    g.fields.number = x
    if (b.src?.[k]) { g.src = { ...g.src, number: b.src[k] }; delete b.src[k] }
    delete b.fields[k]
    done = true
  }
  // 证件类型由有哪些证件得出，不单独存
  if (b?.fields.idType && paper(v, paperOf(b.fields.idType) ?? '')) { delete b.fields.idType; done = true }
  return done
}
/** 以前从网页存进来、放错在基本信息里的单位、考试等：问用户该归到哪一条 */
const ENTRY_WORD = /机构|单位|公司|雇主|职位|岗位|学校|院校|专业|学位|考试|成绩|分数|项目|奖项|奖学金|证书|论文|期刊|organi[sz]ation|employer|company|position|school|universit|institution|major|degree|\btest\b|\bexam|score|project|award|certificat|publication/i
const STRAY: [GroupType, RegExp][] = [['exam', /考试|成绩|分数|\btest\b|\bexam|score/i], ['education', /学校|院校|专业|学位|school|universit|major|degree/i], ['award', /奖/], ['certificate', /证书|certificat/i], ['publication', /论文|期刊|publication/i], ['project', /项目|project/i], ['work', /./]]
function askStrays(v: Vault): boolean {
  const g = v.groups.find((x) => x.type === 'basic')
  if (!g || v.kind === 'org') return false
  let done = false
  for (const [k, x] of Object.entries(g.fields)) {
    const name = g.names?.[k] ?? k
    if (!x.trim() || g.src?.[k]?.kind !== 'page' || isKnown('basic', k, v.kind) || !ENTRY_WORD.test(`${name} ${k}`) || QUALIFIED.test(name) || /[?？]|是否|期望|意向/.test(`${name} ${k}`) || g.kept?.includes(k) || v.asks?.some((a) => a.move?.key === k)) continue
    const type = STRAY.find(([, re]) => re.test(`${name} ${k}`))![0]
    const near = groupsOf(v, type).concat(type === 'work' ? groupsOf(v, 'internship') : []).slice(0, 4)
    v.asks = [...(v.asks ?? []), { id: uid(), from: g.src[k], at: Date.now(), q: `「${name}：${x.slice(0, 60)}」放在基本信息里，看不出是哪一段的。归到哪里？`,
      options: [...near.map((y) => groupTitle(y).slice(0, 60)), `新的一条${TYPE_LABEL[type]}`, '就放在基本信息', '删掉'], move: { key: k, to: [...near.map((y) => y.id), `new:${type}`, 'keep', 'del'] } }]
    done = true
  }
  return done
}
/** 把放错的一项挪到用户指定的地方 */
export function moveStray(v: Vault, key: string, to: string): void {
  const b = v.groups.find((g) => g.type === 'basic')
  const x = b?.fields[key]
  if (!b || !x) return
  if (to === 'keep') { b.kept = [...(b.kept ?? []), key]; return }
  let g = v.groups.find((y) => y.id === to)
  if (to.startsWith('new:')) v.groups.push((g = { id: uid(), type: to.slice(4) as GroupType, fields: {}, ...(b.src?.[key] ? { from: [b.src[key]] } : {}) }))
  if (g) {
    const k = canonicalKey(g.type, b.names?.[key] ?? key, v.kind)
    // 那一条已经有这一项了，不覆盖，两个都留
    const at = g.fields[k]?.trim() && norm(g.fields[k]) !== norm(x) ? `${b.names?.[key] ?? key}（网页）` : k
    g.fields[at] = x
    if (b.src?.[key]) g.src = { ...g.src, [at]: b.src[key] }
  } else if (to !== 'del') return
  delete b.fields[key]
  if (b.src) delete b.src[key]
  if (b.names) delete b.names[key]
}
/** 不知道是哪一份证件的，问一句 */
export function askPapers(v: Vault): void {
  for (const g of v.groups) {
    if (g.type !== 'document' || g.fields.title?.trim() || v.asks?.some((a) => a.name === g.id)) continue
    const what = everyField(g).map(([k, x]) => `${fieldName(g, k, x)} ${x}`).join('，')
    if (what) v.asks = [...(v.asks ?? []), { id: uid(), from: g.from?.[0] ?? { kind: 'say', name: '你', at: 0 }, at: Date.now(), q: `「${what.slice(0, 80)}」是哪一份证件的？`, options: PAPER_NAMES, name: g.id }]
  }
}
/** 网页上的「护照有效期至」该存到哪份证件的哪一项 */
function paperSpot(label: string): { title: string; key: string } | null {
  const title = paperOf(label)
  const k = title && CONCEPTS.find((x) => x.type === 'document' && /Date$|^issuer$/.test(x.key) && x.re.test(label.toLowerCase()))
  return title && k ? { title, key: k.key } : null
}
/** 标题太长或者是外文、还没有短名字的 */
export const longKeys = (v: Vault): string[] => [...new Set(v.groups.flatMap((g) => Object.entries(g.fields).flatMap(([k, x]) => (g.type !== 'qa' && x.trim() && !isKnown(g.type, k, v.kind) && !g.names?.[k] && (k.length > 10 || !hasCjk(k)) ? [k] : []))))]
/** 这句话是不是这种语言。没有文字的（数字、日期）两种都算 */
const speaks = (s: string, lang: Lang) => (lang === 'zh' ? hasCjk(s) || !/[a-z]{3}/i.test(s) : !hasCjk(s))
/** 资料里现成的、这种语言的写法；没有就要翻译 */
export function variant(v: Vault, ref: string, lang: Lang): string | undefined {
  const m = ref.match(/^(\w+)\.(?:(\d+)\.)?(.+)$/)
  if (!m) return undefined
  const g = m[1] === 'basic' ? v.groups.find((x) => x.type === 'basic') : groupsOf(v, m[1] as GroupType)[+(m[2] ?? 0)]
  return [resolveRef(v, ref), g?.alt?.[m[3]]?.trim()].find((x): x is string => !!x && speaks(x, lang))
}

/** 按引用写回，用于「把我改过的值存进用户资料」 */
export function writeRef(v: Vault, ref: string, value: string): void {
  const m = ref.match(/^(\w+)\.(?:(\d+)\.)?(.+)$/)
  if (!m) return
  const g = m[1] === 'basic' ? ensureBasic(v) : groupsOf(v, m[1] as GroupType)[+(m[2] ?? 0)]
  if (g) g.fields[g.aka?.[m[3]] ?? m[3]] = value
}

export function ensureBasic(v: Vault): Group {
  let g = v.groups.find((x) => x.type === 'basic')
  if (!g) v.groups.unshift((g = { id: uid(), type: 'basic', fields: {} }))
  return g
}

/** 写入一批用户改过的值，返回每条对应的引用 */
/** 记下引用说的是哪一条：条目按时间排，补上日期、加了新的之后「第几条」会变 */
export function pin(v: Vault, ref?: string): { ref?: string; gid?: string } {
  const m = ref?.match(/^(\w+)\.(\d+)\./)
  const g = m && groupsOf(v, m[1] as GroupType)[+m[2]]
  return { ref, ...(g ? { gid: g.id } : {}) }
}
const entryOf = (e: Pick<Edit, 'ref' | 'gid'>) => e.gid ?? e.ref?.match(/^((?:paper|test)\.[^.]+)\./)?.[1]
/** 是不是同一个框里、同一条上的改动。同一张表先后填两段经历的，各记各的 */
export function sameEdit(a: Edit, b: Edit): boolean {
  const [x, y] = [entryOf(a), entryOf(b)]
  return a.sig === b.sig && a.host === b.host && a.vaultId === b.vaultId && (!x || !y || x === y)
}
/** 按记下的那一条重新算出现在是第几条；那一条已经删掉的，存成新的一条 */
export const pinned = <T extends { ref?: string; gid?: string }>(v: Vault, es: T[]): T[] => es.map((e) => {
  const m = e.gid && e.ref?.match(/^(\w+)\.\d+\.(.+)$/)
  if (!m) return e
  const i = groupsOf(v, m[1] as GroupType).findIndex((g) => g.id === e.gid)
  return { ...e, ref: `${m[1]}.${i < 0 ? 90 : i}.${m[2]}` }
})

export function applyEdits(v: Vault, edits: Edit[]): string[] {
  // 先固定「第几条经历」指的是哪一条：写入日期会改变排序
  const slots = new Map<string, Group>()
  const slot = (type: GroupType, i: number): Group => {
    const k = `${type}.${i}`
    let g = slots.get(k)
    if (!g) {
      v.groups.push((g = { id: uid(), type, fields: {} }))
      slots.set(k, g)
    }
    return g
  }
  for (const type of new Set(v.groups.map((g) => g.type))) groupsOf(v, type).forEach((g, i) => slots.set(`${type}.${i}`, g))

  const write = (g: Group, key: string, value: string, host: string) => {
    const was = g.fields[key]?.trim()
    g.fields[key] = value
    if (was !== value.trim()) g.src = { ...g.src, [key]: byHand(was ? originOf(g, key) : [], { kind: 'page', name: host, at: Date.now() }) }
  }
  // 写入日期后顺序可能变了，返回的引用按改完之后的顺序算
  const made: (() => string)[] = []
  const at = (g: Group, key: string) => made.push(() => `${g.type}.${groupsOf(v, g.type).indexOf(g)}.${key}`)
  for (const e of edits) {
    // 证件的有效期、签发日期存到那一份证件下面
    // 考试的日期、编号存到那一场考试下面
    const test = e.ref?.match(/^test\.([^.]+)\.(.+)$/)
    if (test) {
      let g = groupsOf(v, 'exam').find((x) => examOf(x.fields.title ?? '') === test[1])
      if (!g) v.groups.push((g = { id: uid(), type: 'exam', fields: { title: test[1] }, from: [{ kind: 'page', name: e.host, at: Date.now() }] }))
      write(g, test[2], e.value, e.host)
      at(g, test[2])
      continue
    }
    const to = e.ref?.match(/^paper\.([^.]+)\.(.+)$/)
    const num = e.ref?.match(/^basic\.(idNumber|passport)$/)?.[1] ?? (!e.ref && !e.long && v.kind !== 'org' ? canonicalKey('basic', e.label) : '')
    const spot = to ? { title: to[1], key: to[2] } : v.kind === 'org' ? null : (!e.ref && !e.long && paperSpot(e.label)) || (num in NUMBERS ? { title: NUMBERS[num as keyof typeof NUMBERS], key: 'number' } : null)
    if (spot) {
      let g = paper(v, spot.title)
      if (!g) v.groups.push((g = { id: uid(), type: 'document', fields: { title: spot.title }, from: [{ kind: 'page', name: e.host, at: Date.now() }] }))
      write(g, spot.key, e.value, e.host)
      at(g, spot.key)
      continue
    }
    const m = e.ref?.match(/^(\w+)\.(\d+)\.(.+)$/)
    if (m) {
      const g = slot(m[1] as GroupType, +m[2])
      write(g, m[3], e.value, e.host)
      at(g, m[3])
      continue
    }
    if (e.ref) {
      if (e.ref.startsWith('basic.')) write(ensureBasic(v), e.ref.slice(6), e.value, e.host)
      else writeRef(v, e.ref, e.value)
      made.push(() => e.ref!)
      continue
    }
    if (e.long) {
      const same = v.groups.find((g) => g.type === 'qa' && norm(g.fields.question ?? '') === norm(e.label))
      const g: Group = same ?? { id: uid(), type: 'qa', fields: { question: e.label }, from: [{ kind: 'page', name: e.host, at: Date.now() }] }
      g.fields.answer = e.value
      if (!same) v.groups.push(g)
      at(g, 'answer')
      continue
    }
    const key = ensureBasic(v).aka?.[e.label.trim()] ?? canonicalKey('basic', e.label, v.kind)
    write(ensureBasic(v), key, e.value, e.host)
    made.push(() => `basic.${key}`)
  }
  return made.map((f) => f())
}

/** 这个字段的内容从哪里来 */
export const originOf = (g: Group, key?: string): From[] =>
  (key && g.src?.[key] ? [g.src[key].kind === 'say' ? { was: [], ...g.src[key] } : g.src[key]] : g.from ?? (g.source ? [{ kind: 'doc', name: g.source, at: 0 }] : []))
/** 用户手动改了一项：记下改的日期，原来从哪里来的也留着 */
export function byHand(prior: From[], from: From): From {
  const was = prior.flatMap((f) => (f.kind === 'say' ? f.was ?? [] : [...(f.was ?? []), { ...f, was: undefined }])).map(({ was: _, ...f }) => f)
  return { ...from, was: was.filter((f, i) => was.findIndex((x) => x.kind === f.kind && (x.id ?? x.name) === (f.id ?? f.name)) === i) }
}
/** 用户自己在资料页改的一个字段 */
export function setField(g: Group, key: string, value: string): void {
  if (!value) { putField(g, key, undefined); if (g.src) delete g.src[key]; if (g.parts) delete g.parts[key]; return }
  const was = readField(g, key)
  const you: From = { kind: 'say', name: '你', at: Date.now(), was: [] }
  const prior = originOf(g, key)
  const lines = Object.values(g.parts?.[key] ?? {}).flat()
  putField(g, key, value)
  // 一项一项的内容只把新加的那几项记成自己写的
  if (LIST.test(key) && was) itemize(g, key, was, prior, you)
  else {
    g.src = { ...g.src, [key]: byHand(was ? (lines.length ? lines : prior) : [], you) }
    if (g.parts) delete g.parts[key]
  }
}

/** 一项一项列出来的内容：技能、课程、爱好 */
export const LIST = /^~?(items|courses|hobbies)$/
export const itemsOf = (s: string) => s.split(/[,，、;；\n]/).map((x) => x.trim()).filter(Boolean)
export const itemKey = (s: string) => norm(s) || s
/** 原有的每一项记下原来的来源，新出现的记成 from */
export function itemize(g: Group, key: string, was: string, prior: From[], from: From): void {
  const now: Record<string, From[]> = { ...g.parts?.[key] }
  const had = new Set(itemsOf(was).map(itemKey))
  for (const x of itemsOf(readField(g, key)).map(itemKey)) now[x] ??= had.has(x) ? prior : [from]
  g.parts = { ...g.parts, [key]: now }
}

export const vaultSize = (v: Vault) => v.groups.reduce((n, g) => n + everyField(g).length, 0)

/** 给模型看的紧凑文本。长文本默认截断，只有需要撰写长答案时才给全 */
/** lang：有这种语言的版本时只给这一种；both：两种语言都给，键前面带 ~ 的是另一种 */
type Shown = { skip?: (ref: string) => boolean; lang?: Lang; both?: boolean }
export const vaultContext = (v: Vault, full: boolean, how: Shown = {}): string => vaultLines(v, full, how).join('\n')
/** 一条资料一行 */
export function vaultLines(v: Vault, full: boolean, { skip = () => false, lang, both }: Shown = {}): string[] {
  const lines: string[] = []
  const cut = full ? Infinity : 48
  const types = [...new Set(v.groups.map((g) => g.type))]
  for (const type of types) {
    const gs = type === 'basic' ? [ensureBasic(v)] : groupsOf(v, type)
    gs.forEach((g, i) => {
      const pre = type === 'basic' ? 'basic' : `${type}.${i}`
      const kv = (both ? everyField(g) : Object.entries({ ...g.alt, ...g.fields }))
        .filter(([k, val]) => val.trim() && !skip(`${pre}.${k}`))
        .map(([k, val]): [string, string] => [k, (lang && variant(v, `${pre}.${k}`, lang)) || val])
        .map(([k, val]) => `${k}=${val.trim().replace(/\s*\n\s*/g, '；').slice(0, cut)}`)
      if (kv.length) lines.push(`[${pre}] ${kv.join(' | ')}`)
    })
  }
  return lines
}
/** 资料太多时，和 about 有关的写全，其余的只列名称 */
export function vaultBrief(v: Vault, room: number, about: string, how: Shown = {}): string {
  const lines = vaultLines(v, true, how)
  if (tokens(lines.join('\n')) <= room) return lines.join('\n')
  const near = closeness(lines, about)
  const short = lines.map((l) => {
    const [, type, i] = l.match(/^\[(\w+)(?:\.(\d+))?\]/) ?? []
    return i === undefined ? '' : `[${type}.${i}] ${groupTitle(groupsOf(v, type as GroupType)[+i]).slice(0, 60)}（没有写全）`
  })
  const on = new Set<number>()
  let left = room - tokens(short.join('\n'))
  for (const i of lines.map((_, i) => i).sort((a, b) => +(b === 0) - +(a === 0) || near[b] - near[a])) {
    const size = tokens(lines[i]) - tokens(short[i])
    if (size > left) continue
    left -= size
    on.add(i)
  }
  return lines.map((l, i) => (on.has(i) ? l : short[i] || packs([l], Math.max(200, left))[0].join('\n'))).filter(Boolean).join('\n')
}

// ---- 解析结果合并 ----
const IDENTITY: Partial<Record<GroupType, string[]>> = {
  education: ['school'], work: ['organization'], internship: ['organization'], project: ['title'], research: ['title'], document: ['title'],
  award: ['title'], certificate: ['title'], publication: ['title'], exam: ['title'], language: ['language'], family: ['name'], qa: ['question'], other: ['title'],
}
const SECOND: Partial<Record<GroupType, string[]>> = {
  education: ['degree', 'major'], work: ['role', 'startDate'], internship: ['role', 'startDate'], award: ['level', 'date'], exam: ['date'],
}

const alike = (a?: string, b?: string) => {
  const x = norm(a ?? '')
  const y = norm(b ?? '')
  return !!x && !!y && (x === y || (Math.min(x.length, y.length) >= 4 && (x.includes(y) || y.includes(x))))
}
const compatible = (key: string, a?: string, b?: string) => {
  if (!a?.trim() || !b?.trim()) return true
  if (/date/i.test(key)) {
    const x = parseDate(a), y = parseDate(b)
    return !!x && !!y ? x.y === y.y && (!x.m || !y.m || x.m === y.m) : a === b
  }
  return alike(a, b) || norm(a) === norm(b) || sameWord(a, b)
}

function sameEntry(type: GroupType, a: Record<string, string>, b: Record<string, string>) {
  const ids = IDENTITY[type]
  if (!ids) return false
  return ids.every((k) => alike(a[k], b[k])) && (SECOND[type] ?? []).every((k) => compatible(k, a[k], b[k]))
}

/** 两句话是不是可能互为翻译：一句中文一句外文，而且不是账号、网址、号码这类 */
const LOCAL = /^(wechat|qq|github|linkedin|homepage|email|phone|idNumber|passport|link|gpa|postcode|creditCode)$/
const crossed = (key: string, a: string, b: string) => !LOCAL.test(key) && hasCjk(a) !== hasCjk(b) && [a, b].every((x) => hasCjk(x) || /[a-z]{2}/i.test(x))
/** 另一种语言写的同一条：名称对不上，但时间对得上 */
function twin(type: GroupType, g: Group, b: Record<string, string>): boolean {
  const id = IDENTITY[type]?.[0]
  if (!id || type === 'qa') return false
  const [x, y] = [g.fields[id], b[id]]
  if (!x || !y || !crossed(id, x, y)) return false
  if (g.alt?.[id]) return alike(g.alt[id], y)
  if (type === 'language') return sameWord(x, y)
  const dates = ['startDate', 'endDate', 'date'].filter((k) => g.fields[k]?.trim() && b[k]?.trim())
  const exact = (k: string) => { const [p, q] = [parseDate(g.fields[k]), parseDate(b[k])]; return !!p?.m && p.y === q?.y && p.m === q.m }
  return dates.some(exact) && dates.every((k) => compatible(k, g.fields[k], b[k])) && (type !== 'education' || !b.degree || !g.fields.degree || hasCjk(g.fields.degree) !== hasCjk(b.degree) || compatible('degree', g.fields.degree, b.degree))
}

/** 资料主人的姓名，和用户名（给自己看的）分开 */
export const owner = (v: Vault): { name: string; nameEn: string } => {
  const b = basicOf(v)
  return { name: b.name?.trim() ?? '', nameEn: b.nameEn?.trim() || v.nameEn || '' }
}

export function freeName(name: string, taken: string[]): string {
  let to = name
  for (let i = 2; taken.includes(to); i++) to = `${name} ${i}`
  return to
}
/** 新用户用第一份资料里的姓名起名，重名时加编号；之后用户随便改 */
export function identify(v: Vault, name: string | undefined, kind: Kind, taken: string[] = []): void {
  if (!vaultSize(v)) v.kind = kind
  if (!v.unnamed || !name) return
  v.name = freeName(name, taken)
  v.kind = kind
  delete v.unnamed
}

/** 模型的提问：没有问题文字的丢掉 */
function toDoubts(raw: unknown): Doubt[] {
  return (Array.isArray(raw) ? raw : []).flatMap((x): Doubt[] => {
    const q = typeof x === 'string' ? x : String(x?.q ?? '')
    if (!q.trim()) return []
    return [{ q: q.trim().slice(0, 200), options: (Array.isArray(x?.options) ? x.options : []).map(String).filter((o: string) => o.trim()).slice(0, 6), ...(x?.multi === true ? { multi: true } : {}), ...(x?.about ? { about: String(x.about).slice(0, 300) } : {}) }]
  }).slice(0, 5)
}

/** 模型根据用户的一句话给出的改动 */
export interface Ops { set: [string, string][]; add: Extraction['groups']; remove: string[]; search: string[]; /** 要看的文件编号 */ files: number[]; reply: string; /** 是在问资料，不是要改 */ question?: boolean; kind?: Kind; nameEn: string; asks: Doubt[] }
export function toOps(raw: any): Ops {
  const ex = toExtraction({ entries: raw?.add })
  const str = (x: unknown) => (typeof x === 'string' || typeof x === 'number' ? String(x).trim() : '')
  return {
    set: Object.entries(raw?.set ?? {}).map(([k, x]): [string, string] => [k.replace(/^@/, ''), str(x)]).filter(([k, x]) => k.includes('.') && x),
    add: ex.groups, remove: (Array.isArray(raw?.remove) ? raw.remove : []).map((x: unknown) => str(x).replace(/^@/, '')).filter(Boolean),
    search: (Array.isArray(raw?.search) ? raw.search : []).map(str).filter(Boolean).slice(0, 4), files: (Array.isArray(raw?.files) ? raw.files : []).map(Number).filter((n: number) => n > 0), reply: str(raw?.reply), ...(raw?.question === true ? { question: true } : {}),
    kind: raw?.kind === 'org' ? 'org' : raw?.kind === 'person' ? 'person' : undefined, nameEn: str(raw?.nameEn), asks: toDoubts(raw?.ask),
  }
}

/** 执行改动，返回和现有资料对不上的地方。引用先全部定位再修改，避免编号错位 */
export function applyOps(v: Vault, ops: Ops, from: From): Conflict[] {
  if (ops.kind && (v.unnamed || !vaultSize(v))) v.kind = ops.kind
  const at = (ref: string) => {
    const m = ref.match(/^(\w+)(?:\.(\d+))?(?:\.(.+))?$/)
    if (!m) return null
    const type = m[1] as GroupType
    return { type, g: type === 'basic' ? ensureBasic(v) : groupsOf(v, type)[+(m[2] ?? 0)], key: m[3] ?? '' }
  }
  const sets = ops.set.map(([ref, value]) => ({ t: at(ref), value }))
  const gone = ops.remove.map(at)
  const canon = (t: { type: GroupType; key: string }) => (t.key[0] === '~' ? `~${canonicalKey(t.type, t.key.slice(1), v.kind)}` : canonicalKey(t.type, t.key, v.kind))
  for (const { t, value } of sets) if (t?.g && t.key) putField(t.g, canon(t), value)
  for (const t of gone) {
    if (!t?.g) continue
    if (t.key) putField(t.g, canon(t), undefined)
    else if (t.type !== 'basic') v.groups = v.groups.filter((g) => g !== t.g)
  }
  return mergeExtraction(v, { kind: v.kind, category: '', title: '', titleEn: '', nameEn: ops.nameEn, groups: ops.add }, from)
}

/** 解析出的姓名与用户资料不同：多半传错了人的文件 */
export function nameMismatch(v: Vault, ex: Extraction): string | null {
  const theirs = ex.groups.find((g) => g.type === 'basic')?.fields
  const name = theirs?.name || theirs?.nameEn
  if (!name) return null
  return samePerson(whose(v), [theirs!.name, theirs!.nameEn, ex.nameEn]) === false ? name : null
}
/** 这份资料是谁的：资料里的姓名；还没有姓名时，用户名看着像人名也算 */
export function whose(v: Vault): string[] {
  const { name, nameEn } = owner(v)
  if (name || nameEn) return [name, nameEn].filter(Boolean)
  return !v.unnamed && v.kind === 'person' && likePerson(v.name) ? [v.name] : []
}

/** 就地合并：只补空缺、不覆盖已有值；对不上的以冲突形式返回，由用户决定 */
export function mergeExtraction(v: Vault, ex: Extraction, from: From): Conflict[] {
  const conflicts: Conflict[] = []
  const credit = (g: Group) => { g.from = [from, ...(g.from ?? []).filter((x) => x.kind !== from.kind || (x.id ?? x.name) !== (from.id ?? from.name))].slice(0, 5) }
  const loose: Extraction['groups'] = []
  const groups = ex.groups.map((g) => {
    // 证件号码归到那一份证件
    if (g.type === 'basic' && v.kind !== 'org' && ex.kind !== 'org') {
      const fields = { ...g.fields }
      for (const [k, title] of Object.entries(NUMBERS)) {
        if (!fields[k]?.trim()) continue
        loose.push({ type: 'document', fields: { title, number: fields[k] } })
        delete fields[k]
      }
      if (fields.idType && paperOf(fields.idType)) delete fields.idType
      return { ...g, fields }
    }
    if (g.type !== 'document') return g
    // 身份证、护照的名称统一写法；没写是哪份的，看文件名和同一份文件里还有什么号码
    const b = ex.groups.find((x) => x.type === 'basic')?.fields ?? {}
    const title = paperOf(g.fields.title ?? '') ?? (g.fields.title?.trim() || paperOf(`${ex.title} ${from.name}`) || (b.idNumber && !b.passport ? '居民身份证' : b.passport && !b.idNumber ? '护照' : ''))
    return { ...g, fields: { ...g.fields, title } }
  }).concat(loose)
  if (ex.nameEn && !owner(v).nameEn && !groups.some((g) => g.type === 'basic' && (g.fields.nameEn || g.fields.英文名))) groups.push({ type: 'basic', fields: { nameEn: ex.nameEn } })
  // 一整份都没有中文的，列表类内容（技能）存成另一种语言的版本
  const all = groups.flatMap((g) => Object.values(g.fields))
  const latin = all.filter((x) => /[a-z]{3}/i.test(x)).length >= 3 && !all.some(hasCjk)
  const used = new Set<Group>()
  for (const g of groups) {
    const fields: Record<string, string> = {}
    for (const [k, val] of Object.entries(g.fields)) if (val.trim()) fields[canonicalKey(g.type, k, v.kind)] ??= val.trim()
    if (!Object.keys(fields).length) continue
    const same = v.groups.filter((x) => x.type === g.type)
    const hit = g.type === 'basic' ? ensureBasic(v) : g.type === 'skill' ? same[0]
      : same.find((x) => sameEntry(g.type, x.fields, fields) || (!!x.alt && sameEntry(g.type, { ...x.fields, ...x.alt }, fields)))
        ?? same.find((x) => x.id === g.same && !used.has(x))
        ?? ((ts) => (ts.length === 1 ? ts[0] : undefined))(same.filter((x) => !used.has(x) && twin(g.type, x, fields)))
    if (!hit) {
      const made: Group = { id: uid(), type: g.type, ...(g.section ? { section: g.section } : {}), fields, from: [from] }
      v.groups.push(made)
      used.add(made)
      continue
    }
    used.add(hit)
    const words = (x: Record<string, string>) => hasCjk(Object.values(x).join(''))
    // 整条都是另一种语言时，缺的内容也放到另一种语言那边
    const across = g.type !== 'basic' && Object.keys(hit.fields).length > 0 && words(hit.fields) !== words(fields)
    for (const [k, val] of Object.entries(fields)) {
      const main = readField(hit, k)
      if (k === 'name' && g.type === 'basic' && main && crossed(k, main, val)) {
        // 姓名的另一种写法就是英文名
        if (hasCjk(val)) { hit.fields.name = val; hit.fields.nameEn ??= main; credit(hit) } else if (!hit.fields.nameEn) { hit.fields.nameEn = val; credit(hit) }
        continue
      }
      const other = LIST.test(k) ? (hit.type === 'skill' ? latin && hasCjk(main) : !!main && crossed(k, main, val))
        : main ? crossed(k, main, val) : across && !LOCAL.test(k) && (hasCjk(val) || /[a-z]{3}/i.test(val))
      // 「本科」和「Bachelor」这样程序就能对上的，不用另存一份
      if (other && main && sameWord(main, val)) continue
      const key = other ? `~${k}` : k
      const cur = readField(hit, key)
      if (!cur) { putField(hit, key, val); credit(hit) }
      // 以前存的是概括过的，这次读到了更完整的原文；用户自己写的不动
      else if (/^~?description$/.test(key) && norm(val).length > norm(cur).length * 1.1 && share(cur, val) >= 0.7 && !originOf(hit, key).some((x) => x.kind === 'say')) { putField(hit, key, val); hit.src = { ...hit.src, [key]: from }; credit(hit) }
      else if (LIST.test(k)) {
        const had = itemsOf(cur)
        const have = new Set(had.map(itemKey))
        const add = itemsOf(val).filter((s) => !have.has(itemKey(s)))
        const prior = originOf(hit, key)
        if (add.length) { putField(hit, key, [...had, ...add].join('、')); credit(hit) }
        itemize(hit, key, cur, prior, from)
        // 两处都提到的，两个来源都记上
        const parts = hit.parts![key]
        for (const x of itemsOf(val).map(itemKey)) if (parts[x] && !parts[x].some((y) => (y.id ?? y.name) === (from.id ?? from.name))) parts[x] = [...parts[x], from].slice(-4)
      } else if (g.type === 'basic' ? !alike(cur, val) && !sameWord(cur, val) && !(k === 'birthday' && compatible('date', cur, val)) : !compatible(k, cur, val)) {
        conflicts.push({ group: hit.id, key, current: cur, incoming: val })
      }
    }
  }
  return conflicts
}

const TYPES = new Set(Object.keys(TYPE_LABEL))

/** 校验模型返回的解析结果，丢弃不合规的部分 */
export function toExtraction(raw: unknown): Extraction {
  const r = (raw ?? {}) as Record<string, unknown>
  const str = (x: unknown): string =>
    Array.isArray(x) ? x.map(str).filter(Boolean).join('\n') : typeof x === 'string' ? x.trim() : typeof x === 'number' ? String(x) : ''
  const clean = (o: unknown) =>
    Object.fromEntries(
      Object.entries((o && typeof o === 'object' && !Array.isArray(o) ? o : {}) as object)
        .map(([k, x]) => [k, k === 'items' && Array.isArray(x) ? x.map(str).join('、') : str(x)] as const)
        .filter(([, x]) => x),
    )
  const kind: Kind = r.kind === 'org' ? 'org' : 'person'
  const groups: Extraction['groups'] = []
  const basic = clean(r.basic)
  if (Object.keys(basic).length) groups.push({ type: 'basic', fields: basic })
  for (const e of Array.isArray(r.entries) ? r.entries : []) {
    if (!e || typeof e !== 'object') continue
    const { type, section, same, ...rest } = e as Record<string, unknown>
    const fields = clean(rest)
    const t = (TYPES.has(type as string) && type !== 'basic' ? type : 'other') as GroupType
    if (Object.keys(fields).length) groups.push({ type: t, ...(t === 'other' && str(section) ? { section: str(section).slice(0, 16) } : {}), ...(str(same) ? { same: str(same) } : {}), fields })
  }
  return { kind, category: str(r.category) || '其他', title: str(r.title).slice(0, 40), titleEn: str(r.titleEn).slice(0, 60), nameEn: str(r.nameEn).slice(0, 60), groups, asks: toDoubts(r.ask) }
}

/** 这一条自己的名称；没有就返回空 */
export const ownTitle = (g: Pick<Group, 'fields'>) => {
  const f = g.fields
  const main = f.school || f.organization || f.title || f.language || f.question || f.name || f.items || ''
  const sub = f.major || f.role || f.level || f.relation || f.score || ''
  return [main, sub].filter(Boolean).join(' · ')
}
export const groupTitle = (g: Group): string => {
  const any = everyField(g).filter(([k]) => !/date$/i.test(k)).map(([, x]) => x).find((x) => x.length <= 40)
  return ownTitle(g) || any || g.section || TYPE_LABEL[g.type]
}

/** 分区标题：用户改过的优先 */
export const sectionTitle = (v: Vault, g: Pick<Group, 'type' | 'section'>) =>
  g.type === 'other' && g.section ? g.section : v.titles?.[g.type] || (g.type === 'basic' ? '基本信息' : TYPE_LABEL[g.type])
export function renameSection(v: Vault, g: Pick<Group, 'type' | 'section'>, name: string): void {
  if (g.type === 'other') { for (const x of v.groups) if (x.type === 'other' && x.section === g.section) x.section = name || undefined }
  else v.titles = { ...v.titles, [g.type]: name || undefined }
}
