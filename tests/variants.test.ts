import assert from 'node:assert/strict'
import test from 'node:test'
import { mergeExtraction, itemsOf, setField, variant } from '../src/lib/vault.ts'
import { matchFields } from '../src/lib/match.ts'
import { parseJson } from '../src/lib/llm.ts'
import type { Extraction, From, PageField, Vault } from '../src/lib/types.ts'

const doc = (id: string): From => ({ kind: 'doc', id, name: `${id}.pdf`, at: 1 })
const vault = (groups: Vault['groups'] = []): Vault => ({ id: 'v', name: 'x', kind: 'person', createdAt: 0, updatedAt: 0, groups })
const ex = (...groups: Extraction['groups']): Extraction => ({ category: '简历', title: '', titleEn: '', kind: 'person', groups } as Extraction)
const field = (label: string, o: Partial<PageField> = {}): PageField => ({ id: label, kind: 'text', label, section: '', name: '', placeholder: '', autocomplete: '', inputType: 'text', options: [], required: false, maxLength: 0, accept: '', value: '', ours: false, ...o })

test('中英文两版简历合成一条，两种语言都留着，不当成冲突', () => {
  const v = vault()
  mergeExtraction(v, ex({ type: 'education', fields: { school: '浙江大学', major: '软件工程', degree: '本科', startDate: '2019-09', endDate: '2023-06' } }), doc('zh'))
  const c = mergeExtraction(v, ex({ type: 'education', fields: { school: 'Zhejiang University', major: 'Software Engineering', degree: 'Bachelor', startDate: '2019-09', endDate: '2023-06' } }), doc('en'))
  assert.equal(c.length, 0)
  const e = v.groups.filter((g) => g.type === 'education')
  assert.equal(e.length, 1)
  assert.deepEqual([e[0].fields.school, e[0].alt?.school, e[0].alt?.major], ['浙江大学', 'Zhejiang University', 'Software Engineering'])
  assert.equal(variant(v, 'education.0.school', 'en'), 'Zhejiang University')
  assert.equal(variant(v, 'education.0.school', 'zh'), '浙江大学')
})

test('时间不同的两段经历不会因为语言不同被合到一起', () => {
  const v = vault()
  mergeExtraction(v, ex({ type: 'education', fields: { school: '浙江大学', startDate: '2019-09', endDate: '2023-06' } }), doc('zh'))
  mergeExtraction(v, ex({ type: 'education', fields: { school: 'Fudan University', startDate: '2023-09', endDate: '2026-06' } }), doc('en'))
  assert.equal(v.groups.filter((g) => g.type === 'education').length, 2)
})

test('技能逐项记来源，自己加的只算自己加的那项', () => {
  const v = vault()
  mergeExtraction(v, ex({ type: 'skill', fields: { items: 'Java、Go' } }), doc('a'))
  mergeExtraction(v, ex({ type: 'skill', fields: { items: 'Go、软考高级' } }), doc('b'))
  const g = v.groups.find((x) => x.type === 'skill')!
  assert.deepEqual(itemsOf(g.fields.items), ['Java', 'Go', '软考高级'])
  const by = (k: string) => g.parts!.items[k].map((f) => f.id ?? f.name)
  assert.deepEqual([by('java'), by('go'), by('软考高级')], [['a'], ['a', 'b'], ['b']])
  setField(g, 'items', 'Java、Go、软考高级、Rust')
  assert.deepEqual([by('java'), by('rust')], [['a'], ['你']])
})

test('填写先用页面语言的现成写法，没有才翻译；没核对过的译文每次都提醒', () => {
  const v = vault([{ id: 'e', type: 'education', fields: { school: '浙江大学', major: '软件工程' }, alt: { school: 'Zhejiang University' } }])
  const page = [field('University'), field('Major'), field('Surname'), field('Email')]
  const m = matchFields(page, v, {}, 'r')
  assert.equal(m.plans.find((p) => p.fieldId === 'University')?.value, 'Zhejiang University')
  assert.equal(m.plans.find((p) => p.fieldId === 'University')?.check, undefined)
  assert.ok(m.foreign.some((x) => x.field.label === 'Major'))
  v.draft = { 软件工程: 'Software Engineering' }
  assert.match(matchFields(page, v, {}, 'r').plans.find((p) => p.fieldId === 'Major')?.check ?? '', /由「软件工程」翻译/)
  v.en = { 软件工程: 'Software Engineering' }
  assert.equal(matchFields(page, v, {}, 'r').plans.find((p) => p.fieldId === 'Major')?.check, undefined)
})

test('逐级下拉：资料写到哪级填到哪级；学校、户口所在地不拿现住址去填', () => {
  const v = vault([{ id: 'b', type: 'basic', fields: { name: '张晓雨', address: '浙江省杭州市' } }])
  const row = (label: string) => [['广东省', '浙江省', '江苏省'], ['宁波市', '杭州市'], ['上城区', '西湖区']].map((options, i) => field(label, { id: `${label}${i}`, kind: 'select', options }))
  const m = matchFields(row('现居地址'), v, {}, 'r')
  assert.deepEqual(m.plans.map((p) => p.value), ['浙江省', '杭州市'])
  assert.match(m.missing[0].what, /没有写到区县/)
  for (const l of ['学校所在地', '户口所在地']) assert.equal(matchFields(row(l), v, {}, 'r').plans.length, 0, l)
})

test('模型返回的 JSON 有小毛病也能读，缺内容的不猜', () => {
  assert.deepEqual(parseJson('<think>想一想 {不是}</think>好的：\n```json\n{"a": "第一行\n第二行", "b": [1, 2,],}\n```\n完成'), { a: '第一行\n第二行', b: [1, 2] })
  assert.deepEqual(parseJson('{"a": "他说"可以"了", "b": 1}'), { a: '他说"可以"了', b: 1 })
  assert.throws(() => parseJson('{"a": "写到一半'))
  assert.throws(() => parseJson('抱歉，我不能处理'))
})
