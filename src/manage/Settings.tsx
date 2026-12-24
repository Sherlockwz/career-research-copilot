import { useEffect, useRef, useState } from 'react'
import type { Protocol, Provider, TaskKind, UsageEntry, Vault } from '../lib/types.ts'
import { exportUsers, importUsers, listVaults } from '../lib/db.ts'
import { endpointUrl, hostOf, listModels, refreshModels } from '../lib/llm.ts'
import { changeModels, clearUsage, getFillStats, getModels, getUsage, setActiveVault, useModel } from '../lib/store.ts'
import { uid } from '../lib/vault.ts'
import { Avatar, dayStart, fmt, Icon, msg, sure, toast, useLive } from '../ui/kit.tsx'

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
      {m.providers.map((p) => form === p.id ? <ProviderForm key={p.id} from={p} close={() => setEditing(undefined)} /> : (
        <section key={p.id} className="sec"><h2><b>{hostOf(p.baseUrl)}</b><small>{PROTOCOL[p.protocol]}</small></h2><div>
          {(p.picked ?? []).map((x) => { const k = `${p.id}|${x}`; return <label key={k} className="opt"><input type="radio" name="model" checked={m.active === k} onChange={() => void useModel(k)} /><span className="grow">{x}</span><button className="icon" aria-label={`移除 ${x}`} title="移出常用" onClick={() => void changeModels((y) => { for (const z of y.providers) if (z.id === p.id) z.picked = z.picked?.filter((n) => n !== x) })}><Icon n="x" /></button></label> })}
          <div className="row opt-foot"><span className="dim">{p.models.length ? `共 ${p.models.length} 个模型` : '没有模型列表'}</span><span className="grow" /><button className="link" onClick={() => setEditing(p.id)}>修改</button><button className="link danger" aria-label={`删除 ${hostOf(p.baseUrl)}`} onClick={async () => { if (await sure({ title: `删除「${hostOf(p.baseUrl)}」？`, body: '保存的 API Key 会一起删掉。', action: '删除' })) await changeModels((y) => { y.providers = y.providers.filter((z) => z.id !== p.id) }) }}>删除</button></div>
        </div></section>
      ))}
      {form === 'new' ? <ProviderForm close={m.providers.length ? () => setEditing(undefined) : undefined} /> : <p className="after"><button className="btn" onClick={() => setEditing('new')}><Icon n="plus" />添加另一个接口</button></p>}
    </>
  )
}

