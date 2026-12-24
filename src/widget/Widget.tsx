// 网页里的填写窗口：选用户、选模型、写备注，点一下填写。运行在扩展自己的 iframe 中，网页读不到里面的内容。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Choice, Edit, FillResult, Outcome, PageField, Vault, WidgetRequest } from '../lib/types.ts'
import { analyze, type Analysis } from '../lib/ai.ts'
import { docsOf, listVaults, updateDoc } from '../lib/db.ts'
import { approve, attachDoc, choose, nameOf, preview, runFill, saveEdits, unsave, type FillReport, type Preview } from '../lib/fill.ts'
import { findRef } from '../lib/judge.ts'
import { hasCjk } from '../lib/lang.ts'
import { accepts, cleanName, docCategory, extOf, fileName, levels } from '../lib/match.ts'
import * as page from '../lib/page.ts'
import { clipPage, places, refreshTools, writable } from '../lib/sources.ts'
import { changeEdits, getActiveVault, getClipTo, getIndex, getModels, getSources, getUsage, modelReady, remember, setActiveVault, setClipTo, sourcesOf } from '../lib/store.ts'
import { live } from '../lib/review.ts'
import { owner, resolveRef, vaultSize } from '../lib/vault.ts'
import { within } from '../lib/wait.ts'
import { Avatar, Combobox, Flow, fmt, Icon, msg, openManage, useLive, type Option } from '../ui/kit.tsx'
import { ModelPicker } from '../ui/ModelPicker.tsx'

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
  const close = () => toPage(at.tabId, { type: 'close' })
  return (
    <div className="w">
      {!vault || !vaults.some((v) => vaultSize(v) || linked(v)) ? (
        <><Top title="还没有资料" close={close} /><div className="w-body"><button className="btn main big" onClick={() => openManage()}>去添加资料</button></div></>
      ) : at.req.mode === 'pick' && at.req.field ? (
        <Pick key={at.req.at} tabId={at.tabId} field={at.req.field} vaults={users} vault={vault} close={close} />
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
function Pick({ tabId, field: f, vaults, vault, close, back }: { tabId: number; field: PageField; vaults: Vault[]; vault: Vault; close: () => void; /** 从填写结果里进来的，传完回到结果 */ back?: () => void }) {
  const docs = useLive(() => docsOf(vault.id), [vault.id])
  const [id, setId] = useState('')
  const [way, setWay] = useState<'zh' | 'en'>(hasCjk(f.label) || !f.label ? 'zh' : 'en')
  const [names, setNames] = useState<{ zh?: string; en?: string }>({})
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const cat = docCategory(f.label) ?? docCategory(f.section)
  const ok = (docs ?? []).filter((d) => !d.held && !d.gone && d.status !== 'staged' && accepts(f.accept, d.name, d.mime)).sort((a, b) => +(b.category === cat) - +(a.category === cat))
  const d = ok.find((x) => x.id === id) ?? ok[0]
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
      if (await attachDoc(tabId, vault, f, d.id, name + ext)) (back ?? close)()
      else setNote('网页没有接受这个文件，请手动上传')
    } catch (e) { setNote(msg(e)) } finally { setBusy(false) }
  }
  const row = (k: 'zh' | 'en') => (
    <div className={`name ${way === k ? 'on' : ''}`}><input type="radio" name="name" aria-label={k === 'zh' ? '用中文名' : '用英文名'} checked={way === k} onChange={() => setWay(k)} />
      <input className="own" aria-label={k === 'zh' ? '中文文件名' : '英文文件名'} value={names[k] ?? preset(k)} onFocus={() => setWay(k)} onChange={(e) => { const x = e.target.value; setNames((y) => ({ ...y, [k]: x })) }} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) void use() }} /><span className="dim">{ext}</span></div>
  )
  return (
    <>
      <Top title={f.label ? `选文件：${f.label.slice(0, 14)}` : '选择文件'} close={close} back={back} />
      <div className="w-body">
        <div className="lines"><UserLine vaults={vaults} vault={vault} />
          {d && <div className="line"><span>文件</span><Combobox inline label="文件" value={d.id} onChange={setId} search="搜索文件" options={ok.map((x) => ({ id: x.id, label: x.title || x.name, hint: `${x.category === cat ? '符合要求，' : ''}${x.name}` }))} /></div>}</div>
        {docs && !d && <p className="dim">{docs.length ? `「${vault.name}」的文件格式都不符合这里的要求${f.accept ? `（${f.accept}）` : ''}。` : `「${vault.name}」还没有文件。`}</p>}
        {d && <>
          <div className="names" role="radiogroup" aria-label="上传时的文件名">
            <p className="dim small">上传用的文件名</p>
            {row('zh')}{row('en')}
          </div>
          <button className="btn main big" disabled={busy || !name} onClick={() => void use()}>上传这个文件</button>
        </>}
        <p className="oops small" role="alert">{note}</p>
      </div>
    </>
  )
}

