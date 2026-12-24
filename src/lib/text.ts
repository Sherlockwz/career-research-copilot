// 文本归一化与选项匹配。页面脚本也会用到，保持零依赖。

export const norm = (s: string) =>
  s.normalize('NFKC').toLowerCase().replace(/[\s*＊:：()（）[\]【】"'“”‘’、,，.。/\\|_\-–—?？!！]/g, '')

export const squash = (s: string) => s.replace(/\s+/g, ' ').trim()

// 同一含义的不同写法；命中同组即视为相等
const SYNONYMS: string[][] = [
  ['男', '男性', '男士', 'male', 'm', 'man', '先生', 'mr'],
  ['女', '女性', '女士', 'female', 'f', 'woman', '小姐', 'ms'],
  ['本科', '大学本科', '学士', 'bachelor', 'bachelors', 'bachelorsdegree', 'bachelordegree', 'undergraduate', 'bs', 'ba', 'bsc', '本科学士', '学士学位'],
  ['硕士', '硕士研究生', '研究生', 'master', 'masters', 'mastersdegree', 'masterdegree', 'ms', 'msc', 'ma', '硕士学位', 'postgraduate'],
  ['博士', '博士研究生', 'phd', 'doctor', 'doctorate', 'doctoral', 'doctoraldegree', '博士学位'],
  ['大专', '专科', '大学专科', 'associate', 'associatedegree', 'diploma', '高职'],
  ['高中', '中学', 'highschool', 'secondaryschool'],
  ['中国', '中国大陆', '中华人民共和国', 'china', 'cn', 'chn', 'chinamainland', 'mainlandchina', 'chinese', 'peoplesrepublicofchina'],
  ['美国', 'usa', 'us', 'unitedstates', 'unitedstatesofamerica'],
  ['英国', 'uk', 'unitedkingdom', 'gb', 'greatbritain'],
  ['汉族', '汉', 'han'],
  ['居民身份证', '身份证', '中国居民身份证', 'idcard', 'nationalid', 'chineseidcard', 'residentidentitycard', 'residentidcard', 'chineseresidentidentitycard', 'identitycard', 'prcidcard', 'chinaidcard', '大陆居民身份证'],
  ['护照', 'passport'],
  ['共青团员', '团员', '中国共产主义青年团团员', 'leaguemember', 'communistyouthleaguemember', 'memberofthecommunistyouthleague', 'memberofcommunistyouthleague', 'cylmember', 'memberofcyl'],
  ['中共党员', '党员', '中国共产党党员', 'cpcmember', 'ccpmember', 'partymember', 'communistpartymember', 'memberofcpc', 'memberofthecommunistparty', 'memberofthecpc', 'memberofccp'],
  ['群众', '普通群众', 'masses', 'themasses', 'generalpublic', 'nonpartymember', 'nonparty'],
  ['未婚', 'single', 'unmarried'],
  ['已婚', 'married'],
  ['全日制', '统招全日制', 'fulltime', '全职'],
  ['非全日制', 'parttime', '兼职'],
  ['是', 'yes', 'y', 'true', '有', '同意'],
  ['否', 'no', 'n', 'false', '无', '不是', '没有'],
  ['英语', 'english', '英文'],
  ['中文', 'chinese', '汉语', '普通话', 'mandarin'],
]
const GROUPS_OF = new Map<string, Set<number>>()
SYNONYMS.forEach((g, i) => g.forEach((w) => GROUPS_OF.set(w, (GROUPS_OF.get(w) ?? new Set()).add(i))))

const sameMeaning = (a: string, b: string) => {
  const ga = GROUPS_OF.get(a)
  const gb = GROUPS_OF.get(b)
  return !!ga && !!gb && [...ga].some((i) => gb.has(i))
}

/** 同一个词，或者同一含义的不同写法（本科 / Bachelor） */
export const sameWord = (a: string, b: string) => { const [x, y] = [norm(a), norm(b)]; return !!x && (x === y || sameMeaning(x, y)) }

/** 在选项里找与 value 对应的一项，返回下标；找不到返回 -1，不瞎猜 */
export function matchOption(options: string[], value: string): number {
  const v = norm(value)
  if (!v) return -1
  const opts = options.map(norm)
  let i = opts.indexOf(v)
  if (i >= 0) return i
  i = opts.findIndex((o) => o && sameMeaning(o, v))
  if (i >= 0) return i
  if (/^\d+$/.test(v)) return opts.findIndex((o) => /^\d+\D?$/.test(o) && parseInt(o, 10) === parseInt(v, 10))
  // 包含关系只在唯一命中时采用，避免「否」命中「是否」之类的误配
  if (v.length < 2) return -1
  const hits = opts.flatMap((o, k) => (o.length >= 2 && (o.includes(v) || v.includes(o)) ? [k] : []))
  if (hits.length === 1) return hits[0]
  if (hits.length > 1) {
    // 省市这类前缀匹配：广东 → 广东省
    const pre = hits.filter((k) => opts[k].startsWith(v))
    if (pre.length === 1) return pre[0]
  }
  return -1
}

const PROVINCES: Record<string, string> = Object.fromEntries('北京beijing 上海shanghai 天津tianjin 重庆chongqing 河北hebei 山西shanxi 辽宁liaoning 吉林jilin 黑龙江heilongjiang 江苏jiangsu 浙江zhejiang 安徽anhui 福建fujian 江西jiangxi 山东shandong 河南henan 湖北hubei 湖南hunan 广东guangdong 海南hainan 四川sichuan 贵州guizhou 云南yunnan 陕西shaanxi 甘肃gansu 青海qinghai 台湾taiwan 内蒙古innermongolia 广西guangxi 西藏tibet 宁夏ningxia 新疆xinjiang 香港hongkong 澳门macau 西藏xizang 内蒙古neimenggu 澳门macao'.split(' ').map((x) => { const m = x.match(/^([\u4e00-\u9fff]+)(.+)$/)!; return [m[2], m[1]] }))
/** 英文、拼音写的省名对应的中文；中文省名去掉「省」「自治区」。认不出返回空 */
export function provinceOf(s: string): string {
  if (/[\u4e00-\u9fff]/.test(s)) { const t = s.trim(); return Object.values(PROVINCES).find((p) => t.startsWith(p) && /^(省|市|壮族|回族|维吾尔)?(自治区|特别行政区)?$/.test(t.slice(p.length))) ?? '' }
  return PROVINCES[s.toLowerCase().replace(/\b(province|sheng|municipality|city|shi|autonomous region|zhuang|hui|uygh?ur|sar)\b/g, '').replace(/[^a-z]/g, '')] ?? ''
}
/** 省名的几种写法，中文在前 */
export const provinceNames = (s: string): string[] => { const zh = provinceOf(s); return zh ? [zh, ...Object.keys(PROVINCES).filter((k) => PROVINCES[k] === zh)] : [] }

export interface Place { country?: string; province?: string; city?: string; district?: string; /** 剩下的门牌街道 */ rest?: string }
const DIRECT = /^(北京|上海|天津|重庆)/
/** 从地址里拆出国家、省、市、区县。中文由大到小，英文由小到大 */
export function placeOf(address: string): Place {
  const raw = address.trim()
  if (!raw) return {}
  if (!/[\u4e00-\u9fff]/.test(raw)) {
    const parts = raw.split(/[,，;/]/).map((x) => x.replace(/\b\d{5,6}\b/g, '').trim()).filter(Boolean)
    const out: Place = {}
    if (/^((the )?people'?s republic of |mainland )?china$|^p\.?\s?r\.?\s?china$|^prc$/i.test(parts.at(-1) ?? '')) { out.country = 'China'; parts.pop() }
    const p = parts.findLastIndex((x) => provinceOf(x))
    if (p < 0) return out.country && parts.length === 1 ? { ...out, city: parts[0] } : parts.length ? { ...out, rest: parts.join(', ') } : out
    out.country = 'China'
    out.province = parts[p]
    const before = parts.slice(0, p)
    const name = (x: string) => x.replace(/\b(city|shi|district|qu|county|xian)\b/gi, '').trim()
    if (DIRECT.test(provinceOf(out.province))) out.city = out.province
    else if (before.length && !/district|county|\d/i.test(before.at(-1)!)) out.city = name(before.pop()!)
    if (before.length && /district|county|\bqu\b/i.test(before.at(-1)!)) out.district = name(before.pop()!)
    if (before.length) out.rest = before.join(', ')
    return out
  }
  const s = raw.replace(/^(中国|中华人民共和国)/, '').replace(/[\s,，/]/g, '')
  const p = s.match(/^(北京|上海|天津|重庆)市?|^(香港|澳门)(特别行政区)?|^[\u4e00-\u9fff]{2,3}省|^(内蒙古|广西|西藏|宁夏|新疆)([\u4e00-\u9fff]{0,3}自治区)?/)?.[0] ?? ''
  const direct = DIRECT.test(p)
  const rest = s.slice(p.length).replace(/^市(?!辖)/, '')
  // 直辖市常写两遍：北京市北京市海淀区
  const twice = direct ? rest.match(new RegExp(`^(${p.slice(0, 2)}市?|市辖区)`))?.[0] ?? '' : ''
  const c = direct ? '' : rest.match(/^[\u4e00-\u9fff]{2,8}?(市|自治州|地区|盟)/)?.[0] ?? ''
  const left = rest.slice(c.length + twice.length)
  const d = left.match(/^[\u4e00-\u9fff]{1,7}?(新区|区|县|旗|市)/)?.[0] ?? ''
  const out: Place = {}
  if (p || c) out.country = '中国'
  if (p) out.province = p
  if (c || direct) out.city = c || p
  if (d) out.district = d
  if (left.slice(d.length)) out.rest = left.slice(d.length)
  return out
}
/** 从地址里拆出省、市、区县，由大到小 */
export function regions(address: string): string[] {
  if (!/[\u4e00-\u9fff]/.test(address)) return []
  const { province = '', city = '', district = '' } = placeOf(address)
  return [province, city === province ? '' : city, district].filter(Boolean)
}

export interface YMD { y: number; m?: number; d?: number }

export function parseDate(s: string): YMD | null {
  const t = s.normalize('NFKC').trim()
  let m = t.match(/(\d{4})\s*[-/.年]\s*(\d{1,2})(?:\s*[-/.月]\s*(\d{1,2}))?/)
  if (!m) m = t.match(/^(\d{4})(\d{2})(\d{2})?$/)
  if (m) {
    const mo = +m[2]
    const d = m[3] ? +m[3] : undefined
    if (mo < 1 || mo > 12 || (d !== undefined && (d < 1 || d > 31))) return null
    return { y: +m[1], m: mo, d }
  }
  const en = t.match(/^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(?:(\d{1,2}),?\s+)?(\d{4})$/i)
  if (en) {
    const mo = 'janfebmaraprmayjunjulaugsepoctnovdec'.indexOf(en[1].toLowerCase()) / 3 + 1
    return { y: +en[3], m: mo, d: en[2] ? +en[2] : undefined }
  }
  const y = t.match(/^(\d{4})年?$/)
  return y ? { y: +y[1] } : null
}

const p2 = (n: number) => String(n).padStart(2, '0')

/** 按输入框的类型与占位符格式化日期；精度不够时返回 null（不编造「日」） */
export function formatDate(value: string, inputType: string, hint: string): string | null {
  const d = parseDate(value)
  if (!d) return null
  if (inputType === 'date') return d.m && d.d ? `${d.y}-${p2(d.m)}-${p2(d.d)}` : null
  if (inputType === 'month') return d.m ? `${d.y}-${p2(d.m)}` : null
  const f = hint.match(/(y{4}|年{4})?[-/.年]?m{2}[-/.月]?(d{2})?[-/.]?(y{4})?/i)
  if (f && /y{4}/i.test(f[0]) && /m{2}/i.test(f[0])) {
    if (!d.m || (/d{2}/i.test(f[0]) && !d.d)) return null
    return f[0].replace(/y{4}/i, String(d.y)).replace(/m{2}/i, p2(d.m)).replace(/d{2}/i, d.d ? p2(d.d) : '')
  }
  return value
}

/** 年 / 月 / 日 分开的下拉框：根据选项范围取对应部分 */
export function datePart(value: string, options: string[]): string | null {
  const d = parseDate(value)
  const nums = options.map((o) => o.match(/^\s*(\d{1,4})\s*[年月日]?\s*$/)?.[1]).filter(Boolean).map(Number)
  if (!d || nums.length < 3 || nums.length < options.length - 2) return null
  const max = Math.max(...nums)
  if (max >= 1900) return String(d.y)
  if (max <= 12) return d.m ? String(d.m) : null
  if (max <= 31) return d.d ? String(d.d) : null
  return null
}
