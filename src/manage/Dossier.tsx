// 一个用户的档案。不需要选类别或字段：文件、文字、网址、一句话都放进同一个框，由模型整理。
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Doc, Group, GroupType, Source, Vault } from '../lib/types.ts'
import { edit } from '../lib/ai.ts'
import { keyLabel, TYPE_LABEL } from '../lib/concepts.ts'
import { createVault, deleteDoc, deleteVault, docsOf, updateDoc, updateVault } from '../lib/db.ts'
import { acceptHeld, addFiles, moveHeld, parseDoc, textFile } from '../lib/ingest.ts'
import { fileName } from '../lib/match.ts'
import { absorbSource, addSource, gather, named } from '../lib/sources.ts'
import { forget, getModels, memoryOf, modelReady, removeSource, setActiveVault, sourcesOf } from '../lib/store.ts'
import { applyOps, groupsOf, groupTitle, vaultSize } from '../lib/vault.ts'
import { Avatar, Icon, msg, useLive } from '../ui/kit.tsx'

const TABS = ['资料', '文件', '数据源', '填写记忆'] as const
type Tab = (typeof TABS)[number]
/** 本页面已经开始解析的文件；其余处于 parsing 的是上次中断的 */
const started = new Set<string>()
const parse = (id: string) => { started.add(id); return parseDoc(id) }

export function Dossier({ vault }: { vault?: Vault }) {
  const id = vault?.id ?? ''
  const docs = useLive(() => docsOf(id), [id]) ?? []
  const sources = useLive(() => sourcesOf(id), [id]) ?? []
  const ready = useLive(async () => modelReady(await getModels()), [])
  const [tab, setTab] = useState<Tab>('资料')
  useEffect(() => {
    if (ready) for (const d of docs) if (d.status === 'pending' && !started.has(d.id)) void parse(d.id)
  }, [docs, ready])
  if (ready === undefined) return null
  const blank = !vault || (!vaultSize(vault) && !docs.length && !sources.length)
  const count: Record<Tab, number> = { 资料: 0, 文件: docs.filter((d) => !d.held).length, 数据源: sources.length, 填写记忆: 0 }
  return (
    <>
      {vault && !vault.unnamed ? <Head vault={vault} /> : <header className="head"><h1>{blank ? '放点资料进来' : '正在认识这位用户'}</h1><p>简历、奖状、营业执照、个人主页都行。是谁、有哪些内容，AI 会自己整理。</p></header>}
      {!ready && <p className="say warn">还没有添加模型，文件会先存着，内容暂时整理不了。<a href="#model">去添加模型</a></p>}
      <Intake vault={vault} docs={docs} sources={sources} ready={ready} />
      {vault && !blank && (
        <>
          <div className="tabs" role="tablist">{TABS.map((t) => <button key={t} role="tab" aria-selected={t === tab} onClick={() => setTab(t)}>{t}{count[t] > 0 && <small>{count[t]}</small>}</button>)}</div>
          {tab === '资料' ? <Facts vault={vault} /> : tab === '文件' ? <Files vault={vault} docs={docs} /> : tab === '数据源' ? <Sources vault={vault} sources={sources} ready={ready} /> : <Memory vault={vault} />}
        </>
      )}
      {vault && blank && <p className="after"><button className="link quiet" onClick={() => void deleteVault(vault.id)}>不要这个空白用户了</button></p>}
    </>
  )
}

function Head({ vault }: { vault: Vault }) {
  return (
    <header className="head">
      <Avatar id={vault.id} name={vault.name} />
      <div>
        <Text className="title" label="名称" value={vault.name} save={(x) => { if (x) void updateVault(vault.id, (v) => { v.name = x }) }} />
        <p><Text label="英文名" value={vault.nameEn ?? ''} hint="英文名" save={(x) => void updateVault(vault.id, (v) => { v.nameEn = x || undefined })} /><span className="dot">{vault.kind === 'org' ? '公司或机构' : '个人'}</span></p>
      </div>
      <button className="icon" title="删除这个用户" aria-label="删除这个用户" onClick={() => { if (confirm(`删除「${vault.name}」和其中的所有资料、文件、数据源、填写记忆？此操作不能撤销。`)) void deleteVault(vault.id) }}><Icon n="trash" /></button>
    </header>
  )
}

