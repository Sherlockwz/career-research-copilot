import assert from 'node:assert/strict'
import test from 'node:test'
import type { PageField } from '../src/lib/types.ts'

const box: Record<string, unknown> = { models: { active: 'p|m', providers: [{ id: 'p', protocol: 'openai', baseUrl: 'http://127.0.0.1:9', apiKey: 'k', models: ['m'] }] } }
const area = { get: async (k: string) => (k in box ? { [k]: box[k] } : {}), set: async (x: object) => void Object.assign(box, x) }
Object.assign(globalThis, { chrome: { storage: { local: area, session: area, onChanged: { addListener() {} } } } })
Object.defineProperty(globalThis, 'navigator', { value: { locks: { request: async (_: string, ...a: unknown[]) => (a.at(-1) as (l: object) => unknown)({}) } }, configurable: true })
let reply: (system: string, user: string) => string | null = () => ''
const calls: { system: string; user: string }[] = []
globalThis.fetch = (async (_: string, init: RequestInit) => {
  const { messages: [s, u] } = JSON.parse(String(init.body))
  calls.push({ system: s.content, user: u.content })
  const text = reply(s.content, u.content)
  return new Response(JSON.stringify({ choices: [{ finish_reason: text === null ? 'length' : 'stop', message: { content: text ?? '{"a":{"1":"half' } }], usage: {} }))
}) as typeof fetch
const { askTranslate } = await import('../src/lib/ai.ts')
const { adapt, limitOf, over, sizeIn } = await import('../src/lib/match.ts')
const f = (label: string, x: Partial<PageField> = {}): PageField => ({ id: label, kind: 'text', label, section: 'Work Experience', name: '', placeholder: '', autocomplete: '', inputType: 'text', options: [], required: false, maxLength: 0, accept: '', value: '', ours: false, ...x })
const many = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ')

test('旁边写着的字数限制认得出；正在计数的、最少写多少的不算', () => {
  const l = (hint: string, maxLength = 0) => { const x = limitOf(f('R', { kind: 'long', hint, maxLength })); return x && [x.n, x.unit] }
  assert.deepEqual(l('Max. 100 words'), [100, 'words'])
  assert.deepEqual(l('(up to 7500 characters)'), [7500, 'chars'])
  assert.deepEqual(l('0 / 1,000 words'), [1000, 'words'])
  assert.deepEqual(l('(200 words)'), [200, 'words'])
  assert.deepEqual(l('100-300 words'), [300, 'words'])
  assert.deepEqual(l('不超过500字'), [500, 'chars'])
  assert.deepEqual(l('500字以内', 2000), [500, 'chars'])
  assert.deepEqual(l('at least 100 words'), null)
  assert.deepEqual(l('不少于 200 字'), null)
  assert.deepEqual(l('23 words'), null)
  assert.deepEqual(l('', 80), [80, 'chars'])
  assert.equal(sizeIn('C#/.NET, Python and state-of-the-art', 'words'), 5)
  assert.equal(adapt(f('R', { kind: 'long', hint: 'Max. 5 words' }), many(6)), null)
})
test('一起译的断在半路：一项一项再来，译成的都留着', async () => {
  reply = (s, u) => (s.includes('每行是') ? null : u === '杭州' ? 'Hangzhou' : u === '后端开发工程师' ? 'Backend Engineer' : null)
  const { got, error } = await askTranslate('h', 'en', [{ field: f('Location'), text: '杭州' }, { field: f('Position'), text: '后端开发工程师' }, { field: f('Other'), text: '译不出' }])
  assert.deepEqual(got.map((x) => x.text), ['Hangzhou', 'Backend Engineer', ''])
  assert.match(error!.message, /长度上限/)
})
test('很长的分段译，分段保留、一段不少', async () => {
  const text = Array.from({ length: 40 }, (_, i) => `第${i}段${'负责服务的开发和维护，'.repeat(12)}`).join('\n')
  reply = (_, u) => (u.length > 1200 ? null : u.split('\n').map((x) => `Part ${x.match(/^第(\d+)段/)?.[1]} done.`).join('\n'))
  const { got } = await askTranslate('h', 'en', [{ field: f('R', { kind: 'long' }), text }])
  assert.equal(got[0].text, Array.from({ length: 40 }, (_, i) => `Part ${i} done.`).join('\n'))
})
test('译文超了字数就精简到装得下，不放弃', async () => {
  const x = f('Responsibility', { kind: 'long', hint: 'Max. 100 words' })
  // 模型总是写得比要求的长一些
  reply = (s, u) => (s.includes('每行是') ? JSON.stringify({ a: { 1: many(260) } }) : s.includes('精简到') ? u.split(' ').slice(0, Math.round(+s.match(/精简到 (\d+)/)![1] * 1.3)).join(' ') : '')
  const a = (await askTranslate('h', 'en', [{ field: x, text: '负责开发' }])).got[0]
  assert.ok(a.tight && a.text && !over(x, a.text))
  // 怎么说都不肯精简的，去掉末尾的整句，不切在句子中间
  const lines = Array.from({ length: 20 }, (_, i) => `Built service ${i} with C#/.NET 8.0 and Python for real users.`).join(' ')
  reply = (s) => (s.includes('每行是') ? JSON.stringify({ a: { 1: lines } }) : lines)
  const b = (await askTranslate('h', 'en', [{ field: x, text: '负责开发' }])).got[0]
  assert.ok(b.text && !over(x, b.text) && b.text.endsWith('for real users.'), b.text)
})
test('同一种语言、只是太长的，直接精简，不翻译', async () => {
  calls.length = 0
  reply = () => 'Short and true.'
  const { got } = await askTranslate('h', 'en', [{ field: f('R', { kind: 'long', maxLength: 100 }), text: many(80) }])
  assert.deepEqual([got[0].text, calls.length, calls.every((c) => c.system.includes('精简到'))], ['Short and true.', 1, true])
})
test('只写了思考、包了引号或写成 JSON 的都收拾干净', async () => {
  for (const [raw, want] of [['<think>hmm</think>\nHangzhou', 'Hangzhou'], ['"Hangzhou"', 'Hangzhou'], ['{"a":{"1":"Hangzhou"}}', 'Hangzhou'], ['Translation: Hangzhou', 'Hangzhou']]) {
    reply = (s) => (s.includes('每行是') ? '{"a":{}}' : raw)
    assert.equal((await askTranslate('h', 'en', [{ field: f('City'), text: '杭州' }])).got[0].text, want)
  }
})
