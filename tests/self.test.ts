import assert from 'node:assert/strict'
import test from 'node:test'
import { judge } from '../src/lib/judge.ts'
import { aboutSelf, matchFields, signatures } from '../src/lib/match.ts'
import { homeOf } from '../src/lib/shelf.ts'
import type { PageField, Vault } from '../src/lib/types.ts'

let n = 0
const f = (label: string, x: Partial<PageField> = {}): PageField => ({ id: `s${n++}`, kind: 'text', label, section: 'Personal Particulars', name: '', placeholder: '', autocomplete: '', inputType: 'text', options: [], required: true, maxLength: 0, accept: '', value: '', ours: false, ...x })
const vault: Vault = { id: 'v', name: '林示例', kind: 'person', createdAt: 0, updatedAt: 1, groups: [
  { id: 'b', type: 'basic', fields: { name: '林示例', birthday: '2001-02-03', politics: '群众' } },
  { id: 'e', type: 'education', fields: { school: '示例大学', degree: '本科', startDate: '2019-09', address: '示例市学院路1号' } },
] }
const run = (fields: PageField[], memory = {}) => { const r = matchFields(fields, vault, memory, 'r'); return fields.map((x) => (r.plans.find((p) => p.fieldId === x.id) ?? [...r.foreign, ...r.missing].find((p) => p.field.id === x.id))?.ref) }

test('以前错记成教育经历的姓名、生日不算数', () => {
  const xs = [f('Surname'), f('Given Name'), f('Name in Chinese (eg. 张三)'), f('Date of Birth', { kind: 'date' })]
  const sig = signatures(xs)
  const bad = Object.fromEntries(xs.map((x) => [sig.get(x.id)!, { ref: x.label === 'Date of Birth' ? 'education.1.startDate' : 'education.0.title', at: 1, by: 'user' as const }]))
  for (const m of [{}, bad]) assert.deepEqual(run(xs, m).filter((_, i) => i !== 2), ['basic.lastName', 'basic.firstName', 'basic.birthday'])
  assert.equal(run(xs)[2], 'basic.name')
})
test('就算在教育经历里，出生日期也不是入学时间；日期、学校照旧', () => {
  const s = { section: '教育经历' }
  assert.deepEqual(run([f('Date of Birth', { ...s, kind: 'date' }), f('学校名称', s), f('开始日期', s)]), ['basic.birthday', 'education.0.school', 'education.0.startDate'])
  assert.deepEqual([f('Date of Birth'), f('Surname'), f('Start Date'), f('Name of School'), f('Name', { section: '紧急联系人' })].map(aboutSelf), [true, true, false, false, false])
})
test('选项：有依据的不和说不出依据的摆在一起；都有依据的都留着', () => {
  const x = f('Political Affiliation', { kind: 'select', options: ['Public', 'Party member', 'Other'] })
  const g = { vault, docs: [], known: '', note: '', lang: 'en' as const }
  assert.deepEqual(judge(x, undefined, [{ text: 'Public', ref: 'basic.politics' }, { text: 'Other' }], g).choices.map((c) => c.value), ['Public'])
  assert.deepEqual(judge(x, undefined, [{ text: 'Party member' }, { text: 'Other' }], g).choices.map((c) => c.value), ['Party member', 'Other'])
})
test('文件按类别放；这一类被挪到自己的文件夹里就跟着放', () => {
  const d = (category: string, folder?: string) => ({ category, folder })
  assert.equal(homeOf('简历', []), '简历')
  assert.equal(homeOf('其他', []), '')
  assert.equal(homeOf('简历', [d('简历', '我的简历'), d('成绩单', '成绩单')]), '我的简历')
  assert.equal(homeOf('简历', [d('简历', '申请材料'), d('成绩单', '申请材料')]), '简历')
})
