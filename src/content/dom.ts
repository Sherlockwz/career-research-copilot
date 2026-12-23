// 在任意网页上找出可填写的控件，并推断它们的标签与所属区块
import type { FieldKind, PageField } from '../lib/types.ts'
import { QUALIFIED, sectionType } from '../lib/concepts.ts'
import { squash } from '../lib/text.ts'

export interface Control {
  id: string
  kind: FieldKind
  /** 主元素：输入框本身，或单选组的第一项 */
  el: HTMLElement
  /** 单选/多选的各选项元素，与 options 一一对应 */
  members: HTMLElement[]
  /** 组件外层容器：下拉、日期选择器等 */
  box: HTMLElement
  field: PageField
}

const FILLABLE = 'input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=reset]):not([type=image]),textarea,select,[contenteditable=""],[contenteditable=true],[contenteditable=plaintext-only],[role=combobox],[role=radiogroup],[role=radio],[role=checkbox]'
const SELECT_BOX = '.ant-select,.el-select,.ivu-select,.arco-select,.semi-select,.t-select,.n-select,.next-select,.rc-select,.v-select,.multiselect,.ud__select,[class*="select-wrapper"],[class*="Select-root"],[class*="select__control"]'
export const DATE_BOX = '.ant-picker,.el-date-editor,.ivu-date-picker,.arco-picker,.semi-datepicker,.t-date-picker,.n-date-picker,.next-date-picker,.react-datepicker-wrapper,.ud__picker,[class*="date-picker"],[class*="datepicker"]'
/** 永远不碰：密码、验证码、支付、搜索框 */
const FORBIDDEN = /密码|口令|验证码|校验码|安全码|动态码|信用卡|银行卡号|搜索|优惠码|password|passcode|captcha|verification code|verify code|one.?time|\botp\b|\bcvv\b|\bcvc\b|credit card|card number|\bsearch\b|coupon/i
const PLACEHOLDER = /^[-—\s]*(请|點|点击)?\s*(选择|輸入|输入|填写|选|please\s+select|select|choose|pick|enter)?[^a-z0-9\u4e00-\u9fff]*$|^(请选择|请输入|please select|select an? |choose |--)/i
const SEPARATOR = /^(至|到|-|~|–|—|\/|to|年|月|日|\*|:|：|\+)$/i
const SKIP_TAG = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'svg', 'OPTION', 'SELECT', 'TEXTAREA', 'INPUT', 'BUTTON', 'IFRAME'])

export function allRoots(root: Document | ShadowRoot = document): (Document | ShadowRoot)[] {
  const out = [root]
  for (const el of root.querySelectorAll<HTMLElement>('*')) {
    const s = el.shadowRoot ?? (el.localName.includes('-') ? chrome.dom?.openOrClosedShadowRoot?.(el) : null)
    if (s) out.push(...allRoots(s))
  }
  return out
}

function onScreen(el: Element | null): boolean {
  if (!el) return false
  const r = el.getBoundingClientRect()
  if (r.width < 3 || r.height < 3 || r.right + scrollX < 0 || r.bottom + scrollY < 0) return false
  const s = getComputedStyle(el)
  return s.visibility !== 'hidden' && s.display !== 'none'
}
const solid = (el: Element) => onScreen(el) && getComputedStyle(el).opacity !== '0'

/** 元素里的可读文字，跳过控件与按钮 */
function textOf(n: Node | null): string {
  if (!n) return ''
  if (n.nodeType === Node.TEXT_NODE) return n.textContent ?? ''
  if (!(n instanceof Element) || SKIP_TAG.has(n.tagName) || n.getAttribute('aria-hidden') === 'true') return ''
  if (n instanceof HTMLElement && n.offsetParent === null && getComputedStyle(n).display === 'none') return ''
  return [...n.childNodes].map(textOf).join(' ')
}
const readable = (n: Node | null) => squash(textOf(n)).slice(0, 160)
const parentOf = (el: Element): Element | null => el.parentElement ?? ((el.getRootNode() as ShadowRoot).host ?? null)
const hasControl = (el: Element) => el.matches(FILLABLE) || !!el.querySelector(FILLABLE)

function byIds(el: Element, attr: string): string {
  const root = el.getRootNode() as Document | ShadowRoot
  return squash((el.getAttribute(attr) ?? '').split(/\s+/).filter(Boolean).map((id) => readable(root.getElementById(id))).join(' '))
}

// 上传按钮自己的文字，不是字段名
const UPLOAD_TEXT = /^[+＋\s]*(点击|点此|立即|本地|重新)?(上传|选择|浏览|添加)?(文件|附件|本地文件)?(\.{3}|…)?$|^(click to )?(upload|browse|choose|select|attach)( an?| your)?( files?)?(\.{3}|…)?$/i

