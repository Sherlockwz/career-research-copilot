// 读文件时一个字都不丢：模型只负责分条目，每一条的正文由程序照原文抄回来，谁也没收的单独存着。纯函数。
import { CONCEPTS, sectionType } from './concepts.ts'
import type { Extraction } from './types.ts'
import { norm } from './text.ts'

const IDS = ['school', 'organization', 'title', 'name', 'language'] as const
/** 这几类的正文放在 description 里 */
const PROSE = new Set(['education', 'work', 'internship', 'project', 'research', 'publication', 'award', 'other'])
const BULLET = /^\s*([•·●○■◆▪◦‣\-–—*]|\d+[.、)）](?!\d)|[(（]\d+[)）])\s*/
const NOISE = /^[\s\d/\-–—|·•.页第共of]*$|^(page|第)\s*\d+/i

const LABELS = `${CONCEPTS.map((c) => c.zh).join(' ')} 颁发单位 取得时间 级别 作者顺序 发表于 题目 长期 手机 证书 奖项 考试 有效期至 签发机关 出生年月 联系电话 电子邮箱`
/** 拿来比对的小块：中文按相邻两个字，英文按单词，数字按整个数 */
const bits = (s: string): string[] => {
  const t = s.normalize('NFKC').toLowerCase()
  return [...(t.match(/[a-z]{2,}/g) ?? []), ...(t.match(/\d+(\.\d+)?/g) ?? []).map((n) => String(+n)), ...(t.match(/[\u3400-\u9fff]+/g) ?? []).flatMap((x) => (x.length < 2 ? [x] : Array.from({ length: x.length - 1 }, (_, i) => x.slice(i, i + 2))))]
}
/** part 里有多少写在 whole 里 */
export function share(part: string, whole: string | Set<string>): number {
  const all = typeof whole === 'string' ? new Set(bits(whole)) : whole
  const xs = bits(part)
  return xs.length ? xs.filter((x) => all.has(x)).length / xs.length : 1
}
const headed = (s: string) => { const t = s.replace(/[:：|\s]+$/, '').trim(); return t.length <= (/[\u4e00-\u9fff]/.test(t) ? 14 : 44) && !/[，。；,;]/.test(t) && !/\d{4}/.test(t) && !!sectionType(t) }

const RANGE = /\d{4}\s*[-./年]\s*\d{1,2}.{0,12}?([-–—~～至到]|to)\s*(\d{4}|至今|现在|present|now)/i
const wide = (s: string) => [...s].reduce((n, c) => n + (c > '\u2e80' ? 2 : 1), 0)
/** 排版折行断开的句子接回去：上一行写满了整行、又没有说完，才接 */
export function unwrap(lines: string[]): string[] {
  const xs = lines.map((x) => x.trim()).filter(Boolean)
  const sizes = xs.map(wide).sort((a, b) => a - b)
  const full = Math.max(48, sizes[Math.floor(sizes.length * 0.97)] ?? 0) * 0.95
  const out: string[] = []
  let was = ''
  for (const x of xs) {
    if (was && wide(was) >= full && !/[。；;.!！?？:：)）%]$/.test(was) && !BULLET.test(x) && !headed(x) && !RANGE.test(x) && !RANGE.test(was)) out.push(out.pop()! + (/[a-z,]$/i.test(was) && /^[a-z(]/i.test(x) ? ' ' : '') + x)
    else out.push(x)
    was = x
  }
  return out
}

