// 端到端：说一句话让 AI 去看上传过的文件；不知道是哪份就问；文件夹的新建、改名、移动、删除和归类。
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
const reply = (system, content) => {
  const user = typeof content === 'string' ? content : content.filter((x) => x.type === 'text').map((x) => x.text).join('')
  const images = typeof content === 'string' ? 0 : content.filter((x) => x.type !== 'text').length
  calls.push({ system, user, images })
  if (system.includes('用户在查自己存的资料')) {
    const q = user.split('用户的问题：')[1]
    if (/^绩点/.test(q)) return { answer: '数据结构 96', files: [3] }
    if (/身份证号/.test(q)) return { answer: '110101199001010000', from: ['document.0.number'] }
    if (/哪一年入学/.test(q)) return { answer: '2019 年入学', from: ['basic.name'] }
    if (/线性代数/.test(q)) return /线性代数 92/.test(user) ? { answer: '92', files: [3] } : { answer: '', search: ['成绩单'] }
    if (/简历发我/.test(q)) return { answer: '', files: [2] }
    if (/^那张/.test(q)) return { answer: /问：身份证号是多少/.test(user) ? '示例市公安局' : '', from: ['document.0'] }
    return { answer: '' }
  }
  if (!system.includes('你维护一份')) return {}
  if (/随便聊聊资料/.test(user)) return { question: true }
  const doc = user.match(/用户让你看的文件「(.+?)」/)?.[1]
  // 小模型常常只会说「去找」，不会挑编号
  if (/身份证日期/.test(user)) return doc ? { set: { 'document.0.issueDate': '2024-05-06', 'document.0.expiryDate': '2034-05-05', 'document.0.number': '999999' } } : { search: ['身份证'] }
  if (/把微信补上/.test(user)) return images ? { set: { 'basic.wechat': 'xy_card' } } : { reply: '没有写微信号' }
  if (/籍贯写错了/.test(user)) return /我的回答/.test(user) ? {} : { ask: [{ q: '正确的籍贯是哪里？', options: ['杭州', '上海'] }] }
  if (/电话改成/.test(user)) return { set: { 'basic.phone': '13911112222' } }
  return {}
}
const server = createServer(async (req, res) => {
  let b = ''
  for await (const x of req) b += x
  const j = JSON.parse(b || '{}')
  if (/我的回答/.test(b)) await new Promise((ok) => setTimeout(ok, 1500))
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(reply(j.messages[0].content, j.messages.at(-1).content)) } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }))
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
    const c = new OffscreenCanvas(300, 180); const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 300, 180); g.fillStyle = '#000'; g.fillText('WeChat xy_card', 40, 80)
    const png = await c.convertToBlob({ type: 'image/png' })
    const t = db.transaction(['vaults', 'docs'], 'readwrite')
    t.objectStore('vaults').clear()
    t.objectStore('vaults').put({ id: 'v1', name: '晓雨', kind: 'person', createdAt: 1, updatedAt: 1, groups: [{ id: 'b', type: 'basic', fields: { name: '张晓雨' } }, { id: 'i', type: 'document', fields: { title: '居民身份证', number: '110101199001010000' } }] })
    const doc = (id, name, title, category, text, blob) => t.objectStore('docs').put({ id, vaultId: 'v1', name, title, titleEn: '', category, mime: blob ? 'image/png' : 'text/plain', size: 2000, hash: id, status: 'done', createdAt: 100 - id.charCodeAt(1), blob: blob ?? new Blob([text], { type: 'text/plain' }) })
    doc('d1', '扫描件001.txt', '居民身份证', '身份证件', '居民身份证 签发机关 示例市公安局 有效期限 2024.05.06-2034.05.05 公民身份号码 110101199001010000')
    doc('d2', '简历最终版.txt', '简历', '简历', '张晓雨 复旦大学 计算机科学与技术 硕士 负责过查询服务的重构与上线')
    doc('d3', '成绩.txt', '成绩单', '成绩单', '张晓雨 成绩单 高等数学 95 线性代数 92 概率论 90 数据结构 96 操作系统 93')
    doc('d4', 'IMG_4.png', '名片', '其他', '', png)
    await new Promise((ok) => { t.oncomplete = ok }); db.close()
    await chrome.storage.local.set({ activeVault: 'v1', models: { active: 'p|m', providers: [{ id: 'p', protocol: 'openai', baseUrl: base, apiKey: 'k', models: ['m'], at: Date.now() }] } })
  }, base)
  await m.goto('about:blank'); await m.goto(`chrome-extension://${new URL(sw.url()).host}/manage.html`)
  const dock = m.locator('.dock')
  const tell = async (t) => { await dock.getByLabel('添加资料').fill(t); await dock.getByRole('button', { name: '发送', exact: true }).click() }
  const edits = () => calls.filter((c) => c.system.includes('你维护一份'))

  await tell('身份证日期可以更新一下，我的pdf文件里有')
  await m.getByText('2024-05-06 至 2034-05-05').waitFor()
  assert.deepEqual([edits().length, /用户让你看的文件「扫描件001.txt」/.test(edits()[1].user), /有效期限 2024\.05\.06/.test(edits()[1].user)], [2, true, true])
  assert.ok(/1\|身份证件\/扫描件001\.txt\|居民身份证/.test(edits()[0].user), '模型看得到有哪些文件')
  const turn = dock.locator('.turn', { hasText: '身份证日期可以更新' })
  await turn.locator('.diff', { hasText: '2024-05-06' }).waitFor()
  await turn.getByText('「扫描件001.txt」有 1 项找不到原文，没有写进资料').waitFor()
  await m.getByText('110101199001010000').first().waitFor()
  assert.equal(await m.getByText('999999').count(), 0)
  if (shots) await m.screenshot({ path: `${shots}/f-say.png` })
  step('说一句话就去看对应的文件：日期更新了，改动列在那句话下面，文件里没有的号码不写')

  const n = edits().length
  await tell('电话改成 13911112222')
  await until('电话', async () => (await m.locator('.facts').textContent()).includes('13911112222') || (await m.locator('.facts textarea').evaluateAll((xs) => xs.some((x) => x.value === '13911112222'))))
  assert.equal(edits().length, n + 1)
  step('自己写明了内容的，不去翻文件')

  await tell('把微信补上，上传的文件里有')
  const q = dock.locator('.ask', { hasText: '要看哪份文件？' })
  await q.waitFor()
  assert.equal(await q.locator('label').count(), 5)
  await q.getByText('IMG_4.png').click()
  await dock.getByRole('button', { name: /提交回答/ }).click()
  await dock.locator('.diff', { hasText: 'xy_card' }).waitFor()
  assert.deepEqual([edits().length, edits().at(-1).images], [n + 3, 1])
  assert.equal(await dock.locator('.turn', { hasText: '把微信补上' }).locator('.diff', { hasText: 'xy_card' }).count(), 1, '改动列在自己那句话下面')
  step('不知道是哪份就问，选了图片就把图片给模型看')

  await tell('籍贯写错了')
  const t2 = dock.locator('.turn', { hasText: '籍贯写错了' })
  await t2.getByLabel('杭州').check()
  const size = await t2.locator('.reply-go').boundingBox()
  await t2.getByRole('button', { name: /提交回答/ }).click()
  await t2.locator('.reply-go.is-busy .spin').waitFor()
  assert.equal(await t2.locator('.state').count(), 0, '进度只在按钮里')
  assert.equal((await t2.locator('.reply-go').boundingBox()).height, size.height)
  if (shots) await m.screenshot({ path: `${shots}/f-busy.png` })
  await t2.waitFor({ state: 'detached' })
  await m.locator('.toast', { hasText: '资料没有变化' }).waitFor()
  step('提交回答：进度显示在按钮里，高度不变')

  await m.getByRole('tab', { name: /^文件/ }).click()
  const tree = m.locator('.nodes')
  const where = async () => (await m.evaluate(async () => { const db = await new Promise((ok) => { const r = indexedDB.open('zhitian'); r.onsuccess = () => ok(r.result) }); const xs = await new Promise((ok) => { const r = db.transaction('docs').objectStore('docs').getAll(); r.onsuccess = () => ok(r.result) }); db.close(); return xs.map((d) => `${d.id}:${d.folder ?? ''}`).sort().join() }))
  await until('自动归好', async () => (await tree.locator('.node').count()) === 7)
  assert.equal(await m.getByRole('button', { name: '按类别', exact: true }).count(), 0)
  // 自己挪到最外层的，不会又被放回去
  await tree.getByRole('button', { name: '成绩单' }).last().click()
  await m.getByRole('button', { name: '所在文件夹' }).click()
  await m.getByRole('option', { name: '全部文件' }).click()
  await until('挪到外面', async () => (await tree.locator(':scope > ul > li > .node .node-b[title]').count()) === 2)
  await m.reload(); await m.getByRole('tab', { name: /^文件/ }).click(); await m.waitForTimeout(600)
  assert.equal(await tree.locator(':scope > ul > li > .node .node-b[title]').count(), 2)
  step('文件自动按类别放进文件夹；自己挪过的不动')

  const box = await m.locator('.shelf').boundingBox()
  await m.getByRole('button', { name: '新建文件夹' }).click()
  await m.getByLabel('文件夹名称').fill('申请材料')
  await m.getByLabel('文件夹名称').press('Enter')
  await tree.getByRole('button', { name: /^申请材料/ }).waitFor()
  await tree.getByRole('button', { name: /^简历/ }).first().dragTo(tree.getByRole('button', { name: /^申请材料/ }))
  await until('放进去', async () => /申请材料1/.test((await tree.textContent()).replace(/\s/g, '')))
  await tree.getByRole('button', { name: '名片', exact: false }).last().click()
  await m.getByRole('button', { name: '所在文件夹' }).click()
  await m.getByRole('option', { name: '申请材料 / 简历' }).click()
  await until('移进去', async () => /申请材料2/.test((await tree.textContent()).replace(/\s/g, '')))
  await m.waitForTimeout(300)
  if (shots) await m.screenshot({ path: `${shots}/f-tree.png` })
  const now = await m.locator('.shelf').boundingBox()
  assert.deepEqual([now.x, now.y, now.width], [box.x, box.y, box.width])
  step('文件夹：新建、改名、拖进别的文件夹、从详情里换地方')

  await tree.getByRole('button', { name: /^申请材料/ }).click()
  if (shots) await m.screenshot({ path: `${shots}/f-dir.png` })
  await m.getByRole('button', { name: '删除文件夹' }).click()
  await m.getByRole('dialog').getByRole('button', { name: '删除文件夹' }).click()
  await until('删掉文件夹', async () => !(await tree.textContent()).includes('申请材料'))
  let placed
  await until('文件都在', async () => (placed = await where()) === 'd1:身份证件,d2:简历,d3:,d4:简历').catch((e) => { throw new Error(`${e.message} ${placed}`) })
  step('删文件夹不删文件，挪到上一层')
  // 问资料：只回答，不改任何内容
  const before = await m.evaluate(async () => { const db = await new Promise((ok) => { const r = indexedDB.open('zhitian'); r.onsuccess = () => ok(r.result) }); const v = await new Promise((ok) => { const r = db.transaction('vaults').objectStore('vaults').get('v1'); r.onsuccess = () => ok(r.result) }); db.close(); return JSON.stringify(v.groups) })
  const told = dock.locator('.told')
  const n0 = edits().length
  await tell('身份证号是多少')
  await told.getByText('110101199001010000').waitFor()
  assert.equal(edits().length, n0, '问话不走改资料')
  await told.getByRole('button', { name: '居民身份证' }).click()
  await m.getByRole('tab', { name: /^资料/, selected: true }).waitFor()
  await tell('那张是谁发的？')
  await told.getByText('示例市公安局').waitFor()
  await tell('线性代数考了多少')
  await told.getByText('92', { exact: true }).waitFor()
  await told.getByRole('button', { name: /成绩单/ }).waitFor()
  await tell('把简历发我')
  await until('给出文件', async () => (await told.last().getByRole('button', { name: /简历/ }).count()) > 0)
  await m.waitForTimeout(900)
  await told.last().hover()
  assert.ok(await dock.locator('.feed').evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight < 8), '停在最新的回答')
  if (shots) await m.screenshot({ path: `${shots}/f-ask.png` })
  await tell('我是哪一年入学的？')
  await until('编的年份不给', async () => /没有找到|没有采用/.test(await told.last().textContent()) && !(await told.last().textContent()).includes('2019'))
  const n1 = calls.length
  await tell('居民身份证')
  await told.getByText('号码：110101199001010000').waitFor()
  assert.ok(await told.last().getByRole('button', { name: /居民身份证.*txt/ }).count(), '附上原文件')
  if (shots) { await m.waitForTimeout(700); await m.screenshot({ path: `${shots}/f-name.png` }) }
  assert.equal(calls.length, n1, '只说名称的不用模型，直接给')
  const [tab] = await Promise.all([ctx.waitForEvent('page'), told.last().getByRole('button', { name: /居民身份证.*txt/ }).click()])
  await tab.close()
  await tell('绩点')
  await told.getByText('数据结构 96').waitFor()
  await tell('随便聊聊资料')
  await until('模型看出是在问', async () => (await told.count()) === 8)
  assert.equal(await m.evaluate(async () => { const db = await new Promise((ok) => { const r = indexedDB.open('zhitian'); r.onsuccess = () => ok(r.result) }); const v = await new Promise((ok) => { const r = db.transaction('vaults').objectStore('vaults').get('v1'); r.onsuccess = () => ok(r.result) }); db.close(); return JSON.stringify(v.groups) }), before)
  step('直接问资料：先看整理好的，没有再看文件；能接着问、能点过去看，编的不给，资料不动')
  console.log('全部通过')
} catch (e) { if (shots) await ctx.pages().at(-1)?.screenshot({ path: `${shots}/f-fail.png` }).catch(() => {}); throw e } finally { await ctx.close(); server.close() }
