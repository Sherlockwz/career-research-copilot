// 用户资料的纯数据操作：取值、排序、合并、冲突检测
import type { Conflict, Doubt, Edit, Extraction, From, Group, GroupType, Kind, Vault } from './types.ts'
import { canonicalKey, keyLabel, TYPE_LABEL } from './concepts.ts'
import { norm, parseDate, regions } from './text.ts'

export const uid = () => crypto.randomUUID().slice(0, 8)

export function newVault(name: string, kind: Kind = 'person'): Vault {
  const now = Date.now()
  return { id: uid(), name, kind, groups: [{ id: uid(), type: 'basic', fields: {} }], createdAt: now, updatedAt: now }
}

export const basicOf = (v: Vault): Record<string, string> => v.groups.find((g) => g.type === 'basic')?.fields ?? {}

const time = (g: Group) => {
  const f = g.fields
  const end = f.endDate ?? f.date ?? ''
  if (/至今|现在|present|now/i.test(end)) return 999912
  const d = parseDate(end) ?? parseDate(f.startDate ?? '')
  return d ? d.y * 100 + (d.m ?? 0) : 0
}

/** 某类经历，最近的在前；没有日期的保持原顺序 */
export const groupsOf = (v: Vault, type: GroupType): Group[] =>
  v.groups.filter((g) => g.type === type).sort((a, b) => time(b) - time(a))

const COMPOUND = /^(欧阳|司马|上官|诸葛|东方|皇甫|尉迟|公孙|慕容|令狐|长孙|宇文|司徒|夏侯|端木|百里|南宫|独孤)/

function derive(v: Vault, key: string): string | undefined {
  if (v.kind === 'org') return undefined
  const b = basicOf(v)
  const name = b.name?.trim() ?? ''
  const cjk = /^[\u4e00-\u9fff·]+$/.test(name)
  switch (key) {
    case 'lastName':
      return cjk ? name.match(COMPOUND)?.[0] ?? name[0] : name.split(/\s+/).length > 1 ? name.split(/\s+/).at(-1) : undefined
    case 'firstName':
      return cjk ? name.slice((name.match(COMPOUND)?.[0] ?? name[0]).length) : name.split(/\s+/).length > 1 ? name.split(/\s+/).slice(0, -1).join(' ') : undefined
    case 'age': {
      const d = parseDate(b.birthday ?? '')
      if (!d?.m || !d.d) return undefined
      const now = new Date()
      const before = now.getMonth() + 1 < d.m || (now.getMonth() + 1 === d.m && now.getDate() < d.d)
      return String(now.getFullYear() - d.y - (before ? 1 : 0))
    }
    case 'province':
      return regions(b.address ?? '')[0]
    case 'city': {
      const r = regions(b.address ?? '')
      return /^(北京|上海|天津|重庆|香港|澳门)/.test(r[0] ?? '') ? r[0] : r[1]
    }
    case 'idType':
      return b.idNumber && /^\d{17}[\dXx]$/.test(b.idNumber) ? '居民身份证' : undefined
    case 'phoneCode':
      return /^(\+?86)?1\d{10}$/.test((b.phone ?? '').replace(/[\s-]/g, '')) ? '+86' : undefined
  }
}

/** 按引用取值：basic.email / education.0.school */
export function resolveRef(v: Vault, ref: string): string | undefined {
  const m = ref.match(/^(\w+)\.(?:(\d+)\.)?(.+)$/)
  if (!m) return undefined
  const [, type, idx, key] = m
  if (type === 'basic') {
    const b = basicOf(v)
    return b[key]?.trim() || derive(v, key)
  }
  return groupsOf(v, type as GroupType)[+(idx ?? 0)]?.fields[key]?.trim() || undefined
}

