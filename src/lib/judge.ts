// 模型给的答案能不能直接填：有依据、对得上才填，拿不准的交给用户选，凭空的丢掉
import type { Answered } from './ai.ts'
import { hasCjk, toEnglish, type Lang } from './lang.ts'
import { accepts, adapt, vague, type DocRef } from './match.ts'
import { norm } from './text.ts'
import type { Choice, FillPlan, PageField, Vault } from './types.ts'
import { basicOf, groupsOf, resolveRef } from './vault.ts'

/** 本地匹配的把握低于这个数就不直接填 */
export const SURE = 0.72

interface Ground { vault: Vault; docs: DocRef[]; known: string; note: string; lang: Lang }
/** 判断模型的回答能不能直接填。有依据、对得上的才填；其余只作为选项交给用户；凭空的数字、语言不对的丢掉 */
export function judge(f: PageField, answer: Answered | undefined, more: Answered[], g: Ground): { plan?: FillPlan; choices: Choice[] } {
  if (f.kind === 'file') {
    const d = g.docs[Number(answer?.text.match(/^#(\d+)$/)?.[1]) - 1]
    return { choices: [], ...(d && accepts(f.accept, d.name, d.mime) ? { plan: { fieldId: f.id, docId: d.id, confidence: 0.85, by: 'ai' as const } } : {}) }
  }
  const first = answer && ground(f, answer, g)
  if (first?.sure) return { choices: [], plan: { fieldId: f.id, value: first.value, ref: first.ref, confidence: 0.85, by: 'ai', ...(first.check ? { check: first.check } : {}) } }
  const all = [first, ...more.map((x) => ground(f, x, g))].flatMap((x) => (x ? [{ value: x.value, ...(x.ref ? { ref: x.ref } : {}) }] : []))
  return { choices: all.filter((x, i) => all.findIndex((y) => y.value === x.value) === i).slice(0, 4) }
}

function ground(f: PageField, a: Answered, { vault, known, note, lang }: Ground): { value: string; ref?: string; sure: boolean; check?: string } | null {
  let { text, ref } = a
  if (/^@\w+\./.test(text)) { ref = text.slice(1); text = '' } else if (/^[@#]/.test(text)) return null
  const source = ref && resolveRef(vault, ref)
  if (!source) ref = undefined
  if (!text) {
    if (!source) return null
    text = lang === 'en' && !f.options.length && f.kind !== 'date' ? toEnglish(vault, ref!, source) ?? '' : source
  }
  const value = text && adapt(f, text)
  if (!value || vague(f, value)) return null
  if (!f.options.length && lang === 'en' && hasCjk(value)) return null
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
  if (f.kind !== 'long' && lang === 'en' && hasCjk(source)) return { value, ref, sure: true, check: `由「${source.slice(0, 16)}」翻译` }
  return { value, ref, sure: false }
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
