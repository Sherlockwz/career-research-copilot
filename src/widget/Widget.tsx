// 网页里的填写窗口：选用户、选模型、写备注，点一下填写。运行在扩展自己的 iframe 中，网页读不到里面的内容。
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import type { Choice, Edit, FillResult, Group, GroupType, Mark, Doc, Outcome, PageField, Vault, WidgetRequest } from '../lib/types.ts'
import { ADDABLE, analyze, type Analysis } from '../lib/ai.ts'
import { docsOf, getDoc, listVaults, updateDoc } from '../lib/db.ts'
import { approve, attachDoc, choose, nameFields, nameOf, done, picked, preview, runFill, saveEdits, unsave, usable, waiting, watch, type AddPlan, type FillReport, type Preview, type Which } from '../lib/fill.ts'
import { findRef } from '../lib/judge.ts'
import { hasCjk } from '../lib/lang.ts'
import { accepts, calledSo, cleanName, COUSIN, docScore, extOf, fileName, IDENT, signatures, stepNames, translated, type Chosen } from '../lib/match.ts'
import * as page from '../lib/page.ts'
import { changeEdits, getActiveVault, getModels, getSources, getUsage, modelReady, remember, setActiveVault, setQueue } from '../lib/store.ts'
import { live } from '../lib/review.ts'
import { groupsOf, groupTitle, owner, pinned, resolveRef, sameEdit as same, vaultSize } from '../lib/vault.ts'
import { within } from '../lib/wait.ts'
import { Avatar, Combobox, Flow, fmt, Icon, msg, openManage, Src, useLive, type Option } from '../ui/kit.tsx'
import { originsAt, view } from '../ui/cite.ts'
import { ModelPicker } from '../ui/ModelPicker.tsx'
import { canonicalKey, QUALIFIED, sectionType, TYPE_LABEL } from '../lib/concepts.ts'
import { Clip } from './Clip.tsx'
import { lookUp } from '../lib/look.ts'

const toPage = (tabId: number, m: object) => void chrome.tabs.sendMessage(tabId, m, { frameId: 0 }).catch(() => {})

export function Widget() {
  const [at, setAt] = useState<{ tabId: number; req: WidgetRequest }>()
  const vaults = useLive(listVaults, [])
  const active = useLive(getActiveVault, [])

  useEffect(() => {
    let tab = -1
    const ask = async () => {
      const r = await chrome.runtime.sendMessage({ type: 'hello' })
      if (r?.req) { tab = r.tabId; setAt(r) }
    }
    const h = (m: { type: string; tabId: number }) => { if (m.type === 'request' && m.tabId === tab) void ask() }
    chrome.runtime.onMessage.addListener(h)
    void ask()
    return () => chrome.runtime.onMessage.removeListener(h)
  }, [])

  const tabId = at?.tabId
  const sources = useLive(getSources, [])
  const shown = tabId !== undefined && !!vaults && !!sources && active !== undefined
  useEffect(() => { if (shown) toPage(tabId!, { type: 'ready' }) }, [tabId, shown])

  if (!at || !vaults || !sources || active === undefined) return null
  // 只接了连接器、还没有资料的用户，也可以整理网页
  const linked = (v: Vault) => sources.some((s) => s.vaultId === v.id)
  const users = vaults.filter((v) => !v.unnamed || vaultSize(v) || linked(v))
  const vault = users.find((v) => v.id === active) ?? users[0]
  // 用户收起了窗口：换页后不再自己跟过来
  const close = () => { void setQueue(at.tabId, null); toPage(at.tabId, { type: 'close' }) }
  return (
    <div className="w">
      {!vault || !vaults.some((v) => vaultSize(v) || linked(v)) ? (
        <><Top title="还没有资料" close={close} /><div className="w-body"><button className="btn main big" onClick={() => openManage()}>去添加资料</button></div></>
      ) : (
        <Fill tabId={at.tabId} req={at.req} vaults={users} vault={vault} close={close} />
      )}
    </div>
  )
}

const Top = ({ title, close, back }: { title: string; close: () => void; back?: () => void }) => (
  <header className="w-top">{back && <button className="icon" onClick={back} title="返回填写" aria-label="返回填写"><Icon n="back" /></button>}<h1 className="clip" title={title}>{title}</h1><button className="icon" onClick={() => openManage()} title="打开资料" aria-label="打开资料"><Icon n="user" /></button><button className="icon" onClick={close} title="收起" aria-label="收起"><Icon n="x" /></button></header>
)

const userOption = (v: Vault): Option => ({ id: v.id, label: v.name, lead: <Avatar v={v} /> })
const UserLine = ({ vaults, vault }: { vaults: Vault[]; vault: Vault }) => (
  <div className="line"><span>用户</span><Combobox inline label="用户" value={vault.id} options={vaults.map(userOption)} search="搜索用户" onChange={(id) => void setActiveVault(id)} /></div>
)

// ---- 上传框：先选文件，再定上传时用什么名字 ----
function Pick({ tabId, field: f, vaults, vault, close, back, done }: { tabId: number; field: PageField; vaults: Vault[]; vault: Vault; close: () => void; back: () => void; /** 传好了 */ done: () => void }) {
  const docs = useLive(() => docsOf(vault.id), [vault.id])
  const [id, setId] = useState('')
  const [way, setWay] = useState<'zh' | 'en'>(hasCjk(f.label) || !f.label ? 'zh' : 'en')
  const [names, setNames] = useState<{ zh?: string; en?: string }>({})
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const score = (x: Doc) => docScore(f, { ...x, titleEn: x.titleEn ?? '' })
  const ok = (docs ?? []).filter((d) => !d.held && !d.gone && d.status !== 'staged' && accepts(f.accept, d.name, d.mime)).map((x) => ({ x, n: score(x) })).sort((a, b) => b.n - a.n || b.x.createdAt - a.x.createdAt)
  // 够对得上的才替用户选好，没有就空着
  const d = ok.find(({ x }) => x.id === id)?.x ?? (ok[0]?.n >= 3 ? ok[0].x : undefined)
  const ext = d ? extOf(d.name) : ''
  const preset = (l: 'zh' | 'en') => { const n = d ? fileName(owner(vault), { ...d, titleEn: d.titleEn ?? '' }, l) : ''; return n.slice(0, n.length - ext.length) }
  useEffect(() => setNames({}), [d?.id])
  const name = cleanName(names[way] ?? preset(way))
  const use = async () => {
    if (!d || !name) return
    setNote('')
    setBusy(true)
    try {
      // 改过的名字记在文件上，下次还用它
      if (names.zh !== undefined || names.en !== undefined) await updateDoc(d.id, (x) => { if (names.zh !== undefined) x.file = cleanName(names.zh); if (names.en !== undefined) x.fileEn = cleanName(names.en) })
      const why = await attachDoc(tabId, vault, f, d.id, name + ext)
      // 等网页反应的工夫，用户可能已经去点了另一个上传框
      if (!alive.current) return
      if (why) setNote(why)
      else done()
    } catch (e) { setNote(msg(e)) } finally { setBusy(false) }
  }
  const row = (k: 'zh' | 'en') => (
    <div className={`name ${way === k ? 'on' : ''}`}><input type="radio" name="name" aria-label={k === 'zh' ? '用中文名' : '用英文名'} checked={way === k} onChange={() => setWay(k)} />
      <textarea className="own tall" rows={1} spellCheck={false} aria-label={k === 'zh' ? '中文文件名' : '英文文件名'} value={names[k] ?? preset(k)} onFocus={() => setWay(k)} onChange={(e) => { const x = e.target.value.replace(/\n+/g, ' '); setNames((y) => ({ ...y, [k]: x })) }} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void use() } }} /><span className="dim">{ext}</span></div>
  )
  return (
    <>
      <Top title={f.label ? `选文件：${f.label.slice(0, 14)}` : '选择文件'} close={close} back={back} />
      <div className="w-body">
        <div className="lines"><UserLine vaults={vaults} vault={vault} />
          {ok.length > 0 && <div className="line"><span>文件</span><Combobox inline label="文件" placeholder="选择文件" value={d?.id ?? ''} onChange={setId} search="搜索文件" options={ok.map(({ x }) => ({ id: x.id, label: x.title || x.name, hint: [x.folder?.replaceAll('/', ' / '), x.name].filter(Boolean).join(' / ') }))} /></div>}</div>
        {docs && !ok.length && <p className="dim">{docs.length ? `「${vault.name}」的文件格式都不符合这里的要求${f.accept ? `（${f.accept}）` : ''}。` : `「${vault.name}」还没有文件。`}</p>}
        {ok.length > 0 && <div className={d ? undefined : 'off'} inert={!d}>
          <div className="names" role="radiogroup" aria-label="上传时的文件名">
            <p className="dim small">上传用的文件名</p>
            {row('zh')}{row('en')}
          </div>
          <button className="btn main big" disabled={busy || !name} onClick={() => void use()}>上传这个文件</button>
        </div>}
        <p className="oops small" role="alert">{note}</p>
      </div>
    </>
  )
}

