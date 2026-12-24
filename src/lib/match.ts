// 本地匹配：不花 token，先把能确定的字段都解决掉；剩下的才交给模型。
import type { Adder, Choice, FillPlan, Group, GroupType, PageField, Vault } from './types.ts'
import { canonicalKey, conceptsFor, keyLabel, paperOf, QUALIFIED, QUALIFIED_ORG, sectionType, TYPE_LABEL, type Concept } from './concepts.ts'
import { fieldLang, hasCjk, needsZh, pageLang, toChinese, toEnglish, unread, type Lang } from './lang.ts'
import { datePart, formatDate, matchOption, norm, placeOf, provinceNames, provinceOf, regions } from './text.ts'
import { basicOf, fieldName, groupsOf, resolveRef, variant } from './vault.ts'

export interface MemoryItem { ref: string; at: number; by: 'user' | 'ai'; rev?: string; /** 用户在这个框里亲手写的是哪种语言，和页面的语言不同时才记 */ lang?: Lang }
export type SiteMemory = Record<string, MemoryItem>

export interface MatchResult {
  plans: FillPlan[]
  /** 本地判断不了，值得问模型 */
  unresolved: PageField[]
  /** 认得这个字段，但用户资料里没有对应内容 */
  missing: { field: PageField; what: string; ref?: string; /** 模型已经看过，资料没变就不再问 */ asked?: boolean; /** 不够好、但可以让用户决定要不要用的内容 */ maybe?: string }[]
  /** 资料里有，但要先翻译成页面的语言 */
  foreign: { field: PageField; ref: string; value: string }[]
  /** 能添加多段的区块：现在有几段、资料里还有几段可填 */
  entries: Map<GroupType, { have: number; want: number }>
  /** 每一类里还没填到页面上的是哪几条 */
  rest: Map<GroupType, string[]>
  /** 有几种可能，要用户选的 */
  unsure: { field: PageField; choices: Choice[]; note: string }[]
  /** 认得的字段叫什么（中文） */
  names: Map<string, string>
  /** 这个字段在第几段经历里 */
  block: Map<string, number>
  /** 用户在这个字段里写的，该存到哪一条的哪一项 */
  home: Map<string, string>
}
/** 用户指定要填的几条。alone 为整页（或弹窗）只填这一条 */
export interface Chosen { type: GroupType; ids: string[]; alone?: boolean }

const words = (s: string) => s.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_\-.[\]]+/g, ' ').toLowerCase().trim()

/** 带上归属的标签：「紧急联系人」区块里的「姓名」→「紧急联系人姓名」，存取时都不会与本人信息混淆 */
export function fullLabel(f: PageField): string {
  const label = f.label || f.placeholder || f.name
  const sect = sectionType(f.section)
  if (QUALIFIED.test(label)) return label
  if (QUALIFIED.test(f.section)) return f.section + label
  return sect && sect !== 'basic' ? TYPE_LABEL[sect] + label : label
}

/** 字段在某站点上的稳定标识。同名字段按出现顺序编号，支持多段经历 */
export function signatures(fields: PageField[]): Map<string, string> {
  const seen = new Map<string, number>()
  const out = new Map<string, string>()
  for (const f of fields) {
    const base = [norm(f.label) || norm(f.placeholder) || words(f.name), sectionType(f.section) ?? (QUALIFIED.test(f.section) ? norm(f.section) : ''), f.kind].join('|').slice(0, 120)
    const n = seen.get(base) ?? 0
    seen.set(base, n + 1)
    out.set(f.id, n ? `${base}#${n}` : base)
  }
  return out
}

const AUTOCOMPLETE: Record<string, string> = {
  name: 'name', 'given-name': 'firstName', 'family-name': 'lastName', email: 'email', tel: 'phone', 'tel-national': 'phone',
  'tel-country-code': 'phoneCode', bday: 'birthday', sex: 'gender', 'postal-code': 'postcode', 'street-address': 'address',
  'address-line1': 'address', 'address-level1': 'province', 'address-level2': 'city', country: 'country', 'country-name': 'country', url: 'homepage',
}

/** 要的是详细地址，而资料只写到国家、省市：不算有 */
export function vague(f: PageField, value: string): boolean {
  const label = f.label || f.placeholder || f.name
  if (f.options.length || !/地址|住址|门牌|街道|address|street/i.test(label) || /e-?mail|邮箱|ip|网址|web/i.test(label)) return false
  // 只写着「地址」的单行框，填个省市也说得过去；和省市下拉框排在一起、或标明详细的，就必须是门牌街道
  if (!/详细|具体|门牌|街道|detail|street|address line/i.test(label) && !/^\s*(address|地址)\s*$/i.test(label)) return false
  if (/\d/.test(value)) return false
  if (!hasCjk(value)) return value.split(/[\s,]+/).filter(Boolean).length <= 3 || !placeOf(value).rest
  return value.replace(/^(中国|中华人民共和国)/, '').replace(regions(value).join(''), '').replace(/[\s,，/]/g, '').length < 4
}

