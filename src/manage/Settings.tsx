import { useEffect, useRef, useState } from 'react'
import type { Protocol, Provider, TaskKind, UsageEntry, Vault } from '../lib/types.ts'
import { exportUsers, importUsers, listVaults } from '../lib/db.ts'
import { endpointUrl, hostOf, listModels, refreshModels } from '../lib/llm.ts'
import { changeModels, clearUsage, getFillStats, getModels, getUsage, setActiveVault } from '../lib/store.ts'
import { uid } from '../lib/vault.ts'
import { Avatar, dayStart, fmt, Icon, msg, Modal, sure, toast, useLive } from '../ui/kit.tsx'

// ---- 模型 ----
const PROTOCOL: Record<Protocol, string> = { openai: 'OpenAI 兼容', anthropic: 'Anthropic 兼容' }

export function Models() {
  const m = useLive(getModels, [])
  const [editing, setEditing] = useState<string>()
  useEffect(() => { void refreshModels() }, [])
  if (!m) return null
  return (
    <>
      <header className="head"><div><h1>模型</h1><p>在这里连接接口，用哪个模型到用的时候再选。</p></div></header>
      {!m.providers.length && <p className="none">还没有连接。OpenAI 兼容和 Anthropic 兼容的地址都可以。</p>}
      {m.providers.length > 0 && <ul className="list">{m.providers.map((p) => (
        <li key={p.id}><Icon n="chip" /><div className="grow"><b>{hostOf(p.baseUrl)}</b><p className="dim small">{PROTOCOL[p.protocol]}，{p.models.length ? `${p.models.length} 个模型可用` : '没有提供模型列表，用的时候直接输入模型名'}</p></div>
          <button className="link" onClick={() => setEditing(p.id)}>修改</button>
          <button className="icon danger" title="删除这个接口" aria-label={`删除 ${hostOf(p.baseUrl)}`} onClick={async () => { if (await sure({ title: `删除「${hostOf(p.baseUrl)}」？`, body: '保存的 API Key 会一起删掉。', action: '删除' })) await changeModels((y) => { y.providers = y.providers.filter((z) => z.id !== p.id) }) }}><Icon n="trash" /></button></li>
      ))}</ul>}
      <p className="after"><button className={`btn ${m.providers.length ? '' : 'main'}`} onClick={() => setEditing('new')}><Icon n="plus" />{m.providers.length ? '连接另一个接口' : '连接接口'}</button></p>
      {editing && <ProviderForm from={m.providers.find((p) => p.id === editing)} close={() => setEditing(undefined)} />}
      <p className="dim small after">Key 只存在这台电脑，直接发往你填的地址。整理文件时发送文件内容；填表时只发送域名、字段标签和相关资料，不发送整个网页。</p>
    </>
  )
}

function ProviderForm({ from, close }: { from?: Provider; close: () => void }) {
  const [p, setP] = useState<Provider>(from ?? { id: uid(), protocol: 'openai', baseUrl: '', apiKey: '', models: [] })
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const set = (x: Partial<Provider>) => { setP({ ...p, ...x }); setNote('') }
  let url = ''
  try { url = p.baseUrl.trim() ? endpointUrl(p.protocol, p.baseUrl) : '' } catch { /* 还没输完 */ }
  const save = async () => {
    const clean: Provider = { ...p, baseUrl: p.baseUrl.trim(), apiKey: p.apiKey.trim() }
    setBusy(true)
    setNote('')
    try {
      let text = ''
      try {
        const list = await listModels(clean)
        clean.models = [...new Set([...(from?.models ?? []), ...list])]
        text = list.length ? `已连接 ${hostOf(clean.baseUrl)}，有 ${list.length} 个模型，用的时候再选。` : `已保存。${hostOf(clean.baseUrl)} 没有给出模型列表，用的时候直接输入模型名。`
      } catch (e) {
        const status = (e as { status?: number }).status
        // Key 不对或连不上就不存；只是没有列表接口的，照常可用
        if (!status || status === 401 || status === 403) throw e
        text = `已保存。${hostOf(clean.baseUrl)} 不提供模型列表，Key 是否有效要到第一次使用时才知道；用的时候直接输入模型名。`
      }
      clean.at = Date.now()
      await changeModels((m) => { m.providers = m.providers.some((x) => x.id === clean.id) ? m.providers.map((x) => (x.id === clean.id ? clean : x)) : [...m.providers, clean] })
      toast(text)
      close()
    } catch (e) { setNote(`没有连上，未保存。${msg(e)}`) } finally { setBusy(false) }
  }
  return (
    <Modal title={from ? '修改接口' : '连接接口'} close={close}>
      <form className="form" onSubmit={(e) => { e.preventDefault(); void save() }}>
        <label><span>地址</span><input className="input" required value={p.baseUrl} placeholder="https://api.example.com" onChange={(e) => { const u = e.target.value; set({ baseUrl: u, ...(/anthropic|\/messages\/?$/.test(u) ? { protocol: 'anthropic' as const } : {}) }) }} /></label>
        <div className="seg" role="group" aria-label="接口协议">{(['openai', 'anthropic'] as Protocol[]).map((x) => <button key={x} type="button" aria-pressed={p.protocol === x} onClick={() => set({ protocol: x })}>{PROTOCOL[x]}</button>)}</div>
        <p className="dim small clip" title={url}>{url ? `实际请求 ${url}` : '填域名或完整地址都可以'}</p>
        <label><span>API Key</span><input className="input" type="password" required autoComplete="off" value={p.apiKey} onChange={(e) => set({ apiKey: e.target.value })} /></label>
        <p className="oops small" role="alert" title={note}>{note}</p>
        <div className="row"><button type="button" className="btn" onClick={close}>取消</button><button className="btn main" disabled={busy}>{busy ? <><span className="spin" />正在连接</> : '连接'}</button></div>
      </form>
    </Modal>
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
      <header className="head"><div><h1>导入与导出</h1><p>所有内容只存在这台电脑的浏览器里，卸载扩展会一并删除。</p></div></header>
      <section className="sec"><h2>导出</h2><div>
        <p>每个用户一个 zip：资料、文件原件、连接器和它的目录、填写记忆。没有加密，请妥善保管。不含 API Key 和连接器授权。</p>
        <ul className="list tight">{vaults.map((v) => <li key={v.id}><Avatar id={v.id} name={v.name} /><b className="grow clip">{v.name}</b><button className="link" disabled={busy} onClick={() => void run(async () => { await exportOne(v); return '' })}>导出</button></li>)}</ul>
        {vaults.length > 1 && <p style={{ marginTop: 14 }}><button className="btn" disabled={busy} onClick={() => void run(async () => { saveFile(await exportUsers(), `顺手-全部用户-${today()}.zip`); return '' })}>全部导出到一个文件</button></p>}
      </div></section>
      <section className="sec"><h2>导入</h2><div><p>作为新用户加进来，不会覆盖现有的。以前版本导出的 JSON 备份也能导入。</p><p><button className="btn" disabled={busy} onClick={() => pick.current?.click()}>{busy ? <><span className="spin" />正在处理</> : '选择文件'}</button></p></div></section>
      <input ref={pick} type="file" accept=".zip,.json" multiple hidden onChange={(e) => { const fs = [...(e.target.files ?? [])]; e.target.value = ''; if (fs.length) void load(fs) }} />
    </>
  )
}
