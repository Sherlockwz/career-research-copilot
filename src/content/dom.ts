// 在任意网页上找出可填写的控件，并推断它们的标签与所属区块
import { foldsOf, late } from './fold.ts'
import { mark } from '../lib/pics.ts'
import type { FieldKind, GroupType, PageField } from '../lib/types.ts'
import { QUALIFIED, sectionType } from '../lib/concepts.ts'
import { LANG_RULE } from '../lib/lang.ts'
import { norm, squash } from '../lib/text.ts'

export interface Control {
  id: string
  kind: FieldKind
  /** 主元素：输入框本身，或单选组的第一项 */
  el: HTMLElement
  /** 单选/多选的各选项元素，与 options 一一对应 */
  members: HTMLElement[]
  /** 组件外层容器：下拉、日期选择器等 */
  box: HTMLElement
  /** 原生下拉框被藏起来时，页面上真正看得见的那一个 */
  skin?: HTMLElement
  field: PageField
}

const FILLABLE = 'input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=reset]):not([type=image]),textarea,select,[contenteditable=""],[contenteditable=true],[contenteditable=plaintext-only],[role=combobox],[aria-haspopup=listbox],[role=radiogroup],[role=radio],[role=checkbox]'
const SELECT_BOX = '.ant-select,.el-select,.ivu-select,.arco-select,.semi-select,.t-select,.n-select,.next-select,.rc-select,.v-select,.multiselect,.ud__select,[class*="select-wrapper"],[class*="Select-root"],[class*="select__control"]'
export const DATE_BOX = '.ant-picker,.el-date-editor,.ivu-date-picker,.arco-picker,.semi-datepicker,.t-date-picker,.n-date-picker,.next-date-picker,.react-datepicker-wrapper,.ud__picker,[class*="date-picker"],[class*="datepicker"]'
/** 正在填写：旁边的识别先停一停 */
export const doing = { on: false }
/** 永远不碰：密码、验证码、支付、搜索框 */
const FORBIDDEN = /密码|口令|验证码|校验码|安全码|动态码|信用卡|银行卡号|搜索|优惠码|password|passcode|captcha|verification code|verify code|one.?time|\botp\b|\bcvv\b|\bcvc\b|credit card|card number|\bsearch\b|coupon/i
const PLACEHOLDER = /^[-—\s]*(请|點|点击)?\s*(选择|輸入|输入|填写|选|please\s+select|select|choose|pick|enter)?[^a-z0-9\u4e00-\u9fff]*$|^(请选择|请输入|please select|select an? |choose |--)/i
/** 没有任何语义标记的自绘下拉框，只能靠「请选择」认出来 */
const CHOOSE = /^[-—\s]*(请选择|請選擇|请选|点击选择|please (select|choose)|choose|select)([\s:：.…-]*|\s*.{1,12}|\s+(an?|one|your|the)\s.{1,20})$/i
const DRAWN = '[class*="select" i],[class*="dropdown" i],[class*="picker" i],[class*="combo" i]'
const DATEISH = /日期|时间|年月|生日|\bdate\b|birth|\bdob\b|laydate|wdate|date-?pick|datetime|calendar/i
const SEPARATOR = /^(至|到|-|~|–|—|\/|to|年|月|日|\*|:|：|\+)$/i
const SKIP_TAG = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'svg', 'OPTION', 'SELECT', 'TEXTAREA', 'INPUT', 'BUTTON', 'IFRAME'])

let roots: { at: number; xs: (Document | ShadowRoot)[] } | undefined
/** 页面和里面的 Shadow DOM。要把所有元素走一遍，同一次识别里不重复走 */
export function allRoots(): (Document | ShadowRoot)[] {
  if (!roots || performance.now() - roots.at > 400) { const xs = findRoots(document); roots = { at: performance.now(), xs } }
  return roots.xs.filter((r) => r === document || (r as ShadowRoot).host.isConnected)
}
function findRoots(root: Document | ShadowRoot): (Document | ShadowRoot)[] {
  const out = [root]
  for (const el of root.querySelectorAll<HTMLElement>('*')) {
    const s = el.shadowRoot ?? (el.localName.includes('-') ? chrome.dom?.openOrClosedShadowRoot?.(el) : null)
    if (s) out.push(...findRoots(s))
  }
  return out
}

