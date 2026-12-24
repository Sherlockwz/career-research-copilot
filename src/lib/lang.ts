// 填写语言：按页面的语言填。资料是中文而页面是英文时，能确定的本地换算，其余交给模型翻译。
import type { PageField, Vault } from './types.ts'

export type Lang = 'zh' | 'en'
export const hasCjk = (s: string) => /[\u3400-\u9fff]/.test(s)
// 括号里多半是举例或说明，如「Name in Chinese (eg. 张三)」
const bare = (f: PageField) => (f.label || f.placeholder || f.name.replace(/([a-z])([A-Z])/g, '$1 $2')).replace(/[(（【[].*?([)）】\]]|$)/g, ' ')

/** 看多数字段用什么语言，不会因为一个标签里举了中文例子就当成中文页面 */
export function pageLang(fields: PageField[]): Lang {
  const labels = fields.map(bare)
  const zh = labels.filter(hasCjk).length
  const en = labels.filter((l) => !hasCjk(l) && /[a-z]{2}/i.test(l)).length
  return en > zh ? 'en' : 'zh'
}
/** 页面说明里专门提到这一类内容用什么语言填，例如「please fill in the address in Chinese」 */
const TOPIC: [RegExp, RegExp][] = [[/address|地址|住址/i, /address|地址|住址/i], [/\bname\b|姓名/i, /\bname\b|姓名/i]]
export const LANG_RULE = /(\b(fill|write|enter|provide|complete|input|answer)\w*\b[^.!?。]{0,60}\bin (chinese|english)\b)|(\bin (chinese|english)\b(?=,? (and |but )?not (in )?(pinyin|english|chinese)))|(用|以|使用)(中文|英文|汉字)(填写|输入|作答|书写)|(填写|输入)(中文|英文)/i
/** 英文页面里单独要求中文的（中文姓名），中文页面里单独要求英文的（英文名、拼音） */
export function fieldLang(f: PageField, page: Lang, rules: string[] = []): Lang {
  const l = bare(f)
  for (const r of rules) if (!f.options.length && TOPIC.some(([a, b]) => a.test(l) && b.test(r)) && !/e-?mail|邮箱/i.test(l)) return /in chinese|中文|汉字/i.test(r.match(LANG_RULE)?.[0] ?? '') ? 'zh' : 'en'
  if (/中文|\bin chinese\b|chinese (name|character)/i.test(l)) return 'zh'
  if (/英文|拼音|\bin english\b|english name|pinyin/i.test(l)) return 'en'
  return hasCjk(l) && !/[a-z]{3}/i.test(l) ? 'zh' : page
}

const SURNAME = new Map([...'赵兆照zhao钱qian孙sun李黎励li周zhou吴武伍邬wu郑zheng王汪wang冯丰封feng陈谌chen褚楚储chu卫魏韦wei蒋江姜jiang沈申慎shen韩han杨羊阳yang朱诸祝竺zhu秦覃qin尤游you许徐胥xu何贺和he吕lv施石史时师shi张章zhang孔kong曹cao严颜闫阎燕晏言yan华hua金靳晋jin陶tao戚齐祁漆qi谢解xie邹zou喻于余俞虞郁尉庾yu柏白bai水shui窦dou云恽yun苏宿su潘pan葛盖戈ge奚习席xi范樊fan彭蓬peng郎lang鲁卢陆路芦lu昌常畅chang马麻ma苗缪miao凤方房fang花hua任ren袁元苑yuan柳刘留liu酆feng鲍包bao唐汤tang费fei廉连练lian岑cen薛xue雷lei倪nie滕teng殷尹银yin罗luo毕bi郝hao安an乐yue傅付符扶伏fu皮pi卞边bian康kang元yuan卜bu顾古谷gu孟meng平ping黄皇huang穆慕牧mu萧肖xiao姚yao邵绍shao湛zhan毛茅mao狄翟di米mi贝bei明ming臧zang计纪季吉冀姬ji成程承cheng戴代dai宋song庞pang熊xiong舒shu屈瞿曲qu项向xiang董dong梁liang杜du阮ruan蓝兰lan闵min强qiang贾jia娄楼lou危wei童佟tong郭guo梅mei盛sheng林蔺lin刁diao钟仲zhong邱丘裘仇qiu骆luo高皋gao夏xia蔡cai田tian胡扈hu凌令ling霍huo万wan柯ke管关官guan莫mo经荆景jing裘qiu干甘gan应ying宗zong丁ding宣xuan邓deng洪红hong左zuo崔cui龚宫公巩弓gong邢xing裴pei荣容戎rong翁weng家jia焦jiao巴ba牛钮niu隗wei山单shan宁ning甄zhen车che侯hou班ban秋qiu伊易yi叶ye司si黎li薄bo印yin怀huai蒲pu赖lai卓zhuo屠涂tu蒙meng池迟chi乔qiao党dang冉ran桑sang温wen庄zhuang柴chai艾ai鱼yu廖liao欧ou沃wo耿geng满man匡kuang寇kou广guang东dong聂nie文闻wen都du敖ao冷leng辛xin阚kan那na简jian饶rao曾zeng沙sha鞠ju丰feng隋sui晁chao查zha靳jin宾bin尚shang商shang'.matchAll(/([\u4e00-\u9fff]+)([a-z]+)/g)].flatMap((m) => [...m[1]].map((c): [string, string] => [c, m[2]])))
const DOUBLE: Record<string, string> = { 欧阳: 'ouyang', 司马: 'sima', 上官: 'shangguan', 诸葛: 'zhuge', 东方: 'dongfang', 皇甫: 'huangfu', 尉迟: 'yuchi', 公孙: 'gongsun', 慕容: 'murong', 令狐: 'linghu', 长孙: 'zhangsun', 宇文: 'yuwen', 司徒: 'situ', 夏侯: 'xiahou', 端木: 'duanmu', 百里: 'baili', 南宫: 'nangong', 独孤: 'dugu' }
const cap = (s: string) => s[0].toUpperCase() + s.slice(1)

