import { useState } from 'react'
import type { McpServer } from '../lib/types.ts'
import { listVaults, updateVault } from '../lib/db.ts'
import { addFiles, addText, parseAll } from '../lib/ingest.ts'
import { attachmentLinks, connect, download, login, NeedsLogin, read, search, type McpHit } from '../lib/mcp.ts'
import { getActiveVault, getMcp, getModel, modelReady, removeMcp } from '../lib/store.ts'
import { Icon, msg, useLive } from '../ui/kit.tsx'

export function SourcePage() {
  const servers = useLive(getMcp, [])
  const [adding, setAdding] = useState(false)
  if (!servers) return null
  return (
    <>
      <div className="stack" style={{ gap: 6 }}>
        <h1>数据源</h1>
        <p className="muted">连接 Nootion 或其他提供 MCP 的笔记与文档服务。填表时信息库里找不到的内容，会到这里搜索；只使用搜索和读取，不会改动你的笔记。</p>
      </div>
      {servers.map((s) => <Server key={s.id} s={s} />)}
      {adding || !servers.length ? <Add done={() => setAdding(false)} cancel={servers.length > 0} /> : <button className="btn" style={{ justifySelf: 'start' }} onClick={() => setAdding(true)}><Icon n="plus" />添加数据源</button>}
    </>
  )
}

