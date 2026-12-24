import assert from 'node:assert/strict'
import { test } from 'node:test'
import { joinItems } from '../src/lib/docs.ts'
import { matchFields } from '../src/lib/match.ts'
import type { Edit, Extraction, PageField, Vault } from '../src/lib/types.ts'
import { applyEdits, groupsOf, mergeExtraction, pin, pinned, sameEdit } from '../src/lib/vault.ts'
import { keepWhole } from '../src/lib/whole.ts'

const TEXT = `张晓雨
实习经历
云帆数据有限公司 · 后端开发实习生 2024.06 – 2024.09
负责列存引擎的字典编码，扫描平均耗时下降 37%
补充 180 个单元测试，覆盖率由 61% 提高到 84%
海星网络有限公司 · 测试实习生 2023.07 – 2023.12
搭建压测平台，覆盖 12 个核心接口
志愿活动
杭州马拉松 · 志愿者 2022.11
负责 30 公里补给点，服务 12 小时
示例简历 1 / 2
示例简历 2 / 2`
const ex = (groups: Extraction['groups']): Extraction => ({ kind: 'person', category: '简历', title: '简历', titleEn: '', nameEn: '', groups })
const intern = (organization: string, startDate: string, description?: string) => ({ type: 'internship' as const, fields: { organization, startDate, ...(description ? { description } : {}) } })

test('模型概括过的正文，照原文抄回来；漏掉的另存，一句不丢', () => {
  const r = keepWhole(ex([{ type: 'basic', fields: { name: '张晓雨' } }, intern('云帆数据有限公司', '2024-06', '负责列存引擎，补充单元测试')]), TEXT, '简历.pdf')
  assert.equal(r.groups[1].fields.description, '负责列存引擎的字典编码，扫描平均耗时下降 37%\n补充 180 个单元测试，覆盖率由 61% 提高到 84%')
  // 模型漏掉的下一段不会并到上一段里
  const other = r.groups.at(-1)!
  assert.equal(other.type, 'other')
  for (const x of ['海星网络', '覆盖 12 个核心接口', '服务 12 小时']) assert.ok(other.fields.description.includes(x), x)
  assert.ok(!/示例简历/.test(other.fields.description))
  assert.match(r.lost, /实习经历|海星/)
})
test('都收进来了就不多存；模型写的和原文不是一回事时不动', () => {
  const r = keepWhole(ex([{ type: 'basic', fields: { name: '张晓雨' } }, intern('云帆数据有限公司', '2024-06'), intern('海星网络有限公司', '2023-07', '完全是别的意思的一句话'), { type: 'other', fields: { title: '杭州马拉松', role: '志愿者', date: '2022-11' } }]), TEXT, '简历.pdf')
  assert.equal(r.groups[2].fields.description, '完全是别的意思的一句话')
  assert.equal(r.groups[3].fields.description, '负责 30 公里补给点，服务 12 小时')
})
test('重新读到更完整的正文就换上，用户自己写的不动', () => {
  const from = { kind: 'doc' as const, id: 'd', name: '简历.pdf', at: 1 }
  const v = (src?: object): Vault => ({ id: 'v', name: 'x', kind: 'person', createdAt: 0, updatedAt: 0, groups: [{ id: 'w', type: 'internship', fields: { organization: '云帆数据', description: '负责列存引擎' }, from: [from], ...(src ? { src: { description: src } } : {}) }] }) as Vault
  const full = '负责列存引擎的字典编码，扫描平均耗时下降 37%'
  const a = v(); mergeExtraction(a, ex([intern('云帆数据', '', full)]), from); assert.equal(a.groups[0].fields.description, full)
  const b = v({ kind: 'say', name: '你', at: 1 }); mergeExtraction(b, ex([intern('云帆数据', '', full)]), from); assert.equal(b.groups[0].fields.description, '负责列存引擎')
})
test('PDF 里带字距的中文不拆成一个一个字，英文单词之间的空格留着', () => {
  const put = (s: string, x: number, width: number, hasEOL = false) => ({ str: s, width, height: 10, transform: [1, 0, 0, 1, x, 0], hasEOL })
  assert.equal(joinItems([put('林', 0, 10), put('知', 14, 10), put('远', 28, 10), put('Lin', 60, 12), put('Zhiyuan', 76, 30, true)]).trim(), '林知远 Lin Zhiyuan')
})

let n = 0
const field = (label: string, section: string, x: Partial<PageField> = {}): PageField => ({ id: `f${n++}`, kind: 'text', label, section, name: '', placeholder: '', autocomplete: '', inputType: 'text', options: [], required: false, maxLength: 0, accept: '', value: '', ours: false, ...x })
const exams = (groups: object[]): Vault => ({ id: 'v', name: 'x', kind: 'person', createdAt: 0, updatedAt: 0, groups }) as Vault
test('考试：只用页面写明的那一种；日期不会当成开始、结束时间；没有这场的另起一条', () => {
  const fs = [field('Test Type', 'Language Proficiency', { value: 'TOEFL Internet-Based Test' }), field('Test Date', 'x'), field('Reading', 'x'), field('Result Date', 'x'), field('Appointment Number', 'x')]
  const both = exams([{ id: 'a', type: 'exam', fields: { title: '雅思 IELTS', reading: '8', date: '2025-06-01' } }, { id: 'b', type: 'exam', fields: { title: '托福', reading: '29' } }])
  const m = matchFields(fs, both, {}, '')
  assert.deepEqual(m.plans.map((p) => p.value), ['29'])
  assert.deepEqual(fs.slice(1).map((f) => m.home.get(f.id)), ['exam.1.date', 'exam.1.reading', 'exam.1.resultDate', 'exam.1.appointment'])
  const one = exams([both.groups[0]])
  const m2 = matchFields(fs, one, {}, '')
  assert.deepEqual(m2.plans, [])
  assert.equal(m2.home.get(fs[1].id), 'test.托福.date')
  const e = (ref: string, value: string): Edit => ({ host: 'h', sig: ref, label: ref, long: false, value, ref, vaultId: 'v' })
  applyEdits(one, [e('test.托福.date', '2025-01-18'), e('test.托福.appointment', '1')])
  assert.deepEqual(one.groups[1].fields, { title: '托福', date: '2025-01-18', appointment: '1' })
  assert.equal(one.groups[0].fields.date, '2025-06-01')
})
test('补填的内容认准是哪一条：条目顺序变了、同一张表先后填两段，都不会存错', () => {
  const v = exams([{ id: 'a', type: 'internship', fields: { organization: '甲公司', startDate: '2024-01' } }])
  const at = pin(v, 'internship.0.department')
  assert.equal(at.gid, 'a')
  v.groups.push({ id: 'b', type: 'internship', fields: { organization: '乙公司', startDate: '2025-01' } } as never)
  assert.equal(groupsOf(v, 'internship')[0].id, 'b')
  assert.equal(pinned(v, [at])[0].ref, 'internship.1.department')
  const e = (gid: string): Edit => ({ host: 'h', sig: 's', label: '部门', long: false, value: 'x', ref: 'internship.0.department', gid, vaultId: 'v' })
  assert.equal(sameEdit(e('a'), e('b')), false)
  assert.equal(sameEdit(e('a'), e('a')), true)
})