/** 这一条就是用户写的那个吗：同一个名字，或者是它的另一种语言 */
export const calledSo = (vault: Vault, g: Group, name: string): boolean => { const v = norm(name); return callings(vault, g).some((n) => n === v || (Math.min(n.length, v.length) >= 4 && (n.includes(v) || v.includes(n)))) }
export const translated = (from: string) => `由「${from.replace(/\s+/g, ' ').slice(0, 24)}」翻译`

const LONG_OK = new Set(['summary', 'scope', 'description', 'address', 'courses', 'hobbies', 'items', 'authors', 'title'])
const QUESTION = /[?？]|是否|吗$|请(说明|描述|简述|谈|阐述|举例|列)|为什么|如何|怎么|why |how |describe|tell us|explain/i

interface Hit { concept: Concept; score: number }

function findConcept(f: PageField, sect: GroupType | null, list: Concept[]): Hit | null {
  const t = sect === 'internship' ? 'work' : sect
  const allowed = (c: Concept) => {
    if (t === 'family') return ['name', 'relation', 'phone', 'organization', 'role', 'age', 'birthday'].includes(c.key) && c.type !== 'project'
    if (!t || t === 'basic') return true
    // 工作经历里的国家、地址说的是那段经历的，不是本人的
    if (c.type === 'basic' && ['country', 'province', 'city', 'address', 'homeAddress', 'postcode', '区县'].includes(c.key)) return false
    return c.type === t || c.generic || c.type === 'basic' || (t === 'language' && c.type === 'exam') || (t === 'research' && c.type === 'project')
  }
  const sources: [string, number][] = [
    [f.label.replace(/[(（【[].*?[)）】\]]/g, ' ').toLowerCase(), 1],
    [f.placeholder.replace(/^(请(输入|填写|选择)|please (enter|input|select))/i, '').toLowerCase(), 0.9],
    [words(f.name), 0.85],
  ]
  for (const [raw, weight] of sources) {
    const text = raw.replace(/[*＊:：]/g, ' ').replace(/^\s*\d+[.、)]\s*/, '').trim()
    if (!text) continue
    if (weight === 1 && QUESTION.test(text)) return null
    let best: (Hit & { len: number; rank: number }) | null = null
    for (const c of list) {
      if (!allowed(c)) continue
      const m = text.match(c.re)
      if (!m) continue
      const len = m[0].trim().length
      const cover = len / text.replace(/\s/g, '').length
      // 区块对得上的优先，其次非通用词，再看匹配长度
      const rank = (t && c.type === t ? 2 : c.generic ? 0 : 1) + (t && t !== 'basic' && c.generic ? 1.5 : 0)
      if (!best || rank > best.rank || (rank === best.rank && len > best.len)) {
        best = { concept: c, len, rank, score: weight * (cover >= 0.45 ? 0.95 : cover >= 0.28 ? 0.75 : 0.4) }
      }
    }
    if (best) return best
  }
  return null
}

const DEGREE_HINT: [RegExp, string][] = [
  [/博士|ph\.?d|doctor/i, '博士'],
  [/硕士|研究生|master/i, '硕士'],
  [/本科|学士|bachelor|undergrad/i, '本科'],
  [/高中|high school/i, '高中'],
]

/** 把用户资料的值变成这个控件能接受的值；做不到返回 null */
export function adapt(f: PageField, value: string): string | null {
  if (f.kind === 'date' || f.inputType === 'date' || f.inputType === 'month') return formatDate(value, f.inputType, f.placeholder)
  if (f.options.length && f.kind !== 'text' && f.kind !== 'long') {
    const part = datePart(value, f.options)
    const wanted = part ? [part] : f.kind === 'checkbox' ? value.split(/[|、,，;；\n]/) : [value]
    const picked = wanted.map((w) => matchOption(f.options, w)).filter((i) => i >= 0)
    return picked.length ? [...new Set(picked)].map((i) => f.options[i]).join('|') : null
  }
  if (f.inputType === 'number') return value.match(/-?\d+(\.\d+)?/)?.[0] ?? null
  if (f.maxLength > 0 && value.length > f.maxLength) {
    // 手机号去掉 +86 与分隔符；其他内容不截断
    const digits = value.replace(/^\+?86/, '').replace(/[\s-]/g, '')
    return digits.length <= f.maxLength && /^\d+$/.test(digits) ? digits : null
  }
  return value
}