// ---- 填表 ----
type PageLoad = Preview['info']['load']
function Fill({ tabId, req, vaults, vault, close }: { tabId: number; req: WidgetRequest; vaults: Vault[]; vault: Vault; close: () => void }) {
  const models = useLive(getModels, [])
  const [pre, setPre] = useState<Preview>()
  const [report, setReport] = useState<FillReport>()
  const [remark, setRemark] = useState('')
  const [step, setStep] = useState('')
  const [error, setError] = useState('')
  const [cost, setCost] = useState(0)
  const [view, setView] = useState<'fill' | 'read' | 'clip' | 'add' | 'which'>('fill')
  // 打开过就一直留着：正在写入时可以先去做别的
  const clipped = useRef(false)
  if (view === 'clip') clipped.current = true
  // 填好以后就看不出原来有哪些可选，留着给「换一条」用
  const kept = useRef<Which[]>([])
  if (pre?.which.length) kept.current = pre.which
  /** 正在为哪个上传框另选文件 */
  const [pick, setPick] = useState<{ field: PageField; /** 从网页上的按钮点进来的，传完就收起 */ once?: boolean } | undefined>(() => (req.mode === 'pick' && req.field ? { field: req.field, once: true } : undefined))
  /** 眼前这一页有哪些字段，用来发现换了一页 */
  const seen = useRef<{ load: PageLoad; path: string; ids: string[] }>(undefined)
  // 分析结果留着，切走再回来不用重新分析；换了用户或页面才作废
  const [read, setRead] = useState<{ key: string; a: Analysis }>()
  /** 整理时的备注，分析完和选位置时写的是同一份；换了页面就清空 */
  const [memo, setMemo] = useState({ key: '', text: '' })
  const abort = useRef<AbortController>(null)
  const print = useRef('')
  /** 点了「修改」的那一项，改完就问要不要存 */
  const fixing = useRef('')
  const now = useRef({ vault, remark })
  now.current = { vault, remark }

  /** 用户选好这张表填哪几条；换了页面、表单或用户就作废 */
  const mine = useRef<{ vault: string; load: PageLoad; path: string; fields: string[]; list: Chosen[] }>(undefined)
  const see = useCallback(async () => {
    const m = mine.current
    const p = await preview(tabId, now.current.vault, m?.vault === now.current.vault.id ? m.list : [])
    if (!m || (m.vault === now.current.vault.id && m.load === p.info.load && m.path === p.info.path && p.fields.some((f) => m.fields.includes(f.id)))) return p
    mine.current = undefined
    return preview(tabId, now.current.vault)
  }, [tabId])
  const look = useCallback(async () => {
    try {
      const p = await see()
      print.current = await page.fingerprint(tabId)
      setPre(p)
      // 换了一页：正在做的那一步说的是上一页，回到眼前这一页
      const was = seen.current
      const ids = p.fields.map((f) => f.id)
      seen.current = { load: p.info.load, path: p.info.path, ids }
      const turned = !!was && (was.load !== p.info.load || was.path !== p.info.path || (was.ids.length > 0 && !was.ids.some((x) => ids.includes(x))))
      setPick((x) => {
        if (!x || p.fields.some((f) => f.id === x.field.id)) return x
        // 上传组件自己重画了一遍，还是同一个框
        const same = turned ? undefined : p.fields.find((f) => f.kind === 'file' && f.label === x.field.label && f.section === x.field.section)
        return same ? { ...x, field: same } : undefined
      })
      if (turned) { setView((v) => (v === 'which' || v === 'add' ? 'fill' : v)); toPage(tabId, { type: 'status', text: '' }) }
      // 多步表单换了一页：上次的结果不再对应眼前的字段
      const here = new Set(p.fields.map((f) => f.id))
      setReport((r) => (r && r.info.load === p.info.load && r.results.filter((x) => here.has(x.field.id)).length * 2 >= r.results.length ? r : undefined))
      setError('')
    } catch (e) { setError(msg(e)) }
  }, [tabId])
  useEffect(() => { setReport(undefined) }, [vault.id])
  useEffect(() => { void look() }, [look, vault.id, vault.updatedAt, req.at])
  // 用户在页面上每填好一项都会来一次，合并成一次刷新
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined
    const soon = () => { clearTimeout(t); t = setTimeout(() => { if (!abort.current) void look() }, 180) }
    const h = (c: Record<string, unknown>, area: string) => { if (area === 'session' && 'edits' in c) soon() }
    chrome.storage.onChanged.addListener(h)
    // 窗口关掉后只是藏起来，不用再盯着网页；再打开时马上看一眼
    let shown = true
    const eye = new IntersectionObserver(([e]) => { const was = shown; shown = e.isIntersecting; if (shown && !was) soon() })
    eye.observe(document.documentElement)
    const i = setInterval(async () => {
      if (document.hidden || !shown || abort.current) return
      const p = await page.fingerprint(tabId, false).catch(() => print.current)
      if (p !== print.current) { print.current = p; soon() }
    }, 1500)
    return () => { eye.disconnect(); clearInterval(i); clearTimeout(t); chrome.storage.onChanged.removeListener(h) }
  }, [look, tabId])

  // 上传框单独算，不计在填了几项里
  const rows = pre ? sorted(pre, report) : undefined
  const total = rows?.list.length ?? 0
  const good = rows?.of('filled').length ?? 0
  const wait = rows?.files.filter((x) => x.outcome !== 'filled').length ?? 0
  useEffect(() => { if (report && pre) toPage(tabId, { type: 'status', text: `已填 ${good} / ${total}` }) }, [!!report, good, total])

  const fill = useCallback(async (only?: (f: PageField) => boolean, add?: AddPlan[]) => {
    if (abort.current) return
    const ctl = (abort.current = new AbortController())
    const from = Date.now()
    setError('')
    setStep('正在识别页面')
    try {
      const r = await runFill(tabId, now.current.vault, now.current.remark, setStep, ctl.signal, only, add, mine.current?.list)
      await look()
      // 接着填时，之前几次的结果也留着
      setReport((old) => (old && old.info.load === r.info.load ? { ...r, results: [...old.results.filter((x) => !r.results.some((y) => y.field.id === x.field.id)), ...r.results] } : r))
      const spent = async () => setCost((await getUsage()).filter((u) => u.at >= from && (u.task === 'fill' || u.task === 'mcp')).reduce((n, u) => n + u.input + u.output, 0))
      await spent()
      // 外文字段名起个中文叫法，不耽误填写
      void preview(tabId, now.current.vault).then(nameFields).then(async (n) => { if (n) { await look(); await spent() } }).catch(() => {})
    } catch (e) { if (!ctl.signal.aborted) setError(msg(e)) } finally { abort.current = null; setStep('') }
  }, [tabId, look])
  // 资料里有好几条、表单只放得下一条的，先问填哪一条
  const start = useCallback(async (again = false) => {
    if (abort.current) return
    const p = await see().catch(() => undefined)
    if (p?.which.some((x) => !mine.current?.list.some((c) => c.type === x.type) || (again && x.blank))) { setPre(p); return setView('which') }
    void fill()
  }, [see, fill])
  // 窗口开着时：页面上的框跟着结果走，用户自己填的也记下来
  useEffect(() => {
    if (!pre || step) return
    void watch(tabId, vault, pre, report)
    const all: Record<string, Mark> = {}
    const { list, files } = sorted(pre, report)
    // 填过之后每一项都有颜色：填好的不管是谁填的都是绿的
    if (report) for (const x of list) all[x.field.id] = x.outcome === 'ask' ? 'ask' : x.outcome === 'empty' ? 'none' : 'ok'
    if (report || !list.length) for (const x of files) all[x.field.id] = x.outcome === 'filled' ? 'ok' : 'none'
    void page.marks(tabId, all)
  }, [pre, report, step])
  // 上一级选好之后下一级的选项才加载出来：出来了就接着填
  const hanging = useRef(new Set<string>())
  useEffect(() => {
    if (!pre || !report || step) return
    const come = pre.fields.filter((f) => hanging.current.has(f.id) && f.options.length && !f.value)
    hanging.current = new Set(waiting(pre.fields).map((w) => w.field.id))
    if (come.length) { const ids = new Set(come.map((f) => f.id)); void fill((f) => ids.has(f.id)) }
  }, [pre, report, step])
  // 一条一条地加：上一条已经出现在列表里，就接着打开下一条；没看到就等用户决定
  const looks = useRef(0)
  useEffect(() => {
    const q = pre?.queue
    if (!pre || !q || step || abort.current || !q.now || q.go || pre.alone || pre.fields.some((f) => f.kind !== 'file' && !f.value) && !usable(pre, q.type)) return
    if (!usable(pre, q.type)) return
    const { at: _, ...rest } = q
    if (pre.onPage.has(q.now)) {
      looks.current = 0
      const at = [...pre.adders, ...pre.loose].find((a) => !a.off && (a.loose || a.type === q.type))
      if (at && q.left.length) void fill(undefined, [{ adder: at.id, type: q.type, ids: q.left }])
      else void setQueue(tabId, null).then(look)
    } else if (looks.current++ < 4) { const t = setTimeout(() => void look(), 900); return () => clearTimeout(t) }
    else { looks.current = 0; void setQueue(tabId, { ...rest, now: undefined, left: [q.now, ...q.left] }).then(look) }
  }, [pre, step])
  useEffect(() => { setPick(req.mode === 'pick' && req.field ? { field: req.field, once: true } : undefined) }, [req.at])
  useEffect(() => { if (req.go && Date.now() - req.at < 10_000) void start() }, [req.at])
  useEffect(() => () => abort.current?.abort(), [])

  useEffect(() => toPage(tabId, { type: 'bar', back: view !== 'fill' || !!pick }), [tabId, view, !!pick])

  if (!models) return null
  const n = rows ? rows.list.filter((x) => x.outcome === 'empty' || (x.outcome === 'ask' && !x.value)).length : 0
  // 还有几段经历要点「添加」才填得进去
  const room = pre ? pre.adders.some((a) => { const e = pre.match.entries.get(a.type); return !a.off && !!e && e.have < e.want }) : false
  const canAdd = !!pre && [...pre.adders, ...pre.loose].some((a) => !a.off)
  const title = !pre ? '正在识别' : report ? `已填 ${good} / ${total}` : n ? `${n} 项可填` : room && total ? '还能添加' : total ? '都填好了' : wait ? `${wait} 个文件待上传` : rows?.files.length ? '文件都传好了' : canAdd ? '添加到这个页面' : '这个页面没有表单'
  const ready = modelReady(models)
  // 只说和眼前这张表有关的
  const types = new Set([...(pre?.match.slot.values() ?? [])].map((x) => x.split('.')[0] as GroupType))
  const using = pre && mine.current ? mine.current.list.filter((c) => types.has(c.type) || types.has(COUSIN[c.type]!)).flatMap((c) => c.ids.flatMap((id) => vault.groups.find((g) => g.id === id) ?? [])).map(groupTitle).join('、') : ''
  // 说明都在按钮下面固定的一行里，不会把下面的内容顶下去
  const asked = vault.asks?.length ?? 0
  const line: { text: string; bad?: boolean; do?: { label: string; run: () => unknown } } =
    error ? { text: error, bad: true }
    : report?.warning ? { text: report.warning, bad: true }
    : report?.more?.left ? { text: `保存这一段${TYPE_LABEL[report.more.type]}后，接着填下一段，还有 ${report.more.left} 段` }
    : report?.saved.length ? { text: `从连接器存进资料：${report.saved.map((s) => s.label).join('、')}`, do: { label: '撤回', run: async () => { await unsave(vault.id, report.saved); setReport({ ...report, saved: [] }) } } }
    : using ? { text: `填的是「${using}」`, do: { label: '换一条', run: () => setView('which') } }
    : report ? { text: cost ? `用了 ${fmt(cost)} tokens` : '没有消耗 token' }
    : room ? { text: `会一起添加${[...new Set(pre!.adders.filter((a) => { const e = pre!.match.entries.get(a.type); return !a.off && !!e && e.have < e.want }).map((a) => TYPE_LABEL[a.type]))].join('、')}`, do: { label: '选择', run: () => setView('add') } }
    : asked || live(vault).length ? { text: `资料里有 ${asked ? `${asked} 个问题` : `${live(vault).length} 处改动`}等你确认`, do: { label: '去看看', run: () => openManage() } }
    : { text: '' }
  const listing = !!pre && !pre.fields.length && canAdd
  const bare = !!pre && !pre.fields.length && !report && !listing
  const key = `${vault.id}|${pre?.info.load}|${pre?.info.path}`
  const got = read?.key === key ? read.a : undefined
  const noted = { note: memo.key === key ? memo.text : '', setNote: (text: string) => setMemo({ key, text }) }
  const run = (add: AddPlan[], off: string[]) => { setView('fill'); setReport(undefined); void picked(tabId, vault.id, pre!.info.host, add.flatMap((x) => x.ids), off).then(() => fill(undefined, add)) }
  const acts = <><button className="btn" aria-pressed={view === 'read'} disabled={!pre || !ready} title={ready ? undefined : '先选一个模型'} onClick={() => setView('read')}>分析这个页面</button>
    <button className="btn" aria-pressed={view === 'clip'} disabled={!pre} onClick={() => setView('clip')}>整理到连接器</button></>
  const leave = () => { setPick(undefined); void look() }
  if (pick) return <Pick key={req.at} tabId={tabId} field={pick.field} vaults={vaults} vault={vault} close={close} back={leave} done={() => { leave(); if (pick.once) close() }} />
  /** 改掉几项的结果，再看一眼页面 */
  const settle = async (xs: FillResult[]) => {
    const by = new Map(xs.map((x) => [x.field.id, x]))
    setError('')
    setReport((r) => (r ? { ...r, results: [...r.results.filter((x) => !by.has(x.field.id)), ...xs] } : r))
    await look()
  }
  return (
    <>
      <Top title={view === 'read' ? '分析这个页面' : view === 'clip' ? '整理到连接器' : view === 'add' ? '选择要添加的内容' : view === 'which' ? '填哪一条' : title} close={close} back={view === 'fill' ? undefined : () => setView('fill')} />
      <div className="w-set">
        <div className="line"><span>用户</span><Combobox inline label="用户" value={vault.id} options={vaults.map(userOption)} search="搜索用户" onChange={(id) => void setActiveVault(id)} /></div>
        <div className="line"><span>模型</span><ModelPicker inline /></div>
      </div>
      {view === 'read' ? <div className="w-view w-read"><Read key={key} tabId={tabId} vault={vault} info={pre!.info} a={got} setA={(a) => setRead({ key, a })} buttons={[...pre!.adders, ...pre!.loose].filter((a) => !a.off)}>{canAdd && <Add pre={pre!} vault={vault} guess={got?.add} run={run} />}</Read></div> : null}
      {pre && (view === 'add' || (view === 'fill' && listing && !step)) && <div className="w-view">{error && <p className="small bad" role="alert">{error}</p>}{report?.warning && <p className="small bad" role="alert">{report.warning}</p>}<Add key={vault.id} pre={pre} vault={vault} guess={got?.add} run={run} /></div>}
      {view === 'which' && pre && <div className="w-view"><Choosing key={vault.id} which={kept.current} pre={pre} vault={vault} had={mine.current?.list ?? []} go={async (list) => {
        const redo = !!report
        const was = mine.current?.list.flatMap((c) => c.ids) ?? []
        mine.current = { vault: vault.id, load: pre.info.load, path: pre.info.path, fields: pre.fields.map((f) => f.id), list }
        setView('fill')
        // 换一条：先把上一条填的撤掉，不留下混在一起的内容
        if (redo) { await page.undo(tabId).catch(() => {}); await done(tabId, vault.id, pre.info.host, [], was); setReport(undefined) }
        void fill()
      }} /></div>}
      {clipped.current && pre && <div className="w-view w-clip" hidden={view !== 'clip'}><Clip key={vault.id} tabId={tabId} vault={vault} info={pre.info} a={got} {...noted} /></div>}
      {bare && view === 'fill' && <div className="w-acts">{acts}{error && <p className="small bad" role="alert">{error}</p>}</div>}
      <div className="w-fill" hidden={view !== 'fill' || bare || (listing && !step)}>
        <textarea className="w-remark" aria-label="备注" rows={2} value={remark} onChange={(e) => setRemark(e.target.value)} placeholder="备注" />
        {step ? <button className="btn big" onClick={() => { abort.current?.abort(); setStep('') }}><span className="spin" /><span className="clip">{step}</span><span className="dim small">取消</span></button>
          : <button className="btn main big" disabled={!n && !room} onClick={() => void start(!!report)}>{report ? n || room ? '继续填写' : '没有要填的了' : '填写'}</button>}
        <p className={`w-note small ${line.bad ? 'bad' : 'dim'}`} role="status"><span className="clip" title={line.text}>{line.text}</span>{line.do && <button className="link" onClick={() => void line.do!.run()}>{line.do.label}</button>}</p>
        <Results pre={pre} r={report} vault={vault} onLocate={(id) => void page.locate(tabId, id)} onEdit={(f) => { fixing.current = signatures(pre!.fields).get(f.id) ?? ''; void page.locate(tabId, f.id, true) }} onChoose={async (f, c) => {
          try {
            const value = await choose(tabId, vault, pre!, f, c)
            if (value === null) { setError(`页面没有接受「${c.value.slice(0, 24)}」，请手动填写`); return }
            await settle([{ field: f, outcome: 'filled', value, note: c.doc ? '' : '你选的', ref: c.ref }])
          } catch (e) { setError(msg(e)) }
        }} onApprove={async (xs) => {
          try { await approve(tabId, vault, pre!, xs); await settle(xs.map((x) => ({ ...x, outcome: 'filled', note: '', choices: undefined }))) } catch (e) { setError(msg(e)) }
        }} onPick={(f) => { void page.locate(tabId, f.id); setPick({ field: f }) }} onUndo={async () => { await page.undo(tabId); if (pre) await done(tabId, vault.id, pre.info.host, [], [...(mine.current?.list.flatMap((c) => c.ids) ?? []), ...(pre.alone ? [pre.queue!.now!] : [])]); mine.current = undefined; setReport(undefined); toPage(tabId, { type: 'status', text: '' }); await look() }} />
      </div>
      {view === 'fill' && !bare && <Learn tabId={tabId} vault={vault} host={pre?.info.host ?? ''} pre={pre} fixing={fixing} />}
      {!(bare && view === 'fill') && <footer className="w-foot">{acts}</footer>}
    </>
  )
}