export function onScreen(el: Element | null): boolean {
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
// 图标字体用的是私有区字符，不算文字
const readable = (n: Node | null) => squash(textOf(n).replace(/[\ue000-\uf8ff]/g, '')).slice(0, 160)
const parentOf = (el: Element): Element | null => el.parentElement ?? ((el.getRootNode() as ShadowRoot).host ?? null)
const hasControl = (el: Element) => el.matches(FILLABLE) || !!el.querySelector(FILLABLE)

function byIds(el: Element, attr: string): string {
  const root = el.getRootNode() as Document | ShadowRoot
  return squash((el.getAttribute(attr) ?? '').split(/\s+/).filter(Boolean).map((id) => readable(root.getElementById(id))).join(' '))
}

// 上传按钮自己的文字，不是字段名
const UPLOAD_TEXT = /^[+＋\s]*(点击|点此|立即|本地|重新)?(上传|选择|浏览|添加)?(文件|附件|本地文件)?(\.{3}|…)?$|^(click to |please )?(upload|browse|choose|select|attach|add)( an?| your| the)?( files?| attachments?| documents?)?(\.{3}|…)?$/i
const DROP_TEXT = /点击.{0,8}拖|拖(拽|到|放|入|动).{0,12}(文件|附件|上传|这里|此处|此区域)|文件.{0,6}拖|(drag|drop).{0,24}(file|here)|(file|here).{0,20}drop/i
const isUpload = (t: string) => UPLOAD_TEXT.test(t) || (t.length < 90 && DROP_TEXT.test(t))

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
      if (!t || SEPARATOR.test(t) || isUpload(t) || !/[a-z\u4e00-\u9fff]/i.test(t)) continue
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
  if (refer && !PLACEHOLDER.test(refer) && !(el.matches('[type=file]') && isUpload(refer))) return refer
  if (el.id) {
    const l = readable(root.querySelector(`label[for="${CSS.escape(el.id)}"]`))
    if (l && !(el.matches('[type=file]') && isUpload(l))) return l
  }
  const wrap = el.closest('label')
  if (wrap && wrap.querySelectorAll(FILLABLE).length === 1) {
    const t = readable(wrap)
    if (t && !isUpload(t)) return t
  }
  // 画出来的下拉框紧跟在原生的后面时，从原生的那个往前找，免得把它当成别的控件
  if (el instanceof HTMLSelectElement && box !== el && el.parentElement === box.parentElement && el.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING) box = el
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

/** layui、select2、chosen、bootstrap-select 等把原生下拉框藏起来，另画一个。找出看得见的那个 */
export function skinOf(sel: HTMLSelectElement): HTMLElement | null {
  const drawn = (el: Element | null): el is HTMLElement =>
    el instanceof HTMLElement && onScreen(el) && !el.matches('label,select') && !el.querySelector('select') &&
    (/select|dropdown|combo|chosen|picker|choice/i.test(el.className) || !!el.querySelector('input[readonly],[role=combobox],[aria-haspopup]'))
  for (const el of [sel.nextElementSibling, sel.previousElementSibling, sel.nextElementSibling?.nextElementSibling ?? null]) if (drawn(el)) return el
  const p = sel.parentElement
  return p && /select|dropdown|combo|picker/i.test(p.className) && onScreen(p) && p.querySelectorAll('select').length === 1 ? p : null
}

/** 上传框附近往往只有一个区块标题或一个「上传」按钮，尽量说清楚它要什么 */
function fileLabel(el: HTMLElement, near: string, section: string, accept: string): string {
  if (near && near !== section) return near
  let text = ''
  for (let p = parentOf(el), i = 0; p && i < 5 && p.querySelectorAll(FILLABLE).length === 1; i++, p = parentOf(p)) {
    const buttons = [...p.querySelectorAll('button,[class*="btn"]')].map((b) => squash(b.textContent ?? ''))
    const t = squash([readable(p), ...buttons].join(' ').replace(/[\ue000-\uf8ff]/g, '').replace(section, ' '))
    if (t && t.length <= 120) text = t
  }
  return text || (/image|jpe?g|png/i.test(accept) ? '图片' : '附件')
}

/** 上传框旁边的说明，例如「请上传加盖公章的成绩单」 */
function fileHint(el: HTMLElement, label: string): string {
  let text = ''
  for (let p = parentOf(el), i = 0; p && p !== document.body && i < 6 && p.querySelectorAll(FILLABLE).length === 1; i++, p = parentOf(p)) {
    const t = readable(p)
    if (t.length >= 160) return text || t
    text = t
  }
  return text === label ? '' : text
}

/** 大文本框旁边写着的字数限制，例如「Max. 100 words」 */
function sizeHint(el: HTMLElement): string {
  for (let p = parentOf(el), i = 0; p && p !== document.body && i < 5 && p.querySelectorAll(FILLABLE).length === 1; i++, p = parentOf(p)) {
    const m = readable(p).match(/.{0,40}\d[\d,]*\s*-?\s*(words?|characters?|chars?|字符|个字|汉字|字|单词|个词)(?![a-z\u4e00-\u9fff]{3}).{0,24}/i)
    if (m) return m[0].trim()
  }
  return ''
}

/** 没写 accept 时，从旁边的说明里看要什么格式，例如「uploaded in PDF format」 */
function hintedFormats(el: HTMLElement): string {
  for (let p = parentOf(el), i = 0; p && i < 4 && p.querySelectorAll(FILLABLE).length <= 2; i++, p = parentOf(p)) {
    const t = readable(p).toLowerCase()
    if (!/格式|format|支持|only|仅限|类型/.test(t)) continue
    const got = [...new Set(t.match(/\b(pdf|docx?|jpe?g|png|zip|xlsx?|pptx?)\b/g) ?? [])]
    if (got.length) return got.map((x) => `.${x}`).join(',')
  }
  return ''
}

export const isPlaceholderOption = (o: HTMLOptionElement) => o.disabled || (!o.value && (!o.text.trim() || PLACEHOLDER.test(o.text.trim())))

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
  return el.title || el.value
}

