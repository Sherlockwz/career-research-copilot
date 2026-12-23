// 网页里的填写窗口：选用户、选模型、写备注，点一下填写。运行在扩展自己的 iframe 中，网页读不到里面的内容。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Edit, FillResult, Outcome, Vault, WidgetRequest } from '../lib/types.ts'
import { analyze, type Analysis } from '../lib/ai.ts'
import { docsOf, listVaults } from '../lib/db.ts'
import { attachDoc, findRef, preview, runFill, saveEdits, unsave, type FillReport, type Preview } from '../lib/fill.ts'
import { accepts, docCategory, fileName, fullLabel } from '../lib/match.ts'
import * as page from '../lib/page.ts'
import { activeModel, changeEdits, changeModels, getActiveVault, getModels, getUsage, modelKeys, modelName, remember, setActiveVault } from '../lib/store.ts'
import { vaultSize } from '../lib/vault.ts'
import { Avatar, fmt, Icon, msg, openManage, useLive } from '../ui/kit.tsx'

const toPage = (tabId: number, m: object) => void chrome.tabs.sendMessage(tabId, m, { frameId: 0 }).catch(() => {})

export function Widget() {
  const [at, setAt] = useState<{ tabId: number; req: WidgetRequest }>()
  const box = useRef<HTMLDivElement>(null)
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
  useEffect(() => {
    if (tabId === undefined || !box.current) return
    const o = new ResizeObserver(([e]) => toPage(tabId, { type: 'size', height: Math.ceil(e.borderBoxSize[0].blockSize) }))
    o.observe(box.current)
    return () => o.disconnect()
  }, [tabId, !vaults || active === undefined])

  if (!at || !vaults || active === undefined) return null
  const vault = vaults.find((v) => v.id === active) ?? vaults[0]
  const close = () => toPage(at.tabId, { type: 'close' })
  return (
    <div className="w" ref={box}>
      {!vault || !vaults.some(vaultSize) ? (
        <><Top title="还没有资料" close={close} /><div className="w-body"><p className="dim">先放一份简历、营业执照或任何资料进来，AI 会整理好，之后就能在这里一键填写。</p><button className="btn main big" onClick={() => openManage()}>去添加资料</button></div></>
      ) : at.req.mode === 'pick' && at.req.field ? (
        <Pick key={at.req.at} tabId={at.tabId} req={at.req} vaults={vaults} vault={vault} close={close} />
      ) : (
        <Fill tabId={at.tabId} req={at.req} vaults={vaults} vault={vault} close={close} />
      )}
    </div>
  )
}

const Top = ({ title, close }: { title: string; close: () => void }) => (
  <header className="w-top"><h1>{title}</h1><button className="icon" onClick={() => openManage()} title="打开资料" aria-label="打开资料"><Icon n="user" /></button><button className="icon" onClick={close} title="收起" aria-label="收起"><Icon n="x" /></button></header>
)