/** 看起来是文字，点一下就能改 */
function Text({ value, save, label, hint, className = '' }: { value: string; save: (s: string) => void; label: string; hint?: string; className?: string }) {
  const [v, set] = useState(value)
  useEffect(() => set(value), [value])
  return <textarea className={`text ${className}`} rows={1} aria-label={label} placeholder={hint} value={v} onChange={(e) => set(e.target.value)} onBlur={() => { if (v.trim() !== value) save(v.trim()) }} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.blur() } }} />
}

// ---- 唯一的入口 ----
interface Done { text: string; bad?: boolean; undo?: () => Promise<unknown> }

function Intake({ vault, docs, sources, ready }: { vault?: Vault; docs: Doc[]; sources: Source[]; ready: boolean }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState('')
  const [done, setDone] = useState<Done[]>([])
  const [over, setOver] = useState(false)
  const pick = useRef<HTMLInputElement>(null)

  const target = async () => {
    if (vault) return vault
    const v = await createVault()
    await setActiveVault(v.id)
    return v
  }
  const files = async (fs: File[]) => {
    if (!fs.length) return
    const { skipped } = await addFiles((await target()).id, fs)
    setDone(skipped.map((s) => ({ text: s })))
  }
  const say = async (v: Vault, t: string) => {
    setBusy('正在整理')
    let ops = await edit(v, t)
    if (ops.search.length && sources.length) {
      setBusy('正在数据源中查找')
      const found = await gather(named(sources, t), ops.search, 1500)
      if (found.length) { setBusy('正在整理'); ops = await edit(v, t, found) }
      else return setDone([{ text: '数据源里没有找到相关内容' }])
    }
    let out: string[] = []
    let before: Vault | undefined
    await updateVault(v.id, (x) => { before = structuredClone(x); out = applyOps(x, ops, '你的描述') })
    if (!out.length) return setDone([{ text: ops.reply || '没有需要更新的内容' }])
    setDone([{ text: out.join('；'), undo: () => updateVault(v.id, (x) => { const { updatedAt: _, ...old } = before!; if (!old.unnamed) delete x.unnamed; Object.assign(x, old) }) }])
  }
  const submit = async () => {
    const t = text.trim()
    if (!t || busy) return
    setDone([])
    setBusy('正在整理')
    try {
      const v = await target()
      const link = t.match(/^((?:https?:\/\/)?[\w-]+(?:\.[\w-]+)+(?::\d+)?(?:[/?#]\S*)?|https?:\/\/\S+)(?:\s+(\S{8,}))?$/)
      if (link) {
        const s = await addSource(v.id, link[1], link[2] ?? '', setBusy)
        setDone([{ text: ready ? await absorbSource(v, s, setBusy) : `已接入 ${s.name}` }])
      } else if (t.length > 400) await files([textFile(t)])
      else await say(v, t)
      setText('')
    } catch (e) { setDone([{ text: msg(e), bad: true }]) } finally { setBusy('') }
  }

  // 整个页面都能接文件
  const drop = useRef(files)
  drop.current = files
  useEffect(() => {
    const on = (e: DragEvent) => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); setOver(true) } }
    const off = (e: DragEvent) => { if (!e.relatedTarget) setOver(false) }
    const got = (e: DragEvent) => { if (e.dataTransfer?.files.length) { e.preventDefault(); setOver(false); void drop.current([...e.dataTransfer.files]) } }
    addEventListener('dragover', on); addEventListener('dragleave', off); addEventListener('drop', got)
    return () => { removeEventListener('dragover', on); removeEventListener('dragleave', off); removeEventListener('drop', got) }
  }, [])

  const reading = docs.filter((d) => started.has(d.id) && (d.status === 'parsing' || (d.status === 'pending' && ready)))
  return (
    <section aria-label="添加资料">
      <div className={`intake ${over ? 'over' : ''}`}>
        <textarea rows={2} aria-label="添加资料" value={text} disabled={!!busy} onChange={(e) => setText(e.target.value)}
          placeholder={over ? '松手就收下' : '拖入文件，粘贴文字或网址；也可以直接说：手机号换成 138…，上个月刚拿了软考证书'}
          onPaste={(e) => { if (e.clipboardData.files.length) { e.preventDefault(); void files([...e.clipboardData.files]) } }}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void submit() } }} />
        <div className="row"><button className="btn" onClick={() => pick.current?.click()}><Icon n="clip" />选文件</button><span className="grow" />{busy ? <span className="row dim"><span className="spin" />{busy}</span> : <button className="btn main" disabled={!text.trim()} onClick={() => void submit()}>交给 AI 整理</button>}</div>
        <input ref={pick} type="file" multiple hidden onChange={(e) => { const fs = [...(e.target.files ?? [])]; e.target.value = ''; void files(fs) }} />
      </div>
      <div className="feed" aria-live="polite">
        {reading.map((d) => <p key={d.id} className="say"><span className="spin" />正在阅读 {d.name}</p>)}
        {done.map((d) => <p key={d.text} className={`say ${d.bad ? 'bad' : ''}`}><span className="grow">{d.text}</span>{d.undo && <button className="link" onClick={async () => { await d.undo!(); setDone([]) }}>撤销</button>}<button className="link quiet" onClick={() => setDone(done.filter((x) => x !== d))}>知道了</button></p>)}
        {docs.map((d) => <Ask key={d.id} d={d} vault={vault!} ready={ready} />)}
      </div>
    </section>
  )
}