/** 省、市、区县这样逐级选的几个下拉框，各是哪一级 */
export type Level = 'country' | 'province' | 'city' | '区县' | '街道'
const LEVELS: Level[] = ['country', 'province', 'city', '区县', '街道']
export const LEVEL_NAME: Record<Level, string> = { country: '国家', province: '省', city: '市', 区县: '区县', 街道: '街道' }
const isChina = (s: string) => matchOption([s], '中国') === 0
export function levels(fields: PageField[]): Map<string, Level> {
  const out = new Map<string, Level>()
  for (let i = 0; i < fields.length;) {
    let j = i
    while (j < fields.length && (fields[j].kind === 'select' || fields[j].kind === 'combo') && fields[j].label === fields[i].label && fields[j].section === fields[i].section) j++
    const row = fields.slice(i, j)
    // 后面几级常要等上一级选好才有选项，所以有一级认得出来，整排就都定下来了
    let p = row.length > 1 ? row.findIndex((f) => f.options.filter((o) => provinceOf(o)).length >= 3 || !!provinceOf(f.value)) : -1
    if (p < 0 && row.length > 1) { const c = row.findIndex((f) => isChina(f.value) || (f.options.length >= 3 && f.options.some(isChina))); if (c >= 0) p = c + 1 }
    if (p >= 0) row.forEach((f, k) => { const l = LEVELS[k - p + 1]; if (l) out.set(f.id, l) })
    i = Math.max(j, i + 1)
  }
  return out
}

/** 几个下拉框共用一个标签、又认不出是省市的：第几个。存资料时靠它分开，不会互相覆盖 */
export function twins(fields: PageField[]): Map<string, number> {
  const out = new Map<string, number>()
  for (let i = 0; i < fields.length;) {
    let j = i
    while (j < fields.length && PICKERS.has(fields[j].kind) && fields[j].label === fields[i].label && fields[j].section === fields[i].section) j++
    if (j - i > 1) fields.slice(i, j).forEach((f, k) => out.set(f.id, k + 1))
    i = Math.max(j, i + 1)
  }
  return out
}
const PICKERS = new Set(['select', 'combo'])

/** 共用标签的几个框各叫什么：省市区、年月日，认不出的写第几个 */
export function stepNames(fields: PageField[]): Map<string, string> {
  const steps = levels(fields)
  const part = (f: PageField) => { const p = ['2020-11-25'].map((d) => datePart(d, f.options))[0]; return p === '2020' ? '年' : p === '11' ? '月' : p === '25' ? '日' : '' }
  const at = new Map(fields.map((f) => [f.id, f]))
  return new Map([...twins(fields)].map(([id, n]) => [id, (steps.has(id) && LEVEL_NAME[steps.get(id)!]) || part(at.get(id)!) || `第 ${n} 个`]))
}

/** 资料里写着的某一级地名的各种写法；born 为籍贯、户口所在地那一项的键 */
export function placeNames(vault: Vault, step: Level, born = ''): string[] {
  const g = vault.groups.find((x) => x.type === 'basic')
  const at = (k: string) => [g?.fields[k], g?.alt?.[k]].filter((x): x is string => !!x?.trim())
  const places = at(born || 'address').map(placeOf)
  const part = { country: 'country', province: 'province', city: 'city', 区县: 'district', 街道: 'street' }[step] as keyof (typeof places)[0]
  const out = [...(born ? [] : at(step)), ...places.flatMap((x) => (x[part] ? [x[part]!] : []))]
  if (step === 'country' && !out.length && !born && at('province').some((x) => provinceOf(x))) out.push('中国')
  if (step === 'city' && !out.length) out.push(...placeNames(vault, 'province', born).filter((x) => /^(北京|上海|天津|重庆)/.test(provinceOf(x) || x)))
  return [...new Set(step === 'province' ? out.flatMap((x) => [x, ...provinceNames(x)]) : out)]
}

/** 一条经历的各种叫法：两种语言的版本，加上翻译过的 */
function callings(vault: Vault, g: Group): string[] {
  const own = [g.fields, g.alt ?? {}].map((f) => f.school || f.organization || f.title || f.language || f.name || '').filter(Boolean)
  return [...own, ...own.flatMap((x) => [vault.en?.[x], vault.draft?.[x]])].flatMap((x) => { const n = norm(x ?? ''); return n.length >= (hasCjk(n) ? 2 : 4) ? [n] : [] })
}
/** 页面上已经写着这一条了 */
export const written = (vault: Vault, g: Group, text: string): boolean => { const t = norm(text); return callings(vault, g).some((n) => t.includes(n)) }
/** 每类经历靠哪一项认出是哪一条 */
export const IDENT: Partial<Record<GroupType, string>> = { education: 'school', work: 'organization', internship: 'organization', project: 'title', research: 'title', award: 'title', certificate: 'title', publication: 'title', exam: 'title', language: 'language', family: 'name' }
/** 页面上叫「工作」的，也可以填实习 */
export const COUSIN: Partial<Record<GroupType, GroupType>> = { work: 'internship', internship: 'work', project: 'research', research: 'project' }
type Blocks = Map<GroupType, { value: string; ours: boolean }[]>