// ---- 填表 ----
function Fill({ tabId, req, vaults, vault, close }: { tabId: number; req: WidgetRequest; vaults: Vault[]; vault: Vault; close: () => void }) {
  const models = useLive(getModels, [])
  const [pre, setPre] = useState<Preview>()
  const [report, setReport] = useState<FillReport>()
  const [remark, setRemark] = useState('')
  const [step, setStep] = useState('')
  const [error, setError] = useState('')
  const [cost, setCost] = useState(0)
  const [view, setView] = useState<'fill' | 'read' | 'clip'>('fill')
  /** 正在为哪个上传框另选文件 */
  const [pick, setPick] = useState<PageField>()
  // 分析结果留着，切走再回来不用重新分析；换了用户或页面才作废
  const [read, setRead] = useState<{ key: string; a: Analysis }>()
  const abort = useRef<AbortController>(null)
  const print = useRef('')
  const now = useRef({ vault, remark })
  now.current = { vault, remark }

  const look = useCallback(async () => {
    try {
      const p = await preview(tabId, now.current.vault)
      print.current = await page.fingerprint(tabId)
      setPre(p)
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
    const i = setInterval(async () => {
      if (document.hidden || abort.current) return
      const p = await page.fingerprint(tabId).catch(() => print.current)
      if (p !== print.current) { print.current = p; soon() }
    }, 1500)
    return () => { clearInterval(i); clearTimeout(t); chrome.storage.onChanged.removeListener(h) }
  }, [look, tabId])

  const total = pre?.fields.length ?? 0
  const done = pre ? sorted(pre, report).list.filter((x) => x.outcome === 'filled').length : 0
  useEffect(() => { if (report && pre) toPage(tabId, { type: 'status', text: `已填 ${done} / ${total}` }) }, [!!report, done, total])

  const fill = useCallback(async () => {
    if (abort.current) return
    const ctl = (abort.current = new AbortController())
    const from = Date.now()
    setError('')
    setStep('正在识别页面')
    try {
      const r = await runFill(tabId, now.current.vault, now.current.remark, setStep, ctl.signal)
      await look()
      // 接着填时，之前几次的结果也留着
      setReport((old) => (old && old.info.load === r.info.load ? { ...r, results: [...old.results.filter((x) => !r.results.some((y) => y.field.id === x.field.id)), ...r.results] } : r))
      setCost((await getUsage()).filter((u) => u.at >= from && (u.task === 'fill' || u.task === 'mcp')).reduce((n, u) => n + u.input + u.output, 0))
    } catch (e) { if (!ctl.signal.aborted) setError(msg(e)) } finally { abort.current = null; setStep('') }
  }, [tabId, look])
  useEffect(() => { if (req.go && Date.now() - req.at < 10_000) void fill() }, [req.at])
  useEffect(() => () => abort.current?.abort(), [])

  useEffect(() => toPage(tabId, { type: 'bar', back: view !== 'fill' || !!pick }), [tabId, view, !!pick])

  if (!models) return null
  const n = pre ? sorted(pre, report).list.filter((x) => x.outcome === 'empty' || (x.outcome === 'ask' && !x.value)).length : 0
  const title = !pre ? '正在识别' : report ? `已填 ${done} / ${total}` : n ? `${n} 项可填` : total ? '都填好了' : '这个页面没有表单'
  const ready = modelReady(models)
  // 说明都在按钮下面固定的一行里，不会把下面的内容顶下去
  const asked = vault.asks?.length ?? 0
  const line: { text: string; bad?: boolean; do?: { label: string; run: () => unknown } } =
    error ? { text: error, bad: true }
    : report?.warning ? { text: report.warning, bad: true }
    : report?.saved.length ? { text: `从连接器存进资料：${report.saved.map((s) => s.label).join('、')}`, do: { label: '撤回', run: async () => { await unsave(vault.id, report.saved); setReport({ ...report, saved: [] }) } } }
    : report ? { text: cost ? `用了 ${fmt(cost)} tokens` : '没有消耗 token' }
    : asked || live(vault).length ? { text: `资料里有 ${asked ? `${asked} 个问题` : `${live(vault).length} 处改动`}等你确认`, do: { label: '去看看', run: () => openManage() } }
    : { text: '' }
  const bare = !!pre && !total && !report
  const key = `${vault.id}|${pre?.info.load}|${pre?.info.path}`
  const got = read?.key === key ? read.a : undefined
  const acts = <><button className="btn" aria-pressed={view === 'read'} disabled={!pre || !ready} title={ready ? undefined : '先选一个模型'} onClick={() => setView('read')}>分析这个页面</button>
    <button className="btn" aria-pressed={view === 'clip'} disabled={!pre} onClick={() => setView('clip')}>整理到连接器</button></>
  if (pick) return <Pick tabId={tabId} field={pick} vaults={vaults} vault={vault} close={close} back={() => { setPick(undefined); void look() }} />
  /** 改掉几项的结果，再看一眼页面 */
  const settle = async (xs: FillResult[]) => {
    const by = new Map(xs.map((x) => [x.field.id, x]))
    setError('')
    setReport((r) => (r ? { ...r, results: [...r.results.filter((x) => !by.has(x.field.id)), ...xs] } : r))
    await look()
  }
  return (
    <>
      <Top title={view === 'read' ? '分析这个页面' : view === 'clip' ? '整理到连接器' : title} close={close} back={view === 'fill' ? undefined : () => setView('fill')} />
      <div className="w-set">
        <div className="line"><span>用户</span><Combobox inline label="用户" value={vault.id} options={vaults.map(userOption)} search="搜索用户" onChange={(id) => void setActiveVault(id)} /></div>
        <div className="line"><span>模型</span><ModelPicker inline /></div>
      </div>
      {view === 'read' ? <div className="w-view"><Read key={key} tabId={tabId} vault={vault} info={pre!.info} a={got} setA={(a) => setRead({ key, a })} onClip={() => setView('clip')} /></div> : view === 'clip' ? <div className="w-view"><Clip tabId={tabId} vault={vault} info={pre!.info} a={got} /></div> : null}
      {bare && view === 'fill' && <div className="w-acts">{acts}{error && <p className="small bad" role="alert">{error}</p>}</div>}
      <div className="w-fill" hidden={view !== 'fill' || bare}>
        <textarea className="w-remark" aria-label="备注" rows={2} value={remark} onChange={(e) => setRemark(e.target.value)} placeholder="备注，例如：用最近一段实习" />
        {step ? <button className="btn big" onClick={() => { abort.current?.abort(); setStep('') }}><span className="spin" /><span className="clip">{step}</span><span className="dim small">取消</span></button>
          : <button className="btn main big" disabled={!n} onClick={fill}>{report ? n ? '继续填写' : '没有要填的了' : '填写'}</button>}
        <p className={`w-note small ${line.bad ? 'bad' : 'dim'}`} role="status"><span className="clip" title={line.text}>{line.text}</span>{line.do && <button className="link" onClick={() => void line.do!.run()}>{line.do.label}</button>}</p>
        <Results pre={pre} r={report} vault={vault} onLocate={(id) => void page.locate(tabId, id)} onChoose={async (f, c) => {
          try {
            const value = await choose(tabId, vault, pre!, f, c)
            if (value === null) { setError(`页面没有接受「${c.value.slice(0, 24)}」，请手动填写`); return }
            await settle([{ field: f, outcome: 'filled', value, note: c.doc ? '' : '你选的', ref: c.ref }])
          } catch (e) { setError(msg(e)) }
        }} onApprove={async (xs) => {
          try { await approve(tabId, vault, pre!, xs); await settle(xs.map((x) => ({ ...x, outcome: 'filled', note: '', choices: undefined }))) } catch (e) { setError(msg(e)) }
        }} onPick={setPick} onUndo={async () => { await page.undo(tabId); setReport(undefined); toPage(tabId, { type: 'status', text: '' }); await look() }} />
      </div>
      {view === 'fill' && !bare && <Learn tabId={tabId} vault={vault} host={pre?.info.host ?? ''} />}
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
    return { field, outcome: 'filled', value, note: field.ours && x?.outcome === 'filled' ? x.note : '' }
  })
  return { list, of: (o: Outcome) => list.filter((x) => x.outcome === o) }
}
const SEG: Record<Outcome, string> = { ask: '待确认', empty: '没填上', filled: '已填好' }
const SEGS = Object.keys(SEG) as Outcome[]
interface ResultActs { onLocate: (id: string) => void; onChoose: (f: PageField, c: Choice) => Promise<void>; onApprove: (xs: FillResult[]) => Promise<void>; onPick: (f: PageField) => void; onUndo: () => void }
/** 三类结果共用一块固定的区域，切换着看 */
function Results({ pre, r, vault, onLocate, onChoose, onApprove, onPick, onUndo }: { pre?: Preview; r?: FillReport; vault: Vault } & ResultActs) {
  const [seg, setSeg] = useState<Outcome>('empty')
  const [busy, setBusy] = useState(false)
  const by = useMemo(() => { const s = pre && sorted(pre, r); return Object.fromEntries(SEGS.map((k) => [k, s?.of(k) ?? []])) as Record<Outcome, FillResult[]> }, [pre, r])
  const steps = useMemo(() => levels(pre?.fields ?? []), [pre])
  // 填完一轮后先看需要动手的
  const round = r?.info && r.docs
  useEffect(() => { if (r) setSeg(SEGS.find((k) => by[k].length) ?? 'filled') }, [round])
  const xs = by[seg]
  const ours = !!pre?.fields.some((f) => f.ours)
  const name = (k: Outcome) => (k === 'empty' && !r && !ours ? '可填' : SEG[k])
  const why = (c: Choice, long: boolean) => {
    if (c.doc) return r?.docs.find((d) => d.id === c.doc)?.title ?? ''
    const from = c.ref && resolveRef(vault, c.ref)
    return !from ? long ? '模型写的草稿' : '模型推断，资料里没有原文' : from === c.value ? '' : `资料里是「${from.slice(0, 40)}」`
  }
  const run = async (f: () => Promise<void>) => { setBusy(true); try { await f() } finally { setBusy(false) } }
  const put = by.ask.filter((x) => x.value)
  return (
    <section className="res">
      <div className="segs" role="tablist">{SEGS.map((k) => <button key={k} role="tab" aria-selected={seg === k} onClick={() => setSeg(k)}>{name(k)}<b>{by[k].length}</b></button>)}<span className="grow" /><button className="link small" title="撤销填写" style={{ visibility: ours ? 'visible' : 'hidden' }} onClick={onUndo}>撤销</button></div>
      <div className="res-list" key={seg}>
        {xs.length ? <Flow items={xs} id={(x) => x.field.id}>{(x) => (
          x.outcome === 'ask' ? <div className="pickone"><button className="where" title="在页面中定位" onClick={() => onLocate(x.field.id)}>{nameOf(x.field, steps)}</button>
            {x.value && <div className="now"><button className="grow" title={x.value} onClick={() => onLocate(x.field.id)}><b>{x.value}</b></button><button className="btn slim" disabled={busy} aria-label={`${nameOf(x.field, steps)}没问题`} onClick={() => void run(() => onApprove([x]))}>没问题</button></div>}
            {x.note && (x.value || !x.choices?.length || /不够详细/.test(x.note)) && <small className="why">{x.note}</small>}
            {x.choices?.filter((c) => c.value !== x.value).map((c) => <button key={c.value} className="choice" disabled={busy} title={c.value} onClick={() => void run(() => onChoose(x.field, c))}>{c.doc && <Icon n="file" />}<span className="grow"><span>{c.value.replace(/\|/g, '、')}</span>{why(c, x.field.kind === 'long') && <small>{why(c, x.field.kind === 'long')}</small>}</span>{c.doc && <em>上传</em>}</button>)}
            {x.field.kind === 'file' && <button className="link small" onClick={() => onPick(x.field)}>换一个文件</button>}</div>
          : <button onClick={() => (x.field.kind === 'file' && x.outcome === 'empty' ? onPick(x.field) : onLocate(x.field.id))} title={x.field.kind === 'file' && x.outcome === 'empty' ? '选文件' : '在页面中定位'}><span>{nameOf(x.field, steps)}</span><span>{x.outcome !== 'empty' && <b title={x.value}>{x.value}</b>}{(x.note || (x.outcome === 'empty' && r)) && <small>{x.note || (r!.results.some((y) => y.field.id === x.field.id) ? '还空着' : '刚出现，点继续填写')}</small>}</span></button>
        )}</Flow> : <p className="none">{pre ? '没有' : ''}</p>}
      </div>
      <div className="res-foot">{seg === 'ask' && put.length > 1 && <button className="link small" disabled={busy} onClick={() => void run(() => onApprove(put))}>填上的 {put.length} 项都没问题</button>}</div>
    </section>
  )
}

