import test from 'node:test'
import assert from 'node:assert/strict'
import { accepts, adapt, matchFields, pickDoc, signatures, fullLabel } from '../src/lib/match.ts'
import { keepTo } from '../src/lib/judge.ts'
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

const papers: Vault = { ...vault, groups: [vault.groups[0],
  { id: 'p1', type: 'publication', fields: { title: 'Paper A', authors: 'Zhang, S., Li, W.', venue: 'Example Chemistry: X, 41, 104943', date: '2027' } },
  { id: 'p2', type: 'publication', fields: { title: 'Paper B', authors: 'Li, W., Zhang, S.', venue: 'Journal of Example Analysis, 149, 108837', date: '2026' } },
  { id: 'p3', type: 'publication', fields: { title: 'Paper C', authors: 'Li, W.', venue: 'Example Letters', date: '2026-03-05' } },
] }
const paperForm = () => {
  const s = { section: 'Add List of Publications(Optional)' }
  return [f('Publication Type', { ...s, kind: 'select', options: ['Journal publications', 'Book'] }), f('Author(s) (in exact order as shown in the publication)', s), f('Title of Publication', s), f('Name of Journal/Conference/Publisher', s),
    f('Publication Status', { ...s, kind: 'select', options: ['Published', 'In press'] }), f('Date of Publication', { ...s, kind: 'date' }), f('Peer-reviewed', { ...s, kind: 'radio', options: ['Yes', 'No'] }), f('Citation/Publication Information, Digital Object Identifier (DOI), etc.', { ...s, kind: 'long' }), f('Identifier of Publication', s), f('Publication URL', s)]
}
test('论文表单：一张表只填一篇，状态、类型、日期不当成题目', () => {
  const fs = paperForm()
  const go = (ids?: string[]) => { const r = matchFields(fs, papers, {}, 'r', [], [], ids ? [{ type: 'publication', ids }] : []); return { r, got: fs.map((x) => r.plans.find((p) => p.fieldId === x.id)?.value ?? null) } }
  assert.deepEqual(go(['p2']).got, [null, 'Li, W., Zhang, S.', 'Paper B', 'Journal of Example Analysis', null, null, null, null, null, null])
  assert.match(go(['p2']).r.missing.find((m) => m.field === fs[5])!.what, /只有年份「2026」/)
  assert.equal(go(['p3']).got[5], '2026-03-05')
  assert.deepEqual(go(['p1']).got.slice(1, 4), ['Zhang, S., Li, W.', 'Paper A', 'Example Chemistry: X'])
  const { r } = go(['p2'])
  assert.deepEqual([...new Set(fs.map((x) => r.slot.get(x.id)))], ['publication.2'])
  assert.deepEqual(r.forms.get('publication'), { gaps: 1, blank: true })
  // 以前模型记错的不再照用
  const bad = Object.fromEntries([...signatures(fs).values()].map((s) => [s, { ref: 'publication.3.title', at: 1, by: 'ai' as const }]))
  const again = matchFields(fs, papers, bad, 'r', [], [], [{ type: 'publication', ids: ['p2'] }])
  assert.deepEqual(fs.slice(0, 6).map((x) => again.plans.find((p) => p.fieldId === x.id)?.value ?? null), [null, 'Li, W., Zhang, S.', 'Paper B', 'Journal of Example Analysis', null, null])
})

test('模型引用了别的条目时，只取这一条的', () => {
  const t = f('Name of outlet')
  assert.deepEqual(keepTo(t, 'publication.1', { text: '@publication.0.venue' }, papers), undefined)
  assert.equal(keepTo(f('Identifier of Publication'), 'publication.1', { text: '@publication.1.title' }, papers), undefined)
  assert.deepEqual(keepTo(t, 'publication.1', { text: '@publication.1.venue' }, papers), { text: '@publication.1.venue' })
  assert.equal(keepTo(t, 'publication.1', { text: 'x', ref: 'publication.0.link' }, papers), undefined)
  assert.equal(keepTo(t, 'publication.1', { text: 'Paper A' }, papers), undefined)
  assert.deepEqual(keepTo(t, 'publication.1', { text: 'Paper C' }, papers), { text: 'Paper C' })
  assert.deepEqual(keepTo(t, 'publication.1', { text: '@basic.name' }, papers), { text: '@basic.name' })
})

test('工作表单里公司性质、规模不填成公司名', () => {
  const s = { section: '工作经历' }
  const v = { ...vault, groups: [vault.groups[0], { id: 'w1', type: 'work' as const, fields: { organization: '甲公司', role: '工程师' } }, { id: 'w2', type: 'work' as const, fields: { organization: '乙公司', role: '主管' } }] }
  const fs = [f('公司名称', s), f('公司性质', s), f('公司规模', s), f('职位', s)]
  const r = matchFields(fs, v, {}, 'r')
  assert.deepEqual(fs.map((x) => r.plans.find((p) => p.fieldId === x.id)?.value ?? null), ['甲公司', null, null, '工程师'])
})

test('模型推断选项时记下的对应关系，不会挤掉真正的那一栏', () => {
  const fs = paperForm()
  const sigs = signatures(fs)
  const old = { [sigs.get(fs[0].id)!]: { ref: 'publication.0.venue', at: 1, by: 'ai' as const }, [sigs.get(fs[4].id)!]: { ref: 'publication.0.date', at: 1, by: 'ai' as const } }
  const r = matchFields(fs, papers, old, 'r', [], [], [{ type: 'publication', ids: ['p2'] }])
  assert.equal(r.plans.find((p) => p.fieldId === fs[3].id)?.value, 'Journal of Example Analysis')
})
