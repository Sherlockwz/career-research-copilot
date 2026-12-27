import assert from 'node:assert/strict'
import test from 'node:test'
import type { Vault } from '../src/lib/types.ts'

const box: Record<string, unknown> = { models: { active: 'p|m', providers: [{ id: 'p', protocol: 'openai', baseUrl: 'http://127.0.0.1:9', apiKey: 'k', models: ['m'] }] } }
const area = { get: async (k: string) => (k in box ? { [k]: box[k] } : {}), set: async (x: object) => void Object.assign(box, x) }
Object.assign(globalThis, { chrome: { storage: { local: area, session: area, onChanged: { addListener() {} } } } })
Object.defineProperty(globalThis, 'navigator', { value: { locks: { request: async (_: string, ...a: unknown[]) => (a.at(-1) as (l: object) => unknown)({}) } }, configurable: true })
let reply: (system: string, user: string) => object = () => ({})
let web: (url: string) => string = () => ''
const calls: { system: string; user: string }[] = []
const fetched: string[] = []
globalThis.fetch = (async (url: string, init: RequestInit) => {
  if (!String(url).startsWith('http://127.0.0.1:9')) { fetched.push(String(url)); return new Response(web(String(url)), { headers: { 'content-type': 'text/html' } }) }
  const { messages: [s, u] } = JSON.parse(String(init.body))
  calls.push({ system: s.content, user: u.content })
  return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(reply(s.content, u.content)) } }], usage: {} }))
}) as typeof fetch
const { analyze, trim } = await import('../src/lib/ai.ts')
const { lookUp, parseResults } = await import('../src/lib/look.ts')
const vault = { id: 'v', name: '林示例', kind: 'person', createdAt: 1, updatedAt: 1, groups: [{ id: 'b', type: 'basic', fields: { name: '林示例' } }, { id: 'w', type: 'work', fields: { organization: '星桥示例科技' } }] } as Vault
const info = { host: 'news.example', title: '新手机发布', path: '/a' }
const wrap = (u: string) => `https://www.bing.com/ck/a?!&amp;&amp;p=1&amp;u=a1${Buffer.from(u).toString('base64url')}&amp;ntb=1`
const li = (u: string, t: string, p: string) => `<li class="b_algo" data-id><div></div><h2 class=""><a target="_blank" href="${u}" h="ID"><strong>${t}</strong> 报道</a></h2><div class="b_caption"><p class="b_lineclamp2">${p}</p></div></li>`

