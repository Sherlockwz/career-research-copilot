// 端到端：真实 Chromium 加载 dist/，配合本地模拟的模型接口与 MCP 服务。
// 需要 Playwright：npm i --no-save playwright && npx playwright install chromium
import assert from 'node:assert/strict'
import { strFromU8, unzipSync } from 'fflate'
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
const extra = []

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
    if (/换了号码/.test(user)) return { kind: 'person', category: '其他', title: '名片', basic: { name: '张晓雨', phone: '139-9999-0000', wechat: 'xy_card' }, ask: [{ q: '名片背面的英文名是你的吗？', options: ['是我的', '不是'], about: 'Rain Zhang' }] }
    return user.includes('李四') ? { category: '实习证明', title: '实习证明', basic: { name: '李四' }, entries: [{ type: 'internship', organization: '别的公司' }] } : EXTRACTED
  }
  if (system.includes('你维护一份')) {
    if (/我的回答：是我的/.test(user)) return { set: { 'basic.nameEn': 'Rain Zhang' } }
    if (/专业写错了/.test(user)) return /我的回答/.test(user) ? { set: { 'education.0.major': '人工智能' } } : { ask: [{ q: '哪一段的专业写错了？', options: ['复旦大学（硕士）', '浙江大学（本科）'] }, { q: '正确的专业是什么？', options: [] }] }
    if (/王芳/.test(user)) return { kind: 'person', nameEn: 'Wang Fang', set: { 'basic.name': '王芳' } }
    if (/去 Nootion 找护照/.test(user)) return /E12345678/.test(user) ? { set: { 'basic.passport': 'E12345678' } } : { search: ['护照'] }
    return { set: { 'basic.phone': '13911112222' }, add: [{ type: 'certificate', title: '软考高级' }] }
  }
  if (system.includes('从笔记目录里挑')) return { pick: [...user.matchAll(/^(\d+)\|(.*)$/gm)].filter((m) => /证件/.test(m[2])).map((m) => +m[1]) }
  if (system.includes('字段名。给每一个起')) return { a: Object.fromEntries([...user.matchAll(/^(\d+)\|(.*)$/gm)].map((m) => [m[1], /residency/.test(m[2]) ? '是否中国居民' : ''])) }
  if (system.includes('合并进去')) return { markdown: '# 旧内容\n合并好的内容，熟悉 Go' }
  if (system.includes('数据库的一行')) return { values: { 岗位: '后端工程师', 状态: '感兴趣', 截止: '2026-11-15', 薪资: '两万', 编的列: 'x' }, markdown: '熟悉 Go' }
  if (system.includes('便于以后查阅的笔记')) return { title: '后端工程师岗位', markdown: `${/图片1：系统架构/.test(user) && !/图片2/.test(user) ? '' : '占位不对'}## 架构\n\n[[图片1：系统架构]]\n\n## 要求\n- 熟悉 Go` }
  if (system.includes('只有片段')) return { a: Object.fromEntries([...user.matchAll(/^(\d+)\|护照/gm)].map((m) => [m[1], 'E12345678'])), keep: [...user.matchAll(/^(\d+)\|护照/gm)].map((m) => +m[1]) }
  if (system.includes('读一个网页，说清楚')) return { about: 'apply', summary: '后端岗位', points: ['杭州'] }
  if (system.includes('按“用户说明”决定留下')) return { markdown: '### 建议\n- 补充 Go 项目' }
  if (system.includes('对照个人资料')) return { summary: '后端岗位', match: ['有后端实习'], gap: ['缺少 Go 经验'], advice: ['补充 Go 项目'], draft: { subject: '应聘后端', body: '您好……' } }
  const a = {}, q = {}
  for (const [, n, label] of user.matchAll(/^(\d+)\|([^|\n]*)/gm)) {
    if (/^why/i.test(label)) q[n] = ['I rebuilt a query service.', 'I want to build backends.']
    if (/^major/i.test(label)) a[n] = ['Computer Science', '@education.0.major']
    if (/^nearest/i.test(label)) q[n] = [['Shanghai', '@basic.expectedCity'], 'Hangzhou']
    if (/^passport|^detailed address/i.test(label)) a[n] = 'China 99887766'
    if (/为什么/.test(label)) a[n] = /用英文/.test(user) ? 'I rebuilt a query service.' : '我在云帆数据实习时重构过查询服务，希望继续做后端。'
    if (/意向工作地/.test(label)) a[n] = '@basic.expectedCity'
    if (/代号/.test(label)) a[n] = '@basic.不存在'
  }
  return { a, q }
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
    // 小模型头一次常常只说一句话，不给 JSON
    if (/简历最终版/.test(JSON.stringify(u)) && !calls.garbled) { calls.garbled = true; return send({ choices: [{ finish_reason: 'stop', message: { content: '好的，我先看一下这份简历的内容……' } }], usage: {} }) }
    const reply = '```json\n' + JSON.stringify(answer(j.messages[0].content, typeof u === 'string' ? u : u.at(-1).text)) + '\n```'
    if (j.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const push = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`)
      // 写到一半不动了的模型：只能由用户停下来
      if (/慢吞吞/.test(JSON.stringify(u))) { push({ choices: [{ delta: { content: '{"basic":{"name":"张晓雨"},"entries":[{"type":"award","title":"三好学生"' } }] }); res.on('close', () => calls.push({ p: 'CLOSED', user: '', system: '' })); return }
      for (let i = 0; i < reply.length; i += 40) push({ choices: [{ delta: { content: reply.slice(i, i + 40) } }] })
      push({ choices: [{ delta: {}, finish_reason: 'stop' }] })
      push({ choices: [], usage: { prompt_tokens: 900, completion_tokens: 120, prompt_tokens_details: { cached_tokens: 300 } } })
      return res.end('data: [DONE]\n\n')
    }
    return send({ choices: [{ finish_reason: 'stop', message: { content: '```json\n' + JSON.stringify(answer(j.messages[0].content, typeof u === 'string' ? u : u.at(-1).text)) + '\n```' } }], usage: { prompt_tokens: 900, completion_tokens: 120, prompt_tokens_details: { cached_tokens: 300 } } })
  }
  if (path === '/v1/messages') {
    const j = JSON.parse(body)
    calls.push({ p: 'anthropic', key: req.headers['x-api-key'], user: JSON.stringify(j.messages[0].content), system: j.system[0].text })
    return send({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(answer(j.system[0].text, typeof j.messages[0].content === 'string' ? j.messages[0].content : '')) }], usage: { input_tokens: 50, cache_read_input_tokens: 10, output_tokens: 5 } })
  }
  // 要授权才能用的自建服务：标准 OAuth，先登记再跳转到它自己的同意页
  if (path.startsWith('/.well-known/oauth-protected-resource')) return send({ resource: `${base}/mcp`, authorization_servers: [base] })
  if (path.startsWith('/.well-known/oauth-authorization-server')) return send({ issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, registration_endpoint: `${base}/register`, scopes_supported: ['read', 'write'], code_challenge_methods_supported: ['S256'] })
  if (path === '/register') { res.writeHead(201, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ client_id: 'c1', redirect_uris: JSON.parse(body).redirect_uris })) }
  // 没登录时先登录，而且登录完落在首页，不回授权页
  if (path === '/authorize' && !/in=1/.test(req.headers.cookie ?? '')) { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<meta charset="utf-8"><a id="in" href="/signed">登录</a>') }
  if (path === '/signed') { res.writeHead(302, { location: '/', 'set-cookie': 'in=1; Path=/' }); return res.end() }
  if (path === '/authorize') { const q = new URL(req.url, base).searchParams; res.writeHead(200, { 'content-type': 'text/html' }); return res.end(`<meta charset="utf-8"><h1>允许顺手访问吗</h1><p id="scope">${q.get('scope')}</p><a id="ok" href="${q.get('redirect_uri')}?code=k1&state=${q.get('state')}">允许</a>`) }
  if (path === '/token') return send({ access_token: 'nt_ok', refresh_token: 'r1', expires_in: 3600, token_type: 'Bearer' })
  if (path === '/mcp') {
    if (req.headers.authorization !== 'Bearer nt_ok') { res.writeHead(401, { 'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` }); return res.end('{}') }
    const j = JSON.parse(body)
    mcpCalls.push(j)
    if (j.id === undefined) { res.writeHead(202); return res.end() }
    const text = (o) => ({ content: [{ type: 'text', text: typeof o === 'string' ? o : JSON.stringify(o) }] })
    const result = j.method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'nootion' } }
      : j.method === 'tools/list' ? { tools: [
        { name: 'search', annotations: { readOnlyHint: true }, inputSchema: { properties: { query: { type: 'string' } } } },
        { name: 'read_page', annotations: { readOnlyHint: true }, inputSchema: { properties: { pageId: { type: 'string' } }, required: ['pageId'] } },
        { name: 'list_spaces', annotations: { readOnlyHint: true }, inputSchema: { properties: {} } },
        { name: 'list_pages', annotations: { readOnlyHint: true }, inputSchema: { properties: { spaceId: { type: 'string' } }, required: ['spaceId'] } },
        { name: 'create_page', annotations: { readOnlyHint: false }, inputSchema: { properties: { spaceId: { type: 'string' }, title: { type: 'string' }, markdown: { type: 'string' }, parentId: { type: 'string' } }, required: ['spaceId', 'title'] } },
        { name: 'update_page', annotations: { readOnlyHint: false }, inputSchema: { properties: { pageId: {} } } },
        ...Object.entries({ append_to_page: ['pageId', 'markdown'], replace_page_content: ['pageId', 'markdown'], attach_file: ['pageId', 'filename', 'mimeType', 'data'], get_database: ['databaseId'], query_database: ['databaseId'], add_database_row: ['databaseId', 'values'], update_database_row: ['databaseId', 'rowId', 'values'], delete_database_row: ['databaseId', 'rowId'] }).map(([name, req]) => ({ name, annotations: { readOnlyHint: /^(get|query)/.test(name) }, inputSchema: { properties: Object.fromEntries([...req, ...(name === 'add_database_row' ? ['markdown'] : []), ...(name === 'attach_file' ? ['column'] : [])].map((x) => [x, { type: 'string' }])), required: req } }))] }
      : j.params.name === 'get_database' ? text({ id: 'db1', title: '投递记录', columns: [{ name: '岗位', type: 'title' }, { name: '状态', type: 'select', options: ['感兴趣', '已投递'] }, { name: '截止', type: 'date' }, { name: '薪资', type: 'number' }] })
      : j.params.name === 'query_database' ? text({ rows: [{ id: 'r9', title: '旧岗位' }], total: 1 })
      : j.params.name === 'add_database_row' ? text({ id: 'row1', title: '后端工程师' })
      : /^(append|replace|attach|update_database)/.test(j.params.name) ? text({ id: 'ok' })
      : j.params.name === 'list_spaces' ? text([{ id: 's1', name: '晓雨的空间' }])
      : j.params.name === 'list_pages' ? text([{ id: 'p1', title: '证件信息', parentId: null }, { id: 'p2', title: '菜谱', parentId: null }, { id: 'p21', title: '川菜', parentId: 'p2' }, { id: 'db1', title: '投递记录', kind: 'database', parentId: null }, ...extra])
      : j.params.name === 'create_page' ? text({ id: 'new1', url: `${base}/page/new1`, title: j.params.arguments.title })
      : j.params.name === 'search' ? text(/护照/.test(j.params.arguments.query) ? [{ id: 'p1', title: '证件信息', kind: 'page', snippet: '\u0001护照\u0002号' }] : [])
      : text('{"title":"证件信息"}\n\n张晓雨 护照号：E12345678，有效期至 2031-01\n\n[护照扫描件.txt](/api/attachments/att-1)')
    // 与 Nootion 一致：首次 tools/call 以事件流返回，先推一条通知
    if (j.method === 'tools/call') { res.writeHead(200, { 'content-type': 'text/event-stream' }); return res.end(`event: message\ndata: {"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\n\nevent: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: j.id, result })}\n\n`) }
    return send({ jsonrpc: '2.0', id: j.id, result }, { 'mcp-session-id': 's1' })
  }
  if (path.endsWith('.svg')) { res.writeHead(200, { 'content-type': 'image/svg+xml' }); return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="220"><rect width="400" height="220" fill="#2f7d6b"/><circle cx="200" cy="110" r="70" fill="#f0c75e"/></svg>') }
  if (path === '/submitted') calls.push({ p: 'SUBMITTED' })
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  if (path === '/home') return res.end(`<meta charset="utf-8"><title>晓雨的主页</title><main><h1>张晓雨</h1><p>${'个人主页内容，论文与项目。'.repeat(40)}</p></main>`)
  if (path === '/login') return res.end('<meta charset="utf-8"><label>邮箱<input name="email"></label><label>密码<input type="password"></label>')
  if (path === '/org.html') return res.end('<meta charset="utf-8"><h1>供应商登记</h1>' + ['公司名称', '统一社会信用代码', '法定代表人', '注册资本', '成立日期', '注册地址', '联系电话'].map((x, i) => `<p><label for="f${i}">${x}</label><input id="f${i}"></p>`).join('') + '<p><label for="lic">营业执照</label><input id="lic" type="file" accept=".pdf,.txt"></p>')
  if (path === '/form.html') return res.end(readFileSync(new URL('form.html', here)))
  if (path === '/en.html') return res.end(`<!doctype html><meta charset="utf-8"><title>Travel reimbursement application</title><style>body{font:14px sans-serif;max-width:860px;margin:30px auto}.r{display:grid;grid-template-columns:200px 1fr;margin:14px 0}</style>${[['sn', 'Surname'], ['gn', 'Given Name'], ['cn', 'Name in Chinese (eg. 张三)'], ['ph', 'Mobile phone'], ['ad', 'Detailed Address'], ['mj', 'Major'], ['ct', 'Nearest airport'], ['pn', 'Passport No.']].map(([i, l]) => `<div class="r"><label for="${i}">${l}</label><input id="${i}"></div>`).join('')}<div class="r"><label for="wy">Why do you apply?</label><textarea id="wy"></textarea></div><div class="r"><span>Abstract</span><div id="up"><input readonly id="shown" style="width:260px"><button type="button" id="browse">Browse</button><input type="file" id="hid" style="display:none"><span id="tip" style="margin-left:8px">The file must be uploaded in PDF format, no more than 10 MB.</span></div></div><script>const h=document.getElementById('hid');document.getElementById('browse').onclick=()=>h.click();h.onchange=()=>{document.getElementById('shown').value=h.files[0]?.name??''}</script>`)
  if (path === '/frame.html') return res.end('<meta charset="utf-8"><label for="m">专业</label><input id="m">')
  if (path === '/job.html') return res.end(`<meta charset="utf-8"><title>后端工程师</title><main><h1>后端工程师</h1><figure><img src="/pic.svg" width="400" height="220"><figcaption>系统架构</figcaption></figure><a href="/other"><img src="/more.svg" width="400" height="220" alt="推荐阅读"></a><img src="/logo.svg" class="logo" width="200" height="120"><p>${'负责查询服务的设计与开发，要求熟悉 Go。'.repeat(8)}</p></main>`)
  res.end('<h1>empty</h1>')
})
await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
const base = `http://127.0.0.1:${server.address().port}`

