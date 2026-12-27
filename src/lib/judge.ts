// 模型给的答案能不能直接填：有依据、对得上才填，拿不准的交给用户选，凭空的丢掉
import type { Answered } from './ai.ts'
import { examOf } from './concepts.ts'
import { hasCjk, needsZh, toChinese, toEnglish, type Lang } from './lang.ts'
import { accepts, adapt, ASPECT, COUSIN, IDENT, translated, vague, type DocRef } from './match.ts'
import { norm, parseDate } from './text.ts'
import type { Choice, FillPlan, Group, GroupType, PageField, Vault } from './types.ts'
import { basicOf, everyField, groupsOf, resolveRef, variant } from './vault.ts'

/** 本地匹配的把握低于这个数就不直接填 */
export const SURE = 0.72

const DATE_BOX = /y{2,4}\W?m{1,2}|年.?月/i
const MONTH = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b,?/gi

interface Ground { vault: Vault; docs: DocRef[]; known: string; note: string; lang: Lang }
/** 判断模型的回答能不能直接填。有依据、对得上的才填；其余只作为选项交给用户；凭空的数字、语言不对的丢掉 */
export function judge(f: PageField, answer: Answered | undefined, more: Answered[], g: Ground): { plan?: FillPlan; choices: Choice[] } {
  if (f.kind === 'file') {
    const d = g.docs[Number(answer?.text.match(/^#(\d+)$/)?.[1]) - 1]
    return { choices: [], ...(d && accepts(f.accept, d.name, d.mime) ? { plan: { fieldId: f.id, docId: d.id, confidence: 0.85, by: 'ai' as const } } : {}) }
  }
  const first = answer && ground(f, answer, g)
  if (first?.sure) return { choices: [], plan: { fieldId: f.id, value: first.value, ref: first.ref, confidence: 0.85, by: 'ai', ...(first.check ? { check: first.check } : {}), ...(first.from ? { from: first.from } : {}) } }
  const all = [first, ...more.map((x) => ground(f, x, g))].flatMap((x) => (x ? [{ value: x.value, ...(x.ref ? { ref: x.ref } : {}) }] : []))
  // 有资料作依据的几个里选；模型顺手列上、说不出依据的不和它们摆在一起
  const based = f.kind === 'long' ? [] : all.filter((x) => x.ref)
  return { choices: (based.length ? based : all).filter((x, i, xs) => xs.findIndex((y) => y.value === x.value) === i).slice(0, 4) }
}

function ground(f: PageField, a: Answered, { vault, known, note, lang }: Ground): { value: string; ref?: string; sure: boolean; check?: string; from?: string } | null {
  let { text, ref } = a
  if (/^@\w+\./.test(text)) { ref = text.slice(1); text = '' } else if (/^[@#]/.test(text)) return null
  // 有这种语言的现成写法时以它为准
  const own = ref && !f.options.length ? variant(vault, ref, lang) : undefined
  const source = own ?? (ref && resolveRef(vault, ref))
  if (!source) ref = undefined
  if (!text) {
    if (!source) return null
    text = own ?? (f.options.length || f.kind === 'date' ? source : lang === 'en' ? toEnglish(vault, ref!, source) ?? '' : needsZh(ref!, source) ? toChinese(vault, source) ?? '' : source)
  }
  const value = text && adapt(f, text)
  if (!value || vague(f, value)) return null
  // 只收年月的框，别的内容不列出来
  if (!f.options.length && f.kind !== 'long' && DATE_BOX.test(f.placeholder) && (!parseDate(value) || /[^\d\s./\-~年月日至]/.test(value.replace(MONTH, '')))) return null
  if (!f.options.length && lang === 'en' && hasCjk(value)) return null
  // 要求中文的框，不收没翻译的外文
  if (!f.options.length && lang === 'zh' && ref && needsZh(ref, value)) return null
  const said = norm(text).length >= 2 && norm(note).includes(norm(text))
  // 电话、证件号、金额这类数字必须在资料或备注里出现过
  if (!f.options.length && f.kind !== 'long' && f.kind !== 'date') for (const n of value.match(/\d{4,}/g) ?? []) if (!`${known}${norm(note)}`.includes(n)) return null
  if (said) return { value, ref, sure: true, check: '按备注填写' }
  if (!source) {
    const at = f.kind !== 'long' && findRef(vault, text)
    return at ? { value, ref: at, sure: true } : { value, sure: false }
  }
  const direct = adapt(f, source)
  if (direct === value || norm(source) === norm(text)) return { value, ref, sure: true }
  if (f.options.length) return { value, ref, sure: true, check: `按「${source.slice(0, 16)}」选择` }
  if (norm(source).includes(norm(text)) || (lang === 'en' && toEnglish(vault, ref!, source) === value)) return { value, ref, sure: true, check: `取自「${source.slice(0, 16)}」` }
  // 资料里有现成的就不用模型另译的
  if (own && f.kind !== 'long') return { value: adapt(f, own) ?? value, ref, sure: true }
  if (f.kind !== 'long' && hasCjk(source) !== hasCjk(value)) return { value, ref, sure: true, check: translated(source), from: source }
  return { value, ref, sure: false }
}

/** 能互相参照的几类。填工作经历时，教育经历不沾边 */
const KIN: GroupType[][] = [['education'], ['work', 'internship'], ['project', 'research', 'publication'], ['exam', 'language', 'certificate'], ['certificate', 'award']]
export const stray = (type: GroupType, other: GroupType): boolean => type !== other && KIN.some((k) => k.includes(type)) && KIN.some((k) => k.includes(other)) && !KIN.some((k) => k.includes(type) && k.includes(other))
const numbers = (s: string) => (s.match(/\d+(\.\d+)?/g) ?? []).map((x) => String(+x))

/** 这个字段说的是 slot 这一条：模型拿别的条目来答的不要，把名称填进「编号」「状态」这类字段的也不要 */
export function keepTo(f: PageField, slot: string | undefined, a: Answered | undefined, v: Vault): Answered | undefined {
  if (!slot || !a) return a
  const type = slot.split('.')[0] as GroupType
  const away = (ref: string) => { const [t, i, ...k] = ref.split('.'); return stray(type, t as GroupType) || ((t === type || t === COUSIN[type]) && `${t}.${i}` !== slot) ? k.join('.') : '' }
  const said = a.ref ?? a.text.match(/^@(\w+\.\d+\..+)$/)?.[1]
  if (said) {
    return away(said) || (!f.options.length && said === `${slot}.${IDENT[type]}` && ASPECT.test(f.label.toLowerCase())) ? undefined : a
  }
  const own0 = groupsOf(v, type)[+slot.split('.')[1]]
  // 选了填哪一场考试，别的考试就不要出现
  if (type === 'exam') { const [x, y] = [examOf(a.text), examOf(own0?.fields.title ?? '')]; if (x && y && x !== y) return undefined }
  if (f.options.length) return a
  // 混进了别的条目里的数字
  if (f.kind !== 'long') {
    const nums = (gs: Group[]) => new Set(gs.flatMap((x) => everyField(x).flatMap(([, y]) => numbers(y))))
    const mine = nums(v.groups.filter((x) => x === own0 || x.type === 'basic'))
    const theirs = nums(v.groups.filter((x) => x !== own0 && x.type !== 'basic'))
    if (numbers(a.text).some((n) => !mine.has(n) && theirs.has(n))) return undefined
  }
  const at = findRef(v, a.text)
  if (!at || !away(at)) return a
  const own = own0 && everyField(own0).find(([, x]) => norm(x) === norm(a.text))
  return own ? { text: a.text, ref: `${slot}.${own[0].replace(/^~/, '')}` } : undefined
}

/** 用户改成了资料里已有的另一个值：说明字段对应关系记错了，直接修正记忆，不打扰用户 */
export function findRef(v: Vault, value: string): string | null {
  const want = norm(value)
  if (want.length < 2) return null
  for (const [k, x] of everyField(v.groups.find((g) => g.type === 'basic') ?? { fields: basicOf(v) })) if (norm(x) === want) return `basic.${k.replace(/^~/, '')}`
  for (const type of new Set(v.groups.map((g) => g.type))) {
    if (type === 'basic' || type === 'qa') continue
    const i = groupsOf(v, type).findIndex((g) => everyField(g).some(([, x]) => norm(x) === want))
    if (i >= 0) return `${type}.${i}.${everyField(groupsOf(v, type)[i]).find(([, x]) => norm(x) === want)![0].replace(/^~/, '')}`
  }
  return null
}