const settle = (id: string, key: string) => updateDoc(id, (x) => { x.conflicts = x.conflicts?.filter((c) => c.key !== key); if (!x.conflicts?.length) x.conflicts = undefined })

/** 只有拿不准时才来问一句 */
function Ask({ d, vault, ready }: { d: Doc; vault: Vault; ready: boolean }) {
  const other = d.held?.groups.find((g) => g.type === 'basic')?.fields.name
  const broken = ready && (d.status === 'error' || (d.status === 'parsing' && !started.has(d.id)))
  return (
    <>
      {broken && <p className="say bad"><span className="grow">{d.name}：{d.error ?? '上次没有读完'}</span><button className="link" onClick={() => void parse(d.id)}>重试</button></p>}
      {other && <p className="say warn"><span className="grow">{d.name} 上写的是「{other}」，不是「{vault.name}」，先没有存。</span><button className="link" onClick={async () => { const v = await moveHeld(d.id); if (v) await setActiveVault(v.id) }}>放到「{other}」名下</button><button className="link" onClick={() => void acceptHeld(d.id)}>就是同一个，存入</button></p>}
      {d.conflicts?.map((c) => (
        <p key={c.key} className="say warn"><span className="grow">{keyLabel('basic', c.key, vault.kind)}：现在是「{c.current}」，{d.title || d.name}里是「{c.incoming}」</span>
          <button className="link" onClick={async () => { await updateVault(d.vaultId, (v) => { const g = v.groups.find((x) => x.type === 'basic'); if (g) g.fields[c.key] = c.incoming }); await settle(d.id, c.key) }}>换成新的</button><button className="link" onClick={() => void settle(d.id, c.key)}>不换</button>
        </p>
      ))}
    </>
  )
}

// ---- 资料 ----
const Row = ({ title, children }: { title: string; children: ReactNode }) => <section className="sec"><h2>{title}</h2><div>{children}</div></section>

function Facts({ vault }: { vault: Vault }) {
  const basic = vault.groups.find((g) => g.type === 'basic')
  const facts = Object.entries(basic?.fields ?? {}).filter(([, x]) => x.trim())
  const kinds = (Object.keys(TYPE_LABEL) as GroupType[]).filter((t) => t !== 'basic')
  const rows = kinds.flatMap((t): [string, Group[]][] => {
    const gs = groupsOf(vault, t)
    return t === 'other' ? [...Map.groupBy(gs, (g) => g.section ?? TYPE_LABEL.other)] : gs.length ? [[TYPE_LABEL[t], gs]] : []
  })
  if (!vaultSize(vault)) return <p className="none">还没有整理出内容。</p>
  return (
    <div className="facts">
      {facts.length > 0 && <Row title="基本信息"><dl className="kv">{facts.map(([k, x]) => (
        <div key={k} className={x.length > 28 ? 'wide' : ''}><dt>{keyLabel('basic', k, vault.kind)}</dt><dd><Text label={keyLabel('basic', k, vault.kind)} value={x} save={(n) => void updateVault(vault.id, (v) => { const g = v.groups.find((y) => y.type === 'basic')!; if (n) g.fields[k] = n; else delete g.fields[k] })} /></dd></div>
      ))}</dl></Row>}
      {rows.map(([t, gs]) => <Row key={t} title={t}>{gs.map((g) => <Entry key={g.id} vault={vault} g={g} />)}</Row>)}
    </div>
  )
}