/** 用户在页面上改过或补填的内容：平时不占地方，有了才在底部出现一行，点开逐项挑 */
function Learn({ tabId, vault, host }: { tabId: number; vault: Vault; host: string }) {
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
    for (const e of all.filter((x) => x.vaultId === vault.id && x.host === host)) {
      const ref = findRef(vault, e.value)
      if (ref) known.push({ e, ref })
      else show.push(e)
    }
    return { show, known }
  }, [all, vault, host])
  const same = (a: Edit, b: Edit) => a.sig === b.sig && a.host === b.host && a.vaultId === b.vaultId
  const drop = (gone: Edit[]) => changeEdits((xs) => xs.filter((e) => !gone.some((g) => same(g, e) && g.value === e.value)))
  useEffect(() => {
    if (!known.length) return
    void (async () => {
      for (const { e, ref } of known) await remember(e.vaultId, e.host, { [e.sig]: { ref, at: Date.now(), by: 'user' } })
      await drop(known.map((k) => k.e))
    })()
  }, [known])
  const tick = (e: Edit, off: boolean) => { setAll((xs) => xs.map((x) => (same(x, e) ? { ...x, off } : x))); void changeEdits((xs) => xs.map((x) => (same(x, e) ? { ...x, off } : x))) }
  const chosen = show.filter((e) => !e.off)
  const save = async () => {
    setBusy(true)
    setSaid(undefined)
    try {
      // 刚打完字就点过来的，也要算上
      await page.flush(tabId)
      const { edits = [] } = (await chrome.storage.session.get('edits')) as { edits?: Edit[] }
      const chosen = edits.filter((e) => !e.off && e.vaultId === vault.id && e.host === host && !findRef(vault, e.value))
      if (!chosen.length) { setOpen(true); return }
      await within((async () => { await saveEdits(vault.id, chosen); await drop(chosen) })(), 9000, '浏览器存储没有响应，再点一次试试')
      setOpen(false)
      setSaid({ text: `已存进资料：${chosen.map((e) => e.label).join('、')}` })
    } catch (e) { setSaid({ text: `没有存上：${msg(e)}`, bad: true }) } finally { setBusy(false) }
  }
  if (!show.length && !said) return null
  return (
    <section className="learn">
      {open && show.length > 0 && <div className="learn-list">{show.map((e) => <label key={e.sig}><input type="checkbox" checked={!e.off} onChange={(x) => tick(e, !x.target.checked)} /><span>{e.label}</span><b title={e.value}>{e.value}</b></label>)}</div>}
      {said ? <p className={`clip ${said.bad ? 'bad' : ''}`} role="status" title={said.text}>{said.text}</p> : <button className="learn-n" aria-expanded={open} onClick={() => setOpen(!open)}>你补填了 {show.length} 项<Icon n="down" /></button>}
      {show.length > 0 && <button className="btn main slim" disabled={busy} onClick={() => void save()}>{busy ? '正在存' : chosen.length && chosen.length < show.length ? `存 ${chosen.length} 项` : '存进资料'}</button>}
    </section>
  )
}

