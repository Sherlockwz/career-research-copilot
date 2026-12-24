import assert from 'node:assert/strict'
import test from 'node:test'
import { canonicalKey, sectionType } from '../src/lib/concepts.ts'
import { matchFields } from '../src/lib/match.ts'
import { mayChange } from '../src/lib/note.ts'
import { settle } from '../src/lib/review.ts'
import type { Extraction, Group, PageField, Vault } from '../src/lib/types.ts'
import { applyEdits, groupTitle, mergeExtraction, moveStray, resolveRef, tidyKeys } from '../src/lib/vault.ts'

const field = (id: string, x: Partial<PageField>): PageField => ({ id, kind: 'text', label: '', section: '', name: '', placeholder: '', autocomplete: '', inputType: 'text', options: [], required: false, maxLength: 0, accept: '', value: '', ours: false, ...x })
const vault = (...groups: Group[]): Vault => ({ id: 'v', name: '甲', kind: 'person', createdAt: 1, updatedAt: 1, groups })
const g = (id: string, type: Group['type'], fields: Record<string, string>): Group => ({ id, type, fields })
const page = { kind: 'page', name: 'x.com', at: 1 } as const
const ex = (groups: Extraction['groups'], title = ''): Extraction => ({ kind: 'person', category: '证件', title, titleEn: '', nameEn: '', groups, asks: [] })
const of = (v: Vault, type: string) => v.groups.filter((x) => x.type === type)

test('区块标题：学业资格是教育，专业资格是证书', () => {
  assert.equal(sectionType('Academic Qualifications'), 'education')
  assert.equal(sectionType('Professional Qualifications'), 'certificate')
  assert.equal(sectionType('Work Experience'), 'work')
  assert.equal(sectionType('English Language Test'), 'exam')
})

test('身份证号、护照号搬到各自那一份证件下，引用不变', () => {
  const v = vault(g('b', 'basic', { name: '张晓雨', idNumber: '110101200101010011', passport: 'E12345678', idType: 'ID card' }))
  assert.equal(tidyKeys(v), true)
  assert.deepEqual(of(v, 'document').map((x) => [x.fields.title, x.fields.number]), [['居民身份证', '110101200101010011'], ['护照', 'E12345678']])
  assert.deepEqual(v.groups[0].fields, { name: '张晓雨' })
  assert.equal(resolveRef(v, 'basic.idNumber'), '110101200101010011')
  assert.equal(resolveRef(v, 'basic.passport'), 'E12345678')
  assert.equal(tidyKeys(v), false)
})

test('旧的「证件有效期」：不知道是哪份就问，回答后并到那一份', () => {
  const v = vault({ id: 'o', type: 'other', section: '证件有效期', fields: { issueDate: '2020-01-02', expiryDate: '2030-01-02' } })
  tidyKeys(v)
  assert.equal(of(v, 'document').length, 1)
  assert.match(v.asks![0].q, /2030-01-02.*哪一份证件/)
  settle(v, [{ id: v.asks![0].id, picks: [1], text: '' }])
  assert.equal(of(v, 'document')[0].fields.title, '护照')
  assert.equal(v.asks!.length, 0)
})

test('不同证件各存各的有效期；表单写明是哪份才直接填，没写明的给选项', () => {
  const v = vault(g('b', 'basic', { name: '张晓雨' }))
  mergeExtraction(v, ex([{ type: 'document', fields: { title: '中华人民共和国居民身份证', number: '110101200101010011', expiryDate: '2040-05-06' } }]), { kind: 'doc', name: 'a.png', at: 1 })
  mergeExtraction(v, ex([{ type: 'document', fields: { expiryDate: '2031-07-08' } }], '护照'), { kind: 'doc', name: 'b.png', at: 1 })
  assert.deepEqual(of(v, 'document').map((x) => [x.fields.title, x.fields.expiryDate]), [['居民身份证', '2040-05-06'], ['护照', '2031-07-08']])
  const m = matchFields([field('a', { label: 'Passport Expiry Date' }), field('b', { label: '身份证有效期至' }), field('c', { label: 'Expiry Date' }), field('d', { label: '港澳通行证有效期' })], v, {}, 'r')
  assert.deepEqual(m.plans.map((p) => [p.fieldId, p.value]), [['a', '2031-07-08'], ['b', '2040-05-06']])
  assert.deepEqual(m.unsure.map((x) => [x.field.id, x.choices.map((c) => c.note)]), [['c', ['居民身份证', '护照']]])
  assert.deepEqual(m.missing.map((x) => x.field.id), ['d'])
})