/** 以页面当前的样子为准：用户自己补上的，立刻算作已填；网页自己选上的，等用户看过才算 */
function sorted(pre: Preview, r?: FillReport) {
  const last = new Map(r?.results.map((x) => [x.field.id, x]))
  const open = new Set(pre.open.map((f) => f.id))
  const list = pre.fields.map((field): FillResult => {
    const x = last.get(field.id)
    const value = field.value
    if (field.auto && (r || field.auto === 'linked')) {
      if (x?.outcome === 'ask') return { ...x, field, value }
      return { field, outcome: 'ask', value, note: field.auto === 'first' ? '网页的默认值' : '网页自动选的' }
    }
    if (open.has(field.id) && x?.outcome === 'ask' && x.choices?.length) return { ...x, field, value: undefined }
    // 换了用户后没清掉的旧内容，也算没填上
    if (open.has(field.id) || (field.ours && x?.outcome === 'empty')) return { field, outcome: 'empty', note: x?.outcome === 'empty' ? x.note : x?.outcome === 'filled' && x.value ? `填过「${x.value.slice(0, 20)}」，被网页清空了` : '' }
    if (x?.outcome === 'ask' && x.value && field.ours) return { ...x, field, value }
    return { field, outcome: 'filled', value, note: field.ours && x?.outcome === 'filled' ? x.note : '', ...(field.ours && (x?.ref ?? pre.match.home.get(field.id)) ? { ref: x?.ref ?? pre.match.home.get(field.id) } : {}) }
  })
  const files = list.filter((x) => x.field.kind === 'file').map((x): FillResult => {
    if (x.field.value) return { ...x, outcome: 'filled', value: x.field.value }
    const doc = pre.files.find((y) => y.field.id === x.field.id)?.doc
    const got = last.get(x.field.id)
    return { ...x, outcome: 'empty', note: '', choices: got?.choices ?? (doc ? [{ value: doc.title || doc.name, doc: doc.id }] : undefined) }
  })
  const texts = list.filter((x) => x.field.kind !== 'file')
  return { list: texts, files, of: (o: Outcome) => texts.filter((x) => x.outcome === o) }
}
type Seg = Outcome | 'file'
const SEG: Record<Seg, string> = { ask: '待确认', empty: '没填上', filled: '已填好', file: '文件上传' }
const SEGS = Object.keys(SEG) as Seg[]

