import assert from 'node:assert/strict'
import test from 'node:test'
import type { PageField, Vault } from '../src/lib/types.ts'

// 假的存储和一个最多装 8000 token 的模型
const box: Record<string, unknown> = { models: { active: 'p|m', providers: [{ id: 'p', protocol: 'openai', baseUrl: 'http://127.0.0.1:9', apiKey: 'k', models: ['m'] }] } }
const area = { get: async (k: string) => (k in box ? { [k]: box[k] } : {}), set: async (x: object) => void Object.assign(box, x) }
Object.assign(globalThis, { chrome: { storage: { local: area, session: area, onChanged: { addListener() {} } } } })
Object.defineProperty(globalThis, 'navigator', { value: { locks: { request: async (_: string, ...a: unknown[]) => (a.at(-1) as (l: object) => unknown)({}) } }, configurable: true })
const SPAN = 8000
let over = 0
const asked: string[] = []
let reply: (system: string, user: string) => object = () => ({})
globalThis.fetch = (async (_: string, init: RequestInit) => {
  const { messages: [s, u], max_tokens } = JSON.parse(String(init.body))
  if ((s.content + u.content).length * 0.62 + max_tokens > SPAN) { over++; return new Response(JSON.stringify({ error: { message: `This model's maximum context length is ${SPAN} tokens, however you requested ${max_tokens} tokens in the completion.` } }), { status: 400 }) }
  asked.push(u.content)
  return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(reply(s.content, u.content)) } }], usage: {} }))
}) as typeof fetch
const { analyze, askFill, clip, edit } = await import('../src/lib/ai.ts')
const { getSpans } = await import('../src/lib/store.ts')

const info = { host: 'a.example', path: '/', title: '长页面', heading: '', load: 1, url: '' }
const page = Array.from({ length: 60 }, (_, i) => `## 第${i}节\n要点${i}：有用\n${'普通的介绍文字。'.repeat(40)}`).join('\n\n')
const vault = { id: 'v', name: '林示例', kind: 'person', createdAt: 1, updatedAt: 1, groups: [
  { id: 'b', type: 'basic', fields: { name: '林示例' } },
  ...Array.from({ length: 60 }, (_, i) => ({ id: `q${i}`, type: 'project', fields: { title: `项目${i}`, description: `编号X${i}Y ${'做了一些事情。'.repeat(50)}` } })),
] } as unknown as Vault
const marks = (s: string) => (s.match(/要点\d+：有用/g) ?? []).join('\n')

test('整理很长的网页：分几部分写，一节不漏', async () => {
  reply = (_, u) => ({ title: 't', markdown: marks(u) })
  const got = await clip(info, page, '')
  assert.equal(marks(got.markdown), marks(page))
  assert.equal(got.title, '长页面')
  assert.equal(over, 1, '第一次才知道装得下多少')
  assert.equal(Object.values(await getSpans())[0], SPAN)
})
test('分析很长的网页：先摘要点再合起来', async () => {
  let last = ''
  reply = (s, u) => { if (s.includes('分几部分读')) return { text: marks(u) }; last = u; return { summary: 'ok' } }
  assert.equal((await analyze(info, page, vault)).summary, 'ok')
  assert.equal(marks(last), marks(page))
  assert.equal(over, 1)
})
test('资料太多：分几次找，写在最后面的也找得到', async () => {
  const f = { id: 'f', kind: 'text', label: '备案号', section: '', name: '', placeholder: '', autocomplete: '', inputType: 'text', options: [], required: false, maxLength: 0, accept: '', value: '', ours: false } as PageField
  asked.length = 0
  reply = (_, u) => (u.includes('编号X57Y') ? { a: { 1: 'X57Y' } } : {})
  const got = await askFill(info, [f], vault, [], '看项目', 'zh')
  assert.equal(got.answers.get('f')?.text, 'X57Y')
  assert.ok(asked.length > 1)
  assert.equal(over, 1)
})
test('一句话改资料：说到的那条写全', async () => {
  asked.length = 0
  reply = () => ({ set: {} })
  await edit(vault, '把项目33的说明改短')
  assert.match(asked[0], /编号X33Y/)
  assert.match(asked[0], /\[project\.\d+\] 项目59（没有写全）/)
  assert.equal(over, 1)
})