// ---- 这个页面还能做什么 ----
type Info = Preview['info']
/** 把页面整理成笔记，写进有编辑权限的连接器 */
function Clip({ tabId, vault, info, a }: { tabId: number; vault: Vault; info: Info; a?: Analysis }) {
  const all = useLive(() => sourcesOf(vault.id), [vault.id])
  const last = useLive(getClipTo, [])
  const [id, setId] = useState('')
  const [dest, setDest] = useState('')
  const [what, setWhat] = useState<'page' | 'read'>(a ? 'read' : 'page')
  const [note, setNote] = useState('')
  const [step, setStep] = useState('')
  const [err, setErr] = useState('')
  const [made, setMade] = useState<{ title: string; url: string; at: string }>()
  // 旧版本接入的连接器还没记过能不能写
  useEffect(() => { for (const s of all ?? []) if (s.kind === 'mcp' && !s.offline && !s.writes) void refreshTools(s).catch(() => {}) }, [all?.map((s) => s.id).join()])
  const list = (all ?? []).filter(writable)
  const s = list.find((x) => x.id === id) ?? list.find((x) => x.id === last) ?? list[0]
  const idx = useLive(async () => (s ? getIndex(s.id) : null), [s?.id])
  useEffect(() => { setDest('') }, [s?.id])
  if (!all) return null
  if (!s) return <p className="dim small">还没有可以写入的连接器。<button className="link" onClick={() => openManage()}>去连接</button></p>
  const spots = places(idx ?? null)
  const where = [dest, s.dest, spots[0]?.id].find((x) => x && spots.some((y) => y.id === x)) ?? ''
  const go = async () => {
    setErr(''); setMade(undefined)
    try {
      setStep(what === 'read' ? '正在写入' : '正在读取页面')
      const t = await chrome.tabs.get(tabId)
      const got = await clipPage(tabId, s, where, note.trim(), { ...info, url: t.url ?? `https://${info.host}${info.path}` }, setStep, what === 'read' && a ? { title: `分析：${info.title || info.host}`, markdown: asMarkdown(a) } : undefined)
      await setClipTo(s.id)
      setMade({ ...got, at: s.name })
    } catch (e) { setErr(msg(e)) } finally { setStep('') }
  }
  return (
    <div className="w-body">
      {a && <div className="seg wide" role="group" aria-label="整理什么"><button aria-pressed={what === 'page'} onClick={() => setWhat('page')}>页面内容</button><button aria-pressed={what === 'read'} onClick={() => setWhat('read')}>分析结果</button></div>}
      <div className="lines">
        <div className="line"><span>存到</span><Combobox inline label="连接器" value={s.id} options={list.map((x) => ({ id: x.id, label: x.name, hint: x.url }))} search="搜索连接器" onChange={setId} /></div>
        {spots.length > 0 && <div className="line"><span>位置</span><Combobox inline label="位置" value={where} options={spots} search="搜索空间或页面" onChange={setDest} /></div>}
        {what === 'page' && <label className="line top"><span>说明</span><textarea rows={3} aria-label="整理说明" value={note} onChange={(e) => setNote(e.target.value)} placeholder="例如：只要申请条件和截止日期，做成表格" /></label>}
      </div>
      <button className="btn main big" disabled={!!step} onClick={() => void go()}>{step ? <><span className="spin" />{step}</> : `整理到 ${s.name}`}</button>
      {made && <p className="say">已在 {made.at} 新建「{made.title}」{made.url && <button className="link" onClick={() => void chrome.tabs.create({ url: made.url })}>打开</button>}</p>}
      {err && <p className="say bad" role="alert">{err}</p>}
    </div>
  )
}

