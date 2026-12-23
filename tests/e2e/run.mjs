// 端到端：真实 Chromium 加载 dist/，配合本地模拟的模型接口与 MCP 服务。
// 需要 Playwright：npm i --no-save playwright && npx playwright install chromium
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const { chromium } = createRequire(import.meta.url)('playwright')

const here = new URL('.', import.meta.url)
const dist = new URL('../../dist', here).pathname
const shots = process.env.SHOTS
const calls = []
const mcpCalls = []

// ---- 模拟服务 ----
const EXTRACTED = {
  kind: 'person', category: '简历', title: '简历', titleEn: 'Resume', nameEn: 'Zhang Xiaoyu',
  basic: { name: '张晓雨', phone: '138-0000-1234', email: 'xiaoyu@example.com', gender: '女', birthday: '2001-03-09', nativePlace: '浙江杭州', politics: '团员', homepage: 'https://xiaoyu.dev', github: 'https://github.com/xiaoyu', expectedCity: '上海' },
  entries: [
    { type: 'education', school: '浙江大学', degree: '本科', major: '软件工程', startDate: '2019-09', endDate: '2023-06' },
    { type: 'education', school: '复旦大学', degree: '硕士', major: '计算机科学', startDate: '2023-09', endDate: '2026-06' },
    { type: 'internship', organization: '云帆数据', role: '后端实习生', startDate: '2024-06', endDate: '2024-09', description: ['重构查询服务，P99 延迟下降 40%', '搭建压测平台，覆盖 12 个核心接口'] },
    { type: 'project', title: '分布式任务调度系统', role: '负责人', startDate: '2024-03', endDate: '2024-06', description: '支持每日 200 万次任务触发，故障转移在 3 秒内完成' },
    { type: 'award', title: '国家奖学金', date: '2022-10', level: '国家级' },
    { type: 'award', title: 'ACM-ICPC 亚洲区域赛银奖', date: '2021-11' },
    { type: 'skill', items: 'Java、Go、MySQL、Redis、Kubernetes' },
  ],
}
const ORG = {
  kind: 'org', category: '营业执照', title: '营业执照', titleEn: 'Business License', nameEn: 'Yunfan Data Co., Ltd.',
  basic: { name: '杭州云帆数据有限公司', creditCode: '91330100MA2XXXXX0X', legalPerson: '陈立', capital: '1000 万元', founded: '2018-05-21', regAddress: '杭州市西湖区文三路 1 号', phone: '0571-88880000' },
  entries: [{ type: 'other', section: '产品', title: '云帆查询引擎', description: '面向企业的实时分析数据库' }],
}
function answer(system, user) {
  if (system.includes('你把资料整理成')) {
    if (/云帆数据有限公司/.test(user)) return ORG
    if (/个人主页内容/.test(user)) return { kind: 'person', basic: { name: '张晓雨' }, entries: [{ type: 'publication', title: '向量化执行的代价模型', venue: 'VLDB', date: '2025-08' }] }
    return user.includes('李四') ? { category: '实习证明', title: '实习证明', basic: { name: '李四' }, entries: [{ type: 'internship', organization: '别的公司' }] } : EXTRACTED
  }
  if (system.includes('你维护一份')) {
    if (/王芳/.test(user)) return { kind: 'person', nameEn: 'Wang Fang', set: { 'basic.name': '王芳' } }
    if (/去 Nootion 找护照/.test(user)) return /E12345678/.test(user) ? { set: { 'basic.passport': 'E12345678' } } : { search: ['护照'] }
    return { set: { 'basic.phone': '13911112222' }, add: [{ type: 'certificate', title: '软考高级' }] }
  }
  if (system.includes('只有片段')) return { a: Object.fromEntries([...user.matchAll(/^(\d+)\|护照/gm)].map((m) => [m[1], 'E12345678'])), keep: [...user.matchAll(/^(\d+)\|护照/gm)].map((m) => +m[1]) }
  if (system.includes('对照个人资料')) return { summary: '后端岗位', match: ['有后端实习'], gap: ['缺少 Go 经验'], advice: ['补充 Go 项目'], draft: { subject: '应聘后端', body: '您好……' } }
  const a = {}
  for (const [, n, label] of user.matchAll(/^(\d+)\|([^|\n]*)/gm)) {
    if (/为什么/.test(label)) a[n] = /用英文/.test(user) ? 'I rebuilt a query service.' : '我在云帆数据实习时重构过查询服务，希望继续做后端。'
    if (/意向工作地/.test(label)) a[n] = '@basic.expectedCity'
    if (/代号/.test(label)) a[n] = '@basic.不存在'
  }
  return { a }
}
const read = (req) => new Promise((ok) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => ok(b)) })
const server = createServer(async (req, res) => {
  const body = await read(req)
  const send = (o, h = {}) => { res.writeHead(200, { 'content-type': 'application/json', ...h }); res.end(JSON.stringify(o)) }
  const path = new URL(req.url, 'http://x').pathname
  if (path.endsWith('/models')) return send({ data: [{ id: 'mock-small' }, { id: 'mock-large' }] })
  if (path === '/v1/chat/completions') {
    const j = JSON.parse(body)
    calls.push({ p: 'openai', rejected: !!j.response_format, user: JSON.stringify(j.messages[1].content), system: j.messages[0].content })
    // 模拟不支持 response_format 的中转站
    if (j.response_format) { res.writeHead(400, { 'content-type': 'application/json' }); return res.end('{"error":{"message":"Unknown parameter: response_format"}}') }
    const u = j.messages[1].content
    return send({ choices: [{ finish_reason: 'stop', message: { content: '```json\n' + JSON.stringify(answer(j.messages[0].content, typeof u === 'string' ? u : u.at(-1).text)) + '\n```' } }], usage: { prompt_tokens: 900, completion_tokens: 120, prompt_tokens_details: { cached_tokens: 300 } } })
  }
  if (path === '/v1/messages') {
    const j = JSON.parse(body)
    calls.push({ p: 'anthropic', key: req.headers['x-api-key'], user: JSON.stringify(j.messages[0].content), system: j.system[0].text })
    return send({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(answer(j.system[0].text, typeof j.messages[0].content === 'string' ? j.messages[0].content : '')) }], usage: { input_tokens: 50, cache_read_input_tokens: 10, output_tokens: 5 } })
  }
  if (path === '/mcp') {
    if (req.headers.authorization !== 'Bearer nt_ok') { res.writeHead(401); return res.end('{}') }
    const j = JSON.parse(body)
    mcpCalls.push(j)
    if (j.id === undefined) { res.writeHead(202); return res.end() }
    const text = (o) => ({ content: [{ type: 'text', text: typeof o === 'string' ? o : JSON.stringify(o) }] })
    const result = j.method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'nootion' } }
      : j.method === 'tools/list' ? { tools: [
        { name: 'search', annotations: { readOnlyHint: true }, inputSchema: { properties: { query: { type: 'string' } } } },
        { name: 'read_page', annotations: { readOnlyHint: true }, inputSchema: { properties: { pageId: { type: 'string' } }, required: ['pageId'] } },
        { name: 'update_page', annotations: { readOnlyHint: false }, inputSchema: { properties: { pageId: {} } } }] }
      : j.params.name === 'search' ? text(/护照/.test(j.params.arguments.query) ? [{ id: 'p1', title: '证件信息', kind: 'page', snippet: '\u0001护照\u0002号' }] : [])
      : text('{"title":"证件信息"}\n\n张晓雨 护照号：E12345678，有效期至 2031-01\n\n[护照扫描件.txt](/api/attachments/att-1)')
    // 与 Nootion 一致：首次 tools/call 以事件流返回，先推一条通知
    if (j.method === 'tools/call') { res.writeHead(200, { 'content-type': 'text/event-stream' }); return res.end(`event: message\ndata: {"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\n\nevent: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: j.id, result })}\n\n`) }
    return send({ jsonrpc: '2.0', id: j.id, result }, { 'mcp-session-id': 's1' })
  }
  if (path === '/submitted') calls.push({ p: 'SUBMITTED' })
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  if (path === '/home') return res.end(`<meta charset="utf-8"><title>晓雨的主页</title><main><h1>张晓雨</h1><p>${'个人主页内容，论文与项目。'.repeat(40)}</p></main>`)
  if (path === '/login') return res.end('<meta charset="utf-8"><label>邮箱<input name="email"></label><label>密码<input type="password"></label>')
  if (path === '/org.html') return res.end('<meta charset="utf-8"><h1>供应商登记</h1>' + ['公司名称', '统一社会信用代码', '法定代表人', '注册资本', '成立日期', '注册地址', '联系电话'].map((x, i) => `<p><label for="f${i}">${x}</label><input id="f${i}"></p>`).join('') + '<p><label for="lic">营业执照</label><input id="lic" type="file" accept=".pdf,.txt"></p>')
  if (path === '/form.html') return res.end(readFileSync(new URL('form.html', here)))
  if (path === '/frame.html') return res.end('<meta charset="utf-8"><label for="m">专业</label><input id="m">')
  if (path === '/job.html') return res.end(`<meta charset="utf-8"><title>后端工程师</title><main><h1>后端工程师</h1><p>${'负责查询服务的设计与开发，要求熟悉 Go。'.repeat(8)}</p></main>`)
  res.end('<h1>empty</h1>')
})
await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
const base = `http://127.0.0.1:${server.address().port}`

