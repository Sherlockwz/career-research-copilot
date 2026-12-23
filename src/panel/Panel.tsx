import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Edit, FillResult, Outcome, Vault } from '../lib/types.ts'
import { analyze, type Analysis } from '../lib/ai.ts'
import { createVault, listVaults } from '../lib/db.ts'
import { attachDoc, findRef, preview, runFill, saveEdits, type FillReport, type Preview } from '../lib/fill.ts'
import { accepts, fullLabel } from '../lib/match.ts'
import * as page from '../lib/page.ts'
import { changeEdits, getActiveVault, getModel, getUsage, modelReady, remember, setActiveVault } from '../lib/store.ts'
import { vaultSize } from '../lib/vault.ts'
import { Avatar, dayStart, fmt, Icon, msg, openManage, useLive } from '../ui/kit.tsx'

export function Panel() {
  const vaults = useLive(listVaults, [])
  const activeId = useLive(getActiveVault, [])
  const model = useLive(getModel, [])
  const usage = useLive(getUsage, []) ?? []
  const vault = vaults?.find((v) => v.id === activeId) ?? vaults?.[0]
  const tab = useActiveTab()

  if (!vaults || !model || activeId === undefined) return null
  const today = usage.filter((u) => u.at >= dayStart()).reduce((n, u) => n + u.input + u.output, 0)
  return (
    <div className="p">
      <header className="p-top">
        {vault ? <Switcher vaults={vaults} vault={vault} /> : <b className="grow">智填</b>}
        <button className="icon" onClick={() => openManage()} aria-label="管理信息库与设置" title="管理信息库与设置"><Icon n="gear" /></button>
      </header>
      <main className="p-main">
        {!vault || !vaultSize(vault) ? <Empty vault={vault} /> : !tab || !page.canAccess(tab.url) ? (
          <p className="muted">这是浏览器内置页面，无法读取。打开要填写的网页后，这里会自动识别表单。</p>
        ) : (
          <Work key={`${tab.id}|${vault.id}`} tab={tab} vault={vault} ready={modelReady(model)} />
        )}
      </main>
      <footer className="p-foot num">
        <span>今日 {fmt(today)} tokens</span>
        <button className="link" onClick={() => openManage('model')}>{modelReady(model) ? model[model.active].model : '配置模型'}</button>
      </footer>
    </div>
  )
}

function Empty({ vault }: { vault?: Vault }) {
  return (
    <div className="stack">
      <h2 style={{ fontSize: 17 }}>先放一份资料进来</h2>
      <p className="muted">上传简历、奖状或证明，内容会自动整理成信息库，之后打开任何表单都能一键填写。</p>
      <button className="btn main go" onClick={async () => { if (!vault) await setActiveVault((await createVault('我')).id); openManage() }}><Icon n="up" />上传资料</button>
    </div>
  )
}

function Switcher({ vaults, vault }: { vaults: Vault[]; vault: Vault }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const off = (e: Event) => { if (e instanceof KeyboardEvent ? e.key === 'Escape' : !ref.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('pointerdown', off)
    document.addEventListener('keydown', off)
    return () => { document.removeEventListener('pointerdown', off); document.removeEventListener('keydown', off) }
  }, [open])
  return (
    <div className="switch" ref={ref}>
      <button onClick={() => setOpen(!open)} aria-expanded={open} aria-label={`当前信息库：${vault.name}，点击切换`}>
        <Avatar id={vault.id} name={vault.name} /><b className="grow clip">{vault.name}</b><Icon n="down" />
      </button>
      {open && (
        <div className="menu">
          {vaults.map((v) => (
            <button key={v.id} onClick={() => { void setActiveVault(v.id); setOpen(false) }}>
              <Avatar id={v.id} name={v.name} /><span className="grow clip">{v.name}</span>{v.id === vault.id && <Icon n="check" />}
            </button>
          ))}
          <button className="muted" onClick={() => { openManage(); setOpen(false) }}><Icon n="plus" />新建或管理信息库</button>
        </div>
      )}
    </div>
  )
}