const asMarkdown = (a: Analysis) => [a.summary, ...([['契合点', a.match], ['差距', a.gap], ['建议', a.advice]] as const).flatMap(([t, xs]) => (xs.length ? [`## ${t}`, xs.map((x) => `- ${x}`).join('\n')] : [])), ...(a.draft ? ['## 邮件草稿', `**${a.draft.subject}**`, a.draft.body] : [])].join('\n\n')

/** 岗位、导师主页、项目介绍：对照资料分析 */
function Read({ tabId, vault, info, a, setA, onClip }: { tabId: number; vault: Vault; info: Info; a?: Analysis; setA: (a: Analysis) => void; onClip: () => void }) {
  const [err, setErr] = useState('')
  const [copied, setCopied] = useState(false)
  const [again, setAgain] = useState(0)
  useEffect(() => {
    if (a) return
    let on = true
    setErr('')
    void (async () => {
      try {
        const text = await page.pageText(tabId, 7000)
        if (text.length < 60) throw new Error('页面上没有足够的文字')
        const got = await analyze(info, text, vault)
        if (on) setA(got)
      } catch (e) { if (on) setErr(msg(e)) }
    })()
    return () => { on = false }
  }, [again])
  const list = (t: string, xs: string[]) => xs.length > 0 && <section><h2>{t}</h2><ul className="dots">{xs.map((x) => <li key={x}>{x}</li>)}</ul></section>
  if (err) return <p className="say bad" role="alert">{err}<button className="link" onClick={() => setAgain(again + 1)}>重试</button></p>
  if (!a) return <p className="say"><span className="spin" />正在对照资料分析</p>
  return (
    <div className="read">
      <p>{a.summary}</p>{list('契合点', a.match)}{list('差距', a.gap)}{list('建议', a.advice)}
      {a.draft && <section><h2>邮件草稿 <button className="link small" onClick={async () => { await navigator.clipboard.writeText(`${a.draft!.subject}\n\n${a.draft!.body}`); setCopied(true) }}>{copied ? '已复制' : '复制'}</button></h2><p className="mail"><b>{a.draft.subject}</b>{'\n\n'}{a.draft.body}</p></section>}
      <button className="btn main big" onClick={onClip}>把分析结果整理到连接器</button>
    </div>
  )
}
