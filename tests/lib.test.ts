import test from 'node:test'
import assert from 'node:assert/strict'
import { strToU8, zipSync } from 'fflate'
import { chunks } from '../src/lib/ai.ts'
import { officeText } from '../src/lib/docs.ts'
import { endpointUrl, parseJson } from '../src/lib/llm.ts'
import { attachmentLinks, parseHits, pickTools } from '../src/lib/mcp.ts'
import { fileName } from '../src/lib/match.ts'
import { applyOps, groupsOf, identify, mergeExtraction, nameMismatch, newVault, resolveRef, toExtraction, toOps, vaultContext } from '../src/lib/vault.ts'

test('接口地址怎么填都能得到正确请求', () => {
  const o = (b: string) => endpointUrl('openai', b)
  assert.equal(o('https://api.openai.com/v1/'), 'https://api.openai.com/v1/chat/completions')
  assert.equal(o('https://api.deepseek.com'), 'https://api.deepseek.com/v1/chat/completions')
  assert.equal(o('https://x.com/api/paas/v4'), 'https://x.com/api/paas/v4/chat/completions')
  assert.equal(o('https://g.com/v1beta/openai'), 'https://g.com/v1beta/openai/chat/completions')
  assert.equal(o('https://x.com/v1/chat/completions'), 'https://x.com/v1/chat/completions')
  assert.equal(endpointUrl('anthropic', 'https://api.anthropic.com'), 'https://api.anthropic.com/v1/messages')
  assert.equal(endpointUrl('anthropic', 'https://x.com/anthropic', 'models'), 'https://x.com/anthropic/v1/models')
})

test('解析模型输出：容忍代码块与思考标签', () => {
  assert.deepEqual(parseJson('<think>{x}</think>```json\n{"a":1}\n```'), { a: 1 })
  assert.throws(() => parseJson('抱歉'))
})

test('合并：补空缺、不覆盖、报告冲突、同一经历不重复', () => {
  const v = newVault('张三')
  v.groups[0].fields = { name: '张三', phone: '13800000000' }
  v.groups.push({ id: 'e', type: 'education', fields: { school: '清华大学', degree: '本科' } })
  const ex = toExtraction({ category: '简历', title: 't', basic: { 姓名: '张三', phone: '13900000000', 微信号: 'zs' }, entries: [
    { type: 'education', school: '清华大学', degree: '本科', gpa: 3.9 },
    { type: 'education', school: '清华大学', degree: '硕士' },
    { type: 'award', title: '国家奖学金', date: '2023-10' }, { type: '乱写', title: 'x' }, null,
  ] })
  assert.deepEqual(mergeExtraction(v, ex, 'f'), [{ key: 'phone', current: '13800000000', incoming: '13900000000' }])
  assert.equal(resolveRef(v, 'basic.wechat'), 'zs')
  assert.equal(v.groups.filter((g) => g.type === 'education').length, 2)
  assert.equal(v.groups.find((g) => g.id === 'e')!.fields.gpa, '3.9')
  assert.equal(v.groups.filter((g) => g.type === 'award').length, 1)
  mergeExtraction(v, ex, 'f')
  assert.equal(v.groups.filter((g) => g.type === 'award').length, 1)
})

test('姓名不同的文件不会混入', () => {
  const v = newVault('a')
  v.groups[0].fields = { name: '张三' }
  assert.equal(nameMismatch(v, toExtraction({ basic: { name: '李四' } })), '李四')
  assert.equal(nameMismatch(v, toExtraction({ basic: { name: 'San Zhang' } })), null)
})

test('发给模型的资料默认截断长文本，并可排除敏感项', () => {
  const v = newVault('a')
  v.groups[0].fields = { name: '张三', summary: '长'.repeat(500), phone: '1' }
  assert.ok(vaultContext(v, false).length < 120)
  assert.ok(!vaultContext(v, true, (r) => r === 'basic.phone').includes('phone'))
})

test('长资料分批而不丢内容', () => {
  const t = Array.from({ length: 50 }, (_, i) => `第${i}行`.repeat(10)).join('\n')
  assert.equal(chunks(t, 200).join('').replace(/\n/g, ''), t.replace(/\n/g, ''))
  assert.equal(chunks('x'.repeat(450), 200).join('').replace(/\n/g, ''), 'x'.repeat(450))
})

