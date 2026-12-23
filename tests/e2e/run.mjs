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
  category: '简历', title: '张晓雨的简历',
  basic: { name: '张晓雨', phone: '138-0000-1234', email: 'xiaoyu@example.com', gender: '女', birthday: '2001-03-09', nativePlace: '浙江杭州', politics: '团员', homepage: 'https://xiaoyu.dev', github: 'https://github.com/xiaoyu', expectedCity: '上海' },
  entries: [
    { type: 'education', school: '浙江大学', degree: '本科', major: '软件工程', startDate: '2019-09', endDate: '2023-06' },
    { type: 'education', school: '复旦大学', degree: '硕士', major: '计算机科学', startDate: '2023-09', endDate: '2026-06' },
    { type: 'internship', organization: '云帆数据', role: '后端实习生', startDate: '2024-06', endDate: '2024-09', description: ['重构查询服务，P99 延迟下降 40%'] },
    { type: 'award', title: '国家奖学金', date: '2022-10', level: '国家级' },
  ],
}
function answer(system, user) {
  if (system.includes('抽取')) return user.includes('李四') ? { category: '实习证明', title: '李四的实习证明', basic: { name: '李四' }, entries: [{ type: 'internship', organization: '别的公司' }] } : EXTRACTED
  if (system.includes('笔记片段')) return { a: Object.fromEntries([...user.matchAll(/^(\d+)\|护照/gm)].map((m) => [m[1], 'E12345678'])) }
  if (system.includes('对照个人资料')) return { summary: '后端岗位', match: ['有后端实习'], gap: ['缺少 Go 经验'], advice: ['补充 Go 项目'], draft: { subject: '应聘后端', body: '您好……' } }
  const a = {}
  for (const [, n, label] of user.matchAll(/^(\d+)\|([^|\n]*)/gm)) {
    if (/为什么/.test(label)) a[n] = '我在云帆数据实习时重构过查询服务，希望继续做后端。'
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
  if (path === '/form.html') return res.end(readFileSync(new URL('form.html', here)))
  if (path === '/frame.html') return res.end('<meta charset="utf-8"><label for="m">专业</label><input id="m">')
  if (path === '/job.html') return res.end(`<meta charset="utf-8"><title>后端工程师</title><main><h1>后端工程师</h1><p>${'负责查询服务的设计与开发，要求熟悉 Go。'.repeat(8)}</p></main>`)
  res.end('<h1>empty</h1>')
})
await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
const base = `http://127.0.0.1:${server.address().port}`

