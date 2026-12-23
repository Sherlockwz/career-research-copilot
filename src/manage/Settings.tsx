import { useEffect, useRef, useState } from 'react'
import type { Protocol, Provider, TaskKind, UsageEntry } from '../lib/types.ts'
import { exportBackup, importBackup } from '../lib/db.ts'
import { ask, endpointUrl, listModels } from '../lib/llm.ts'
import { changeModels, clearUsage, getFillStats, getModels, getUsage } from '../lib/store.ts'
import { uid } from '../lib/vault.ts'
import { dayStart, fmt, Icon, msg, useLive } from '../ui/kit.tsx'

// ---- 模型 ----
const PROTOCOL: Record<Protocol, string> = { openai: 'OpenAI 兼容', anthropic: 'Anthropic 兼容' }
const hostOf = (u: string) => { try { return new URL(endpointUrl('openai', u)).host } catch { return u } }

export function Models() {
  const m = useLive(getModels, [])
  const [editing, setEditing] = useState<string>()
  if (!m) return null
  const form = editing ?? (m.providers.length ? undefined : 'new')
  return (
    <>
      <header className="head"><div><h1>模型</h1><p>可以存很多个，填写时随时换。选中的是默认使用的。</p></div></header>
      {m.providers.map((p) => form === p.id ? <ProviderForm key={p.id} from={p} close={() => setEditing(undefined)} /> : (
        <section key={p.id} className="sec"><h2><b>{hostOf(p.baseUrl)}</b><small>{PROTOCOL[p.protocol]}</small></h2><div>
          {p.models.map((x) => { const k = `${p.id}|${x}`; return <label key={k} className="opt"><input type="radio" name="model" checked={m.active === k} onChange={() => void changeModels((y) => { y.active = k })} /><span className="grow">{x}</span><button className="icon" aria-label={`移除 ${x}`} title="移除" onClick={() => void changeModels((y) => { y.providers = y.providers.map((z) => (z.id === p.id ? { ...z, models: z.models.filter((n) => n !== x) } : z)).filter((z) => z.models.length) })}><Icon n="x" /></button></label> })}
          <div className="row"><button className="link" onClick={() => setEditing(p.id)}>修改或添加这里的模型</button></div>
        </div></section>
      ))}
      {form === 'new' ? <ProviderForm close={m.providers.length ? () => setEditing(undefined) : undefined} /> : <p className="after"><button className="btn" onClick={() => setEditing('new')}><Icon n="plus" />添加另一个接口</button></p>}
      <p className="dim small after">Key 只存在这台电脑，直接发往你填的地址。整理文件时发送文件内容；填表时只发送域名、字段标签和相关资料，不发送整个网页。</p>
    </>
  )
}

