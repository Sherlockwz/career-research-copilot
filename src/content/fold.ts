// 点标题才展开的内容（手风琴、标签页、常见问题）：藏着的也要读到；点开才去取的，点一下、读完再收回去
const TRIG = '[aria-expanded],[aria-controls],[role=tab],summary'
const PANEL = /collaps|accordion|(^|[-_\s])(tab|panel|pane|fold|expand|toggle|faq|answer|spoiler)/i
/** 弹窗、菜单、提示这类藏着的，不是正文 */
const NOT = /modal|popup|popover|dialog|menu|dropdown|drop-down|tooltip|toast|cookie|consent|mobile-nav|(^|[-_\s])(search|share|login|template|error|warning|lang|language-switcher)([-_\s]|$)/i
const AWAY = 'nav,header,footer,aside,[role=dialog],[role=menu],[role=listbox],[role=tooltip],[role=navigation],[data-zhitian],dialog,template'
const CONTROL = 'input:not([type=hidden]),select,textarea'
const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim()
const marks = (el: Element) => `${el.id} ${typeof el.className === 'string' ? el.className : ''}`
const hidden = (el: Element) => getComputedStyle(el).display === 'none'
const triggerOf = (el: Element): Element | null => {
  if (!el.id) return null
  const id = CSS.escape(el.id)
  return document.querySelector(`[aria-controls~="${id}"],[href="#${id}"],[data-target="#${id}"],[data-bs-target="#${id}"]`)
}
/** 像标题：看得见、不长、里面没有输入框 */
const heading = (el: Element | null | undefined): el is HTMLElement => { const n = text(el).length; return el instanceof HTMLElement && n > 1 && n < 160 && !hidden(el) && !el.querySelector(CONTROL) }
const clicky = (el: Element) => /^(H[1-6]|DT|BUTTON|SUMMARY)$/.test(el.tagName) || el.matches(TRIG) || !!el.querySelector(TRIG) || getComputedStyle(el).cursor === 'pointer'
const kindOf = (el: Element) => `${el.tagName}.${el.classList[0] ?? ''}`

function titleOf(el: HTMLElement): HTMLElement | null {
  const t = triggerOf(el)
  if (heading(t)) return t
  const p = el.previousElementSibling
  if (!heading(p)) return null
  // 同一层里一条接一条都是这样的，也算
  const box = el.parentElement!
  const peers = [...box.children].filter((x) => kindOf(x) === kindOf(p)).length + [...(box.parentElement?.children ?? [])].filter((x) => x !== box && kindOf(x) === kindOf(box) && x.children.length === box.children.length).length
  return clicky(p) || PANEL.test(marks(el)) || peers > 1 ? p : null
}
const isPanel = (el: HTMLElement) => !NOT.test(marks(el)) && !el.closest(AWAY) && !el.querySelector(CONTROL)

export interface Folds { /** 藏着、但要读的 */ panels: Set<Element>; /** 展开用的标题 */ titles: Set<Element> }
export function foldsOf(root: HTMLElement): Folds {
  const panels = new Set<Element>()
  const titles = new Set<Element>()
  const kinds = new Set<string>()
  let seen: string | undefined
  const look = (box: Element) => {
    for (const el of box.children) {
      if (!(el instanceof HTMLElement) || el.matches(AWAY) || /^(SCRIPT|STYLE|NOSCRIPT)$/.test(el.tagName)) continue
      if (hidden(el)) {
        if (text(el).length < 2 || !isPanel(el)) continue
        const t = titleOf(el)
        if (!t && !el.matches('[role=tabpanel]')) continue
        // 电脑版、手机版各放了一份的，不读两遍
        seen ??= root.innerText.replace(/\s+/g, '')
        const own = text(el).replace(/\s/g, '')
        if (own.length > 30 && seen.includes(own)) continue
        panels.add(el)
        if (t) { titles.add(t); if (t.classList.length) kinds.add(kindOf(t)) }
      }
      look(el)
    }
  }
  look(root)
  for (const el of root.querySelectorAll<HTMLElement>('button[aria-expanded],button[aria-controls],[role=tab]')) if (heading(el) && !el.closest(AWAY)) titles.add(el)
  // 现在展开着的那一条，标题也一样
  if (kinds.size) for (const el of root.querySelectorAll<HTMLElement>('*')) if (kinds.has(kindOf(el)) && heading(el)) titles.add(el)
  return { panels, titles }
}

/** 点开才有的内容，按标题记着 */
export const late = new Map<Element, HTMLElement>()
const nap = (ms: number) => new Promise((ok) => setTimeout(ok, ms))
/** 会跳走、会提交的不点 */
const safe = (el: HTMLElement) => {
  if (el.closest(AWAY) || el.closest('form') || NOT.test(marks(el)) || el.matches('input,select,textarea,[role=combobox],[aria-disabled=true],:disabled') || !/^(|false)$/.test(el.getAttribute('aria-haspopup') ?? '')) return false
  const a = el.closest('a') ?? el.querySelector('a')
  return !a || /^(|#.*|javascript:.*)$/i.test(a.getAttribute('href') ?? '')
}
export async function unfold(root: HTMLElement): Promise<void> {
  late.clear()
  const end = Date.now() + 12_000
  const panelOf = (t: Element): Element | null => { const id = t.getAttribute('aria-controls'); return (id && document.getElementById(id)) || t.nextElementSibling || (t.parentElement && /^(H[1-6]|DT)$/.test(t.parentElement.tagName) ? t.parentElement.nextElementSibling : null) }
  const todo = new Set<HTMLElement>()
  for (const t of root.querySelectorAll<HTMLElement>('[aria-expanded=false],[role=tab][aria-selected=false]')) { const p = panelOf(t); if (heading(t) && safe(t) && (!p || (hidden(p) && text(p).length < 2))) todo.add(t) }
  for (const p of root.querySelectorAll<HTMLElement>('[class*="collaps" i],[class*="accordion" i],[class*="panel" i],[class*="content" i],[class*="answer" i]')) {
    const t = p.previousElementSibling
    if (text(p).length < 2 && heading(t) && clicky(t) && safe(t) && hidden(p)) todo.add(t.querySelector<HTMLElement>(TRIG) ?? t)
  }
  const first = root.querySelector<HTMLElement>('[role=tab][aria-selected=true]')
  for (const t of todo) {
    if (Date.now() > end) break
    const next = panelOf(t) ?? t.parentElement?.nextElementSibling
    t.click()
    let p: Element | null | undefined = next
    let was = ''
    for (let i = 0; i < 25; i++) {
      await nap(100)
      p = panelOf(t) ?? next
      const now = p && !hidden(p) ? text(p) : ''
      // 字数不再变了，就是出齐了
      if (now.length > 1 && now === was && !/^(loading|加载中|正在加载)/i.test(now)) break
      was = now
    }
    if (p instanceof HTMLElement && !hidden(p) && text(p).length > 1 && !p.querySelector(CONTROL)) late.set(t, p.cloneNode(true) as HTMLElement)
    // 恢复原样
    if (t.getAttribute('role') !== 'tab' && p && !hidden(p)) { t.click(); await nap(30) }
  }
  if (todo.size) first?.click()
}
