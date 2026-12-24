import { useEffect, useRef, useState } from 'react'
import type { Protocol, Provider, TaskKind, UsageEntry, Vault } from '../lib/types.ts'
import { clashes, exportAll, exportUser, importBackup, listVaults, readBackup, type Incoming } from '../lib/db.ts'
import { endpointUrl, hostOf, listModels, refreshModels, reloadModels } from '../lib/llm.ts'
import { changeModels, clearUsage, getFillStats, getModels, getUsage, modelsOf, setActiveVault, useModel } from '../lib/store.ts'
import { uid } from '../lib/vault.ts'
import { Avatar, dayStart, fmt, Icon, Modal, msg, sure, toast, useLive } from '../ui/kit.tsx'

// ---- 模型 ----
const PROTOCOL: Record<Protocol, string> = { openai: 'OpenAI 兼容', anthropic: 'Anthropic 兼容' }

export function Models() {
  const m = useLive(getModels, [])
  const [editing, setEditing] = useState<string>()
  useEffect(() => { void refreshModels() }, [])
  if (!m) return null
  const form = editing ?? (m.providers.length ? undefined : 'new')
  return (
    <>
      <header className="head"><h1>模型</h1></header>
      {m.providers.map((p) => form === p.id ? <ProviderForm key={p.id} from={p} close={() => setEditing(undefined)} /> : <Provided key={p.id} p={p} active={m.active} edit={() => setEditing(p.id)} />)}
      {form === 'new' ? <ProviderForm close={m.providers.length ? () => setEditing(undefined) : undefined} /> : <p className="after"><button className="btn" onClick={() => setEditing('new')}><Icon n="plus" />添加另一个接口</button></p>}
    </>
  )
}

/** 一个接口和它的模型列表，点一个就用它 */
function Provided({ p, active, edit }: { p: Provider; active: string; edit: () => void }) {
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  const host = hostOf(p.baseUrl)
  const all = modelsOf(p)
  const typed = q.trim()
  const shown = all.filter((x) => x.toLowerCase().includes(typed.toLowerCase()))
  const reload = async () => {
    setBusy(true)
    try { const n = await reloadModels(p.id); toast(n ? `${host} 有 ${n} 个模型` : `${host} 没有给出模型列表，可以直接输入模型名`) } catch (e) { toast({ bad: true, text: `没有刷新成功：${msg(e)}` }) } finally { setBusy(false) }
  }
  const use = (x: string) => { setQ(''); void useModel(`${p.id}|${x}`) }
  return (
    <section className="sec prov"><h2><b>{host}</b><small>{PROTOCOL[p.protocol]}</small></h2><div>
      <div className="row prov-top">
        <input className="input" aria-label={`在 ${host} 里找模型`} value={q} onChange={(e) => setQ(e.target.value)} placeholder={all.length ? `搜索 ${all.length} 个模型` : '输入模型名后回车'} onKeyDown={(e) => { if (e.key === 'Enter' && typed && !e.nativeEvent.isComposing) use(all.find((x) => x === typed) ?? (shown.length === 1 ? shown[0] : typed)) }} />
        <button className="icon" title="刷新模型列表" aria-label={`刷新 ${host} 的模型列表`} disabled={busy} onClick={() => void reload()}>{busy ? <span className="spin" /> : <Icon n="again" />}</button>
        <button className="link" onClick={edit}>修改</button>
        <button className="link danger" aria-label={`删除 ${host}`} onClick={async () => { if (await sure({ title: `删除「${host}」？`, body: '保存的 API Key 会一起删掉。', action: '删除' })) await changeModels((y) => { y.providers = y.providers.filter((z) => z.id !== p.id) }) }}>删除</button>
      </div>
      <div className="models" style={{ height: Math.min(254, Math.max(1, all.length) * 35 + 8) }} role="radiogroup" aria-label={`${host} 的模型`}>
        {shown.map((x) => { const k = `${p.id}|${x}`; return <label key={k} className="opt"><input type="radio" name="model" checked={active === k} onChange={() => void useModel(k)} /><span className="grow clip" title={x}>{x}</span></label> })}
        {!shown.length && <p className="dim small">{typed ? `按回车使用「${typed}」` : '没有模型列表'}</p>}
      </div>
    </div></section>
  )
}

