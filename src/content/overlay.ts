// 网页上的两个入口：右下角的填写按钮、上传框旁的「从这里选择」。都画在封闭的 Shadow DOM 里，不改动网页自身的结构。
import type { PageField } from '../lib/types.ts'
import { CONCEPTS, ORG_CONCEPTS } from '../lib/concepts.ts'
import { collect, type Control } from './dom.ts'

interface Count { total: number; known: number; texts: number; files: number; password: boolean }

const CSS = `
:host { all: initial; }
* { box-sizing: border-box; margin: 0; }
button { font: 600 14px/1 -apple-system, "PingFang SC", "Microsoft YaHei UI", "Segoe UI", sans-serif; border: 0; cursor: pointer; }
button:focus-visible { outline: 3px solid #a9bbff; outline-offset: 2px; }
.pill { position: fixed; right: 20px; bottom: 20px; display: flex; align-items: center; height: 44px; border-radius: 22px; background: #2743b8; color: #fff; box-shadow: 0 1px 2px rgba(16,24,64,.3), 0 10px 28px -6px rgba(16,24,64,.45); overflow: hidden; }
.pill .go { display: flex; align-items: center; gap: 8px; height: 100%; padding: 0 8px 0 15px; background: none; color: inherit; }
.pill .go:hover, .pill .no:hover { background: rgba(255,255,255,.13); }
.pill .no { width: 32px; height: 100%; padding: 0 6px 0 0; background: none; color: rgba(255,255,255,.7); font-weight: 400; font-size: 17px; }
svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.9; stroke-linecap: round; stroke-linejoin: round; }
.chip { position: fixed; display: flex; align-items: center; gap: 5px; height: 28px; padding: 0 10px; border-radius: 8px; background: #fff; color: #2743b8; font-size: 12.5px; box-shadow: 0 0 0 1px #c3cdf2, 0 2px 6px rgba(16,24,64,.12); white-space: nowrap; }
.chip:hover { background: #eef1fd; }
.chip svg { width: 14px; height: 14px; }
.box { position: fixed; border-radius: 16px; box-shadow: 0 0 0 1px rgba(16,24,64,.12), 0 24px 60px -12px rgba(16,24,64,.42); transition: opacity .16s; }
iframe { display: block; width: 100%; height: 100%; border: 0; border-radius: 16px; background: transparent; color-scheme: normal; }
.box.drag iframe { pointer-events: none; }
.grip { position: absolute; touch-action: none; }
.grip.n { inset: -5px 14px auto; height: 11px; cursor: ns-resize; }
.grip.w { inset: 14px auto 14px -5px; width: 11px; cursor: ew-resize; }
.grip.nw { left: -5px; top: -5px; width: 20px; height: 20px; cursor: nwse-resize; }
.grip.n::after { content: ''; position: absolute; left: 50%; top: 9px; width: 36px; height: 4px; margin-left: -18px; border-radius: 2px; background: rgba(120,128,155,.45); transition: background .12s; }
.grip.n:hover::after, .drag .grip.n::after { background: #2743b8; }
[hidden] { display: none !important; }
@media (prefers-reduced-motion: no-preference) { .pill { animation: in .28s cubic-bezier(.2,.8,.2,1); } @keyframes in { from { transform: translateY(14px); opacity: 0; } } }
`
const PEN = 'M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19l-4 1ZM14.5 6.5l3 3'
const CLIP = 'm20 11-8.5 8.5a5 5 0 0 1-7-7L13 4a3.3 3.3 0 0 1 4.7 4.7l-8.4 8.4a1.7 1.7 0 0 1-2.4-2.4L14.5 7'

const SPECIFIC = [...CONCEPTS, ...ORG_CONCEPTS].filter((c) => !c.generic)
const isKnown = (f: PageField) => !!f.autocomplete && !/^(on|off|new-password)$/.test(f.autocomplete) || SPECIFIC.some((c) => c.re.test((f.label || f.placeholder).toLowerCase()))
const TEXTS = new Set(['text', 'long', 'date'])

/** 是一张值得填的表，而不是登录框、搜索框或筛选条件 */
export function worth(c: Count): boolean {
  if (c.password && c.total <= 2) return false
  if (c.files && c.total >= 2) return true
  return c.texts >= 1 && (c.known >= 2 || (c.known >= 1 && c.total >= 3) || c.texts >= 5)
}

function icon(d: string) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  s.setAttribute('viewBox', '0 0 24 24')
  s.setAttribute('aria-hidden', 'true')
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  p.setAttribute('d', d)
  s.append(p)
  return s
}

const send = async (m: object): Promise<any> => { try { return await chrome.runtime.sendMessage(m) } catch { return null } }