const ids = new WeakMap<Element, string>()
let next = 0
/** 内嵌的框架换了一页，编号不能又从头来：不然上一页的结果会安到这一页的字段上 */
const salt = `${Math.round(performance.timeOrigin % 1e10).toString(36)}-`
/** 认出过的自绘下拉框：选好以后不再显示「请选择」，仍要认得 */
const drawn = new WeakSet<Element>()
export const plusId = (i: number) => `+${salt}${i}`
const idOf = (el: Element) => ids.get(el) ?? (ids.set(el, salt + next++), ids.get(el)!)

/** 画出来的下拉框上现在写着什么；看不出来返回 null */
function faceOf(skin: HTMLElement): string | null {
  const t = skin.querySelector('[class*="select-title"] input') ?? skin.querySelector('[class*="rendered"],[class*="chosen-single"],.current,[class*="filter-option"],[class*="selection-item"]') ?? skin.querySelector('input:not([type=hidden]):not([type=search]):not([class*="search"])')
  return t instanceof HTMLInputElement ? squash(t.value) : t ? readable(t) : null
}
/** 原生下拉框选上了，画面上却还是「请选择」：用户看到的是没选，就当没选 */
export function unseen(c: Pick<Control, 'el' | 'box' | 'members'> & { skin?: HTMLElement }): boolean {
  const s = c.el as HTMLSelectElement
  if (onScreen(s) && s.getBoundingClientRect().height > 8) return false
  const skin = c.skin?.isConnected ? c.skin : skinOf(s)
  const face = skin && faceOf(skin)
  if (face === null) return false
  const own = squash(s.selectedOptions[0]?.text ?? '')
  if (face && face === own) return false
  return !norm(face) || PLACEHOLDER.test(face) || [...s.options].some((o) => squash(o.text) === face && face !== own)
}
export function shownValue(c: Pick<Control, 'kind' | 'el' | 'box' | 'members'> & { skin?: HTMLElement }, options: string[]): string {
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
      return o && !isPlaceholderOption(o) && !unseen(c) ? squash(o.text) : ''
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

/** 只读的输入框：点开日历的当日期，点开列表的当下拉，纯展示的不碰 */
function pickerKind(el: HTMLInputElement): 'date' | 'combo' | null {
  const own = [el.className, el.id, el.name, el.placeholder, el.getAttribute('onclick'), el.getAttribute('onfocus'), el.hasAttribute('lay-key') || el.hasAttribute('laydate-id') ? 'laydate' : ''].join(' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ')
  if (DATEISH.test(own) || DATEISH.test(labelOf(el, el, false))) return 'date'
  let p: Element | null = el
  for (let i = 0; p && i < 3; i++, p = parentOf(p)) if (/select|picker|cascader|dropdown|combo/i.test(p.getAttribute('class') ?? '')) return 'combo'
  return CHOOSE.test(el.placeholder) ? 'combo' : null
}

/** 省市区后面跟着的那个框，写的是门牌街道 */
const DETAIL = /地址|住址|address/i
export function collect(): Control[] {
  const out: Control[] = []
  const used = new Set<Element>()

  for (const root of allRoots()) {
    const els = [...root.querySelectorAll<HTMLElement>(FILLABLE)]
    const skins = new Map<Element, HTMLElement>()
    for (const s of els) {
      const skin = s instanceof HTMLSelectElement && !solid(s) ? skinOf(s) : null
      if (!skin) continue
      skins.set(s, skin)
      skin.querySelectorAll(FILLABLE).forEach((x) => x !== s && used.add(x))
      if (skin.matches(FILLABLE)) used.add(skin)
    }
    // 自绘下拉框排进来，保持页面上的先后顺序
    for (const el of root.querySelectorAll<HTMLElement>(DRAWN)) {
      if (el.matches(FILLABLE) || el.querySelector(FILLABLE) || el.closest('nav,header,[role=navigation],[role=menu],[role=toolbar],button,a') || [...skins.values()].some((s) => s.contains(el))) continue
      if (!drawn.has(el)) {
        const r = el.getBoundingClientRect()
        if (r.height > 64 || r.width < 60 || !onScreen(el) || !CHOOSE.test(readable(el)) || [...el.querySelectorAll(DRAWN)].some((x) => onScreen(x) && CHOOSE.test(readable(x)))) continue
        drawn.add(el)
      } else if (!onScreen(el)) continue
      els.push(el)
    }
    els.sort((a, b) => (a === b ? 0 : a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))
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
        // 藏在页面最外层的，是某个按钮背后用的，由那个按钮来认
        for (let i = 0; p && p !== document.body && i < 5 && !seen; i++, p = parentOf(p)) seen = onScreen(p)
        if (!seen) continue
      } else if (el instanceof HTMLSelectElement) {
        kind = 'select'
        const skin = skins.get(el)
        // 透明的原生下拉框盖在外观上面，也能直接选
        if (!onScreen(el) && !skin) continue
        if (skin) box = skin
        options = [...el.options].filter((o) => !isPlaceholderOption(o)).map((o) => squash(o.text))
      } else {
        const date = el.closest<HTMLElement>(DATE_BOX)
        const sel = el.closest<HTMLElement>(SELECT_BOX)
        const combo = role === 'combobox' || el.getAttribute('aria-haspopup') === 'listbox' || el.getAttribute('aria-autocomplete') === 'list' || !!sel || drawn.has(el)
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
          if (!solid(el)) continue
          const fixed = (el as HTMLInputElement).readOnly ? pickerKind(el as HTMLInputElement) : 'text'
          if (!fixed) continue
          if (el.getAttribute('aria-hidden') === 'true' || (el.tabIndex < 0 && input && /hp|honey|trap/i.test(input.name))) continue
          kind = fixed !== 'text' ? fixed : type === 'date' || type === 'month' ? 'date' : el instanceof HTMLTextAreaElement || el.isContentEditable ? 'long' : 'text'
        }
      }
      used.add(el)

      let label = labelOf(members[0] ?? el, box, kind === 'radio' || kind === 'checkbox').replace(/\s*[*＊]\s*/g, ' ').replace(/[:：]\s*$/, '').trim()
      const placeholder = (el as HTMLInputElement).placeholder ?? ''
      const autocomplete = el.getAttribute('autocomplete') ?? ''
      const name = (el as HTMLInputElement).name || el.id || ''
      if (FORBIDDEN.test(`${label} ${placeholder}`) || /captcha|passw|\botp\b|verif.*code/i.test(name) || /^cc-|one-time-code/.test(autocomplete)) continue
      const section = sectionOf(box, kind === 'file' ? '' : label)
      if (kind === 'file') label = fileLabel(el, label, section, input?.accept ?? '')
      // 省、市、区几个下拉并排，只有一个标签
      const prev = out.at(-1)
      if (!label && prev?.kind === 'select' && (kind === 'select' || (kind === 'text' && !placeholder && DETAIL.test(prev.field.label)))) {
        let row: Element | null = box
        for (let i = 0; row && i < 4 && !row.contains(prev.box); i++) row = parentOf(row)
        if (row?.contains(prev.box) && row !== document.body && row.localName !== 'form' && row.querySelectorAll('label').length <= 1) label = prev.field.label
      }
      if (!label && !placeholder && !name) continue

      const c: Control = {
        id: idOf(members[0] ?? el), kind, el: members[0] ?? el, members, box, skin: skins.get(el),
        field: {
          id: '', kind, label: label.slice(0, 120), section, name: name.slice(0, 60), placeholder: placeholder.slice(0, 80), autocomplete,
          inputType: type, options, required: (el as HTMLInputElement).required || el.getAttribute('aria-required') === 'true',
          maxLength: (el as HTMLInputElement).maxLength > 0 ? (el as HTMLInputElement).maxLength : 0, accept: input?.accept || (kind === 'file' ? hintedFormats(el) : ''), value: '', ours: false,
        },
      }
      c.field.id = c.id
      if (kind === 'file') { const hint = fileHint(el, label); if (hint) c.field.hint = hint }
      if (kind === 'long') { const hint = sizeHint(el); if (hint) c.field.hint = hint }
      c.field.value = shownValue(c, options)
      out.push(c)
    }
  }
  return [...out, ...uploaders(out)]
}