function ProviderForm({ from, close }: { from?: Provider; close?: () => void }) {
  const [p, setP] = useState<Provider>(from ?? { id: uid(), protocol: 'openai', baseUrl: '', apiKey: '', models: [] })
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const set = (x: Partial<Provider>) => { setP((y) => ({ ...y, ...x })); setNote('') }
  let url = ''
  try { url = p.baseUrl.trim() ? endpointUrl(p.protocol, p.baseUrl) : '' } catch { /* 还没输完 */ }
  const save = async () => {
    const clean: Provider = { ...p, baseUrl: p.baseUrl.trim(), apiKey: p.apiKey.trim() }
    setBusy(true)
    setNote('')
    try {
      let text = ''
      try { clean.models = await listModels(clean) } catch (e) {
        const status = (e as { status?: number }).status
        // Key 不对或连不上就不存；只是没有列表接口的，照常可用
        if (!status || status === 401 || status === 403) throw e
      }
      text = clean.models.length ? `已连接，有 ${clean.models.length} 个模型` : `已保存。${hostOf(clean.baseUrl)} 没有给出模型列表，直接输入模型名就能用`
      clean.at = Date.now()
      await changeModels((m) => { m.providers = m.providers.some((x) => x.id === clean.id) ? m.providers.map((x) => (x.id === clean.id ? clean : x)) : [...m.providers, clean] })
      toast(text)
      close?.()
    } catch (e) { setNote(`没有连上，未保存。${msg(e)}`) } finally { setBusy(false) }
  }
  return (
    <form className="sec form" onSubmit={(e) => { e.preventDefault(); void save() }}>
      <h2>{from ? '修改接口' : '添加接口'}</h2>
      <div>
        <label><span>地址</span><input className="input" required value={p.baseUrl} placeholder="https://api.example.com" onChange={(e) => { const u = e.target.value; set({ baseUrl: u, ...(/anthropic|\/messages\/?$/.test(u) ? { protocol: 'anthropic' as const } : {}) }) }} /></label>
        <div className="row"><div className="seg" role="group" aria-label="接口协议">{(['openai', 'anthropic'] as Protocol[]).map((x) => <button key={x} type="button" aria-pressed={p.protocol === x} onClick={() => set({ protocol: x })}>{PROTOCOL[x]}</button>)}</div>
          <span className="grow dim small clip" title={url}>{url}</span></div>
        <label><span>API Key</span><input className="input" type="password" autoComplete="off" value={p.apiKey} onChange={(e) => set({ apiKey: e.target.value })} /></label>
        <div className="row"><button className="btn main" disabled={busy}>{busy ? <><span className="spin" />正在连接</> : '连接'}</button>{close && <button type="button" className="btn" onClick={close}>取消</button>}<span className="grow small bad" role="alert">{note}</span></div>
      </div>
    </form>
  )
}

// ---- 用量 ----
const TASK: Record<TaskKind, string> = { fill: '填写表单', parse: '整理资料', edit: '更新资料', mcp: '连接器查找', analyze: '分析页面', clip: '整理网页', test: '连接测试' }
const sum = (us: UsageEntry[]) => us.reduce((n, u) => n + u.input + u.output, 0)

