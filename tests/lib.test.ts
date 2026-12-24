import test from 'node:test'
import assert from 'node:assert/strict'
import { strToU8, zipSync } from 'fflate'
import { chunks } from '../src/lib/ai.ts'
import { officeText } from '../src/lib/docs.ts'
import { endpointUrl, parseJson } from '../src/lib/llm.ts'
import { attachmentLinks, parseHits, pickTools } from '../src/lib/mcp.ts'
import { fileName } from '../src/lib/match.ts'
import { absorbInto, accept, applyTracked, blocks, live, reject, settle } from '../src/lib/review.ts'
import { isDue } from '../src/lib/refresh.ts'
import { htmlText } from '../src/lib/web.ts'
import { groupsOf, identify, mergeExtraction, nameMismatch, newVault, owner, resolveRef, toExtraction, toOps, vaultContext } from '../src/lib/vault.ts'

const FROM = { kind: 'doc' as const, id: 'd1', name: '简历.pdf', at: 1 }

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
  assert.deepEqual(mergeExtraction(v, ex, FROM), [{ group: v.groups[0].id, key: 'phone', current: '13800000000', incoming: '13900000000' }])
  assert.equal(resolveRef(v, 'basic.wechat'), 'zs')
  assert.equal(v.groups.filter((g) => g.type === 'education').length, 2)
  assert.equal(v.groups.find((g) => g.id === 'e')!.fields.gpa, '3.9')
  assert.equal(v.groups.filter((g) => g.type === 'award').length, 1)
  mergeExtraction(v, ex, FROM)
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
  assert.ok(!vaultContext(v, true, { skip: (r) => r === 'basic.phone' }).includes('phone'))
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
  const made = applyTracked(v, toOps({ set: { 'basic.phone': '2', 'award.1.title': '乙改' }, remove: ['award.0'], add: [{ type: 'certificate', title: '软考' }] }), FROM)
  assert.deepEqual(groupsOf(v, 'award').map((g) => g.fields.title), ['乙改'])
  assert.equal(resolveRef(v, 'basic.phone'), '2')
  assert.equal(groupsOf(v, 'certificate').length, 1)
  assert.deepEqual(made.map((c) => c.kind).sort(), ['add', 'del', 'set', 'set'])
  // 全部拒绝后和改动前一样
  reject(v, live(v).map((c) => c.id))
  assert.equal(resolveRef(v, 'basic.phone'), '1')
  assert.deepEqual(groupsOf(v, 'award').map((g) => g.fields.title), ['甲', '乙'])
  assert.equal(groupsOf(v, 'certificate').length, 0)
})

test('第一份资料决定名称与类型', () => {
  const v = { ...newVault('新用户'), unnamed: true }
  const ex = toExtraction({ kind: 'org', nameEn: 'Yunfan', basic: { name: '云帆', 税号: '91' }, entries: [{ type: 'x', section: '产品', title: '引擎' }] })
  identify(v, '云帆', 'org', ['云帆'])
  mergeExtraction(v, ex, FROM)
  assert.deepEqual([v.name, v.kind, owner(v), v.unnamed], ['云帆 2', 'org', { name: '云帆', nameEn: 'Yunfan' }, undefined])
  assert.equal(resolveRef(v, 'basic.creditCode'), '91')
  assert.equal(v.groups.at(-1)!.section, '产品')
})

test('上传文件名：姓名加中英文版本，去掉非法字符', () => {
  const d = { name: '最终版(2).PDF', title: '简历', titleEn: 'Resume' }
  assert.equal(fileName({ name: '张三', nameEn: 'Zhang San' }, d, 'zh'), '张三_简历.pdf')
  assert.equal(fileName({ name: '张三', nameEn: 'Zhang San' }, d, 'en'), 'Zhang San_Resume.pdf')
  assert.equal(fileName({ name: 'A/B' }, { name: 'x.png', title: '', titleEn: '' }, 'en'), 'A B_x.png')
})