export function matchFields(fields: PageField[], vault: Vault, memory: SiteMemory, rev: string, rules: string[] = [], adders: Adder[] = [], chosen: Chosen[] = []): MatchResult {
  // 先看页面上已经填着的是哪几条，剩下的空段再按顺序往下排
  const blocks: Blocks = new Map()
  const first = matchOnce(fields, vault, memory, rev, rules, adders, chosen, new Map(), blocks)
  return [...blocks.values()].some((xs) => xs.some((x) => x?.value)) ? matchOnce(fields, vault, memory, rev, rules, adders, chosen, blocks, new Map()) : first
}
function matchOnce(fields: PageField[], vault: Vault, memory: SiteMemory, rev: string, rules: string[], adders: Adder[], chosen: Chosen[], had: Blocks, found: Blocks): MatchResult {
  const out: MatchResult = { plans: [], unresolved: [], missing: [], foreign: [], entries: new Map(), rest: new Map(), unsure: [], names: new Map(), block: new Map(), home: new Map() }
  const lang = pageLang(fields)
  const steps = levels(fields)
  const sigs = signatures(fields)
  const org = vault.kind === 'org'
  const concepts = conceptsFor(vault.kind)
  const qualified = org ? QUALIFIED_ORG : QUALIFIED
  const sections = new Set([...fields.map((f) => sectionType(f.section)), ...adders.map((a) => a.type)])
  const basic = basicOf(vault)
  const custom = new Map<string, string>()
  for (const k of Object.keys(basic)) if (basic[k].trim() && !concepts.some((c) => c.type === 'basic' && c.key === k)) custom.set(norm(k), `basic.${k}`)
  const base = vault.groups.find((g) => g.type === 'basic')
  for (const [k, name] of Object.entries(base?.names ?? {})) if (basic[k]?.trim()) custom.set(norm(name), `basic.${k}`)
  for (const [k, to] of Object.entries(base?.aka ?? {})) if (basic[to]?.trim()) custom.set(norm(k), `basic.${to}`)
  groupsOf(vault, 'qa').forEach((g, i) => g.fields.answer?.trim() && custom.set(norm(g.fields.question ?? ''), `qa.${i}.answer`))
  custom.delete('')

  // 每个区块当前写到第几条经历
  const cursor = new Map<string, { idx: number; seen: Set<string> }>()
  let lastType: GroupType | null = null

  const pool = (type: GroupType): GroupType => {
    if (groupsOf(vault, type).length) return type
    const alt = COUSIN[type]
    // 表单自己有实习区块时，不把实习再填进工作区块
    return alt && !sections.has(alt) && groupsOf(vault, alt).length ? alt : type
  }

  /** 已经在页面上保存成文字的几段不再填，剩下的按顺序来 */
  const left = new Map<GroupType, string[]>()
  /** 页面上每一段各用哪一条，写成 internship.0 这样 */
  const leftOf = (type: GroupType, from: GroupType): string[] => {
    let x = left.get(type)
    if (!x) {
      const pick = chosen.find((c) => c.type === type)
      const at = (t: GroupType) => groupsOf(vault, t).map((g, i) => ({ g, ref: `${t}.${i}` }))
      const all = [...at(from), ...(pick && COUSIN[from] ? at(COUSIN[from]!) : [])]
      const text = adders.find((a) => a.type === type)?.text ?? ''
      const blocks = had.get(type) ?? []
      const fixed = Array.from(blocks, (b) => { const v = norm(b?.value ?? ''); return v ? all.find(({ g }) => calledSo(vault, g, b.value)) : undefined })
      const rest = (pick ? pick.ids.flatMap((id) => all.find(({ g }) => g.id === id) ?? []) : all.filter(({ g }) => !text || !written(vault, g, text))).filter((y) => !fixed.includes(y))
      const none = (i: number) => `${from}.${groupsOf(vault, from).length + i}`
      x = blocks.length ? Array.from(blocks, (b, i) => fixed[i]?.ref ?? (pick && !pick.alone && b?.value && !b.ours ? none(i) : rest.shift()?.ref ?? none(i))) : []
      out.rest.set(type, rest.map(({ g }) => g.id))
      x.push(...rest.map((y) => y.ref))
      left.set(type, x)
    }
    return x
  }
  /** 这张表里选的是哪种证件 */
  const paperHere = (): string | null => {
    const f = fields.find((x) => /证件(类型|类别|种类)|id ?type|document type|type of (id\b|identif)/i.test(x.label))
    return f ? paperOf(f.value) ?? paperOf(resolveRef(vault, 'basic.idType') ?? '') : null
  }

  /** 省市区下拉：几个框常共用「详细地址」一个标签，看选项里有哪一级 */
  const region = (f: PageField, ref: string): boolean => {
    if (org || (f.kind !== 'select' && f.kind !== 'combo') || !/^basic\.(address|province|city|nativePlace|hukou|country|区县|homeAddress)$/.test(ref)) return false
    const born = ref.match(/nativePlace|hukou|homeAddress/)?.[0] ?? ''
    const step = steps.get(f.id)
    const levelsOf: Level[] = ['province', 'city', '区县']
    const own = levelsOf.map((l) => placeNames(vault, l, born)[0]).filter((x, i, all) => x && all.indexOf(x) === i)
    if (!f.options.length) {
      // 上一级选好之后才有选项
      if (f.kind === 'select' && step) { out.missing.push({ field: f, what: '资料：选好上一级后才有选项', asked: true, ...(born ? {} : { ref: `basic.${step}` }) }); return true }
      // 一个框里逐级选
      if (f.kind !== 'combo' || step || own.length < 2) return false
      out.plans.push({ fieldId: f.id, value: own.join('/'), confidence: 0.85, by: 'rule' })
      return true
    }
    // 已经知道是哪一级的只找那一级；单独一个框的由小到大都试试
    const names = step ? placeNames(vault, step, born) : (['区县', 'city', 'province', 'country'] as Level[]).flatMap((l) => placeNames(vault, l, born))
    for (const x of names) {
      const i = matchOption(f.options, x)
      if (i >= 0) { out.plans.push({ fieldId: f.id, value: f.options[i], confidence: 0.85, by: 'rule', ...(step && !born ? { ref: `basic.${step}` } : {}) }); return true }
    }
    if (!step) return false
    // 资料里写了这一级，只是和选项的写法对不上（拼音、英文），交给模型认
    if (names.length) { out.unresolved.push(f); return true }
    if (!own.length && step !== 'country') return false
    // 省市后面还写着别的，也许看得出是哪个区
    const more = !!placeOf(basic[born || 'address'] ?? '').rest && step === '区县'
    out.missing.push({ field: f, what: own.length ? `资料：资料里的地址是「${own.join('')}」，没有写到${LEVEL_NAME[step]}这一级` : '国家', asked: !more, ...(born ? {} : { ref: `basic.${step}` }) })
    return true
  }

  const propose = (f: PageField, ref: string, confidence: number, by: FillPlan['by'], what: string, wrote?: Lang) => {
    if (region(f, ref)) return
    if (f.kind === 'select' && !f.options.length) return void out.missing.push({ field: f, what: '资料：选好上一级后才有选项', asked: true })
    const found = resolveRef(vault, ref)
    if (!found) {
      // 家庭住址和通讯地址不一定是同一个，问过才用
      const near = ({ 'basic.homeAddress': 'basic.address', 'basic.address': 'basic.homeAddress' } as Record<string, string>)[ref]
      const other = near && resolveRef(vault, near)
      if (other) {
        const lang2 = fieldLang(f, lang, rules)
        const v = adapt(f, f.options.length ? other : variant(vault, near, lang2) ?? (lang2 === 'en' ? toEnglish(vault, near, other) : other) ?? '')
        const name = keyLabel('basic', near.slice(6))
        return void (v && !vague(f, v) ? out.unsure.push({ field: f, choices: [{ value: v, ref: near }], note: `资料里没有「${what}」，只有「${name}」` }) : out.missing.push({ field: f, what: `资料：资料里没有「${what}」，只有「${name}」`, ref, asked: true }))
      }
      return void out.missing.push({ field: f, what, ref })
    }
    let value = found
    let from: string | undefined
    // 选项靠含义匹配，不用翻译；写字的框要和页面同一种语言。先用资料里现成的那种语言，没有才翻译
    if (!f.options.length && f.kind !== 'date') {
      const want = wrote ?? fieldLang(f, lang, rules)
      const own = variant(vault, ref, want)
      if (own) value = own
      else if (want === 'en' || needsZh(ref, found)) {
        // 不够详细的不必翻译了
        const got = vague(f, found) ? found : want === 'en' ? toEnglish(vault, ref, found) : toChinese(vault, found)
        if (!got) return void out.foreign.push({ field: f, ref, value: found })
        if (got !== found && unread(vault, found)) from = found
        value = got
      }
    }
    if (vague(f, value)) return void out.missing.push({ field: f, what: `资料：资料里只有「${value.slice(0, 20)}」，不够详细`, ref, asked: true, ...(hasCjk(value) === (fieldLang(f, lang, rules) === 'zh') ? { maybe: value } : {}) })
    // 选项对不上时，再拿另一种语言的写法试一次
    const v = adapt(f, value) ?? (f.options.length ? [variant(vault, ref, 'en'), variant(vault, ref, 'zh'), vault.en?.[found]].map((x) => (x ? adapt(f, x) : null)).find((x) => x !== null) ?? null : null)
    if (v === null) return void (f.options.length ? out.unresolved.push(f) : out.missing.push({ field: f, what: `${what}（库中为「${value.slice(0, 20)}」，格式或精度不符）`, ref }))
    out.plans.push({ fieldId: f.id, value: v, ref, confidence, by, ...(from ? { from, check: translated(from) } : {}) })
  }

  for (let i = 0; i < fields.length; i++) {
    const f = fields[i]
    if (f.kind === 'file') continue

    const known = memory[sigs.get(f.id)!]
    const sect = org ? null : sectionType(f.section)
    // 记得的是哪一项；页面上能填好几段时，第几段要现看，不能总用上次那一条
    const told = known?.ref?.match(/^(\w+)\.\d+\.(.+)$/)
    const many = told && IDENT[told[1] as GroupType] && ((sect && sect !== 'basic') || chosen.length > 0 || adders.some((a) => a.type === told[1])) ? { type: told[1] as GroupType, key: told[2] } : null
    if (known?.ref && !many) {
      const type = known.ref.split('.')[0] as GroupType
      if (type !== 'basic') lastType = type
      const [, , at, key] = known.ref.match(/^(\w+)\.(?:(\d+)\.)?(.+)$/) ?? []
      const g = type === 'basic' ? base : groupsOf(vault, type)[+(at ?? 0)]
      if (key) out.names.set(f.id, fieldName(g ?? { type }, key, '', vault.kind))
      propose(f, known.ref, known.by === 'user' ? 0.98 : 0.9, 'memory', f.label, known.lang)
      continue
    }

    const auto = AUTOCOMPLETE[f.autocomplete.toLowerCase().split(/\s+/).at(-1) ?? '']
    const other = qualified.test(f.label) || (sect !== 'family' && qualified.test(f.section))
    const byLabel = many ? undefined : custom.get(norm(fullLabel(f))) ?? (other || sect === 'family' ? undefined : custom.get(norm(f.label)))
    if (byLabel) { propose(f, byLabel, 0.95, 'rule', f.label); continue }
    if (auto && !many && !org && !other && (!sect || sect === 'basic')) { propose(f, `basic.${auto}`, 0.95, 'rule', f.label || auto); continue }

    const giveUp = () => {
      if (known && known.rev === rev) out.missing.push({ field: f, what: '资料里没有相关内容' })
      else out.unresolved.push(f)
    }

    // 称谓：Mr / Ms，不是职位
    if (!many && !org && !other && f.options.some((o) => /^(mr|先生)\.?$/i.test(o.trim()))) { out.names.set(f.id, '称谓'); propose(f, 'basic.gender', 0.9, 'rule', '性别'); continue }

    let hit: Hit | null = many ? { concept: { ...many, zh: keyLabel(many.type, many.key), re: /./ }, score: known!.by === 'user' ? 0.98 : 0.9 } : other ? null : findConcept(f, sect, concepts)
    if (!hit && !other && !sect) {
      if (f.inputType === 'email') hit = { concept: concepts.find((c) => c.key === 'email')!, score: 0.9 }
      else if (f.inputType === 'tel') hit = { concept: concepts.find((c) => c.key === 'phone')!, score: 0.9 }
    }
    if (!hit || hit.score < 0.6) { giveUp(); continue }
    const { concept } = hit
    out.names.set(f.id, concept.zh)
    if (concept.type === 'document') {
      const said = `${f.label} ${f.section}`
      if (/证书|合同|执照|licen|certificat|contract/i.test(said)) { out.names.delete(f.id); giveUp(); continue }
      const name = paperOf(f.label) ?? paperOf(f.section) ?? paperHere()
      const all = groupsOf(vault, 'document').map((g, i) => ({ g, ref: `document.${i}.${concept.key}`, name: paperOf(g.fields.title ?? '') ?? g.fields.title ?? '' }))
      const it = all.find((x) => x.name && x.name === name)
      if (name) { propose(f, it?.ref ?? `document.${all.length}.${concept.key}`, hit.score, 'rule', `${name}的${concept.zh}`); if (!it) for (const m of out.missing) if (m.field === f) m.ref = `paper.${name}.${concept.key}`; continue }
      // 没说是哪一份证件的，不替用户猜
      const may = all.flatMap(({ g, ref, name: n }) => { const v = g.fields[concept.key]?.trim(); const x = v && adapt(f, v); return x ? [{ value: x, ref, note: n }] : [] })
      if (may.length) out.unsure.push({ field: f, choices: may, note: '网页没有写明是哪一份证件' })
      else out.missing.push({ field: f, what: concept.zh })
      continue
    }
    if (!many && f.kind === 'long' && !LONG_OK.has(concept.key)) { giveUp(); continue }
    if (f.inputType === 'email' && concept.key !== 'email') { giveUp(); continue }

    let type: GroupType = concept.generic || (sect && sect !== 'basic' && concept.type !== 'basic') ? sect ?? lastType ?? 'other' : concept.type
    if (sect === 'family') type = 'family'
    if (concept.type === 'work' && sect === 'internship') type = 'internship'
    if (concept.type === 'exam') type = 'exam'
    if (concept.generic && (type === 'basic' || type === 'other')) { giveUp(); continue }
    // 证件号码跟着这张表选的证件走
    if (type === 'basic' && concept.key === 'idNumber') {
      const name = paperOf(f.label) ?? paperHere()
      const i = name ? groupsOf(vault, 'document').findIndex((g) => (paperOf(g.fields.title ?? '') ?? g.fields.title) === name) : -1
      if (name && name !== '居民身份证' && i < 0) { propose(f, name === '护照' ? 'basic.passport' : `paper.${name}.number`, hit.score, 'rule', `${name}号码`); continue }
      if (i >= 0 && groupsOf(vault, 'document')[i].fields.number) { propose(f, `document.${i}.number`, hit.score, 'rule', `${name}号码`); continue }
    }
    if (type === 'basic') { propose(f, `basic.${concept.key}`, hit.score, 'rule', concept.zh); continue }
    lastType = type

    // 第几条：同一字段再次出现说明进入下一条；「时间」连续出现两次是起止
    const curKey = `${type}|${norm(f.section).replace(/[\d一二三四五六七八九十]/g, '')}`
    const cur = cursor.get(curKey) ?? { idx: 0, seen: new Set<string>() }
    cursor.set(curKey, cur)
    const part = f.options.length ? (['2020-11-25', 'x'].map((d) => datePart(d, f.options))[0] ?? '') : ''
    let key = concept.key
    const ranged = !['award', 'certificate', 'publication'].includes(type)
    let span = false
    if (ranged && key === 'date') {
      const next = fields[i + 1]
      const paired = cur.seen.has(`startDate${part}`) || part !== '' || (next && next.label === f.label && next.section === f.section) || /起|始/.test(f.label) === false
      key = cur.seen.has(`startDate${part}`) && !cur.seen.has(`endDate${part}`) ? 'endDate' : 'startDate'
      span = !paired && f.kind === 'text'
    } else if (ranged && (key === 'startDate' || key === 'endDate') && !part) {
      // 同一标签的两个输入框（开始、结束各一个，但只有一个标签）
      if (key === 'startDate' && cur.seen.has('startDate') && !cur.seen.has('endDate') && fields[i - 1]?.label === f.label) key = 'endDate'
    }
    if (cur.seen.has(key + part)) { cur.idx++; cur.seen.clear() }
    cur.seen.add(key + part)
    out.block.set(f.id, cur.idx)
    out.names.set(f.id, keyLabel(type, key))
    if (key === IDENT[type]) { const xs = found.get(type) ?? []; xs[cur.idx] = { value: f.value, ours: f.ours }; found.set(type, xs) }
    else if (!found.get(type)?.[cur.idx]) { const xs = found.get(type) ?? []; xs[cur.idx] = { value: '', ours: false }; found.set(type, xs) }

    const from = pool(type)
    let slot = leftOf(type, from)[cur.idx] ?? `${from}.${groupsOf(vault, from).length + cur.idx}`
    out.entries.set(type, { have: Math.max(out.entries.get(type)?.have ?? 0, cur.idx + 1), want: 0 })
    if (type === 'education' && concept.key !== 'degree') {
      const hint = DEGREE_HINT.find(([re]) => re.test(f.section + f.label))
      if (hint) {
        const idx = groupsOf(vault, 'education').findIndex((g) => matchOption([g.fields.degree ?? ''], hint[1]) === 0)
        slot = `education.${idx}`
        if (idx < 0) { out.missing.push({ field: f, what: `${hint[1]}阶段的${concept.zh}` }); continue }
      }
    }
    const ref = `${slot}.${key}`
    out.home.set(f.id, ref)
    const conf = hit.score * (concept.generic && !sect ? 0.75 : 1)
    if (span) {
      const s = resolveRef(vault, ref), e = resolveRef(vault, `${slot}.endDate`)
      if (s && e && !(lang === 'en' && hasCjk(s + e))) { out.plans.push({ fieldId: f.id, value: `${s} ~ ${e}`, confidence: 0.8, by: 'rule' }); continue }
    }
    propose(f, ref, conf, many ? 'memory' : 'rule', keyLabel(type, key), many ? known!.lang : undefined)
  }
  // 认不出的字段，和旁边认得的在同一块里，就是同一段经历的
  for (const list of [fields, fields.toReversed()]) {
    let near: { section: string; slot: string } | undefined
    for (const f of list) {
      const ref = out.home.get(f.id)
      if (ref) near = { section: f.section, slot: ref.split('.').slice(0, 2).join('.') }
      else if (near && near.section === f.section && !!sectionType(f.section) && f.kind !== 'long' && !QUESTION.test(f.label) && f.kind !== 'file' && !out.plans.some((p) => p.fieldId === f.id && p.ref?.startsWith('basic.')) && !qualified.test(f.label)) out.home.set(f.id, `${near.slot}.${canonicalKey(near.slot.split('.')[0] as GroupType, f.label || f.placeholder || f.name)}`)
    }
  }
  for (const a of adders) out.entries.set(a.type, { have: out.entries.get(a.type)?.have ?? 0, want: leftOf(a.type, pool(a.type)).length })
  for (const m of out.missing) { const k = memory[sigs.get(m.field.id)!]; m.asked ||= !!k && !k.ref && k.rev === rev }
  return out
}

