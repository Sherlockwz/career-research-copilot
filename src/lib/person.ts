// 两个名字是不是同一个人（纯函数）。同一种文字直接比；一个中文一个拼音时看姓对不对得上
import { norm } from './text.ts'

const SURNAMES: Record<string, string> = {}
for (const line of `an安 bai白柏 bao包鲍 bi毕 bian卞边 cai蔡 cao曹 cen岑 chai柴 chang常 che车 chen陈 cheng程成 chi池 chu褚储楚 cui崔 dai戴 deng邓 di狄 ding丁 dong董 dou窦 du杜 duan段 fan范樊 fang方房 fei费 feng冯封 fu付傅符 gan甘 gao高 ge葛 geng耿 gong龚宫 gu顾古谷 guan关管 guo郭 han韩 hang杭 hao郝 he何贺 hong洪 hou侯 hu胡 hua花 huang黄 huo霍 ji季纪吉姬 jia贾 jian简 jiang江蒋姜 jiao焦 jin金靳 jing荆景 ju鞠 kang康 ke柯 kong孔 kuang邝匡 lai赖 lan兰蓝 lang郎 lei雷 leng冷 li李黎厉 lian连 liang梁 liao廖 lin林 ling凌 liu刘柳 long龙 lou娄楼 lu陆卢鲁路 luo罗骆 lv吕 ma马麻 mai麦 mao毛茅 mei梅 meng孟蒙 mi米 miao苗缪 min闵 mo莫 mu穆牟 ni倪 nie聂 ning宁 niu牛 ou欧 pan潘 pang庞 pei裴 peng彭 pu蒲浦 qi齐戚祁 qian钱 qiao乔 qin秦覃 qiu邱丘裘 qu曲瞿屈 quan权全 rao饶 ren任 rong荣容 ruan阮 sang桑 sha沙 shang尚商 shao邵 shen沈申 sheng盛 shi石史施时 shu舒 si司 song宋 su苏 sun孙 tan谭谈 tang唐汤 tao陶 teng滕 tian田 tong童佟 tu涂屠 wan万 wang王汪 wei魏韦卫 wen温文 weng翁 wu吴武伍邬 xi席奚 xia夏 xiang向项 xiao肖萧 xie谢解 xin辛 xing邢 xiong熊 xu徐许 xuan宣 xue薛 yan严颜闫阎 yang杨阳 yao姚 ye叶 yi易 yin尹殷 ying应 you尤游 yu于余俞喻虞郁 yuan袁 yue岳 yun云 zeng曾 zhai翟 zhan詹 zhang张章 zhao赵 zheng郑 zhong钟仲 zhou周 zhu朱祝诸 zhuang庄 zhuo卓 zou邹 zuo左
ouyang欧阳 situ司徒 sima司马 shangguan上官 zhuge诸葛 huangfu皇甫 dongfang东方 ximen西门`.split(/\s+/)) {
  const [, py, hans] = line.match(/^([a-z]+)(.+)$/)!
  if (py.length > 4 && /^(欧阳|司徒|司马|上官|诸葛|皇甫|东方|西门)$/.test(hans) || /^(司徒|司马|西门)$/.test(hans)) SURNAMES[hans] = py
  else for (const c of hans) SURNAMES[c] = py
}
const PINYIN = new Set([...Object.values(SURNAMES), 'lyu', 'lu'])

const hansOf = (s: string) => s.match(/[\u4e00-\u9fff·]{2,}/)?.[0] ?? ''
const wordsOf = (s: string): string[] => s.toLowerCase().match(/[a-z]+/g) ?? []
const surnameOf = (hans: string) => SURNAMES[hans.slice(0, 2)] ?? SURNAMES[hans[0]]

/** 看着像一个人的姓名，不是「求职」「我的资料」这类叫法 */
export function likePerson(s: string): boolean {
  const hans = s.trim()
  if (/^[\u4e00-\u9fff]+$/.test(hans)) return SURNAMES[hans.slice(0, 2)] ? hans.length <= 4 : hans.length >= 2 && hans.length <= 3 && !!SURNAMES[hans[0]]
  const w = wordsOf(s)
  return /^[A-Za-z][A-Za-z ,.'-]+$/.test(hans) && w.length >= 2 && w.length <= 4 && (PINYIN.has(w[0]) || PINYIN.has(w[w.length - 1]!))
}

/** 是同一个人 true，不是 false，看不出来 null */
export function samePerson(mine: (string | undefined)[], theirs: (string | undefined)[]): boolean | null {
  const [a, b] = [mine, theirs].map((x) => x.filter((s): s is string => !!s?.trim()))
  if (!a.length || !b.length) return null
  if (a.some((x) => b.some((y) => norm(x) === norm(y)))) return true
  const [ha, hb] = [a, b].map((x) => x.map(hansOf).filter(Boolean))
  if (ha.length && hb.length) return ha.some((x) => hb.includes(x))
  const [wa, wb] = [a, b].map((x) => x.filter((s) => !hansOf(s)).map((s) => wordsOf(s)).filter((w) => w.length))
  const letters = (w: string[]) => [...w.join('')].sort().join('')
  if (wa.some((x) => wb.some((y) => letters(x) === letters(y)))) return true
  const hans = [...ha, ...hb].find((x) => x.length <= 4 && surnameOf(x))
  if (!hans) return !ha.length && !hb.length && wa.length && wb.length ? false : null
  const py = surnameOf(hans)
  const latin = ha.length ? wb : wa
  const ok = (w: string) => w === py || (w.length > py.length && (w.startsWith(py) || w.endsWith(py))) || (py === 'lv' && /^(lu|lyu|lü)/.test(w))
  return latin.length && !latin.some((w) => w.some(ok)) ? false : null
}