const LONG = ['description', 'answer', 'courses', 'items', 'summary']
/** 平时像简历里的一条，点开才是可编辑的字段 */
function Entry({ vault, g }: { vault: Vault; g: Group }) {
  const [open, setOpen] = useState(false)
  const f = g.fields
  const title = groupTitle(g)
  const when = f.date || [f.startDate, f.endDate].filter(Boolean).join(' 至 ')
  const body = LONG.map((k) => f[k]).filter((x) => x && x !== title).join('\n')
  const sub = Object.entries(f).filter(([k, x]) => x && !title.includes(x) && !/date$/i.test(k) && !LONG.includes(k)).map(([, x]) => x).join('，')
  if (!open) return (
    <button className="entry" onClick={() => setOpen(true)} title="点击修改"><b>{title}</b>{when && <time>{when}</time>}{sub && <span>{sub}</span>}{body && <p>{body}</p>}</button>
  )
  return (
    <div className="entry open">
      <dl className="kv one">{Object.entries(f).filter(([, x]) => x.trim()).map(([k, x]) => <div key={k}><dt>{keyLabel(g.type, k)}</dt><dd><Text label={keyLabel(g.type, k)} value={x} save={(n) => void updateVault(vault.id, (v) => { const y = v.groups.find((z) => z.id === g.id); if (y) { if (n) y.fields[k] = n; else delete y.fields[k] } })} /></dd></div>)}</dl>
      <div className="row"><button className="link" onClick={() => setOpen(false)}>收起</button><button className="link quiet" onClick={() => void updateVault(vault.id, (v) => { v.groups = v.groups.filter((x) => x.id !== g.id) })}>删除这条</button>{g.source && <span className="dim small">来自 {g.source}</span>}</div>
    </div>
  )
}