// ---- 附件 ----
const DOC_RE: [string, RegExp][] = [
  ['营业执照', /营业执照|business licen[sc]e/i],
  ['简历', /简历|履历|\bcv\b|resume|résumé/i],
  ['成绩单', /成绩单|transcript/i],
  ['学历学位', /学历|学位|毕业证|在读证明|学籍|diploma|degree/i],
  ['身份证件', /身份证|护照|证件(?!照)|passport|id card/i],
  ['证件照', /照片|证件照|头像|photo|avatar|headshot/i],
  ['实习证明', /实习证明|实习鉴定|internship/i],
  ['在职证明', /在职证明|离职证明|工作证明|employment/i],
  ['语言成绩', /语言成绩|四六级|托福|雅思|toefl|ielts|cet/i],
  ['获奖证书', /获奖|奖状|奖项|荣誉|award/i],
  ['资格证书', /资格|证书|certificat/i],
  ['推荐信', /推荐信|recommendation|reference letter/i],
  ['求职信', /求职信|自荐信|cover letter|动机信|个人陈述|statement/i],
  ['作品集', /作品|portfolio|论文|paper/i],
]
export const DOC_CATEGORIES = [...DOC_RE.map(([c]) => c), '其他']
export const docCategory = (s: string) => DOC_RE.find(([, re]) => re.test(s))?.[0] ?? null

