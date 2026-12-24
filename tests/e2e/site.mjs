// 端到端：真实网站上容易出问题的地方。逐级联动会自己带默认值的下拉框、每次联动都重画的外观、页面写明用什么语言填、
// 一直加载不完的内嵌框架、旧窗口占着锁、换文件夹更新扩展。不需要 run.mjs 先跑。
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const { chromium } = createRequire(import.meta.url)('playwright')
const dist = new URL('../../dist', import.meta.url).pathname
const shots = process.env.SHOTS
const step = (s) => console.log('✓', s)

const PAGE = `<!doctype html><meta charset="utf-8"><title>Postgraduate Application</title>
<style>body{font:14px sans-serif;max-width:820px;margin:24px}.r{display:grid;grid-template-columns:200px 1fr;margin:14px 0}select.raw{display:none}.skin{display:inline-block;width:150px;margin-right:8px;border:1px solid #ccc;height:32px}.skin input{border:0;width:100%;height:28px}</style>
<h1>Personal Particulars</h1>
<p class="tip">If your address is in China, please fill in the address in Chinese, not in Pinyin.</p>
<div class="r"><label for="sn">Surname</label><input id="sn"></div>
<div class="r"><label for="eg">Ethnic Group</label><select id="eg"><option value="">Choose</option><option>Han</option><option>Zhuang</option></select></div>
<div class="r"><label>Place of Residence</label><div id="res"><select class="raw" id="p"><option value="">Choose</option><option>广东省</option><option>浙江省</option><option>江苏省</option><option>四川省</option></select><select class="raw" id="c"><option value="">Choose</option></select><select class="raw" id="d"><option value="">Choose</option></select></div></div>
<div class="r"><label for="ad">Address</label><input id="ad"></div>
<div class="r"><label for="sc">University</label><input id="sc"></div>
<div class="r"><label for="mj">Major</label><input id="mj"></div>
<div class="r"><label for="wx">WeChat ID</label><input id="wx"></div>
<div class="r"><label for="cv">Curriculum Vitae</label><input id="cv" type="file" accept=".pdf"></div>
<script>
const D={'广东省':['广州市','珠海市'],'浙江省':['宁波市','杭州市'],'江苏省':['南京市'],'四川省':['成都市'],'宁波市':['海曙区','江北区'],'杭州市':['上城区','西湖区'],'广州市':['越秀区'],'珠海市':['香洲区']}
// 每次联动都把画出来的下拉框整个换掉
function draw(){document.querySelectorAll('.skin').forEach(e=>e.remove());for(const s of document.querySelectorAll('.raw')){const k=document.createElement('div');k.className='skin fake-select';k.innerHTML='<input readonly>';k.firstChild.value=s.value||'';s.after(k)}}
// 下一级的选项过一会儿才到，而且自动停在第一个
const next=(from,to)=>from.addEventListener('change',()=>setTimeout(()=>{to.innerHTML='<option value="">Choose</option>'+(D[from.value]||[]).map(x=>'<option>'+x+'</option>').join('');to.selectedIndex=1;draw();to.dispatchEvent(new Event('change',{bubbles:true}))},200))
next(p,c);next(c,d);document.querySelectorAll('.raw').forEach(s=>s.addEventListener('change',draw));draw()
</script>`
const reply = (system, user) => {
  if (system.includes('翻译成指定的语言')) return { a: Object.fromEntries([...user.matchAll(/^(\d+)\|.*"软件工程"$/gm)].map((x) => [x[1], 'Software Engineering'])) }
  if (!system.includes('网页表单')) return {}
  const a = {}
  for (const [, n, label] of user.matchAll(/^(\d+)\|([^|\n]*)/gm)) if (/^major/i.test(label)) a[n] = ['Software Engineering', '@education.0.major']
  return { a, q: {} }
}
const server = createServer(async (req, res) => {
  let b = ''
  for await (const x of req) b += x
  if (req.url === '/slow') { res.writeHead(200, { 'content-type': 'text/html' }); return res.write('<p>loading' + ' '.repeat(2000)) }
  if (req.url.endsWith('/chat/completions')) { const j = JSON.parse(b); res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(reply(j.messages[0].content, j.messages[1].content)) } }], usage: {} })) }
  res.writeHead(200, { 'content-type': 'text/html;charset=utf-8' })
  res.end(PAGE)
})
await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
const base = `http://127.0.0.1:${server.address().port}`
const until = async (what, fn) => { for (let i = 0; i < 100; i++) { if (await fn()) return; await new Promise((ok) => setTimeout(ok, 100)) } throw new Error(`等不到：${what}`) }