function headerCell(cell: HTMLTableCellElement): string {
  const table = cell.closest('table')
  const row = cell.parentElement as HTMLTableRowElement
  const head = table?.rows[0]
  if (!head || head === row || hasControl(head)) return ''
  return readable(head.cells[cell.cellIndex] ?? null)
}

const ownText = (el: HTMLElement) => {
  const p = (el as HTMLInputElement).placeholder ?? el.getAttribute('data-placeholder') ?? ''
  return p && !PLACEHOLDER.test(p) ? p : ''
}

function nearbyLabel(start: HTMLElement, depth = 0): string {
  let node: Element | null = start
  for (let level = 0; node && level < 8; level++) {
    for (let s: ChildNode | null = node.previousSibling; s; s = s.previousSibling) {
      if (s instanceof Element && hasControl(s)) {
        // 「开始 ~ 结束」「年 / 月」共用一个标签
        const inner = s.matches(FILLABLE) ? s : s.querySelector(FILLABLE)
        const together = (parentOf(node)?.querySelectorAll(FILLABLE).length ?? 9) <= 3
        if (depth < 3 && level < 3 && together && inner && !ownText(start)) return nearbyLabel(inner as HTMLElement, depth + 1)
        return ''
      }
      const t = readable(s)
      if (!t || SEPARATOR.test(t) || UPLOAD_TEXT.test(t) || !/[a-z\u4e00-\u9fff]/i.test(t)) continue
      return t.length <= 100 ? t : t.slice(-100)
    }
    const parent = parentOf(node)
    if (!parent) return ''
    if (parent instanceof HTMLTableCellElement) {
      const prev = parent.previousElementSibling
      if (!prev || hasControl(prev) || !readable(prev)) {
        const h = headerCell(parent)
        if (h) return h
      }
    }
    // 浮动标签：label 写在输入框后面
    const after = parent.querySelectorAll(':scope > label')
    if (after.length === 1 && parent.querySelectorAll(FILLABLE).length === 1) return readable(after[0])
    if (parent === document.body || parent.localName === 'form') return ''
    node = parent
  }
  return ''
}

function labelOf(el: HTMLElement, box: HTMLElement, group: boolean): string {
  const root = el.getRootNode() as Document | ShadowRoot
  if (group) {
    const g = el.closest('[role=radiogroup],[role=group],fieldset')
    const t = g && (byIds(g, 'aria-labelledby') || g.getAttribute('aria-label') || readable(g.querySelector(':scope > legend')))
    // 从第一个选项往前找，组标签常与选项同在一个容器里
    return t ? squash(t) : nearbyLabel(el.closest('label') ?? el)
  }
  const refer = byIds(el, 'aria-labelledby')
  if (refer && !PLACEHOLDER.test(refer)) return refer
  if (el.id) {
    const l = readable(root.querySelector(`label[for="${CSS.escape(el.id)}"]`))
    if (l) return l
  }
  const wrap = el.closest('label')
  if (wrap && wrap.querySelectorAll(FILLABLE).length === 1) {
    const t = readable(wrap)
    if (t && !UPLOAD_TEXT.test(t)) return t
  }
  const near = nearbyLabel(wrap && el.matches('[type=file]') ? wrap : box)
  if (near) return near
  const aria = el.getAttribute('aria-label') ?? ''
  return (aria && !PLACEHOLDER.test(aria) ? aria : '') || el.title || ''
}

const HEADING = 'h1,h2,h3,h4,h5,h6,legend,[role=heading],[class*="title" i],[class*="header" i],[class*="heading" i]'

function sectionOf(el: HTMLElement, label: string): string {
  let nearest = ''
  // 同级标题互相隔断：「紧急联系人」下的字段不能越过它归到上一个「基本信息」
  const passed = new Set<string>()
  for (let node: Element | null = el, i = 0; node && node !== document.body && i < 14; node = parentOf(node), i++) {
    for (let s = node.previousElementSibling; s; s = s.previousElementSibling) {
      if (hasControl(s)) continue
      const h = s.matches(HEADING) ? s : [...s.querySelectorAll(HEADING)].at(-1)
      const t = h ? readable(h) : ''
      if (!h || !t || t.length > 40 || t === label) continue
      const level = `${h.tagName}.${h.className}`
      if (passed.has(level)) continue
      if (sectionType(t) || QUALIFIED.test(t)) return t
      passed.add(level)
      nearest ||= t
    }
  }
  return nearest
}

const isPlaceholderOption = (o: HTMLOptionElement) => o.disabled || (!o.value && (!o.text.trim() || PLACEHOLDER.test(o.text.trim())))