/** 正文照原文补齐。lost 是哪一条都没收的原文（带着小标题）；store 时单独存成一条，一个字不丢 */
export function keepWhole<T extends Extraction>(ex: T, text: string, name: string, store = true): T & { lost: string } {
  // 每页都有的页眉页脚不是内容
  const PAGE = /(第\s*\d+\s*页.*|page\s*\d+.*|\d+\s*[/／]\s*\d+)\s*$/i
  const plain = (l: string) => norm(l.replace(PAGE, ''))
  const times = new Map<string, number>()
  for (const l of text.split('\n')) if (PAGE.test(l)) times.set(plain(l), (times.get(plain(l)) ?? 0) + 1)
  const lines = unwrap(text.split('\n').filter((l) => !PAGE.test(l) || (times.get(plain(l)) ?? 0) < 2))
  if (lines.length < 3) return { ...ex, lost: '' }
  const groups = ex.groups.map((g) => ({ ...g, fields: { ...g.fields } }))
  // ---- 每一条从哪一行开始：写着它的名称，最好还写着时间 ----
  const taken = new Map<number, number>()
  const years = (f: Record<string, string>) => ['startDate', 'endDate', 'date'].flatMap((k) => f[k]?.match(/\d{4}/)?.[0] ?? [])
  groups.forEach((g, i) => {
    const id = IDS.map((k) => g.fields[k]).find(Boolean)
    const want = norm(id ?? '')
    if (want.length < 2 || g.type === 'basic' || g.type === 'skill') return
    const near = lines.flatMap((l, n) => {
      if (taken.has(n) || !norm(l).includes(want)) return []
      const around = `${l} ${lines[n + 1] ?? ''}`
      const dated = years(g.fields).filter((y) => around.includes(y)).length
      const named = [g.fields.role, g.fields.degree, g.fields.major].filter((x) => x && norm(around).includes(norm(x))).length
      return [{ n, score: dated * 3 + named * 2 - norm(l).length / 60 - (BULLET.test(l) ? 1 : 0) }]
    }).sort((a, b) => b.score - a.score || a.n - b.n)[0]
    if (near) taken.set(near.n, i)
  })
  const starts = [...taken.keys()].sort((a, b) => a - b)
  for (const n of starts) {
    const g = groups[taken.get(n)!]
    if (!PROSE.has(g.type)) continue
    let end = starts.find((x) => x > n) ?? lines.length
    // 模型漏掉的下一条，不能并到这一条里
    const own = RANGE.test(lines[n]) ? 0 : RANGE.test(lines[n + 1] ?? '') ? 1 : -1
    for (let k = n + 1; k < end; k++) if (headed(lines[k]) || (own >= 0 && k > n + own && RANGE.test(lines[k]) && !/。/.test(lines[k]))) { end = Math.max(n + 1, headed(lines[k]) ? k : k - own); break }
    // 名称、时间、职位已经单独存了，剩下的就是正文
    const short = new Set(bits(Object.entries(g.fields).filter(([k, x]) => k !== 'description' && x.length < 80).map(([, x]) => x).join(' ')))
    const body = lines.slice(n + 1, end).filter((l) => !NOISE.test(l) && share(l, short) < 0.8).map((l) => l.replace(BULLET, '').trim()).filter(Boolean)
    const now = g.fields.description ?? ''
    const full = body.join('\n')
    // 模型写的确实是这一段、只是写短了或改了字，才用原文换掉
    if (norm(full).length < 6 || (now && share(now, full) < 0.55) || norm(full) === norm(now)) continue
    if (!now || norm(full).length >= norm(now).length * 0.9) g.fields.description = full
  }
  // ---- 哪里都没有收进去的 ----
  // 表头这类字段名不算内容
  const have = new Set(bits([ex.title, name, LABELS, ...groups.flatMap((g) => Object.values(g.fields))].join(' ')))
  const said = norm((ex.asks ?? []).map((a) => `${a.q}${a.about ?? ''}`).join(''))
  let head = ''
  const lost: string[] = []
  const under: string[] = []
  for (const l of lines) {
    if (headed(l)) { head = l; continue }
    if (NOISE.test(l) || norm(l).length < 4 || share(l, have) >= 0.6 || said.includes(norm(l))) continue
    if (head) under.push(head)
    head = ''
    lost.push(l)
    under.push(l)
  }
  if (lost.length && store) groups.push({ type: 'other', section: '其他内容', fields: { title: `${name.replace(/\.\w{1,5}$/, '')}里的其他内容`, description: lost.join('\n') } })
  return { ...ex, groups, lost: under.join('\n') }
}