/** 按引用写回，用于「把我改过的值存进用户资料」 */
export function writeRef(v: Vault, ref: string, value: string): void {
  const m = ref.match(/^(\w+)\.(?:(\d+)\.)?(.+)$/)
  if (!m) return
  const g = m[1] === 'basic' ? ensureBasic(v) : groupsOf(v, m[1] as GroupType)[+(m[2] ?? 0)]
  if (g) g.fields[m[3]] = value
}

export function ensureBasic(v: Vault): Group {
  let g = v.groups.find((x) => x.type === 'basic')
  if (!g) v.groups.unshift((g = { id: uid(), type: 'basic', fields: {} }))
  return g
}

/** 写入一批用户改过的值，返回每条对应的引用 */
export function applyEdits(v: Vault, edits: Edit[]): (string | undefined)[] {
  // 先固定「第几条经历」指的是哪一条：写入日期会改变排序
  const slots = new Map<string, Group>()
  const slot = (type: GroupType, i: number): Group => {
    const k = `${type}.${i}`
    let g = slots.get(k)
    if (!g) {
      v.groups.push((g = { id: uid(), type, fields: {} }))
      slots.set(k, g)
    }
    return g
  }
  for (const type of new Set(v.groups.map((g) => g.type))) groupsOf(v, type).forEach((g, i) => slots.set(`${type}.${i}`, g))

  const seen = (g: Group | undefined, key: string, host: string) => { if (g) g.src = { ...g.src, [key]: { kind: 'page', name: host, at: Date.now() } } }
  return edits.map((e) => {
    const m = e.ref?.match(/^(\w+)\.(\d+)\.(.+)$/)
    if (m) {
      const g = slot(m[1] as GroupType, +m[2])
      g.fields[m[3]] = e.value
      seen(g, m[3], e.host)
      return e.ref
    }
    if (e.ref) {
      writeRef(v, e.ref, e.value)
      seen(ensureBasic(v), e.ref.slice(e.ref.indexOf('.') + 1), e.host)
      return e.ref
    }
    if (e.long) {
      const same = v.groups.find((g) => g.type === 'qa' && norm(g.fields.question ?? '') === norm(e.label))
      if (same) same.fields.answer = e.value
      else v.groups.push({ id: uid(), type: 'qa', fields: { question: e.label, answer: e.value }, from: [{ kind: 'page', name: e.host, at: Date.now() }] })
      return undefined
    }
    const key = canonicalKey('basic', e.label, v.kind)
    ensureBasic(v).fields[key] = e.value
    seen(ensureBasic(v), key, e.host)
    return `basic.${key}`
  })
}

/** 这个字段的内容从哪里来 */
export const originOf = (g: Group, key?: string): From[] =>
  (key && g.src?.[key] ? [g.src[key]] : g.from ?? (g.source ? [{ kind: 'doc', name: g.source, at: 0 }] : []))
/** 用户自己在资料页改的一个字段 */
export function setField(g: Group, key: string, value: string): void {
  if (!value) { delete g.fields[key]; if (g.src) delete g.src[key]; return }
  g.fields[key] = value
  g.src = { ...g.src, [key]: { kind: 'say', name: '你', at: Date.now() } }
}

export const vaultSize = (v: Vault) => v.groups.reduce((n, g) => n + Object.values(g.fields).filter((x) => x.trim()).length, 0)

/** 给模型看的紧凑文本。长文本默认截断，只有需要撰写长答案时才给全 */
export function vaultContext(v: Vault, full: boolean, skip: (ref: string) => boolean = () => false): string {
  const lines: string[] = []
  const cut = full ? 600 : 48
  const types = [...new Set(v.groups.map((g) => g.type))]
  for (const type of types) {
    const gs = type === 'basic' ? [ensureBasic(v)] : groupsOf(v, type)
    gs.forEach((g, i) => {
      const pre = type === 'basic' ? 'basic' : `${type}.${i}`
      const kv = Object.entries(g.fields)
        .filter(([k, val]) => val.trim() && !skip(`${pre}.${k}`))
        .map(([k, val]) => `${k}=${val.trim().replace(/\s*\n\s*/g, '；').slice(0, cut)}`)
      if (kv.length) lines.push(`[${pre}] ${kv.join(' | ')}`)
    })
  }
  return lines.join('\n')
}