// ---- 浏览器 ----
const launch = (profile, dir) => chromium.launchPersistentContext(profile, { channel: 'chromium', headless: true, viewport: null, args: ['--window-size=1440,900', ...(shots ? ['--force-device-scale-factor=2'] : []), `--disable-extensions-except=${dir}`, `--load-extension=${dir}`] })
const ctx = await launch(mkdtempSync(join(tmpdir(), 'zt-')), dist)
const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'))
const ext = `chrome-extension://${new URL(sw.url()).host}`
ctx.setDefaultTimeout(8000)
const errors = []
ctx.on('weberror', (e) => errors.push(e.error().message))
const shot = async (p, name) => { if (!shots) return; await p.waitForTimeout(450); await p.screenshot({ path: `${shots}/${name}.png`, fullPage: false }) }
const step = (s) => console.log('✓', s)

// 按钮和窗口都在封闭的 Shadow DOM 里，只能像真人一样按坐标点
const clickPill = async (p) => { const [width, height] = await p.evaluate(() => [innerWidth, innerHeight]); await p.mouse.click(width - 90, height - 42) }
const widgetOf = async (p) => { for (let i = 0; i < 80; i++) { const f = p.frames().find((x) => x.url().includes('widget.html')); if (f) { await p.waitForTimeout(400); return f } await p.waitForTimeout(100) } throw new Error('填写窗口没有打开') }
const until = async (what, fn) => { for (let i = 0; i < 80; i++) { if (await fn()) return; await new Promise((ok) => setTimeout(ok, 100)) } throw new Error(`等不到：${what}`) }