function Add({ done, cancel }: { done: () => void; cancel: boolean }) {
  const [url, setUrl] = useState('')
  const [name, setName] = useState('')
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const go = async () => {
    setErr('')
    setBusy('正在连接')
    try {
      let u = url.trim()
      if (!/^https?:\/\//.test(u)) u = `https://${u}`
      const parsed = new URL(u)
      if (parsed.pathname === '/') u = `${parsed.origin}/mcp`
      let s: McpServer
      try { s = await connect(name.trim(), u, token.trim()) } catch (e) {
        if (!(e instanceof NeedsLogin)) throw e
        if (token.trim()) throw new Error('访问令牌无效或已过期')
        setBusy('请在弹出的窗口中授权')
        const got = await login(u)
        setBusy('正在连接')
        s = await connect(name.trim(), u, got.token, undefined, got.oauth)
      }
      // 默认给当前信息库使用，其他信息库需要手动勾选
      const active = await getActiveVault()
      const v = (await listVaults()).find((x) => x.id === active) ?? (await listVaults())[0]
      if (v) await updateVault(v.id, (x) => { x.mcpIds = [...x.mcpIds, s.id] })
      done()
    } catch (e) { setErr(/Invalid URL/.test(msg(e)) ? '地址格式不正确' : msg(e)) } finally { setBusy('') }
  }
  return (
    <form className="card pad stack" onSubmit={(e) => { e.preventDefault(); void go() }}>
      <label className="field"><span>MCP 地址</span><input className="input" required value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://你的-nootion 地址/mcp" /></label>
      <div className="cols">
        <label className="field"><span>名称（可不填）</span><input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Nootion" /></label>
        <label className="field"><span>访问令牌（可不填）</span><input className="input" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder="留空则弹窗授权" /></label>
      </div>
      <p className="muted small">Nootion 的令牌在「我的账号 › API tokens」创建，选只读即可。</p>
      {err && <p className="note bad" role="alert">{err}</p>}
      <div className="row"><button className="btn main" disabled={!!busy}>{busy ? <><span className="spin" />{busy}</> : '连接'}</button>{cancel && <button type="button" className="btn" onClick={done}>取消</button>}</div>
    </form>
  )
}

function Server({ s }: { s: McpServer }) {
  const vaults = useLive(listVaults, []) ?? []
  const ready = useLive(async () => modelReady(await getModel()), [])
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<McpHit[]>()
  const [picked, setPicked] = useState<Set<number>>(new Set())
  const [into, setInto] = useState('')
  const [busy, setBusy] = useState('')
  const [note, setNote] = useState('')
  const target = vaults.find((v) => v.id === into) ?? vaults.find((v) => v.mcpIds.includes(s.id)) ?? vaults[0]

  const find = async () => {
    setBusy('search'); setNote(''); setPicked(new Set())
    try { setHits((await search(s, q.trim())).filter((h) => h.title || h.snippet).slice(0, 20)) } catch (e) { setNote(msg(e)) } finally { setBusy('') }
  }
  const bring = async () => {
    if (!target || !hits) return
    setBusy('import'); setNote('')
    const lines: string[] = []
    try {
      for (const i of picked) {
        const h = hits[i]
        const text = await read(h)
        const { added, other } = await addText(target.id, `${s.name}：${h.title}`, text)
        lines.push(other ? `「${h.title}」的姓名是「${other}」，没有存入` : `「${h.title}」整理出 ${added} 条`)
        const files: File[] = []
        for (const l of attachmentLinks(text, s.url)) try { files.push(await download(s, l)) } catch (e) { lines.push(msg(e)) }
        if (files.length && !other) {
          const { ids, skipped } = await addFiles(target.id, files)
          if (ids.length) lines.push(`保存了 ${ids.length} 个附件`)
          lines.push(...skipped)
          await parseAll(ids)
        }
      }
      setPicked(new Set())
    } catch (e) { lines.push(msg(e)) } finally { setNote(lines.join('；')); setBusy('') }
  }
  return (
    <section className="card pad stack">
      <div className="row between"><div className="grow"><h2 className="clip">{s.name}</h2><p className="faint small clip">{s.url}</p></div>
        <button className="link bad small" onClick={async () => { if (!confirm(`断开「${s.name}」？`)) return; for (const v of vaults.filter((x) => x.mcpIds.includes(s.id))) await updateVault(v.id, (x) => { x.mcpIds = x.mcpIds.filter((i) => i !== s.id) }); await removeMcp(s.id) }}>断开</button></div>
      <fieldset style={{ border: 0, padding: 0, margin: 0 }} className="row wrap"><legend className="small muted" style={{ marginBottom: 4 }}>填写这些信息库时可以查询：</legend>
        {vaults.map((v) => <label key={v.id} className="row" style={{ gap: 5, marginRight: 10 }}><input type="checkbox" checked={v.mcpIds.includes(s.id)} onChange={(e) => { const on = e.target.checked; void updateVault(v.id, (x) => { x.mcpIds = on ? [...new Set([...x.mcpIds, s.id])] : x.mcpIds.filter((i) => i !== s.id) }) }} />{v.name}</label>)}
      </fieldset>
      <form className="row" onSubmit={(e) => { e.preventDefault(); if (q.trim()) void find() }}>
        <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索页面，导入到信息库，例如：简历、项目经历" aria-label="搜索数据源" />
        <button className="btn" disabled={!!busy}>{busy === 'search' ? <span className="spin" /> : '搜索'}</button>
      </form>
      {hits && !hits.length && <p className="muted">没有找到相关页面。</p>}
      {hits && hits.length > 0 && (
        <>
          <ul className="stack" style={{ gap: 8 }}>{hits.map((h, i) => (
            <li key={i}><label className="row" style={{ alignItems: 'start' }}><input type="checkbox" style={{ marginTop: 5 }} checked={picked.has(i)} onChange={() => setPicked((p) => { const n = new Set(p); if (!n.delete(i)) n.add(i); return n })} /><span className="grow"><b style={{ fontWeight: 500 }}>{h.title || '无标题'}</b><span className="muted small clip" style={{ display: 'block' }}>{h.snippet}</span></span></label></li>
          ))}</ul>
          <div className="row wrap">
            <button className="btn main" disabled={!!busy || !picked.size || !ready || !target} onClick={bring}>{busy === 'import' ? <><span className="spin" />正在导入</> : `导入所选 ${picked.size || ''}`}</button>
            <span className="muted">到</span>
            <select className="input" style={{ width: 150 }} value={target?.id ?? ''} aria-label="导入到信息库" onChange={(e) => setInto(e.target.value)}>{vaults.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select>
            {ready === false && <a className="link small" href="#model">先配置模型</a>}
          </div>
        </>
      )}
      {note && <p className="note">{note}</p>}
    </section>
  )
}
