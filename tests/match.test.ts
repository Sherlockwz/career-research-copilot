import test from 'node:test'
import assert from 'node:assert/strict'
import { accepts, adapt, matchFields, pickDoc, signatures, fullLabel } from '../src/lib/match.ts'
import { applyEdits } from '../src/lib/vault.ts'
import type { Edit, PageField, Vault } from '../src/lib/types.ts'

let n = 0
const f = (label: string, x: Partial<PageField> = {}): PageField => ({ id: `0:${n++}`, kind: 'text', label, section: '', name: '', placeholder: '', autocomplete: '', inputType: 'text', options: [], required: false, maxLength: 0, accept: '', value: '', ours: false, ...x })
const vault: Vault = {
  id: 'v', name: '张三', kind: 'person', createdAt: 0, updatedAt: 1,
  groups: [
    { id: 'b', type: 'basic', fields: { name: '欧阳小明', phone: '+86 138-0000-1111', email: 'a@b.cn', gender: '男', birthday: '2001-03-09', '紧急联系人电话': '13911112222', idNumber: '110101200103090011' } },
    { id: 'e1', type: 'education', fields: { school: '北京大学', degree: '本科', major: '数学', startDate: '2019-09', endDate: '2023-06' } },
    { id: 'e2', type: 'education', fields: { school: '清华大学', degree: '硕士', major: '计算机', startDate: '2023-09', endDate: '2026-06' } },
    { id: 'i', type: 'internship', fields: { organization: '甲公司', role: '算法实习生', startDate: '2024-06', endDate: '2024-09', description: '做模型' } },
    { id: 'q', type: 'qa', fields: { question: '你的职业规划是什么？', answer: '先深入技术' } },
  ],
}
const run = (fields: PageField[], memory = {}) => {
  const r = matchFields(fields, vault, memory, 'r')
  return { r, got: fields.map((x) => r.plans.find((p) => p.fieldId === x.id)?.value ?? null) }
}

test('中英文基本字段', () => {
  assert.deepEqual(run([f('姓名'), f('Email address *'), f('联系电话', { maxLength: 11 }), f('出生日期', { kind: 'date', inputType: 'date' }), f('姓'), f('名')]).got,
    ['欧阳小明', 'a@b.cn', '13800001111', '2001-03-09', '欧阳', '小明'])
})

test('多段教育经历按时间倒序依次填写，时间段拆成起止', () => {
  const s = { section: '教育经历' }
  const block = () => [f('学校名称', s), f('专业', s), f('就读时间', s), f('就读时间', s)]
  assert.deepEqual(run([...block(), ...block()]).got, ['清华大学', '计算机', '2023-09', '2026-06', '北京大学', '数学', '2019-09', '2023-06'])
})

test('同一时间的年、月下拉框不会被当成两段经历', () => {
  const y = Array.from({ length: 40 }, (_, i) => String(1990 + i)), m = Array.from({ length: 12 }, (_, i) => `${i + 1}月`)
  const s = { section: '教育经历', kind: 'select' as const }
  assert.deepEqual(run([f('入学时间', { ...s, options: y }), f('入学时间', { ...s, options: m }), f('毕业时间', { ...s, options: y }), f('毕业时间', { ...s, options: m })]).got, ['2023', '9月', '2026', '6月'])
})

test('指定学历阶段时选对应的那一条', () => {
  assert.deepEqual(run([f('本科院校'), f('硕士专业')]).got, ['北京大学', '计算机'])
  assert.equal(run([f('博士院校')]).r.missing.length, 1)
})

test('没有工作经历时用实习填，但表单另有实习区块时不重复', () => {
  assert.deepEqual(run([f('公司名称', { section: '工作经历' })]).got, ['甲公司'])
  assert.deepEqual(run([f('公司名称', { section: '工作经历' }), f('公司名称', { section: '实习经历' })]).got, [null, '甲公司'])
})

test('不把本人信息填进别人的字段', () => {
  const { got, r } = run([f('紧急联系人姓名'), f('紧急联系人电话'), f('推荐人邮箱'), f('手机', { section: '紧急联系人' })])
  assert.deepEqual(got, [null, '13911112222', null, null])
  assert.equal(r.unresolved.length, 3)
})

