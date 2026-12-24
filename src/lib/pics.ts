// 网页里的图片放到笔记的哪个位置。正文里用 [[图片1：说明]] 占位，写入时换成真正的图片

export interface Pic { /** 正文里的编号；截图没有 */ n?: number; /** 用户自己选的，一定带上；其余的由模型决定留不留 */ keep: boolean; /** 图片旁边的文字，占位丢了时靠它找位置 */ near?: string }
export interface Part<T> { text: string; pic?: T }

const MARK = /!?[[【]{1,2}图片\s*(\d+)[^\]】\n]*[\]】]{1,2}(?:\([^)\n]*\))?/g
export const mark = (n: number, alt = '') => `[[图片${n}${alt ? `：${alt.replace(/[[\]【】\n]/g, ' ').trim().slice(0, 60)}` : ''}]]`
/** 只留下这几张的占位 */
export const onlyMarks = (md: string, ns: number[]): string => md.replace(MARK, (m, n) => (ns.includes(+n) ? m : '')).replace(/\n{3,}/g, '\n\n')
export const hasMarks = (md: string) => md.search(MARK) >= 0
/** 每张图片前面最近的一行字 */
export function besides(md: string): Map<number, string> {
  const out = new Map<number, string>()
  let last = ''
  for (const line of md.split('\n')) {
    for (const m of line.matchAll(MARK)) if (!out.has(+m[1])) out.set(+m[1], last)
    const t = line.replace(MARK, '').trim()
    if (t) last = t
  }
  return out
}

const bits = (s: string) => { const t = s.toLowerCase().replace(/\]\([^)]*\)/g, '').replace(/[^\p{L}\p{N}]+/gu, ''); return new Set(Array.from({ length: Math.max(0, t.length - 1) }, (_, i) => t.slice(i, i + 2))) }
/** 和这句话最像的一行 */
function like(lines: string[], near: string): number {
  const want = bits(near)
  if (want.size < 2) return -1
  let best = 0.5
  let at = -1
  lines.forEach((l, i) => { const have = bits(l); let n = 0; for (const x of want) if (have.has(x)) n++; const k = n / Math.min(want.size, Math.max(have.size, want.size / 3)); if (k > best) { best = k; at = i } })
  return at
}
/** 把正文按图片的位置切开：每一段文字后面跟一张图片。代码、表格和下级列表中间不切 */
export function arrange<T extends Pic>(md: string, pics: T[]): Part<T>[] {
  const lines: string[] = []
  const spot = new Map<number, number>()
  for (const raw of md.split('\n')) {
    const text = raw.replace(MARK, '').trimEnd()
    if (text.trim() || !raw.trim()) lines.push(text)
    for (const m of raw.matchAll(MARK)) if (!spot.has(+m[1])) spot.set(+m[1], lines.length)
  }
  const fence: boolean[] = []
  let on = false
  for (const l of lines) { if (/^\s*```/.test(l)) { on = !on; fence.push(on) } else fence.push(on) }
  const row = (i: number) => /^\s*\|/.test(lines[i] ?? '')
  const safe = (i: number) => { while (i > 0 && i < lines.length && (fence[i - 1] || (row(i - 1) && row(i)) || /^\s+([-*+]|\d+\.)\s/.test(lines[i]))) i++; return i }
  const put = new Map<number, T[]>()
  for (const p of pics) {
    let at = p.n === undefined ? undefined : spot.get(p.n)
    if (at === undefined) {
      if (!p.keep) continue
      const i = p.near ? like(lines, p.near) : -1
      at = i < 0 ? lines.length : i + 1
    }
    at = safe(at)
    put.set(at, [...(put.get(at) ?? []), p])
  }
  const out: Part<T>[] = []
  let from = 0
  for (const at of [...put.keys()].sort((a, b) => a - b)) {
    put.get(at)!.forEach((pic, k) => out.push({ text: k ? '' : lines.slice(from, at).join('\n').trim(), pic }))
    from = at
  }
  const rest = lines.slice(from).join('\n').trim()
  if (rest || !out.length) out.push({ text: rest })
  return out
}