// ---- 解析结果合并 ----
const IDENTITY: Partial<Record<GroupType, string[]>> = {
  education: ['school'], work: ['organization'], internship: ['organization'], project: ['title'], research: ['title'],
  award: ['title'], certificate: ['title'], publication: ['title'], language: ['language'], family: ['name'], qa: ['question'], other: ['title'],
}
const SECOND: Partial<Record<GroupType, string[]>> = {
  education: ['degree', 'major'], work: ['role', 'startDate'], internship: ['role', 'startDate'], award: ['level', 'date'],
}

const alike = (a?: string, b?: string) => {
  const x = norm(a ?? '')
  const y = norm(b ?? '')
  return !!x && !!y && (x === y || (Math.min(x.length, y.length) >= 4 && (x.includes(y) || y.includes(x))))
}
const compatible = (key: string, a?: string, b?: string) => {
  if (!a?.trim() || !b?.trim()) return true
  if (/date/i.test(key)) {
    const x = parseDate(a), y = parseDate(b)
    return !!x && !!y ? x.y === y.y && (!x.m || !y.m || x.m === y.m) : a === b
  }
  return alike(a, b) || norm(a) === norm(b)
}

function sameEntry(type: GroupType, a: Record<string, string>, b: Record<string, string>) {
  const ids = IDENTITY[type]
  if (!ids) return false
  return ids.every((k) => alike(a[k], b[k])) && (SECOND[type] ?? []).every((k) => compatible(k, a[k], b[k]))
}

/** 资料主人的姓名，和用户名（给自己看的）分开 */
export const owner = (v: Vault): { name: string; nameEn: string } => {
  const b = basicOf(v)
  return { name: b.name?.trim() ?? '', nameEn: b.nameEn?.trim() || v.nameEn || '' }
}

export function freeName(name: string, taken: string[]): string {
  let to = name
  for (let i = 2; taken.includes(to); i++) to = `${name} ${i}`
  return to
}
/** 新用户用第一份资料里的姓名起名，重名时加编号；之后用户随便改 */
export function identify(v: Vault, name: string | undefined, kind: Kind, taken: string[] = []): void {
  if (!vaultSize(v)) v.kind = kind
  if (!v.unnamed || !name) return
  v.name = freeName(name, taken)
  v.kind = kind
  delete v.unnamed
}

/** 模型的提问：没有问题文字的丢掉 */
function toDoubts(raw: unknown): Doubt[] {
  return (Array.isArray(raw) ? raw : []).flatMap((x): Doubt[] => {
    const q = typeof x === 'string' ? x : String(x?.q ?? '')
    if (!q.trim()) return []
    return [{ q: q.trim().slice(0, 200), options: (Array.isArray(x?.options) ? x.options : []).map(String).filter((o: string) => o.trim()).slice(0, 6), ...(x?.multi === true ? { multi: true } : {}), ...(x?.about ? { about: String(x.about).slice(0, 300) } : {}) }]
  }).slice(0, 5)
}

/** 模型根据用户的一句话给出的改动 */
export interface Ops { set: [string, string][]; add: Extraction['groups']; remove: string[]; search: string[]; reply: string; kind?: Kind; nameEn: string; asks: Doubt[] }
export function toOps(raw: any): Ops {
  const ex = toExtraction({ entries: raw?.add })
  const str = (x: unknown) => (typeof x === 'string' || typeof x === 'number' ? String(x).trim() : '')
  return {
    set: Object.entries(raw?.set ?? {}).map(([k, x]): [string, string] => [k.replace(/^@/, ''), str(x)]).filter(([k, x]) => k.includes('.') && x),
    add: ex.groups, remove: (Array.isArray(raw?.remove) ? raw.remove : []).map((x: unknown) => str(x).replace(/^@/, '')).filter(Boolean),
    search: (Array.isArray(raw?.search) ? raw.search : []).map(str).filter(Boolean).slice(0, 4), reply: str(raw?.reply),
    kind: raw?.kind === 'org' ? 'org' : raw?.kind === 'person' ? 'person' : undefined, nameEn: str(raw?.nameEn), asks: toDoubts(raw?.ask),
  }
}