export function startOverlay(): void {
  const top = window === window.top
  const host = document.createElement('div')
  host.dataset.zhitian = ''
  host.style.cssText = 'position:fixed;inset:auto;width:0;height:0;z-index:2147483647'
  const root = host.attachShadow({ mode: 'closed' })
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(CSS)
  root.adoptedStyleSheets = [sheet]
  const show = () => { if (!host.isConnected) document.documentElement.append(host) }

  // ---- 右下角按钮 ----
  const pill = document.createElement('div')
  pill.className = 'pill'
  pill.hidden = true
  const go = document.createElement('button')
  go.className = 'go'
  const text = document.createElement('span')
  go.append(icon(PEN), text)
  const no = document.createElement('button')
  no.className = 'no'
  no.textContent = '×'
  no.title = '在这个网站不再显示（点工具栏图标可恢复）'
  no.setAttribute('aria-label', no.title)
  pill.append(go, no)
  root.append(pill)
  // 只响应真实点击，网页脚本无法代点
  go.addEventListener('click', (e) => { if (e.isTrusted) void send({ type: 'open' }) })
  no.addEventListener('click', (e) => { if (e.isTrusted) { muted = true; pill.hidden = true; void send({ type: 'mute' }) } })

  let muted: boolean | null = null
  let frame: HTMLIFrameElement | null = null
  let opened = () => false
  let status = ''
  const counts = new Map<number, Count>()
  async function paint() {
    if (!top) return
    const all = [...counts.values()]
    const sum = all.reduce((a, c) => ({ total: a.total + c.total, known: a.known + c.known, texts: a.texts + c.texts, files: a.files + c.files, password: a.password || c.password }), { total: 0, known: 0, texts: 0, files: 0, password: false })
    const ok = worth(sum) || !!status
    if (ok && muted === null) muted = !!(await send({ type: 'boot' }))?.muted
    text.textContent = status || `填写 ${sum.total} 项`
    pill.hidden = !ok || !!muted || opened()
    if (!pill.hidden) show()
  }

  // ---- 上传框旁的按钮 ----
  const chips = new Map<Element, { c: Control; b: HTMLButtonElement }>()
  const seen = (el: Element) => { const r = el.getBoundingClientRect(); return r.width > 3 && r.height > 3 ? r : null }
  function anchor(c: Control): DOMRect | null {
    for (let el: Element | null = c.el, i = 0; el && i < 5; el = el.parentElement, i++) {
      const r = seen(el)
      if (r && getComputedStyle(el).visibility !== 'hidden') return r
    }
    return null
  }
  /** 这块地方有没有字或控件：按钮不能盖住网页自己的内容 */
  function covers(x: number, y: number, w: number, h: number): number {
    let n = 0
    const hit = new Set<Element>()
    for (const fx of [0.04, 0.28, 0.5, 0.72, 0.96]) for (const fy of [0.12, 0.5, 0.88]) {
      const el = document.elementsFromPoint(x + w * fx, y + h * fy).find((e) => e !== host)
      if (el) hit.add(el)
    }
    for (const el of hit) {
      if (el.matches('input,select,textarea,button,img,video,canvas,svg,a')) { n += 2; continue }
      for (const t of el.childNodes) {
        if (t.nodeType !== 3 || !t.textContent?.trim()) continue
        const range = document.createRange()
        range.selectNodeContents(t)
        for (const r of range.getClientRects()) if (r.left < x + w && r.right > x && r.top < y + h && r.bottom > y) n++
      }
    }
    return n
  }
  /** 相对上传框的位置，算一次记住，滚动时跟着走 */
  const spots = new WeakMap<Element, { key: string; dx: number; dy: number }>()
  function spot(el: Element, r: DOMRect, w: number): { dx: number; dy: number } {
    const key = `${Math.round(r.width)}x${Math.round(r.height)}@${Math.round(r.left)}/${innerWidth}`
    const had = spots.get(el)
    if (had?.key === key) return had
    // 先放右边，再放下面、上面，最后才沿着这一行往右找空地
    const near: [number, number][] = [[r.width + 8, (r.height - 28) / 2], [0, r.height + 4], [r.width - w, r.height + 4], [r.width - w, -32], [0, -32], ...Array.from({ length: 12 }, (_, i): [number, number] => [r.width + 48 + i * 40, (r.height - 28) / 2])]
    if (r.width > 320 && r.height > 50) near.unshift([r.width - w - 8, 8])
    let best = { key, dx: near[0][0], dy: near[0][1] }
    let least = Infinity
    for (const [dx, dy] of near) {
      const [x, y] = [r.left + dx, r.top + dy]
      if (x < 4 || x + w > innerWidth - 4 || y < 0 || y + 28 > innerHeight) continue
      const n = covers(x, y, w, 28)
      if (n < least) { least = n; best = { key, dx, dy } }
      if (!n) break
    }
    if (least < Infinity) spots.set(el, best)
    return best
  }
  function place() {
    for (const [el, { c, b }] of chips) {
      const r = el.isConnected ? anchor(c) : null
      const off = !r || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth
      b.hidden = off
      if (off) continue
      const { dx, dy } = spot(el, r, b.offsetWidth || 102)
      b.style.left = `${r.left + dx}px`
      b.style.top = `${r.top + dy}px`
    }
  }
  function syncChips(files: Control[]) {
    for (const [el, { b }] of chips) if (!files.some((c) => c.el === el)) { b.remove(); chips.delete(el) }
    for (const c of files) {
      const had = chips.get(c.el)
      if (had) { had.c = c; continue }
      const b = document.createElement('button')
      b.className = 'chip'
      b.append(icon(CLIP), '从这里选择')
      b.addEventListener('click', (e) => {
        if (!e.isTrusted) return
        const r = b.getBoundingClientRect()
        void send({ type: 'open', field: chips.get(c.el)!.c.field, near: { left: r.left, top: r.top, bottom: r.bottom } })
      })
      chips.set(c.el, { c, b })
      root.append(b)
    }
    if (chips.size) { show(); place() }
  }
  addEventListener('scroll', () => chips.size && place(), { capture: true, passive: true })
  addEventListener('resize', () => chips.size && place())
  setInterval(() => { if (chips.size && !document.hidden) place() }, 700)

  // ---- 识别：页面有变化时重新数一遍 ----
  let timer: ReturnType<typeof setTimeout> | undefined
  let last = 0
  function look() {
    timer = undefined
    last = Date.now()
    const cs = collect()
    syncChips(cs.filter((c) => c.kind === 'file'))
    const fs = cs.map((c) => c.field)
    const count: Count = { total: fs.length, known: fs.filter(isKnown).length, texts: fs.filter((f) => TEXTS.has(f.kind)).length, files: fs.filter((f) => f.kind === 'file').length, password: !!document.querySelector('input[type=password]') }
    if (top) { counts.set(0, count); void paint() } else if (count.total) void send({ type: 'count', count })
  }
  const later = () => { timer ??= setTimeout(look, Math.max(500, 2500 - (Date.now() - last))) }
  new MutationObserver((ms) => { if (ms.some((m) => [...m.addedNodes, ...m.removedNodes].some((n) => n.nodeType === 1 && n !== host))) later() }).observe(document.documentElement, { childList: true, subtree: true })
  look()

  if (!top) return

  // ---- 填写窗口 ----
  let near: { left: number; top: number; bottom: number } | undefined
  /** 用户拖过的大小；没拖过时尽量高一些 */
  let size = { w: 384, h: 780 }
  const box = document.createElement('div')
  box.className = 'box'
  box.hidden = true
  const fit = () => ({ w: Math.max(320, Math.min(size.w, innerWidth - 16)), h: Math.max(320, Math.min(size.h, innerHeight - 24)) })
  function dock() {
    if (!frame) return
    const { w, h: full } = fit()
    const h = near ? Math.min(full, 420) : full
    box.style.width = `${w}px`
    box.style.height = `${h}px`
    if (near) {
      const below = near.bottom + 6 + h < innerHeight
      box.style.cssText += `;right:auto;bottom:auto;left:${Math.max(8, Math.min(near.left, innerWidth - w - 8))}px;top:${below ? near.bottom + 6 : Math.max(8, near.top - h - 6)}px`
    } else box.style.cssText += ';left:auto;top:auto;right:12px;bottom:12px'
    for (const g of grips) g.hidden = !!near
  }
  // 拖上边、左边和左上角改大小，双击还原
  const grips = (['n', 'w', 'nw'] as const).map((side) => {
    const g = document.createElement('i')
    g.className = `grip ${side}`
    g.title = '拖动调整大小，双击还原'
    g.addEventListener('pointerdown', (e) => {
      if (!e.isTrusted) return
      e.preventDefault()
      const from = { x: e.clientX, y: e.clientY, ...fit() }
      g.setPointerCapture(e.pointerId)
      box.classList.add('drag')
      const move = (m: PointerEvent) => {
        size = { w: side === 'n' ? size.w : from.w + from.x - m.clientX, h: side === 'w' ? size.h : from.h + from.y - m.clientY }
        size = fit()
        dock()
      }
      const up = () => { g.removeEventListener('pointermove', move); box.classList.remove('drag'); void send({ type: 'size', ...size }) }
      g.addEventListener('pointermove', move)
      g.addEventListener('lostpointercapture', up, { once: true })
    })
    g.addEventListener('dblclick', (e) => { if (e.isTrusted) { size = { w: 384, h: 780 }; dock(); void send({ type: 'size', ...size }) } })
    return g
  })
  const close = () => { box.hidden = true; void paint() }
  opened = () => !box.hidden
  addEventListener('resize', dock)
  addEventListener('pointerdown', (e) => { if (near && !box.hidden && e.target !== host) close() }, true)

  chrome.runtime.onMessage.addListener((m, _s, reply) => {
    switch (m.type) {
      case 'mount': {
        show()
        near = m.near
        const alive = !!frame
        if (!frame) {
          frame = document.createElement('iframe')
          frame.title = '顺手'
          frame.src = chrome.runtime.getURL('widget.html')
          // 内容准备好再显示
          box.style.opacity = '0'
          box.append(frame, ...grips)
          root.append(box)
        }
        pill.hidden = true
        box.hidden = false
        dock()
        void send({ type: 'boot' }).then((x) => { if (x?.size) { size = x.size; dock() } })
        reply(alive)
        return
      }
      case 'ready': box.style.opacity = '1'; return
      case 'close': close(); return
      case 'status': status = m.text; void paint(); return
      case 'count': counts.set(m.frameId, m.count); void paint(); return
    }
  })
}