export function accepts(accept: string, name: string, mime: string): boolean {
  const list = accept.toLowerCase().split(',').map((s) => s.trim()).filter(Boolean)
  if (!list.length) return true
  const ext = '.' + (name.toLowerCase().split('.').pop() ?? '')
  return list.some((a) => a === '*' || a === '*/*' || a === ext || a === mime || (a.endsWith('/*') && mime.startsWith(a.slice(0, -1))) || (a === '.jpeg' && ext === '.jpg') || (a === '.jpg' && ext === '.jpeg'))
}

export interface DocRef { id: string; name: string; mime: string; category: string; title: string; titleEn: string; createdAt: number; file?: string; fileEn?: string }

export const cleanName = (s: string) => s.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 110)
export const extOf = (name: string) => name.match(/\.[A-Za-z0-9]{1,5}$/)?.[0].toLowerCase() ?? ''
/** 上传用的文件名：默认是 姓名_文件名，中英文各一版；用户改过的照用户的 */
export function fileName(v: { name: string; nameEn?: string }, d: Pick<DocRef, 'name' | 'title' | 'titleEn' | 'file' | 'fileEn'>, lang: 'zh' | 'en'): string {
  const ext = extOf(d.name)
  const own = lang === 'zh' ? d.file : d.fileEn
  if (own) return cleanName(own) + ext
  const base = d.name.slice(0, d.name.length - ext.length)
  const parts = lang === 'zh' ? [v.name, d.title || base] : [v.nameEn || v.name, d.titleEn || d.title || base]
  return cleanName(parts.filter(Boolean).join('_')) + ext
}