// 平时没有上传框、点了按钮才临时建一个，或者只接受拖入的
const UP_BOX = 'button,a,[role=button],input[type=button],[class*="upload" i],[class*="drop" i],[class*="drag" i],[id*="upload" i],[id*="drop" i],[id*="drag" i],div'
const UP_TEXT = /上传|(选择|添加|浏览)(本地)?(文件|附件)|拖(拽|到|放|入|动)|\bupload\b|(choose|select|browse|add|attach)( an?| your)?( files?| attachments?| resume| cv)|(drag|drop).{0,24}(file|here)/i
const NOT_UP = /上传(记录|历史|说明|须知|日志|列表|中|失败|成功|人|者|时间|日期|进度|视频|作品集锦)|已上传|批量|下载|预览|模板|uploaded|uploading|upload (history|date|time)|download/i
const ABOUT_DOC = /简历|附件|证明|证书|证件|材料|成绩单|文件|照片|执照|作品|论文|获奖|resume|\bcv\b|document|transcript|attachment|certificate|cover letter|portfolio/i
const words = (el: Element) => squash((el.textContent ?? '').replace(/[\ue000-\uf8ff]/g, ''))
const UP_WORD = /上传|文件|附件|拖|upload|choose|select|browse|add|attach|drag|drop|file/i
/** 文字里提到上传的地方，连同外面几层。整页的 div 一个个取文字太慢，先圈出来 */
function aboutFiles(root: Document | ShadowRoot): Set<Element> {
  const out = new Set<Element>()
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let n = walk.nextNode(); n; n = walk.nextNode()) if (UP_WORD.test(n.nodeValue ?? '')) for (let p = n.parentElement; p && !out.has(p); p = p.parentElement) out.add(p)
  return out
}
function uploaders(out: Control[]): Control[] {
  const files = out.filter((c) => c.kind === 'file')
  const got: Control[] = []
  for (const root of allRoots()) { const marked = aboutFiles(root); for (const el of root.querySelectorAll<HTMLElement>(UP_BOX)) {
    if (!marked.has(el) && !(el.localName === 'input' || el.hasAttribute('aria-label'))) continue
    if (got.some((c) => c.box.contains(el)) || el.closest('nav,header,footer,[role=navigation],[role=menu],[data-zhitian]') || (el.localName === 'div' && el.childElementCount > 6) || el.querySelector(FILLABLE)) continue
    if (el instanceof HTMLAnchorElement && /^https?:/.test(el.href) && el.href.split('#')[0] !== location.href.split('#')[0]) continue
    const own = squash(words(el) || (el as HTMLInputElement).value || el.getAttribute('aria-label') || '')
    if (!own || own.length > 120 || !UP_TEXT.test(own) || (el.localName === 'div' && !DROP_TEXT.test(own) && !/btn|button|upload/i.test(`${el.className} ${el.id}`)) || NOT_UP.test(own) || !onScreen(el) || (el as HTMLButtonElement).disabled) continue
    if ([...el.querySelectorAll<HTMLElement>(UP_BOX)].some((x) => onScreen(x) && UP_TEXT.test(words(x)))) continue
    // 旁边已经有真正的上传框
    let p: Element | null = el
    let near = false
    for (let i = 0; p && i < 4 && !near; i++, p = parentOf(p)) {
      if (p.querySelectorAll(FILLABLE).length > 1) break
      near = files.some((c) => p!.contains(c.el))
    }
    if (near) continue
    // 真正能点的是最里面那一层
    let inner = el
    for (let deep = true; deep;) { const k = [...inner.children].find((x): x is HTMLElement => x instanceof HTMLElement && onScreen(x) && UP_TEXT.test(words(x))); deep = !!k; if (k) inner = k }
    const label = (nearbyLabel(el) || own).replace(/\s*[*＊]\s*/g, ' ').replace(/[:：]\s*$/, '').trim()
    const section = sectionOf(el, '')
    if (!out.length && !el.closest('form') && !ABOUT_DOC.test(`${label} ${own} ${section}`)) continue
    const c: Control = { id: idOf(el), kind: 'file', el: inner, members: [inner], box: el, field: { id: '', kind: 'file', label: label.slice(0, 120), section, name: el.id.slice(0, 60), placeholder: '', autocomplete: '', inputType: 'file', options: [], required: false, maxLength: 0, accept: hintedFormats(el), value: '', ours: false } }
    c.field.id = c.id
    if (own !== label) c.field.hint = own
    got.push(c)
  } }
  return got
}