function optionText(el: HTMLElement): string {
  const aria = byIds(el, 'aria-labelledby') || el.getAttribute('aria-label')
  if (aria) return squash(aria)
  if (el.id) {
    const l = readable((el.getRootNode() as Document).querySelector(`label[for="${CSS.escape(el.id)}"]`))
    if (l) return l
  }
  const wrap = el.closest('label')
  if (wrap) return readable(wrap)
  if (!(el instanceof HTMLInputElement)) return readable(el)
  for (let s = el.nextSibling; s; s = s.nextSibling) {
    if (s instanceof Element && hasControl(s)) break
    const t = readable(s)
    if (t) return t
  }
  return el.value
}

const ids = new WeakMap<Element, string>()
let next = 0
const idOf = (el: Element) => ids.get(el) ?? (ids.set(el, String(next++)), String(next - 1))

export function shownValue(c: Pick<Control, 'kind' | 'el' | 'box' | 'members'>, options: string[]): string {
  const { el } = c
  switch (c.kind) {
    case 'radio':
    case 'checkbox':
      return c.members.flatMap((m, i) => ((m as HTMLInputElement).checked || m.getAttribute('aria-checked') === 'true' ? [options[i]] : [])).join('|')
    case 'file':
      return [...((el as HTMLInputElement).files ?? [])].map((f) => f.name).join('|')
    case 'select': {
      const s = el as HTMLSelectElement
      const o = s.selectedOptions[0]
      return o && !isPlaceholderOption(o) ? squash(o.text) : ''
    }
    case 'combo': {
      const picked = [...c.box.querySelectorAll('[class*="selection-item"],[class*="singleValue"],[class*="single-value"],[class*="selected-item"],[class*="view-value"]')]
        .filter((x) => !x.matches('.is-transparent') && !x.parentElement?.closest('[class*="selection-item"],[class*="selected-item"]'))
        .map(readable).filter((x) => x && !PLACEHOLDER.test(x))
      const t = picked.join('|') || (el as HTMLInputElement).value || ''
      if (t) return t
      if (el instanceof HTMLInputElement) return ''
      const own = readable(el)
      return PLACEHOLDER.test(own) ? '' : own
    }
    default:
      return el.isContentEditable ? squash(el.innerText) : (el as HTMLInputElement).value ?? ''
  }
}