/** 字段名：中文在上，网页上的外文写在下面当注释 */
function Label({ zh, own }: { zh?: string; own: string }) {
  return hasCjk(own) || !zh ? <span className="fn">{own}</span> : <span className="fn">{zh}<small>{own}</small></span>
}
/** 每个字段的名字，和它属于哪一段经历 */
function namer(pre?: Preview) {
  const steps = stepNames(pre?.fields ?? [])
  const more = new Map<string, number>()
  for (const [id, i] of pre?.match.block ?? []) { const t = pre!.fields.find((f) => f.id === id); const s = t && sectionType(t.section); if (s) more.set(s, Math.max(more.get(s) ?? 0, i)) }
  let at = 0
  const block = new Map<string, number>()
  for (const f of pre?.fields ?? []) { at = pre!.match.block.get(f.id) ?? at; block.set(f.id, at) }
  return {
    label: (f: PageField) => { const step = steps.get(f.id); const own = f.label || f.placeholder || f.name; return <Label zh={pre?.names.get(f.id)} own={step ? `${own}（${step}）` : own} /> },
    part: (f: PageField) => { const s = sectionType(f.section); return QUALIFIED.test(f.section) ? f.section : !s || s === 'basic' ? '' : `${TYPE_LABEL[s]}${more.get(s) ? ` ${block.get(f.id)! + 1}` : ''}` },
  }
}
interface ResultActs { onEdit: (f: PageField) => void; onLocate: (id: string) => void; onChoose: (f: PageField, c: Choice) => Promise<void>; onApprove: (xs: FillResult[]) => Promise<void>; onPick: (f: PageField) => void; onUndo: () => void }
/** 三类结果共用一块固定的区域，切换着看 */
function Results({ pre, r, vault, onEdit, onLocate, onChoose, onApprove, onPick, onUndo }: { pre?: Preview; r?: FillReport; vault: Vault } & ResultActs) {
  const [seg, setSeg] = useState<Seg>('empty')
  const [busy, setBusy] = useState(false)
  const by = useMemo((): Record<Seg, FillResult[]> => { const s = pre && sorted(pre, r); return { ask: s?.of('ask') ?? [], empty: s?.of('empty') ?? [], filled: s?.of('filled') ?? [], file: [...(s?.files ?? [])].sort((a, b) => +(a.outcome === 'filled') - +(b.outcome === 'filled')) } }, [pre, r])
  const steps = useMemo(() => stepNames(pre?.fields ?? []), [pre])
  const tell = useMemo(() => namer(pre), [pre])
  const left = by.file.filter((x) => x.outcome !== 'filled').length
  const size = (k: Seg) => (k === 'file' ? left : by[k].length)
  // 填完一轮后先看需要动手的
  const round = r?.info && r.docs
  useEffect(() => { if (r) setSeg((['ask', 'empty', 'file', 'filled'] as Seg[]).find(size) ?? 'filled') }, [round])
  const xs = by[seg]
  const ours = !!pre?.fields.some((f) => f.ours)
  // 只有上传框的页面，直接看文件
  const onlyFiles = !!pre && by.file.length > 0 && by.file.length === pre.fields.length
  useEffect(() => { if (onlyFiles) setSeg('file') }, [onlyFiles])
  const name = (k: Seg) => (k === 'empty' && !r && !ours ? '可填' : SEG[k])
  const why = (c: Choice, long: boolean) => {
    if (c.note) return c.note
    const from = c.ref && resolveRef(vault, c.ref)
    return !from ? long ? '模型写的草稿' : '模型推断，资料里没有原文' : from === c.value ? '' : `资料里是「${from.slice(0, 40)}」`
  }
  // 同一段经历的只在第一项上面写一次是哪一段
  const head = (x: FillResult) => { const i = xs.indexOf(x); const t = tell.part(x.field); return t && (i <= 0 || tell.part(xs[i - 1].field) !== t) ? <h3>{t}</h3> : null }
  const run = async (f: () => Promise<void>) => { setBusy(true); try { await f() } finally { setBusy(false) } }
  const put = by.ask.filter((x) => x.value)
  /** 鼠标移上去看来源。自己在网页上填的没有 */
  const cite = (x: FillResult) => (x.field.ours && x.value ? originsAt(vault, x.ref ?? findRef(vault, x.value) ?? undefined, pre?.docs ?? [], (d) => void getDoc(d.id).then((y) => y && view(y, y.name))) : [])
  /** 待确认的一项：名称、内容、按钮在一行；写得长的，内容放在下面 */
  const asked = (x: FillResult) => {
    const long = x.field.kind === 'long'
    const value = x.value?.replace(/\|/g, '、')
    const wide = !!value && (value.length > 60 || value.includes('\n'))
    const note = !x.note || (!x.value && x.choices?.length && !/不够详细/.test(x.note)) ? '' : x.from && !/网页限|不完整/.test(x.note) ? translated(x.from, 40) : x.note
    return <div className={`pickone asked ${wide ? 'wide' : ''}`}>
      <button className="where" title="在页面中定位" onClick={() => onLocate(x.field.id)}>{tell.label(x.field)}</button>
      {value ? <Src list={cite(x)} full={value}><button className="full" onClick={() => onLocate(x.field.id)}><span className="clamp">{value}</span>{note && <small title={x.from}>{note}</small>}</button></Src> : <span className="full">{note && <small>{note}</small>}</span>}
      <span className="acts">{value && <button className="link" disabled={busy} aria-label={`接受${nameOf(x.field, steps)}`} onClick={() => void run(() => onApprove([x]))}>接受</button>}<button className="link quiet" aria-label={`${value ? '修改' : '自己填'}${nameOf(x.field, steps)}`} onClick={() => onEdit(x.field)}>{value ? '修改' : '自己填'}</button></span>
      {x.choices?.filter((c) => c.value !== x.value).map((c) => { const text = c.value.replace(/\|/g, '、'); const from = why(c, long && text.length > 40); return (
        <Src key={c.value} list={[]} full={text}><button className={`choice ${text.length > 40 || from.length > 24 ? 'tall' : ''}`} disabled={busy} onClick={() => void run(() => onChoose(x.field, c))}><span className="clamp">{text}</span>{from && <small className="clip" title={from}>{from}</small>}</button></Src>
      ) })}
    </div>
  }
  return (
    <section className="res">
      <div className="segs" role="tablist">{SEGS.filter((k) => k !== 'file' || by.file.length || seg === 'file').map((k) => <button key={k} role="tab" aria-selected={seg === k} onClick={() => setSeg(k)}>{name(k)}<b>{size(k)}</b></button>)}<span className="grow" /><button className="link small" title="撤销填写" style={{ visibility: ours ? 'visible' : 'hidden' }} onClick={onUndo}>撤销</button></div>
      <div className="res-list" key={seg}>
        {xs.length ? <Flow items={xs} id={(x) => x.field.id}>{(x) => <>{head(x)}{
          seg === 'file' ? <div className="pickone"><div className="upl"><button className="where" title="选文件" onClick={() => onPick(x.field)}>{tell.label(x.field)}</button><em className={x.outcome === 'filled' ? 'ok' : 'bad'}>{x.outcome === 'filled' ? '已上传' : '待上传'}</em></div>
            {x.outcome === 'filled' ? <div className="now"><b className="grow" title={x.value}>{x.value}</b><button className="link small" onClick={() => onPick(x.field)}>换一个</button></div>
            : x.choices?.length ? x.choices.map((c) => <button key={c.value} className="choice" disabled={busy} title={c.value} onClick={() => void run(() => onChoose(x.field, c))}><Icon n="file" /><span className="grow"><span>{c.value}</span></span><em>上传</em></button>) : null}
            {x.outcome !== 'filled' && <button className="choice more" onClick={() => onPick(x.field)}><Icon n={x.choices?.length ? 'dots' : 'plus'} /><span>{x.choices?.length ? '选别的文件' : '选择文件'}</span></button>}</div>
          : x.outcome === 'ask' ? asked(x)
          : <Src list={cite(x)} full={x.outcome !== 'empty' ? x.value : undefined}><button className="one" onClick={() => onLocate(x.field.id)} title={x.outcome === 'empty' ? '在页面中定位' : undefined}>{tell.label(x.field)}<span>{x.outcome !== 'empty' && <b className="clamp">{x.value}</b>}{(x.note || (x.outcome === 'empty' && r)) && <small>{x.note || (r!.results.some((y) => y.field.id === x.field.id) ? '还空着' : '刚出现，点继续填写')}</small>}</span></button></Src>}</>}</Flow> : <p className="none">{pre ? '没有' : ''}</p>}
      </div>
      <div className="res-foot">{seg === 'ask' && put.length > 1 && <button className="link small" disabled={busy} onClick={() => void run(() => onApprove(put))}>全部接受（{put.length} 项）</button>}</div>
    </section>
  )
}