function ProviderForm({ from, close }: { from?: Provider; close?: () => void }) {
  const [p, setP] = useState<Provider>(from ?? { id: uid(), protocol: 'openai', baseUrl: '', apiKey: '', models: [] })
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const set = (x: Partial<Provider>) => { setP((y) => ({ ...y, ...x })); setNote('') }
  let url = ''
  try { url = p.baseUrl.trim() ? endpointUrl(p.protocol, p.baseUrl) : '' } catch { /* 还没输完 */ }
  // 填完地址和 Key 就取一次列表，好从里面挑常用的
  const peek = async () => {
    if (!p.apiKey.trim() || !url) return
    const list = await listModels({ ...p, apiKey: p.apiKey.trim() }).catch(() => [])
    if (list.length) setP((y) => ({ ...y, models: list }))
  }
  useEffect(() => { void peek() }, [p.protocol])
  const picked = p.picked ?? []
  const toggle = (x: string) => set({ picked: picked.includes(x) ? picked.filter((y) => y !== x) : [...picked, x] })
  const typed = q.trim()
  const shown = p.models.filter((x) => !picked.includes(x) && x.toLowerCase().includes(typed.toLowerCase()))
  const save = async () => {
    const clean: Provider = { ...p, baseUrl: p.baseUrl.trim(), apiKey: p.apiKey.trim(), picked: !shown.length && typed && !picked.includes(typed) ? [...picked, typed] : picked }
    setBusy(true)
    setNote('')
    try {
      let text = `已连接 ${hostOf(clean.baseUrl)}`
      try { clean.models = [...new Set([...(await listModels(clean)), ...clean.picked!])] } catch (e) {
        const status = (e as { status?: number }).status
        // Key 不对或连不上就不存；只是没有列表接口的，照常可用
        if (!status || status === 401 || status === 403) throw e
        clean.models = [...new Set([...clean.models, ...clean.picked!])]
        text = `已保存。${hostOf(clean.baseUrl)} 不提供模型列表，用的时候直接输入模型名`
      }
      clean.at = Date.now()
      await changeModels((m) => {
        m.providers = m.providers.some((x) => x.id === clean.id) ? m.providers.map((x) => (x.id === clean.id ? clean : x)) : [...m.providers, clean]
        if (!m.active && clean.picked!.length) m.active = `${clean.id}|${clean.picked![0]}`
      })
      toast(text)
      close?.()
    } catch (e) { setNote(`没有连上，未保存。${msg(e)}`) } finally { setBusy(false) }
  }
  return (
    <form className="sec form" onSubmit={(e) => { e.preventDefault(); void save() }}>
      <h2>{from ? '修改接口' : '添加接口'}</h2>
      <div>
        <label><span>地址</span><input className="input" required value={p.baseUrl} placeholder="https://api.example.com" onChange={(e) => { const u = e.target.value; set({ baseUrl: u, ...(/anthropic|\/messages\/?$/.test(u) ? { protocol: 'anthropic' as const } : {}) }) }} onBlur={() => void peek()} /></label>
        <div className="row"><div className="seg" role="group" aria-label="接口协议">{(['openai', 'anthropic'] as Protocol[]).map((x) => <button key={x} type="button" aria-pressed={p.protocol === x} onClick={() => set({ protocol: x })}>{PROTOCOL[x]}</button>)}</div>
          <span className="grow dim small clip" title={url}>{url}</span></div>
        <label><span>API Key</span><input className="input" type="password" required autoComplete="off" value={p.apiKey} onChange={(e) => set({ apiKey: e.target.value })} onBlur={() => void peek()} /></label>
        <label><span>常用模型</span><input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder={p.models.length ? `搜索 ${p.models.length} 个可用模型` : '输入模型名后回车'} onKeyDown={(e) => { if (e.key === 'Enter' && typed && !e.nativeEvent.isComposing) { e.preventDefault(); toggle(shown.length === 1 ? shown[0] : typed); setQ('') } }} /></label>
        <div className="tags">{picked.map((x) => <button key={x} type="button" aria-pressed="true" onClick={() => toggle(x)}>{x}<Icon n="x" /></button>)}{shown.map((x) => <button key={x} type="button" aria-pressed="false" onClick={() => { toggle(x); setQ('') }}>{x}</button>)}</div>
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
export const exportOne = async (v: Vault) => saveFile(await exportUsers([v.id]), `${v.name}-${today()}.zip`)

export function Backup() {
  const vaults = useLive(listVaults, []) ?? []
  const pick = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const run = async (f: () => Promise<string>) => {
    setBusy(true)
    try { const text = await f(); if (text) toast(text) } catch (e) { toast({ bad: true, text: msg(e) }) } finally { setBusy(false) }
  }
  const load = (fs: File[]) => run(async () => {
    const got: Vault[] = []
    for (const f of fs) got.push(...(await importUsers(f)))
    if (got[0]) await setActiveVault(got[0].id)
    return `已导入${got.map((v) => `「${v.name}」`).join('、')}。连接器需要重新授权后才能用。`
  })
  return (
    <>
      <header className="head"><h1>导入与导出</h1></header>
      <section className="sec"><h2>导出</h2><div>
        <ul className="list tight">{vaults.map((v) => <li key={v.id}><Avatar v={v} /><b className="grow clip">{v.name}</b><button className="link" disabled={busy} onClick={() => void run(async () => { await exportOne(v); return '' })}>导出</button></li>)}</ul>
        {vaults.length > 1 && <p style={{ marginTop: 14 }}><button className="btn" disabled={busy} onClick={() => void run(async () => { saveFile(await exportUsers(), `顺手-全部用户-${today()}.zip`); return '' })}>全部导出到一个文件</button></p>}
        <p className="dim small">zip 没有加密，不含 API Key 和连接器授权。</p>
      </div></section>
      <section className="sec"><h2>导入</h2><div><p><button className="btn" disabled={busy} onClick={() => pick.current?.click()}>{busy ? <><span className="spin" />正在处理</> : '选择文件'}</button></p></div></section>
      <input ref={pick} type="file" accept=".zip,.json" multiple hidden onChange={(e) => { const fs = [...(e.target.files ?? [])]; e.target.value = ''; if (fs.length) void load(fs) }} />
    </>
  )
}
