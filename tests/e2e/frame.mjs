// 端到端：表单在内嵌框架里、换一步框架就换一页的网站（上一页的结果不能带过来，工作经历不填教育经历，选了哪场考试就只有那一场）；
// 要点开才显示的栏目，分析和整理前先读全。不需要先跑别的。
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
const lookups = []
/** 模型一次最多装多少，0 是不限 */
let tiny = 0
let over = 0

const css = '<!doctype html><meta charset="utf-8"><style>body{font:14px sans-serif;margin:20px}p{display:grid;grid-template-columns:220px 320px;margin:10px 0}</style>'
const row = (id, label, ph = '') => `<p><label for="${id}">* ${label}：</label><input id="${id}" name="${id}" placeholder="${ph}"></p>`
const sel = (id, label, xs) => `<p><label for="${id}">* ${label}：</label><select id="${id}"><option value="">Choose</option>${xs.map((x) => `<option>${x}</option>`).join('')}</select></p>`
const HOST = `${css}<title>Application</title><h1>Application</h1><iframe name="f" src="/lang" style="width:900px;height:640px"></iframe>`
const LANG = `${css}<h2>English Language Proficiency</h2>${row('d', 'Test Date', 'YYYY-MM-DD')}${row('ts', 'Total Score')}${row('rd', 'Reading')}${row('li', 'Listening')}${row('rc', 'Candidate reference')}`
const WORK = `${css}<h2>Add Working Experience(Optional)</h2>${row('a', 'Participation Period (From)', 'YYYY-MM')}${row('b', 'Participation Period (To)', 'YYYY-MM')}${row('org', 'Name of Organization')}${row('loc', 'Location')}${row('pos', 'Position')}${sel('pt', 'Position Type', ['Full-time job', 'Part-time job', 'Internship'])}<p><label for="up">* Supporting Document(s)：</label><input type="file" id="up"></p>`
const EDU = `${css}<h2>Academic Qualifications</h2><p style="display:block">Please add all your academic qualifications.</p><a role="button" id="plus" href="#" onclick="document.getElementById('dlg').hidden=false;return false">+ Add</a><div id="dlg" role="dialog" hidden style="position:fixed;inset:60px;background:#fff;border:1px solid"><h3>Academic Qualifications</h3>${row('s', 'Name of Institution')}${row('dg', 'Degree')}</div>`
const FOLD = `${css}<style>.bd{display:none}.on .bd{display:block}.hd{cursor:pointer;padding:12px;border:1px solid #275}</style><title>Accounting</title>
<div class="m-modal" style="display:none"><h3>Subscribe</h3><div>隐藏的弹窗不该读</div></div>
<div class="g"><h1>Accounting and Business Management</h1>
${[['STUDY MODE', 'Normal Period (Full-Time) - PhD Degree: 48 months'], ['TUITION FEE', 'RMB 60,000 per year'], ['ADMISSION REQUIREMENTS', 'IELTS 6.5 or above; a master degree is preferred']].map(([h, t], i) => `<div class="item ${i ? '' : 'on'}"><div class="hd">${h}</div><div class="bd"><p style="display:block">${t}</p></div></div>`).join('')}
<h3><button aria-expanded="false" aria-controls="lz" id="lb">HOW TO APPLY</button></h3><div id="lz" hidden></div>
<div role="tablist"><button role="tab" aria-selected="true">Contact</button><button role="tab" aria-selected="false">Supervisors</button></div><div role="tabpanel">gs@example.edu</div><div role="tabpanel" hidden>Prof. Example Li, corporate finance</div></div>
<script>document.querySelectorAll('.hd').forEach((h)=>h.onclick=()=>{document.querySelectorAll('.item').forEach((x)=>x.classList.toggle('on',x===h.parentNode))})
lb.onclick=()=>{const on=lb.getAttribute('aria-expanded')==='true';lb.setAttribute('aria-expanded',String(!on));lz.hidden=on;if(!on&&!lz.textContent)setTimeout(()=>{lz.innerHTML='<p style="display:block">Submit the online form before 31 March</p>'},300)}</script>`