// ---- 存到哪一条 ----
/** 这一项现在归在哪一块：basic、work.0、paper.护照 */
const spotOf = (e: Edit) => (e.long && !e.ref ? 'qa' : e.ref?.match(/^((?:paper|test)\.[^.]+|\w+\.\d+)\./)?.[1] ?? (/^basic\.(idNumber|passport)$/.test(e.ref ?? '') ? (e.ref!.endsWith('passport') ? 'paper.护照' : 'paper.居民身份证') : 'basic'))
const groupAt = (v: Vault, at: string): Group | undefined => { const [t, i] = at.split('.'); return /^\d+$/.test(i ?? '') ? groupsOf(v, t as GroupType)[+i] : undefined }
/** 默认存到哪里。把单位、学校改成了另一个，说的就是另一段经历，不去改原来那条 */
function homeOf(v: Vault, at: string, es: Edit[], here: Group[] = []): string {
  if (!/\.\d+$/.test(at)) return at
  const type = at.split('.')[0] as GroupType
  const g = groupAt(v, at)
  const who = es.find((e) => e.ref === `${at}.${IDENT[type]}`)
  if (!g && !who) {
    // 只补了状态、日期这样的一项，说的是页面上正在填的那一条，不另起一条
    const same = here.filter((x) => x.type === type)
    const one = same.length ? same : here
    if (one.length === 1) return one[0].id
  }
  if (!g) return `new:${type}`
  if (!who || !g.fields[IDENT[type]!] || calledSo(v, g, who.value) || hasCjk(who.value) !== hasCjk(g.fields[IDENT[type]!])) return g.id
  return v.groups.find((x) => x.type === type && calledSo(v, x, who.value))?.id ?? `new:${type}`
}
function places(v: Vault, at: string): Option[] {
  if (at === 'qa') return [{ id: 'qa', label: TYPE_LABEL.qa }]
  if (at.startsWith('test.')) return [{ id: at, label: `新的一条考试成绩：${at.slice(5)}` }, ...groupsOf(v, 'exam').map((g) => ({ id: g.id, label: groupTitle(g), hint: TYPE_LABEL.exam }))]
  if (at.startsWith('paper.')) return [{ id: at, label: `证件：${at.slice(6)}` }]
  const mine = at.split('.')[0]
  const kinds = [...ADDABLE].sort((a, b) => +(b === mine) - +(a === mine))
  return [{ id: 'basic', label: TYPE_LABEL.basic }, ...kinds.flatMap((t) => groupsOf(v, t).map((g) => ({ id: g.id, label: groupTitle(g), hint: TYPE_LABEL[t] }))), ...kinds.map((t) => ({ id: `new:${t}`, label: `新的一条${TYPE_LABEL[t]}` }))]
}
/** 按选好的去处改写引用 */
function aim(v: Vault, es: Edit[], to: Record<string, string>, here: Group[]): Edit[] {
  const parts = Map.groupBy(es, spotOf)
  let n = 50
  return [...parts].flatMap(([at, xs]) => {
    const goal = to[at] ?? homeOf(v, at, xs, here)
    if (goal === at || goal === 'qa' || goal.startsWith('paper.') || goal.startsWith('test.') || goal === groupAt(v, at)?.id) return xs
    if (goal === 'basic') return xs.map((e) => ({ ...e, ref: undefined, gid: undefined }))
    const g = v.groups.find((x) => x.id === goal)
    const type = g?.type ?? (goal.slice(4) as GroupType)
    const base = g ? `${type}.${groupsOf(v, type).indexOf(g)}` : `${type}.${n++}`
    return xs.map((e) => ({ ...e, gid: undefined, ref: `${base}.${canonicalKey(type, e.ref?.match(/^\w+\.[^.]+\.(.+)$/)?.[1] ?? e.label, v.kind)}` }))
  })
}
/** 改成的值资料里已经有了。某段经历里的，只看那一段；别处碰巧一样的不算 */
function foundAt(v: Vault, e: Edit): string | null {
  const ref = findRef(v, e.value)
  if (!ref) return null
  const at = spotOf(e)
  return /\.\d+$/.test(at) ? (ref.startsWith(`${at}.`) ? ref : null) : ref
}

