// 内容太长时怎么办：先估大小，按段落分开，和问题最相关的排前面。只分批，不丢内容。

/** 估算占多少 token，宁可多算一点 */
export const tokens = (s: string): number => { const cjk = s.match(/[\u3000-\u9fff\uff00-\uffef]/g)?.length ?? 0; return Math.ceil(cjk * 0.85 + (s.length - cjk) / 3.2) }

/** 在不超过 room 的前提下切开。先在标题前断，其次是空行、换行，最后才是句子中间 */
export function pieces(text: string, room: number): string[] {
  const out: string[] = []
  let rest = text.trim()
  while (rest) {
    if (tokens(rest) <= room) { out.push(rest); break }
    let [lo, hi] = [1, rest.length]
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (tokens(rest.slice(0, mid)) <= room) lo = mid; else hi = mid - 1 }
    const head = rest.slice(0, lo)
    const least = lo * 0.4
    const at = [head.lastIndexOf('\n#'), head.lastIndexOf('\n\n'), head.lastIndexOf('\n'), Math.max(head.lastIndexOf('。'), head.lastIndexOf('. ')) + 1].find((i) => i > least) ?? lo
    out.push(rest.slice(0, at).trim())
    rest = rest.slice(at).trim()
  }
  return out.filter(Boolean)
}

const PLAIN = new Set('the and for you your are with from this that have has was were will can not please enter select what which how name date'.split(' '))
/** 拿来比对的词：英文按单词，中文按相邻两个字 */
const bits = (s: string): Set<string> => new Set([...(s.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []).filter((x) => !PLAIN.has(x)), ...(s.match(/[\u4e00-\u9fff]\d+/g) ?? []), ...(s.match(/[\u4e00-\u9fff]{2,}/g) ?? []).flatMap((x) => Array.from({ length: x.length - 1 }, (_, i) => x.slice(i, i + 2)))])
/** 每一行和 about 有多相关 */
export function closeness(lines: string[], about: string): number[] {
  const want = bits(about)
  return lines.map((l) => [...bits(l)].filter((x) => want.has(x)).length)
}

/** 太长的一行「[work.0] a=… | b=…」拆成几行，每行都带着开头的编号 */
function split(line: string, room: number): string[] {
  if (tokens(line) <= room) return [line]
  const pre = line.match(/^\[[^\]]+\] /)?.[0] ?? ''
  const out: string[] = []
  let cur = ''
  for (const part of line.slice(pre.length).split(' | ').flatMap((x) => pieces(x, Math.max(50, room - tokens(pre) - 5)))) {
    if (cur && tokens(`${pre}${cur} | ${part}`) > room) { out.push(pre + cur); cur = part } else cur = cur ? `${cur} | ${part}` : part
  }
  return cur ? [...out, pre + cur] : out
}
/** 装成几包，每包不超过 room。score 高的先装，包里保持原来的顺序 */
export function packs(lines: string[], room: number, score: number[] = []): string[][] {
  if (tokens(lines.join('\n')) <= room) return [lines]
  const all = lines.flatMap((l, i) => split(l, room).map((text) => ({ text, i, n: score[i] ?? 0 })))
  const out: { size: number; xs: typeof all }[] = []
  for (const x of all.toSorted((a, b) => b.n - a.n || a.i - b.i)) {
    const size = tokens(x.text) + 1
    const to = out.find((p) => p.size + size <= room)
    if (to) { to.size += size; to.xs.push(x) } else out.push({ size, xs: [x] })
  }
  return out.map((p) => p.xs.sort((a, b) => a.i - b.i).map((x) => x.text))
}