try {
  const m = await ctx.newPage()
  await m.goto(`${ext}/manage.html#model`)
  await m.getByRole('heading', { name: '添加接口' }).waitFor()
  await shot(m, 'model-empty')
  const connectModel = async (button, address, key) => {
    if (button) await m.getByRole('button', { name: button }).click()
    const d = m.locator('form.form')
    await d.getByLabel('地址').fill(address)
    await d.getByLabel('API Key').fill(key)
    if (button) await shot(m, 'model-form')
    await d.getByRole('button', { name: '连接', exact: true }).click()
    await d.waitFor({ state: 'detached' })
  }
  await connectModel('', base, 'sk-test')
  await connectModel('添加另一个接口', `${base}/v1/messages`, 'ak')
  assert.equal(await m.getByRole('radio').count(), 0, '模型页只列出有哪些模型')
  assert.equal(await m.locator('.models [role=listitem]').count(), 4)
  assert.equal(await m.getByText('常用模型').count(), 0)
  await shot(m, 'model')
  step('模型：填地址和 Key 就连上，列表自动取回')

  await m.goto(`${ext}/manage.html`)
  await m.reload()
  const dock = m.locator('.dock')
  await dock.getByLabel('添加资料').waitFor()
  await shot(m, 'empty')
  // 面板、输入框、标签栏的位置和大小在整个过程中都不能变
  const still = () => m.evaluate(() => ['.dock', '.write', '.write textarea', '.dock > header', '.feed', '.page .tabs', '.head'].map((q) => { const r = document.querySelector(q).getBoundingClientRect(); return [q, r.x, r.y, r.width, r.height].map((x) => (typeof x === 'number' ? Math.round(x) : x)).join(' ') }))
  const frame = await still()
  const steady = async (when) => assert.deepEqual(await still(), frame, `布局动了：${when}`)
  const chooseModel = async (root, q) => { await root.getByRole('button', { name: '模型' }).click(); await root.getByRole('combobox', { name: '搜索模型' }).fill(q); await root.getByRole('option', { name: q }).first().click() }
  const file = (name, text) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(text) })
  const drop = (...fs) => m.setInputFiles('.write input[type=file]', fs)
  const go = () => dock.locator('.write .btn.main').click()

  await drop(file('简历最终版(3).txt', '张晓雨 复旦大学'), file('只看一眼.txt', '张晓雨 换了号码 名片'))
  await dock.getByRole('button', { name: '整理 2 份' }).waitFor()
  await steady('放进文件')
  assert.equal(calls.length, 0)
  await dock.getByLabel('只看一眼.txt 的备注').fill('这是名片')
  await dock.getByRole('checkbox').nth(1).uncheck()
  await shot(m, 'staged')
  await dock.getByRole('button', { name: '移走 只看一眼.txt' }).click()
  await dock.getByRole('button', { name: '整理 1 份' }).waitFor()
  await go()
  await steady('等模型')
  await chooseModel(dock, 'mock-small')
  await m.getByText('复旦大学').first().waitFor()
  await steady('读完文件')
  assert.ok(calls.garbled, '第一次返回的不是 JSON 时应自动重来')
  assert.equal(await m.getByRole('textbox', { name: '用户名' }).inputValue(), '张晓雨')
  await dock.getByRole('button', { name: /^教育经历 \/ 复旦大学/ }).click()
  await m.locator('.slip.flash').waitFor()
  await shot(m, 'review')
  const tall = () => m.locator('.facts').evaluate((e) => e.offsetHeight)
  const h = await tall()
  await dock.getByRole('button', { name: '全部接受' }).click()
  await dock.locator('.turn').waitFor({ state: 'detached' })
  assert.equal(await tall(), h)
  assert.equal(await m.locator('.page .new').count(), 0)
  await steady('全部接受')
  step('文件：批量放入、先写备注再整理；改动逐条列出，点一下跳到资料里')

  await m.getByRole('textbox', { name: '用户名' }).fill('晓雨-求职')
  await m.getByRole('textbox', { name: '用户名' }).press('Enter')
  await m.locator('.rail').getByText('晓雨-求职').waitFor()
  assert.equal(await m.getByRole('textbox', { name: '姓名', exact: true }).inputValue(), '张晓雨')
  assert.deepEqual(await m.locator('.title').evaluate((e) => [e.tagName, e.scrollHeight <= e.clientHeight + 1]), ['INPUT', true])
  step('用户名和填表用的姓名分开，改用户名不影响姓名')

  await drop(file('实习证明.txt', '兹证明李四在我司实习'), file('名片.txt', '张晓雨 换了号码 名片'))
  await dock.getByLabel('名片.txt 的备注').fill('去年印的名片')
  await dock.getByRole('checkbox').nth(1).uncheck()
  await go()
  await dock.getByText('文件上的名字是「李四」').waitFor()
  await dock.getByText('手机号，「名片.txt」里写的和现有资料不一样').waitFor()
  await dock.getByText('名片背面的英文名是你的吗').waitFor()
  assert.ok(calls.some((c) => c.user.includes('去年印的名片')))
  assert.equal(await m.getByText('别的公司').count(), 0)
  assert.equal(await m.getByRole('textbox', { name: '手机号', exact: true }).inputValue(), '138-0000-1234')
  await shot(m, 'ask')
  await dock.getByLabel('内容不要').check()
  await dock.getByLabel('换成新的：139-9999-0000').check()
  await dock.getByLabel('是我的', { exact: true }).check()
  await steady('回答问题')
  await m.emulateMedia({ colorScheme: 'dark' })
  await dock.getByRole('button', { name: '提交回答' }).nth(1).scrollIntoViewIfNeeded()
  await shot(m, 'answer-dark')
  await m.emulateMedia({ colorScheme: 'light' })
  assert.equal(await dock.locator('.turn').count(), 2, '一份文件一段')
  await dock.getByRole('button', { name: '提交回答' }).nth(1).click()
  await until('冲突按选择改', async () => (await m.getByRole('textbox', { name: '手机号', exact: true }).inputValue()) === '139-9999-0000')
  await until('模型按回答改', async () => (await m.getByRole('textbox', { name: '英文名', exact: true }).inputValue()) === 'Rain Zhang')
  await dock.getByRole('button', { name: '提交回答' }).click()
  await dock.getByRole('button', { name: '全部拒绝' }).click()
  await m.getByRole('dialog').getByRole('button', { name: '全部拒绝' }).click()
  await until('还原', async () => (await m.getByRole('textbox', { name: '英文名', exact: true }).inputValue()) === 'Zhang Xiaoyu')
  assert.equal(await m.getByRole('textbox', { name: '微信号', exact: true }).count(), 0)
  await m.getByRole('tab', { name: /^文件/ }).first().click()
  assert.equal(await m.locator('.nodes .node-b[title]').count(), 2)
  await m.getByRole('tab', { name: '资料' }).click()
  step('提问：名字不符、内容冲突、模型拿不准都先问；不留原件的读完就删')

  const n = calls.length
  await drop(file('又一份.txt', '张晓雨 复旦大学'))
  await m.getByText('已经存过').waitFor()
  assert.equal(calls.length, n)
  const say = async (t) => { await m.getByRole('textbox', { name: '添加资料' }).fill(t); await go() }
  await say('手机号换成 13911112222，刚拿了软考高级')
  await dock.getByText('139-9999-0000').waitFor()
  await dock.locator('.diff', { hasText: '软考高级' }).getByRole('button', { name: /^接受/ }).click()
  await dock.locator('.diff', { hasText: '13911112222' }).getByRole('button', { name: /^拒绝/ }).click()
  await until('拒绝后还原', async () => (await m.getByRole('textbox', { name: '手机号', exact: true }).inputValue()) === '139-9999-0000')
  await m.locator('.page').getByText('软考高级').waitFor()
  await say('专业写错了')
  await dock.getByLabel('复旦大学（硕士）').check()
  await dock.getByLabel('正确的专业是什么？ 自己写').fill('人工智能')
  await dock.getByRole('button', { name: '提交回答' }).click()
  await m.locator('.page').getByText('人工智能').waitFor()
  await dock.getByRole('button', { name: '全部拒绝' }).click()
  await m.getByRole('dialog').getByRole('button', { name: '全部拒绝' }).click()
  await steady('一句话修改')
  // 只为后面的断言把手机号改回来
  await m.getByRole('textbox', { name: '手机号', exact: true }).fill('138-0000-1234')
  await m.getByRole('textbox', { name: '手机号', exact: true }).blur()
  // 读得很慢时：别的都照常能用，随时能停
  await drop(file('慢.txt', '张晓雨 慢吞吞'))
  await go()
  await dock.getByText(/找到 \d 项，三好学生/).waitFor()
  await shot(m, 'reading')
  await steady('正在读')
  await say('手机号换成 13911112222，刚拿了软考高级')
  await dock.locator('.diff', { hasText: '13911112222' }).getByRole('button', { name: /^拒绝/ }).click()
  await dock.getByRole('button', { name: '停止 慢.txt' }).click()
  await dock.getByLabel('慢.txt 的备注').waitFor()
  await until('请求真的断了', () => calls.some((c) => c.p === 'CLOSED'))
  await dock.getByRole('button', { name: '移走 慢.txt' }).click()
  step('读文件：看得到进度，读的时候别的都能做，随时能停')

  // 标题：能改；从网页存来的自动认、自动起短名
  await m.getByRole('textbox', { name: '政治面貌 的标题' }).fill('党团身份')
  await m.getByRole('textbox', { name: '政治面貌 的标题' }).blur()
  await m.getByRole('textbox', { name: '党团身份', exact: true }).waitFor()
  const put = (f) => m.evaluate((x) => new Promise((ok) => { const r = indexedDB.open('zhitian'); r.onsuccess = () => { const s = r.result.transaction('vaults', 'readwrite').objectStore('vaults'); s.getAll().onsuccess = (e) => { const v = e.target.result[0]; Object.assign(v.groups.find((g) => g.type === 'basic').fields, x); v.updatedAt = Date.now(); s.put(v).onsuccess = () => ok() } } }), f)
  await put({ 'Do you have Chinese residency?': 'Yes', 'Ethnic Group': '汉族' })
  await m.reload()
  await until('认出民族', async () => (await m.getByRole('textbox', { name: '民族', exact: true }).inputValue().catch(() => '')) === '汉族')
  await until('起短名', async () => (await m.getByRole('textbox', { name: '是否中国居民', exact: true }).inputValue().catch(() => '')) === 'Yes')
  await m.locator('[data-k="phone"] .src').hover()
  await m.locator('.src-pop', { hasText: '手动更新' }).waitFor()
  if (shots) await m.screenshot({ path: `${shots}/run-hand.png` })
  await m.mouse.move(2, 2)
  await m.getByRole('textbox', { name: '党团身份 的标题' }).fill('政治面貌')
  await m.getByRole('textbox', { name: '党团身份 的标题' }).blur()
  await m.getByRole('textbox', { name: '政治面貌', exact: true }).waitFor()
  step('标题：都能改，从网页存进来的自动换成简短的中文名')

  step('一句话更新：逐条接受或拒绝；说不清时一次问几个问题，可选可写')

  // 点开一条能改，点别处收起；标题都能改；删除要确认
  await m.locator('.entry b button').first().click()
  await m.locator('.entry.open').waitFor()
  await m.locator('.page-body').click({ position: { x: 5, y: 5 } })
  await m.locator('.entry.open').waitFor({ state: 'detached' })
  assert.equal(await m.getByText('收起', { exact: true }).count(), 0)
  assert.equal(await m.locator('.sec > h2').count(), await m.getByLabel('分区标题').count())
  await m.locator('.entry b button').filter({ hasText: 'ACM' }).click()
  await m.getByRole('button', { name: '删除这条' }).click()
  await m.getByRole('dialog').getByRole('button', { name: '取消' }).click()
  await m.locator('.page-body').click({ position: { x: 5, y: 5 } })
  assert.equal(await m.locator('sup').count(), 0, '没有角标')
  await m.locator('.entry b button').first().hover()
  await m.locator('.src-pop').getByText(/月.*日/).first().waitFor()
  await m.locator('.src-pop').getByRole('button', { name: /来源/ }).first().waitFor()
  await shot(m, 'cite')
  await m.mouse.move(5, 5)
  // 头像：颜色能换，左边列表和页面里一致
  await m.getByRole('button', { name: '更换头像颜色' }).click()
  await shot(m, 'hues')
  await m.getByRole('button', { name: '颜色 #1f6b63' }).click()
  await until('两处头像同色', async () => (await m.locator('.avatar').evaluateAll((e) => e.map((x) => x.textContent + getComputedStyle(x).backgroundColor))).every((x, _, a) => x === a[0]))
  assert.equal(await m.getByText('只填写，不会替你提交').count(), 0)
  step('条目点别处收起，标题统一可改，删除弹窗确认，来源是角标，头像可换颜色')

  // 给一个网址：读一遍整理好，再问要不要加进连接器
  await say(`${base}/home 只要论文`)
  await dock.getByText('这个网页以后可能会更新').waitFor()
  await m.locator('.page').getByText('向量化执行的代价模型').waitFor()
  assert.ok(calls.at(-1).user.includes('只要论文'))
  const conns = () => sw.evaluate(async () => ((await chrome.storage.local.get('sources')).sources ?? []).map((x) => [x.name, x.every, !!x.text, !!x.at]))
  assert.deepEqual(await conns(), [], '没回答之前不加')
  await dock.getByRole('button', { name: '提交回答' }).scrollIntoViewIfNeeded()
  await dock.getByLabel('加入，每周检查更新').check()
  await m.waitForTimeout(300)
  await shot(m, 'join')
  await dock.getByRole('button', { name: '提交回答' }).click()
  await until('加进连接器', async () => (await conns()).length === 1)
  assert.deepEqual(await conns(), [['晓雨的主页', 7, true, true]])
  // 已经加过的再给一次：重新读，不再问
  const reads = calls.length
  await say(`${base}/home`)
  await until('重新读过', () => calls.length > reads)
  await dock.getByText('没有新的内容').waitFor()
  assert.equal(await dock.getByText('这个网页以后可能会更新').count(), 0)
  await dock.getByRole('button', { name: '全部接受' }).click()
  await steady('整理网页')

  await m.getByRole('tab', { name: /连接器/ }).click()
  await m.getByLabel('地址').fill(`${base}/mcp`)
  await m.getByRole('button', { name: '更新时机', exact: true }).click()
  await shot(m, 'every')
  await m.getByRole('option', { name: '每天' }).click()
  assert.equal(await m.locator('.page select').count(), 0)
  assert.equal(await m.getByText('Notion').count(), 0)
  const consent = ctx.waitForEvent('page')
  await m.getByRole('button', { name: '连接', exact: true }).click()
  const pop = await consent
  await pop.locator('#in').click()
  await pop.locator('#ok').waitFor()
  assert.equal(await pop.locator('#scope').textContent(), 'read write')
  await pop.locator('#ok').click()
  await dock.getByText('记下了 4 个页面的目录').waitFor()
  await m.getByRole('button', { name: /^整理 127/ }).waitFor()
  assert.equal(await m.locator('.conns li', { hasText: '/mcp' }).getByText('只读').count(), 0)
  assert.match(await m.getByRole('button', { name: /127.* 的更新时机/ }).textContent(), /每天/)
  assert.ok(!mcpCalls.some((c) => c.params?.name === 'read_page'), '接入后不应读正文')
  await shot(m, 'sources')
  extra.push({ id: 'p3', title: '证件更新', parentId: null })
  await m.getByRole('button', { name: /^更新 127/ }).click()
  await m.getByText('有新内容还没整理').waitFor()
  await m.getByRole('button', { name: /^整理 127.*/ }).last().click()
  await m.getByRole('dialog').getByLabel('备注').waitFor()
  await shot(m, 'tidy')
  await m.getByRole('dialog').getByRole('button', { name: '关闭' }).click()
  await m.getByRole('button', { name: /127.* 的更多操作/ }).last().click()
  await shot(m, 'menu')
  await m.getByRole('button', { name: '看目录' }).click()
  await m.getByRole('dialog').getByText('菜谱', { exact: true }).waitFor()
  await m.getByRole('dialog').getByRole('button', { name: '关闭' }).click()
  await steady('连接器')
  step('连接器：自建服务跳转到它自己的页面授权；接入不自动整理；有目录、可设更新周期')

  // 让简历以 PDF 身份参与附件匹配
  await m.evaluate(() => new Promise((ok) => { const r = indexedDB.open('zhitian'); r.onsuccess = () => { const s = r.result.transaction('docs', 'readwrite').objectStore('docs'); s.getAll().onsuccess = (e) => { const d = e.target.result.find((x) => x.name.startsWith('简历')); s.put({ ...d, name: '简历最终版(3).pdf', mime: 'application/pdf' }).onsuccess = ok } } }))
  await m.reload()
  await m.getByRole('tab', { name: /^文件/ }).first().click()
  await m.locator('.nodes').getByRole('button', { name: /简历/ }).first().click()
  assert.equal(await m.locator('.detail', { hasText: '原名 简历最终版' }).getByRole('textbox', { name: '英文文件名' }).inputValue(), 'Zhang Xiaoyu_Resume')
  const seenAll = (l) => l.evaluate((e) => e.scrollWidth <= e.clientWidth + 1 && e.scrollHeight <= e.clientHeight + 1)
  const enName = m.locator('.detail').getByRole('textbox', { name: '英文文件名' })
  await enName.fill('Hangzhou Example Lianhe Technology Co Ltd_Business License Copy 2026')
  assert.ok(await seenAll(enName), '长文件名看得全')
  assert.ok((await enName.boundingBox()).height > 40)
  await shot(m, 'long-name')
  await enName.fill('Zhang Xiaoyu_Resume')
  await enName.blur()
  const overlap = await m.locator('.detail').evaluate((e) => { const x = [...e.children].map((c) => c.getBoundingClientRect()); return x.some((r, i) => i && r.top < x[i - 1].bottom - 0.5) })
  assert.equal(overlap, false)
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
  await w.getByRole('button', { name: '填写', exact: true }).waitFor()
  await w.getByRole('button', { name: '模型' }).click()
  await w.getByRole('combobox', { name: '搜索模型' }).fill('large')
  assert.deepEqual(await w.getByRole('option').locator('.grow > span').allTextContents(), ['mock-large', 'mock-large', 'large', 'large'])
  await w.getByRole('combobox', { name: '搜索模型' }).press('Escape')
  const inner = () => w.evaluate(() => ['.w-set', '.w-fill .btn.big', '.w-note', '.segs', '.w-foot'].map((q) => { const r = document.querySelector(q).getBoundingClientRect(); return `${q} ${Math.round(r.y)} ${Math.round(r.height)} ${innerHeight}` }))
  const inside = await inner()
  if (shots) await form.screenshot({ path: `${shots}/widget-before.png` })
  const before = calls.length
  await w.getByRole('button', { name: '填写', exact: true }).click()
  await w.getByRole('heading', { name: /^已填 \d+/ }).waitFor({ timeout: 9000 })
  await form.waitForTimeout(300)
  if (shots) await form.screenshot({ path: `${shots}/widget-after.png` })
  // 模型写的草稿不直接填，点了才填
  assert.equal(await form.locator('#why').inputValue(), '')
  assert.equal(await w.getByRole('tab', { name: /待确认/ }).getAttribute('aria-selected'), 'true')
  await w.locator('.choice', { hasText: '我在云帆数据' }).click()
  await until('选中的填进页面', async () => (await form.locator('#why').inputValue()).startsWith('我在云帆数据'))

  const val = (s) => form.locator(s).inputValue()
  const got = {
    n: await val('#n'), phone: await val('#phone'), mail: await val('#mail'), bd: await val('#bd'), np: await val('#np'), pol: await val('#pol'), ctl: await val('#ctl'), pp: await val('#pp'),
    s1: await val('#s1'), d1: await val('#d1'), a1: await val('#a1'), b1: await val('#b1'), s2: await val('#s2'), d2: await val('#d2'), a2: await val('#a2'), b2: await val('#b2'),
    gender: await form.locator('input[name=g]').nth(1).isChecked(), combo: await form.locator('#combo span').textContent(), why: await val('#why'),
    gh: await form.locator('#gh').inputValue(), major: await form.frameLocator('iframe').first().locator('#m').inputValue(), cv: await form.locator('#cv').evaluate((e) => e.files[0]?.name ?? ''),
  }
  assert.deepEqual(got, {
    n: '张晓雨', phone: '13800001234', mail: 'xiaoyu@example.com', bd: '2001-03-09', np: '浙江杭州', pol: '共青团员', ctl: 'https://xiaoyu.dev', pp: 'E12345678',
    s1: '复旦大学', d1: '硕士研究生', a1: '2023-09', b1: '2026-06', s2: '浙江大学', d2: '大学本科', a2: '2019-09', b2: '2023-06',
    gender: true, combo: '上海', why: '我在云帆数据实习时重构过查询服务，希望继续做后端。', gh: 'https://github.com/xiaoyu', major: '计算机科学', cv: '',
  })
  // 上传框只推荐，不自动放
  await w.getByRole('tab', { name: /文件上传/ }).click()
  assert.match(await form.locator('#cv').evaluate((e) => (e.closest('label.btn') ?? e.parentElement).style.outline + e.style.outline), /solid/)
  await w.locator('.choice', { hasText: '张晓雨_简历.pdf' }).click()
  await until('点了推荐才上传', () => form.locator('#cv').evaluate((e) => e.files[0]?.name === '张晓雨_简历.pdf'))
  await w.getByText('已上传', { exact: true }).waitFor()
  await w.getByRole('tab', { name: /待确认/ }).click()
  // 填上了但要看一眼的，确认后变成已填好，框从橙色变绿色
  const outline = (s) => form.locator(s).evaluate((e) => e.style.outline)
  assert.match(await outline('#pp'), /dashed/)
  await w.getByRole('button', { name: /接受.*护照/ }).click()
  await until('确认后变绿', async () => /solid/.test(await outline('#pp')))
  step(`填写：${Object.keys(got).length} 类控件全部正确；文件只推荐，拿不准的都在待确认里`)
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
  assert.ok(mcpCalls.filter((c) => c.method === 'tools/call').every((c) => ['search', 'read_page', 'list_spaces', 'list_pages'].includes(c.params.name)))
  step(`省 token：只有 1 次匹配请求，正文 ${fill[0].user.length} 字符`)

  await w.getByText('从连接器存进资料：').waitFor()
  assert.deepEqual(await inner(), inside)
  await until('护照存进资料', async () => (await m.locator('.entry', { hasText: '护照' }).filter({ hasText: 'E12345678' }).count()) > 0)
  step('连接器里找到的长期信息存进资料，并列入待确认')

  // 上传框旁的按钮：选英文名版本
  const near = async (sel) => { await form.locator(sel).scrollIntoViewIfNeeded(); await form.waitForTimeout(900); const b = await form.locator(sel).boundingBox(); await form.mouse.click(b.x + b.width + 40, b.y + b.height / 2) }
  await near('label.btn')
  await w.getByRole('heading', { name: '选文件：上传简历' }).waitFor()
  await w.getByRole('button', { name: '文件', exact: true }).click()
  assert.equal(await w.getByRole('option').count(), 1)
  if (shots) await form.screenshot({ path: `${shots}/pick-open.png` })
  await w.getByRole('option').first().click()
  if (shots) await form.screenshot({ path: `${shots}/pick.png` })
  await w.getByLabel('中文文件名').fill('晓雨-后端')
  await w.getByRole('button', { name: '上传这个文件' }).click()
  await until('自定义名附件', () => form.locator('#cv').evaluate((e) => e.files[0]?.name === '晓雨-后端.pdf'))
  await near('label.btn')
  // 上一次的窗口可能还没收走，等换成新的再选
  await until('选上英文名', async () => { const r = w.getByRole('radio', { name: '用英文名' }); await r.click(); await form.waitForTimeout(500); return r.isChecked() })
  await w.getByRole('button', { name: '上传这个文件' }).click()
  await until('英文名附件', () => form.locator('#cv').evaluate((e) => e.files[0]?.name === 'Zhang Xiaoyu_Resume.pdf'))
  // 传好以后会等一下网页有没有意见，再自己关上
  await form.waitForTimeout(1500)
  step('上传框旁先选文件，中英文文件名整个可改')

  await clickPill(form)
  const left = async () => +(await w.getByRole('tab', { name: /没填上/ }).locator('b').textContent())
  await w.getByRole('tab', { name: /没填上/ }).waitFor()
  const k0 = await left()
  await form.locator('#wx').pressSequentially('xiaoyu_wx')
  await form.locator('#ep').pressSequentially('13700000000')
  // 不离开输入框，停下来就算
  await w.getByRole('button', { name: /你补填了 3 项/ }).click()
  await w.locator('.learn').getByText('xiaoyu_wx').waitFor()
  await until('没填上的少两项', async () => (await left()) === k0 - 2)
  assert.deepEqual(await inner(), inside)
  await w.locator('.learn-row', { hasText: '13700000000' }).getByRole('button', { name: /^不存/ }).click()
  await w.locator('.learn-row', { hasText: '查询服务' }).getByRole('button', { name: /^不存/ }).click()
  await form.waitForTimeout(350)
  if (shots) await form.screenshot({ path: `${shots}/learn.png` })
  assert.equal(await w.getByText('不用').count(), 0)
  await w.getByRole('button', { name: '存进资料' }).click()
  await until('存完就没有了', async () => (await w.getByRole('button', { name: /你补填了/ }).count()) === 0)
  await form.reload()
  await form.waitForTimeout(900)
  await clickPill(form)
  w = await widgetOf(form)
  await w.getByLabel('备注').fill('用英文回答')
  const again = calls.length
  await w.getByRole('button', { name: '填写', exact: true }).click()
  await w.getByRole('heading', { name: /^已填 \d+/ }).waitFor()
  assert.equal(await val('#wx'), 'xiaoyu_wx')
  assert.equal(await val('#pp'), 'E12345678')
  await w.locator('.choice', { hasText: 'I rebuilt' }).click()
  await until('英文草稿', async () => (await val('#why')) === 'I rebuilt a query service.')
  assert.equal(await val('#n'), '张晓雨')
  assert.ok(calls.slice(again).some((c) => c.user.includes('用户备注：用英文回答')))
  step('学习与备注：补填过的自动填上；按备注用英文作答')

  // 英文表单：中文资料不照抄；没有的不填；拿不准的给选项。上传框不先识别也能用
  const en = await ctx.newPage()
  await en.goto(`${base}/en.html`)
  await en.waitForTimeout(1000)
  if (shots) await en.screenshot({ path: `${shots}/en-chip.png` })
  const chip = await en.evaluate(() => { const b = document.querySelector('#browse').getBoundingClientRect(), t = document.querySelector('#tip').getBoundingClientRect(), r = document.querySelector('#up').getBoundingClientRect(); return { b: b.toJSON(), t: t.toJSON(), r: r.toJSON() } })
  let ew
  for (const [x, y] of [[chip.r.left + 40, chip.r.bottom + 16], [chip.r.left + 40, chip.r.top - 16], [chip.t.right + 50, chip.t.top + 8], [chip.r.right - 40, chip.r.bottom + 16], [chip.r.right - 40, chip.r.top - 16]]) {
    await en.mouse.click(x, y)
    await en.waitForTimeout(500)
    ew = en.frames().find((f) => f.url().includes('widget.html'))
    if (ew) break
  }
  assert.ok(ew, '上传框旁的按钮应在提示文字以外的空处')
  await ew.getByRole('radio', { name: '用英文名' }).waitFor()
  assert.equal(await ew.getByRole('radio', { name: '用英文名' }).isChecked(), true)
  if (shots) await en.screenshot({ path: `${shots}/en-pick.png` })
  // 看不出要什么文件时不替用户选
  assert.equal((await ew.getByRole('button', { name: '文件', exact: true }).textContent()).trim(), '选择文件')
  await ew.getByRole('button', { name: '文件', exact: true }).click()
  await ew.getByRole('option').first().click()
  await ew.getByRole('button', { name: '上传这个文件' }).click()
  await until('没有识别过的页面也能上传', async () => (await en.locator('#shown').inputValue()) === 'Zhang Xiaoyu_Resume.pdf')
  await en.waitForTimeout(1500)
  await clickPill(en)
  await ew.getByRole('button', { name: '填写', exact: true }).click()
  await ew.getByRole('heading', { name: /^已填 \d+/ }).waitFor()
  await en.waitForTimeout(300)
  const ev = async () => Object.fromEntries(await Promise.all(['sn', 'gn', 'cn', 'ph', 'ad', 'mj', 'ct', 'pn', 'wy'].map(async (i) => [i, await en.locator(`#${i}`).inputValue()])))
  assert.deepEqual(await ev(), { sn: 'Zhang', gn: 'Xiaoyu', cn: '张晓雨', ph: '138-0000-1234', ad: '', mj: 'Computer Science', ct: '', pn: 'E12345678', wy: '' })
  if (shots) await en.screenshot({ path: `${shots}/en-ask.png` })
  await ew.locator('.choice', { hasText: 'Shanghai' }).click()
  await until('选项填进页面', async () => (await en.locator('#ct').inputValue()) === 'Shanghai')
  // 打完字马上点「存进资料」
  await en.locator('#ad').pressSequentially('1 Wensan Road')
  await ew.getByRole('button', { name: /^存/ }).click()
  await ew.getByText(/^已存进「.*(Detailed Address|地址)/).waitFor()
  // 拖高拖宽，下次还是这个大小
  const [vw, vh] = await en.evaluate(() => [innerWidth, innerHeight])
  const wide = () => ew.evaluate(() => [innerWidth, innerHeight])
  const [w0, h0] = await wide()
  await en.mouse.move(vw - 12 - w0, vh - 200)
  await en.mouse.down()
  await en.mouse.move(vw - 12 - w0 - 80, vh - 200, { steps: 4 })
  await en.mouse.up()
  assert.deepEqual(await wide(), [w0 + 80, h0])
  await en.mouse.move(vw - 200, vh - 12 - h0)
  await en.mouse.down()
  await en.mouse.move(vw - 200, vh - 12 - h0 + 150, { steps: 4 })
  await en.mouse.up()
  assert.deepEqual(await wide(), [w0 + 80, h0 - 150])
  if (shots) await en.screenshot({ path: `${shots}/en-resized.png` })
  await until('记住大小', () => sw.evaluate(async (x) => (await chrome.storage.local.get('size')).size?.w === x, w0 + 80))
  await sw.evaluate(() => chrome.storage.local.remove('size'))
  await en.close()
  step('英文表单：姓名、专业用英文，没有的留空，拿不准的给选项；窗口大小可拖并记住')

  // 换人
  await m.getByRole('button', { name: '新建用户' }).click()
  await m.getByText('还没有内容').waitFor()
  const users = () => m.locator('.rail-list button').count()
  const had = await users()
  await m.locator('.rail').getByText('晓雨-求职').click()
  await until('空白用户自动丢掉', async () => (await users()) === had - 1)
  await m.getByRole('button', { name: '新建用户' }).click()
  await m.getByText('还没有内容').waitFor()
  await m.getByRole('textbox', { name: '添加资料' }).fill('我是王')
  await m.locator('.rail').getByText('晓雨-求职').click()
  await m.waitForTimeout(600)
  assert.equal(await users(), had)
  await m.locator('.rail').getByText('新用户').click()
  await until('没发送的字还在', async () => (await m.getByRole('textbox', { name: '添加资料' }).inputValue()) === '我是王')
  await say('我是王芳')
  await until('命名', async () => (await m.getByRole('textbox', { name: '用户名' }).inputValue().catch(() => '')) === '王芳')
  await until('窗口跟着切换', async () => (await w.getByRole('button', { name: '用户', exact: true }).textContent()).includes('王芳'))
  await w.getByRole('button', { name: '填写', exact: true }).click()
  await until('改填', async () => (await val('#n')) === '王芳')
  await w.getByRole('heading', { name: /^已填 \d+/ }).waitFor()
  assert.equal(await val('#mail'), '')
  assert.equal(await val('#wx'), '')
  assert.equal(await val('#pp'), '')
  assert.equal(await form.locator('#cv').evaluate((e) => e.files.length), 0)
  assert.equal(await form.locator('#combo span').textContent(), '上海')
  await w.getByRole('tab', { name: /没填上/ }).click()
  await w.getByText('这里还是上一位的内容').waitFor()
  await m.getByRole('tab', { name: /连接器/ }).click()
  await m.getByLabel('地址').waitFor()
  assert.equal(await m.locator('.list li').count(), 0)
  step('换用户：上一位的内容被清掉；连接器和记忆互不相通；空白用户自动丢掉，写过字的留着')

  // 解析
  const paper = await ctx.newPage()
  await paper.setContent('<h1>成绩单 王芳 PDF-7788</h1>')
  const pdf = await paper.pdf()
  await paper.setContent(`<h1>在读证明</h1><p>${'王芳就读于本校，'.repeat(12)}LONG9911</p>`)
  const long = await paper.pdf()
  const png = await paper.screenshot()
  // 整份都是图片的 PDF：一个字也抽不出来
  await paper.setContent(`<img src="data:image/png;base64,${png.toString('base64')}" style="width:100%">`)
  const scan = await paper.pdf()
  await paper.close()
  const sent = async (mark, act) => { const k = calls.length; await act(); await dock.getByRole('button', { name: /^整理 \d/ }).waitFor(); await go(); await until(mark, () => calls.slice(k).some((c) => c.user.includes(mark))) }
  await sent('PDF-7788', () => m.setInputFiles('.write input[type=file]', [{ name: '成绩单.pdf', mimeType: 'application/pdf', buffer: pdf }]))
  assert.ok(calls.some((c) => c.user.includes('PDF-7788') && c.user.includes('data:image/')))
  await sent('LONG9911', () => m.setInputFiles('.write input[type=file]', [{ name: '在读证明.pdf', mimeType: 'application/pdf', buffer: long }]))
  assert.ok(!calls.some((c) => c.user.includes('LONG9911') && c.user.includes('data:image/')), '有文字层的 PDF 不应发图片')
  await sent('data:image/', () => m.setInputFiles('.write input[type=file]', [{ name: '扫描件.pdf', mimeType: 'application/pdf', buffer: scan }]))
  await sent('data:image/', () => m.setInputFiles('.write input[type=file]', [{ name: '奖状.png', mimeType: 'image/png', buffer: png }]))
  step('解析：PDF 文字、扫描件、图片都能送到模型')

  // 公司
  await m.getByRole('button', { name: '新建用户' }).click()
  await m.getByText('还没有内容').waitFor()
  await m.setInputFiles('.write input[type=file]', [{ name: 'IMG_0231.txt', mimeType: 'text/plain', buffer: Buffer.from('营业执照 杭州云帆数据有限公司') }])
  await go()
  await m.getByText('公司或机构').waitFor()
  await m.getByLabel('分区标题').nth(1).waitFor()
  await shot(m, 'org')
  await form.goto(`${base}/org.html`)
  await form.waitForTimeout(900)
  await clickPill(form)
  w = await widgetOf(form)
  const free = calls.length
  await w.getByRole('button', { name: '填写', exact: true }).click()
  await w.getByRole('heading', { name: /^已填/ }).waitFor()
  assert.deepEqual(await Promise.all([0, 1, 2, 3, 4, 5, 6].map((i) => val(`#f${i}`))), ['杭州云帆数据有限公司', '91330100MA2XXXXX0X', '陈立', '1000 万元', '2018-05-21', '杭州市西湖区文三路 1 号', '0571-88880000'])
  assert.equal(await form.locator('#lic').evaluate((e) => e.files.length), 0)
  await w.getByRole('tab', { name: /文件上传/ }).click()
  await w.locator('.choice', { hasText: '杭州云帆数据有限公司_营业执照.txt' }).waitFor()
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
  if (shots) await form.screenshot({ path: `${shots}/read.png` })
  await w.getByRole('button', { name: '返回填写' }).click()
  assert.equal(await w.getByText('备注').count(), 0)
  if (shots) await form.screenshot({ path: `${shots}/bare.png` })
  await m.locator('.rail').getByText('晓雨-求职').click()
  await until('切回来', async () => (await w.getByRole('button', { name: '用户', exact: true }).textContent()).includes('晓雨-求职'))
  // 页面内容和分析结果一起整理进连接器
  await w.getByRole('button', { name: '分析这个页面' }).click()
  await w.getByText('缺少 Go 经验').waitFor()
  await w.getByRole('button', { name: '整理到连接器' }).click()
  const k1 = calls.length
  const tree = w.getByRole('tree')
  await w.getByRole('button', { name: '新建到「晓雨的空间」' }).click()
  await w.locator('.did').getByText('后端工程师岗位').waitFor()
  assert.equal(calls.length, k1 + 1, '没写备注，分析结果不再经过模型')
  const wrote = (name) => mcpCalls.findLast((c) => c.params?.name === name)?.params.arguments
  const both = wrote('append_to_page').markdown
  assert.ok(both.indexOf('熟悉 Go') >= 0 && both.indexOf('熟悉 Go') < both.indexOf('## 分析') && both.includes('缺少 Go 经验') && both.trim().endsWith(new Date().toLocaleDateString('zh-CN')), both)
  const from1 = mcpCalls.length
  await w.getByRole('button', { name: '再存一次' }).click()
  assert.equal(await w.getByRole('button', { name: '页面内容' }).count(), 0)
  await w.locator('.clipper').getByLabel('备注').fill('只要要求')
  await w.locator('.pics [aria-pressed=true]').waitFor()
  assert.equal(await w.locator('.pics [aria-pressed]').count(), 2, '图标不算')
  assert.equal(await tree.getByText('川菜').count(), 0)
  await w.getByRole('button', { name: '展开 菜谱' }).click()
  await tree.getByText('川菜').click()
  // 截一块图
  await w.getByRole('button', { name: '截图' }).click()
  await form.waitForTimeout(300)
  await form.mouse.move(60, 60); await form.mouse.down(); await form.mouse.move(260, 160, { steps: 4 }); await form.mouse.up()
  await until('截到图', async () => (await w.locator('.pics [aria-pressed]').count()) === 3)
  assert.equal(await w.locator('.pics [aria-pressed=true]').count(), 2, '别的页面的推荐图默认不带')
  await form.waitForTimeout(200)
  if (shots) await form.screenshot({ path: `${shots}/clip.png` })
  await w.getByRole('button', { name: '新建到「川菜」' }).click()
  await w.locator('.did').getByText('后端工程师岗位').waitFor()
  if (shots) await form.screenshot({ path: `${shots}/clip-done.png` })
  const made = wrote('create_page')
  assert.deepEqual([made.spaceId, made.parentId, made.title, made.markdown], ['s1', 'p21', '后端工程师岗位', '## 架构'])
  const kept = calls.findLast((c) => c.system.includes('决定留下'))
  assert.ok(kept.user.includes('只要要求') && kept.user.includes('缺少 Go 经验'))
  const wroteAll = mcpCalls.slice(from1).map((c) => c.params?.arguments?.markdown ?? '').join('\n')
  assert.ok(wroteAll.includes('## 分析\n\n### 建议') === wroteAll.includes('补充 Go 项目') && wroteAll.includes('补充 Go 项目') && !wroteAll.includes('缺少 Go 经验'), wroteAll)
  const flow = mcpCalls.slice(from1).filter((c) => /^(create_page|append_to_page|attach_file)$/.test(c.params?.name)).map((c) => c.params.arguments.markdown ?? c.params.arguments.mimeType)
  assert.deepEqual([flow[0], flow[1], flow[2].startsWith('## 要求'), flow.slice(2).join('').includes('/job.html')], ['## 架构', 'image/svg+xml', true, true], '图片在它说明的那一段后面')
  const files = mcpCalls.slice(from1).filter((c) => c.params?.name === 'attach_file').map((c) => c.params.arguments)
  assert.deepEqual(files.map((f) => [f.pageId, f.mimeType]), [['new1', 'image/svg+xml'], ['new1', 'image/png']])
  const png2 = Buffer.from(files[1].data, 'base64')
  assert.deepEqual([png2.readUInt32BE(16), png2.readUInt32BE(20)].map((x) => Math.round(x / (shots ? 2 : 1))), [200, 100], '截图就是框的那一块')
  // 写进已有的页面、数据库
  const again2 = async (name, how, btn) => { await w.getByRole('button', { name: '再存一次' }).click(); await tree.getByText(name, { exact: true }).click(); if (how) await w.getByRole('button', { name: how, exact: true }).click(); await w.getByRole('button', { name: btn }).click(); await w.locator('.did').waitFor() }
  await again2('川菜', '接在末尾', '写进「川菜」')
  assert.deepEqual([wrote('append_to_page').pageId, mcpCalls.some((c) => c.params?.name === 'append_to_page' && c.params.arguments.pageId === 'p21' && c.params.arguments.markdown.includes('熟悉 Go'))], ['p21', true])
  await again2('川菜', '并入原文', '写进「川菜」')
  assert.ok(wrote('replace_page_content').markdown.includes('/api/attachments/att-1'), '原来的附件不能丢')
  await w.getByRole('button', { name: '还原' }).click()
  await until('还原', () => wrote('replace_page_content').markdown.includes('护照号：E12345678'))
  await again2('投递记录', '', '存进「投递记录」')
  assert.deepEqual(wrote('add_database_row').values, { 岗位: '后端工程师', 状态: '感兴趣', 截止: { start: '2026-11-15' } }, '列里没有的、对不上类型的不写')
  if (shots) await form.screenshot({ path: `${shots}/clip-row.png` })
  await w.getByRole('button', { name: '再存一次' }).click()
  await w.getByRole('button', { name: '展开 投递记录' }).click()
  await tree.getByText('旧岗位').click()
  await w.getByRole('button', { name: '更新这一行' }).waitFor()
  step('把网页整理成笔记，写进选定的连接器和位置')
  step('没有表单时不打扰；从工具栏打开可分析页面；网页自行嵌入窗口拿不到内容')

  await m.goto(`${ext}/manage.html#usage`)
  await m.reload()
  await m.getByText('近 14 天每日 token').waitFor()
  await shot(m, 'usage')
  await m.goto(`${ext}/manage.html#backup`)
  const save = m.waitForEvent('download')
  await m.locator('.list li', { hasText: '晓雨-求职' }).getByRole('button', { name: '导出' }).click()
  const zip = readFileSync(await (await save).path())
  const data = strFromU8(unzipSync(new Uint8Array(zip))['data.json'])
  assert.ok(!/nt_ok|sk-test|"r1"/.test(data), '导出文件里不能有授权和 Key')
  await m.setInputFiles('input[type=file]', [{ name: 'a.zip', mimeType: 'application/zip', buffer: zip }])
  await m.getByRole('dialog').getByText('已经有「晓雨-求职」').waitFor()
  await shot(m, 'same')
  await m.getByRole('button', { name: '另存一份' }).click()
  await m.getByText('已导入「晓雨-求职 2」').waitFor()
  await shot(m, 'backup')
  await m.locator('.rail').getByText('晓雨-求职 2').click()
  await m.locator('.page').getByText('复旦大学').first().waitFor()
  await m.getByRole('tab', { name: /^文件/ }).first().click()
  await m.locator('.nodes').getByRole('button', { name: /简历/ }).first().click()
  await m.getByText('原名 简历最终版').waitFor()
  await m.getByRole('tab', { name: /连接器/ }).click()
  await m.getByRole('button', { name: '重新连接' }).waitFor()
  step('导出单个用户：带文件、连接器目录和记忆，不带 Key 和授权；重名时先问')

  // 整个插件一起导出，换一个全新的浏览器导入，什么都不用重新填
  await m.goto(`${ext}/manage.html#backup`)
  const save2 = m.waitForEvent('download')
  await m.getByRole('button', { name: '全部导出' }).click()
  const whole = readFileSync(await (await save2).path())
  const all = JSON.parse(strFromU8(unzipSync(new Uint8Array(whole))['data.json']))
  assert.ok(all.settings.models.providers.some((p) => p.apiKey === 'sk-test') && all.users.some((u) => u.sources.some((x) => x.token === 'nt_ok')))
  const names = all.users.map((u) => u.vault.name).sort()
  const ctx2 = await launch(mkdtempSync(join(tmpdir(), 'zt-')), dist)
  const sw2 = ctx2.serviceWorkers()[0] ?? (await ctx2.waitForEvent('serviceworker'))
  assert.equal(new URL(sw2.url()).host, new URL(ext).host, '扩展编号固定')
  const m2 = await ctx2.newPage()
  await m2.goto(`${ext}/manage.html#backup`)
  const load = (b) => m2.setInputFiles('input[type=file]', [{ name: 'a.zip', mimeType: 'application/zip', buffer: b }])
  await load(whole)
  await m2.getByText(/已导入.*和模型设置/).waitFor()
  assert.deepEqual((await m2.locator('.rail-list .clip').allTextContents()).sort(), names)
  // 再导入一次：替换，不会多出一份
  await load(whole)
  await m2.getByRole('dialog').getByRole('button', { name: '替换', exact: true }).click()
  await m2.waitForTimeout(900)
  assert.deepEqual((await m2.locator('.rail-list .clip').allTextContents()).sort(), names)
  assert.deepEqual(await sw2.evaluate(async () => { const { models, sources } = await chrome.storage.local.get(); return [models.providers.length, !!models.active, sources.filter((s) => s.token).length > 0] }), [2, true, true])
  await ctx2.close()
  step('整个插件一起导出导入：用户、文件、模型和 Key、连接器授权都在，重复导入是更新')
  assert.deepEqual(errors, [])
  console.log('全部通过')
} catch (e) {
  console.error(e)
  const f = ctx.pages().flatMap((p) => p.frames()).find((x) => x.url().includes('widget.html'))
  if (f) console.error('填写窗口：', await f.locator('body').innerText().catch(() => ''))
  console.error('管理页：', (await ctx.pages().find((x) => x.url().includes('manage.html'))?.locator('#root').innerText())?.slice(-1200))
  console.error('页面错误：', errors)
  process.exitCode = 1
} finally {
  await ctx.close()
  server.close()
}