// ---- 这一页要添加哪几条 ----
const span = (g: Group) => g.fields.date || [g.fields.startDate, g.fields.endDate].filter(Boolean).join(' 至 ')
/** 资料里有好几条、表单放不下的：选填哪一条。只放得下一条时，点了就开始填 */
function Choosing({ which, pre, vault, had, go }: { which: Which[]; pre: Preview; vault: Vault; had: Chosen[]; go: (list: Chosen[]) => void }) {
  const [on, setOn] = useState<Partial<Record<GroupType, string[]>>>(() => Object.fromEntries(had.map((c) => [c.type, c.ids])))
  const one = which.length === 1 && which[0].room === 1
  const list = which.flatMap((w) => { const ids = w.ids.filter((id) => on[w.type]?.includes(id)); return ids.length ? [{ type: w.type, ids }] : [] })
  const tap = (w: Which, id: string) => {
    if (one) return go([{ type: w.type, ids: [id] }])
    setOn((x) => { const old = x[w.type] ?? []; return { ...x, [w.type]: old.includes(id) ? old.filter((y) => y !== id) : [...old, id].slice(-w.room) } })
  }
  return (
    <div className="addto which">
      {which.map((w) => <section key={w.type} aria-label={TYPE_LABEL[w.type]}>
        <h3>{TYPE_LABEL[w.type]}{w.room > 1 && <small>最多 {w.room} 条</small>}</h3>
        {w.ids.map((id) => { const g = vault.groups.find((x) => x.id === id); return g && <label key={id}><input type={w.room > 1 ? 'checkbox' : 'radio'} name={w.type} checked={!!on[w.type]?.includes(id)} onChange={() => tap(w, id)} onClick={() => { if (one && on[w.type]?.includes(id)) tap(w, id) }} /><span><b>{groupTitle(g)}</b><small>{[g.type !== w.type ? TYPE_LABEL[g.type] : '', g.fields.role ?? g.fields.degree ?? '', span(g), pre.onPage.has(id) ? '页面上已有' : pre.done.has(id) && !on[w.type]?.includes(id) ? '填过了' : ''].filter(Boolean).join('，')}</small></span></label> })}
      </section>)}
      {!one && <button className="btn main big" disabled={list.length < which.length} onClick={() => go(list)}>填写</button>}
    </div>
  )
}
/** 有「添加」按钮的页面：勾选要加的，逐条打开并填好 */
function Add({ pre, vault, guess, run }: { pre: Preview; vault: Vault; guess?: Record<string, GroupType>; run: (add: AddPlan[], off: string[]) => void }) {
  const [kind, setKind] = useState<Record<string, GroupType>>({})
  const [off, setOff] = useState<Record<string, boolean>>({})
  // 刚填完的那条，之前勾过也去掉
  const past = [...pre.done].join()
  useEffect(() => { if (past) setOff((x) => Object.fromEntries(Object.entries(x).filter(([k]) => !pre.done.has(k.slice(k.indexOf('|') + 1))))) }, [past])
  const plans = [...pre.adders, ...pre.loose].filter((a) => !a.off).map((a) => {
    const type = kind[a.id] ?? (a.loose ? guess?.[a.id] ?? pre.queue?.type : a.type)
    const own = type ? groupsOf(vault, type) : []
    const near = type && COUSIN[type] ? groupsOf(vault, COUSIN[type]) : []
    const all = [...own, ...near]
    if (pre.early) all.reverse()
    const wait = pre.queue?.type === type ? pre.queue?.left : undefined
    const on = (g: Group) => { const x = off[`${a.id}|${g.id}`]; return x !== undefined ? !x : pre.done.has(g.id) || pre.skip.has(g.id) ? false : wait?.length ? wait.includes(g.id) : !pre.onPage.has(g.id) && (own.length ? own.includes(g) : true) }
    return { a, type, all, on }
  })
  const add = plans.flatMap(({ a, type, all, on }) => { const ids = all.filter(on).map((g) => g.id); return type && ids.length ? [{ adder: a.id, type, ids }] : [] })
  const n = add.reduce((k, x) => k + x.ids.length, 0)
  return (
    <div className="addto">
      {plans.map(({ a, type, all, on }) => <section key={a.id}>
        <div className="learn-to"><span>添加</span><Combobox inline label="添加哪一类" placeholder="选一类" search="搜索" value={type ?? ''} options={ADDABLE.map((t) => ({ id: t, label: TYPE_LABEL[t] }))} onChange={(t) => setKind((x) => ({ ...x, [a.id]: t as GroupType }))} /></div>
        {type && !all.length && <p className="none">资料里还没有{TYPE_LABEL[type]}</p>}
        {all.map((g) => <label key={g.id}><input type="checkbox" checked={on(g)} onChange={(e) => setOff((x) => ({ ...x, [`${a.id}|${g.id}`]: !e.target.checked }))} /><span><b>{groupTitle(g)}</b><small>{[g.type !== type ? TYPE_LABEL[g.type] : '', span(g), pre.onPage.has(g.id) ? '页面上已有' : pre.done.has(g.id) ? '填过了' : ''].filter(Boolean).join('，')}</small></span></label>)}
      </section>)}
      <button className="btn main big" disabled={!n} onClick={() => run(add, plans.flatMap(({ all, on }) => all.filter((g) => !on(g)).map((g) => g.id)))}>{n ? `添加并填写 ${n} 条` : '添加并填写'}</button>
    </div>
  )
}

