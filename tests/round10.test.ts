import assert from 'node:assert/strict'
import test from 'node:test'
import { peek } from '../src/lib/ai.ts'
import { canonicalKey } from '../src/lib/concepts.ts'
import { jobs, startJob } from '../src/lib/jobs.ts'
import { levels, matchFields, pickDoc } from '../src/lib/match.ts'
import { fitRow, keepMedia } from '../src/lib/note.ts'
import { placeOf } from '../src/lib/text.ts'
import type { PageField, Vault } from '../src/lib/types.ts'
import { renameField, tidyKeys } from '../src/lib/vault.ts'

const field = (id: string, x: Partial<PageField>): PageField => ({ id, kind: 'text', label: '', section: '', name: '', placeholder: '', autocomplete: '', inputType: 'text', options: [], required: false, maxLength: 0, accept: '', value: '', ours: false, ...x })
const vault = (...groups: Vault['groups']): Vault => ({ id: 'v', name: '甲', kind: 'person', createdAt: 1, updatedAt: 1, groups })

test('地址拆成省、市、区', () => {
  const p = placeOf('浙江省杭州市西湖区文三路 1 号')
  assert.match([p.province, p.city, p.district].join('/'), /^浙江.*\/杭州.*\/西湖/)
  assert.match(p.rest ?? '', /文三路/)
})

test('并排的几个下拉各是哪一级', () => {
  const s = (id: string, options: string[]) => field(id, { kind: 'select', label: '现居住地', options })
  assert.deepEqual([...levels([s('a', ['浙江省', '广东省', '江苏省']), s('b', []), s('c', [])]).values()], ['province', 'city', '区县'])
})

test('从网页抄来的长标题归到已有的字段，认不出的不乱归', () => {
  assert.equal(canonicalKey('basic', 'Ethnic Group'), 'ethnicity')
  assert.equal(canonicalKey('basic', 'Do you have Chinese residency?'), 'Do you have Chinese residency?')
})

test('旧资料里的英文标题自动归位；标题改了，原来的网页字段仍然认得', () => {
  const v = vault({ id: 'b', type: 'basic', fields: { 'Ethnic Group': '汉族', 'Do you have Chinese residency?': 'Yes' } })
  assert.equal(tidyKeys(v), true)
  assert.equal(v.groups[0].fields.ethnicity, '汉族')
  renameField(v, v.groups[0], 'Do you have Chinese residency?', '是否中国居民')
  const m = matchFields([field('x', { label: 'Do you have Chinese residency?' }), field('y', { label: '是否中国居民' })], v, {}, 'r')
  assert.deepEqual(m.plans.map((p) => p.fieldId), ['x', 'y'])
})

test('推荐文件：不相关的不推荐', () => {
  const d = (id: string, name: string, category: string) => ({ id, name, mime: 'application/pdf', category, title: category, titleEn: '', createdAt: 1 })
  const docs = [d('1', '简历.pdf', '简历'), d('2', '成绩单.pdf', '成绩单')]
  assert.equal(pickDoc(field('a', { kind: 'file', label: '本科成绩单' }), docs)?.id, '2')
  assert.equal(pickDoc(field('a', { kind: 'file', label: '体检报告' }), docs), null)
  assert.equal(pickDoc(field('a', { kind: 'file', label: '附件' }), docs), null)
})

test('已经在页面上存成文字的几段不再添加', () => {
  const v = vault({ id: 'a', type: 'award', fields: { title: '国家奖学金' } }, { id: 'b', type: 'award', fields: { title: 'ACM 银奖' } })
  const m = matchFields([], v, {}, 'r', [], [{ id: '+0', type: 'award', text: '获奖经历 国家奖学金' }])
  assert.deepEqual(m.entries.get('award'), { have: 0, want: 1 })
})

test('写进数据库：只写有的列，类型对不上的不写', () => {
  const cols = [{ name: '岗位', type: 'title' }, { name: '状态', type: 'select', options: ['感兴趣', '已投递'] }, { name: '薪资', type: 'number' }, { name: '投过', type: 'checkbox' }] as Parameters<typeof fitRow>[0]
  assert.deepEqual(fitRow(cols, { 岗位: '后端', 状态: '不存在', 薪资: '面议', 投过: true, 多出来的: 1 }), { 岗位: '后端', 投过: true })
})

test('并入原文：漏掉的图片、附件和子页面补回来', () => {
  const old = '正文\n![图](https://x.com/a.png)\n[合同](https://n.com/api/attachments/1)\n[子页面](https://n.com/page/2)\n[外链](https://y.com)'
  const now = keepMedia(old, '新正文 ![图](https://x.com/a.png)', 'https://n.com')
  assert.ok(now.includes('attachments/1') && now.includes('/page/2') && !now.includes('y.com'))
  assert.equal(now.split('a.png').length, 2)
})

test('读到一半也看得出找到了什么', () => {
  const x = peek('{"basic":{"name":"张晓雨"},"entries":[{"type":"award","title":"三好学生"')
  assert.ok(x.found >= 1)
  assert.equal(x.last, '三好学生')
})

test('任务一停就放手，不等它自己结束；同一条道上的按顺序来', async () => {
  let stopped = false
  const never = startJob({ id: 'a', vaultId: 'v', name: 'a', icon: 'file' }, ({ signal }) => new Promise(() => signal.addEventListener('abort', () => { stopped = true })))
  await new Promise((r) => setTimeout(r, 10))
  jobs().find((j) => j.id === 'a')!.stop()
  await Promise.race([never, new Promise((_, no) => setTimeout(() => no(new Error('没有放手')), 500))])
  assert.equal(stopped, true)
})