async function open(profile, dir) {
  const ctx = await chromium.launchPersistentContext(profile, { channel: 'chromium', headless: true, viewport: null, args: ['--window-size=1360,900', ...(shots ? ['--force-device-scale-factor=2'] : []), `--disable-extensions-except=${dir}`, `--load-extension=${dir}`] })
  const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'))
  ctx.setDefaultTimeout(9000)
  return { ctx, sw, ext: `chrome-extension://${new URL(sw.url()).host}` }
}
const folder = () => { const d = mkdtempSync(join(tmpdir(), 'zt-dist-')); cpSync(dist, d, { recursive: true }); return d }
const profile = mkdtempSync(join(tmpdir(), 'zt-'))
let at = await open(profile, folder())
const you = { kind: 'doc', id: 'f1', name: '简历.pdf', at: 1 }
const cert = { kind: 'doc', id: 'f2', name: '证书.pdf', at: 2 }
const VAULT = {
  id: 'v1', name: '晓雨', kind: 'person', createdAt: 1, updatedAt: 1,
  groups: [
    { id: 'b', type: 'basic', fields: { name: '张晓雨', ethnicity: '汉族', address: '浙江省杭州市' }, from: [you] },
    { id: 'e', type: 'education', fields: { school: '浙江大学', major: '软件工程', degree: '本科' }, alt: { school: 'Zhejiang University' }, from: [you] },
    { id: 's', type: 'skill', fields: { items: 'Java、Go、Python、软考高级' }, from: [you, cert], parts: { items: { java: [you], go: [you], python: [you, cert], 软考高级: [cert] } } },
  ],
}
const seed = (m) => m.evaluate(async ([v, base]) => {
  const db = await new Promise((ok) => { const r = indexedDB.open('zhitian'); r.onsuccess = () => ok(r.result) })
  const t = db.transaction(['vaults', 'docs'], 'readwrite')
  t.objectStore('vaults').clear(); t.objectStore('vaults').put(v)
  t.objectStore('docs').put({ id: 'f1', vaultId: 'v1', name: '简历.pdf', mime: 'application/pdf', size: 3, hash: 'h', blob: new Blob(['abc'], { type: 'application/pdf' }), category: '简历', title: '简历', titleEn: 'Resume', status: 'done', createdAt: 1 })
  await new Promise((ok) => { t.oncomplete = ok }); db.close()
  await chrome.storage.local.set({ activeVault: 'v1', models: { active: 'p|m', providers: [{ id: 'p', protocol: 'openai', baseUrl: base, apiKey: 'k', models: ['m'], at: Date.now() }] } })
}, [VAULT, base])