/** 用户在页面上改过或补填的内容：平时不占地方，有了才在底部出现一行，点开逐项挑 */
function Learn({ tabId, vault, host, pre, fixing }: { tabId: number; vault: Vault; host: string; pre?: Preview; fixing: RefObject<string> }) {
  const [all, setAll] = useState<Edit[]>([])
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState(false)
  const [said, setSaid] = useState<{ text: string; bad?: boolean }>()
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined
    const load = () => void chrome.storage.session.get('edits').then((r) => setAll((r.edits as Edit[]) ?? []))
    load()
    const h = (c: Record<string, unknown>, area: string) => { if (area === 'session' && 'edits' in c) { clearTimeout(t); t = setTimeout(load, 120) } }
    chrome.storage.onChanged.addListener(h)
    return () => { chrome.storage.onChanged.removeListener(h); clearTimeout(t) }
  }, [])
  useEffect(() => { if (!said || said.bad) return; const t = setTimeout(() => setSaid(undefined), 2400); return () => clearTimeout(t) }, [said])
  // 改成了资料里已有的另一个值：只是对应关系记错了，静默修正
  const { show, known } = useMemo(() => {
    const show: Edit[] = []
    const known: { e: Edit; ref: string }[] = []
    for (const e of pinned(vault, all.filter((x) => x.vaultId === vault.id && x.host === host))) {
      const ref = foundAt(vault, e)
      if (ref) known.push({ e, ref })
      else show.push(e)
    }
    return { show, known }
  }, [all, vault, host])
  const drop = (gone: Edit[]) => changeEdits((xs) => xs.filter((e) => !gone.some((g) => same(g, e) && g.value === e.value)))
  useEffect(() => {
    if (!known.length) return
    void (async () => {
      for (const { e, ref } of known) await remember(e.vaultId, e.host, { [e.sig]: { ref, at: Date.now(), by: 'user' } })
      await drop(known.map((k) => k.e))
    })()
  }, [known])
  /** 不想存的叉掉，之后不再提 */
  const skip = (es: Edit[]) => { setAll((xs) => xs.filter((x) => !es.some((e) => same(x, e)))); void drop(es) }
  /** 用户改过的去处：原来的一块 → 存到哪里 */
  const [to, setTo] = useState<Record<string, string>>({})
  // 从「修改」过来的，改好就把清单打开，看一眼存到哪里
  useEffect(() => { if (fixing.current && show.some((e) => e.sig === fixing.current)) { fixing.current = ''; setOpen(true) } }, [show])
  const zh = useMemo(() => { const sigs = signatures(pre?.fields ?? []); return new Map((pre?.fields ?? []).map((f) => [sigs.get(f.id)!, { zh: pre!.names.get(f.id), own: f.label || f.placeholder || f.name }])) }, [pre])
  const parts = [...Map.groupBy(show, spotOf)]
  /** 页面上写着名称的那几条 */
  const here = useMemo(() => {
    const at = (pre?.fields ?? []).flatMap((f) => { const [t, , k] = pre!.match.home.get(f.id)?.split('.') ?? []; return f.value.trim() && k && k === IDENT[t as GroupType] ? vault.groups.filter((g) => g.type === t && calledSo(vault, g, f.value)).slice(0, 1) : [] })
    const now = pre?.alone ? vault.groups.filter((g) => g.id === pre.queue!.now) : []
    return [...new Set(now.length ? now : at)]
  }, [pre, vault])
  const save = async () => {
    setBusy(true)
    setSaid(undefined)
    try {
      // 刚打完字就点过来的，也要算上
      await page.flush(tabId)
      const { edits = [] } = (await chrome.storage.session.get('edits')) as { edits?: Edit[] }
      const chosen = pinned(vault, edits).filter((e) => e.vaultId === vault.id && e.host === host && !foundAt(vault, e))
      if (!chosen.length) { setOpen(true); return }
      // 说清楚存到了哪一条
      const where = [...Map.groupBy(chosen, spotOf)].map(([at, es]) => `${places(vault, at).find((o) => o.id === (to[at] ?? homeOf(vault, at, es, here)))?.label ?? TYPE_LABEL.basic}：${es.map((e) => zh.get(e.sig)?.zh ?? zh.get(e.sig)?.own ?? e.label).join('、')}`).join('；')
      await within((async () => { await saveEdits(vault.id, aim(vault, chosen, to, here)); await drop(chosen); setTo({}) })(), 9000, '浏览器存储没有响应，再点一次试试')
      setOpen(false)
      setSaid({ text: `已存进「${where}` .replace('：', '」：') })
    } catch (e) { setSaid({ text: `没有存上：${msg(e)}`, bad: true }) } finally { setBusy(false) }
  }
  if (!show.length && !said) return null
  return (
    <section className="learn">
      {open && show.length > 0 && <div className="learn-list">{parts.map(([at, es]) => <section key={at}>
        <div className="learn-to"><span>存到</span><Combobox inline label="存到哪里" search="搜索" value={to[at] ?? homeOf(vault, at, es, here)} options={places(vault, at)} onChange={(x) => setTo((y) => ({ ...y, [at]: x }))} /></div>
        {es.map((e) => <div className="learn-row" key={`${e.sig}|${at}`}><Label zh={zh.get(e.sig)?.zh} own={zh.get(e.sig)?.own ?? e.label} /><b title={e.value}>{e.value}</b><button className="icon" title="不存" aria-label={`不存 ${e.label}`} onClick={() => skip([e])}><Icon n="x" /></button></div>)}
      </section>)}</div>}
      {said ? <p className={`clip ${said.bad ? 'bad' : ''}`} role="status" title={said.text}>{said.text}</p> : <button className="learn-n" aria-expanded={open} onClick={() => setOpen(!open)}>你补填了 {show.length} 项<Icon n="down" /></button>}
      {show.length > 0 && <button className="btn main slim" disabled={busy} onClick={() => void save()}>{busy ? '正在存' : '存进资料'}</button>}
      {show.length > 0 && <button className="icon" title="都不存" aria-label="都不存" disabled={busy} onClick={() => { setOpen(false); skip(show) }}><Icon n="x" /></button>}
    </section>
  )
}

