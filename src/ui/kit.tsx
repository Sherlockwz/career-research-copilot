import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { onChange } from '../lib/db.ts'
import { onStore } from '../lib/store.ts'

const PATHS: Record<string, string> = {
  down: 'm6 9 6 6 6-6', plus: 'M12 5v14M5 12h14', check: 'm5 12 5 5L20 7', x: 'M6 6l12 12M18 6 6 18',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4 21a8 8 0 0 1 16 0', plug: 'M9 3v5M15 3v5M6 8h12v4a6 6 0 0 1-12 0V8ZM12 18v3',
  chip: 'M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4', box: 'M4 8h16v12H4zM3 4h18v4H3zM10 12h4',
  bars: 'M5 20V11M12 20V4M19 20v-6', globe: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM3.5 9h17M3.5 15h17M12 3c-5 5.5-5 12.5 0 18 5-5.5 5-12.5 0-18',
  again: 'M20 11a8 8 0 0 0-14.5-4L3 10M3 4v6h6M4 13a8 8 0 0 0 14.5 4L21 14M21 20v-6h-6', back: 'M15 5l-7 7 7 7', list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
  up: 'M12 16V4M7 9l5-5 5 5M4 20h16', find: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM20 20l-4-4', file: 'M14 3H6v18h12V7zM14 3v4h4', trash: 'M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14', clip: 'm20 11-8.5 8.5a5 5 0 0 1-7-7L13 4a3.3 3.3 0 0 1 4.7 4.7l-8.4 8.4a1.7 1.7 0 0 1-2.4-2.4L14.5 7',
}
export const Icon = ({ n }: { n: string }) => (
  <svg className="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={PATHS[n]} /></svg>
)

const HUES = ['#2743b8', '#8a3b5c', '#1f6b63', '#8a5a14', '#5b3d99', '#2c5f8f', '#4d6322']
export function Avatar({ id, name }: { id: string; name: string }) {
  const n = [...id].reduce((a, c) => a + c.charCodeAt(0), 0)
  return <span className="avatar" style={{ background: HUES[n % HUES.length] }} aria-hidden="true">{[...name][0] ?? '?'}</span>
}

/** 读取异步数据，并在数据库或设置变化时自动刷新 */
export function useLive<T>(load: () => Promise<T>, deps: unknown[]): T | undefined {
  const [v, set] = useState<T>()
  const seq = useRef(0)
  const run = useCallback(() => {
    const n = ++seq.current
    void load().then((x) => { if (n === seq.current) set(x) })
  }, deps)
  useEffect(() => {
    run()
    const a = onChange(run)
    const b = onStore(run)
    return () => { a(); b(); seq.current++ }
  }, [run])
  return v
}

