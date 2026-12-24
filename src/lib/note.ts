// 把网页写进连接器时的核对：数据库的列，合并后不能丢的附件
import type { Column } from './mcp.ts'
import { norm } from './text.ts'

const EMPTY = /^(\s|)*$/
/** 按列的类型核对模型给的值，对不上的不写 */
export function fitRow(columns: Column[], raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const c of columns) {
    let v = raw[c.name]
    if (v === undefined || v === null || (typeof v === 'string' && EMPTY.test(v))) continue
    const t = c.type.toLowerCase()
    if (/formula|rollup|created|edited|updated|auto|button|person|people|relation|file|unique/.test(t)) continue
    const pick = (x: unknown) => c.options?.find((o) => norm(o) === norm(String(x)))
    if (/multi/.test(t)) { const xs = (Array.isArray(v) ? v : [v]).flatMap((x) => { const o = c.options ? pick(x) : String(x); return o ? [o] : [] }); if (!xs.length) continue; v = xs }
    else if (/select|status/.test(t)) { if (Array.isArray(v)) v = v[0]; v = c.options ? pick(v) : String(v); if (!v) continue }
    else if (/number|currency|percent/.test(t)) { const n = typeof v === 'number' ? v : Number(String(v).replace(/[,，\s%￥¥$]/g, '')); if (!Number.isFinite(n)) continue; v = n }
    else if (/check|bool/.test(t)) { if (typeof v !== 'boolean') continue }
    else if (/date|time/.test(t)) { const d = typeof v === 'object' ? (v as { start?: string }) : { start: String(v) }; if (!/^\d{4}-\d{2}-\d{2}/.test(d.start ?? '')) continue; v = d }
    else if (typeof v === 'object') v = Array.isArray(v) ? v.join('、') : JSON.stringify(v)
    out[c.name] = v
  }
  return out
}

/** 合并之后原来的图片、附件、子页面不能丢；丢了的补在最后。home 是笔记服务自己的地址 */
export function keepMedia(old: string, next: string, home = ''): string {
  const lost = [...new Set([...old.matchAll(/!?\[[^\]]*\]\(((?:\/api\/attachments\/|https?:)[^)\s]+)[^)]*\)/g)].filter((m) => m[0][0] === '!' || m[1].includes('/attachments/') || (home && m[1].startsWith(home))).filter((m) => !next.includes(m[1])).map((m) => m[0]))]
  return lost.length ? `${next}\n\n${lost.join('\n\n')}` : next
}
