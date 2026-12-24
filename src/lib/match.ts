// 本地匹配：不花 token，先把能确定的字段都解决掉；剩下的才交给模型。
import type { FillPlan, GroupType, PageField, Vault } from './types.ts'
import { conceptsFor, QUALIFIED, QUALIFIED_ORG, sectionType, TYPE_LABEL, type Concept } from './concepts.ts'
import { fieldLang, hasCjk, needsZh, pageLang, toChinese, toEnglish, unread } from './lang.ts'
import { datePart, formatDate, matchOption, norm, regions } from './text.ts'
import { basicOf, groupsOf, resolveRef, variant } from './vault.ts'

export interface MemoryItem { ref: string; at: number; by: 'user' | 'ai'; rev?: string }
export type SiteMemory = Record<string, MemoryItem>

export interface MatchResult {
  plans: FillPlan[]
  /** 本地判断不了，值得问模型 */
  unresolved: PageField[]
  /** 认得这个字段，但用户资料里没有对应内容 */
  missing: { field: PageField; what: string; ref?: string; /** 模型已经看过，资料没变就不再问 */ asked?: boolean; /** 不够好、但可以让用户决定要不要用的内容 */ maybe?: string }[]
  /** 资料里有，但要先翻译成页面的语言 */
  foreign: { field: PageField; ref: string; value: string }[]
}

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
  if (!hasCjk(value)) return value.split(/[\s,]+/).filter(Boolean).length <= 3
  return value.replace(/^(中国|中华人民共和国)/, '').replace(regions(value).join(''), '').replace(/[\s,，/]/g, '').length < 4
}

export const translated = (from: string) => `由「${from.replace(/\s+/g, ' ').slice(0, 24)}」翻译`

const LONG_OK = new Set(['summary', 'scope', 'description', 'address', 'courses', 'hobbies', 'items', 'authors', 'title'])
const QUESTION = /[?？]|是否|吗$|请(说明|描述|简述|谈|阐述|举例|列)|为什么|如何|怎么|why |how |describe|tell us|explain/i

interface Hit { concept: Concept; score: number }

