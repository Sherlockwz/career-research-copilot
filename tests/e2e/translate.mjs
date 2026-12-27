// 端到端：翻译写到一半断掉也能各自译好，超过字数的也不删减；待确认的一项一行；写得长的移上去看全文。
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

const css = '<!doctype html><meta charset="utf-8"><style>body{font:14px sans-serif;margin:20px}p{display:grid;grid-template-columns:260px 380px;margin:10px 0}textarea{height:120px}small{grid-column:2}</style>'
const row = (id, label) => `<p><label for="${id}">* ${label}：</label><input id="${id}" name="${id}"></p>`
const PAGE = `${css}<title>Application</title><h2>Add Working Experience</h2>${row('org', 'Name of Organization')}${row('loc', 'Location')}${row('pos', 'Position')}
<p><label for="pol">* Political Affiliation：</label><select id="pol"><option value="">Choose</option><option>Party member</option><option>Public</option></select></p>
<div><p><label for="res">* Responsibility：</label><textarea id="res"></textarea><small>Max. 100 words</small></p></div>
<div><p><label for="rp">Please describe your participation in research projects (if no, please mark "Not Applicable") (up to 7500 characters).</label><textarea id="rp"></textarea></p></div>`
const NAME = { 林: 'Lin', 示例: 'Shili' }
const WORDS = { 星桥示例科技有限公司: 'Xingqiao Example Technology Co., Ltd.', 杭州: 'Hangzhou', 后端开发工程师: 'Backend Engineer' }
const DUTY = Array.from({ length: 12 }, (_, i) => `负责第${i + 11}个服务的开发、上线和日常维护`).join('\n')
const DRAFT = `${Array.from({ length: 30 }, (_, i) => `In project ${i} I built and evaluated a forecasting model on public data and wrote the report.`).join(' ')} This is the end.`
const SELF = `${css}<title>Application</title><h3>Personal Particulars</h3>${row('sur', 'Surname')}${row('giv', 'Given Name')}${row('zh', 'Name in Chinese (eg. 张三)')}<p><label for="dob">* Date of Birth：</label><input id="dob" type="date"></p>
<div>Correspondence Address： If your address is in China, please fill in the address in Chinese, not in Pinyin.</div>${row('adr', 'Detailed Address')}`
let self = false
let batch = 0
/** null 是写到一半断掉 */
const reply = (system, user) => {
  if (system.includes('翻译成指定的语言')) { batch++; return null }
  if (system.includes('把用户给的内容翻译成英文')) return WORDS[user] ?? NAME[user] ?? user.split('\n').map((x) => `Built, released and maintained service ${x.match(/\d+/)?.[0]} on a daily basis for the whole team.`).join('\n')
  if (!system.includes('网页表单')) return '{}'
  const a = {}, q = {}
  for (const [, n, label] of user.matchAll(/^(\d+)\|([^|\n]*)/gm)) {
    if (/Political/.test(label)) a[n] = ['Public', '@basic.politics']
    if (/research projects/.test(label)) q[n] = [DRAFT, 'Not Applicable']
  }
  return JSON.stringify({ a, q })
}
const server = createServer(async (req, res) => {
  let b = ''
  for await (const x of req) b += x
  if (req.url.endsWith('/chat/completions')) {
    const { messages: [{ content: system }, { content: user }] } = JSON.parse(b)
    calls.push({ system, user })
    const text = reply(system, user)
    res.writeHead(200, { 'content-type': 'application/json' })
    return res.end(JSON.stringify({ choices: [{ finish_reason: text === null ? 'length' : 'stop', message: { content: text ?? '{"a":{"1":"Xing' } }], usage: { prompt_tokens: 9, completion_tokens: 9 } }))
  }
  res.writeHead(200, { 'content-type': 'text/html;charset=utf-8' })
  res.end(self ? SELF : PAGE)
})
await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
const base = `http://127.0.0.1:${server.address().port}`
const until = async (what, fn) => { for (let i = 0; i < 100; i++) { if (await fn()) return; await new Promise((ok) => setTimeout(ok, 100)) } throw new Error(`等不到：${what}`) }
const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'zt-')), { channel: 'chromium', headless: true, viewport: null, args: ['--window-size=1360,900', ...(shots ? ['--force-device-scale-factor=2'] : []), `--disable-extensions-except=${dist}`, `--load-extension=${dist}`] })
const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'))
ctx.setDefaultTimeout(9000)
const cv = [{ kind: 'doc', id: 'f1', name: '简历.pdf', at: 1735000000000 }]
const VAULT = { id: 'v1', name: '林示例', kind: 'person', createdAt: 1, updatedAt: 1, groups: [
  { id: 'b', type: 'basic', fields: { name: '林示例', politics: '群众', birthday: '2001-02-03', address: '示例市学院路100号3栋' }, from: cv },
  { id: 'e', type: 'education', fields: { school: '示例大学', degree: '本科', startDate: '2019-09' }, from: cv },
  { id: 'w', type: 'work', fields: { organization: '星桥示例科技有限公司', city: '杭州', role: '后端开发工程师', description: DUTY }, from: cv },
] }
let p, w
try {
  const m = await ctx.newPage()
  await m.goto(`chrome-extension://${new URL(sw.url()).host}/manage.html`)
  await m.getByLabel('添加资料').waitFor()
  await m.evaluate(async ([v, base]) => {
    const db = await new Promise((ok) => { const r = indexedDB.open('zhitian'); r.onsuccess = () => ok(r.result) })
    const t = db.transaction(['vaults'], 'readwrite')
    t.objectStore('vaults').clear(); t.objectStore('vaults').put(v)
    await new Promise((ok) => { t.oncomplete = ok }); db.close()
    await chrome.storage.local.set({ activeVault: 'v1', models: { active: 'p|m', providers: [{ id: 'p', protocol: 'openai', baseUrl: base, apiKey: 'k', models: ['m'], at: Date.now() }] } })
  }, [VAULT, base])
  p = await ctx.newPage()
  await p.goto(`${base}/`)
  await p.waitForTimeout(500)
  await sw.evaluate(async (u) => { const [t] = (await chrome.tabs.query({})).filter((x) => x.url?.startsWith(u)); chrome.action.onClicked.dispatch(t) }, base)
  await until('填写窗口', () => (w = p.frames().find((f) => f.url().includes('widget.html') && !f.isDetached())))
  await w.getByRole('button', { name: '填写', exact: true }).click()
  await w.getByRole('heading', { name: /^已填/ }).waitFor()
  await until('填完', async () => !(await w.locator('.spin').count()))
  const val = (id) => p.locator(`#${id}`).inputValue()
  assert.deepEqual([await val('org'), await val('loc'), await val('pos')], Object.values(WORDS))
  assert.ok(batch >= 1)
  step('一起译的断掉了，一项一项都译好填上')
  const duty = await val('res')
  assert.equal(duty.split('\n').length, 12, duty)
  assert.ok(duty.split(/\s+/).length > 100)
  await w.getByRole('tab', { name: /待确认/ }).click()
  await w.locator('.asked', { hasText: 'Responsibility' }).getByText(/共 \d+ 个单词，网页限 100 个单词/).waitFor()
  assert.ok(!calls.some((c) => c.system.includes('精简')))
  step('超过网页写的字数也译得完整，写明超了多少')

  await p.waitForTimeout(500)
  if (shots) await p.screenshot({ path: `${shots}/t-ask.png` })
  const pol = w.locator('.asked', { hasText: 'Political Affiliation' })
  const box = async (l) => { const b = await l.boundingBox(); return b }
  const [name, value, yes, edit, all] = [await box(pol.locator('.where')), await box(pol.locator('.clamp')), await box(pol.getByRole('button', { name: /^接受/ })), await box(pol.getByRole('button', { name: /^修改/ })), await box(pol)]
  const mid = (b) => b.y + Math.min(b.height, 22) / 2
  for (const b of [value, yes, edit]) assert.ok(Math.abs(mid(b) - mid(name)) < 8, JSON.stringify([name, value, yes, edit]))
  assert.ok(all.height < 64, `一项太高：${all.height}`)
  step('待确认：名称、内容、按钮在同一行')

  const card = w.locator('.choice', { hasText: 'In project 0' })
  await card.scrollIntoViewIfNeeded()
  await p.waitForTimeout(300)
  await card.hover()
  const pop = w.locator('.src-pop')
  await pop.getByText('This is the end.').waitFor()
  const b = await box(pop)
  const win = await w.evaluate(() => [innerWidth, innerHeight])
  const frame = await (await w.frameElement()).boundingBox()
  assert.ok(b.x >= frame.x && b.x + b.width <= frame.x + win[0] + 1 && b.y >= frame.y && b.y + b.height <= frame.y + win[1] + 1, JSON.stringify([b, frame, win]))
  if (shots) await p.screenshot({ path: `${shots}/t-full.png` })
  // 移到全文上可以往下滚，不会消失
  await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 6 })
  await p.mouse.wheel(0, 4000)
  await p.waitForTimeout(500)
  assert.ok(await pop.locator('.all').evaluate((e) => e.scrollHeight <= e.clientHeight + 1 || e.scrollTop > 0))
  if (shots) await p.screenshot({ path: `${shots}/t-end.png` })
  await p.mouse.move(3, 3)
  await pop.waitFor({ state: 'detached' })
  await w.locator('.choice', { hasText: 'Not Applicable' }).hover()
  await p.waitForTimeout(600)
  assert.equal(await pop.count(), 0, '本来就看得全的不弹')
  step('写得长的草稿，移上去看到全文，可以滚动')
  await card.click()
  await until('填进去', async () => (await val('rp')) === DRAFT)
  step('点一下就用这个草稿')

  // 刚才点过「添加教育经历」，又去了个人信息页
  self = true
  await p.goto(`${base}/self`)
  await sw.evaluate(async (u) => { const [t] = (await chrome.tabs.query({})).filter((x) => x.url?.startsWith(u)); await chrome.storage.session.set({ [`queue:${t.id}`]: { vaultId: 'v1', host: new URL(u).host, type: 'education', now: 'e', left: [], load: 1, old: [], at: Date.now() } }); chrome.action.onClicked.dispatch(t) }, base)
  w = undefined
  await until('填写窗口', () => (w = p.frames().find((f) => f.url().includes('widget.html') && !f.isDetached())))
  await w.getByRole('button', { name: '填写', exact: true }).click()
  await w.getByRole('heading', { name: /^已填/ }).waitFor()
  await until('填完', async () => !(await w.locator('.spin').count()))
  await p.waitForTimeout(300)
  if (shots) await p.screenshot({ path: `${shots}/t-self.png` })
  assert.deepEqual([await val('sur'), await val('giv'), await val('zh'), await val('dob'), await val('adr')], ['Lin', 'Shili', '林示例', '2001-02-03', '示例市学院路100号3栋'])
  assert.ok(!/教育经历|学校地址|入学时间/.test(await w.locator('body').innerText()))
  step('个人信息页不会当成一段教育经历')
  console.log('全部通过')
} catch (e) { if (shots) await p?.screenshot({ path: `${shots}/t-fail.png` }).catch(() => {}); throw e } finally { await ctx.close(); server.close() }