function useActiveTab() {
  const [tab, set] = useState<chrome.tabs.Tab | null>(null)
  useEffect(() => {
    const run = () => void page.activeTab().then(set)
    const upd = (_: number, c: { status?: string; url?: string }) => { if (c.status || c.url) run() }
    run()
    chrome.tabs.onActivated.addListener(run)
    chrome.tabs.onUpdated.addListener(upd)
    return () => { chrome.tabs.onActivated.removeListener(run); chrome.tabs.onUpdated.removeListener(upd) }
  }, [])
  return tab
}

function Work({ tab, vault, ready }: { tab: chrome.tabs.Tab; vault: Vault; ready: boolean }) {
  const tabId = tab.id!
  const [pre, setPre] = useState<Preview>()
  const [report, setReport] = useState<FillReport>()
  const [step, setStep] = useState('')
  const [error, setError] = useState('')
  const [cost, setCost] = useState(0)
  const abort = useRef<AbortController>(null)
  const print = useRef('')
  const latest = useRef(vault)
  latest.current = vault

  const look = useCallback(async () => {
    try {
      const p = await preview(tabId, latest.current)
      print.current = await page.fingerprint(tabId)
      setPre(p)
      // 刷新过，或多步表单换了一页：上次的结果不再对应眼前的字段
      const here = new Set(p.fields.map((f) => f.id))
      setReport((r) => (r && r.info.load === p.info.load && r.results.filter((x) => here.has(x.field.id)).length * 2 >= r.results.length ? r : undefined))
      setError('')
    } catch (e) {
      setError(/cannot access|cannot be scripted|must request permission/i.test(msg(e)) ? '浏览器不允许扩展读取这个页面。' : msg(e))
    }
  }, [tabId])

  // 自动识别；页面加载完、资料更新后重来
  useEffect(() => { if (tab.status === 'complete') void look() }, [look, tab.status, tab.url, vault.updatedAt])
  useEffect(() => { setReport(undefined); setError('') }, [tab.url])
  // 多步表单、动态新增的经历
  useEffect(() => {
    const t = setInterval(async () => {
      if (document.hidden || abort.current) return
      const now = await page.fingerprint(tabId).catch(() => print.current)
      if (now !== print.current) { print.current = now; await look() }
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
      setReport(await runFill(tabId, latest.current, setStep, ctl.signal))
      setCost((await getUsage()).filter((u) => u.at >= from && u.task !== 'parse').reduce((n, u) => n + u.input + u.output, 0))
      await look()
    } catch (e) { if (!ctl.signal.aborted) setError(msg(e)) } finally { abort.current = null; setStep('') }
  }, [tabId, look])

  // 快捷键：10 秒内的请求有效
  useEffect(() => {
    const check = async () => {
      const { fillRequest } = (await chrome.storage.session.get('fillRequest')) as { fillRequest?: number }
      if (!fillRequest) return
      await chrome.storage.session.remove('fillRequest')
      if (Date.now() - fillRequest < 10_000) void fill()
    }
    void check()
    const h = (c: Record<string, chrome.storage.StorageChange>, area: string) => { if (area === 'session' && c.fillRequest?.newValue) void check() }
    chrome.storage.onChanged.addListener(h)
    return () => chrome.storage.onChanged.removeListener(h)
  }, [fill])
  useEffect(() => () => abort.current?.abort(), [])

  if (error && !pre) return <p className="note bad" role="alert">{error}</p>
  if (!pre) return <p className="row muted"><span className="spin" />正在识别页面</p>

  const n = pre.open.length
  const sure = pre.match.plans.length + pre.files.length
  const host = pre.info.host
  return (
    <>
      <div>
        <p className="muted small clip" title={pre.info.title}>{host}</p>
        {report ? <Summary r={report} cost={cost} /> : pre.fields.length ? (
          <>
            <p className="count num">{n ? `${n} 项待填` : '都填好了'}</p>
            {n > 0 && <p className="muted small">{sure ? `${sure} 项可直接填写` : '没有能直接对应的内容'}{pre.files.length ? `，含 ${pre.files.length} 个附件` : ''}{pre.match.unresolved.length ? `，${pre.match.unresolved.length} 项${ready ? '交给模型判断' : '需要配置模型'}` : ''}</p>}
          </>
        ) : <p className="count" style={{ fontSize: 20 }}>这个页面没有表单</p>}
      </div>

      {step ? (
        <button className="btn go" onClick={() => { abort.current?.abort(); setStep('') }}><span className="spin" />{step}…<span className="faint small">取消</span></button>
      ) : n > 0 ? (
        <button className="btn main go" onClick={fill}>{report ? '继续填写剩余项' : '一键填写'}</button>
      ) : null}

      {error && <p className="note bad" role="alert">{error}</p>}
      {report?.warning && <p className="note warn">{report.warning}</p>}
      <Pending vault={vault} />
      {report && <Results r={report} tabId={tabId} vaultId={vault.id} onUndo={async () => { await page.undo(tabId); setReport(undefined); await look() }} />}
      {!pre.fields.length && <Analyze tabId={tabId} vault={vault} info={pre.info} ready={ready} />}
    </>
  )
}

function Summary({ r, cost }: { r: FillReport; cost: number }) {
  const count = (o: Outcome) => r.results.filter((x) => x.outcome === o).length
  const [ok, review, total] = [count('filled'), count('review'), r.results.length]
  return (
    <div className="stack" style={{ gap: 8 }}>
      <p className="count num">已填 {ok + review} / {total}</p>
      <div className="meter" aria-hidden="true"><i style={{ width: `${(ok / total) * 100}%` }} /><i className="r" style={{ width: `${(review / total) * 100}%` }} /></div>
      <p className="muted small num">{cost ? `用了 ${fmt(cost)} tokens` : '没有消耗 token'}。检查无误后请自行提交。</p>
    </div>
  )
}

function Results({ r, tabId, vaultId, onUndo }: { r: FillReport; tabId: number; vaultId: string; onUndo: () => void }) {
  const [attached, setAttached] = useState<Record<string, string>>({})
  const of = (o: Outcome) => r.results.filter((x) => x.outcome === o)
  const item = (x: FillResult) => {
    const files = x.field.kind === 'file' && x.outcome === 'empty' ? r.docs.filter((d) => accepts(x.field.accept, d.name, d.mime)) : []
    return (
      <li key={x.field.id}>
        <button onClick={() => void page.locate(tabId, x.field.id)} title="在页面中定位">
          <span className="row between"><span className="clip">{fullLabel(x.field)}</span>{x.field.required && x.outcome === 'empty' && <span className="tag">必填</span>}</span>
          {x.outcome !== 'empty' && <span className="clip muted small">{x.value}</span>}
          {(attached[x.field.id] ?? x.note) && <span className="faint small">{attached[x.field.id] ?? x.note}</span>}
        </button>
        {files.length > 0 && !attached[x.field.id] && (
          <div className="pick">
            <select className="input" aria-label={`为「${x.field.label}」选择文件`} value="" onChange={async (e) => {
              const d = files.find((f) => f.id === e.target.value)!
              const ok = await attachDoc(tabId, vaultId, r.info.host, x.field, d.id)
              setAttached((a) => ({ ...a, [x.field.id]: ok ? `已附加 ${d.name}` : '页面没有接受这个文件' }))
            }}>
              <option value="" disabled>从信息库选择文件</option>
              {files.map((d) => <option key={d.id} value={d.id}>{d.title || d.name}</option>)}
            </select>
          </div>
        )}
      </li>
    )
  }
  const [filled, review, empty] = [of('filled'), of('review'), of('empty')]
  return (
    <>
      {review.length > 0 && <section className="card res"><h3><i className="dot r" />请核对 {review.length} 项</h3><ul>{review.map(item)}</ul></section>}
      {empty.length > 0 && <section className="card res"><h3><i className="dot e" />没填上 {empty.length} 项</h3><ul>{empty.map(item)}</ul></section>}
      {filled.length > 0 && <details className="card res"><summary>已填好 {filled.length} 项</summary><ul>{filled.map(item)}</ul></details>}
      {filled.length + review.length > 0 && <button className="link small" style={{ justifySelf: 'start' }} onClick={onUndo}>撤销这次填写</button>}
    </>
  )
}

/** 用户在页面上改过或补填的内容，一次点击全部存进信息库 */
function Pending({ vault }: { vault: Vault }) {
  const [all, setAll] = useState<Edit[]>([])
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const load = () => void chrome.storage.session.get('edits').then((r) => setAll((r.edits as Edit[]) ?? []))
    load()
    const h = (c: Record<string, unknown>, area: string) => { if (area === 'session' && 'edits' in c) load() }
    chrome.storage.onChanged.addListener(h)
    return () => chrome.storage.onChanged.removeListener(h)
  }, [])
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
  const drop = (gone: Edit[]) => changeEdits((all) => all.filter((e) => !gone.some((g) => g.sig === e.sig && g.host === e.host && g.vaultId === e.vaultId && g.value === e.value)))
  useEffect(() => {
    if (!known.length) return
    void (async () => {
      for (const { e, ref } of known) await remember(e.host, { [e.sig]: { ref, at: Date.now(), by: 'user' } })
      await drop(known.map((k) => k.e))
    })()
  }, [known])

  if (!show.length) return null
  return (
    <section className="card pad stack" style={{ padding: 12, gap: 9 }}>
      <b>存进信息库，下次自动填？</b>
      <ul className="small stack" style={{ gap: 3 }}>{show.map((e) => <li key={e.host + e.sig} className="clip"><span className="muted">{e.label}：</span>{e.value}</li>)}</ul>
      <div className="row">
        <button className="btn main sm" disabled={busy} onClick={async () => { setBusy(true); try { await saveEdits(vault.id, show); await drop(show) } finally { setBusy(false) } }}>全部存入</button>
        <button className="btn sm" onClick={() => void drop(show)}>不用</button>
      </div>
    </section>
  )
}

