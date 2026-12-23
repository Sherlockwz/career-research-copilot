import { useEffect, useState } from 'react'
import type { ModelSettings, Protocol, TaskKind, UsageEntry } from '../lib/types.ts'
import { ask, endpointUrl, listModels } from '../lib/llm.ts'
import { clearUsage, getFillStats, getModel, getUsage, saveModel } from '../lib/store.ts'
import { dayStart, fmt, msg, useLive } from '../ui/kit.tsx'

export function ModelPage() {
  const saved = useLive(getModel, [])
  return <><h1>模型与用量</h1>{saved && <Settings saved={saved} />}<Usage /></>
}

function Settings({ saved }: { saved: ModelSettings }) {
  const [m, setM] = useState(saved)
  const [models, setModels] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ ok: boolean; text: string }>()
  const p = m.active
  const e = m[p]
  const set = (patch: Partial<typeof e>) => { setM({ ...m, [p]: { ...e, ...patch } }); setNote(undefined) }
  useEffect(() => { setModels([]); setNote(undefined) }, [p])
  let url = ''
  try { url = e.baseUrl.trim() ? endpointUrl(p, e.baseUrl) : '' } catch { /* 还没输完 */ }

  const fetchModels = async () => {
    if (!e.apiKey || !url) return
    try { setModels(await listModels(p, e)) } catch { /* 有的中转站不提供列表，手动填写即可 */ }
  }
  const save = async () => {
    setBusy(true)
    setNote(undefined)
    const clean: ModelSettings = { ...m, [p]: { baseUrl: e.baseUrl.trim(), apiKey: e.apiKey.trim(), model: e.model.trim() } }
    try {
      await saveModel(clean)
      setM(clean)
      const r = await ask({ task: 'test', target: '连接测试', system: '只输出 JSON', user: '输出 {"ok":true}', maxTokens: 1000 })
      setNote({ ok: true, text: `已保存，连接正常（测试用了 ${r.input + r.output} tokens）` })
    } catch (x) { setNote({ ok: false, text: `已保存，但连接失败。${msg(x)}` }) } finally { setBusy(false) }
  }
  return (
    <form className="card pad stack" style={{ gap: 15 }} onSubmit={(x) => { x.preventDefault(); void save() }}>
      <div className="row wrap"><div className="seg" role="group" aria-label="接口协议">{(['openai', 'anthropic'] as Protocol[]).map((x) => <button key={x} type="button" aria-pressed={p === x} onClick={() => setM({ ...m, active: x })}>{x === 'openai' ? 'OpenAI 兼容' : 'Anthropic 兼容'}</button>)}</div>
        <span className="muted small">官方、中转站、自部署都可以，选对应的协议即可</span></div>
      <label className="field"><span>接口地址</span><input className="input" required value={e.baseUrl} onChange={(x) => set({ baseUrl: x.target.value })} onBlur={fetchModels} />{url && <span className="faint small" style={{ fontWeight: 400 }}>实际请求 {url}</span>}</label>
      <label className="field"><span>API Key</span><input className="input" type="password" required autoComplete="off" value={e.apiKey} onChange={(x) => set({ apiKey: x.target.value })} onBlur={fetchModels} /></label>
      <label className="field"><span>模型</span><input className="input" required list="models" value={e.model} onFocus={() => { if (!models.length) void fetchModels() }} onChange={(x) => set({ model: x.target.value })} placeholder={models.length ? `从 ${models.length} 个可用模型中选择或直接输入` : '填好地址和 Key 后会列出可用模型，也可直接输入'} /><datalist id="models">{models.map((x) => <option key={x} value={x} />)}</datalist>
        <span className="muted small" style={{ fontWeight: 400 }}>轻量模型就够用。要解析图片和扫描件，请选支持图片输入的模型。</span></label>
      {note && <p className={`note ${note.ok ? 'ok' : 'bad'}`} role="status">{note.text}</p>}
      <div className="row"><button className="btn main" disabled={busy}>{busy ? <><span className="spin" />正在测试</> : '保存并测试'}</button></div>
      <p className="faint small">Key 只存在本机，直接发往上面的地址。解析文件时发送文件内容；填表时发送域名、字段标签和信息库中的相关内容，不发送整个网页。</p>
    </form>
  )
}

const TASK: Record<TaskKind, string> = { fill: '填写表单', parse: '解析资料', mcp: '数据源查找', analyze: '分析页面', test: '连接测试' }
const sum = (us: UsageEntry[]) => us.reduce((n, u) => n + u.input + u.output, 0)

function Usage() {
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
    <div className="card pad"><table><thead><tr><th>{title}</th><th className="n">次数</th><th className="n">输入</th><th className="n">输出</th></tr></thead><tbody>{rows.map((r) => <tr key={r.k}><td>{r.k}</td><td className="n">{r.n}</td><td className="n">{fmt(r.input)}</td><td className="n">{fmt(r.output)}</td></tr>)}</tbody></table></div>
  )
  return (
    <section className="stack" style={{ gap: 16 }}>
      <div className="row between"><h2>Token 用量</h2>{usage.length > 0 && <button className="link small" onClick={() => { if (confirm('清空用量记录？')) void clearUsage() }}>清空记录</button>}</div>
      <div className="card stats num">
        <div><span className="muted small">今天</span><b>{fmt(per[13].total)}</b></div>
        <div><span className="muted small">近 7 天</span><b>{fmt(sum(usage.filter((u) => u.at >= dayStart(6))))}</b></div>
        <div><span className="muted small">近 30 天</span><b>{fmt(sum(month))}</b>{cached > 0 && <span className="faint small">其中缓存命中 {fmt(cached)}</span>}</div>
        <div><span className="muted small">本地直接填写</span><b>{all ? `${Math.round((local / all) * 100)}%` : '暂无'}</b>{all > 0 && <span className="faint small">{local} 项没有用 token</span>}</div>
      </div>
      {month.length === 0 ? <p className="muted">还没有调用记录。</p> : (
        <>
          <div className="card pad"><p className="muted small" style={{ marginBottom: 14 }}>近 14 天每日 token，最高 {fmt(max)}</p>
            <div className="bars" role="img" aria-label={`近 14 天每日 token：${per.map((x) => `${label(x.d)} ${x.total}`).join('，')}`}>{per.map((x) => <div key={+x.d} tabIndex={0}><i style={{ height: x.total ? `max(3px, ${(x.total / max) * 100}%)` : 0 }} /><span className="tip num">{label(x.d)}：{x.total.toLocaleString()} tokens<br />输入 {x.input.toLocaleString()}，输出 {(x.total - x.input).toLocaleString()}，{x.calls} 次</span></div>)}</div>
            <div className="axis num" aria-hidden="true">{per.map((x, i) => <span key={+x.d}>{i % 2 ? label(x.d) : ''}</span>)}</div>
          </div>
          <div className="cols">{table('近 30 天用途', by((u) => TASK[u.task]))}{table('近 30 天模型', by((u) => u.model))}</div>
          <div className="card pad"><table><thead><tr><th>最近调用</th><th>用途</th><th>对象</th><th className="n">输入</th><th className="n">输出</th></tr></thead><tbody>{usage.slice(-15).reverse().map((u, i) => <tr key={i}><td className="num">{new Date(u.at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</td><td>{TASK[u.task]}</td><td style={{ overflowWrap: 'anywhere' }}>{u.target}</td><td className="n">{u.input.toLocaleString()}</td><td className="n">{u.output.toLocaleString()}</td></tr>)}</tbody></table></div>
        </>
      )}
    </section>
  )
}