// ---- 文件 ----
const size = (n: number) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`)
const view = (d: Doc, name: string) => {
  const u = URL.createObjectURL(d.blob)
  const a = Object.assign(document.createElement('a'), { href: u })
  if (/^(application\/pdf|image\/(?!svg)|text\/plain)/.test(d.mime)) a.target = '_blank'
  else a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(u), 60_000)
}

function Files({ vault, docs }: { vault: Vault; docs: Doc[] }) {
  docs = docs.filter((d) => !d.held)
  if (!docs.length) return <p className="none">还没有文件。放进来的原件会一直留着，网页要上传时直接选。</p>
  return (
    <ul className="list">{docs.map((d) => {
      const names = (['zh', 'en'] as const).map((l) => ({ l, full: fileName(vault, { ...d, titleEn: d.titleEn ?? '' }, l) }))
      return (
        <li key={d.id}><Icon n="file" />
          <div className="grow">
            {names.map(({ l, full }) => {
              const key = l === 'zh' ? 'title' : 'titleEn'
              const who = l === 'zh' ? vault.name : vault.nameEn || vault.name
              const base = d.name.replace(/\.[A-Za-z0-9]{1,5}$/, '')
              return <div key={l} className="fname"><small>{l === 'zh' ? '中' : 'EN'}</small><span>{who}_</span><Text label={l === 'zh' ? '中文文件名' : '英文文件名'} value={d[key] || (l === 'en' ? d.title : '') || base} save={(x) => void updateDoc(d.id, (y) => { y[key] = x })} /><span>{full.match(/\.\w+$/)?.[0]}</span></div>
            })}
            <p className="dim small">{d.category !== '其他' ? `${d.category}，` : ''}原名 {d.name}，{size(d.size)}{d.status === 'stored' && d.error ? `，${d.error}` : ''}</p>
          </div>
          <button className="link" onClick={() => view(d, names[0].full)}>打开</button>
          <button className="icon" title="删除文件（已整理的资料会保留）" aria-label={`删除 ${d.name}`} onClick={() => { if (confirm(`删除「${names[0].full}」？已整理出的资料会保留。`)) void deleteDoc(d.id) }}><Icon n="trash" /></button>
        </li>
      )
    })}</ul>
  )
}

// ---- 数据源 ----
const ago = (t?: number) => (t ? `${new Date(t).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' })}整理过` : '还没有整理过')

function Sources({ vault, sources, ready }: { vault: Vault; sources: Source[]; ready: boolean }) {
  const [url, setUrl] = useState('')
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState('')
  const [note, setNote] = useState<{ bad?: boolean; text: string }>()
  const run = async (f: () => Promise<string>) => {
    setNote(undefined)
    setBusy('正在连接')
    try { setNote({ text: await f() }) } catch (e) { setNote({ bad: true, text: msg(e) }) } finally { setBusy('') }
  }
  const add = (address: string, t = '') => run(async () => {
    const s = await addSource(vault.id, address, t, setBusy)
    setUrl(''); setToken('')
    return ready ? absorbSource(vault, s, setBusy) : `已接入 ${s.name}`
  })
  return (
    <>
      <p className="lead">只给「{vault.name}」用。填表时资料里没有的，会来这里找；找到的长期信息自动存进资料。</p>
      {sources.length > 0 && <ul className="list">{sources.map((s) => (
        <li key={s.id}><Icon n={s.kind === 'web' ? 'globe' : 'plug'} /><div className="grow"><b>{s.name}</b><p className="dim small clip">{s.url}，{ago(s.at)}</p></div>
          <button className="link" disabled={!!busy || !ready} onClick={() => void run(() => absorbSource(vault, s, setBusy))}>重新整理</button>
          <button className="icon" title="移除" aria-label={`移除 ${s.name}`} onClick={() => { if (confirm(`移除「${s.name}」？已整理的资料会保留。`)) void removeSource(s.id) }}><Icon n="trash" /></button></li>
      ))}</ul>}
      <form className="add" onSubmit={(e) => { e.preventDefault(); void add(url, token.trim()) }}>
        <label><span>地址</span><input className="input" required value={url} onChange={(e) => setUrl(e.target.value)} placeholder="个人主页、GitHub、Nootion 或任意 MCP 地址" /></label>
        <label><span>访问令牌</span><input className="input" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder="没有就不填" /></label>
        <button className="btn main" disabled={!!busy}>接入</button>
      </form>
      <div className="feed">
        {busy ? <p className="say"><span className="spin" />{busy}</p> : note && <p className={`say ${note.bad ? 'bad' : ''}`} role="status">{note.text}</p>}
        {!busy && !sources.some((s) => s.url.includes('mcp.notion.com')) && <p><button className="link" onClick={() => void add('https://mcp.notion.com/mcp')}>用网页授权连接 Notion</button></p>}
      </div>
    </>
  )
}

// ---- 填写记忆 ----
function Memory({ vault }: { vault: Vault }) {
  const memory = useLive(() => memoryOf(vault.id), [vault.id]) ?? {}
  const hosts = Object.entries(memory).map(([h, m]) => ({ h, n: Object.values(m).filter((x) => x.ref).length })).sort((a, b) => b.n - a.n)
  if (!hosts.length) return <p className="none">在网页上填写过之后，会记住每个网站的字段对应哪一项资料，下次不用再问模型。</p>
  return (
    <>
      <p className="lead">记住的是「{vault.name}」在每个网站的字段对应关系，不含具体内容。哪个网站总填错，就让它忘掉重来。</p>
      <ul className="list">{hosts.map(({ h, n }) => <li key={h}><Icon n="globe" /><div className="grow"><b>{h}</b><p className="dim small">记住了 {n} 个字段</p></div><button className="link" onClick={() => void forget(vault.id, h)}>忘掉</button></li>)}</ul>
    </>
  )
}