test('改动：逐条接受或拒绝，连着改两次只算一处，自己改过的不再算', () => {
  const v = newVault('a')
  v.groups[0].fields = { name: '张三', phone: '1', city: '杭州' }
  const say = (set: object) => applyTracked(v, toOps({ set }), { kind: 'say', name: '你的描述', at: 2 })
  say({ 'basic.phone': '2', 'basic.city': '上海' })
  say({ 'basic.phone': '3' })
  assert.deepEqual(live(v).map((c) => [c.key, c.old, c.now]), [['city', '杭州', '上海'], ['phone', '1', '3']])
  v.groups[0].fields.city = '北京'
  assert.equal(live(v).length, 1)
  reject(v, live(v).map((c) => c.id))
  assert.deepEqual([v.groups[0].fields.phone, v.groups[0].fields.city, v.groups[0].from], ['1', '北京', undefined])
  say({ 'basic.phone': '4' })
  accept(v, live(v).map((c) => c.id))
  assert.deepEqual([v.groups[0].fields.phone, live(v).length, blocks(v).length], ['4', 0, 0])
})

test('冲突一定要问：不替用户改，经历里的也问；可以自己写答案', () => {
  const v = newVault('a')
  v.groups[0].fields = { name: '张三', phone: '13800000000' }
  v.groups.push({ id: 'e', type: 'education', fields: { school: '清华大学', degree: '本科', gpa: '3.5', description: '第一段说明文字' } })
  const ex = toExtraction({ basic: { phone: '13900000000' }, entries: [{ type: 'education', school: '清华大学', degree: '本科', gpa: '3.9', description: '完全不同的内容' }], ask: [{ q: '护照是谁的？', options: ['本人', '家属'] }, { q: '' }] })
  absorbInto(v, ex, FROM)
  absorbInto(v, ex, FROM)
  assert.equal(v.asks!.length, 4)
  assert.equal(live(v).length, 0)
  const id = (k: string) => v.asks!.find((a) => a.fix?.key === k)!.id
  const rest = settle(v, [{ id: id('phone'), picks: [1], text: '' }, { id: id('gpa'), picks: [], text: '3.8' }, { id: id('description'), picks: [2], text: '' }, { id: v.asks!.find((a) => !a.fix)!.id, picks: [0], text: '' }])
  assert.equal(rest.length, 1)
  assert.equal(resolveRef(v, 'basic.phone'), '13900000000')
  assert.deepEqual([v.groups[1].fields.gpa, v.groups[1].fields.description], ['3.8', '第一段说明文字\n完全不同的内容'])
})

test('连接器按周期更新，失败后隔几小时再试', () => {
  const day = 86_400_000
  const s = (x: object) => ({ id: 's', vaultId: 'v', kind: 'web' as const, name: 'n', url: 'u', token: '', searchTool: '', searchArg: '', readTool: '', readArg: '', tools: [], ...x })
  const now = 100 * day
  assert.equal(isDue(s({ every: 1, seen: now - 2 * day }), { now }), true)
  assert.equal(isDue(s({ every: 7, seen: now - 2 * day }), { now }), false)
  assert.equal(isDue(s({ every: 0, seen: 0 }), { now }), false)
  assert.equal(isDue(s({ every: 1, seen: now - 2 * day, tried: now - 3_600_000 }), { now }), false)
  // 每次打开浏览器：这次打开之后没更新过才更新；每次使用插件：后台定时不触发
  assert.equal(isDue(s({ every: -1, seen: now - day }), { now, opened: now - 1000 }), true)
  assert.equal(isDue(s({ every: -1, seen: now - 500 }), { now, opened: now - 1000 }), false)
  assert.equal(isDue(s({ every: -2, seen: now - day }), { now, opened: now }), false)
  assert.equal(isDue(s({ every: -2, seen: now - day }), { now, using: true }), true)
  assert.equal(isDue(s({ every: -2, seen: now, tried: now - 60_000 }), { now, using: true }), false)
})

test('网页源码取正文', () => {
  const r = htmlText('<html><head><title>A &amp; B</title><style>x{}</style></head><body><nav>菜单</nav><h1>张三</h1><p>论文&nbsp;&#x4e00;</p><script>if(a<b){}</script></body></html>')
  assert.deepEqual(r, { title: 'A & B', text: '张三\n论文 一', locked: false })
})
