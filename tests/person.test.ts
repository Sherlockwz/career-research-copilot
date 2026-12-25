import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileName } from '../src/lib/match.ts'
import { likePerson, samePerson } from '../src/lib/person.ts'
import { accept, applyTracked, live, pullOut } from '../src/lib/review.ts'
import { nameMismatch, newVault, setField, toExtraction, toOps } from '../src/lib/vault.ts'

test('一个中文一个拼音，姓对不上就是别人', () => {
  assert.equal(samePerson(['Chen Xiaoyu'], ['林示例']), false)
  assert.equal(samePerson(['Chen Xiaoyu'], ['陈晓雨']), null)
  assert.equal(samePerson(['陈晓雨', 'Chen, Xiaoyu'], ['Rain Chen']), null)
  assert.equal(samePerson(['Xiaoyu Chen'], ['CHEN Xiao Yu']), true)
  assert.equal(samePerson(['陈晓雨'], ['陈晓雨 (Rain)']), true)
  assert.equal(samePerson(['吕某'], ['Lyu Mou']), null)
  assert.equal(samePerson(['欧阳示例'], ['Ouyang Shili']), null)
  assert.equal(samePerson(['司徒示例'], ['Lin Shili']), false)
})
test('还没有姓名时，像人名的用户名也拿来比；随便起的不比', () => {
  assert.deepEqual(['陈晓雨', 'Chen Xiaoyu', '欧阳示例', '求职', '我的资料', 'My Resume', '晓雨-求职'].map(likePerson), [true, true, true, false, false, false, false])
  const ex = toExtraction({ basic: { name: '林示例' } })
  assert.equal(nameMismatch(newVault('Chen Xiaoyu'), ex), '林示例')
  assert.equal(nameMismatch(newVault('求职'), ex), null)
  assert.equal(nameMismatch({ ...newVault('陈晓雨'), unnamed: true }, ex), null)
})
test('别人的文件不套上这个用户的姓名', () => {
  const d = { name: 'a.pdf', title: '简历', titleEn: 'Resume', who: { name: '林示例', nameEn: 'Lin Shili' } }
  assert.deepEqual([fileName({ name: '陈晓雨' }, d, 'zh'), fileName({ name: '陈晓雨' }, d, 'en')], ['林示例_简历.pdf', 'Lin Shili_Resume.pdf'])
})
test('放错的文件拿走时，只把它写进来的列成待确认的删除', () => {
  const v = newVault('陈晓雨')
  const mine = { kind: 'doc' as const, id: 'm', name: '我的', at: 1 }
  const theirs = { kind: 'doc' as const, id: 't', name: '别人的', at: 2 }
  const all = () => accept(v, live(v).map((c) => c.id))
  applyTracked(v, toOps({ set: { 'basic.name': '陈晓雨' }, add: [{ type: 'skill', title: '技能', items: '甲、乙' }] }), mine); all()
  applyTracked(v, toOps({ set: { 'basic.phone': '1', 'basic.city': '杭州' }, add: [{ type: 'award', title: '别人的奖' }] }), theirs); all()
  applyTracked(v, toOps({ set: { 'basic.email': 'x@y.z' } }), theirs)
  setField(v.groups[0], 'city', '上海')
  pullOut(v, theirs)
  assert.deepEqual(v.groups[0].fields, { name: '陈晓雨', city: '上海' })
  assert.deepEqual(v.groups.map((g) => g.type), ['basic', 'skill'])
  assert.deepEqual(live(v).map((c) => c.kind).sort(), ['del', 'set'])
})
