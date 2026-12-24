// 端到端：用真正的 layui 组件。多级下拉、每选一次就重画、选不上的不能标绿；翻译的内容看得全、能接受；考试只填那一场，补填的存回那一场。
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const { chromium } = createRequire(import.meta.url)('playwright')
const dist = new URL('../../dist', import.meta.url).pathname
const lib = new URL('../../node_modules/layui/dist/', import.meta.url).pathname
const shots = process.env.SHOTS
const step = (s) => console.log('✓', s)

const head = '<!doctype html><meta charset="utf-8"><title>Online Application</title><link rel="stylesheet" href="/lay/css/layui.css"><style>body{padding:20px 40px;max-width:900px}.layui-form-label{width:210px}.layui-input-block{margin-left:240px;max-width:300px}.row .layui-input-inline{width:190px}.tip{background:#dcebf7;padding:12px;margin:16px 0}</style><script src="/lay/layui.js"></script>'
const sel = (id, label, xs, extra = '') => `<div class="layui-form-item"><label class="layui-form-label"><i>*</i>${label}:</label><div class="layui-input-block"><select id="${id}" name="${id}" lay-filter="${id}" ${extra}><option value="">Choose</option>${xs.map((x, i) => `<option value="${i + 1}">${x}</option>`).join('')}</select></div></div>`
const text = (id, label) => `<div class="layui-form-item"><label class="layui-form-label"><i>*</i>${label}:</label><div class="layui-input-block"><input class="layui-input" id="${id}" name="${id}"></div></div>`
const INFO = `${head}<h2>Personal Information</h2><form class="layui-form">
${sel('idt', 'Type of Identification Document', ['Chinese ID Card', 'Passport'])}${text('idn', 'Identification Number')}
${sel('pol', 'Political Affiliation', ['CPC Member', 'Communist Youth League Member', 'Masses'])}
${sel('mar', 'Marital Status', ['Single', 'Married'])}
${sel('resi', 'Do you have Chinese residency?', ['Yes', 'No'])}
<div class="tip"><b>Correspondence Address:</b> This address will be used by the University. <b>If your address is in China, please fill in the address in Chinese, not in Pinyin.</b></div>
<div class="layui-form-item row"><label class="layui-form-label"><i>*</i>Detailed Address:</label>
<div class="layui-input-inline"><select id="p" name="p" lay-filter="p"><option value="">Choose</option></select></div><div class="layui-input-inline"><select id="c" name="c" lay-filter="c"><option value="">Choose</option></select></div>
<div class="layui-input-inline"><select id="d" name="d" lay-filter="d"><option value="">Choose</option></select></div><div class="layui-input-inline"><input class="layui-input" id="addr" name="address"></div></div>
${text('org', 'Name of Current Organization')}</form>
<script>
const T={'':['北京市','上海市','浙江省','江苏省','广东省'],'上海市':['市辖区'],'市辖区':['黄浦区','杨浦区','浦东新区'],'浙江省':['杭州市'],'北京市':['市辖区']}
const name=(s)=>s.selectedOptions[0].text
layui.use(['form','jquery'],()=>{const form=layui.form
 const put=(el,k)=>{el.innerHTML='<option value="">Choose</option>'+(T[k]||[]).map((x,i)=>'<option value="'+(100+i)+'">'+x+'</option>').join('')}
 put(p,'')
 // 每选一次，整张表重画一遍；下一级要等网页去取
 form.on('select',()=>form.render())
 form.on('select(p)',()=>{put(c,'none');put(d,'none');form.render();setTimeout(()=>{put(c,name(p));form.render('select')},350)})
 form.on('select(c)',()=>{put(d,'none');form.render();setTimeout(()=>{put(d,name(c));form.render('select')},350)})
 // 这一个怎么点都会被网页退回去
 form.on('select(mar)',()=>{mar.value='';form.render('select')})
 for(const k of ['idt','pol','resi','d'])form.on('select('+k+')',()=>form.render('select'))
 form.render();window.ready=1})
</script>`
const TEST = `${head}<form class="layui-form">${text('nm', 'Name in Chinese')}${text('em', 'Primary email')}${text('ph', 'Mobile number')}<fieldset class="layui-elem-field"><legend>Language Proficiency</legend><div class="layui-field-box">${sel('tt', 'Test Type', ['IELTS Academic', 'TOEFL Internet-Based Test'])}</div></fieldset>
<fieldset class="layui-elem-field" id="more" hidden><legend>TOEFL Internet-Based Test</legend><div class="layui-field-box">${text('td', 'Test Date')}${text('an', 'Appointment Number')}${text('re', 'Reading')}${text('li', 'Listening')}${text('ts', 'Total Score')}${text('rd', 'Result Date')}${text('tc', 'Test Centre')}</div></fieldset></form>
<script>layui.use('form',()=>{const form=layui.form;form.on('select(tt)',(d)=>{more.hidden=d.value!=='2';form.render()});form.render();window.ready=1})</script>`

