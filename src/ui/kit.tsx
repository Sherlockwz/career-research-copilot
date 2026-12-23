import { useCallback, useEffect, useRef, useState } from 'react'
import { onChange } from '../lib/db.ts'
import { onStore } from '../lib/store.ts'

const PATHS: Record<string, string> = {
  gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.9 2.9l-.1-.1a1.7 1.7 0 0 0-2.8 1.2V21a2 2 0 1 1-4 0v-.1A1.7 1.7 0 0 0 7.2 19.7l-.1.1a2 2 0 1 1-2.9-2.9l.1-.1A1.7 1.7 0 0 0 3.1 14H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.2-2.8l-.1-.1a2 2 0 1 1 2.9-2.9l.1.1A1.7 1.7 0 0 0 10 3.1V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 2.8 1.2l.1-.1a2 2 0 1 1 2.9 2.9l-.1.1a1.7 1.7 0 0 0 1.2 2.8h.1a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z',
  down: 'm6 9 6 6 6-6', plus: 'M12 5v14M5 12h14', check: 'm5 12 5 5L20 7', x: 'M6 6l12 12M18 6 6 18',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4 21a8 8 0 0 1 16 0', plug: 'M9 3v5M15 3v5M6 8h12v4a6 6 0 0 1-12 0V8ZM12 18v3',
  chip: 'M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4', box: 'M4 8h16v12H4zM3 4h18v4H3zM10 12h4',
  up: 'M12 16V4M7 9l5-5 5 5M4 20h16', file: 'M14 3H6v18h12V7zM14 3v4h4', trash: 'M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14', clip: 'm20 11-8.5 8.5a5 5 0 0 1-7-7L13 4a3.3 3.3 0 0 1 4.7 4.7l-8.4 8.4a1.7 1.7 0 0 1-2.4-2.4L14.5 7',
}
export const Icon = ({ n }: { n: string }) => (
  <svg className="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={PATHS[n]} /></svg>
)

const HUES = ['#14805e', '#3a62c4', '#a8562a', '#7a4aa8', '#0c7c8c', '#b03a63', '#5f7020']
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
