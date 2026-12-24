import assert from 'node:assert/strict'
import { test } from 'node:test'
import { matchFields, tidySections } from '../src/lib/match.ts'
import { arrange, besides, mark, onlyMarks } from '../src/lib/pics.ts'
import type { PageField, Vault } from '../src/lib/types.ts'

const A = { n: 1, keep: false }, B = { n: 2, keep: true }
test('图片放在占位的地方；模型去掉的不带，用户自己选的一定带', () => {
  const md = `# 标题\n一段\n${mark(1, '架构')}\n二段`
  assert.deepEqual(arrange(md, [A]), [{ text: '# 标题\n一段', pic: A }, { text: '二段' }])
  assert.deepEqual(arrange('一段\n二段', [A]), [{ text: '一段\n二段' }])
  const near = { ...B, near: '架构说明写在这里' }
  assert.deepEqual(arrange('开头\n## 架构说明写在这里\n后面', [near]), [{ text: '开头\n## 架构说明写在这里', pic: near }, { text: '后面' }])
  assert.deepEqual(arrange('一段', [B]), [{ text: '一段', pic: B }])
})
test('表格、代码中间不插图片；占位的几种写法都认得', () => {
  const t = '| a |\n| --- |\n[图片1：x]\n| 1 |\n完'
  assert.deepEqual(arrange(t, [A]), [{ text: '| a |\n| --- |\n| 1 |', pic: A }, { text: '完' }])
  assert.deepEqual(arrange('```\nx\n![图片1](u)\ny\n```\n完', [A]), [{ text: '```\nx\ny\n```', pic: A }, { text: '完' }])
  assert.equal(onlyMarks(`a\n${mark(1)}\n${mark(2)}`, [2]).trim(), `a\n\n${mark(2)}`)
  assert.equal(besides(`上文\n${mark(3)}`).get(3), '上文')
})
let n = 0
const f = (label: string, section: string, x: Partial<PageField> = {}): PageField => ({ id: `f${n++}`, kind: 'text', label, section, name: '', placeholder: '', autocomplete: '', inputType: 'text', options: [], required: false, maxLength: 0, accept: '', value: '', ours: false, ...x })
test('标题写着「科研项目」，填的是期刊、作者：算论文，补填的也归那篇论文', () => {
  const v = { id: 'v', name: 'x', kind: 'person', createdAt: 0, updatedAt: 0, groups: [{ id: 'r', type: 'project', fields: { title: '项目甲' } }, { id: 'p', type: 'publication', fields: { title: 'Paper A', venue: 'Example Journal' } }] } as Vault
  const fs = tidySections(['Title', 'Authors', 'Journal', 'Impact Factor', 'Volume'].map((l) => f(l, 'Research Projects')))
  const m = matchFields(fs, v, { [`title|publication|text`]: { ref: 'project.0.title', at: 1, by: 'user' } } as never, '')
  assert.deepEqual([...m.home.values()].map((r) => r.split('.').slice(0, 2).join('.')), Array(5).fill('publication.0'))
  const real = ['项目名称', '导师', '经费'].map((l) => f(l, '科研项目'))
  assert.equal(tidySections(real)[0].section, '科研项目')
})