/** 英文页面上的姓、名：从英文名里拆，拆不准的不给 */
export function nameParts(name: string, nameEn: string): { last?: string; first?: string; full?: string } {
  if (name && !hasCjk(name)) return { full: name }
  const py = DOUBLE[name.slice(0, 2)] ?? SURNAME.get(name[0] ?? '')
  const last = py && cap(py === 'lv' ? 'lyu' : py)
  const words = hasCjk(nameEn) ? [] : nameEn.replace(/,/g, ' ').trim().split(/\s+/).filter(Boolean)
  if (words.length < 2) return { last }
  const at = words.findIndex((w) => (py === 'lv' ? ['lyu', 'lu', 'lv'] : [py]).includes(w.toLowerCase()))
  return at < 0 ? { last, full: nameEn } : { last: words[at], first: words.filter((_, i) => i !== at).join(' '), full: nameEn }
}

const EN: Record<string, string> = { 男: 'Male', 女: 'Female', 本科: "Bachelor's degree", 硕士: "Master's degree", 博士: 'PhD', 至今: 'Present', 中国: 'China', 汉族: 'Han', 未婚: 'Single', 已婚: 'Married', 居民身份证: 'ID Card', 护照: 'Passport', 英语: 'English', 中文: 'Chinese' }

/** 资料里的一个值换成英文；没有把握返回 null，由模型翻译 */
export function toEnglish(v: Vault, ref: string, value: string): string | null {
  const b = v.groups.find((g) => g.type === 'basic')?.fields ?? {}
  if (v.kind === 'person' && /^basic\.(name|lastName|firstName)$/.test(ref)) {
    const p = nameParts(b.name?.trim() ?? '', b.nameEn?.trim() || v.nameEn || '')
    const got = ref === 'basic.name' ? p.full : ref === 'basic.lastName' ? p.last : p.first
    if (got) return got
  }
  if (!hasCjk(value)) return value
  if (v.kind === 'org' && ref === 'basic.name' && b.nameEn?.trim() && !hasCjk(b.nameEn)) return b.nameEn.trim()
  if (ref === 'basic.nationality' && value === '中国') return 'Chinese'
  return v.en?.[value] ?? EN[value] ?? v.draft?.[value] ?? null
}
/** 中文页面上，只有外文写法时需要翻译的内容；账号、技能名这类照用原文 */
const WORDY = /\.(school|major|organization|role|title|description|address|homeAddress|courses|summary|city|province|hobbies)$/
export const needsZh = (ref: string, value: string) => WORDY.test(ref) && !hasCjk(value) && /[a-z]{3}/i.test(value)
/** 记着的中文译法 */
export const toChinese = (v: Vault, value: string): string | null => v.en?.[value] ?? v.draft?.[value] ?? null
/** 模型翻译的，用户还没看过 */
export const unread = (v: Vault, value: string) => !v.en?.[value] && !EN[value] && !!v.draft?.[value]