function UserPicker({ vaults, vault }: { vaults: Vault[]; vault: Vault }) {
  return (
    <label className="line"><span>用户</span><Avatar id={vault.id} name={vault.name} />
      <select value={vault.id} onChange={(e) => void setActiveVault(e.target.value)}>{vaults.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select><Icon n="down" />
    </label>
  )
}

// ---- 上传框：选文件，直接点想要的文件名 ----
function Pick({ tabId, req, vaults, vault, close }: { tabId: number; req: WidgetRequest; vaults: Vault[]; vault: Vault; close: () => void }) {
  const f = req.field!
  const docs = useLive(() => docsOf(vault.id), [vault.id])
  const [note, setNote] = useState('')
  const cat = docCategory(f.label) ?? docCategory(f.section)
  const ok = (docs ?? []).filter((d) => !d.held && accepts(f.accept, d.name, d.mime)).sort((a, b) => +(b.category === cat) - +(a.category === cat))
  const use = async (id: string, lang: 'zh' | 'en') => {
    setNote('')
    try {
      const name = await attachDoc(tabId, vault, f, id, lang)
      if (name) close()
      else setNote('网页没有接受这个文件，请手动上传')
    } catch (e) { setNote(msg(e)) }
  }
  return (
    <>
      <Top title={f.label ? `选文件：${f.label.slice(0, 14)}` : '选择文件'} close={close} />
      <div className="w-body">
        <div className="lines"><UserPicker vaults={vaults} vault={vault} /></div>
        {docs && !ok.length && <p className="dim">{docs.length ? `「${vault.name}」的文件格式都不符合这里的要求${f.accept ? `（${f.accept}）` : ''}。` : `「${vault.name}」还没有文件。`}</p>}
        <ul className="picks">{ok.map((d) => {
          const [zh, en] = (['zh', 'en'] as const).map((l) => fileName(vault, { ...d, titleEn: d.titleEn ?? '' }, l))
          return <li key={d.id}>{d.category === cat && <small>符合要求</small>}<button onClick={() => void use(d.id, 'zh')} title={`以「${zh}」上传`}>{zh}</button>{en !== zh && <button onClick={() => void use(d.id, 'en')} title={`以「${en}」上传`}>{en}</button>}</li>
        })}</ul>
        {note && <p className="say bad" role="alert">{note}</p>}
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
  useEffect(() => {
    const t = setInterval(async () => {
      if (document.hidden || abort.current) return
      const p = await page.fingerprint(tabId).catch(() => print.current)
      if (p !== print.current) { print.current = p; await look() }
    }, 2000)
    return () => clearInterval(t)
  }, [look, tabId])

  const fill = useCallback(async () => {
    if (abort.current) return
    const ctl = (abort.current = new AbortController())
    const from = Date.now()
    setError('')
    setStep('正在识别页面')
    try {
      const r = await runFill(tabId, now.current.vault, now.current.remark, setStep, ctl.signal)
      setReport(r)
      setCost((await getUsage()).filter((u) => u.at >= from && (u.task === 'fill' || u.task === 'mcp')).reduce((n, u) => n + u.input + u.output, 0))
      toPage(tabId, { type: 'status', text: `已填 ${r.results.filter((x) => x.outcome !== 'empty').length} / ${r.results.length}` })
      await look()
    } catch (e) { if (!ctl.signal.aborted) setError(msg(e)) } finally { abort.current = null; setStep('') }
  }, [tabId, look])
  useEffect(() => { if (req.go && Date.now() - req.at < 10_000) void fill() }, [req.at])
  useEffect(() => () => abort.current?.abort(), [])

  if (!models) return null
  const n = pre?.open.length ?? 0
  const model = activeModel(models)
  const done = report?.results.filter((x) => x.outcome !== 'empty').length ?? 0
  const title = report ? `已填 ${done} / ${report.results.length}` : !pre ? '正在识别' : n ? `${n} 项可填` : pre.fields.length ? '都填好了' : '这个页面没有表单'
  return (
    <>
      <Top title={title} close={close} />
      <div className="w-body">
        {report && <><div className="meter" aria-hidden="true">{report.results.map((x) => <i key={x.field.id} className={x.outcome} />)}</div><p className="dim small">{cost ? `用了 ${fmt(cost)} tokens。` : '没有消耗 token。'}检查后请自行提交。</p></>}
        <div className="lines">
          <UserPicker vaults={vaults} vault={vault} />
          <label className="line"><span>模型</span>{model
            ? <><select value={models.active} onChange={(e) => { const k = e.target.value; void changeModels((m) => { m.active = k }) }}>{modelKeys(models).map((k) => <option key={k} value={k}>{modelName(k)}</option>)}</select><Icon n="down" /></>
            : <button className="link" onClick={() => openManage('model')}>添加模型后能填更多</button>}</label>
          {model && !!pre?.fields.length && <label className="line top"><span>备注</span><textarea rows={1} value={remark} onChange={(e) => setRemark(e.target.value)} placeholder="例如：项目经历去 Notion 里找；用英文填" /></label>}
        </div>
        {error && <p className="say bad" role="alert">{error}</p>}
        {step ? <button className="btn big" onClick={() => { abort.current?.abort(); setStep('') }}><span className="spin" />{step}<span className="dim small">取消</span></button>
          : n > 0 || (report && remark) ? <button className="btn main big" onClick={fill}>{report ? '继续填写' : '填写'}</button> : null}
        {report?.warning && <p className="say warn">{report.warning}</p>}
        {!!report?.saved.length && <p className="say">已存进资料：{report.saved.map((s) => s.label).join('、')} <button className="link" onClick={async () => { await unsave(vault.id, report.saved); setReport({ ...report, saved: [] }) }}>撤回</button></p>}
        <Learn vault={vault} />
        {report && <Results r={report} tabId={tabId} onUndo={async () => { await page.undo(tabId); setReport(undefined); toPage(tabId, { type: 'status', text: '' }); await look() }} />}
        {pre && !pre.fields.length && <Read tabId={tabId} vault={vault} info={pre.info} ready={!!model} />}
      </div>
    </>
  )
}

function Results({ r, tabId, onUndo }: { r: FillReport; tabId: number; onUndo: () => void }) {
  const of = (o: Outcome) => r.results.filter((x) => x.outcome === o)
  const item = (x: FillResult) => (
    <li key={x.field.id}><button onClick={() => void page.locate(tabId, x.field.id)} title="在页面中定位"><span>{fullLabel(x.field)}</span>{x.outcome !== 'empty' && <b>{x.value}</b>}{x.note && <small>{x.note}</small>}</button></li>
  )
  const [filled, review, empty] = [of('filled'), of('review'), of('empty')]
  return (
    <div className="res">
      {review.length > 0 && <section><h2 className="review">请核对 {review.length} 项</h2><ul>{review.map(item)}</ul></section>}
      {empty.length > 0 && <section><h2>没填上 {empty.length} 项</h2><ul>{empty.map(item)}</ul></section>}
      {filled.length > 0 && <details><summary>已填好 {filled.length} 项</summary><ul>{filled.map(item)}</ul></details>}
      {filled.length + review.length > 0 && <button className="link small" onClick={onUndo}>撤销这次填写</button>}
    </div>
  )
}

/** 用户在页面上改过或补填的内容，一次点击存进资料 */
function Learn({ vault }: { vault: Vault }) {
  const [all, setAll] = useState<Edit[]>([])
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const load = () => void chrome.storage.session.get('edits').then((r) => setAll((r.edits as Edit[]) ?? []))
    load()
    const h = (c: Record<string, unknown>, area: string) => { if (area === 'session' && 'edits' in c) load() }
    chrome.storage.onChanged.addListener(h)
    return () => chrome.storage.onChanged.removeListener(h)
  }, [])
  // 改成了资料里已有的另一个值：只是对应关系记错了，静默修正
  const { show, known } = useMemo(() => {
    const show: Edit[] = []
    const known: { e: Edit; ref: string }[] = []
    for (const e of all.filter((x) => x.vaultId === vault.id)) {
      const ref = findRef(vault, e.value)
      if (ref) known.push({ e, ref })
      else show.push(e)
    }
    return { show, known }
  }, [all, vault])
  const drop = (gone: Edit[]) => changeEdits((xs) => xs.filter((e) => !gone.some((g) => g.sig === e.sig && g.host === e.host && g.vaultId === e.vaultId && g.value === e.value)))
  useEffect(() => {
    if (!known.length) return
    void (async () => {
      for (const { e, ref } of known) await remember(e.vaultId, e.host, { [e.sig]: { ref, at: Date.now(), by: 'user' } })
      await drop(known.map((k) => k.e))
    })()
  }, [known])
  if (!show.length) return null
  return (
    <section className="learn">
      <h2>你补填的内容，存进资料？</h2>
      <ul>{show.map((e) => <li key={e.host + e.sig}><span>{e.label}</span><b>{e.value}</b></li>)}</ul>
      <div className="row"><button className="btn main" disabled={busy} onClick={async () => { setBusy(true); try { await saveEdits(vault.id, show); await drop(show) } finally { setBusy(false) } }}>存进资料</button><button className="btn" onClick={() => void drop(show)}>不用</button></div>
    </section>
  )
}