const NEWS = `${css}<title>新款手机发布</title><article><h1>新款手机发布</h1><p style="display:block">${'某公司今天发布新款手机，售价 4999 元，11 月 5 日开卖，电池容量 6000 毫安时。'.repeat(3)}</p></article>`
const LONG = `${css}<title>很长的介绍</title><main>${Array.from({ length: 40 }, (_, i) => `<h2>第 ${i} 节</h2><p style="display:block">要点${i}：第 ${i} 项要求</p><p style="display:block">${'这一段是普通的介绍文字，没有要紧的内容。'.repeat(14)}</p>`).join('')}</main>`
const reply = (system, user) => {
  if (system.includes('翻译成指定的语言')) return { a: Object.fromEntries([...user.matchAll(/^(\d+)\|.*\|"(.*)"$/gm)].map((x) => [x[1], { 星桥示例科技: 'Xingqiao Example Tech', 后端工程师: 'Backend Engineer' }[x[2]] ?? ''])) }
  if (system.includes('网页很长，分几部分读')) return { text: (user.match(/要点\d+：[^\n]*/g) ?? []).join('\n') }
  if (system.includes('整理成一篇便于以后查阅的笔记')) return { title: 'T', markdown: (user.match(/要点\d+：[^\n]*/g) ?? []).join('\n') }
  if (system.includes('读一个网页，说清楚')) return /新款手机/.test(user) ? { about: 'read', summary: '一家公司发布了新款手机', points: ['售价 4999 元，11 月 5 日开卖', '电池容量 6000 毫安时'] } : { about: 'apply', summary: '博士项目', points: ['学制 48 个月'] }
  if (system.includes('联网搜索的词')) return { q: ['新款手机 评测'] }
  if (system.includes('根据搜到的网页')) return { a: [['实测续航 12 小时', 1], ['比上一代多 2 小时', 1], ['重 188 克', 1]] }
  if (system.includes('对照个人资料分析')) return { summary: '博士项目介绍', match: ['有工作经历'], gap: [], advice: [] }
  if (!system.includes('网页表单')) return {}
  // 故意乱答：拿别的考试、教育经历来凑
  const q = {}
  const a = {}
  for (const [, n, label] of user.matchAll(/^(\d+)\|([^|\n]*)/gm)) {
    if (/reference/.test(label)) q[n] = ['7.0 (IELTS 2024-04-13)', '25 (TOEFL iBT 2025-01-18)']
    if (/Location/.test(label)) a[n] = ['Shanghai', '@education.0.city']
    if (/Position Type/.test(label)) q[n] = ['Full-time job']
  }
  return { a, q }
}
const server = createServer(async (req, res) => {
  let b = ''
  for await (const x of req) b += x
  if (req.url.endsWith('/chat/completions')) {
    const { messages: [{ content: system }, { content: user }], max_tokens = 0 } = JSON.parse(b)
    if (tiny && (system.length + user.length) * 0.6 + max_tokens > tiny) { over++; res.writeHead(400, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: { message: `This model's maximum context length is ${tiny} tokens. However, you requested ${max_tokens} output tokens (max_tokens).` } })) }
    calls.push({ system, user })
    res.writeHead(200, { 'content-type': 'application/json' })
    return res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(reply(system, user)) } }], usage: {} }))
  }
  res.writeHead(200, { 'content-type': 'text/html;charset=utf-8' })
  res.end({ '/lang': LANG, '/work': WORK, '/edu': EDU, '/fold': FOLD, '/long': LONG, '/news': NEWS, '/review': `<title>手机评测</title><p>${'这是一篇评测。'.repeat(60)}</p><p>新款手机实测续航 12 小时</p>` }[req.url] ?? HOST)
})
await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
const base = `http://127.0.0.1:${server.address().port}`
const until = async (what, fn) => { for (let i = 0; i < 100; i++) { if (await fn()) return; await new Promise((ok) => setTimeout(ok, 100)) } throw new Error(`等不到：${what}`) }
const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'zt-')), { channel: 'chromium', headless: true, viewport: null, args: ['--window-size=1360,900', ...(shots ? ['--force-device-scale-factor=2'] : []), `--disable-extensions-except=${dist}`, `--load-extension=${dist}`] })
const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'))
ctx.setDefaultTimeout(9000)
const cv = [{ kind: 'doc', id: 'f1', name: '简历.pdf', at: 1735000000000 }]
const VAULT = { id: 'v1', name: '林示例', kind: 'person', createdAt: 1, updatedAt: 1, groups: [
  { id: 'b', type: 'basic', fields: { name: '林示例' }, from: cv },
  { id: 'e', type: 'education', fields: { school: '复旦大学', degree: '硕士', city: '上海', startDate: '2023-09', endDate: '2026-06' }, alt: { school: 'Fudan University', degree: 'Master', city: 'Shanghai' }, from: cv },
  { id: 'e2', type: 'education', fields: { school: '浙江大学', degree: '本科' }, alt: { school: 'Zhejiang University' }, from: cv },
  { id: 'w', type: 'work', fields: { organization: '星桥示例科技', role: '后端工程师', startDate: '2022-01', endDate: '2023-06' }, from: cv },
  { id: 'x1', type: 'exam', fields: { title: '雅思 IELTS', score: '7.0', date: '2024-04-13' }, from: cv },
  { id: 'x2', type: 'exam', fields: { title: '雅思 IELTS', score: '6.5', reading: '6.0', date: '2023-04-15' }, from: cv },
  { id: 'x3', type: 'exam', fields: { title: '托福 TOEFL iBT', score: '104', listening: '25', date: '2025-01-18' }, from: cv },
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
    // 很早的版本把工作经历里的公司名记成了本人的一项，那一项后来没了
    const by = (k) => ({ ref: `basic.工作经历${k}`, at: 1, by: 'user' })
    await chrome.storage.local.set({ 'memory:v1': { [new URL(base).host]: { 'nameoforganization|work|text': by('Name of Organization') } }, activeVault: 'v1', models: { active: 'p|m', providers: [{ id: 'p', protocol: 'openai', baseUrl: base, apiKey: 'k', models: ['m'], at: Date.now() }] } })
  }, [VAULT, base])
  p = await ctx.newPage()
  const open = async (path) => {
    await p.goto(base + path)
    await p.waitForTimeout(800)
    await sw.evaluate(async (u) => { const [t] = (await chrome.tabs.query({})).filter((x) => x.url?.startsWith(u)); chrome.action.onClicked.dispatch(t) }, base + path)
    await until('填写窗口', () => (w = p.frames().find((f) => f.url().includes('widget.html') && !f.isDetached())))
  }
  const inner = () => p.frames().find((f) => f.name() === 'f')
  const val = (s) => inner().locator(s).inputValue()
  const idle = () => until('填完', async () => !(await w.locator('.spin').count()))
  await open('/')
  await w.getByRole('button', { name: '填写', exact: true }).click()
  await w.locator('.which label', { hasText: '6.5' }).click()
  await w.getByRole('heading', { name: /^已填/ }).waitFor()
  await idle()
  assert.deepEqual([await val('#d'), await val('#ts'), await val('#rd'), await val('#li')], ['2023-04-15', '6.5', '6.0', ''])
  const asked = calls.filter((c) => c.system.includes('网页表单')).at(-1).user
  assert.ok(!/TOEFL|2024-04-13/.test(asked.split('资料：')[1]), asked)
  assert.equal(await w.getByText(/TOEFL|IELTS 2024/).count(), 0)
  await w.getByText('填的是「雅思 IELTS · 6.5」').waitFor()
  step('选了填哪一场考试，别的考试不给模型看，也不出现在选项里')

  await w.getByRole('tab', { name: /已填好/ }).click()
  await w.locator('.res-list .one', { hasText: '6.5' }).hover()
  await w.locator('.src-pop', { hasText: '简历.pdf' }).waitFor()
  if (shots) await p.screenshot({ path: `${shots}/fr-src.png` })
  await p.mouse.move(5, 5)
  step('已填好的，鼠标移上去能看到来自哪份文件')

  // 框架换一页，外面的网址不变
  await inner().goto(`${base}/edu`)
  await w.getByRole('button', { name: /添加并填写/ }).click()
  await until('教育经历', async () => (await val('#s')) !== '')
  await idle()
  await w.getByText(/保存这一段教育经历后/).waitFor()
  await inner().goto(`${base}/work`)
  await w.getByRole('heading', { name: /项可填/ }).waitFor()
  assert.equal(await w.getByText(/填的是|IELTS|TOEFL|保存这一段/).count(), 0)
  await w.getByRole('button', { name: '填写', exact: true }).click()
  await w.getByRole('heading', { name: /^已填/ }).waitFor()
  await idle()
  assert.deepEqual([await val('#a'), await val('#b'), await val('#org'), await val('#pos'), await val('#loc')], ['2022-01', '2023-06', 'Xingqiao Example Tech', 'Backend Engineer', ''])
  assert.equal(await w.getByText(/Fudan|教育经历|IELTS|TOEFL/).count(), 0)
  step('框架里换了一步：上一页的结果不带过来；工作经历只用工作经历填')

  await w.getByRole('tab', { name: /文件上传/ }).click()
  await w.getByRole('button', { name: '选择文件' }).click()
  await w.getByRole('heading', { name: /^选文件/ }).waitFor()
  // 正在选文件时换了一页
  await inner().goto(`${base}/lang`)
  await w.getByRole('heading', { name: /项可填/ }).waitFor()
  assert.equal(await w.getByText(/Position|选文件/).count(), 0)
  await inner().goto(`${base}/work`)
  await inner().getByRole('button', { name: '从这里选择' }).click().catch(() => {})
  await w.getByRole('heading', { name: /^选文件|项可填/ }).waitFor()
  await inner().goto(`${base}/lang`)
  await until('认出换了页', async () => (await w.locator('.res-list').innerText().catch(() => '')).includes('Listening'))
  await inner().goto(`${base}/work`)
  await until('回到工作经历', async () => (await w.locator('.res-list').innerText().catch(() => '')).includes('Organization'))
  await w.getByRole('button', { name: '填写', exact: true }).click()
  await w.getByRole('heading', { name: /^已填/ }).waitFor()
  await idle()
  assert.equal(await val('#org'), 'Xingqiao Example Tech')
  step('选文件时网页换了一步，窗口马上回到眼前这一页')
  await inner().locator('#loc').pressSequentially('Hangzhou')
  await inner().locator('#pt').selectOption('Part-time job')
  await w.getByRole('button', { name: /你补填了/ }).click()
  await w.locator('.learn-row', { hasText: 'Hangzhou' }).waitFor()
  await p.waitForTimeout(500)
  if (shots) await p.screenshot({ path: `${shots}/fr-learn.png` })
  const n = await w.locator('.learn-row').count()
  await w.locator('.learn-row', { hasText: 'Hangzhou' }).getByRole('button', { name: /^不存/ }).click()
  await until('叉掉一项', async () => (await w.locator('.learn-row').count()) === n - 1)
  if (n > 1) await w.getByRole('button', { name: '都不存' }).click()
  await until('都叉掉', async () => (await w.locator('.learn').count()) === 0)
  await p.waitForTimeout(2500)
  assert.equal(await w.locator('.learn').count(), 0)
  assert.equal(await val('#loc'), 'Hangzhou')
  step('不想存的能叉掉，叉掉就不再出现，网页上填的不动')

  await open('/fold')
  await w.getByRole('button', { name: '分析这个页面' }).click()
  await w.getByText('博士项目介绍').waitFor({ timeout: 20000 })
  const read = calls.find((c) => c.system.includes('对照个人资料分析')).user.split('\n资料：')[0]
  for (const x of ['STUDY MODE', '48 months', 'RMB 60,000', 'IELTS 6.5 or above', 'HOW TO APPLY', 'before 31 March', 'Prof. Example Li']) assert.ok(read.includes(x), `没读到 ${x}\n${read}`)
  assert.ok(!read.includes('隐藏的弹窗'), read)
  assert.ok(read.indexOf('HOW TO APPLY') < read.indexOf('before 31 March') && read.indexOf('before 31 March') < read.indexOf('gs@example.edu'), read)
  const md = await sw.evaluate(async (u) => { const [t] = (await chrome.tabs.query({})).filter((x) => x.url?.startsWith(u)); const [r] = await chrome.scripting.executeScript({ target: { tabId: t.id }, func: () => globalThis.__zhitian.markdown(9999) }); return r.result }, `${base}/fold`)
  for (const x of ['### STUDY MODE', '### TUITION FEE', '### HOW TO APPLY', 'RMB 60,000', 'before 31 March']) assert.ok(md.includes(x), md)
  assert.deepEqual(await p.evaluate(() => [document.querySelectorAll('.item.on').length, document.querySelector('.item').className, lb.getAttribute('aria-expanded'), lz.hidden]), [1, 'item on', 'false', true])
  step('要点开的栏目都读到了：藏着的直接读，点开才加载的点一下再收回去，网页恢复原样；弹窗不读')

  // 新闻：不和资料扯关系；点了才联网搜
  await ctx.route(/bing\.com\/search/, (r) => { lookups.push(r.request().url()); return r.fulfill({ contentType: 'text/html', body: `<ol><li class="b_algo"><h2><a href="${base}/review">手机评测</a></h2><p>实测</p></li></ol>` }) })
  await open('/news')
  calls.length = 0
  await w.getByRole('button', { name: '分析这个页面' }).click()
  await w.getByText('电池容量 6000 毫安时').waitFor()
  assert.deepEqual([calls.length, calls.some((c) => c.user.includes('星桥示例')), await w.getByText('契合点').count(), lookups.length], [1, false, 0, 0])
  await p.waitForTimeout(300)
  if (shots) await p.screenshot({ path: `${shots}/r-news.png` })
  await w.getByRole('textbox', { name: '联网搜索' }).fill('续航怎么样')
  await w.getByRole('button', { name: '搜索' }).click()
  await w.getByText('实测续航 12 小时').waitFor({ timeout: 20000 })
  assert.equal(await w.getByText(/重 188 克|多 2 小时/).count(), 0, '出处里没有的数字不要')
  assert.equal(await w.locator('.read li a').getAttribute('href'), `${base}/review`)
  await p.waitForTimeout(500)
  if (shots) await p.screenshot({ path: `${shots}/r-web.png` })
  // 分析完接着整理：先写备注
  await w.locator('.w').getByRole('button', { name: '整理到连接器' }).click()
  step('新闻只列要点，不发个人资料；点了才联网搜索，每条带出处')

  // 装不下的模型
  tiny = 6000
  await open('/long')
  calls.length = 0
  await w.getByRole('button', { name: '分析这个页面' }).click()
  await w.getByText('博士项目介绍').waitFor({ timeout: 30000 })
  const last = calls.find((c) => c.system.includes('对照个人资料分析')).user
  for (let i = 0; i < 40; i++) assert.ok(last.includes(`要点${i}：`), `漏了第 ${i} 节`)
  assert.ok(last.includes('星桥示例科技'))
  assert.ok(over > 0 && over < 4, `超了 ${over} 次`)
  assert.ok(calls.length > 3)
  step(`网页太长、模型装不下：分 ${calls.length - 2} 部分读完再分析，一节不漏；装得下多少只问一次`)
  over = 0
  await p.reload(); await p.waitForTimeout(500)
  await open('/work')
  await w.getByRole('button', { name: '填写', exact: true }).click()
  await w.getByRole('heading', { name: /^已填/ }).waitFor()
  await idle()
  assert.equal(over, 0)
  assert.equal(await p.locator('#org').inputValue(), 'Xingqiao Example Tech')
  step('记住了模型能装多少，填写时不再超')
  console.log('全部通过')
} catch (e) {
  console.error(e)
  if (w) console.error('填写窗口：', await w.locator('body').innerText().catch(() => ''))
  if (p && shots) await p.screenshot({ path: `${shots}/fr-fail.png` }).catch(() => {})
  process.exitCode = 1
} finally { await ctx.close(); server.close() }