// ---- 这个页面还能做什么 ----
type Info = Preview['info']
/** 说清楚网页讲了什么；是岗位、招生这类的，再对照资料 */
function Read({ tabId, vault, info, a, setA, buttons, children }: { tabId: number; vault: Vault; info: Info; a?: Analysis; setA: (a: Analysis) => void; buttons: { id: string; title?: string }[]; children?: ReactNode }) {
  const [err, setErr] = useState('')
  const [copied, setCopied] = useState(false)
  const [again, setAgain] = useState(0)
  const [step, setStep] = useState('')
  useEffect(() => {
    if (a) return
    let on = true
    const ctl = new AbortController()
    setErr('')
    setStep('正在读网页')
    void (async () => {
      try {
        const text = await page.pageText(tabId, page.ALL, true)
        if (text.length < 60 && !buttons.length) throw new Error('页面上没有足够的文字')
        const got = await analyze(info, text, vault, buttons.map((b) => ({ id: b.id, title: b.title ?? '' })), { signal: ctl.signal, step: (s) => on && setStep(s) })
        if (on) setA(got)
      } catch (e) { if (on) setErr(msg(e)) }
    })()
    return () => { on = false; ctl.abort() }
  }, [again])
  // ---- 联网搜索 ----
  const [want, setWant] = useState('')
  const [doing, setDoing] = useState('')
  const [bad, setBad] = useState('')
  const job = useRef<AbortController>(null)
  const got = useRef<HTMLElement>(null)
  useEffect(() => () => job.current?.abort(), [])
  const find = async () => {
    const ctl = (job.current = new AbortController())
    setBad(''); setDoing('正在开始')
    try {
      const web = await Promise.race([lookUp(info, a!, want.trim(), (s) => { if (!ctl.signal.aborted) setDoing(s) }, ctl.signal), new Promise<never>((_, no) => ctl.signal.addEventListener('abort', () => no(ctl.signal.reason), { once: true }))])
      setA({ ...a!, web: [...(a!.web ?? []).filter((x) => !web.some((y) => y.text === x.text)), ...web] })
      setWant('')
      setTimeout(() => got.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 60)
    } catch (e) { if (!ctl.signal.aborted) setBad(msg(e)) } finally { if (job.current === ctl) setDoing('') }
  }
  const list = (t: string, xs: string[]) => xs.length > 0 && <section><h2>{t}</h2><ul className="dots">{xs.map((x) => <li key={x}>{x}</li>)}</ul></section>
  if (err) return <p className="say bad" role="alert">{err}<button className="link" onClick={() => setAgain(again + 1)}>重试</button></p>
  if (!a) return <p className="say"><span className="spin" />{step}</p>
  return (<>
    <div className="read">
      <p>{a.summary}</p>{children}{list('要点', a.points)}{list('契合点', a.match)}{list('差距', a.gap)}{list('建议', a.advice)}
      {a.draft && <section><h2>邮件草稿 <button className="link small" onClick={async () => { await navigator.clipboard.writeText(`${a.draft!.subject}\n\n${a.draft!.body}`); setCopied(true) }}>{copied ? '已复制' : '复制'}</button></h2><p className="mail"><b>{a.draft.subject}</b>{'\n\n'}{a.draft.body}</p></section>}
      {!!a.web?.length && <section ref={got}><h2>联网查到</h2><ul className="dots">{a.web.map((x) => <li key={x.url + x.text}>{x.text} <a href={x.url} target="_blank" rel="noreferrer" title={x.title}>{new URL(x.url).hostname.replace(/^www\./, '')}</a></li>)}</ul></section>}
    </div>
    <form className={`look ${doing ? 'on' : ''}`} onSubmit={(e) => { e.preventDefault(); if (doing) { job.current?.abort(); setDoing('') } else void find() }}>
      {doing ? <span className="spin" /> : <Icon n="globe" />}
      {doing ? <span className="grow clip" role="status">{doing}</span> : <input aria-label="联网搜索" placeholder={bad || '联网搜索'} className={bad && !want ? 'bad' : ''} value={want} onChange={(e) => { setWant(e.target.value); setBad('') }} />}
      <button aria-label={doing ? '停止' : '搜索'} title={doing ? '停止' : '搜索'}><Icon n={doing ? 'x' : 'up'} /></button>
    </form></>
  )
}