test('家庭住址和通讯地址分开，只有另一个时给选项', () => {
  const v = vault(g('b', 'basic', { address: '上海市杨浦区邯郸路 1 号' }))
  const m = matchFields([field('a', { label: '通讯地址' }), field('b', { label: '家庭住址' })], v, {}, 'r')
  assert.deepEqual(m.plans.map((p) => p.fieldId), ['a'])
  assert.deepEqual(m.unsure.map((x) => x.field.id), ['b'])
})

test('工作经历里的地点不拿本人的住址来填', () => {
  const v = vault(g('b', 'basic', { city: '上海', country: '中国' }), g('w', 'work', { organization: '云帆数据', role: '工程师' }))
  const m = matchFields([field('o', { label: 'Company', section: 'Work Experience' }), field('c', { label: 'Country', section: 'Work Experience' }), field('l', { label: 'Location', section: 'Work Experience' })], v, {}, 'r')
  assert.ok(!m.plans.some((p) => p.fieldId === 'c' || p.fieldId === 'l'))
  assert.equal(m.home.get('l'), 'work.0.city')
})

test('页面上已经写着的那一条，后面的字段跟着它', () => {
  const v = vault(g('1', 'internship', { organization: '云帆数据', role: '后端' }), g('2', 'internship', { organization: '海星科技', role: '测试' }))
  const s = { section: '实习经历' }
  const m = matchFields([field('o', { label: '公司名称', value: '海星科技', ...s }), field('r', { label: '职位', ...s })], v, {}, 'r')
  assert.equal(m.plans.find((p) => p.fieldId === 'r')?.value, '测试')
})

test('考试一场一条，几次成绩不混', () => {
  const v = vault()
  mergeExtraction(v, ex([{ type: 'exam', fields: { title: 'IELTS', score: '6.5', date: '2023-05' } }, { type: 'exam', fields: { title: 'IELTS', score: '7.5', date: '2024-05' } }, { type: 'exam', fields: { title: 'GRE', score: '325' } }]), { kind: 'doc', name: 'a', at: 1 })
  assert.deepEqual(of(v, 'exam').map(groupTitle), ['IELTS · 6.5', 'IELTS · 7.5', 'GRE · 325'])
})

test('从网页存进来、看不出是哪一段的：问清楚再归位', () => {
  const v = vault({ ...g('b', 'basic', { name: '张晓雨', 机构名称: '海星科技', 考试类型: 'Others', 是否中国居民: 'Yes' }), src: { 机构名称: page, 考试类型: page, 是否中国居民: page } }, g('w', 'internship', { organization: '云帆数据' }))
  tidyKeys(v)
  assert.deepEqual(v.asks!.map((a) => a.move?.key), ['机构名称', '考试类型'])
  settle(v, [{ id: v.asks![0].id, picks: [v.asks![0].options.findIndex((x) => x.startsWith('新的'))], text: '' }])
  assert.deepEqual(of(v, 'work').map((x) => x.fields.organization), ['海星科技'])
  assert.equal(v.groups[0].fields.机构名称, undefined)
  moveStray(v, '考试类型', 'keep')
  v.asks = []
  assert.equal(tidyKeys(v), false)
})

test('没有名称的条目显示内容，不写「未命名」', () => {
  assert.equal(groupTitle({ ...g('x', 'other', { issueDate: '2020-01-01' }), section: '体检' }), '体检')
  assert.equal(groupTitle(g('y', 'other', { room: '301 室' })), '301 室')
  assert.equal(canonicalKey('exam', 'Test Date'), 'date')
})

test('在网页上补填的护照有效期，存到护照下面', () => {
  const v = vault(g('b', 'basic', { name: '张晓雨' }), g('p', 'document', { title: '护照', number: 'E1' }))
  applyEdits(v, [{ host: 'x.com', sig: 's', label: 'Passport expiry date', value: '2031-07-08', long: false, vaultId: 'v', at: 1 }] as never)
  assert.equal(v.groups[1].fields.expiryDate, '2031-07-08')
})

test('只有以后会更新的网页才问要不要加进连接器', () => {
  for (const u of ['https://xiaoyu.dev/', 'https://github.com/xiaoyu', 'https://lab.example.edu.cn/people/zhang']) assert.equal(mayChange(u), true, u)
  for (const u of ['https://x.com/cv.pdf', 'https://arxiv.org/abs/2401.01234', 'https://doi.org/10.1/abc', 'https://news.example.com/2024/05/12/award/', 'https://mp.weixin.qq.com/s/abc']) assert.equal(mayChange(u), false, u)
})
