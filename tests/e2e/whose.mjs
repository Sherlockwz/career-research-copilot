// 端到端：别人的文件放到了这个用户名下：文件名不冒充，整理时先问，搬走时连带把写错的内容列出来；答完不留多余的话。
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const { chromium } = createRequire(import.meta.url)('playwright')
const dist = new URL('../../dist', import.meta.url).pathname
const shots = process.env.SHOTS
const step = (s) => console.log('✓', s)
const calls = []
const reply = (system, user) => {
  if (system.includes('你维护一份')) return {}
  if (/林示例/.test(user)) return { category: '简历', title: '简历', titleEn: 'Resume', basic: { name: '林示例', phone: '13800001111' }, entries: [{ type: 'award', title: '示例奖' }] }
  return { category: '简历', title: '简历', titleEn: 'Resume', basic: { name: '陈晓雨', email: 'a@b.cn' }, ask: [{ q: '毕业年份是哪年？', options: ['2024', '2025'] }] }
}
const server = createServer(async (req, res) => {
  let b = ''
  for await (const x of req) b += x
  const j = JSON.parse(b || '{}')
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(reply(j.messages[0].content, JSON.stringify(j.messages.at(-1).content))) } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }))
})
await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
const base = `http://127.0.0.1:${server.address().port}`
const until = async (what, fn) => { for (let i = 0; i < 80; i++) { if (await fn()) return; await new Promise((ok) => setTimeout(ok, 100)) } throw new Error(`等不到：${what}`) }
const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'zt-')), { channel: 'chromium', headless: true, colorScheme: 'dark', viewport: { width: 1360, height: 860 }, args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`] })
const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'))
ctx.setDefaultTimeout(8000)
try {
  const m = await ctx.newPage()
  await m.goto(`chrome-extension://${new URL(sw.url()).host}/manage.html`)
  await m.getByLabel('添加资料').waitFor()
  await m.evaluate(async (base) => {
    const db = await new Promise((ok) => { const r = indexedDB.open('zhitian'); r.onsuccess = () => ok(r.result) })
    const t = db.transaction(['vaults', 'docs'], 'readwrite')
    t.objectStore('vaults').clear()
    const f = (id, name) => ({ kind: 'doc', id, name, at: 5 })
    t.objectStore('vaults').put({ id: 'v1', name: '林示例', kind: 'person', createdAt: 1, updatedAt: 1, groups: [{ id: 'a', type: 'basic', fields: { name: '林示例' } }] })
    t.objectStore('vaults').put({ id: 'v2', name: 'Chen Xiaoyu', kind: 'person', createdAt: 2, updatedAt: 2, groups: [{ id: 'b', type: 'basic', fields: { name: '陈晓雨', nameEn: 'Xiaoyu Chen', phone: '13800001111' }, src: { phone: f('d1', '林示例_虚拟简历.txt') } }, { id: 'w', type: 'award', fields: { title: '示例奖' }, from: [f('d1', '林示例_虚拟简历.txt')] }] })
    const doc = (id, name, text) => t.objectStore('docs').put({ id, vaultId: 'v2', name, title: '简历', titleEn: 'Resume', category: '简历', mime: 'text/plain', size: 2000, hash: id, status: 'done', createdAt: 100, blob: new Blob([text], { type: 'text/plain' }) })
    doc('d1', '林示例_虚拟简历.txt', '林示例 13800001111 示例奖')
    doc('d2', '陈晓雨_英文简历.txt', '陈晓雨 a@b.cn')
    await new Promise((ok) => { t.oncomplete = ok }); db.close()
    await chrome.storage.local.set({ activeVault: 'v2', models: { active: 'p|m', providers: [{ id: 'p', protocol: 'openai', baseUrl: base, apiKey: 'k', models: ['m'], at: Date.now() }] } })
  }, base)
  await m.goto('about:blank'); await m.goto(`chrome-extension://${new URL(sw.url()).host}/manage.html`)
  const dock = m.locator('.dock')
  const tree = m.locator('.nodes')
  const users = () => m.evaluate(async () => { const db = await new Promise((ok) => { const r = indexedDB.open('zhitian'); r.onsuccess = () => ok(r.result) }); const all = (s) => new Promise((ok) => { const r = db.transaction(s).objectStore(s).getAll(); r.onsuccess = () => ok(r.result) }); const [v, d] = [await all('vaults'), await all('docs')]; db.close(); return { v: Object.fromEntries(v.map((x) => [x.id, x])), d: Object.fromEntries(d.map((x) => [x.id, x.vaultId])) } })

  await m.getByRole('tab', { name: /^文件/ }).click()
  await tree.getByRole('button', { name: '林示例_简历.txt' }).click()
  await tree.getByRole('button', { name: '陈晓雨_简历.txt' }).waitFor()
  step('别人的文件显示别人的姓名，不套上当前用户的')

  await m.getByRole('button', { name: '重新整理' }).click()
  await dock.getByText('文件上的名字是「林示例」，现有资料是「陈晓雨」').waitFor()
  if (shots) await m.screenshot({ path: `${shots}/w-ask.png` })
  await dock.getByLabel('放到「林示例」名下').check()
  await dock.getByRole('button', { name: /提交回答/ }).click()
  await until('搬过去', async () => (await users()).d.d1 === 'v1')
  await dock.locator('.diff', { hasText: '示例奖' }).waitFor()
  await dock.locator('.diff', { hasText: '13800001111' }).waitFor()
  assert.equal((await users()).v.v1.groups.some((g) => g.fields.title === '示例奖'), true)
  if (shots) await m.screenshot({ path: `${shots}/w-moved.png` })
  await dock.getByRole('button', { name: /^全部接受/ }).click()
  await until('清掉写错的', async () => { const v = (await users()).v.v2; return v.groups.length === 1 && !v.groups[0].fields.phone && v.groups[0].fields.name === '陈晓雨' })
  await until('处理完不留东西', async () => (await dock.locator('.turn').count()) === 0)
  step('整理时先问；搬走后，以前写错的内容列出来确认删除')

  // 同一份又放错一次：那边已经有了，不会变成两份
  await m.evaluate(async () => { const db = await new Promise((ok) => { const r = indexedDB.open('zhitian'); r.onsuccess = () => ok(r.result) }); const s = db.transaction('docs', 'readwrite').objectStore('docs'); const d = await new Promise((ok) => { const r = s.get('d1'); r.onsuccess = () => ok(r.result) }); await new Promise((ok) => { const r = s.put({ ...d, id: 'd3', vaultId: 'v2' }); r.onsuccess = ok }); db.close() })
  await m.reload()
  await m.getByRole('tab', { name: /^文件/ }).click()
  await tree.getByRole('button', { name: '林示例_简历.txt' }).click()
  await m.getByRole('button', { name: '重新整理' }).click()
  await dock.getByLabel('放到「林示例」名下').check()
  await dock.getByRole('button', { name: /提交回答/ }).click()
  await until('不变成两份', async () => { const d = (await users()).d; return !d.d3 && d.d1 === 'v1' })
  step('那边已经有同一份的，不会多出一份')

  await tree.getByRole('button', { name: '陈晓雨_简历.txt' }).click()
  await m.getByRole('button', { name: '重新整理' }).click()
  await dock.getByLabel('2024').check()
  await dock.getByRole('button', { name: /提交回答/ }).click()
  await m.locator('.toast', { hasText: '资料没有变化' }).waitFor()
  await dock.getByRole('button', { name: /全部接受|接受 / }).first().click()
  await until('处理完不留东西', async () => (await dock.locator('.turn').count()) === 0)
  if (shots) await m.screenshot({ path: `${shots}/w-done.png` })
  step('问题答完、改动接受完，右边不留多余的话')
  // 删掉的用户不会自己回来
  await m.evaluate(async () => { const db = await new Promise((ok) => { const r = indexedDB.open('zhitian'); r.onsuccess = () => ok(r.result) }); const s = db.transaction('docs', 'readwrite').objectStore('docs'); const d = await new Promise((ok) => { const r = s.get('d1'); r.onsuccess = () => ok(r.result) }); await new Promise((ok) => { const r = s.put({ ...d, id: 'd4', vaultId: 'v2' }); r.onsuccess = ok }); db.close() })
  const wipe = async () => { await m.getByRole('button', { name: '删除这个用户' }).click(); await m.getByRole('button', { name: '全部删除' }).click() }
  await m.locator('.rail').getByText('林示例').click()
  await wipe()
  await until('删掉', async () => !(await users()).v.v1)
  await m.reload()
  await m.locator('.rail').getByText('Chen Xiaoyu').click()
  await m.getByRole('tab', { name: /^文件/ }).click()
  await tree.getByRole('button', { name: /简历.*txt/ }).last().click()
  await m.getByRole('button', { name: '重新整理' }).click()
  await dock.getByLabel('新建用户「林示例」，放到名下').waitFor()
  assert.equal(await dock.getByLabel('放到「林示例」名下', { exact: true }).count(), 0, '已删的用户要写明是新建')
  assert.equal((await users()).v.v1, undefined)
  // 另一个资料页也开着，全部删光后谁都不再自动建
  const m2 = await ctx.newPage()
  await m2.goto(m.url())
  await m.bringToFront()
  await wipe()
  await m.locator('.page').getByRole('button', { name: '新建用户' }).waitFor()
  await m.waitForTimeout(1500)
  await m2.reload(); await m2.locator('.page').getByRole('button', { name: '新建用户' }).waitFor()
  await m.reload(); await m.locator('.page').getByRole('button', { name: '新建用户' }).waitFor()
  assert.deepEqual(await users(), { v: {}, d: {} })
  if (shots) await m.screenshot({ path: `${shots}/w-none.png` })
  await m.locator('.page').getByRole('button', { name: '新建用户' }).click()
  await m.getByText('还没有内容').waitFor()
  assert.equal(Object.keys((await users()).v).length, 1)
  await m2.close()
  step('删掉的用户不会自己回来：要重新建的写明是新建，删光后也不自动补一个')
  console.log('全部通过')
} catch (e) { if (shots) await ctx.pages().at(-1)?.screenshot({ path: `${shots}/w-fail.png` }).catch(() => {}); throw e } finally { await ctx.close(); server.close() }