test('问句交给模型，保存过的问答直接复用', () => {
  const { got, r } = run([f('请描述你做过的项目', { kind: 'long' }), f('你的职业规划是什么', { kind: 'long' }), f('是否接受手机通知', { kind: 'radio', options: ['是', '否'] })])
  assert.deepEqual(got, [null, '先深入技术', null])
  assert.equal(r.unresolved.length, 2)
})

test('认识但库里没有的字段不花 token', () => {
  const { r } = run([f('微信号')])
  assert.equal(r.unresolved.length, 0)
  assert.equal(r.missing[0].ref, 'basic.wechat')
})

test('站点记忆优先；问过且资料没变的不再问', () => {
  const a = f('候选人代号'), b = f('奇怪的字段')
  const sig = signatures([a, b])
  const { got, r } = run([a, b], { [sig.get(a.id)!]: { ref: 'basic.email', at: 0, by: 'user' }, [sig.get(b.id)!]: { ref: '', rev: 'r', at: 0, by: 'ai' } })
  assert.deepEqual(got, ['a@b.cn', null])
  assert.equal(r.unresolved.length, 0)
})

test('选项按含义匹配，对不上就不选', () => {
  assert.equal(adapt(f('', { kind: 'radio', options: ['Male', 'Female'] }), '男'), 'Male')
  assert.equal(adapt(f('', { kind: 'select', options: ['大学本科', '硕士研究生'] }), '硕士'), '硕士研究生')
  assert.equal(adapt(f('', { kind: 'select', options: ['是否', '其他'] }), '否'), null)
  assert.equal(adapt(f('', { kind: 'select', options: ['A', 'B'] }), '男'), null)
})

test('日期精度不足时不编造', () => {
  assert.equal(adapt(f('', { kind: 'date', inputType: 'date' }), '2023-06'), null)
  assert.equal(adapt(f('', { placeholder: 'MM/DD/YYYY', kind: 'date' }), '2001-03-09'), '03/09/2001')
  assert.equal(adapt(f('', { inputType: 'month' }), '2023年6月'), '2023-06')
})

test('附件按类别、格式、时间挑选', () => {
  const d = (id: string, category: string, name: string, createdAt: number) => ({ id, category, name, mime: 'application/pdf', title: '', titleEn: '', createdAt })
  const docs = [d('old', '简历', 'a.pdf', 1), d('new', '简历', 'b.pdf', 2), d('w', '简历', 'c.docx', 3), d('t', '成绩单', 't.pdf', 1)]
  assert.equal(pickDoc(f('上传简历', { kind: 'file', accept: '.pdf' }), docs)?.id, 'new')
  assert.equal(pickDoc(f('成绩单', { kind: 'file' }), docs)?.id, 't')
  assert.equal(pickDoc(f('附件', { kind: 'file' }), docs), null)
  assert.equal(accepts('image/*', 'x.pdf', 'application/pdf'), false)
})

test('别人的信息：不拿本人的去填，存入时也不覆盖本人', () => {
  const other = [f('姓名', { section: '紧急联系人' }), f('Name', { section: 'Emergency contact' }), f('姓名', { section: '家庭成员' })]
  const { r, got } = run(other)
  assert.deepEqual(got, [null, null, null])
  const v = structuredClone(vault)
  const sigs = signatures(other)
  const edit = (x: PageField, value: string): Edit => ({ host: 'h', sig: sigs.get(x.id)!, label: fullLabel(x), long: false, value, vaultId: 'v', ref: r.missing.find((m) => m.field.id === x.id)?.ref })
  const fam = { ...edit(other[2], '欧阳建国'), ref: 'family.0.name' }
  applyEdits(v, [edit(other[0], '王芳'), fam, { ...fam, ref: 'family.0.relation', value: '父亲' }])
  assert.equal(v.groups[0].fields.name, '欧阳小明')
  assert.equal(v.groups[0].fields['紧急联系人姓名'], '王芳')
  assert.deepEqual(v.groups.filter((g) => g.type === 'family').map((g) => g.fields), [{ name: '欧阳建国', relation: '父亲' }])
  const again = matchFields(other, v, {}, 'r')
  assert.equal(again.plans.find((p) => p.fieldId === other[0].id)?.value, '王芳')
  assert.equal(again.plans.find((p) => p.fieldId === other[2].id)?.value, '欧阳建国')
})