const ADD_TEXT = /^[+＋\s]*(点击|继续|再)?(添加|新增|增加|加一|添一|add)(\s*(another|more|new|an?|一|新的?|更多))?\s*[条段项个份行]?/i
const NOT_ADD = /附件|文件|图片|照片|上传|购物车|收藏|好友|关注|日历|提交|保存|下一步|字段|标签|备注|file|upload|attach|image|photo|cart|friend|calendar|favou?rite|submit|save|next|comment|note/i
const ADD_CLASS = /(^|[-_\s])(add|plus|xinzeng|tianjia|addition)([-_\s]|$)|add(btn|button|item|row)|(btn|button|icon)add/i
const MANY = new Set<GroupType>(['education', 'work', 'internship', 'project', 'research', 'award', 'certificate', 'publication', 'exam', 'language', 'family'])
export const DIALOG = '[role=dialog],[aria-modal=true],dialog[open],.layui-layer-page,.layui-layer-iframe,.el-dialog,.el-drawer,.ant-modal,.ant-drawer,[class*="modal" i],[class*="dialog" i],[class*="drawer" i],[class*="popup" i]'

/** 开着的弹窗里有输入框时，只看弹窗里的 */
export const openDialog = (): HTMLElement | null => [...document.querySelectorAll<HTMLElement>(DIALOG)].filter((x) => !x.closest('[data-zhitian]') && onScreen(x) && x.querySelector(FILLABLE) && /fixed|absolute/.test([x, x.parentElement, x.parentElement?.parentElement].map((y) => (y ? getComputedStyle(y).position : '')).join())).at(-1) ?? null

