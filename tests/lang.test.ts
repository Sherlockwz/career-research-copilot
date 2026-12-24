import test from 'node:test'
import assert from 'node:assert/strict'
import { judge } from '../src/lib/judge.ts'
import { fieldLang, nameParts, pageLang } from '../src/lib/lang.ts'
import { fileName, matchFields, vague } from '../src/lib/match.ts'
import { applyTracked, reject, live } from '../src/lib/review.ts'
import { toOps } from '../src/lib/vault.ts'
import { originOf } from '../src/lib/vault.ts'
import type { PageField, Vault } from '../src/lib/types.ts'

let n = 0
const f = (label: string, x: Partial<PageField> = {}): PageField => ({ id: `0:${n++}`, kind: 'text', label, section: '', name: '', placeholder: '', autocomplete: '', inputType: 'text', options: [], required: false, maxLength: 0, accept: '', value: '', ours: false, ...x })
const vault = (): Vault => ({
  id: 'v', name: '求职', kind: 'person', createdAt: 0, updatedAt: 1,
  groups: [
    { id: 'b', type: 'basic', fields: { name: '张晓雨', nameEn: 'Xiaoyu Zhang', phone: '13800001111', country: '中国', politics: '共青团员', address: '中国' } },
    { id: 'e', type: 'education', fields: { school: '某某大学', degree: '本科', major: '软件工程' } },
  ],
})
const run = (fields: PageField[], v = vault()) => {
  const r = matchFields(fields, v, {}, 'r')
  return { r, got: fields.map((x) => r.plans.find((p) => p.fieldId === x.id)?.value ?? null) }
}

test('页面语言看多数字段，不受标签里的例子影响', () => {
  const en = [f('Surname'), f('Given Name'), f('Name in Chinese (eg. 张三)')]
  assert.equal(pageLang(en), 'en')
  assert.deepEqual(en.map((x) => fieldLang(x, 'en')), ['en', 'en', 'zh'])
  assert.equal(pageLang([f('姓名'), f('GitHub'), f('手机号码')]), 'zh')
  assert.equal(fieldLang(f('英文名'), 'zh'), 'en')
})

test('英文页面：姓名用英文名，中文姓名那一栏用中文，中文内容等翻译而不是照抄', () => {
  const { got, r } = run([f('Surname'), f('Given Name'), f('Name in Chinese (eg. 张三)'), f('Mobile phone'), f('Major')])
  assert.deepEqual(got, ['Zhang', 'Xiaoyu', '张晓雨', '13800001111', null])
  assert.deepEqual(r.foreign.map((x) => x.value), ['软件工程'])
  const v = vault()
  v.en = { 软件工程: 'Software Engineering' }
  assert.deepEqual(run([f('Surname'), f('Major')], v).got, ['Zhang', 'Software Engineering'])
  assert.deepEqual(nameParts('欧阳小明', 'Xiaoming Ouyang'), { last: 'Ouyang', first: 'Xiaoming', full: 'Xiaoming Ouyang' })
  assert.deepEqual(nameParts('吕小明', 'Lyu Xiaoming').last, 'Lyu')
  assert.deepEqual(nameParts('张晓雨', ''), { last: 'Zhang' })
})

test('详细地址不能拿国家或城市凑数', () => {
  for (const x of ['China', '中国', '浙江省杭州市', 'Hangzhou, Zhejiang, China']) assert.equal(vague(f('Detailed Address'), x), true, x)
  for (const x of ['杭州市西湖区文三路 1 号', '1 Wensan Road, Hangzhou']) assert.equal(vague(f('详细地址'), x), false, x)
  assert.deepEqual(run([f('Detailed Address'), f('First name')]).got[0], null)
  assert.equal(run([f('详细地址'), f('姓名')]).got[0], null)
})

test('模型的回答：有依据才填，推断的给用户选，编造的丢掉', () => {
  const g = { vault: vault(), docs: [], known: '13800001111zhangsan', note: '', lang: 'en' as const }
  const j = (x: PageField, a?: { text: string; ref?: string }, more: { text: string; ref?: string }[] = [], lang: 'zh' | 'en' = 'en') => judge(x, a, more, { ...g, lang })
  assert.equal(j(f('Phone'), { text: '@basic.phone' }).plan?.value, '13800001111')
  const major = j(f('Major'), { text: 'Software Engineering', ref: 'education.0.major' }).plan
  assert.deepEqual([major?.value, major?.check], ['Software Engineering', '由「软件工程」翻译'])
  // 没有依据
  assert.deepEqual(j(f('City'), { text: 'Hangzhou' }), { choices: [{ value: 'Hangzhou' }] })
  // 引用不存在的资料、中文写进英文框、没出现过的号码、不够详细的地址
  assert.deepEqual(j(f('City'), { text: '@basic.city' }), { choices: [] })
  assert.deepEqual(j(f('City'), { text: '杭州' }), { choices: [] })
  assert.deepEqual(j(f('Passport No.'), { text: 'E12345678' }), { choices: [] })
  assert.deepEqual(j(f('Detailed Address'), { text: 'China', ref: 'basic.address' }), { choices: [] })
  // 拿不准的几个候选去重后交给用户
  assert.deepEqual(j(f('意向城市'), undefined, [{ text: '杭州' }, { text: '杭州' }, { text: '上海' }], 'zh').choices.map((c) => c.value), ['杭州', '上海'])
  assert.equal(judge(f('City'), { text: 'Hangzhou' }, [], { ...g, note: 'city: Hangzhou' }).plan?.check, '按备注填写')
})

test('文件名整个可改，前面的名字也包括在内', () => {
  const d = { name: 'a.PDF', title: '简历', titleEn: 'Resume' }
  assert.equal(fileName({ name: '张晓雨', nameEn: 'Zhang Xiaoyu' }, d, 'zh'), '张晓雨_简历.pdf')
  assert.equal(fileName({ name: '张晓雨' }, { ...d, file: 'XY/后端' }, 'zh'), 'XY 后端.pdf')
  assert.equal(fileName({ name: '张晓雨', nameEn: 'Zhang Xiaoyu' }, { ...d, file: 'x' }, 'en'), 'Zhang Xiaoyu_Resume.pdf')
})

test('来源记到每个字段，拒绝改动后还原', () => {
  const v = vault()
  applyTracked(v, toOps({ set: { 'basic.phone': '13900002222', 'basic.city': '上海' } }), { kind: 'doc', name: '名片', at: 5 })
  const b = v.groups[0]
  assert.deepEqual([originOf(b, 'phone')[0].name, originOf(b, 'city')[0].name], ['名片', '名片'])
  reject(v, live(v).map((c) => c.id))
  assert.deepEqual([b.src?.phone, b.src?.city, b.fields.city], [undefined, undefined, undefined])
})