const PLAIN = /^(附件|图片|文件|照片|其他|上传|资料|材料|证明(材料)?|相关|supporting|attachments?|files?|documents?|images?|uploads?|others?|the|and|for|your|please|pdf|docx?|jpe?g|png|zip|format|size|max|less|than|must|选择|点击|支持|格式|大小|不超过|以内|姓名|仅限|年度|扫描|原件|复印)$/i
/** 拿来比对的词：英文按单词，中文按相邻两个字 */
const bits = (s: string) => new Set([...(s.toLowerCase().match(/[a-z]{3,}/g) ?? []), ...(s.match(/[\u4e00-\u9fff]{2,}/g) ?? []).flatMap((x) => Array.from({ length: x.length - 1 }, (_, i) => x.slice(i, i + 2)))].filter((x) => !PLAIN.test(x)))
const GENERIC_FILE = /^[\s*]*(附件|图片|文件|上传|选择|浏览|证明材料|相关材料|补充材料|file|attachment|document|upload|browse|image)s?[\s\d(（:：]*$/i
/** 这个上传框要的是哪一类文件。先看标签，再看旁边的说明，标签没说清楚才看区块标题 */
export const wantedDoc = (f: PageField): string | null => docCategory(f.label) ?? docCategory(words(f.name)) ?? docCategory(f.hint ?? '') ?? (GENERIC_FILE.test(f.label) || !f.label ? docCategory(f.section) : null)
/** 一份文件和上传框有多相关。低于 3 就是看不出关系 */
export function docScore(f: PageField, d: DocRef): number {
  const cat = wantedDoc(f)
  const mine = bits([d.title, d.titleEn, d.name.replace(/\.[^.]+$/, ''), d.category === '其他' ? '' : d.category].join(' '))
  const hit = (s: string) => [...bits(s)].filter((x) => mine.has(x)).length
  const own = Math.min(3, hit(f.label)) * 3 + Math.min(3, hit(f.hint ?? '')) * (cat ? 1 : 1.5)
  // 说清楚了要哪一类，别的类别就算有几个字一样也不推荐
  if (cat && d.category !== cat) return Math.min(2, own / 4)
  const lang = hasCjk(f.label || f.hint || '') === hasCjk(d.name) ? 0.5 : 0
  return (cat ? 10 : 0) + own + lang
}
/** 为上传框挑文件，看不出关系就不推荐；一样相关的取最新的 */
export function pickDoc(f: PageField, docs: DocRef[]): DocRef | null {
  const best = docs.filter((d) => accepts(f.accept, d.name, d.mime)).map((d) => ({ d, n: docScore(f, d) })).sort((a, b) => b.n - a.n || b.d.createdAt - a.d.createdAt)[0]
  return best && best.n >= 3 ? best.d : null
}