/** 「项目经历 ＋」「添加一段实习」这样的按钮，和它属于哪一类经历 */
export function adders(): { el: HTMLElement; type: GroupType; section: string; text: string; off: boolean; loose?: boolean }[] {
  const out: ReturnType<typeof adders> = []
  const dialog = openDialog()
  const blank = ![...document.querySelectorAll<HTMLElement>(FILLABLE)].some((x) => !x.closest('nav,header,footer,[role=search],[data-zhitian]') && onScreen(x))
  for (const el of document.querySelectorAll<HTMLElement>('button,a,[role=button],input[type=button],[onclick],[class*="add" i],[class*="plus" i],[class*="btn" i]')) {
    if (el.closest('nav,[role=navigation],[data-zhitian],[class*="number" i],[class*="upload" i],label') || el.querySelector(FILLABLE) || !onScreen(el)) continue
    if ((el as HTMLButtonElement).disabled || el.getAttribute('type') === 'submit') continue
    // 会跳走的链接：只有这一页没有别的要填、又在同一个网站里，才算「添加」
    const leaves = el instanceof HTMLAnchorElement && !/^(#.*|javascript:.*|)$/i.test((el.getAttribute('href') ?? '').trim())
    if (leaves && (!blank || (el as HTMLAnchorElement).origin !== location.origin)) continue
    const words = squash((el.textContent || (el as HTMLInputElement).value || '').replace(/[\ue000-\uf8ff]/g, '')) || el.title || el.getAttribute('aria-label') || ''
    if (words.length > 24 || NOT_ADD.test(words)) continue
    const bare = !words || /^[+＋]$/.test(words)
    if (leaves && bare) continue
    if (!(bare ? /^[+＋]$/.test(words) || ADD_CLASS.test(`${el.className} ${el.id}`) || !!el.querySelector('[class*="plus" i],[class*="add" i]') : ADD_TEXT.test(words))) continue
    let section = sectionType(words.replace(ADD_TEXT, '')) ? words.replace(ADD_TEXT, '') : ''
    let box: Element | null = null
    for (let p: Element | null = el, i = 0; p && i < 5 && p !== document.body; p = parentOf(p), i++) {
      const t = readable(p)
      if (p.querySelectorAll(FILLABLE).length || t.length > 40) break
      if (!section && sectionType(t)) section = t
      box = p
    }
    if (!section) section = sectionOf(el, '')
    const sure = sectionType(section)
    // 只写着「添加」、看不出加什么的，先记下，由用户或模型说明
    const loose = !sure || !MANY.has(sure)
    if (loose && (bare || out.filter((x) => x.loose).length > 2 || out.some((x) => x.el.contains(el) || el.contains(x.el)))) continue
    const type = loose ? 'other' : sure
    // 同一个按钮套了几层，留最里面能点的；同一类只留一个
    const had = loose ? -1 : out.findIndex((x) => x.type === type)
    // 开着弹窗时，后面的按钮不能点，但仍要从那里看哪几段已经存过
    const off = !!dialog && !dialog.contains(el)
    if (had >= 0) { if (out[had].el.contains(el) && el.matches('button,a,[role=button],input')) out[had].el = el; else if (/^(basic)$/.test(type)) continue; continue }
    // 这一块里已经保存成文字的内容
    let area: Element | null = box ?? el
    while (area && parentOf(area) && parentOf(area) !== document.body && readable(area).length < 60) {
      const up: Element = parentOf(area)!
      if ([...up.querySelectorAll(HEADING)].some((h) => { const t = sectionType(readable(h)); return t && t !== type && MANY.has(t) })) break
      area = up
    }
    out.push({ el, type, section, text: squash((area as HTMLElement | null)?.innerText ?? '').slice(0, 3000), off, ...(loose ? { loose, section: squash(`${words} ${section}`).slice(0, 80) } : {}) })
  }
  // 整页只有一个「添加」：页面大标题说的就是它
  const h = [...document.querySelectorAll<HTMLElement>('h1,h2')].filter((x) => onScreen(x) && !x.closest('nav,header,footer,aside,[data-zhitian]')).map((x) => readable(x)).find((t) => { const k = sectionType(t); return !!k && MANY.has(k) })
  if (out.length === 1 && !dialog) return [{ ...out[0], ...(blank ? { text: squash(document.body.innerText).slice(0, 6000) } : {}), ...(h && out[0].loose ? { type: sectionType(h)!, section: h, loose: false } : {}) }]
  return out
}

/** 页面上专门说明用什么语言填写的句子 */
let rules: { at: number; where: string; xs: string[] } | undefined
export function langRules(): string[] {
  // 要把整页文字看一遍，而说明不常变
  if (rules && rules.where === location.href && Date.now() - rules.at < 15_000) return rules.xs
  const xs = readRules()
  rules = { at: Date.now(), where: location.href, xs }
  return xs
}
function readRules(): string[] {
  const out = new Set<string>()
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  for (let n = walk.nextNode(); n && out.size < 4; n = walk.nextNode()) {
    if (!/chinese|english|中文|英文|汉字/i.test(n.textContent ?? '')) continue
    const p = n.parentElement
    if (!p || SKIP_TAG.has(p.tagName) || p.closest('label,[data-zhitian]') || !onScreen(p)) continue
    for (const s of squash(p.innerText).split(/(?<=[.!?。！？；;])\s*/)) if (s.length < 240 && LANG_RULE.test(s)) out.add(s)
  }
  return [...out].slice(0, 4)
}

/** 分析页面时用的正文：去掉导航与控件 */
export function mainText(limit: number): string {
  const pick = [document.querySelector('main'), document.querySelector('article'), document.body].filter(Boolean) as HTMLElement[]
  const texts = pick.map((r) => {
    const { panels, titles } = foldsOf(r)
    const drop = new Set(r.querySelectorAll('nav,header,footer,aside'))
    const walk = (n: Node): string => {
      if (n.nodeType === Node.TEXT_NODE) return n.textContent ?? ''
      if (!(n instanceof HTMLElement) || (SKIP_TAG.has(n.tagName) && !titles.has(n)) || drop.has(n) || (getComputedStyle(n).display === 'none' && !panels.has(n))) return ''
      const more = late.get(n)
      const t = [...n.childNodes].map(walk).join('') + (more ? `\n${walk(more)}` : '')
      if (titles.has(n)) return `\n${t}\n`
      return /^(P|DIV|LI|SECTION|ARTICLE|H[1-6]|TR|BR|DD|DT|UL|OL)$/.test(n.tagName) ? `\n${t}\n` : t
    }
    return walk(r).replace(/[ \t\u00a0]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim()
  })
  return (texts.find((t) => t.length > 200) ?? texts.at(-1) ?? '').slice(0, limit)
}

/** 整理页面用：保留标题、列表、表格、代码和链接的层次，去掉导航与控件 */
export const mainRoot = () => ([document.querySelector('main'), document.querySelector('article'), document.body].filter(Boolean) as HTMLElement[]).find((r) => r.innerText.trim().length > 200) ?? document.body
/** 正文里值得留下的图片：够大，不是图标、头像、广告条 */
export function pageImages(): { src: string; alt: string; w: number; h: number; main: boolean }[] {
  const seen = new Set<string>()
  const root = mainRoot()
  const out = [...root.querySelectorAll('img')].flatMap((el) => {
    const src = el.currentSrc || el.src
    const r = el.getBoundingClientRect()
    const [w, h] = [el.naturalWidth || r.width, el.naturalHeight || r.height]
    if (!/^(https?:|data:image|blob:)/.test(src) || seen.has(src) || w < 160 || h < 100 || r.width < 90 || r.height < 60 || w / h > 6 || h / w > 6) return []
    if (el.closest('nav,header,footer,aside,[role=banner],[role=navigation],button') || /avatar|logo|icon|sprite|emoji|banner|qrcode|\bad[s_-]?\b|头像/i.test(`${el.className} ${el.id} ${el.alt} ${src.startsWith('data:') ? '' : new URL(src).pathname}`)) return []
    seen.add(src)
    const alt = squash(el.closest('figure')?.querySelector('figcaption')?.textContent || el.alt || '').slice(0, 60)
    // 点了去别的页面的多半是推荐；没有说明、又不在文章里的多半是装饰
    const link = el.closest('a')?.href
    const away = !!link && link !== src && !/\.(png|jpe?g|gif|webp|svg)([?#]|$)/i.test(link)
    return [{ src, alt, w, h, main: r.width >= 280 && r.height >= 150 && !away && (!!alt || !!el.closest('figure,article')) }]
  })
  return out.slice(0, 24)
}
/** pics 是要标出位置的图片地址，按顺序编号 */
export function pageMarkdown(limit: number, pics: string[] = []): string {
  const root = mainRoot()
  const { panels, titles } = foldsOf(root)
  const skip = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'svg', 'NAV', 'FOOTER', 'ASIDE', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'IFRAME', 'DIALOG'])
  const walk = (n: Node, depth = 0): string => {
    if (n.nodeType === Node.TEXT_NODE) return (n.textContent ?? '').replace(/\s+/g, ' ')
    if (!(n instanceof HTMLElement) || (skip.has(n.tagName) && !titles.has(n)) || (n.getAttribute('aria-hidden') === 'true' && !panels.has(n)) || n.dataset.zhitian !== undefined || (getComputedStyle(n).display === 'none' && !panels.has(n))) return ''
    const more = late.get(n)
    if (more) { late.delete(n); try { return `${walk(n, depth)}\n${walk(more, depth)}\n` } finally { late.set(n, more) } }
    // 展开用的标题，写成小标题
    if (titles.has(n) && !/^H[1-6]$/.test(n.tagName) && !n.closest('h1,h2,h3,h4,h5,h6') && !n.querySelector('h1,h2,h3,h4,h5,h6')) return `\n### ${squash(n.textContent ?? '')}\n`
    const tag = n.tagName
    if (tag === 'PRE') return `\n\`\`\`\n${n.innerText.trim()}\n\`\`\`\n`
    if (tag === 'BR') return '\n'
    if (tag === 'IMG') { const el = n as HTMLImageElement; const i = pics.indexOf(el.currentSrc || el.src); return i < 0 ? '' : `\n${mark(i + 1, el.closest('figure')?.querySelector('figcaption')?.textContent || el.alt)}\n` }
    if (tag === 'TABLE') {
      const rows = [...(n as HTMLTableElement).rows].map((r) => [...r.cells].map((c) => squash(c.innerText).replace(/\|/g, '/')))
      return rows.length ? `\n${rows.map((r, i) => `| ${r.join(' | ')} |${i === 0 ? `\n|${r.map(() => ' --- |').join('')}` : ''}`).join('\n')}\n` : ''
    }
    const inner = [...n.childNodes].map((x) => walk(x, depth + (tag === 'UL' || tag === 'OL' ? 1 : 0))).join('')
    const t = inner.trim()
    if (!t) return ''
    if (/^H[1-6]$/.test(tag)) return `\n${'#'.repeat(+tag[1])} ${squash(t)}\n`
    if (tag === 'LI') return `\n${'  '.repeat(Math.max(0, depth - 1))}- ${t}`
    if (tag === 'A') { const h = (n as HTMLAnchorElement).href; return /^https?:/.test(h) && t.length < 120 && !t.includes('\n') ? `[${t}](${h})` : inner }
    return /^(P|DIV|SECTION|ARTICLE|MAIN|HEADER|UL|OL|DD|DT|BLOCKQUOTE|FIGURE|TR|BODY)$/.test(tag) ? `\n${t}\n` : inner
  }
  return walk(root).replace(/[ \t\u00a0]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, limit)
}
