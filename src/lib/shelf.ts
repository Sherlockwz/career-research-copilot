// 文件怎么放、AI 要看哪一份：文件夹的增删改移，按用户的话找文件，核对数字是不是文件里真有的。都是纯函数。
import { norm } from './text.ts'

// ---- 文件夹：用「证件/身份证」这样的路径表示 ----
export const cleanFolder = (s: string) => s.replace(/[\\/\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40)
export const parentOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))
export const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1)
export const join = (parent: string, name: string) => (parent ? `${parent}/${name}` : name)
const inside = (path: string, dir: string) => path === dir || path.startsWith(`${dir}/`)

/** 全部文件夹，连同上级；空的也在 */
export function foldersOf(own: string[] = [], docs: { folder?: string }[] = []): string[] {
  const out = new Set<string>()
  for (const p of [...own, ...docs.map((d) => d.folder ?? '')]) for (let x = p; x; x = parentOf(x)) out.add(x)
  return [...out].sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }))
}
export interface Shelf<D> { path: string; name: string; dirs: Shelf<D>[]; docs: D[]; /** 连同里面各层一共几个文件 */ count: number }
export function shelve<D extends { folder?: string }>(own: string[] | undefined, docs: D[], path = ''): Shelf<D> {
  const all = foldersOf(own, docs)
  const make = (p: string): Shelf<D> => {
    const dirs = all.filter((x) => x !== p && parentOf(x) === p).map(make)
    const mine = docs.filter((d) => (d.folder ?? '') === p)
    return { path: p, name: nameOf(p), dirs, docs: mine, count: mine.length + dirs.reduce((n, d) => n + d.count, 0) }
  }
  return make(path)
}
/** 同一层里不重名 */
export function freePath(have: string[], parent: string, name: string): string {
  const base = cleanFolder(name) || '新建文件夹'
  for (let i = 1; ; i++) { const p = join(parent, i > 1 ? `${base} ${i}` : base); if (!have.includes(p)) return p }
}
/** 文件夹改名、换地方时，里面每一层跟着变；不能放进自己里面 */
export function moved(path: string, from: string, to: string): string {
  if (!inside(path, from) || (to !== from && inside(to, from))) return path
  return (to + path.slice(from.length)).replace(/^\//, '')
}

// ---- 用户说的是哪份文件 ----
export interface FileRef { id: string; name: string; title: string; category: string; folder?: string; remark?: string; /** 从它整理出来的条目名称 */ about?: string }
export const SAYS_FILE = /文件|附件|扫描件|上传|\bpdf\b|pdf|\bword\b|docx?|(简历|证明|材料|证书|成绩单|合同)(里|中|上)/i
const stem = (s: string) => norm(s.replace(/\.[^.]+$/, ''))
/** 先认点名的和模型挑的，都没有再按关键词找。找不到返回空，不猜 */
export function whichFiles(text: string, words: string[], picked: string[], files: FileRef[]): string[] {
  const t = norm(text)
  const named = files.filter((f) => [stem(f.name), norm(f.title)].some((x) => x.length > 1 && t.includes(x)))
  const first = files.filter((f) => picked.includes(f.id) || named.includes(f))
  if (first.length) return first.map((f) => f.id)
  const keys = words.flatMap((w) => w.split(/[\s，,、]+/)).map(norm).filter((w) => w.length > 1)
  return files.filter((f) => { const hay = norm([f.name, f.title, f.category, f.folder, f.remark, f.about].join(' ')); return keys.some((k) => hay.includes(k)) || (f.category !== '其他' && t.includes(norm(f.category))) }).map((f) => f.id)
}

/** 值里的每一串数字都能在原文里找到。日期换了写法（2024.5.6 → 2024-05-06）也算 */
export function grounded(value: string, source: string): boolean {
  const runs = (s: string) => (s.normalize('NFKC').match(/\d+/g) ?? []).map((x) => x.replace(/^0+(?=\d)/, ''))
  const have = new Set(runs(source))
  const flat = source.normalize('NFKC').replace(/\D/g, '')
  const pad = (n: string) => n.padStart(2, '0')
  return runs(value).every((n) => have.has(n) || (n.length > 3 && flat.includes(n)) || (n.length < 3 && flat.includes(pad(n)) && /\d{8}/.test(source)))
}