try {
  const m = await at.ctx.newPage()
  await m.goto(`${at.ext}/manage.html`)
  await m.getByLabel('添加资料').waitFor()
  await seed(m)
  await m.reload()
  // 同一块里，哪几项来自哪份文件都标出来；另一种语言的版本单独存着
  const skill = m.locator('.entry', { hasText: '软考高级' })
  await skill.waitFor()
  assert.deepEqual(await skill.locator('b > span').allTextContents(), ['Java、Go', '、Python', '、软考高级'])
  await skill.locator('b button', { hasText: 'Python' }).hover()
  await m.locator('.src-pop').waitFor()
  assert.deepEqual((await m.locator('.src-pop small').allTextContents()), ['来源 1', '来源 2'], '好几个来源分行写')
  if (shots) { await m.waitForTimeout(200); await m.screenshot({ path: `${shots}/s-src.png` }) }
  await m.mouse.move(3, 3)
  await m.locator('.src-pop').waitFor({ state: 'detached' })
  assert.match(await m.locator('.entry', { hasText: '浙江大学' }).locator('.alt').textContent(), /EN.*Zhejiang University/)
  if (shots) { await m.waitForTimeout(400); await m.screenshot({ path: `${shots}/s-vault.png` }) }
  step('资料：技能逐项标明来源；同一段经历的英文版单独保存')

  const p = await at.ctx.newPage()
  await p.goto(`${base}/`)
  await p.waitForTimeout(1000)
  const size = await p.evaluate(() => [innerWidth, innerHeight])
  await p.mouse.click(size[0] - 90, size[1] - 42)
  let w
  await until('填写窗口', () => (w = p.frames().find((f) => f.url().includes('widget.html'))))
  await w.getByRole('button', { name: '填写', exact: true }).click()
  await w.getByRole('heading', { name: /^已填/ }).waitFor()
  const val = (s) => p.locator(s).inputValue()
  assert.deepEqual([await val('#sn'), await val('#eg'), await val('#p'), await val('#c'), await val('#sc'), await val('#mj')], ['Zhang', 'Han', '浙江省', '杭州市', 'Zhejiang University', 'Software Engineering'])
  // 资料里没有区县：网页自己选了一个，不能当成填好，也不能算用户补填的
  assert.equal(await val('#d'), '上城区')
  const item = (t) => w.locator('.pickone', { hasText: t })
  await item('区县').getByText(/网页自动选的/).waitFor()
  assert.equal(await w.locator('.learn').count(), 0)
  // 有现成的英文校名就直接用；专业是翻译的，要提醒
  assert.equal(await item('University').count(), 0)
  await item('Major').getByText('由「软件工程」翻译').waitFor()
  // 页面要求地址用中文；只有省市，不够详细，不替用户填
  assert.equal(await val('#ad'), '')
  await item('Address').locator('.choice', { hasText: '浙江省杭州市' }).waitFor()
  assert.equal(await p.locator('#cv').evaluate((e) => e.files.length), 0)
  await w.getByRole('tab', { name: /文件上传/ }).click()
  await item('Curriculum Vitae').locator('.choice', { hasText: '.pdf' }).waitFor()
  await w.getByRole('tab', { name: /待确认/ }).click()
  step('联动下拉：能填的逐级填好，网页自动带出的列进待确认；译文提醒核对，不够详细的不填')

  const frames = () => p.evaluate(() => [...document.querySelectorAll('.skin')].map((e) => e.style.outline))
  assert.match((await frames()).join('|'), /solid.*\|.*solid.*\|.*dashed/)
  await p.evaluate(() => window.draw())
  await until('外观重画后颜色还在', async () => (await frames()).every((x) => x.includes('2px')))
  if (shots) { await p.screenshot({ path: `${shots}/s-fill.png` }) }
  await item('区县').getByRole('button', { name: /接受/ }).click()
  await until('确认后变绿', async () => /solid/.test((await frames())[2]))
  assert.equal(await w.locator('.learn').count(), 0)
  step('颜色框：组件自己画的下拉框也有，重画后不丢，确认后变绿')

  // 拖标题栏挪位置，挪完记住；双击回去
  const where = () => p.evaluate(async () => { const r = []; for (let x = 0; x < innerWidth; x += 4) if (document.elementFromPoint(x, innerHeight / 2)?.shadowRoot === null && document.elementFromPoint(x, innerHeight / 2).hasAttribute('data-zhitian')) r.push(x); return [r[0], r.at(-1)] })
  const [x0] = await where()
  const top = size[1] - 12 - (await w.evaluate(() => innerHeight))
  await p.mouse.move(x0 + 120, top + 20)
  await p.mouse.down()
  await p.mouse.move(x0 - 300, top + 20, { steps: 5 })
  await p.mouse.up()
  const [x1] = await where()
  assert.ok(Math.abs(x0 - x1 - 420) < 9, `${x0} → ${x1}`)
  await until('记住位置', () => at.sw.evaluate(async () => (await chrome.storage.local.get('size')).size?.x !== undefined))
  if (shots) await p.screenshot({ path: `${shots}/s-moved.png` })
  await p.mouse.dblclick(x1 + 120, top + 20)
  await until('回到原位', async () => Math.abs((await where())[0] - x0) < 9)
  step('窗口：能拖到任意位置并记住，双击回到右下角')

  // 页面里有一直加载不完的框架，另一个窗口还占着锁：照样存得进去
  await p.evaluate(() => { const f = document.createElement('iframe'); f.src = '/slow'; document.body.append(f) })
  const z = await at.ctx.newPage()
  await z.goto(`${at.ext}/manage.html`)
  await z.evaluate(() => { for (const n of ['edits', 'zhitian-store']) void navigator.locks.request(n, () => new Promise(() => {})) })
  await p.bringToFront()
  await p.waitForTimeout(400)
  await p.locator('#wx').pressSequentially('xy_wx')
  await w.locator('.learn-n').waitFor()
  await w.locator('.learn button.main').click()
  const t0 = Date.now()
  await w.getByText(/^已存进「.*(WeChat|微信)/).waitFor()
  assert.ok(Date.now() - t0 < 8000)
  await z.close()
  step(`存进资料：框架加载不完、锁被占着也能存（${((Date.now() - t0) / 1000).toFixed(1)} 秒）`)

  // 新版本放在另一个文件夹里加载：资料、模型都还在
  const id = at.ext
  await at.ctx.close()
  at = await open(profile, folder())
  assert.equal(at.ext, id)
  const m3 = await at.ctx.newPage()
  await m3.goto(`${at.ext}/manage.html`)
  await m3.locator('.page').getByText('浙江大学').waitFor()
  await m3.getByRole('textbox', { name: '微信号', exact: true }).waitFor()
  assert.equal(await at.sw.evaluate(async () => (await chrome.storage.local.get('models')).models.providers[0].apiKey), 'k')
  step('更新：换一个文件夹加载新版本，资料和 Key 都还在')
  console.log('全部通过')
} catch (e) {
  console.error(e)
  for (const f of at.ctx.pages().flatMap((x) => x.frames()).filter((x) => x.url().includes('widget.html'))) console.error('填写窗口：', await f.locator('body').innerText().catch(() => ''))
  process.exitCode = 1
} finally {
  await at.ctx.close()
  server.closeAllConnections()
  server.close()
}