/** 执行改动，返回和现有资料对不上的地方。引用先全部定位再修改，避免编号错位 */
export function applyOps(v: Vault, ops: Ops, from: From): Conflict[] {
  if (ops.kind && (v.unnamed || !vaultSize(v))) v.kind = ops.kind
  const at = (ref: string) => {
    const m = ref.match(/^(\w+)(?:\.(\d+))?(?:\.(.+))?$/)
    if (!m) return null
    const type = m[1] as GroupType
    return { type, g: type === 'basic' ? ensureBasic(v) : groupsOf(v, type)[+(m[2] ?? 0)], key: m[3] ?? '' }
  }
  const sets = ops.set.map(([ref, value]) => ({ t: at(ref), value }))
  const gone = ops.remove.map(at)
  for (const { t, value } of sets) if (t?.g && t.key) t.g.fields[canonicalKey(t.type, t.key, v.kind)] = value
  for (const t of gone) {
    if (!t?.g) continue
    if (t.key) delete t.g.fields[canonicalKey(t.type, t.key, v.kind)]
    else if (t.type !== 'basic') v.groups = v.groups.filter((g) => g !== t.g)
  }
  return mergeExtraction(v, { kind: v.kind, category: '', title: '', titleEn: '', nameEn: ops.nameEn, groups: ops.add }, from)
}

/** 解析出的姓名与用户资料不同：多半传错了人的文件 */
export function nameMismatch(v: Vault, ex: Extraction): string | null {
  const mine = basicOf(v)
  const theirs = ex.groups.find((g) => g.type === 'basic')?.fields
  if (!mine.name || !theirs?.name) return null
  const known = [mine.name, mine.nameEn].filter(Boolean).map((x) => norm(x!))
  // 中英文写法不同无法判断真伪，不拦
  const cjk = (s: string) => /[\u4e00-\u9fff]/.test(s)
  if (known.includes(norm(theirs.name)) || cjk(theirs.name) !== cjk(mine.name)) return null
  return theirs.name
}

/** 就地合并：只补空缺、不覆盖已有值；对不上的以冲突形式返回，由用户决定 */
export function mergeExtraction(v: Vault, ex: Extraction, from: From): Conflict[] {
  const conflicts: Conflict[] = []
  const credit = (g: Group) => { g.from = [from, ...(g.from ?? []).filter((x) => x.kind !== from.kind || (x.id ?? x.name) !== (from.id ?? from.name))].slice(0, 5) }
  const groups = [...ex.groups]
  if (ex.nameEn && !owner(v).nameEn && !groups.some((g) => g.type === 'basic' && (g.fields.nameEn || g.fields.英文名))) groups.push({ type: 'basic', fields: { nameEn: ex.nameEn } })
  for (const g of groups) {
    const fields: Record<string, string> = {}
    for (const [k, val] of Object.entries(g.fields)) if (val.trim()) fields[canonicalKey(g.type, k, v.kind)] ??= val.trim()
    if (!Object.keys(fields).length) continue
    if (g.type === 'basic' || g.type === 'skill') {
      const target = g.type === 'basic' ? ensureBasic(v) : v.groups.find((x) => x.type === 'skill')
      if (target) {
        for (const [k, val] of Object.entries(fields)) {
          const cur = target.fields[k]?.trim()
          if (!cur) { target.fields[k] = val; credit(target) }
          else if (g.type === 'skill') {
            const have = new Set(cur.split(/[,，、;；]/).map(norm))
            const add = val.split(/[,，、;；]/).filter((s) => s.trim() && !have.has(norm(s)))
            if (add.length) { target.fields[k] = `${cur}、${add.map((s) => s.trim()).join('、')}`; credit(target) }
          } else if (!alike(cur, val) && !(k === 'birthday' && compatible('date', cur, val))) {
            conflicts.push({ group: target.id, key: k, current: cur, incoming: val })
          }
        }
        continue
      }
    }
    const hit = v.groups.find((x) => x.type === g.type && sameEntry(g.type, x.fields, fields))
    if (hit) {
      for (const [k, val] of Object.entries(fields)) {
        const cur = hit.fields[k]?.trim()
        if (!cur) { hit.fields[k] = val; credit(hit) }
        else if (!compatible(k, cur, val)) conflicts.push({ group: hit.id, key: k, current: cur, incoming: val })
      }
    } else v.groups.push({ id: uid(), type: g.type, ...(g.section ? { section: g.section } : {}), fields, from: [from] })
  }
  return conflicts
}

