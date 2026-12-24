// 端到端：没有表单、只有「+ Add」的列表页（每条另开一页），英文表单自动翻译并请用户确认，
// 「修改」跳到输入框，手填的变绿、存到对应的那一段，多份证件各填各的。不需要先跑别的。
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

const page = (title, body) => `<!doctype html><meta charset="utf-8"><title>${title}</title><style>body{font:14px sans-serif;max-width:760px;margin:24px}p{display:grid;grid-template-columns:200px 320px;margin:12px 0}</style>${body}`
const saved = []
const row = (id, label) => `<p><label for="${id}">${label}</label><input id="${id}" name="${id}"></p>`
const LIST = () => page('Application', `<h1>Work Experience</h1><p style="display:block">List your employment, most recent first.</p><table>${saved.map((x) => `<tr><td>${x}</td><td><a href="#">Edit</a> <a href="#">Delete</a></td></tr>`).join('')}</table><a role="button" href="/new" style="display:inline-block;padding:8px 14px;border:1px solid #888">+ Add</a> <button>Previous</button> <button>Next</button>`)
const FORM = page('Application', `<h1>Work Experience</h1><form action="/save">${row('org', 'Name of Organisation')}${row('role', 'Position')}${row('loc', 'Location')}${row('d1', 'Start Date')}<button>Save</button></form>`)
const PAPERS = page('Particulars', `<h1>Personal Particulars</h1>${row('px', 'Passport Expiry Date')}${row('ix', 'ID Card Expiry Date')}${row('ex', 'Expiry Date')}${row('nick', 'Preferred Nickname')}`)
const MISC = page('Step 3', `<h1>Section C</h1><p style="display:block">Please provide the details of everything you have carried out in the laboratory of your institution. You may add several entries.</p><a href="#" id="plus">+ Add</a>`)
const sel = (id, label, xs) => `<p><label for="${id}">${label}</label><select id="${id}"><option value="">Please select</option>${xs.map((x) => `<option>${x}</option>`).join('')}</select></p>`
const PUB = page('Application', `<h2>Add List of Publications(Optional)</h2>${sel('pt', '* Publication Type：', ['Journal publications', 'Conference papers'])}${row('au', '* Author(s) (in exact order as shown in the publication)：')}${row('ti', '* Title of Publication：')}${row('ve', '* Name of Journal/Conference/Publisher：')}${sel('st', '* Publication Status：', ['Published', 'Submitted'])}${row('da', 'Date of Publication：')}${row('idn', 'Identifier of Publication：')}${row('url', 'Publication URL：')}`)
const BLIND = page('Application', '<h1>Work Experience</h1><p style="display:block">2 records saved.</p><a role="button" href="/new" style="display:inline-block;padding:8px 14px;border:1px solid #888">+ Add</a>')
const PROJ = page('Application', `<h2>Research Projects</h2>${row('ti', 'Title')}${row('au', 'Authors')}${row('ve', 'Journal')}${row('im', 'Impact Factor')}${row('vo', 'Volume')}`)
const WORDS = { 云帆数据: 'Yunfan Data', 海星科技: 'Haixing Technology', 后端工程师: 'Backend Engineer', 测试工程师: 'Test Engineer' }
let submits = 0
const pubs = []
const server = createServer(async (req, res) => {
  let b = ''
  for await (const x of req) b += x
  const u = new URL(req.url, 'http://x')
  if (u.pathname.endsWith('/chat/completions')) {
    const [{ content: sys }, { content: user }] = JSON.parse(b).messages
    const out = sys.includes('翻译成指定的语言') ? { a: Object.fromEntries([...user.matchAll(/^(\d+)\|.*\|"(.*)"$/gm)].map((m) => [m[1], WORDS[m[2]] ?? ''])) } : user.includes('添加按钮：') ? { summary: '填写在实验室做过的课题', match: [], gap: [], advice: [], add: { 1: 'research' } } : user.includes('Publication Status') && user.includes('资料：') ? (pubs.push(user), { a: Object.fromEntries([...user.matchAll(/^(\d+)\|(.+?)\|/gm)].flatMap(([, n, l]) => /Type/.test(l) ? [[n, ['Journal publications', '@publication.1.venue']]] : /Status/.test(l) ? [[n, ['Published', '@publication.1.date']]] : /Identifier/.test(l) ? [[n, '@publication.2.title']] : [])), q: {} }) : { a: {}, q: {} }
    res.writeHead(200, { 'content-type': 'application/json' })
    return res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(out) } }], usage: {} }))
  }
  if (u.pathname === '/save') { submits++; saved.push(u.searchParams.get('org')); res.writeHead(302, { location: '/list' }); return res.end() }
  res.writeHead(200, { 'content-type': 'text/html;charset=utf-8' })
  res.end(u.pathname === '/new' ? FORM : u.pathname === '/blind' ? BLIND : u.pathname === '/proj' ? PROJ : u.pathname === '/pub' ? PUB : u.pathname === '/misc' ? MISC : u.pathname === '/papers' ? PAPERS : LIST())
})
await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
const base = `http://127.0.0.1:${server.address().port}`
const until = async (what, fn) => { for (let i = 0; i < 100; i++) { if (await fn()) return; await new Promise((ok) => setTimeout(ok, 100)) } throw new Error(`等不到：${what}`) }
const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'zt-')), { channel: 'chromium', headless: true, viewport: null, args: ['--window-size=1360,900', ...(shots ? ['--force-device-scale-factor=2'] : []), `--disable-extensions-except=${dist}`, `--load-extension=${dist}`] })
ctx.setDefaultTimeout(9000)
const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'))
const ext = `chrome-extension://${new URL(sw.url()).host}`
const g = (id, type, fields) => ({ id, type, fields, from: [{ kind: 'doc', id: 'f1', name: '简历.pdf', at: 1 }] })
const VAULT = { id: 'v1', name: '晓雨', kind: 'person', createdAt: 1, updatedAt: 1, groups: [
  g('b', 'basic', { name: '张晓雨', phone: '13800001234', address: '上海市杨浦区邯郸路 1 号', province: '上海', 考试类型: 'Others', idNumber: '110101200101010011' }),
  g('d', 'document', { title: '护照', number: 'E12345678', expiryDate: '2031-07-08' }),
  g('d2', 'document', { title: '居民身份证', expiryDate: '2040-05-06' }),
  g('w1', 'work', { organization: '云帆数据', role: '后端工程师', startDate: '2024-06' }),
  g('w2', 'work', { organization: '海星科技', role: '测试工程师', startDate: '2023-06' }),
  g('r1', 'research', { title: '向量化执行的代价模型', role: '第一作者' }),
  g('p1', 'publication', { title: 'Paper A on wheat', authors: 'Zhang, X., Li, W.', venue: 'Example Chemistry: X, 41, 104943', date: '2027' }),
  g('p2', 'publication', { title: 'Paper B on oysters', authors: 'Li, W., Zhang, X.', venue: 'Journal of Example Analysis, 149, 108837', date: '2026' }),
  g('p3', 'publication', { title: 'Paper C on coffee', authors: 'Li, W., Hao, G.', venue: 'Example Research, 26, 102689', date: '2026' }),
  g('x1', 'exam', { title: '雅思', score: '7.5', date: '2024-05' }),
  g('x2', 'exam', { title: '雅思', score: '6.5', date: '2023-05' }),
] }
VAULT.groups[0].src = { 考试类型: { kind: 'page', name: 'x.com', at: 1 } }
let p, w
const frame = async () => { await until('填写窗口', () => (w = p.frames().find((f) => f.url().includes('widget.html') && !f.isDetached()))); return w }
const pill = async () => { await p.waitForTimeout(900); const s = await p.evaluate(() => [innerWidth, innerHeight]); await p.mouse.click(s[0] - 90, s[1] - 42); return frame() }
const val = (s) => p.locator(s).inputValue()
const outline = (s) => p.locator(s).evaluate((e) => e.style.outline)
const vault = (m) => m.evaluate(async () => { const db = await new Promise((ok) => { const r = indexedDB.open('zhitian'); r.onsuccess = () => ok(r.result) }); const v = await new Promise((ok) => { const r = db.transaction('vaults').objectStore('vaults').get('v1'); r.onsuccess = () => ok(r.result) }); db.close(); return v })
try {
  const m = await ctx.newPage()
  await m.goto(`${ext}/manage.html`)
  await m.getByLabel('添加资料').waitFor()
  await m.evaluate(async ([v, base]) => {
    const db = await new Promise((ok) => { const r = indexedDB.open('zhitian'); r.onsuccess = () => ok(r.result) })
    const t = db.transaction(['vaults'], 'readwrite')
    t.objectStore('vaults').clear(); t.objectStore('vaults').put(v)
    await new Promise((ok) => { t.oncomplete = ok }); db.close()
    await chrome.storage.local.set({ activeVault: 'v1', models: { active: 'p|m', providers: [{ id: 'p', protocol: 'openai', baseUrl: base, apiKey: 'k', models: ['m'], at: Date.now() }] } })
  }, [VAULT, base])
  await m.reload()
  await m.locator('.entry', { hasText: '居民身份证' }).filter({ hasText: '号码 110101200101010011' }).waitFor()
  await m.getByText('「考试类型：Others」').waitFor()
  assert.equal(await m.getByText('未命名').count(), 0)
  if (shots) await m.screenshot({ path: `${shots}/a-manage.png` })
  step('资料页：证件、考试一条一条分开；证件号归到证件；没说清的先问')

  p = await ctx.newPage()
  await p.goto(`${base}/list`)
  await pill()
  const pick = (t) => w.locator('.addto label', { hasText: t })
  await pick('云帆数据').waitFor()
  assert.equal(await w.locator('.addto label').count(), 2)
  if (shots) await p.screenshot({ path: `${shots}/a-list.png` })
  await w.getByRole('button', { name: '添加并填写 2 条' }).click()
  await p.waitForURL(/new/)
  await frame()
  await until('第一段', async () => (await val('#org')) === 'Yunfan Data' && (await val('#role')) === 'Backend Engineer')
  await w.getByRole('heading', { name: /^已填/ }).waitFor()
  assert.match(await val('#d1'), /2024/)
  await w.locator('.pickone', { hasText: 'Position' }).getByText('由「后端工程师」翻译').waitFor()
  assert.match(await outline('#role'), /dashed/)
  await w.locator('.fn', { hasText: '职位' }).locator('small', { hasText: 'Position' }).waitFor()
  await p.waitForTimeout(400)
  if (shots) await p.screenshot({ path: `${shots}/a-form.png` })
  step('只有「+ Add」的页面：选好加哪几条，自己点开、跳到新页面接着填；中文内容译成英文后请用户确认')

  await w.getByRole('button', { name: '修改职位' }).or(w.getByRole('button', { name: /^修改.*Position/ })).first().click()
  await until('光标到输入框', () => p.evaluate(() => document.activeElement?.id === 'role'))
  await p.keyboard.type('Software Engineer')
  await until('改完变绿', async () => /solid/.test(await outline('#role')))
  await until('不再待确认', async () => (await w.locator('.pickone', { hasText: 'Position' }).count()) === 0)
  await w.locator('.learn-list b', { hasText: 'Software Engineer' }).waitFor()
  await p.locator('#loc').pressSequentially('Shanghai')
  await until('手填的变绿', async () => /solid/.test(await outline('#loc')))
  await w.locator('.learn-list b', { hasText: 'Shanghai' }).waitFor()
  await w.locator('.learn-to').getByText(/云帆数据/).waitFor()
  if (shots) await p.screenshot({ path: `${shots}/a-learn.png` })
  await w.getByRole('button', { name: /^存(进资料| \d)/ }).click()
  await w.getByText(/^已存进「/).waitFor()
  const v = await vault(m)
  const w1 = v.groups.find((x) => x.id === 'w1')
  assert.ok([w1.fields.city, w1.alt?.city].includes('Shanghai'), JSON.stringify(w1))
  assert.equal(v.groups.find((x) => x.type === 'basic').fields.city, undefined)
  step('「修改」：跳到输入框直接改，改完变绿，存到这一段工作经历里，不混进基本信息')

  assert.equal(submits, 0)
  await p.getByRole('button', { name: 'Save' }).click()
  await p.waitForURL(/new/, { timeout: 15000 })
  await frame()
  await until('第二段', async () => (await val('#org')) === 'Haixing Technology')
  await w.getByRole('heading', { name: /^已填/ }).waitFor()
  await p.getByRole('button', { name: 'Save' }).click()
  await p.waitForURL(/list/)
  await frame()
  await until('两条都标着已有', async () => (await w.locator('.addto label', { hasText: '页面上已有' }).count()) === 2)
  assert.equal(await w.getByRole('button', { name: '添加并填写', exact: true }).isDisabled(), true)
  assert.equal(submits, 2)
  step('用户保存后自动接着加下一条；加完就停，不重复添加，不替用户按保存')

  // 列表里看不出加过哪几条，也不再默认勾上刚填过的
  await p.goto(`${base}/blind`)
  await pill()
  await until('两条都写着填过了', async () => (await w.locator('.addto label', { hasText: '填过了' }).count()) === 2)
  assert.equal(await w.locator('.addto input:checked').count(), 0)
  await w.locator('.addto label', { hasText: '海星科技' }).click()
  await w.getByRole('button', { name: '添加并填写 1 条' }).waitFor()
  step('填过一段就少勾一段，要重填可以自己勾上')

  await p.goto(`${base}/papers`)
  await pill()
  await w.getByRole('button', { name: '填写', exact: true }).click()
  await w.getByRole('heading', { name: /^已填/ }).waitFor()
  assert.deepEqual([await val('#px'), await val('#ix'), await val('#ex')], ['2031-07-08', '2040-05-06', ''])
  assert.equal(await w.locator('.pickone', { hasText: 'Expiry Date' }).locator('.choice').count(), 2)
  assert.match(await outline('#ex'), /dashed/)
  assert.match(await outline('#nick'), /solid/)
  if (shots) await p.screenshot({ path: `${shots}/a-papers.png` })
  await w.locator('.choice', { hasText: '护照' }).click()
  await until('选中的填进页面', async () => (await val('#ex')) === '2031-07-08')
  await until('填好就是绿的', async () => /solid/.test(await outline('#ex')))
  step('多份证件：写明是哪份的各填各的，没写明的给选项')
  // 手动打开的论文表单：先问填哪一篇，整张表只用这一篇
  await p.goto(`${base}/pub`)
  await pill()
  await w.getByRole('button', { name: '填写', exact: true }).click()
  await w.getByRole('heading', { name: '填哪一条' }).waitFor()
  assert.equal(await w.locator('.which label').count(), 3)
  assert.equal(await val('#ti'), '', '没选之前不填')
  await p.waitForTimeout(350)
  if (shots) await p.screenshot({ path: `${shots}/a-which.png` })
  const paper = () => Promise.all(['#au', '#ti', '#ve', '#da'].map(val))
  await w.locator('.which label', { hasText: 'Paper B' }).click()
  await w.getByRole('heading', { name: /^已填/ }).waitFor()
  assert.deepEqual(await paper(), ['Li, W., Zhang, X.', 'Paper B on oysters', 'Journal of Example Analysis', '2026'])
  assert.equal(await val('#idn'), '', '不拿别的论文的内容')
  assert.ok(pubs.length && pubs.every((x) => x.includes('Paper B') && !x.includes('Paper A') && !x.includes('Paper C')), '只把选中的一篇发给模型')
  assert.equal(await val('#pt'), 'Journal publications')
  if (shots) { await p.waitForTimeout(300); await p.screenshot({ path: `${shots}/a-pub.png` }) }
  await w.getByRole('button', { name: '换一条' }).click()
  await w.locator('.which label', { hasText: 'Paper A' }).click()
  await until('整张换成另一篇', async () => (await paper()).join('|') === 'Zhang, X., Li, W.|Paper A on wheat|Example Chemistry: X|2027')
  step('论文表单：先问填哪一篇，整张表只用这一篇，期刊名不带卷号页码，可以整张换掉')
  // 区块叫「科研项目」，填的是论文：补填的存回这一篇
  await p.goto(`${base}/proj`)
  await pill()
  await w.getByRole('button', { name: '填写', exact: true }).click()
  await w.locator('.which label', { hasText: 'Paper C' }).click()
  await w.getByRole('heading', { name: /^已填/ }).waitFor()
  assert.equal(await val('#ti'), 'Paper C on coffee')
  await p.locator('#im').pressSequentially('9.9')
  await p.locator('#vo').pressSequentially('26')
  await p.locator('#ti').click()
  await w.getByRole('button', { name: /你补填了 2 项/ }).click()
  await w.locator('.learn-to').getByText('Paper C on coffee').waitFor()
  assert.equal(await w.locator('.learn-to').count(), 1)
  await w.getByRole('button', { name: '存进资料' }).click()
  await w.getByText(/^已存进「Paper C on coffee/).waitFor()
  const v3 = await vault(m)
  assert.ok(Object.values(v3.groups.find((x) => x.id === 'p3').fields).includes('9.9'))
  assert.equal(v3.groups.filter((x) => ['publication', 'project', 'research'].includes(x.type)).length, 4, '不另起一条')
  step('标题写着项目、填的是论文：补填的存回这一篇论文')
  // 看不出要加什么的页面，分析后知道
  await p.goto(`${base}/misc`)
  await p.waitForTimeout(700)
  await sw.evaluate(async (u) => { const [t] = (await chrome.tabs.query({})).filter((x) => x.url?.startsWith(u)); chrome.action.onClicked.dispatch(t) }, `${base}/misc`)
  await frame()
  await w.getByText('选一类').waitFor()
  await w.getByRole('button', { name: '分析这个页面' }).click()
  await w.getByText('填写在实验室做过的课题').waitFor()
  await w.locator('.addto label', { hasText: '向量化执行的代价模型' }).waitFor()
  await w.getByRole('button', { name: '添加并填写 1 条' }).waitFor()
  if (shots) { await p.emulateMedia({ colorScheme: 'dark' }); await p.waitForTimeout(300); await p.screenshot({ path: `${shots}/a-read.png` }) }
  step('看不出要加什么的页面：分析后选好类别和要加的条目')
  console.log('全部通过')
} catch (e) {
  console.error(e)
  if (w) console.error('填写窗口：', await w.locator('body').innerText().catch(() => ''))
  console.error(JSON.stringify((await vault(ctx.pages().find((x) => x.url().includes('manage'))).catch(() => null))?.draft))
  if (p) { console.error('网页：', p.url(), await p.evaluate(() => [...document.querySelectorAll('input')].map((x) => `${x.id}=${x.value}`).join(' ')).catch(() => '')); if (shots) await p.screenshot({ path: `${shots}/a-error.png` }) }
  process.exitCode = 1
} finally { await ctx.close(); server.close() }