export const fmt = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e4 ? `${(n / 1e3).toFixed(1)}k` : n.toLocaleString())
export const dayStart = (ago = 0) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ago); return d.getTime() }
export const msg = (e: unknown) => (e as Error)?.message ?? String(e)
export const openManage = (tab = '') => void chrome.tabs.create({ url: chrome.runtime.getURL(`manage.html${tab ? `#${tab}` : ''}`) })

export const day = (t: number) => new Date(t).toLocaleDateString('zh-CN', { ...(new Date(t).getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }), month: 'long', day: 'numeric' })

// ---- 可搜索的下拉 ----
export interface Option { id: string; label: string; hint?: string; lead?: ReactNode }
interface ComboProps {
  label: string
  value: string
  options: Option[]
  onChange: (id: string) => void
  placeholder?: string
  search?: string
  /** 列表里没有时，允许直接用输入的文字 */
  custom?: (typed: string) => Option[]
  empty?: string
  /** 无边框，占满一行 */
  inline?: boolean
  onOpen?: () => void
}
const LIMIT = 120

export function Combobox({ label, value, options, onChange, placeholder = '请选择', search = '搜索…', custom, empty = '没有找到', inline, onOpen }: ComboProps) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const [at, setAt] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const [spot, setSpot] = useState<CSSProperties>({})
  const id = useId()
  const now = options.find((o) => o.id === value)
  const typed = q.trim()
  const hits = useMemo(() => {
    const terms = typed.toLowerCase().split(/\s+/).filter(Boolean)
    const found = options.filter((o) => { const t = `${o.label} ${o.hint ?? ''}`.toLowerCase(); return terms.every((x) => t.includes(x)) })
    return typed && custom && !options.some((o) => o.label === typed) ? [...found, ...custom(typed)] : found
  }, [options, typed, custom])
  const shown = hits.slice(0, LIMIT)
  // 列表浮在页面上，按周围的空间决定朝上还是朝下，不推动任何内容
  const show = () => {
    const f = field.current!.getBoundingClientRect()
    const width = Math.min(innerWidth - 16, Math.max(f.width, inline ? 300 : 320))
    const [down, up] = [innerHeight - f.bottom - 14, f.top - 14]
    const below = down >= 300 || down >= up
    setSpot({ width, left: Math.max(8, Math.min(f.left, innerWidth - width - 8)), maxHeight: Math.min(350, below ? down : up), ...(below ? { top: f.bottom + 6 } : { bottom: innerHeight - f.top + 6 }) })
    onOpen?.(); setQ(''); setAt(Math.max(0, options.findIndex((o) => o.id === value))); setOpen(true)
  }
  const pick = (o: Option | undefined) => { if (!o) return; onChange(o.id); setOpen(false); field.current?.focus() }
  useEffect(() => {
    if (!open) return
    const off = (e: PointerEvent) => { if (!e.composedPath().includes(box.current!)) setOpen(false) }
    const moved = (e: Event) => { if (!(e.target instanceof Node && box.current?.contains(e.target))) setOpen(false) }
    const shut = () => setOpen(false)
    addEventListener('pointerdown', off, true)
    addEventListener('scroll', moved, true)
    addEventListener('resize', shut)
    return () => { removeEventListener('pointerdown', off, true); removeEventListener('scroll', moved, true); removeEventListener('resize', shut) }
  }, [open])
  useLayoutEffect(() => { if (open) list.current?.children[at]?.scrollIntoView({ block: 'nearest' }) }, [open, at])
  return (
    <div className={`combo ${inline ? 'inline' : ''} ${open ? 'on' : ''}`} ref={box}>
      <button ref={field} type="button" className="combo-field" aria-label={label} aria-haspopup="listbox" aria-expanded={open} onClick={() => (open ? setOpen(false) : show())}>
        {now?.lead}<span className={now ? 'clip' : 'clip dim'}>{now?.label ?? placeholder}</span><Icon n="down" />
      </button>
      {open && (
        <div className="combo-pop" style={spot}>
          <div className="combo-find"><Icon n="find" /><input autoFocus role="combobox" aria-expanded="true" aria-controls={id} aria-activedescendant={shown[at] ? `${id}-${at}` : undefined} aria-label={`搜索${label}`} placeholder={search} value={q} onChange={(e) => { setQ(e.target.value); setAt(0) }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setAt((i) => Math.max(0, Math.min(shown.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))) }
              else if (e.key === 'Enter') { e.preventDefault(); pick(shown[at]) }
              else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOpen(false); field.current?.focus() }
              else if (e.key === 'Tab') setOpen(false)
            }} /></div>
          <ul role="listbox" id={id} aria-label={label} ref={list}>
            {shown.map((o, i) => <li key={o.id} id={`${id}-${i}`} role="option" aria-selected={o.id === value} className={i === at ? 'at' : ''} onPointerMove={() => i !== at && setAt(i)} onClick={() => pick(o)}>{o.lead}<span className="grow"><span>{o.label}</span>{o.hint && <small>{o.hint}</small>}</span>{o.id === value && <Icon n="check" />}</li>)}
          </ul>
          {!shown.length && <p className="combo-none">{empty}</p>}
          {hits.length > LIMIT && <p className="combo-none">还有 {hits.length - LIMIT} 个，输入文字缩小范围</p>}
        </div>
      )}
    </div>
  )
}

// ---- 二次确认 ----
interface Question { title: string; body?: string; action: string }
let raise: ((q: Question & { done: (ok: boolean) => void }) => void) | undefined
/** 弹窗问一句，点确认才返回 true */
export const sure = (q: Question) => new Promise<boolean>((done) => (raise ? raise({ ...q, done }) : done(false)))
export function SureHost() {
  const [q, setQ] = useState<Question & { done: (ok: boolean) => void }>()
  const box = useRef<HTMLDialogElement>(null)
  useEffect(() => { raise = setQ; return () => { raise = undefined } }, [])
  useEffect(() => { if (q) box.current?.showModal() }, [q])
  if (!q) return null
  const end = (ok: boolean) => { box.current?.close(); q.done(ok); setQ(undefined) }
  return (
    <dialog ref={box} className="sure" aria-labelledby="sure-title" onCancel={(e) => { e.preventDefault(); end(false) }} onClick={(e) => { if (e.target === box.current) end(false) }}>
      <div><h2 id="sure-title">{q.title}</h2>{q.body && <p>{q.body}</p>}<div className="row"><button className="btn" autoFocus onClick={() => end(false)}>取消</button><button className="btn danger" onClick={() => end(true)}>{q.action}</button></div></div>
    </dialog>
  )
}