const LONG = 'Shanghai Example Intelligent Technology and Digital Infrastructure Engineering Research Institute Company Limited'
const reply = (system, user) => {
  if (system.includes('翻译成指定的语言')) return { a: Object.fromEntries([...user.matchAll(/^(\d+)\|/gm)].map((x) => [x[1], LONG])) }
  if (system.includes('网页表单')) return { a: {}, q: {} }
  return {}
}
const server = createServer(async (req, res) => {
  let b = ''
  for await (const x of req) b += x
  if (req.url.startsWith('/lay/')) { try { const f = readFileSync(join(lib, req.url.slice(5).split('?')[0])); res.writeHead(200, { 'content-type': req.url.includes('.css') ? 'text/css' : /\.js/.test(req.url) ? 'text/javascript' : 'application/octet-stream' }); return res.end(f) } catch { res.writeHead(404); return res.end() } }
  if (req.url.endsWith('/chat/completions')) { const j = JSON.parse(b); res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(reply(j.messages[0].content, j.messages[1].content)) } }], usage: {} })) }
  res.writeHead(200, { 'content-type': 'text/html;charset=utf-8' })
  res.end(req.url === '/test' ? TEST : INFO)
})
await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
const base = `http://127.0.0.1:${server.address().port}`
const until = async (what, fn) => { for (let i = 0; i < 100; i++) { if (await fn()) return; await new Promise((ok) => setTimeout(ok, 100)) } throw new Error(`等不到：${what}`) }
const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'zt-')), { channel: 'chromium', headless: true, viewport: null, args: ['--window-size=1360,900', ...(shots ? ['--force-device-scale-factor=2'] : []), `--disable-extensions-except=${dist}`, `--load-extension=${dist}`] })
const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'))
ctx.setDefaultTimeout(9000)
const VAULT = { id: 'v1', name: '晓雨', kind: 'person', createdAt: 1, updatedAt: 1, groups: [
  { id: 'b', type: 'basic', fields: { name: '张晓雨', idType: '居民身份证', politics: '共青团员', marriage: '未婚', 是否中国居民: '是', address: '上海市杨浦区示例路100号3号楼502' }, aka: { 'Do you have Chinese residency?': '是否中国居民' } },
  { id: 'i', type: 'document', fields: { title: '居民身份证', number: '110101199001010000' } },
  { id: 'w', type: 'work', fields: { organization: '上海示例智能科技与数字基础设施工程研究院有限公司', startDate: '2024-01', endDate: '至今' } },
  { id: 'x1', type: 'exam', fields: { title: '雅思 IELTS', reading: '8.0', listening: '7.5', score: '7.5', date: '2025-06-01' } },
  { id: 'x2', type: 'exam', fields: { title: '托福 TOEFL iBT', reading: '29', listening: '28', score: '106' } },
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
  const show = async (path) => {
    await p.goto(base + path)
    await p.waitForFunction(() => window.ready)
    await p.waitForTimeout(700)
    const [W, H] = await p.evaluate(() => [innerWidth, innerHeight])
    await p.mouse.click(W - 90, H - 42)
    await until('填写窗口', () => (w = p.frames().find((f) => f.url().includes('widget.html'))))
  }
  const go = async () => { await w.getByRole('button', { name: /^(填写|继续填写)$/ }).click(); await w.getByRole('heading', { name: /^已填/ }).waitFor(); await until('填完', async () => !(await w.locator('.spin').count())) }
  /** 画面上看到的字，不是原生下拉框里的值 */
  const face = (id) => p.evaluate((i) => document.getElementById(i).nextElementSibling.querySelector('input').value, id)
  const frame = (id) => p.evaluate((i) => { const e = document.getElementById(i); return (e.localName === 'select' ? e.nextElementSibling : e).style.outline }, id)
  const GREEN = /solid rgb\(20, 128, 94\)/, RED = /solid rgb\(210, 59, 47\)/

  await show('/')
  await go()
  await until('选到区', async () => (await face('d')) === '杨浦区')
  assert.deepEqual([await face('idt'), await face('pol'), await face('resi'), await face('p'), await face('c'), await face('d')], ['Chinese ID Card', 'Communist Youth League Member', 'Yes', '上海市', '市辖区', '杨浦区'])
  for (const id of ['idt', 'pol', 'resi', 'p', 'c', 'd']) await until(`${id} 是绿框`, async () => GREEN.test(await frame(id)))
  step('多级下拉：每选一次就重画的页面，省、市、区画面上都选中了')
  assert.equal(await face('mar'), '')
  await until('没选上的是红框', async () => RED.test(await frame('mar')))
  await w.getByRole('tab', { name: /没填上/ }).click()
  await w.locator('.res-list li', { hasText: 'Marital Status' }).waitFor()
  step('画面上还是 Choose 的，不标绿，列在「没填上」')
  assert.equal(await p.locator('#addr').inputValue(), '上海市杨浦区示例路100号3号楼502')
  step('网页写明地址用中文的，不翻译')

  await w.getByRole('tab', { name: /待确认/ }).click()
  const it = w.locator('.pickone', { hasText: 'Name of Current Organization' })
  await it.getByText(LONG, { exact: true }).waitFor()
  const room = await w.evaluate(() => ({ w: innerWidth, right: Math.max(...[...document.querySelectorAll('.res-list button')].map((x) => x.getBoundingClientRect().right)), cut: [...document.querySelectorAll('.pickone .full')].some((x) => x.scrollWidth > x.clientWidth + 1 || x.scrollHeight > x.clientHeight + 1) }))
  assert.ok(room.right <= room.w && !room.cut, JSON.stringify(room))
  if (shots) { await p.waitForTimeout(700); await p.screenshot({ path: `${shots}/l-ask.png` }) }
  await it.getByRole('button', { name: /^接受/ }).click()
  await until('接受后是绿框', async () => GREEN.test(await frame('org')))
  step('翻译：全文看得到，按钮都在窗口里，点「接受」变绿')

  await show('/test')
  // 资料里有两场，先问填哪一场
  await w.getByRole('button', { name: '填写', exact: true }).click()
  await w.locator('.which label', { hasText: '托福' }).click()
  await w.getByRole('heading', { name: /^已填/ }).waitFor()
  await until('托福的成绩', async () => (await p.locator('#ts').inputValue()) === '106')
  assert.deepEqual([await face('tt'), await p.locator('#li').inputValue(), await p.locator('#ts').inputValue(), await p.locator('#td').inputValue()], ['TOEFL Internet-Based Test', '28', '106', ''])
  await until('填完', async () => !(await w.locator('.spin').count()))
  await p.locator('#td').pressSequentially('2025-01-18')
  await p.locator('#an').pressSequentially('0000 1111')
  await p.locator('#rd').pressSequentially('2025-01-28')
  await p.locator('#tc').pressSequentially('Example Centre')
  await w.getByRole('button', { name: /你补填了 4 项/ }).click()
  assert.match(await w.locator('.learn-to').innerText(), /托福 TOEFL iBT/)
  assert.equal(await w.locator('.learn-to').count(), 1)
  if (shots) { await p.waitForTimeout(700); await p.screenshot({ path: `${shots}/l-learn.png` }) }
  await w.getByRole('button', { name: /^存(进资料| \d)/ }).click()
  await w.getByText(/^已存进「托福 TOEFL iBT/).waitFor()
  const saved = await m.evaluate(async () => { const db = await new Promise((ok) => { const r = indexedDB.open('zhitian'); r.onsuccess = () => ok(r.result) }); const v = await new Promise((ok) => { const r = db.transaction('vaults').objectStore('vaults').get('v1'); r.onsuccess = () => ok(r.result) }); db.close(); return v.groups })
  const got = saved.find((g) => g.id === 'x2').fields
  assert.deepEqual([got.date, got.appointment, got.resultDate, got['Test Centre']], ['2025-01-18', '0000 1111', '2025-01-28', 'Example Centre'])
  assert.equal(saved.filter((g) => g.type === 'exam').length, 2)
  assert.deepEqual(Object.keys(saved.find((g) => g.id === 'b').fields).sort(), Object.keys(VAULT.groups[0].fields).filter((k) => k !== 'idType').sort())
  step('考试：只填选中的那一场；补填的日期、预约号、考点都存回这一场')
  console.log('全部通过')
} catch (e) {
  console.error(e)
  if (w) console.error('填写窗口：', await w.locator('body').innerText().catch(() => ''))
  if (p) { console.error('网页：', await p.evaluate(() => [...document.querySelectorAll('input[id],select')].map((x) => `${x.id}=${x.selectedOptions?.[0]?.text ?? x.value}/${x.nextElementSibling?.querySelector?.('input')?.value ?? ''}`).join(' ')).catch(() => '')); if (shots) await p.screenshot({ path: `${shots}/l-fail.png` }).catch(() => {}) }
  process.exitCode = 1
} finally { await ctx.close(); server.close() }