export function collect(): Control[] {
  const out: Control[] = []
  const used = new Set<Element>()

  for (const root of allRoots()) {
    const els = [...root.querySelectorAll<HTMLElement>(FILLABLE)]
    for (const el of els) {
      if (used.has(el)) continue
      const input = el instanceof HTMLInputElement ? el : null
      const type = input?.type ?? ''
      if (['password', 'range', 'color'].includes(type)) continue
      // 组件库的下拉框内部也用 type=search
      if (type === 'search' && !el.closest(SELECT_BOX)) continue
      if ((el as HTMLInputElement).disabled || el.getAttribute('aria-disabled') === 'true') continue
      if (el.closest('[role=search],[data-zhitian]')) continue

      let kind: FieldKind = 'text'
      let box: HTMLElement = el
      let members: HTMLElement[] = []
      let options: string[] = []
      const role = el.getAttribute('role')

      if (type === 'radio' || type === 'checkbox' || role === 'radio' || role === 'checkbox' || role === 'radiogroup') {
        const multi = type === 'checkbox' || role === 'checkbox'
        kind = multi ? 'checkbox' : 'radio'
        const sel = multi ? 'input[type=checkbox],[role=checkbox]' : 'input[type=radio],[role=radio]'
        const one = role === 'radiogroup' ? el.querySelector<HTMLElement>(sel) : el
        if (!one) continue
        const nm = (one as HTMLInputElement).name
        const native = one instanceof HTMLInputElement
        if (native && nm && !(multi && root.querySelectorAll(`input[type=checkbox][name="${CSS.escape(nm)}"]`).length < 2)) {
          const form = (one as HTMLInputElement).form
          members = els.filter((x) => x instanceof HTMLInputElement && x.type === (one as HTMLInputElement).type && x.name === nm && x.form === form)
        } else {
          let g: Element | null = one.closest('[role=radiogroup],[role=group],fieldset')
          for (let p = parentOf(one), i = 0; !g && p && i < 4; p = parentOf(p), i++) if (p.querySelectorAll(sel).length > 1) g = p
          members = g ? [...g.querySelectorAll<HTMLElement>(sel)].filter((x) => !x.parentElement?.closest('[role=radio],[role=checkbox]')) : [one]
        }
        members.forEach((m) => used.add(m))
        used.add(el)
        // 单个勾选框多是「我已阅读并同意」，必须由本人勾选
        if (members.length < 2) continue
        if (!members.some((m) => onScreen(m) || onScreen(m.closest('label')) || onScreen(m.parentElement))) continue
        options = members.map(optionText)
        let common: Element = members[0]
        while (parentOf(common) && !members.every((m) => common.contains(m))) common = parentOf(common)!
        box = common as HTMLElement
      } else if (type === 'file') {
        kind = 'file'
        let p: Element | null = el
        let seen = false
        for (let i = 0; p && i < 5 && !seen; i++, p = parentOf(p)) seen = onScreen(p)
        if (!seen) continue
      } else if (el instanceof HTMLSelectElement) {
        kind = 'select'
        const skin = el.nextElementSibling as HTMLElement | null
        const skinned = !!skin && /select2|chosen|nice-select|selectize|bootstrap-select/i.test(skin.className) && onScreen(skin)
        if (!solid(el) && !skinned) continue
        options = [...el.options].filter((o) => !isPlaceholderOption(o)).map((o) => squash(o.text))
      } else {
        const date = el.closest<HTMLElement>(DATE_BOX)
        const sel = el.closest<HTMLElement>(SELECT_BOX)
        const combo = role === 'combobox' || el.getAttribute('aria-haspopup') === 'listbox' || el.getAttribute('aria-autocomplete') === 'list' || !!sel
        if (date) {
          kind = 'date'
          if (!onScreen(date)) continue
        } else if (combo) {
          kind = 'combo'
          box = sel ?? el
          if (used.has(box) || !onScreen(box)) continue
          used.add(box)
          box.querySelectorAll(FILLABLE).forEach((x) => used.add(x))
          if (sel && !el.matches('input,textarea')) box = sel
        } else {
          if ((el as HTMLInputElement).readOnly || !solid(el)) continue
          if (el.getAttribute('aria-hidden') === 'true' || (el.tabIndex < 0 && input && /hp|honey|trap/i.test(input.name))) continue
          kind = type === 'date' || type === 'month' ? 'date' : el instanceof HTMLTextAreaElement || el.isContentEditable ? 'long' : 'text'
        }
      }
      used.add(el)

      const label = labelOf(members[0] ?? el, box, kind === 'radio' || kind === 'checkbox').replace(/\s*[*＊]\s*/g, ' ').replace(/[:：]\s*$/, '').trim()
      const placeholder = (el as HTMLInputElement).placeholder ?? ''
      const autocomplete = el.getAttribute('autocomplete') ?? ''
      const name = (el as HTMLInputElement).name || el.id || ''
      if (FORBIDDEN.test(`${label} ${placeholder}`) || /captcha|passw|\botp\b|verif.*code/i.test(name) || /^cc-|one-time-code/.test(autocomplete)) continue
      if (!label && !placeholder && !name) continue

      const c: Control = {
        id: idOf(members[0] ?? el), kind, el: members[0] ?? el, members, box,
        field: {
          id: '', kind, label: label.slice(0, 120), section: sectionOf(box, label), name: name.slice(0, 60), placeholder: placeholder.slice(0, 80), autocomplete,
          inputType: type, options, required: (el as HTMLInputElement).required || el.getAttribute('aria-required') === 'true',
          maxLength: (el as HTMLInputElement).maxLength > 0 ? (el as HTMLInputElement).maxLength : 0, accept: input?.accept ?? '', value: '', ours: false,
        },
      }
      c.field.id = c.id
      c.field.value = shownValue(c, options)
      out.push(c)
    }
  }
  return out
}

/** 分析页面时用的正文：去掉导航与控件 */
export function mainText(limit: number): string {
  const pick = [document.querySelector('main'), document.querySelector('article'), document.body].filter(Boolean) as HTMLElement[]
  const texts = pick.map((r) => {
    const drop = new Set(r.querySelectorAll('nav,header,footer,aside'))
    const walk = (n: Node): string => {
      if (n.nodeType === Node.TEXT_NODE) return n.textContent ?? ''
      if (!(n instanceof HTMLElement) || SKIP_TAG.has(n.tagName) || drop.has(n) || getComputedStyle(n).display === 'none') return ''
      const t = [...n.childNodes].map(walk).join('')
      return /^(P|DIV|LI|SECTION|ARTICLE|H[1-6]|TR|BR|DD|DT|UL|OL)$/.test(n.tagName) ? `\n${t}\n` : t
    }
    return walk(r).replace(/[ \t\u00a0]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim()
  })
  return (texts.find((t) => t.length > 200) ?? texts.at(-1) ?? '').slice(0, limit)
}