/** 弹窗：内容浮在上面，不推动页面。点外面或按 Esc 关闭 */
export function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const box = useRef<HTMLDialogElement>(null)
  const id = useId()
  useEffect(() => { const d = box.current; d?.showModal(); return () => d?.close() }, [])
  return (
    <dialog ref={box} className="sure modal" aria-labelledby={id} onCancel={(e) => { if (e.target === box.current) { e.preventDefault(); close() } }} onPointerDown={(e) => { if (e.target === box.current) close() }}>
      <div><header className="row"><h2 id={id} className="grow">{title}</h2><button type="button" className="icon" aria-label="关闭" onClick={close}><Icon n="x" /></button></header>{children}</div>
    </dialog>
  )
}

// ---- 操作结果：固定浮在底部，不占页面位置 ----
interface Toast { text: string; bad?: boolean; action?: { label: string; run: () => unknown } }
let pop: ((t: Toast) => void) | undefined
export const toast = (t: Toast | string) => pop?.(typeof t === 'string' ? { text: t } : t)
export function ToastHost() {
  const [t, setT] = useState<Toast & { n: number }>()
  const n = useRef(0)
  useEffect(() => { pop = (x) => setT({ ...x, n: ++n.current }); return () => { pop = undefined } }, [])
  useEffect(() => { if (!t) return; const h = setTimeout(() => setT(undefined), t.bad ? 12_000 : 7000); return () => clearTimeout(h) }, [t])
  return <div className="toasts" role="status">{t && <div key={t.n} className={`toast ${t.bad ? 'bad' : ''}`}><span>{t.text}</span>{t.action && <button className="link" onClick={() => { const { run } = t.action!; setT(undefined); void run() }}>{t.action.label}</button>}<button className="icon" aria-label="关闭提示" onClick={() => setT(undefined)}><Icon n="x" /></button></div>}</div>
}

// ---- 列表增减时平滑过渡 ----
/** 新来的展开，离开的先收起再移除，其余的不跳 */
export function Flow<T>({ items, id, children, className }: { items: T[]; id: (x: T) => string; children: (x: T, leaving: boolean) => ReactNode; className?: string }) {
  const last = useRef(items)
  const [gone, setGone] = useState<{ x: T; k: string; i: number }[]>([])
  const keys = items.map(id).join('\n')
  useLayoutEffect(() => {
    const now = new Set(items.map(id))
    const left = last.current.flatMap((x, i) => (now.has(id(x)) ? [] : [{ x, k: id(x), i }]))
    last.current = items
    if (!left.length) return
    setGone((g) => [...g.filter((y) => !now.has(y.k)), ...left])
    const t = setTimeout(() => setGone((g) => g.filter((y) => !left.includes(y))), 260)
    return () => { clearTimeout(t); setGone((g) => g.filter((y) => !left.includes(y))) }
  }, [keys])
  const now = new Set(items.map(id))
  const all = items.map((x) => ({ x, k: id(x), out: false }))
  for (const g of gone) if (!now.has(g.k)) all.splice(Math.min(g.i, all.length), 0, { x: g.x, k: g.k, out: true })
  return <ul className={className}>{all.map(({ x, k, out }) => <li key={out ? `${k}/out` : k} className={`flow ${out ? 'out' : ''}`} aria-hidden={out || undefined}><div>{children(x, out)}</div></li>)}</ul>
}

/** 停下来一会儿再保存；离开时立刻保存，不丢字 */
export function useLater(save: (x: string) => void, ms = 350): { set: (x: string) => void; flush: () => void } {
  const r = useRef<{ t?: ReturnType<typeof setTimeout>; x?: string; save: (x: string) => void }>({ save })
  r.current.save = save
  const flush = useCallback(() => { const c = r.current; clearTimeout(c.t); if (c.x !== undefined) { const x = c.x; c.x = undefined; c.save(x) } }, [])
  const set = useCallback((x: string) => { const c = r.current; c.x = x; clearTimeout(c.t); c.t = setTimeout(flush, ms) }, [flush, ms])
  useEffect(() => { addEventListener('pagehide', flush); return () => { removeEventListener('pagehide', flush); flush() } }, [flush])
  return { set, flush }
}