test('新闻、产品介绍：只说网页讲了什么，个人资料不发出去', async () => {
  calls.length = 0
  reply = () => ({ about: 'read', summary: '发布新手机', points: ['售价 4999 元', ''], match: ['不该有'] })
  const a = await analyze(info, '某公司发布新手机，售价 4999 元。', vault)
  assert.deepEqual([a.summary, a.points, a.match, a.gap, a.advice], ['发布新手机', ['售价 4999 元'], [], [], []])
  assert.equal(calls.length, 1)
  assert.ok(!/林示例|星桥示例/.test(calls[0].user))
})
test('岗位、招生：自动接着对照资料', async () => {
  const both = (s: string) => (s.includes('对照个人资料') ? { summary: 's', match: ['m'] } : { about: 'apply', summary: 's', points: ['p'] })
  reply = both; calls.length = 0
  assert.deepEqual([(await analyze(info, '招聘后端', vault)).match, calls.length], [['m'], 2])
  assert.match(calls[1].user, /星桥示例科技/)
})
test('搜索结果：解开跳转地址，去掉标签；搜索引擎自己的链接不算', () => {
  assert.deepEqual(parseResults(`<ol>${li(wrap('https://a.example/x?y=1'), 'A&amp;B', '摘要&nbsp;一')}${li('https://b.example/', 'B', '二')}${li('/search?q=more', 'C', '三')}</ol>`), [
    { title: 'A&B 报道', url: 'https://a.example/x?y=1', text: '摘要 一' }, { title: 'B 报道', url: 'https://b.example/', text: '二' }])
})
test('联网查到的每条都有出处；出处里没有的数字、编造的编号不要；不搜回自己，不带个人资料', async () => {
  calls.length = 0; fetched.length = 0
  web = (u) => (u.includes('bing.com') ? li(wrap('https://news.example/a'), '原文', 'x') + li(wrap('https://a.example/1'), '评测', '续航 12 小时') + li(wrap('https://b.example/2'), '行情', '') : `<title>t</title><body><p>${'普通的话。'.repeat(80)}</p><p>${u.includes('b.example') ? '首周销量 1,200,000 台' : '续航'}</p></body>`)
  reply = (s) => (s.includes('联网搜索的词') ? { q: ['新手机 评测', '新手机 销量'] } : { a: [['续航 12 小时', 1], ['首周卖出 1200000 台', 2], ['重 199 克', 1], ['没有出处', 9]] })
  const got = await lookUp(info, { summary: '发布新手机', points: [], match: [], gap: [], advice: [] }, '卖得怎么样', () => {}, new AbortController().signal)
  assert.deepEqual(got.map((x) => [x.text, x.url]), [['续航 12 小时', 'https://a.example/1'], ['首周卖出 1200000 台', 'https://b.example/2']])
  assert.ok(!fetched.includes('https://news.example/a'))
  assert.ok(!calls.some((c) => /林示例|星桥/.test(c.user)))
  assert.ok(calls.every((c) => c.user.includes('用户想知道：卖得怎么样')))
})
test('备注取舍分析结果：不相关就不留，没按格式回答就原样留着', async () => {
  reply = () => ({ markdown: '' })
  assert.equal(await trim('h', '## 分析\n\nx', '只要价格'), '')
  reply = () => ({})
  assert.equal(await trim('h', '## 分析\n\nx', '只要价格'), '## 分析\n\nx')
})
test('分得清是在问还是要改', async () => {
  const { isAsking, wantsFile } = await import('../src/lib/shelf.ts')
  for (const t of ['我的护照号是多少', '本科 GPA 多少？', '帮我写一段自我介绍', '列出我的奖项', '把成绩单发我', '硕士是哪个学校的']) assert.ok(isAsking(t), t)
  for (const t of ['手机号换成 13900000000', '身份证日期可以更新一下，我的pdf文件里有', '专业写错了，应该是什么你看文件', '删掉第二个奖项', '刚拿了软考高级', '加上一段实习']) assert.ok(!isAsking(t), t)
  assert.deepEqual(['把成绩单发我', '帮我找成绩单里的绩点'].map(wantsFile), [true, false])
})
test('只说名称就是想看它；说了新内容的不算', async () => {
  const { namesOnly } = await import('../src/lib/shelf.ts')
  const names = ['注册资本', '法定代表人', '工作经历', '姓名']
  for (const t of ['公司注册资本', '注册资本', '我的工作经历', '法定代表人和注册资本']) assert.ok(namesOnly(t, names), t)
  for (const t of ['注册资本一百万', '注册资本 100 万', '姓名王芳', '我是王芳', '注册资本写错了', '公司']) assert.ok(!namesOnly(t, names), t)
})
test('点名的文件直接给；还问了别的，不算只要文件', async () => {
  const { namedFiles } = await import('../src/lib/shelf.ts')
  const f = (id: string, name: string, title: string, category = '其他') => ({ id, name, title, category })
  const files = [f('a', 'IMG_01.pdf', '营业执照'), f('b', 'cv.pdf', '个人简历', '简历'), f('c', '成绩.pdf', '本科成绩单', '成绩单')]
  for (const [t, ids] of [['营业执照', ['a']], ['把简历发我', ['b']], ['执照的扫描件', ['a']], ['营业执照和成绩单', ['a', 'c']], ['成绩单在哪？', ['c']]] as const) assert.deepEqual(namedFiles(t, files), { ids: [...ids], all: true }, t)
  assert.deepEqual(namedFiles('营业执照什么时候到期', files), { ids: ['a'], all: false })
  assert.deepEqual(namedFiles('护照', files), { ids: [], all: false })
})