test('Word 与 Excel 文字提取', () => {
  const doc = zipSync({ 'word/document.xml': strToU8('<w:p><w:r><w:t>张三</w:t></w:r></w:p><w:p><w:t xml:space="preserve">A &amp; B</w:t></w:p>') })
  assert.equal(officeText(doc, 'docx').trim(), '张三\nA & B')
  const xls = zipSync({ 'xl/sharedStrings.xml': strToU8('<si><t>姓名</t></si><si><t>张三</t></si>'), 'xl/worksheets/sheet1.xml': strToU8('<row r="1"><c t="s"><v>0</v></c><c t="s"><v>1</v></c><c><v>42</v></c></row>') })
  assert.equal(officeText(xls, 'xlsx'), '姓名 | 张三 | 42')
})

test('MCP：选对只读工具、解析结果与附件', () => {
  const p = (props: string[], required: string[] = []) => ({ inputSchema: { properties: Object.fromEntries(props.map((k) => [k, { type: 'string' }])), required } })
  const t = pickTools([
    { name: 'search', ...p(['query', 'space_id']) }, { name: 'query_database', ...p(['databaseId', 'query'], ['databaseId']) },
    { name: 'read_page', ...p(['pageId'], ['pageId']) }, { name: 'read_github_file', ...p(['repository', 'path'], ['repository', 'path']) }, { name: 'update_page', ...p(['pageId']) },
  ])
  assert.deepEqual([t.searchTool, t.searchArg, t.readTool, t.readArg], ['search', 'query', 'read_page', 'pageId'])
  assert.deepEqual(parseHits('[{"id":"p1","title":"简历","snippet":"a \\u0001b\\u0002"}]'), [{ id: 'p1', title: '简历', snippet: 'a b' }])
  assert.deepEqual(attachmentLinks('![证书](/api/attachments/abc) [x](https://evil.com/api/attachments/1)', 'https://n.com/mcp'), [{ name: '证书', url: 'https://n.com/api/attachments/abc' }])
})

test('一句话更新：引用先定位再改，删除不影响编号', () => {
  const v = newVault('张三')
  v.groups[0].fields = { name: '张三', phone: '1' }
  v.groups.push({ id: 'a', type: 'award', fields: { title: '甲', date: '2024-01' } }, { id: 'b', type: 'award', fields: { title: '乙', date: '2023-01' } })
  const out = applyOps(v, toOps({ set: { 'basic.phone': '2', 'award.1.title': '乙改' }, remove: ['award.0'], add: [{ type: 'certificate', title: '软考' }] }), '')
  assert.deepEqual(groupsOf(v, 'award').map((g) => g.fields.title), ['乙改'])
  assert.equal(resolveRef(v, 'basic.phone'), '2')
  assert.equal(groupsOf(v, 'certificate').length, 1)
  assert.equal(out.length, 4)
})

test('第一份资料决定名称与类型', () => {
  const v = { ...newVault('新用户'), unnamed: true }
  const ex = toExtraction({ kind: 'org', nameEn: 'Yunfan', basic: { name: '云帆', 税号: '91' }, entries: [{ type: 'x', section: '产品', title: '引擎' }] })
  identify(v, ex)
  mergeExtraction(v, ex, 'f')
  assert.deepEqual([v.name, v.kind, v.nameEn, v.unnamed], ['云帆', 'org', 'Yunfan', undefined])
  assert.equal(resolveRef(v, 'basic.creditCode'), '91')
  assert.equal(v.groups.at(-1)!.section, '产品')
})

test('上传文件名：姓名加中英文版本，去掉非法字符', () => {
  const d = { name: '最终版(2).PDF', title: '简历', titleEn: 'Resume' }
  assert.equal(fileName({ name: '张三', nameEn: 'Zhang San' }, d, 'zh'), '张三_简历.pdf')
  assert.equal(fileName({ name: '张三', nameEn: 'Zhang San' }, d, 'en'), 'Zhang San_Resume.pdf')
  assert.equal(fileName({ name: 'A/B' }, { name: 'x.png', title: '', titleEn: '' }, 'en'), 'A B_x.png')
})
