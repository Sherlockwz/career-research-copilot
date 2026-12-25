import assert from 'node:assert/strict'
import test from 'node:test'
import { closeness, packs, pieces, tokens } from '../src/lib/room.ts'
import { matchFields, signatures, type SiteMemory } from '../src/lib/match.ts'
import { originOf, setField, vaultBrief } from '../src/lib/vault.ts'
import { origins } from '../src/ui/cite.ts'
import type { PageField, Vault } from '../src/lib/types.ts'

test('长文分段：不超大小、不丢字、优先在标题前断开', () => {
  const text = Array.from({ length: 30 }, (_, i) => `# 第${i}节\n${'内容文字。'.repeat(40)}`).join('\n')
  const xs = pieces(text, 1000)
  assert.ok(xs.length > 3 && xs.every((x) => tokens(x) <= 1000 && x.startsWith('# 第')))
  assert.equal(xs.join('').replace(/\s/g, ''), text.replace(/\s/g, ''))
  assert.equal(pieces('没有空格也没有标点'.repeat(500), 300).join(''), '没有空格也没有标点'.repeat(500))
})

test('资料分包：相关的在第一包，全部都在，太长的一条拆开也带编号', () => {
  const lines = ['[basic] name=林示例', ...Array.from({ length: 20 }, (_, i) => `[award.${i}] title=奖项${i} | description=${'说明'.repeat(60)}`), '[work.0] organization=星桥示例科技 | description=' + '负责后端'.repeat(300)]
  const ps = packs(lines, 600, closeness(lines, '星桥示例科技'))
  assert.ok(ps[0].join().includes('星桥示例科技'))
  assert.ok(ps.every((p) => tokens(p.join('\n')) <= 620 && p.every((l) => /^\[/.test(l))))
  assert.equal(ps.flat().join('').match(/负责后端/g)!.length, 300)
  assert.equal(new Set(ps.flat().flatMap((l) => l.match(/title=奖项\d+/g) ?? [])).size, 20)
})

const field = (label: string, over: Partial<PageField> = {}): PageField => ({ id: label, kind: 'text', label, section: 'Working Experience', name: '', placeholder: '', autocomplete: '', inputType: 'text', options: [], required: true, maxLength: 0, accept: '', value: '', ours: false, ...over } as PageField)
const vault = { id: 'v', name: 'x', kind: 'person', createdAt: 1, updatedAt: 1, groups: [
  { id: 'b', type: 'basic', fields: { name: '林示例', '工作经历Name of Organization': '旧公司' } },
  { id: 'w', type: 'work', fields: { organization: 'Example Tech', role: 'Engineer', startDate: '2022-01' } },
  ...Array.from({ length: 30 }, (_, i) => ({ id: `a${i}`, type: 'award', fields: { title: `奖项${i}`, description: '说明'.repeat(200) } })),
] } as unknown as Vault

test('以前把公司名记成本人的一项：不再照着填，用这段经历里的公司', () => {
  const fs = [field('Name of Organization'), field('Position')]
  const sig = signatures(fs).get('Name of Organization')!
  for (const v of [vault, { ...vault, groups: vault.groups.map((g) => (g.type === 'basic' ? { ...g, fields: { name: '林示例' } } : g)) }]) for (const memory of [{}, { [sig]: { ref: 'basic.工作经历Name of Organization', at: 1, by: 'user' } }, { [sig]: { ref: 'work.0.工作经历Name of Organization', at: 1, by: 'user' } }] as SiteMemory[]) {
    const r = matchFields(fs, v, memory, 'r')
    assert.equal(r.plans.find((p) => p.fieldId === 'Name of Organization')?.value, 'Example Tech')
    assert.equal(r.names.get('Name of Organization'), '公司/单位')
  }
})

test('资料太多：说到的那条写全，其余只列名称', () => {
  const s = vaultBrief(vault, 1500, '把奖项7的说明改一下')
  assert.ok(tokens(s) <= 1600)
  assert.match(s, /\[award\.7\] title=奖项7 \| description=/)
  assert.match(s, /\[award\.20\] .*（没有写全）/)
  assert.ok(s.includes('林示例'))
})

test('手动改过的：原来的来源还在，另记手动更新日期', () => {
  const doc = { kind: 'doc' as const, id: 'd1', name: '简历.pdf', at: 5 }
  const g = { id: 'g', type: 'work' as const, fields: { organization: '甲公司' } as Record<string, string>, from: [doc] }
  setField(g, 'organization', '乙公司')
  setField(g, 'organization', '丙公司')
  const got = origins(originOf(g, 'organization'), [], () => {})
  assert.deepEqual(got.map((x) => [x.from.kind, x.from.name]), [['doc', '简历.pdf'], ['say', '你']])
  assert.ok(got[1].from.at > 5)
  // 新写的一项没有别的来源；以前改过、没留下来源的，只有日期
  setField(g, 'role', '工程师')
  assert.deepEqual(origins(originOf(g, 'role'), [], () => {}).map((x) => x.from.kind), ['say'])
  assert.deepEqual(origins(originOf({ ...g, src: { organization: { kind: 'say', name: '你', at: 9 } } }, 'organization'), [], () => {}).map((x) => x.from.at), [9])
})