// ---- 浏览器 ----
const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'zt-')), { channel: 'chromium', headless: true, viewport: { width: 1180, height: 900 }, deviceScaleFactor: shots ? 2 : 1, args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`] })
const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'))
const ext = `chrome-extension://${new URL(sw.url()).host}`
ctx.setDefaultTimeout(8000)
const errors = []
ctx.on('weberror', (e) => errors.push(e.error().message))
const shot = async (p, name) => { if (shots) await p.screenshot({ path: `${shots}/${name}.png`, fullPage: true }) }
const step = (s) => console.log('✓', s)

try {
  const m = await ctx.newPage()
  m.on('dialog', (d) => d.accept())
  await m.goto(`${ext}/manage.html#model`)
  await m.getByLabel('接口地址').fill(base)
  await m.getByLabel('API Key').fill('sk-test')
  await m.getByLabel('模型', { exact: false }).last().focus()
  await m.waitForSelector('datalist option', { state: 'attached' })
  await m.getByLabel('模型', { exact: false }).last().fill('mock-small')
  await m.getByRole('button', { name: '保存并测试' }).click()
  await m.getByText('连接正常').waitFor()
  step('模型：列出可用模型，自动去掉不支持的参数后连接成功')

  await m.goto(`${ext}/manage.html#vault`)
  await m.getByLabel('信息库名称').fill('晓雨')
  await m.getByRole('button', { name: '创建' }).click()
  await m.setInputFiles('input[type=file]', [{ name: '简历.txt', mimeType: 'text/plain', buffer: Buffer.from('张晓雨 复旦大学') }])
  await m.locator('input[value="复旦大学"]').waitFor()
  await m.setInputFiles('input[type=file]', [{ name: '实习证明.txt', mimeType: 'text/plain', buffer: Buffer.from('兹证明李四在我司实习') }])
  await m.getByText('文件上的姓名是「李四」').waitFor()
  assert.equal(await m.locator('input[value="别的公司"]').count(), 0)
  const n = calls.length
  await m.setInputFiles('input[type=file]', [{ name: '又一份.txt', mimeType: 'text/plain', buffer: Buffer.from('张晓雨 复旦大学') }])
  await m.getByText('已经存过').waitFor()
  assert.equal(calls.length, n)
  step('信息库：文件解析入库；他人文件被拦下；重复文件不再花 token')
  // 让简历以 PDF 身份参与附件匹配
  await m.evaluate(() => new Promise((ok) => { const r = indexedDB.open('zhitian'); r.onsuccess = () => { const s = r.result.transaction('docs', 'readwrite').objectStore('docs'); s.getAll().onsuccess = (e) => { const d = e.target.result.find((x) => x.name === '简历.txt'); s.put({ ...d, name: '简历.pdf', mime: 'application/pdf' }).onsuccess = ok } } }))
  await m.reload()
  await m.getByRole('heading', { name: '教育经历' }).waitFor()
  await shot(m, 'vault')

  await m.goto(`${ext}/manage.html#source`)
  await m.getByLabel('MCP 地址').fill(`${base}/mcp`)
  await m.getByLabel('名称（可不填）').fill('Nootion')
  await m.getByLabel('访问令牌（可不填）').fill('nt_ok')
  await m.getByRole('button', { name: '连接' }).click()
  await m.getByRole('heading', { name: 'Nootion' }).waitFor()
  await m.getByLabel('搜索数据源').fill('护照')
  await m.getByRole('button', { name: '搜索' }).click()
  await m.getByText('证件信息').waitFor()
  await shot(m, 'source')
  step('数据源：连接、识别工具、搜索')

  const form = await ctx.newPage()
  await form.goto(`${base}/form.html`)
  const panel = await ctx.newPage()
  await panel.setViewportSize({ width: 380, height: 820 })
  // 侧边栏在测试里以普通标签页打开，把「当前标签页」指向表单
  await panel.addInitScript((url) => {
    const q = chrome.tabs?.query.bind(chrome.tabs)
    if (q) chrome.tabs.query = async (o) => (o.active ? (await q({})).filter((t) => t.url?.startsWith(url)) : q(o))
  }, base)
  await panel.goto(`${ext}/panel.html`)
  await panel.getByRole('button', { name: '一键填写' }).waitFor()
  await shot(panel, 'panel-before')
  const before = calls.length
  await panel.getByRole('button', { name: '一键填写' }).click()
  await panel.getByText(/^已填 \d+/).waitFor({ timeout: 20000 })
  await shot(panel, 'panel-after')
  await shot(form, 'form-after')

  const val = (s) => form.locator(s).inputValue()
  const got = {
    n: await val('#n'), phone: await val('#phone'), mail: await val('#mail'), bd: await val('#bd'), np: await val('#np'), pol: await val('#pol'), ctl: await val('#ctl'), pp: await val('#pp'),
    s1: await val('#s1'), d1: await val('#d1'), a1: await val('#a1'), b1: await val('#b1'), s2: await val('#s2'), d2: await val('#d2'), a2: await val('#a2'), b2: await val('#b2'),
    gender: await form.locator('input[name=g]').nth(1).isChecked(), combo: await form.locator('#combo span').textContent(), why: await val('#why'),
    gh: await form.locator('#gh').inputValue(), major: await form.frameLocator('iframe').locator('#m').inputValue(), cv: await form.locator('#cv').evaluate((e) => e.files[0]?.name),
  }
  assert.deepEqual(got, {
    n: '张晓雨', phone: '13800001234', mail: 'xiaoyu@example.com', bd: '2001-03-09', np: '浙江杭州', pol: '共青团员', ctl: 'https://xiaoyu.dev', pp: 'E12345678',
    s1: '复旦大学', d1: '硕士研究生', a1: '2023-09', b1: '2026-06', s2: '浙江大学', d2: '大学本科', a2: '2019-09', b2: '2023-06',
    gender: true, combo: '上海', why: '我在云帆数据实习时重构过查询服务，希望继续做后端。', gh: 'https://github.com/xiaoyu', major: '计算机科学', cv: '简历.pdf',
  })
  step(`填写：${Object.keys(got).length} 类控件全部正确（含受控组件、自定义下拉、Shadow DOM、iframe、附件）`)
  const skipped = { wx: await val('#wx'), en: await val('#en'), ep: await val('#ep'), code: await val('#code'), pw: await val('#pw'), hp: await val('#hp') }
  assert.deepEqual(Object.values(skipped), ['', '', '', '', '', ''])
  assert.equal(await form.locator('#agree').isChecked(), false)
  assert.equal(await form.locator('input[name=adj]:checked').count(), 0)
  assert.ok(!calls.some((c) => c.p === 'SUBMITTED'))
  step('克制：紧急联系人、验证码、密码、蜜罐、隐私勾选都没有动，也没有提交')

  const fill = calls.slice(before).filter((c) => !c.rejected && c.system.includes('网页表单'))
  assert.equal(fill.length, 1)
  assert.ok(fill[0].user.includes('127.0.0.1') && !/学校名称|手机号码/.test(fill[0].user))
  assert.ok(fill[0].user.length < 1800, `提示过长 ${fill[0].user.length}`)
  assert.ok(mcpCalls.filter((c) => c.method === 'tools/call').every((c) => ['search', 'read_page'].includes(c.params.name)))
  step(`省 token：只有 1 次匹配请求，正文 ${fill[0].user.length} 字符，不含本地已解决的字段`)

  await panel.getByRole('button', { name: '全部存入' }).click()
  await form.locator('#wx').fill('xiaoyu_wx')
  await form.locator('#wx').blur()
  await panel.getByText('xiaoyu_wx').waitFor()
  await panel.getByRole('button', { name: '全部存入' }).click()
  await panel.getByText('存进信息库').waitFor({ state: 'detached' })
  await form.reload()
  await panel.getByRole('button', { name: '一键填写' }).waitFor()
  const again = calls.length
  await panel.getByRole('button', { name: '一键填写' }).click()
  await panel.getByText(/^已填 \d+/).waitFor()
  assert.equal(await val('#wx'), 'xiaoyu_wx')
  assert.equal(await val('#pp'), 'E12345678')
  assert.equal(await form.locator('#combo span').textContent(), '上海')
  step(`学习：补填与数据源找到的内容存入后，第二次自动填上（模型请求 ${calls.slice(again).filter((c) => !c.rejected).length} 次）`)

  // 换人
  await m.goto(`${ext}/manage.html#vault`)
  await m.reload()
  await m.getByRole('button', { name: '新建' }).click()
  await m.getByLabel('信息库名称').fill('妈妈')
  await m.getByRole('button', { name: '创建' }).click()
  await m.getByText('内容自动整理进「妈妈」').waitFor()
  await m.locator('.kv label', { hasText: '姓名' }).locator('input').fill('王芳')
  await m.locator('.kv label', { hasText: '姓名' }).locator('input').blur()
  await panel.getByLabel('当前信息库：妈妈，点击切换').waitFor()
  // 切换后原内容仍在页面上，需要能直接改填
  await panel.getByRole('button', { name: '填写' }).first().click()
  await panel.getByText(/^已填 \d+/).waitFor()
  assert.equal(await val('#n'), '王芳')
  assert.equal(await val('#mail'), '')
  assert.equal(await val('#wx'), '')
  assert.equal(await form.locator('#cv').evaluate((e) => e.files.length), 0)
  assert.equal(await form.locator('#combo span').textContent(), '上海')
  await panel.getByText('这里还是上一位的内容').waitFor()
  step('切换信息库：上一位的内容被清掉；清不掉的下拉框明确提示')

  // 真实 PDF、扫描件与数据源导入（原件一并保存）
  const paper = await ctx.newPage()
  await paper.setContent('<h1>成绩单 王芳 PDF-7788</h1>')
  const pdf = await paper.pdf()
  await paper.setContent(`<h1>在读证明</h1><p>${'王芳就读于本校，'.repeat(12)}LONG9911</p>`)
  const long = await paper.pdf()
  const png = await paper.screenshot()
  await paper.close()
  const sent = async (mark, act) => { const k = calls.length; await act(); for (let i = 0; i < 80 && !calls.slice(k).some((c) => c.user.includes(mark)); i++) await m.waitForTimeout(100); assert.ok(calls.slice(k).some((c) => c.user.includes(mark)), `没有发出 ${mark}`) }
  await sent('PDF-7788', () => m.setInputFiles('input[type=file]', [{ name: '成绩单.pdf', mimeType: 'application/pdf', buffer: pdf }]))
  assert.ok(calls.some((c) => c.user.includes('PDF-7788') && c.user.includes('data:image/')))
  await sent('LONG9911', () => m.setInputFiles('input[type=file]', [{ name: '在读证明.pdf', mimeType: 'application/pdf', buffer: long }]))
  assert.ok(!calls.some((c) => c.user.includes('LONG9911') && c.user.includes('data:image/')), '有文字层的 PDF 不应发图片')
  await sent('data:image/', () => m.setInputFiles('input[type=file]', [{ name: '奖状.png', mimeType: 'image/png', buffer: png }]))
  await m.goto(`${ext}/manage.html#source`)
  await m.reload()
  await m.getByLabel('搜索数据源').fill('护照')
  await m.getByRole('button', { name: '搜索' }).click()
  await m.getByLabel(/证件信息/).check()
  await sent('E12345678', () => m.getByRole('button', { name: '导入所选' }).click())
  step('解析：PDF 文字、图片、数据源页面都能送到模型')

  await form.goto(`${base}/job.html`)
  await panel.getByRole('button', { name: '分析这个页面' }).click()
  await panel.getByText('缺少 Go 经验').waitFor()
  step('无表单页面：分析契合点')

  await m.goto(`${ext}/manage.html#model`)
  await m.reload()
  await m.getByText('Token 用量').waitFor()
  await shot(m, 'model')
  await m.getByRole('button', { name: 'Anthropic 兼容' }).click()
  await m.getByLabel('接口地址').fill(`${base}/v1/messages`)
  await m.getByLabel('API Key').fill('ak')
  await m.getByLabel('模型', { exact: false }).last().fill('claude-x')
  await m.getByRole('button', { name: '保存并测试' }).click()
  await m.getByText('连接正常（测试用了 65 tokens）').waitFor()
  assert.equal(calls.at(-1).key, 'ak')
  step('Anthropic 协议')
  await m.goto(`${ext}/manage.html#data`)
  await shot(m, 'data')
  assert.deepEqual(errors, [])
  console.log('全部通过')
} catch (e) {
  console.error(e)
  const [p] = ctx.pages().filter((x) => x.url().includes('panel.html'))
  if (p) console.error('侧边栏：', await p.locator('body').innerText())
  console.error('管理页：', (await ctx.pages().find((x) => x.url().includes('manage.html'))?.locator('main').innerText())?.slice(0, 900))
  console.error('页面错误：', errors)
  process.exitCode = 1
} finally {
  await ctx.close()
  server.close()
}