// ---- 浏览器 ----
const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'zt-')), { channel: 'chromium', headless: true, viewport: null, args: ['--window-size=1180,900', ...(shots ? ['--force-device-scale-factor=2'] : []), `--disable-extensions-except=${dist}`, `--load-extension=${dist}`] })
const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'))
const ext = `chrome-extension://${new URL(sw.url()).host}`
ctx.setDefaultTimeout(8000)
const errors = []
ctx.on('weberror', (e) => errors.push(e.error().message))
const shot = async (p, name) => { if (shots) await p.screenshot({ path: `${shots}/${name}.png`, fullPage: true }) }
const step = (s) => console.log('✓', s)

// 按钮和窗口都在封闭的 Shadow DOM 里，只能像真人一样按坐标点
const clickPill = async (p) => { const [width, height] = await p.evaluate(() => [innerWidth, innerHeight]); await p.mouse.click(width - 90, height - 42) }
const widgetOf = async (p) => { for (let i = 0; i < 80; i++) { const f = p.frames().find((x) => x.url().includes('widget.html')); if (f) { await p.waitForTimeout(400); return f } await p.waitForTimeout(100) } throw new Error('填写窗口没有打开') }
const until = async (what, fn) => { for (let i = 0; i < 80; i++) { if (await fn()) return; await new Promise((ok) => setTimeout(ok, 100)) } throw new Error(`等不到：${what}`) }