export function Usage() {
  const usage = useLive(getUsage, [])
  const stats = useLive(getFillStats, []) ?? []
  if (!usage) return null
  const days = Array.from({ length: 14 }, (_, i) => dayStart(13 - i))
  const per = days.map((d, i) => { const us = usage.filter((u) => u.at >= d && (i === 13 || u.at < days[i + 1])); return { d: new Date(d), total: sum(us), input: us.reduce((n, u) => n + u.input, 0), calls: us.length } })
  const max = Math.max(...per.map((x) => x.total), 1)
  const month = usage.filter((u) => u.at >= dayStart(29))
  const cached = month.reduce((n, u) => n + u.cached, 0)
  const local = stats.reduce((n, s) => n + s.local, 0)
  const all = local + stats.reduce((n, s) => n + s.ai, 0)
  const by = (key: (u: UsageEntry) => string) => [...Map.groupBy(month, key)].map(([k, us]) => ({ k, n: us.length, input: us.reduce((a, u) => a + u.input, 0), output: us.reduce((a, u) => a + u.output, 0) })).sort((a, b) => b.input + b.output - a.input - a.output)
  const label = (d: Date) => `${d.getMonth() + 1}/${d.getDate()}`
  const table = (title: string, rows: ReturnType<typeof by>) => (
    <div className="block"><table><thead><tr><th>{title}</th><th className="n">次数</th><th className="n">输入</th><th className="n">输出</th></tr></thead><tbody>{rows.map((r) => <tr key={r.k}><td>{r.k}</td><td className="n">{r.n}</td><td className="n">{fmt(r.input)}</td><td className="n">{fmt(r.output)}</td></tr>)}</tbody></table></div>
  )
  return (
    <>
      <header className="head"><h1>用量</h1><span className="grow" />{usage.length > 0 && <button className="link danger" onClick={async () => { if (await sure({ title: '清空用量记录？', action: '清空' })) await clearUsage() }}>清空记录</button>}</header>
      <div className="stats">
        <div><span className="dim small">今天</span><b>{fmt(per[13].total)}</b></div>
        <div><span className="dim small">近 7 天</span><b>{fmt(sum(usage.filter((u) => u.at >= dayStart(6))))}</b></div>
        <div><span className="dim small">近 30 天</span><b>{fmt(sum(month))}</b>{cached > 0 && <span className="dim small">其中缓存命中 {fmt(cached)}</span>}</div>
        <div><span className="dim small">本地直接填写</span><b>{all ? `${Math.round((local / all) * 100)}%` : '暂无'}</b>{all > 0 && <span className="dim small">{local} 项没有用 token</span>}</div>
      </div>
      {month.length === 0 ? <p className="none">还没有调用记录。</p> : (
        <>
          <div className="block"><p className="dim small">近 14 天每日 token，最高 {fmt(max)}</p>
            <div className="bars" role="img" aria-label={`近 14 天每日 token：${per.map((x) => `${label(x.d)} ${x.total}`).join('，')}`}>{per.map((x) => <div key={+x.d} tabIndex={0}><i style={{ height: x.total ? `max(3px, ${(x.total / max) * 100}%)` : 0 }} /><span className="tip">{label(x.d)}：{x.total.toLocaleString()} tokens<br />输入 {x.input.toLocaleString()}，输出 {(x.total - x.input).toLocaleString()}，{x.calls} 次</span></div>)}</div>
            <div className="axis" aria-hidden="true">{per.map((x, i) => <span key={+x.d}>{i % 2 ? label(x.d) : ''}</span>)}</div>
          </div>
          <div className="cols">{table('近 30 天用途', by((u) => TASK[u.task]))}{table('近 30 天模型', by((u) => u.model))}</div>
          <div className="block"><table><thead><tr><th>最近调用</th><th>用途</th><th>对象</th><th className="n">输入</th><th className="n">输出</th></tr></thead><tbody>{usage.slice(-15).reverse().map((u, i) => <tr key={i}><td>{new Date(u.at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</td><td>{TASK[u.task]}</td><td style={{ overflowWrap: 'anywhere' }}>{u.target}</td><td className="n">{u.input.toLocaleString()}</td><td className="n">{u.output.toLocaleString()}</td></tr>)}</tbody></table></div>
        </>
      )}
    </>
  )
}

// ---- 导入与导出 ----
export const saveFile = (b: Blob, name: string) => {
  const u = URL.createObjectURL(b)
  Object.assign(document.createElement('a'), { href: u, download: name.replace(/[\\/:*?"<>|]/g, '_') }).click()
  setTimeout(() => URL.revokeObjectURL(u), 60_000)
}
const today = () => new Date().toISOString().slice(0, 10)
export const exportOne = async (v: Vault) => saveFile(await exportUser(v.id), `${v.name}-${today()}.zip`)

export function Backup() {
  const vaults = useLive(listVaults, []) ?? []
  const pick = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  /** 备份里有已经存在的用户，等着选怎么处理 */
  const [same, setSame] = useState<{ b: Incoming; names: string[] }>()
  const run = async (f: () => Promise<string>) => {
    setBusy(true)
    try { const text = await f(); if (text) toast(text) } catch (e) { toast({ bad: true, text: msg(e) }) } finally { setBusy(false) }
  }
  const put = (b: Incoming, replace: boolean) => run(async () => {
    setSame(undefined)
    const got = await importBackup(b, replace)
    if (got[0] && !got.some((v) => v.id === b.settings?.activeVault)) await setActiveVault(got[0].id)
    return `已导入${got.map((v) => `「${v.name}」`).join('、')}${b.settings?.models.providers.length ? '和模型设置' : ''}${b.users.some((u) => u.sources?.some((s) => s.offline)) ? '。连接器要重新授权' : ''}`
  })
  const load = (f: File) => run(async () => {
    const b = await readBackup(f)
    const names = (await clashes(b)).map((v) => v.name)
    if (names.length) setSame({ b, names })
    else await put(b, false)
    return ''
  })
  return (
    <>
      <header className="head"><h1>导入与导出</h1></header>
      <section className="sec"><h2>整个插件</h2><div>
        <div className="row"><button className="btn main" disabled={busy} onClick={() => void run(async () => { saveFile(await exportAll(), `顺手-全部-${today()}.zip`); return '' })}>{busy ? <><span className="spin" />正在处理</> : '全部导出'}</button><button className="btn" disabled={busy} onClick={() => pick.current?.click()}>导入</button></div>
        <p className="dim small tail">包含 API Key 和连接器授权，没有加密，不要发给别人。</p>
      </div></section>
      <section className="sec"><h2>单个用户</h2><div>
        <ul className="list tight">{vaults.map((v) => <li key={v.id}><Avatar v={v} /><b className="grow clip">{v.name}</b><button className="link" disabled={busy} onClick={() => void run(async () => { await exportOne(v); return '' })}>导出</button></li>)}</ul>
        <p className="dim small tail">不含 API Key 和连接器授权。</p>
      </div></section>
      <input ref={pick} type="file" accept=".zip,.json" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void load(f) }} />
      {same && <Modal title={`已经有${same.names.map((n) => `「${n}」`).join('、')}`} close={() => setSame(undefined)}>
        <p>用导入的替换，还是另存一份？替换时，这边多出来的文件和连接器会留着。</p>
        <div className="row"><button className="btn" onClick={() => void put(same.b, false)}>另存一份</button><button className="btn main" onClick={() => void put(same.b, true)}>替换</button></div>
      </Modal>}
    </>
  )
}