function findConcept(f: PageField, sect: GroupType | null, list: Concept[]): Hit | null {
  const t = sect === 'internship' ? 'work' : sect
  const allowed = (c: Concept) => {
    if (t === 'family') return ['name', 'relation', 'phone', 'organization', 'role', 'age', 'birthday'].includes(c.key) && c.type !== 'project'
    if (!t || t === 'basic') return true
    return c.type === t || c.generic || c.type === 'basic' || (t === 'research' && c.type === 'project')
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
const PROVINCE = /^(北京|上海|天津|重庆)市?$|省$|(自治区|特别行政区)$/
export function levels(fields: PageField[]): Map<string, Level> {
  const out = new Map<string, Level>()
  for (let i = 0; i < fields.length;) {
    let j = i
    while (j < fields.length && (fields[j].kind === 'select' || fields[j].kind === 'combo') && fields[j].label === fields[i].label && fields[j].section === fields[i].section) j++
    const row = fields.slice(i, j)
    const p = row.length > 1 ? row.findIndex((f) => f.options.filter((o) => PROVINCE.test(o.trim())).length >= 3 || PROVINCE.test(f.value)) : -1
    if (p >= 0) row.forEach((f, k) => { const l = LEVELS[k - p + 1]; if (l) out.set(f.id, l) })
    i = Math.max(j, i + 1)
  }
  return out
}

export function matchFields(fields: PageField[], vault: Vault, memory: SiteMemory, rev: string, rules: string[] = []): MatchResult {
  const out: MatchResult = { plans: [], unresolved: [], missing: [], foreign: [] }
  const lang = pageLang(fields)
  const steps = levels(fields)
  const sigs = signatures(fields)
  const org = vault.kind === 'org'
  const concepts = conceptsFor(vault.kind)
  const qualified = org ? QUALIFIED_ORG : QUALIFIED
  const sections = new Set(fields.map((f) => sectionType(f.section)))
  const basic = basicOf(vault)
  const custom = new Map<string, string>()
  for (const k of Object.keys(basic)) if (basic[k].trim() && !concepts.some((c) => c.type === 'basic' && c.key === k)) custom.set(norm(k), `basic.${k}`)
  groupsOf(vault, 'qa').forEach((g, i) => g.fields.answer?.trim() && custom.set(norm(g.fields.question ?? ''), `qa.${i}.answer`))
  custom.delete('')

  // 每个区块当前写到第几条经历
  const cursor = new Map<string, { idx: number; seen: Set<string> }>()
  let lastType: GroupType | null = null

  const pool = (type: GroupType): GroupType => {
    if (groupsOf(vault, type).length) return type
    const alt = ({ work: 'internship', internship: 'work', project: 'research', research: 'project' } as Partial<Record<GroupType, GroupType>>)[type]
    // 表单自己有实习区块时，不把实习再填进工作区块
    return alt && !sections.has(alt) && groupsOf(vault, alt).length ? alt : type
  }

  /** 省市区下拉：几个框常共用「详细地址」一个标签，看选项里有哪一级 */
  const region = (f: PageField, ref: string): boolean => {
    if (org || (f.kind !== 'select' && f.kind !== 'combo') || !/^basic\.(address|province|city|nativePlace|hukou|country|区县)$/.test(ref)) return false
    const born = /nativePlace|hukou/.test(ref)
    const own = born ? regions(basic[ref.slice(6)] ?? '') : [...regions(basic.address ?? ''), basic.province, basic.city, basic.区县].filter((x): x is string => !!x?.trim())
    const step = steps.get(f.id)
    if (!own.length) return false
    if (!f.options.length) {
      if (f.kind !== 'combo') return false
      // 一个框里逐级选
      if (own.length < 2) return false
      out.plans.push({ fieldId: f.id, value: own.slice(0, 3).join('/'), confidence: 0.85, by: 'rule' })
      return true
    }
    // 地址写到了中国的省市，国家才能填中国
    const home = born || regions([basic.address, basic.province, basic.city].filter(Boolean).join('')).length ? '中国' : ''
    // 直辖市的省、市同名，由小到大找会选错级，所以按级别各找各的
    for (const x of step === 'city' ? [...own.slice(1), ...own.slice(0, 1)] : [...own, ...(!step || step === 'country' ? [basic.country, home] : [])]) {
      const i = x ? matchOption(f.options, x) : -1
      if (i >= 0) { out.plans.push({ fieldId: f.id, value: f.options[i], confidence: 0.85, by: 'rule', ...(step && !born ? { ref: `basic.${step}` } : {}) }); return true }
    }
    if (step && step !== 'country') { out.missing.push({ field: f, what: `资料：资料里的地址是「${own.join('')}」，没有写到${LEVEL_NAME[step]}这一级`, asked: true }); return true }
    return false
  }

  const propose = (f: PageField, ref: string, confidence: number, by: FillPlan['by'], what: string) => {
    if (region(f, ref)) return
    if (f.kind === 'select' && !f.options.length) return void out.missing.push({ field: f, what: '资料：选好上一级后才有选项', asked: true })
    const found = resolveRef(vault, ref)
    if (!found) return void out.missing.push({ field: f, what, ref })
    let value = found
    let from: string | undefined
    // 选项靠含义匹配，不用翻译；写字的框要和页面同一种语言。先用资料里现成的那种语言，没有才翻译
    if (!f.options.length && f.kind !== 'date') {
      const want = fieldLang(f, lang, rules)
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
    if (known?.ref) {
      const type = known.ref.split('.')[0] as GroupType
      if (type !== 'basic') lastType = type
      propose(f, known.ref, known.by === 'user' ? 0.98 : 0.9, 'memory', f.label)
      continue
    }

    const auto = AUTOCOMPLETE[f.autocomplete.toLowerCase().split(/\s+/).at(-1) ?? '']
    const sect = org ? null : sectionType(f.section)
    const other = qualified.test(f.label) || (sect !== 'family' && qualified.test(f.section))
    const byLabel = custom.get(norm(fullLabel(f))) ?? (other || sect === 'family' ? undefined : custom.get(norm(f.label)))
    if (byLabel) { propose(f, byLabel, 0.95, 'rule', f.label); continue }
    if (auto && !org && !other && (!sect || sect === 'basic')) { propose(f, `basic.${auto}`, 0.95, 'rule', f.label || auto); continue }

    const giveUp = () => {
      if (known && known.rev === rev) out.missing.push({ field: f, what: '资料里没有相关内容' })
      else out.unresolved.push(f)
    }

    // 称谓：Mr / Ms，不是职位
    if (!org && !other && f.options.some((o) => /^(mr|先生)\.?$/i.test(o.trim()))) { propose(f, 'basic.gender', 0.9, 'rule', '性别'); continue }

    let hit = other ? null : findConcept(f, sect, concepts)
    if (!hit && !other && !sect) {
      if (f.inputType === 'email') hit = { concept: concepts.find((c) => c.key === 'email')!, score: 0.9 }
      else if (f.inputType === 'tel') hit = { concept: concepts.find((c) => c.key === 'phone')!, score: 0.9 }
    }
    if (!hit || hit.score < 0.6) { giveUp(); continue }
    const { concept } = hit
    if (f.kind === 'long' && !LONG_OK.has(concept.key)) { giveUp(); continue }
    if (f.inputType === 'email' && concept.key !== 'email') { giveUp(); continue }

    let type: GroupType = concept.generic || (sect && sect !== 'basic' && concept.type !== 'basic') ? sect ?? lastType ?? 'other' : concept.type
    if (sect === 'family') type = 'family'
    if (concept.type === 'work' && sect === 'internship') type = 'internship'
    if (concept.generic && (type === 'basic' || type === 'other')) { giveUp(); continue }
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

    const from = pool(type)
    let idx = cur.idx
    if (type === 'education' && concept.key !== 'degree') {
      const hint = DEGREE_HINT.find(([re]) => re.test(f.section + f.label))
      if (hint) {
        idx = groupsOf(vault, 'education').findIndex((g) => matchOption([g.fields.degree ?? ''], hint[1]) === 0)
        if (idx < 0) { out.missing.push({ field: f, what: `${hint[1]}阶段的${concept.zh}` }); continue }
      }
    }
    const ref = `${from}.${idx}.${key}`
    const conf = hit.score * (concept.generic && !sect ? 0.75 : 1)
    if (span) {
      const s = resolveRef(vault, ref), e = resolveRef(vault, `${from}.${idx}.endDate`)
      if (s && e && !(lang === 'en' && hasCjk(s + e))) { out.plans.push({ fieldId: f.id, value: `${s} ~ ${e}`, confidence: 0.8, by: 'rule' }); continue }
    }
    propose(f, ref, conf, 'rule', concept.zh)
  }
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

/** 为上传框挑文件；类别唯一对应才选，同类多份取最新的 */
export function pickDoc(f: PageField, docs: DocRef[]): DocRef | null {
  const cat = docCategory(f.label) ?? docCategory(f.section) ?? docCategory(words(f.name))
  if (!cat) return null
  return docs.filter((d) => d.category === cat && accepts(f.accept, d.name, d.mime)).sort((a, b) => b.createdAt - a.createdAt)[0] ?? null
}
