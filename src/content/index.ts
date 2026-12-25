// 页面脚本：挂在隔离环境的全局对象上，由填写窗口通过 scripting.executeScript 调用。从不提交表单。
import { unfold } from './fold.ts'
import type { Adder, ApplyItem, ApplyResult, Mark, PageField, PageInfo, Track } from '../lib/types.ts'
import { sectionType } from '../lib/concepts.ts'
import { matchOption, norm, squash } from '../lib/text.ts'
import { adders, collect, DATE_BOX, openDialog, doing, isPlaceholderOption, langRules, mainRoot, mainText, onScreen, pageImages, pageMarkdown, shownValue, skinOf, unseen, type Control, plusId } from './dom.ts'
import { startOverlay } from './overlay.ts'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** 让页面先画一帧、处理完用户的点击。看不见的标签页不画，直接接着做 */
const breathe = () => (document.hidden ? sleep(0) : new Promise<void>((ok) => { const t = setTimeout(ok, 60); requestAnimationFrame(() => { clearTimeout(t); setTimeout(ok) }) }))

function create() {
  let controls = new Map<string, Control>()
  const byEl = new Map<Element, Control>()
  /** 本扩展填过的控件：填入后显示的值、填之前的值 */
  const mine = new Map<Element, { shown: string; before: string }>()
  /** 网页自己放进去的值：选了省，它自动带出一个市 */
  const given = new Map<Element, string>()
  /** 用户亲手改过或核对过的，不再当成网页的默认值 */
  const trusted = new WeakSet<Element>()
  const tracked = new WeakMap<Element, Track & { vaultId: string; host: string }>()
  /** 填的时候本来就是这个值：组件多半没有通知页面 */
  const already = new WeakSet<Element>()
  /** 上传组件收下文件后常会清空输入框，自己记住附过什么，避免重复上传 */
  const attached = new WeakMap<Element, string>()
  /** 点开过的自定义下拉框有哪些选项 */
  const seen = new WeakMap<Element, string[]>()
  /** 上次看到的值，用来发现用户自己改了什么 */
  const last = new WeakMap<Element, string>()
  let busy = false
  const work = (on: boolean) => { busy = doing.on = on }

  const valueOf = (c: Control) => shownValue(c, c.field.options)
  const isOurs = (c: Control) => { const m = mine.get(c.el); return !!m && m.shown === valueOf(c) && !!m.shown }

  /** 下拉框停在第一项、谁也没有选过：只是默认值，不算填好 */
  function untouched(c: Control): boolean {
    if (c.kind !== 'select' || mine.has(c.el) || trusted.has(c.el)) return false
    const s = c.el as HTMLSelectElement
    return s.options.length > 1 && s.selectedIndex === 0 && !isPlaceholderOption(s.options[0]) && ![...s.options].some((o) => o.defaultSelected)
  }
  /** 点「添加」之后多出来的控件，自己没有标题时算在那个按钮的区块里 */
  const homes = new WeakMap<Element, string>()
  let plus = new Map<string, HTMLElement>()
  /** 点一下「添加」，等新的输入框出来。只拦住顺带的表单提交 */
  async function add(id: string): Promise<{ added: number; dialog: boolean }> {
    const el = plus.get(id)
    if (!el?.isConnected) return { added: 0, dialog: false }
    const section = adders().find((x) => x.el === el)?.section ?? ''
    const had = new Set(collect().map((c) => c.el))
    const stop = (e: Event) => { e.preventDefault(); e.stopImmediatePropagation() }
    addEventListener('submit', stop, true)
    let fresh: Control[] = []
    try {
      el.scrollIntoView({ block: 'nearest' })
      press(el)
      for (let t = 0; t < 2400 && !fresh.length; t += 120) { await sleep(120); fresh = collect().filter((c) => !had.has(c.el)) }
      // 一段里的框可能分几批出来
      if (fresh.length) { await sleep(160); fresh = collect().filter((c) => !had.has(c.el)) }
    } finally { removeEventListener('submit', stop, true) }
    for (const c of fresh) homes.set(c.el, section)
    const box = openDialog()
    return { added: fresh.length, dialog: !!box && fresh.some((c) => box.contains(c.el)) }
  }
  function scan(): { info: PageInfo; fields: PageField[]; adders: Adder[] } {
    settle()
    controls = new Map(collect().map((c) => {
      if (c.kind === 'combo' && seen.has(c.el)) c.field.options = seen.get(c.el)!
      const home = homes.get(c.el)
      if (home && !sectionType(c.field.section)) c.field.section = home
      return [c.id, c]
    }))
    // 页面上有表单时，看不出用途的「添加」多半和它无关
    const more = adders().filter((x) => !x.loose || !controls.size)
    plus = new Map(more.map((x, i) => [plusId(i), x.el]))
    byEl.clear()
    const nth = new Map<string, number>()
    for (const c of controls.values()) if (c.kind === 'file') { const n = nth.get(c.field.label) ?? 0; nth.set(c.field.label, n + 1); if (!spots.has(c.id)) spots.set(c.id, [c.field.label, n]) }
    for (const c of controls.values()) { byEl.set(c.el, c); if (!last.has(c.el)) last.set(c.el, valueOf(c)) }
    for (const m of [mine, given, framed]) for (const el of m.keys()) if (!el.isConnected) m.delete(el)
    repaint()
    return {
      adders: more.map((x, i) => ({ id: plusId(i), type: x.type, text: x.text, title: x.section.slice(0, 80), ...(x.loose ? { loose: true } : {}), ...(x.off ? { off: true } : {}) })),
      info: { load: performance.timeOrigin, host: location.host, path: location.pathname, title: squash(document.title).slice(0, 100), heading: squash(document.querySelector('h1')?.textContent ?? '').slice(0, 100), rules: langRules() },
      fields: [...controls.values()].map((c) => {
        const auto = given.has(c.el) ? 'linked' as const : untouched(c) ? 'first' as const : undefined
        return { ...c.field, value: c.field.value || attached.get(c.el) || '', ours: isOurs(c) || attached.has(c.el), ...(auto ? { auto } : {}) }
      }),
    }
  }

  /** 找到要填的控件。填写窗口可能在扫描之前就来要，页面也可能把控件整个换掉过 */
  /** 上传框是同名的第几个。选好文件后页面常把整块换掉，编号就对不上了 */
  const spots = new Map<string, [string, number]>()
  function find(id: string, like?: string): Control | undefined {
    const c = controls.get(id)
    if (c?.el.isConnected) return c
    scan()
    const again = controls.get(id)
    if (again || like === undefined) return again
    const files = [...controls.values()].filter((x) => x.kind === 'file')
    const same = files.filter((x) => x.field.label === like)
    return same.length === 1 ? same[0] : same[spots.get(id)?.[1] ?? -1] ?? (files.length === 1 ? files[0] : undefined)
  }

  const fire = (el: Element, ...types: string[]) => types.forEach((t) => el.dispatchEvent(new Event(t, { bubbles: true, composed: true })))
  const press = (el: Element) => {
    const o = { bubbles: true, composed: true, cancelable: true, view: window }
    el.dispatchEvent(new PointerEvent('pointerdown', o))
    el.dispatchEvent(new MouseEvent('mousedown', o))
    el.dispatchEvent(new PointerEvent('pointerup', o))
    el.dispatchEvent(new MouseEvent('mouseup', o))
    ;(el as HTMLElement).click()
  }
  const key = (el: Element, k: string) => { for (const t of ['keydown', 'keyup']) el.dispatchEvent(new KeyboardEvent(t, { key: k, code: k, keyCode: k === 'Enter' ? 13 : 27, bubbles: true, composed: true } as KeyboardEventInit)) }

  // React / Vue 受控组件会拦截 value 赋值，要走原型上的 setter
  function type(el: HTMLElement, value: string) {
    el.focus()
    if (el.isContentEditable) {
      const r = document.createRange()
      r.selectNodeContents(el)
      const s = getSelection()!
      s.removeAllRanges()
      s.addRange(r)
      if (value) document.execCommand('insertText', false, value)
      else document.execCommand('delete')
      return
    }
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value)
    el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, data: value, inputType: 'insertText' }))
  }

  const OPTION = '[role=option],[class*="select-item-option"],[class*="select-dropdown__item"],[class*="select-option"],[class*="select__option"],[role=listbox] li,[class*="dropdown"] li,[class*="option"],[class*="cascader"] li,[class*="picker"] li,[class*="select"] li,[class*="select"] dd,[class*="menu-item"]'
  const visible = (el: Element) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 }
  const optionsNow = () => {
    const all = [...document.querySelectorAll(OPTION)].filter(visible)
    // 只留最里面那一层。选项多时不能两两比较
    const outer = new Set<Element>()
    for (const o of all) for (let p = o.parentElement; p && !outer.has(p); p = p.parentElement) outer.add(p)
    return all.filter((o) => !outer.has(o))
  }

  /** 地区等多级选择写作「省/市/区」，逐级点下去 */
  async function pickFromCombo(c: Control, path: string): Promise<boolean> {
    const [value, ...deeper] = seen.has(c.el) || !/^[^/]+(\/[^/]+){1,3}$/.test(path) ? [path] : path.split('/')
    const input = c.el.matches('input') ? c.el as HTMLInputElement : c.box.querySelector('input')
    const trigger = c.box.querySelector('[class*="selector"],[class*="__control"],[class*="selection"]') ?? input ?? c.box
    const before = new Set(optionsNow())
    const was = shownValue(c, [])
    const took = () => { const now = shownValue(c, []); return !!now && (now !== was || norm(now).includes(norm(path.split('/').at(-1)!)) || norm(path).includes(norm(now))) }
    const search = async (ms: number, value: string) => {
      for (let t = 0; t <= ms; t += 60) {
        const list = optionsNow().filter((o) => !before.has(o))
        const i = matchOption(list.map((o) => squash(o.textContent ?? '')), value)
        if (i >= 0) return list[i]
        await sleep(60)
      }
    }
    input?.focus()
    press(trigger)
    let hit = await search(420, value)
    if (!hit && input && !input.readOnly) {
      type(input, value)
      hit = await search(1300, value)
    }
    if (hit) {
      hit.scrollIntoView({ block: 'nearest' })
      press(hit)
      await sleep(80)
      for (const next of deeper) {
        const more = await search(900, next)
        if (!more) break
        for (const t of ['mouseover', 'mouseenter']) more.dispatchEvent(new MouseEvent(t, { bubbles: t === 'mouseover', view: window }))
        press(more)
        await sleep(80)
      }
      // 点了不等于选上：以框里显示出来的为准
      for (let t = 0; t < 400 && !took(); t += 50) await sleep(50)
      return took()
    }
    const list = optionsNow().filter((o) => !before.has(o)).map((o) => squash(o.textContent ?? '')).filter((t) => t && t.length <= 60)
    if (list.length) seen.set(c.el, [...new Set(list)].slice(0, 300))
    if (input && !input.readOnly && input.value) type(input, '')
    key(input ?? trigger, 'Escape')
    ;(input ?? c.el).blur()
    return false
  }

  async function set(c: Control, value: string): Promise<boolean> {
    const { el } = c
    switch (c.kind) {
      case 'select': {
        const s = el as HTMLSelectElement
        const i = value ? [...s.options].findIndex((o) => squash(o.text) === value) : 0
        if (i < 0) return false
        // layui 靠点击自己画的选项来联动下一级，只改原生下拉框不会生效
        // 每次联动都可能把画的那个换掉，要现找；点在换下来的旧的上面，原生的变了，画面上还是「请选择」
        const face = () => { if (c.skin || !onScreen(s)) target(c); return c.skin }
        const old = s.selectedIndex
        const right = () => { face(); return s.selectedIndex === i && (!value || !unseen(c)) }
        for (let t = 0; t < 3; t++) {
          const own = [...(face()?.querySelectorAll<HTMLElement>('[lay-value]') ?? [])].find((d) => d.getAttribute('lay-value') === s.options[i]?.value && (!value || squash(d.textContent ?? '') === value))
          if (!own) break
          own.click()
          await sleep(20 + t * 80)
          if (right()) return true
          if (squash(s.options[i]?.text ?? '') !== value && value) return false
        }
        s.selectedIndex = i
        fire(s, 'input', 'change')
        await sleep(c.skin ? 40 : 0)
        const skin = face()
        if (skin && value && !right()) {
          press(skin.querySelector('[class*="current"],[class*="title"],[class*="selection"],button,a') ?? skin)
          await sleep(120)
          const list = optionsNow()
          const o = list[list.findIndex((x) => squash(x.textContent ?? '') === value)]
          if (o) press(o)
          await sleep(40)
          if (s.selectedIndex !== i) { s.selectedIndex = i; fire(s, 'input', 'change') }
        }
        for (let t = 0; t < 300 && !right(); t += 60) await sleep(60)
        // 画面上选不中的，底下的值也还原，不留一个看不见的
        if (!right() && s.selectedIndex === i && old !== i) s.selectedIndex = Math.max(0, old)
        return right()
      }
      case 'radio':
      case 'checkbox': {
        const want = new Set(value.split('|'))
        const isOn = (m: HTMLElement) => (m as HTMLInputElement).checked || m.getAttribute('aria-checked') === 'true'
        c.members.forEach((m, i) => {
          const on = isOn(m)
          const should = want.has(c.field.options[i])
          if (on !== should && (c.kind === 'checkbox' || should)) {
            // 原生按钮被藏起来时点旁边画出来的那个，点了没用再点原生的
            const face = m.nextElementSibling
            if (!onScreen(m) && face instanceof HTMLElement && onScreen(face) && /radio|check/i.test(face.className)) face.click()
            if (isOn(m) === on) m.click()
          }
          else if (on && !should && m instanceof HTMLInputElement && !value) { m.checked = false; fire(m, 'input', 'change') }
        })
        await sleep(20)
        return !value || (c.kind === 'radio' ? valueOf(c) === value : valueOf(c).split('|').some((x) => want.has(x)))
      }
      case 'combo':
        return value ? pickFromCombo(c, value) : false
      default: {
        // 只读的日期框：值直接写进去，不去惊动日历弹层
        if ((el as HTMLInputElement).readOnly) {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value)
          fire(el, 'input', 'change')
          await sleep(20)
          return shownValue(c, []) === value
        }
        type(el, value)
        if (c.kind === 'date' && el.closest('[class*="picker"],[class*="date-editor"]')) key(el, 'Enter')
        fire(el, 'change')
        el.blur()
        await sleep(30)
        const now = shownValue(c, [])
        // 有的输入框会自动加分隔符，只比较实际内容
        return norm(now) === norm(value) || (value.length > 0 && now.replace(/\D/g, '') === value.replace(/\D/g, '') && /\d{4}/.test(value))
      }
    }
  }

  /** 起止范围选择器：有的组件只在两端都填好后才接受 */
  async function setRange(a: Control, va: string, b: Control, vb: string): Promise<boolean> {
    press(a.el)
    for (const [c, v] of [[a, va], [b, vb]] as const) { type(c.el, v); fire(c.el, 'change'); await sleep(40) }
    key(b.el, 'Enter')
    b.el.blur()
    await sleep(80)
    return norm(shownValue(a, [])) === norm(va) && norm(shownValue(b, [])) === norm(vb)
  }

  const TOAST = '[role=alert],[role=status],[class*="message" i],[class*="toast" i],[class*="notif" i],[class*="alert" i],[class*="error" i],[class*="layer" i]'
  const SAID = /失败|不支持|不符|不正确|超过|超出|过大|太大|只能|仅支持|仅限|错误|exceed|too (large|big)|invalid|fail|not (allowed|supported|accepted)|only .{0,20}(allowed|supported|accepted)/i
  type Upload = { name: string; mime: string; data: string }
  /** 放进上传框。页面当场说不行的，把它说的话带回来 */
  async function upload(c: Control, f: Upload): Promise<true | string> {
    let said = ''
    const hear = new MutationObserver((ms) => {
      for (const m of ms) for (const n of m.type === 'characterData' ? [m.target] : m.addedNodes) {
        const box = n instanceof HTMLElement ? n : n.parentElement
        const t = squash(box?.innerText ?? '')
        if (!box || !t || t.length > 90 || !SAID.test(t)) continue
        if (box.matches(TOAST) || box.closest(TOAST) || box.querySelector(TOAST)) said ||= t
      }
    })
    hear.observe(document.documentElement, { childList: true, subtree: true, characterData: true })
    try {
      if (c.el instanceof HTMLInputElement && c.el.type === 'file') { if (!attach(c, f)) return '' } else {
        const key = Math.random().toString(36).slice(2)
        c.el.setAttribute('data-zhitian-up', key)
        try { if (!(await chrome.runtime.sendMessage({ type: 'choose', key, file: f }))) return said } finally { c.el.removeAttribute('data-zhitian-up') }
      }
      for (let i = 0; i < 12 && !said; i++) await sleep(80)
      return said || true
    } finally { hear.disconnect() }
  }
  function attach(c: Control, f: Upload | null): boolean {
    if (!(c.el instanceof HTMLInputElement) || c.el.type !== 'file') return false
    const input = c.el
    const dt = new DataTransfer()
    if (f) dt.items.add(new File([Uint8Array.from(atob(f.data), (x) => x.charCodeAt(0))], f.name, { type: f.mime }))
    input.files = dt.files
    if (input.files?.length !== dt.files.length) return false
    fire(input, 'input', 'change')
    return true
  }

  // ---- 颜色框：绿色实线是填好的，橙色虚线是要看一眼的，红色实线是没填上的 ----
  /** 画框的位置。layui 这类组件每次联动都会把画出来的下拉框整个换掉，所以每次现找 */
  function target(c: Control): HTMLElement {
    if (c.kind === 'file' && !visible(c.el)) return c.el.parentElement ?? c.el
    if (c.kind === 'select' && (c.skin ? !c.skin.isConnected : !onScreen(c.el))) { const s = skinOf(c.el as HTMLSelectElement); if (s) c.skin = c.box = s }
    return c.box
  }
  const framed = new Map<Element, { node: HTMLElement; was: [string, string]; mark: Mark }>()
  function unframe(el: Element) {
    const f = framed.get(el)
    if (f) [f.node.style.outline, f.node.style.outlineOffset] = f.was
    framed.delete(el)
  }
  const LINE: Record<Mark, string> = { ok: '2px solid #14805e', ask: '2px dashed #c77700', none: '2px solid #d23b2f' }
  function paint(c: Control, mark: Mark) {
    const node = target(c)
    if (framed.get(c.el)?.node !== node) { unframe(c.el); framed.set(c.el, { node, was: [node.style.outline, node.style.outlineOffset], mark }) }
    framed.get(c.el)!.mark = mark
    node.style.outline = LINE[mark]
    node.style.outlineOffset = '1px'
  }
  function repaint() {
    for (const [el, f] of framed) {
      const c = byEl.get(el)
      if (c && el.isConnected && (target(c) !== f.node || !f.node.style.outline)) paint(c, f.mark)
    }
  }
  let later: ReturnType<typeof setTimeout> | undefined
  new MutationObserver(() => { if (framed.size) later ??= setTimeout(() => { later = undefined; repaint() }, busy ? 500 : 120) }).observe(document, { childList: true, subtree: true })

  /** 用户点过或按过键的控件，记下它的变化之后就清掉。脚本自己填写时引发的 input、focusout 也带着可信标记，分不出来，所以只认这几种 */
  const hands = new Map<Element, number>()
  const hand = (e: Event) => {
    if (!e.isTrusted) return
    const path = e.composedPath() as Node[]
    const label = path.find((n): n is HTMLLabelElement => n instanceof HTMLLabelElement)?.control
    for (const c of controls.values()) if (path.includes(c.el) || path.includes(target(c)) || (label && (label === c.el || c.members.includes(label))) || c.members.some((m) => path.includes(m))) hands.set(c.el, performance.now())
  }
  for (const type of ['keydown', 'pointerdown', 'paste', 'compositionstart', 'drop']) document.addEventListener(type, hand, true)

  /** 上一次填写的时间：之后几秒内网页自己的变化，是被这次填写带出来的 */
  let filledAt = 0
  /** 不是用户改的变化：网页换了个写法，或者自动带出了别的值 */
  function drift(c: Control, now: string) {
    last.set(c.el, now)
    const m = mine.get(c.el)
    if (m && now && norm(m.shown) === norm(now)) { m.shown = now; return }
    const picks = c.kind === 'select' || c.kind === 'combo' || c.kind === 'radio'
    if (now && (picks ? filledAt > 0 : Date.now() - filledAt < 5000)) { given.set(c.el, now); paint(c, 'ask') } else { given.delete(c.el); unframe(c.el) }
  }
  function settle() {
    if (busy) return
    for (const c of controls.values()) {
      if (c.kind === 'file' || !c.el.isConnected || hands.has(c.el)) continue
      const now = valueOf(c)
      if (last.has(c.el) && now !== last.get(c.el)) drift(c, now)
    }
  }

  async function apply(items: ApplyItem[], tracks: Track[], vaultId: string, host: string): Promise<ApplyResult[]> {
    // 用户刚改、还没来得及记下的，先记下，别被这次填写盖过去
    void compare(true)
    work(true)
    const out: ApplyResult[] = []
    let rest = performance.now()
    try {
      const focused = document.activeElement as HTMLElement | null
      const done = (c: Control, review: boolean | undefined, before: string) => {
        const now = valueOf(c)
        mine.set(c.el, { shown: now, before: mine.get(c.el)?.before ?? before })
        given.delete(c.el)
        if (!hands.has(c.el)) last.set(c.el, now)
        paint(c, review ? 'ask' : 'ok')
      }
      for (const t of tracks) {
        const c = find(t.fieldId)
        if (!c) continue
        for (const el of [c.el, ...c.members]) tracked.set(el, { ...t, vaultId, host })
        if (!last.has(c.el)) last.set(c.el, valueOf(c))
      }
      for (const it of items) {
        const c = find(it.fieldId, it.like)
        if (!c) { out.push({ fieldId: it.fieldId, ok: false, shown: '' }); continue }
        // 填得多时隔一会儿让一让，页面照样能滚动、能点
        if (performance.now() - rest > 40) { await breathe(); rest = performance.now() }
        const before = valueOf(c)
        if (before && before === it.value) already.add(c.el)
        else already.delete(c.el)
        let ok = false
        let why = ''
        try { if (it.file) { const r = await upload(c, it.file); ok = r === true; if (r !== true) why = r } else ok = await set(c, it.value ?? '') } catch { ok = false }
        const shown = it.file ? it.file.name : valueOf(c)
        if (ok) done(c, it.review, before)
        if (ok && it.file) attached.set(c.el, it.file.name)
        out.push({ fieldId: it.fieldId, ok, shown, ...(why ? { why } : {}), ...(ok || !seen.has(c.el) ? {} : { options: seen.get(c.el) }) })
      }
      for (let i = 0; i + 1 < items.length; i++) {
        const [a, b] = [controls.get(items[i].fieldId), controls.get(items[i + 1].fieldId)]
        const box = a?.kind === 'date' && b?.kind === 'date' && a.el.closest(DATE_BOX)
        if (!a || !b || !box || !box.contains(b.el) || (out[i].ok && out[i + 1].ok)) continue
        if (!(await setRange(a, items[i].value ?? '', b, items[i + 1].value ?? '').catch(() => false))) continue
        for (const [c, k] of [[a, i], [b, i + 1]] as const) {
          done(c, items[k].review, '')
          out[k] = { ...out[k], ok: true, shown: shownValue(c, []) }
        }
      }
      focused?.focus?.({ preventScroll: true })
    } finally { work(false); if (items.length) filledAt = Date.now() }
    if (!items.length) return out
    settle()
    // 有的页面稍后才带出下一级、或把内容改成自己的格式
    for (const ms of [400, 1200, 3000]) setTimeout(settle, ms)
    return out
  }

  /** 撤销本扩展填入、且用户没有再改过的内容 */
  async function undo(): Promise<number> {
    work(true)
    let n = 0
    try {
      for (const [el, m] of mine) {
        const c = byEl.get(el)
        if (!c || !el.isConnected || !isOurs(c)) { mine.delete(el); continue }
        if (c.kind === 'file') { attach(c, null); attached.delete(el) }
        else if (c.kind === 'combo') c.box.querySelector<HTMLElement>('[class*="clear"]')?.click()
        else await set(c, m.before)
        await sleep(0)
        // 清不掉的（没有清除按钮的下拉框）继续记着，之后可以改填或提示用户
        if (isOurs(c) && m.shown !== m.before) continue
        mine.delete(el)
        n++
      }
      for (const el of [...framed.keys()]) unframe(el)
      given.clear()
      for (const c of controls.values()) last.set(c.el, valueOf(c))
      filledAt = 0
    } finally { work(false) }
    return n
  }

  /** 用户看过、说没问题的：从橙色变成绿色 */
  function confirm(xs: string[]) {
    for (const id of xs) {
      const c = controls.get(id)
      if (!c?.el.isConnected) continue
      const now = valueOf(c)
      if (!mine.has(c.el)) mine.set(c.el, { shown: now, before: now })
      given.delete(c.el)
      trusted.add(c.el)
      paint(c, 'ok')
    }
  }
  /** 按结果画框。没提到的去掉框，正在输入的不动 */
  function marks(all: Record<string, Mark>) {
    if (busy) return
    for (const [id, c] of controls) {
      if (!c.el.isConnected) continue
      const m = all[id]
      if (!m) unframe(c.el)
      else if (framed.get(c.el)?.mark !== m || framed.get(c.el)?.node !== target(c)) paint(c, m)
    }
  }

  async function nudge(id: string) {
    const c = controls.get(id)
    if (c?.kind !== 'select' || !c.el.isConnected) return
    const s = c.el as HTMLSelectElement
    target(c)
    const all = already.has(c.el) ? [...(c.skin?.querySelectorAll<HTMLElement>('[lay-value]') ?? [])] : []
    const own = all.find((d) => d.getAttribute('lay-value') === s.value)
    // layui 点已经选中的那一项没有反应，换一项再换回来
    const other = own && all.find((d) => d !== own && d.getAttribute('lay-value') && !/disabled/.test(d.className))
    work(true)
    try { if (own && other) { other.click(); await sleep(30); own.click() } else fire(s, 'input', 'change') } finally { work(false) }
  }

  /** edit：直接开始改，文字全选中，画出来的下拉框点开 */
  function locate(id: string, edit = false) {
    const c = controls.get(id)
    if (!c) return
    const t = target(c)
    t.scrollIntoView({ block: 'center', behavior: 'smooth' })
    t.animate([{ boxShadow: '0 0 0 6px rgba(20,128,94,.45)' }, { boxShadow: '0 0 0 0 rgba(20,128,94,0)' }], { duration: 1200 })
    c.el.focus({ preventScroll: true })
    if (!edit) return
    if (c.el instanceof HTMLTextAreaElement || (c.el instanceof HTMLInputElement && /^(text|tel|url|search|password|)$/.test(c.el.type))) c.el.select()
    else if (c.skin) { const face = c.skin.querySelector('[class*="title"],[class*="current"],[class*="selection"]'); if (face) setTimeout(() => (face as HTMLElement).click(), 420) }
  }

  /** 便宜的变化检测：多步表单切换、动态新增经历时提示填写窗口重新识别 */
  function fingerprint() {
    let n = 0
    let full = 0
    let options = 0
    let sum = 0
    for (const el of document.querySelectorAll<HTMLInputElement>('input:not([type=hidden]),textarea,select')) {
      if (el.offsetParent) n++
      if (el instanceof HTMLSelectElement) options += el.options.length
      const v = /radio|checkbox/.test(el.type) ? (el.checked ? '1' : '') : el.value
      if (v) full++
      // 值换了也算变化。只取长度和头尾，不必整段算
      sum = (sum * 31 + v.length * 7 + (v.charCodeAt(0) || 0) + (v.charCodeAt(v.length - 1) || 0)) | 0
    }
    settle()
    return `${location.href}|${n}|${full}|${options}|${sum}|${[...given.values()].join()}`
  }

  // 自绘的下拉框和日历不会发出可信的 change 事件，所以在用户点过、改过之后统一比对一遍
  let timer: ReturnType<typeof setTimeout> | undefined
  async function compare(typing = false, patience = 60) {
    // 正在填写时用户也可能在打字，等填完再比对
    for (let i = 0; busy && i < patience; i++) await sleep(100)
    if (busy) return
    settle()
    const sent: Promise<unknown>[] = []
    // 改了上一级，下面几级跟着变：只有最后动过的那一级是用户改的
    const moved = [...controls.values()].filter((c) => hands.has(c.el) && (c.kind === 'select' || c.kind === 'combo') && c.el.isConnected && valueOf(c) !== last.get(c.el))
    for (const c of moved) if (moved.some((x) => x !== c && x.field.label === c.field.label && hands.get(x.el)! > hands.get(c.el)!)) { hands.delete(c.el); drift(c, valueOf(c)) }
    for (const c of controls.values()) {
      if (!hands.has(c.el) || c.kind === 'file' || !c.el.isConnected) continue
      // 还在输入的先不算
      if (!typing && (c.kind === 'text' || c.kind === 'long') && c.el.contains(document.activeElement)) continue
      const now = valueOf(c)
      if (now === last.get(c.el)) continue
      last.set(c.el, now)
      hands.delete(c.el)
      given.delete(c.el)
      trusted.add(c.el)
      // 用户自己填的也算填好；清空了就又是没填上
      if (framed.has(c.el)) paint(c, now.trim() ? 'ok' : 'none')
      const t = tracked.get(c.el)
      if (!t) continue
      const { fieldId: _, ...rest } = t
      sent.push(chrome.runtime.sendMessage({ type: 'edit', edit: { ...rest, long: c.kind === 'long', value: now } }).catch(() => {}))
    }
    await Promise.race([Promise.all(sent), sleep(1000)])
  }
  for (const type of ['change', 'click', 'focusout']) document.addEventListener(type, (e) => {
    if (!e.isTrusted) return
    clearTimeout(timer)
    timer = setTimeout(compare, 260)
  }, true)
  // 停下来不打字了就算一次，不必等焦点离开；否则直接去点「存进资料」会没有反应
  document.addEventListener('input', (e) => {
    if (!e.isTrusted) return
    // 开始补填了，就先变成绿框
    for (const [el, f] of framed) { const c = byEl.get(el); if (c && f.mark !== 'ok' && (el === e.target || f.node.contains(e.target as Node)) && valueOf(c).trim()) paint(c, 'ok') }
    clearTimeout(timer)
    timer = setTimeout(() => void compare(true), 700)
  }, true)

  /** 图片只有网页自己取得到时（要登录、防盗链），由网页来读 */
  async function bytes(src: string): Promise<string> {
    const b = await fetch(src).then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
    return new Promise((ok, no) => { const f = new FileReader(); f.onload = () => ok(String(f.result)); f.onerror = no; f.readAsDataURL(b) })
  }

  return { scan, apply, flush: () => compare(true, 5), undo, confirm, locate, nudge, add, marks, fingerprint, text: mainText, unfold: () => unfold(mainRoot()), markdown: pageMarkdown, images: pageImages, bytes }
}

declare global { var __zhitian: ReturnType<typeof create> | undefined }
// 扩展自己的窗口也是一个 iframe，不在里面运行
if (location.protocol !== 'chrome-extension:' && !globalThis.__zhitian) {
  globalThis.__zhitian = create()
  startOverlay()
}
export type PageApi = ReturnType<typeof create>