function Analyze({ tabId, vault, info, ready }: { tabId: number; vault: Vault; info: { host: string; title: string }; ready: boolean }) {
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
  const list = (t: string, xs: string[]) => xs.length > 0 && <div><h3>{t}</h3><ul>{xs.map((x) => <li key={x}>{x}</li>)}</ul></div>
  if (a) {
    return (
      <section className="card pad stack an">
        <p>{a.summary}</p>{list('契合点', a.match)}{list('差距', a.gap)}{list('建议', a.advice)}
        {a.draft && <div className="stack" style={{ gap: 6 }}><div className="row between"><h3>邮件草稿</h3><button className="link small" onClick={async () => { await navigator.clipboard.writeText(`${a.draft!.subject}\n\n${a.draft!.body}`); setCopied(true) }}>{copied ? '已复制' : '复制'}</button></div><b>{a.draft.subject}</b><p className="mail">{a.draft.body}</p></div>}
      </section>
    )
  }
  return (
    <div className="stack">
      <p className="muted">如果这是岗位、导师主页或项目介绍，可以对照「{vault.name}」的资料分析契合点，并起草联系邮件。</p>
      <button className="btn" disabled={busy || !ready} onClick={run}>{busy ? <><span className="spin" />正在分析</> : ready ? '分析这个页面' : '配置模型后可分析'}</button>
      {err && <p className="note bad" role="alert">{err}</p>}
    </div>
  )
}