const TYPES = new Set(Object.keys(TYPE_LABEL))

/** 校验模型返回的解析结果，丢弃不合规的部分 */
export function toExtraction(raw: unknown): Extraction {
  const r = (raw ?? {}) as Record<string, unknown>
  const str = (x: unknown): string =>
    Array.isArray(x) ? x.map(str).filter(Boolean).join('\n') : typeof x === 'string' ? x.trim() : typeof x === 'number' ? String(x) : ''
  const clean = (o: unknown) =>
    Object.fromEntries(
      Object.entries((o && typeof o === 'object' && !Array.isArray(o) ? o : {}) as object)
        .map(([k, x]) => [k, k === 'items' && Array.isArray(x) ? x.map(str).join('、') : str(x)] as const)
        .filter(([, x]) => x),
    )
  const kind: Kind = r.kind === 'org' ? 'org' : 'person'
  const groups: Extraction['groups'] = []
  const basic = clean(r.basic)
  if (Object.keys(basic).length) groups.push({ type: 'basic', fields: basic })
  for (const e of Array.isArray(r.entries) ? r.entries : []) {
    if (!e || typeof e !== 'object') continue
    const { type, section, ...rest } = e as Record<string, unknown>
    const fields = clean(rest)
    const t = (TYPES.has(type as string) && type !== 'basic' ? type : 'other') as GroupType
    if (Object.keys(fields).length) groups.push({ type: t, ...(t === 'other' && str(section) ? { section: str(section).slice(0, 16) } : {}), fields })
  }
  return { kind, category: str(r.category) || '其他', title: str(r.title).slice(0, 40), titleEn: str(r.titleEn).slice(0, 60), nameEn: str(r.nameEn).slice(0, 60), groups, asks: toDoubts(r.ask) }
}

export const groupTitle = (g: Group) => {
  const f = g.fields
  const main = f.school || f.organization || f.title || f.language || f.question || f.name || f.items || ''
  const sub = f.major || f.role || f.level || f.relation || ''
  return [main, sub].filter(Boolean).join(' · ') || `未命名${keyLabel(g.type, 'title') === '名称' ? '' : TYPE_LABEL[g.type]}`
}

/** 分区标题：用户改过的优先 */
export const sectionTitle = (v: Vault, g: Pick<Group, 'type' | 'section'>) =>
  g.type === 'other' && g.section ? g.section : v.titles?.[g.type] || (g.type === 'basic' ? '基本信息' : TYPE_LABEL[g.type])
export function renameSection(v: Vault, g: Pick<Group, 'type' | 'section'>, name: string): void {
  if (g.type === 'other') { for (const x of v.groups) if (x.type === 'other' && x.section === g.section) x.section = name || undefined }
  else v.titles = { ...v.titles, [g.type]: name || undefined }
}