try {
  const m = await ctx.newPage()
  m.on('dialog', (d) => d.accept())
  await m.goto(`${ext}/manage.html#model`)
  await shot(m, 'model-empty')
  await m.getByLabel('地址').fill(base)
  await m.getByLabel('API Key').fill('sk-test')
  await m.getByLabel('模型', { exact: true }).focus()
  await m.getByRole('button', { name: 'mock-small' }).click()
  await m.getByRole('button', { name: 'mock-large' }).click()
  await m.getByRole('button', { name: '测试并保存' }).click()
  await m.getByRole('radio', { name: 'mock-large' }).waitFor()
  await m.getByRole('button', { name: '添加另一个接口' }).click()
  await m.getByLabel('地址').fill(`${base}/v1/messages`)
  await m.getByLabel('API Key').fill('ak')
  await m.getByLabel('模型', { exact: true }).fill('claude-x')
  await m.getByLabel('模型', { exact: true }).press('Enter')
  await m.getByRole('button', { name: '测试并保存' }).click()
  await m.getByRole('radio', { name: 'claude-x' }).waitFor()
  assert.equal(calls.at(-1).key, 'ak')
  await m.getByRole('radio', { name: 'mock-small' }).click()
  await shot(m, 'model')
  step('模型：两个接口、三个模型，协议自动识别，不支持的参数自动去掉')

  await m.goto(`${ext}/manage.html`)
  await m.reload()
  await m.getByText('放点资料进来').waitFor()
  await shot(m, 'empty')
  await m.setInputFiles('input[type=file]', [{ name: '简历最终版(3).pdf', mimeType: 'text/plain', buffer: Buffer.from('张晓雨 复旦大学') }].map((f) => ({ ...f, name: '简历最终版(3).txt' })))
  await m.getByText('复旦大学').first().waitFor()
  assert.equal(await m.getByRole('textbox', { name: '名称', exact: true }).inputValue(), '张晓雨')
  await m.setInputFiles('input[type=file]', [{ name: '实习证明.txt', mimeType: 'text/plain', buffer: Buffer.from('兹证明李四在我司实习') }])
  await m.getByText('上写的是「李四」').waitFor()
  assert.equal(await m.getByText('别的公司').count(), 0)
  const n = calls.length
  await m.setInputFiles('input[type=file]', [{ name: '又一份.txt', mimeType: 'text/plain', buffer: Buffer.from('张晓雨 复旦大学') }])
  await m.getByText('已经存过').waitFor()
  assert.equal(calls.length, n)
  step('文件：自动认出是谁、是什么；他人文件先问；重复文件不花 token')

  const say = async (t) => { await m.getByRole('textbox', { name: '添加资料' }).fill(t); await m.getByRole('button', { name: '交给 AI 整理' }).click() }
  await say('手机号换成 13911112222，刚拿了软考高级')
  await m.getByText('138-0000-1234 → 13911112222').waitFor()
  await m.getByText('软考高级').last().waitFor()
  await m.getByRole('button', { name: '撤销' }).click()
  await until('撤销', async () => (await m.getByRole('textbox', { name: '手机号' }).inputValue()) === '138-0000-1234')
  step('一句话更新资料，可撤销')

  await say(`${base}/home`)
  await m.getByText(/晓雨的主页：新增/).waitFor()
  await m.getByRole('button', { name: /向量化执行的代价模型/ }).waitFor()
  await m.getByRole('tab', { name: /数据源/ }).click()
  await m.getByLabel('地址').fill(`${base}/mcp`)
  await m.getByLabel('访问令牌').fill('nt_ok')
  await m.getByRole('button', { name: '接入' }).click()
  await m.getByText('/mcp，').waitFor()
  await m.getByText('没有搜到相关内容').waitFor()
  await shot(m, 'sources')
  step('数据源：个人主页与 MCP 用同一个入口接入，主页内容自动整理进资料')

  // 让简历以 PDF 身份参与附件匹配
  await m.evaluate(() => new Promise((ok) => { const r = indexedDB.open('zhitian'); r.onsuccess = () => { const s = r.result.transaction('docs', 'readwrite').objectStore('docs'); s.getAll().onsuccess = (e) => { const d = e.target.result.find((x) => x.name.startsWith('简历')); s.put({ ...d, name: '简历最终版(3).pdf', mime: 'application/pdf' }).onsuccess = ok } } }))
  await m.reload()
  await m.getByRole('tab', { name: /文件/ }).click()
  assert.equal(await m.getByRole('textbox', { name: '英文文件名' }).first().inputValue(), 'Resume')
  await shot(m, 'files')
  await m.getByRole('tab', { name: '资料' }).click()
  await shot(m, 'vault')

  // ---- 网页 ----
  const form = await ctx.newPage()
  await form.goto(`${base}/login`)
  await form.waitForTimeout(700)
  await clickPill(form)
  await form.waitForTimeout(400)
  assert.equal(form.frames().length, 1)
  await form.goto(`${base}/form.html`)
  await form.waitForTimeout(900)
  if (shots) await form.screenshot({ path: `${shots}/pill.png` })
  await clickPill(form)
  let w = await widgetOf(form)
  await w.getByRole('button', { name: '填写' }).waitFor()
  assert.deepEqual(await w.getByLabel('模型').locator('option').allTextContents(), ['mock-small', 'mock-large', 'claude-x'])
  if (shots) await form.screenshot({ path: `${shots}/widget-before.png` })
  const before = calls.length
  await w.getByRole('button', { name: '填写' }).click()
  await w.getByRole('heading', { name: /^已填 \d+/ }).waitFor({ timeout: 9000 })
  await form.waitForTimeout(300)
  if (shots) await form.screenshot({ path: `${shots}/widget-after.png` })

  const val = (s) => form.locator(s).inputValue()
  const got = {
    n: await val('#n'), phone: await val('#phone'), mail: await val('#mail'), bd: await val('#bd'), np: await val('#np'), pol: await val('#pol'), ctl: await val('#ctl'), pp: await val('#pp'),
    s1: await val('#s1'), d1: await val('#d1'), a1: await val('#a1'), b1: await val('#b1'), s2: await val('#s2'), d2: await val('#d2'), a2: await val('#a2'), b2: await val('#b2'),
    gender: await form.locator('input[name=g]').nth(1).isChecked(), combo: await form.locator('#combo span').textContent(), why: await val('#why'),
    gh: await form.locator('#gh').inputValue(), major: await form.frameLocator('iframe').first().locator('#m').inputValue(), cv: await form.locator('#cv').evaluate((e) => e.files[0]?.name),
  }
  assert.deepEqual(got, {
    n: '张晓雨', phone: '13800001234', mail: 'xiaoyu@example.com', bd: '2001-03-09', np: '浙江杭州', pol: '共青团员', ctl: 'https://xiaoyu.dev', pp: 'E12345678',
    s1: '复旦大学', d1: '硕士研究生', a1: '2023-09', b1: '2026-06', s2: '浙江大学', d2: '大学本科', a2: '2019-09', b2: '2023-06',
    gender: true, combo: '上海', why: '我在云帆数据实习时重构过查询服务，希望继续做后端。', gh: 'https://github.com/xiaoyu', major: '计算机科学', cv: '张晓雨_简历.pdf',
  })
  step(`填写：${Object.keys(got).length} 类控件全部正确，附件自动改名为 ${got.cv}`)
  const skipped = { wx: await val('#wx'), en: await val('#en'), ep: await val('#ep'), code: await val('#code'), pw: await val('#pw'), hp: await val('#hp') }
  assert.deepEqual(Object.values(skipped), ['', '', '', '', '', ''])
  assert.equal(await form.locator('#agree').isChecked(), false)
  assert.equal(await form.locator('input[name=adj]:checked').count(), 0)
  assert.ok(!calls.some((c) => c.p === 'SUBMITTED'))
  step('克制：紧急联系人、验证码、密码、蜜罐、隐私勾选都没有动，也没有提交')

  const fill = calls.slice(before).filter((c) => !c.rejected && c.system.includes('网页表单'))
  assert.equal(fill.length, 1)
  assert.ok(fill[0].user.includes('127.0.0.1') && !/学校名称|手机号码/.test(fill[0].user))
  assert.ok(fill[0].user.length < 2200, `提示过长 ${fill[0].user.length}`)
  assert.ok(mcpCalls.filter((c) => c.method === 'tools/call').every((c) => ['search', 'read_page'].includes(c.params.name)))
  step(`省 token：只有 1 次匹配请求，正文 ${fill[0].user.length} 字符`)

  await w.getByText('已存进资料：').waitFor()
  await until('护照存进资料', async () => (await m.getByRole('textbox', { name: '护照号' }).count()) > 0)
  step('数据源里找到的长期信息自动存进资料')

  // 上传框旁的按钮：选英文名版本
  const near = async (sel) => { await form.locator(sel).scrollIntoViewIfNeeded(); await form.waitForTimeout(900); const b = await form.locator(sel).boundingBox(); await form.mouse.click(b.x + b.width + 40, b.y + b.height / 2) }
  await near('label.btn')
  await w.getByRole('heading', { name: '选文件：上传简历' }).waitFor()
  await w.getByRole('button', { name: 'Zhang Xiaoyu_Resume.pdf' }).waitFor()
  if (shots) { await form.waitForTimeout(300); await form.screenshot({ path: `${shots}/pick.png` }) }
  await w.getByRole('button', { name: 'Zhang Xiaoyu_Resume.pdf' }).click()
  await until('英文名附件', () => form.locator('#cv').evaluate((e) => e.files[0]?.name === 'Zhang Xiaoyu_Resume.pdf'))
  step('上传框旁可直接选中文名或英文名版本')

  await form.locator('#wx').fill('xiaoyu_wx')
  await form.locator('#wx').blur()
  await clickPill(form)
  await w.getByText('xiaoyu_wx').waitFor()
  await w.getByRole('button', { name: '存进资料' }).click()
  await w.getByText('你补填的内容').waitFor({ state: 'detached' })
  await form.reload()
  await form.waitForTimeout(900)
  await clickPill(form)
  w = await widgetOf(form)
  await w.getByLabel('备注').fill('用英文回答')
  const again = calls.length
  await w.getByRole('button', { name: '填写' }).click()
  await w.getByRole('heading', { name: /^已填 \d+/ }).waitFor()
  assert.equal(await val('#wx'), 'xiaoyu_wx')
  assert.equal(await val('#pp'), 'E12345678')
  assert.equal(await val('#why'), 'I rebuilt a query service.')
  assert.equal(await val('#n'), '张晓雨')
  assert.ok(calls.slice(again).some((c) => c.user.includes('用户备注：用英文回答')))
  step('学习与备注：补填过的自动填上；按备注用英文作答')

  // 换人
  await m.getByRole('button', { name: '新建用户' }).click()
  await m.getByText('放点资料进来').waitFor()
  await say('我是王芳')
  await until('命名', async () => (await m.getByRole('textbox', { name: '名称', exact: true }).inputValue().catch(() => '')) === '王芳')
  await until('窗口跟着切换', async () => (await w.getByLabel('用户').locator('option:checked').textContent()) === '王芳')
  await w.getByRole('button', { name: '填写' }).click()
  await until('改填', async () => (await val('#n')) === '王芳')
  await w.getByRole('heading', { name: /^已填 \d+/ }).waitFor()
  assert.equal(await val('#mail'), '')
  assert.equal(await val('#wx'), '')
  assert.equal(await val('#pp'), '')
  assert.equal(await form.locator('#cv').evaluate((e) => e.files.length), 0)
  assert.equal(await form.locator('#combo span').textContent(), '上海')
  await w.getByText('这里还是上一位的内容').waitFor()
  await m.getByRole('tab', { name: /数据源/ }).click()
  await m.getByText('只给「王芳」用').waitFor()
  assert.equal(await m.locator('.list li').count(), 0)
  step('换用户：上一位的内容被清掉；数据源和记忆互不相通')

  // 解析
  const paper = await ctx.newPage()
  await paper.setContent('<h1>成绩单 王芳 PDF-7788</h1>')
  const pdf = await paper.pdf()
  await paper.setContent(`<h1>在读证明</h1><p>${'王芳就读于本校，'.repeat(12)}LONG9911</p>`)
  const long = await paper.pdf()
  const png = await paper.screenshot()
  await paper.close()
  const sent = async (mark, act) => { const k = calls.length; await act(); await until(mark, () => calls.slice(k).some((c) => c.user.includes(mark))) }
  await sent('PDF-7788', () => m.setInputFiles('input[type=file]', [{ name: '成绩单.pdf', mimeType: 'application/pdf', buffer: pdf }]))
  assert.ok(calls.some((c) => c.user.includes('PDF-7788') && c.user.includes('data:image/')))
  await sent('LONG9911', () => m.setInputFiles('input[type=file]', [{ name: '在读证明.pdf', mimeType: 'application/pdf', buffer: long }]))
  assert.ok(!calls.some((c) => c.user.includes('LONG9911') && c.user.includes('data:image/')), '有文字层的 PDF 不应发图片')
  await sent('data:image/', () => m.setInputFiles('input[type=file]', [{ name: '奖状.png', mimeType: 'image/png', buffer: png }]))
  step('解析：PDF 文字、扫描件、图片都能送到模型')

  // 公司
  await m.getByRole('button', { name: '新建用户' }).click()
  await m.getByText('放点资料进来').waitFor()
  await m.setInputFiles('input[type=file]', [{ name: 'IMG_0231.txt', mimeType: 'text/plain', buffer: Buffer.from('营业执照 杭州云帆数据有限公司') }])
  await m.getByText('公司或机构').waitFor()
  await m.getByRole('heading', { name: '产品' }).waitFor()
  await shot(m, 'org')
  await form.goto(`${base}/org.html`)
  await form.waitForTimeout(900)
  await clickPill(form)
  w = await widgetOf(form)
  const free = calls.length
  await w.getByRole('button', { name: '填写' }).click()
  await w.getByRole('heading', { name: /^已填/ }).waitFor()
  assert.deepEqual(await Promise.all([0, 1, 2, 3, 4, 5, 6].map((i) => val(`#f${i}`))), ['杭州云帆数据有限公司', '91330100MA2XXXXX0X', '陈立', '1000 万元', '2018-05-21', '杭州市西湖区文三路 1 号', '0571-88880000'])
  assert.equal(await form.locator('#lic').evaluate((e) => e.files[0]?.name), '杭州云帆数据有限公司_营业执照.txt')
  assert.equal(calls.length, free)
  if (shots) await form.screenshot({ path: `${shots}/widget-org.png` })
  step('公司：自动识别为机构，供应商登记表全部本地填好，没有消耗 token')

  // 网页自己嵌入填写窗口，什么也拿不到
  await form.goto(`${base}/job.html`)
  await form.evaluate((u) => { const f = document.createElement('iframe'); f.src = u; document.body.append(f) }, `${ext}/widget.html`)
  await form.waitForTimeout(800)
  const stolen = form.frames().find((f) => f.url().includes('widget.html'))
  assert.equal((await stolen?.locator('body').innerText().catch(() => ''))?.trim() ?? '', '')
  await form.reload()
  // 没有表单的页面不打扰，点工具栏图标才出现
  await sw.evaluate(async (u) => { const [t] = (await chrome.tabs.query({})).filter((x) => x.url?.startsWith(u)); chrome.action.onClicked.dispatch(t) }, `${base}/job.html`)
  w = await widgetOf(form)
  await w.getByRole('button', { name: '分析这个页面' }).click()
  await w.getByText('缺少 Go 经验').waitFor()
  step('没有表单时不打扰；从工具栏打开可分析页面；网页自行嵌入窗口拿不到内容')

  await m.goto(`${ext}/manage.html#usage`)
  await m.reload()
  await m.getByText('近 14 天每日 token').waitFor()
  await shot(m, 'usage')
  await m.goto(`${ext}/manage.html#backup`)
  await m.getByRole('button', { name: '导出备份' }).waitFor()
  await shot(m, 'backup')
  assert.deepEqual(errors, [])
  console.log('全部通过')
} catch (e) {
  console.error(e)
  const f = ctx.pages().flatMap((p) => p.frames()).find((x) => x.url().includes('widget.html'))
  if (f) console.error('填写窗口：', await f.locator('body').innerText().catch(() => ''))
  console.error('管理页：', (await ctx.pages().find((x) => x.url().includes('manage.html'))?.locator('main').innerText())?.slice(0, 900))
  console.error('页面错误：', errors)
  process.exitCode = 1
} finally {
  await ctx.close()
  server.close()
}
