// 端到端：要点「添加」才有下一段的经历、弹窗里填的经历、很慢才出来的下一级选项、三种颜色框、
// 存进资料后刷新再填、点了才临时建上传框的网页。不需要先跑别的。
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

const PAGE = `<!doctype html><meta charset="utf-8"><title>校园招聘 在线简历</title>
<style>body{font:14px sans-serif;max-width:860px;margin:20px}.r{display:inline-block;margin:6px 14px 6px 0}section{border-top:1px solid #ddd;padding:8px 0}.item{padding:6px 0}.mask{position:fixed;inset:0;background:#0005}.modal{position:fixed;left:120px;top:90px;width:520px;background:#fff;padding:20px}button{height:30px}</style>
<h1>在线简历</h1>
<section><h2>基本信息</h2><p class="r"><label for="n">姓名</label> <input id="n"></p><p class="r"><label for="mail">邮箱</label> <input id="mail"></p><p class="r"><label for="res">是否为中国居民</label> <input id="res"></p><p class="r"><label for="zz">导师工号</label> <input id="zz"></p></section>
<section><h2>现居地</h2><p class="r"><label>现居住地</label> <select id="p"><option value="">请选择省</option><option>广东省</option><option>浙江省</option></select> <select id="c"><option value="">请选择市</option></select> <select id="d"><option value="">请选择区</option></select></p></section>
<section id="intern"><h2>实习经历</h2><div class="list"></div><button type="button">+ 添加实习经历</button></section>
<section id="proj"><h2>项目经历</h2><div class="list"></div><button type="button">＋ 新增</button></section>
<section id="award"><h2>获奖经历</h2><ul></ul><button type="button">添加获奖</button></section>
<section><h2>附件</h2><p><span>成绩单</span> <button type="button" id="up1">上传附件</button> <i id="o1"></i></p><p><span>实习证明</span> <button type="button" id="up2">上传附件</button> <i id="o2"></i></p></section>
<button type="button" id="save">提交简历</button>
<script>
const D={'广东省':['广州市'],'浙江省':['宁波市','杭州市'],'宁波市':['海曙区'],'杭州市':['上城区','西湖区'],'广州市':['越秀区']}
const next=(a,b,ms)=>a.addEventListener('change',()=>{b.length=1;setTimeout(()=>{for(const x of D[a.value]||[])b.add(new Option(x))},ms)})
next(p,c,1600);next(c,d,1600)
let k=0
const box=(l)=>{k++;return l.map((x,i)=>'<p class="r"><label for="k'+k+'_'+i+'">'+x+'</label> <input id="k'+k+'_'+i+'"></p>').join('')}
const inline=(id,l)=>{const s=document.getElementById(id);const add=()=>{const e=document.createElement('div');e.className='item';e.innerHTML=box(l);s.querySelector('.list').append(e)};s.querySelector('button').onclick=add;if(id==='intern')add()}
inline('intern',['公司名称','职位','开始时间','结束时间']);inline('proj',['项目名称','担任角色'])
award.querySelector('button').onclick=()=>{const m=document.createElement('div');m.className='mask';m.innerHTML='<div class="modal" role="dialog"><h3>添加获奖经历</h3>'+box(['奖项名称','获奖时间'])+'<br><button type="button">保存</button></div>';document.body.append(m);m.querySelector('button').onclick=()=>{const li=document.createElement('li');li.textContent=m.querySelector('input').value;award.querySelector('ul').append(li);m.remove()}}
for(const [b,o] of [[up1,o1],[up2,o2]])b.onclick=()=>{const i=document.createElement('input');i.type='file';i.click();i.onchange=()=>{o.textContent=i.files[0].name+' '+i.files[0].size}}
save.onclick=()=>fetch('/submitted')
</script>`
let sent = 0
const server = createServer(async (req, res) => {
  for await (const _ of req);
  if (req.url === '/submitted') sent++
  if (req.url.endsWith('/chat/completions')) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '{"a":{},"q":{}}' } }], usage: {} })) }
  res.writeHead(200, { 'content-type': 'text/html;charset=utf-8' })
  res.end(PAGE)
})
await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
const base = `http://127.0.0.1:${server.address().port}`
const until = async (what, fn) => { for (let i = 0; i < 100; i++) { if (await fn()) return; await new Promise((ok) => setTimeout(ok, 100)) } throw new Error(`等不到：${what}`) }
const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'zt-')), { channel: 'chromium', headless: true, viewport: null, args: ['--window-size=1360,1100', ...(shots ? ['--force-device-scale-factor=2'] : []), `--disable-extensions-except=${dist}`, `--load-extension=${dist}`] })
ctx.setDefaultTimeout(9000)
const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'))
const ext = `chrome-extension://${new URL(sw.url()).host}`
const g = (id, type, fields) => ({ id, type, fields, from: [{ kind: 'doc', id: 'f1', name: '简历.pdf', at: 1 }] })
const VAULT = { id: 'v1', name: '晓雨', kind: 'person', createdAt: 1, updatedAt: 1, groups: [
  g('b', 'basic', { name: '张晓雨', email: 'xiaoyu@example.com', address: '浙江省杭州市西湖区文三路 1 号' }),
  g('i1', 'internship', { organization: '云帆数据', role: '后端实习生', startDate: '2024-06', endDate: '2024-09' }),
  g('i2', 'internship', { organization: '海星科技', role: '测试实习生', startDate: '2023-06', endDate: '2023-09' }),
  g('p1', 'project', { title: '任务调度系统', role: '负责人', startDate: '2024-03' }),
  g('p2', 'project', { title: '校园地图', role: '前端', startDate: '2023-03' }),
  g('a1', 'award', { title: '国家奖学金', date: '2022-10' }),
  g('a2', 'award', { title: 'ACM 银奖', date: '2021-11' }),
] }
let p, w
try {
  const m = await ctx.newPage()
  await m.goto(`${ext}/manage.html`)
  await m.getByLabel('添加资料').waitFor()
  await m.evaluate(async ([v, base]) => {
    const db = await new Promise((ok) => { const r = indexedDB.open('zhitian'); r.onsuccess = () => ok(r.result) })
    const t = db.transaction(['vaults', 'docs'], 'readwrite')
    t.objectStore('vaults').clear(); t.objectStore('vaults').put(v)
    for (const [id, name, category] of [['f1', '简历.pdf', '简历'], ['f2', '本科成绩单.pdf', '成绩单'], ['f3', '云帆数据实习证明.pdf', '实习证明']]) t.objectStore('docs').put({ id, vaultId: 'v1', name, mime: 'application/pdf', size: 3, hash: id, blob: new Blob([id], { type: 'application/pdf' }), category, title: category, titleEn: '', status: 'done', createdAt: 1 })
    await new Promise((ok) => { t.oncomplete = ok }); db.close()
    await chrome.storage.local.set({ activeVault: 'v1', models: { active: 'p|m', providers: [{ id: 'p', protocol: 'openai', baseUrl: base, apiKey: 'k', models: ['m'], at: Date.now() }] } })
  }, [VAULT, base])

  const show = async () => {
    p ??= await ctx.newPage()
    await p.goto(base)
    await p.waitForTimeout(900)
    const size = await p.evaluate(() => [innerWidth, innerHeight])
    await p.mouse.click(size[0] - 90, size[1] - 42)
    await until('填写窗口', () => (w = p.frames().find((f) => f.url().includes('widget.html'))))
    await w.getByRole('button', { name: '填写', exact: true }).click()
    await w.getByRole('heading', { name: /^已填/ }).waitFor({ timeout: 25000 })
  }
  const byLabel = (box, label) => p.evaluate(([b, l]) => [...document.querySelectorAll(`${b} label`)].filter((x) => x.textContent === l).map((x) => document.getElementById(x.htmlFor).value), [box, label])
  await show()
  if (shots) await p.screenshot({ path: `${shots}/m-filled.png` })
  assert.deepEqual(await byLabel('#intern', '公司名称'), ['云帆数据', '海星科技'])
  assert.deepEqual(await byLabel('#proj', '项目名称'), ['任务调度系统', '校园地图'])
  step('多段经历：自动点「添加」，有几段加几段，按时间依次填好')

  await until('三级都选好', async () => (await p.locator('#d').inputValue()) === '西湖区')
  assert.deepEqual([await p.locator('#p').inputValue(), await p.locator('#c').inputValue()], ['浙江省', '杭州市'])
  step('多级下拉：下一级很久才出来也等得到，每一级都按资料选')

  const outline = (s) => p.locator(s).evaluate((e) => [e.style.outlineStyle, e.style.outlineColor])
  await until('没填上的画红框', async () => (await outline('#zz'))[0] === 'solid')
  const [ok, no] = [await outline('#n'), await outline('#zz')]
  assert.equal(ok[0], 'solid')
  assert.notEqual(ok[1], no[1])
  const [r, gr] = no[1].match(/\d+/g).map(Number)
  assert.ok(r > gr * 2, `没填上的应是红色：${no[1]}`)
  step('颜色框：填好的绿色，没填上的红色')

  // 弹窗里的经历：点开、填好，由用户自己保存，存完接着下一段
  const saved = () => p.locator('#award li').allTextContents()
  for (const title of ['国家奖学金', 'ACM 银奖']) {
    // 第一条由「填写」打开，保存后看到列表里有了，自己接着开下一条
    await until(`弹窗填好 ${title}`, async () => (await p.locator('.modal input').first().inputValue().catch(() => '')) === title)
    if (shots) await p.screenshot({ path: `${shots}/m-dialog.png` })
    await p.locator('.modal button').click()
    await p.waitForTimeout(700)
  }
  assert.deepEqual(await saved(), ['国家奖学金', 'ACM 银奖'])
  step('弹窗里的经历：打开并填好，用户按保存后接着填下一段')

  // 手填 → 存进资料 → 刷新 → 自动填上
  await p.locator('#res').pressSequentially('Yes')
  await p.locator('#zz').pressSequentially('T2039')
  await w.getByRole('button', { name: /你补填了 2 项/ }).click()
  await w.getByRole('button', { name: /^存(进资料| \d)/ }).click()
  await w.getByText(/^已存进「/).waitFor()
  await show()
  await until('刷新后填上', async () => (await p.locator('#res').inputValue()) === 'Yes' && (await p.locator('#zz').inputValue()) === 'T2039')
  step('存进资料：刷新网页后直接填上')

  // 网页平时没有上传框，两个按钮的名字还一样
  const files = w.getByRole('tab', { name: /文件上传/ })
  assert.equal(await files.locator('b').textContent(), '2')
  await files.click()
  if (shots) await p.screenshot({ path: `${shots}/m-files.png` })
  await w.locator('.choice', { hasText: '实习证明' }).click()
  await until('放进第二个', async () => /实习证明.*pdf 2$/.test(await p.locator('#o2').textContent()))
  assert.equal(await p.locator('#o1').textContent(), '')
  await w.locator('.choice', { hasText: '成绩单' }).click()
  await until('放进第一个', async () => /成绩单.*pdf 2$/.test(await p.locator('#o1').textContent()))
  step('上传：点了按钮才有的上传框也能放进去，不会放错')
  assert.equal(sent, 0)
  console.log('全部通过')
} catch (e) {
  console.error(e)
  if (w) console.error('填写窗口：', await w.locator('body').innerText().catch(() => ''))
  if (p) { console.error('网页：', await p.evaluate(() => [...document.querySelectorAll('input,select')].map((x) => `${x.id}=${x.value}`).join(' '))); if (shots) await p.screenshot({ path: `${shots}/m-error.png` }) }
  process.exitCode = 1
} finally { await ctx.close(); server.close() }
