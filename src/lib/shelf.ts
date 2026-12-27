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
/** 这一类文件该放哪：用户把这一类都放在同一个文件夹里（改过名、挪过）就跟着放，否则放进类别同名的文件夹 */
export function homeOf(category: string, docs: { category: string; folder?: string }[]): string {
  if (!category || category === '其他') return ''
  const own = cleanFolder(category)
  const at = [...new Set(docs.filter((d) => d.category === category && d.folder).map((d) => d.folder!))]
  return at.length === 1 && !docs.some((d) => d.folder === at[0] && d.category !== category) ? at[0] : own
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
/** 一看就是在问资料，不是要改。看不出来的交给模型判断 */
const CHANGES = /改成|换成|改为|改一下|更新|更正|修改|删|去掉|移除|加上|加一|加进|添加|新增|补充|补上|写错|错了|存进|存到|记下|记住|不对|应该是/
export const isChanging = (t: string) => CHANGES.test(t)
/** 只提到了资料里有的名称，没有说新内容，例如「公司注册资本」：就是想看它 */
export function namesOnly(t: string, names: string[]): boolean {
  if (isChanging(t) || /\d/.test(t)) return false
  let s = norm(t)
  const all = [...new Set(names.map(norm))].filter((x) => x.length > 1).sort((a, b) => b.length - a.length)
  let hit = false
  for (const n of all) if (s.includes(n)) { s = s.replaceAll(n, ' '); hit = true }
  return hit && !s.replace(/公司|单位|企业|机构|个人|本人|我们|我|信息|资料|情况|具体|所有|全部|请|查看|查|看看|看|一下|的|和|与|及|呢|\s/g, '')
}
export const isAsking = (t: string) => !isChanging(t)
  && /[?？]\s*$|什么|多少|哪[个些份段里家年]|几[个段份年岁次篇项]|吗$|有没有|是不是|是谁|告诉我|列出|列一下|总结|帮我(找|查|写|列|看|翻译|介绍)|给我|发我|查一下|找一下/.test(t)
/** 话里点名的文件：「营业执照」「把简历发我」「执照的扫描件」。all 表示整句话说的就是这些文件，没有别的意思 */
export function namedFiles(t: string, files: FileRef[]): { ids: string[]; all: boolean } {
  const parts = t.split(/[、，,;；\s]+|和|与|及|以及/).map((x) => norm(x.replace(/发给我|帮我|给我|发我|麻烦|我想要|我要|想要|找一下|找到|找出|看一下|查一下|打开|下载|看看|在哪里|在哪儿|在哪|有没有|是哪[份个]|[那这]份|文件|原件|附件|扫描件|电子版|pdf|公司|我们|个人|本人|请|把|找|看|查|要|的|我|吗|呢|一下|[?？。!！]/gi, ''))).filter(Boolean)
  const on = (f: FileRef) => [stem(f.name), f.title, f.category === '其他' ? '' : f.category, f.remark ?? ''].map(norm).filter((x) => x.length > 1)
  const hit = parts.map((p) => (p.length < 2 ? [] : files.filter((f) => on(f).some((x) => x.includes(p)))))
  const said = norm(t)
  const whole = files.filter((f) => [stem(f.name), norm(f.title)].some((x) => x.length > 1 && said.includes(x)))
  return { ids: [...new Set([...hit.flat(), ...whole].map((f) => f.id))], all: parts.length > 0 && hit.every((x) => x.length > 0) }
}
/** 要的是文件本身，不是里面的内容 */
export const wantsFile = (t: string) => /发我|给我|找|打开|下载|在哪|哪[份个]/.test(t) && !/[里中上](的|写|有|面)/.test(t)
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