/** 没有表单的页面：岗位、导师主页、项目介绍，对照资料分析 */
function Read({ tabId, vault, info, ready }: { tabId: number; vault: Vault; info: { host: string; title: string }; ready: boolean }) {
  const [a, setA] = useState<Analysis>()
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [copied, setCopied] = useState(false)
  const run = async () => {
    setBusy(true)
    setErr('')
    try {
      const text = await page.pageText(tabId, 7000)
      if (text.length < 60) throw new Error('页面上没有足够的文字')
      setA(await analyze(info, text, vault))
    } catch (e) { setErr(msg(e)) } finally { setBusy(false) }
  }
  const list = (t: string, xs: string[]) => xs.length > 0 && <section><h2>{t}</h2><ul className="dots">{xs.map((x) => <li key={x}>{x}</li>)}</ul></section>
  if (a) return (
    <div className="res">
      <p>{a.summary}</p>{list('契合点', a.match)}{list('差距', a.gap)}{list('建议', a.advice)}
      {a.draft && <section><h2>邮件草稿 <button className="link small" onClick={async () => { await navigator.clipboard.writeText(`${a.draft!.subject}\n\n${a.draft!.body}`); setCopied(true) }}>{copied ? '已复制' : '复制'}</button></h2><p className="mail"><b>{a.draft.subject}</b>{'\n\n'}{a.draft.body}</p></section>}
    </div>
  )
  return ready ? (
    <><p className="dim">如果这是岗位、导师主页或项目介绍，可以对照「{vault.name}」的资料看契合点，并起草联系邮件。</p>
      <button className="btn big" disabled={busy} onClick={run}>{busy ? <><span className="spin" />正在分析</> : '分析这个页面'}</button>
      {err && <p className="say bad" role="alert">{err}</p>}</>
  ) : null
}