function ProviderForm({ from, close }: { from?: Provider; close?: () => void }) {
  const [p, setP] = useState<Provider>(from ?? { id: uid(), protocol: 'openai', baseUrl: '', apiKey: '', models: [] })
  const [all, setAll] = useState<string[]>([])
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ ok: boolean; text: string }>()
  const set = (x: Partial<Provider>) => { setP({ ...p, ...x }); setNote(undefined) }
  let url = ''
  try { url = p.baseUrl.trim() ? endpointUrl(p.protocol, p.baseUrl) : '' } catch { /* 还没输完 */ }
  const fetchModels = async () => {
    // 有的中转站不提供列表，手动输入即可
    if (p.apiKey && url) setAll(await listModels({ ...p, apiKey: p.apiKey.trim() }).catch(() => []))
  }
  useEffect(() => { void fetchModels() }, [p.protocol])
  const toggle = (x: string) => set({ models: p.models.includes(x) ? p.models.filter((y) => y !== x) : [...p.models, x] })
  const typed = q.trim()
  const shown = all.filter((x) => !p.models.includes(x) && x.toLowerCase().includes(typed.toLowerCase())).slice(0, 24)
  const save = async () => {
    const models = p.models.length ? p.models : typed ? [typed] : []
    if (!models.length) return setNote({ ok: false, text: '请至少选一个模型' })
    const clean: Provider = { ...p, baseUrl: p.baseUrl.trim(), apiKey: p.apiKey.trim(), models }
    setP(clean)
    setBusy(true)
    setNote(undefined)
    try {
      await ask({ task: 'test', target: '连接测试', system: '只输出 JSON', user: '输出 {"ok":true}', maxTokens: 1000, using: { ...clean, model: models[0] } })
      await changeModels((m) => {
        m.providers = m.providers.some((x) => x.id === clean.id) ? m.providers.map((x) => (x.id === clean.id ? clean : x)) : [...m.providers, clean]
        if (!from) m.active = `${clean.id}|${models[0]}`
      })
      close?.()
    } catch (e) { setNote({ ok: false, text: `没有连上，未保存。${msg(e)}` }) } finally { setBusy(false) }
  }
  return (
    <form className="sec form" onSubmit={(e) => { e.preventDefault(); void save() }}>
      <h2>{from ? '修改接口' : '添加接口'}</h2>
      <div>
        <label><span>地址</span><input className="input" required value={p.baseUrl} placeholder="https://api.example.com" onChange={(e) => { const u = e.target.value; set({ baseUrl: u, ...(/anthropic|\/messages\/?$/.test(u) ? { protocol: 'anthropic' as const } : {}) }) }} onBlur={() => void fetchModels()} /></label>
        <div className="seg" role="group" aria-label="接口协议">{(['openai', 'anthropic'] as Protocol[]).map((x) => <button key={x} type="button" aria-pressed={p.protocol === x} onClick={() => set({ protocol: x })}>{PROTOCOL[x]}</button>)}</div>
        {url && <p className="dim small">实际请求 {url}</p>}
        <label><span>API Key</span><input className="input" type="password" required autoComplete="off" value={p.apiKey} onChange={(e) => set({ apiKey: e.target.value })} onBlur={() => void fetchModels()} /></label>
        <label><span>模型</span><input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder={all.length ? `搜索 ${all.length} 个可用模型，可选多个` : '输入模型名后回车，可加多个'} onKeyDown={(e) => { if (e.key === 'Enter' && typed) { e.preventDefault(); toggle(shown.length === 1 ? shown[0] : typed); setQ('') } }} /></label>
        <div className="tags">{p.models.map((x) => <button key={x} type="button" aria-pressed="true" onClick={() => toggle(x)}>{x}<Icon n="x" /></button>)}{shown.map((x) => <button key={x} type="button" aria-pressed="false" onClick={() => { toggle(x); setQ('') }}>{x}</button>)}</div>
        <p className="dim small">轻量模型就够用。要读图片和扫描件，选支持图片输入的。</p>
        {note && <p className="say bad" role="alert">{note.text}</p>}
        <div className="row"><button className="btn main" disabled={busy}>{busy ? <><span className="spin" />正在测试</> : '测试并保存'}</button>{close && <button type="button" className="btn" onClick={close}>取消</button>}</div>
      </div>
    </form>
  )
}

// ---- 用量 ----
const TASK: Record<TaskKind, string> = { fill: '填写表单', parse: '整理资料', edit: '更新资料', mcp: '数据源查找', analyze: '分析页面', test: '连接测试' }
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
      <header className="head"><h1>用量</h1><span className="grow" />{usage.length > 0 && <button className="link quiet" onClick={() => { if (confirm('清空用量记录？')) void clearUsage() }}>清空记录</button>}</header>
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

// ---- 备份 ----
export function Backup() {
  const pick = useRef<HTMLInputElement>(null)
  const [note, setNote] = useState('')
  const save = async () => {
    const u = URL.createObjectURL(await exportBackup())
    Object.assign(document.createElement('a'), { href: u, download: `智填备份-${new Date().toISOString().slice(0, 10)}.json` }).click()
    setTimeout(() => URL.revokeObjectURL(u), 60_000)
  }
  const load = async (f: File) => { try { setNote(`已导入 ${await importBackup(await f.text())} 个用户`) } catch (x) { setNote(x instanceof SyntaxError ? '这不是智填的备份文件' : msg(x)) } }
  return (
    <>
      <header className="head"><div><h1>备份</h1><p>所有资料只存在这台电脑的浏览器里，卸载扩展会一并删除。</p></div></header>
      <section className="sec"><h2>导出</h2><div><p>包含所有用户的资料和文件，没有加密，请妥善保管。不含 API Key 和数据源授权。</p><p><button className="btn main" onClick={() => void save()}>导出备份</button></p></div></section>
      <section className="sec"><h2>导入</h2><div><p>作为新用户加进来，不会覆盖现有的。</p><p><button className="btn" onClick={() => pick.current?.click()}>选择备份文件</button></p>{note && <p className="say" role="status">{note}</p>}</div></section>
      <input ref={pick} type="file" accept=".json" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void load(f) }} />
    </>
  )
}
