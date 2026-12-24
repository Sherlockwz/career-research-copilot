// 一个用户的档案：左边是整理好的资料，右边是固定的 AI 面板。不需要选类别或字段。
import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react'
import type { Change, Doc, Group, GroupType, Source, SourceIndex, Vault } from '../lib/types.ts'
import { BASIC_PARTS, basicPart, TYPE_LABEL } from '../lib/concepts.ts'
import { deleteDoc, deleteVault, docsOf, updateDoc, updateVault } from '../lib/db.ts'
import { adoptConflicts, dropFolder, newFolder, parseDoc, placeDoc, placeFolder, sortDocs } from '../lib/ingest.ts'
import { cleanFolder, foldersOf, nameOf as dirName, parentOf, shelve, type Shelf } from '../lib/shelf.ts'
import { cleanName, extOf, fileName } from '../lib/match.ts'
import { pathOf } from '../lib/mcp.ts'
import { EVERY, everyOf, refresh, refreshDue } from '../lib/refresh.ts'
import { hasCjk } from '../lib/lang.ts'
import { live } from '../lib/review.ts'
import { absorbSource, addSource, indexSource, openLink, reconnect, writable } from '../lib/sources.ts'
import { forget, getIndex, getModels, memoryOf, modelReady, patchSource, removeSource, sourcesOf } from '../lib/store.ts'
import { everyField, fieldName, groupsOf, groupTitle, itemKey, itemsOf, LIST, longKeys, originOf, owner, ownTitle, renameField, renameSection, sectionTitle, setField, tidyKeys, vaultSize } from '../lib/vault.ts'
import { norm } from '../lib/text.ts'
import { shortTitles } from '../lib/ai.ts'
import { startJob } from '../lib/jobs.ts'
import { Avatar, Src, Combobox, day, HUES, hueOf, Icon, Modal, Pop, sure, toast, useLive, type Origin } from '../ui/kit.tsx'
import { ModelPicker } from '../ui/ModelPicker.tsx'
import { Dock, Mark, size, useJobs } from './Dock.tsx'
import { exportOne } from './Settings.tsx'

const TABS = ['资料', '文件', '连接器', '填写记忆'] as const
type Tab = (typeof TABS)[number]
/** 本页面正在解析的文件；其余处于 parsing 的是上次中断的 */
const started = new Set<string>()
const parse = (d: Doc) => { if (started.has(d.id)) return; started.add(d.id); void parseDoc(d).finally(() => started.delete(d.id)) }

interface Spot { group: string; key?: string; n: number }
export function Dossier({ vault }: { vault: Vault }) {
  const id = vault.id
  const docs = useLive(() => docsOf(id), [id])
  const sources = useLive(() => sourcesOf(id), [id])
  const models = useLive(getModels, [])
  const [tab, setTab] = useState<Tab>('资料')
  const [spot, setSpot] = useState<Spot>()
  /** 正在写整理说明的连接器 */
  const [tidying, setTidying] = useState('')
  const ready = !!models && modelReady(models)
  useEffect(() => {
    for (const d of docs ?? []) if (d.conflicts?.length) void adoptConflicts(d)
    if (ready) for (const d of docs ?? []) if (d.status === 'pending') parse(d)
  }, [docs, ready])
  useTitles(vault, ready)
  useEffect(() => { void sourcesOf(id).then((s) => refreshDue(s, true)) }, [id])
  // 都读到了再一起显示，避免一块一块跳出来
  if (!models || !docs || !sources) return <><main className="page" /><aside className="dock" /></>
  const kept = docs.filter((d) => !d.held && !d.gone && d.status !== 'staged')
  const count: Record<Tab, number> = { 资料: 0, 文件: kept.length, 连接器: sources.length, 填写记忆: 0 }
  const connect = (address: string, token: string, every?: number) =>
    startJob({ id: `link:${address}`, vaultId: id, name: address.replace(/^https?:\/\//, ''), icon: 'plug', step: '正在连接' }, async (h) => {
      const s = await addSource(id, address, token, h.step, every)
      h.step('正在记下里面有哪些内容')
      const n = (await indexSource(s).catch(() => null))?.items.length
      return { text: `已连接「${s.name}」${n ? `，记下了 ${n} 个页面的目录` : ''}`, tidy: s.id }
    })
  // 在面板里给一个网址：网页读一遍整理进资料，MCP 服务照常接入
  const link = (address: string, token: string, note: string) =>
    startJob({ id: `link:${address}`, vaultId: id, name: address.replace(/^https?:\/\//, ''), icon: 'globe', step: '正在连接', lane: 'read', size: 2 }, async (h) => {
      const { s, saved } = await openLink(id, address, token, h.step)
      h.signal.throwIfAborted()
      if (s.kind === 'mcp') {
        h.step('正在记下里面有哪些内容')
        const n = (await indexSource(s).catch(() => null))?.items.length
        return { text: `已连接「${s.name}」${n ? `，记下了 ${n} 个页面的目录` : ''}`, tidy: s.id }
      }
      if (!ready) throw new Error('先选一个模型')
      return absorbSource(vault, s, note, h, !saved)
    })
  const tidy = sources.find((s) => s.id === tidying)
  return (
    <>
      <main className="page split">
        <div className="page-top"><div><Head vault={vault} />
        <div className="tabs" role="tablist">{TABS.map((t) => <button key={t} role="tab" aria-selected={t === tab} onClick={() => setTab(t)}>{t}<small>{count[t] || ''}</small></button>)}</div></div></div>
        <div className="page-body" key={tab}><div>
        {tab === '资料' ? <Facts vault={vault} docs={docs} spot={spot} /> : tab === '文件' ? <Files vault={vault} docs={kept} /> : tab === '连接器' ? <Connectors vault={vault} sources={sources} connect={connect} setTidying={setTidying} /> : <Memory vault={vault} />}
        </div></div>
      </main>
      <Dock vault={vault} docs={docs} sources={sources} ready={ready} parse={parse} onTidy={setTidying} link={link} onJump={(group, key) => { setTab('资料'); setSpot({ group, key, n: Date.now() }) }} />
      {tidy && <Tidy s={tidy} ready={ready} close={() => setTidying('')} go={(n) => { setTidying(''); void startJob({ id: `conn:${tidy.id}`, vaultId: id, name: tidy.name, icon: tidy.kind === 'web' ? 'globe' : 'plug', lane: 'read', size: 2 }, (h) => absorbSource(vault, tidy, n, h)) }} />}
    </>
  )
}

const asked = new Set<string>()
/** 从网页存进来的标题：认得的并到标准项，太长或外文的自动起个短名 */
function useTitles(vault: Vault, ready: boolean) {
  useEffect(() => {
    if (tidyKeys(structuredClone(vault))) return void updateVault(vault.id, tidyKeys)
    const keys = longKeys(vault).filter((k) => !asked.has(`${vault.id}|${k}`)).slice(0, 40)
    if (!ready || !keys.length) return
    for (const k of keys) asked.add(`${vault.id}|${k}`)
    void shortTitles(keys).then((ts) => updateVault(vault.id, (v) => {
      for (const g of v.groups) keys.forEach((k, i) => { if (ts[i] && g.fields[k] && !g.names?.[k]) renameField(v, g, k, ts[i]) })
    })).catch(() => {})
  }, [vault.updatedAt, ready])
}

function Head({ vault }: { vault: Vault }) {
  const who = owner(vault)
  const [v, set] = useState(vault.name)
  useEffect(() => set(vault.name), [vault.name])
  const save = () => { const x = v.trim(); if (!x) set(vault.name); else if (x !== vault.name) void updateVault(vault.id, (y) => { y.name = x; delete y.unnamed }) }
  return (
    <header className="head">
      <Pop className="face" label="更换头像颜色" button={<Avatar v={vault} />}>{(close) => <div className="hues">
        {HUES.map((c) => <button key={c} type="button" aria-label={`颜色 ${c}`} aria-pressed={hueOf(vault) === c} style={{ background: c }} onClick={() => { void updateVault(vault.id, (y) => { y.color = c }); close() }} />)}
        <label title="自选颜色" style={{ background: HUES.includes(hueOf(vault)) ? undefined : hueOf(vault) }}><input type="color" aria-label="自选颜色" value={hueOf(vault)} onChange={(e) => { const c = e.target.value; void updateVault(vault.id, (y) => { y.color = c }) }} /></label>
      </div>}</Pop>
      <div>
        <input className="title" aria-label="用户名" value={v} onChange={(e) => set(e.target.value)} onBlur={save} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur() }} />
        <p className="clip">{vault.kind === 'org' ? '公司或机构' : '个人'}<span className="dot">{who.name ? `${who.name}${who.nameEn && who.nameEn !== who.name ? `（${who.nameEn}）` : ''}` : '还没有资料'}</span></p>
      </div>
      <button className="btn slim" title="把这个用户的全部资料导出成 zip" onClick={() => void exportOne(vault)}><Icon n="save" />导出</button>
      <button className="icon danger" title="删除这个用户" aria-label="删除这个用户" onClick={async () => { if (await sure({ title: `删除「${vault.name}」？`, body: '资料、文件、连接器和填写记忆会全部删除，不能恢复。需要的话先导出一份。', action: '全部删除' })) await deleteVault(vault.id) }}><Icon n="trash" /></button>
    </header>
  )
}

/** 看起来是文字，点一下就能改 */
function Text({ value, save, label, hint, className = '' }: { value: string; save: (s: string) => void; label: string; hint?: string; className?: string }) {
  const [v, set] = useState(value)
  useEffect(() => set(value), [value])
  return <textarea className={`text ${className}`} rows={1} aria-label={label} placeholder={hint} value={v} onChange={(e) => set(e.target.value)} onBlur={() => { if (v.trim() !== value) save(v.trim()) }} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.blur() } }} />
}

// ---- 资料 ----
/** 同一项的两种语言挨着放 */
const inOrder = (g: Group) => { const all = everyField(g); const main = all.filter(([k]) => k[0] !== '~'); return [...main.flatMap((x) => [x, ...all.filter(([k]) => k === `~${x[0]}`)]), ...all.filter(([k]) => k[0] === '~' && !main.some(([m]) => `~${m}` === k))] }
const Row = ({ title, children }: { title: ReactNode; children: ReactNode }) => <section className="sec"><h2>{title}</h2><div>{children}</div></section>
const Title = ({ vault, g }: { vault: Vault; g: Pick<Group, 'type' | 'section'> }) => <Text label="分区标题" value={sectionTitle(vault, g)} save={(x) => void updateVault(vault.id, (v) => renameSection(v, g, x))} />

/** 每一项的标题也能改；另一种语言的那行跟着主标题走 */
function Name({ g, k, x, kind, save }: { g: Group; k: string; x: string; kind: Vault['kind']; save: (s: string) => void }) {
  const name = fieldName(g, k, x, kind)
  return <dt title={name}>{k[0] === '~' ? name : <Text label={`${name} 的标题`} value={name} save={save} />}</dt>
}
function Facts({ vault, docs, spot }: { vault: Vault; docs: Doc[]; spot?: Spot }) {
  const box = useRef<HTMLDivElement>(null)
  // 从面板跳过来：滚到那一条并闪一下
  useEffect(() => {
    if (!spot) return
    const at = box.current?.querySelector(`[data-g="${spot.group}"]`)
    const el = (spot.key && at?.querySelector(`[data-k="${CSS.escape(spot.key)}"]`)) || at
    if (!el) return
    el.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
    el.classList.remove('flash')
    void (el as HTMLElement).offsetWidth
    el.classList.add('flash')
  }, [spot])
  const pending = live(vault)
  const cite = (g: Group, key?: string, item?: string): Origin[] => {
    const parts = (k: string) => Object.values(g.parts?.[k] ?? {}).flat()
    const all = item !== undefined ? g.parts?.[key!]?.[item] ?? originOf(g, key)
      : key ? (g.parts?.[key] ? parts(key) : originOf(g, key)) : [...originOf(g), ...everyField(g).flatMap(([k]) => [...(g.src?.[k] ? [g.src[k]] : []), ...parts(k)])]
    const out = new Map<string, Origin>()
    for (const f of all) {
      // 自己写的、自己改过的没有出处
      if (f.kind === 'say') continue
      const d = f.kind === 'doc' ? docs.find((x) => (f.id ? x.id === f.id : x.name === f.name || x.title === f.name) && !x.gone) : undefined
      const k = `${f.kind}:${d?.id ?? f.id ?? f.name}`
      if (!out.has(k)) out.set(k, { from: f, ...(d ? { open: () => view(d, d.name) } : f.url ? { open: () => void open(f.url, '_blank', 'noopener') } : {}) })
    }
    return [...out.values()].sort((a, b) => a.from.at - b.from.at)
  }
  const basic = vault.groups.find((g) => g.type === 'basic')
  const facts = basic ? inOrder(basic) : []
  // 个人的基本信息分成几块，地址、籍贯、联系方式不混在一起
  const blocks = vault.kind === 'org' || !basic ? [{ part: '', xs: facts }] : BASIC_PARTS.flatMap((part) => { const xs = facts.filter(([k, x]) => basicPart(k, fieldName(basic, k, x)) === part); return xs.length ? [{ part: part as string, xs }] : [] })
  const kinds = (Object.keys(TYPE_LABEL) as GroupType[]).filter((t) => t !== 'basic')
  const rows = kinds.flatMap((t): Group[][] => {
    const gs = groupsOf(vault, t)
    return t === 'other' ? [...Map.groupBy(gs, (g) => g.section ?? '').values()] : gs.length ? [gs] : []
  })
  if (!vaultSize(vault)) return <p className="none">还没有内容</p>
  const rename = (g: Group, k: string) => (x: string) => void updateVault(vault.id, (v) => { const y = v.groups.find((z) => z.id === g.id); if (y) renameField(v, y, k, x) })
  return (
    <div className="facts" ref={box}>
      {basic && facts.length > 0 && <Row title={<Title vault={vault} g={basic} />}><div className="parts" data-g={basic.id}>{blocks.map(({ part, xs }) => <section key={part}>{blocks.length > 1 && <h3>{part}</h3>}<dl className="kv">{xs.map(([k, x]) => { const c = pending.find((y) => y.group === basic.id && y.key === k); return (
        <div key={k} data-k={k} className={`${x.length > 28 ? 'wide' : ''} ${c ? 'new' : ''}`}><Name g={basic} k={k} x={x} kind={vault.kind} save={rename(basic, k)} /><dd><Src list={cite(basic, k)}><Text label={fieldName(basic, k, x, vault.kind)} value={x} save={(n) => void updateVault(vault.id, (v) => setField(v.groups.find((y) => y.type === 'basic')!, k, n))} /></Src>{c && <span className="was">{c.old ? <del title={c.old}>{c.old}</del> : <small>新填</small>}<Mark vault={vault} changes={[c]} name={fieldName(basic, k, x, vault.kind)} /></span>}</dd></div>
      ) })}</dl></section>)}</div></Row>}
      {rows.map((gs) => <Row key={gs[0].type + (gs[0].section ?? '')} title={<Title vault={vault} g={gs[0]} />}>{gs.map((g) => <Entry key={g.id} vault={vault} g={g} cite={cite} pending={pending.filter((c) => c.group === g.id)} />)}</Row>)}
    </div>
  )
}

const LONG = ['description', 'answer', 'courses', 'items', 'summary']
type CiteOf = (g: Group, key?: string, item?: string) => Origin[]
/** 长内容：几份来源拼起来的，每一项后面标明是哪来的 */
function Body({ g, k, text, cite }: { g: Group; k: string; text: string; cite: CiteOf }) {
  if (!g.parts?.[k]) return <p>{text}</p>
  if (!LIST.test(k)) return <p>{text.split('\n').map((x, i) => <Src key={i} list={cite(g, k, norm(x))}><span>{i > 0 && '\n'}{x}</span></Src>)}</p>
  return <p>{runs(g, k, text, cite).map((r, i) => <Src key={i} list={r.by}><span>{r.text}</span></Src>)}</p>
}
/** 一项一项的内容，相邻几项来源相同的连成一段 */
function runs(g: Group, k: string, text: string, cite: CiteOf): { text: string; by: Origin[] }[] {
  const out: { text: string; by: Origin[]; id: string }[] = []
  for (const x of itemsOf(text)) {
    const by = cite(g, k, itemKey(x))
    const id = by.map((o) => `${o.from.kind}${o.from.id ?? o.from.name}`).sort().join()
    if (out.at(-1)?.id === id) out.at(-1)!.text += `、${x}`
    else out.push({ text: `${out.length ? '、' : ''}${x}`, by, id })
  }
  return out
}
/** 一看就知道是什么的，不用再写名称；号码、地址、分数要写明 */
const PLAIN = /^(degree|degreeType|major|department|role|level|language|relation|name|nameEn)$/
/** 平时像简历里的一条，点开就能改，点别处收起 */
function Entry({ vault, g, cite, pending }: { vault: Vault; g: Group; cite: CiteOf; pending: Change[] }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const born = performance.now()
    // 用 click 而不是 pointerdown：输入框要先失去焦点，把改动存好。打开它的那一下不算
    const off = (e: MouseEvent) => { if (e.timeStamp > born && !e.composedPath().some((x) => x === box.current || (x as Element).localName === 'dialog')) setOpen(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('dialog[open]')) { (document.activeElement as HTMLElement)?.blur(); setOpen(false) } }
    document.addEventListener('click', off)
    document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('click', off); document.removeEventListener('keydown', esc) }
  }, [open])
  const f = g.fields
  const title = groupTitle(g)
  const named = !!ownTitle(g)
  const when = f.date || [f.startDate || (f.issueDate && !f.expiryDate ? `签发于 ${f.issueDate}` : f.issueDate), f.endDate || (f.expiryDate && !f.issueDate ? `有效期至 ${f.expiryDate}` : f.expiryDate)].filter(Boolean).join(' 至 ')
  const body = LONG.filter((k) => f[k] && f[k] !== title)
  // 技能这类只有一串内容的，标题就是内容本身
  const list = LONG.find((k) => LIST.test(k) && f[k] === title && g.parts?.[k])
  // 另一种语言的版本：给一行名称，点开看全部
  const alt = Object.entries(g.alt ?? {}).filter(([k, x]) => x.trim() && !/date$/i.test(k))
  const other = [...alt.filter(([k]) => !LONG.includes(k)), ...alt.filter(([k]) => LONG.includes(k))].map(([, x]) => x).join('，')
  const sub = Object.entries(f).filter(([k, x]) => x && !title.includes(x) && !/date$/i.test(k) && !LONG.includes(k)).map(([k, x]) => (PLAIN.test(k) ? x : `${fieldName(g, k, x, vault.kind)} ${x}`)).join('，')
  // 没有名称的：直接把每一项写出来
  if (!open && !named) return (
    <div className={`slip ${pending.length ? 'new' : ''}`} data-g={g.id}><div className="entry" onClick={() => setOpen(true)}><dl className="kv one">{inOrder(g).map(([k, x]) => <div key={k}><dt>{fieldName(g, k, x, vault.kind)}</dt><dd><Src list={cite(g, k)}><button>{x}</button></Src></dd></div>)}</dl></div>{pending.length > 0 && <span className="was"><small>{pending[0].kind === 'add' ? '新增' : `改了 ${pending.length} 处`}</small><Mark vault={vault} changes={pending} name={title} /></span>}</div>
  )
  if (!open) return (
    <div className={`slip ${pending.length ? 'new' : ''}`} data-g={g.id}><div className="entry" onClick={() => setOpen(true)}><b>{list ? runs(g, list, title, cite).map((r, i) => <Src key={i} list={r.by}><button>{r.text}</button></Src>) : <Src list={cite(g)}><button>{title}</button></Src>}</b>{when && <time>{when}</time>}{sub && <Src list={cite(g)}><span className="sub">{sub}</span></Src>}{other && <span className="alt clip" title={other}><em>{hasCjk(other) ? '中' : 'EN'}</em>{other}</span>}{body.map((k) => <Body key={k} g={g} k={k} text={f[k]} cite={cite} />)}</div>{pending.length > 0 && <span className="was"><small>{pending[0].kind === 'add' ? '新增' : `改了 ${pending.length} 处`}</small><Mark vault={vault} changes={pending} name={title} /></span>}</div>
  )
  // 名称和分区标题一样时不重复显示
  const shown = inOrder(g).filter(([k, x]) => !(k === 'title' && x === sectionTitle(vault, g)))
  return (
    <div className="entry open" ref={box} data-g={g.id}>
      <dl className="kv one">{shown.map(([k, x]) => <div key={k} data-k={k}><Name g={g} k={k} x={x} kind={vault.kind} save={(n) => void updateVault(vault.id, (v) => { const y = v.groups.find((z) => z.id === g.id); if (y) renameField(v, y, k, n) })} /><dd><Src list={cite(g, k)}><Text label={fieldName(g, k, x)} value={x} save={(n) => void updateVault(vault.id, (v) => { const y = v.groups.find((z) => z.id === g.id); if (y) setField(y, k, n) })} /></Src></dd></div>)}</dl>
      <div className="row"><span className="grow" /><button className="link danger" onClick={async () => { if (await sure({ title: `删除「${title.slice(0, 40)}」？`, body: '删除后不能恢复。', action: '删除' })) await updateVault(vault.id, (v) => { v.groups = v.groups.filter((x) => x.id !== g.id) }) }}>删除这条</button></div>
    </div>
  )
}

// ---- 文件 ----
const view = (d: Doc, name: string) => {
  const u = URL.createObjectURL(d.blob)
  const a = Object.assign(document.createElement('a'), { href: u })
  if (/^(application\/pdf|image\/(?!svg)|text\/plain)/.test(d.mime)) a.target = '_blank'
  else a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(u), 60_000)
}

const DRAG = 'text/x-shunshou'
/** 左边是文件夹和文件，右边是选中的那一个。拖到文件夹上就放进去 */
function Files({ vault, docs }: { vault: Vault; docs: Doc[] }) {
  const [at, setAt] = useState('')
  const [shut, setShut] = useState<Set<string>>(new Set())
  const [over, setOver] = useState<string>()
  const dirs = foldersOf(vault.folders, docs)
  if (!docs.length && !dirs.length) return <p className="none">还没有文件</p>
  const root = shelve(vault.folders, docs)
  // 选中的不在了就回到第一份
  const dir = at.startsWith('dir:') && dirs.includes(at.slice(4)) ? at.slice(4) : undefined
  const first = (x: Shelf<Doc>): Doc | undefined => x.docs[0] ?? x.dirs.map(first).find(Boolean)
  const doc = dir === undefined ? docs.find((d) => d.id === at) ?? first(root) : undefined
  const flip = (p: string, open?: boolean) => setShut((s) => { const n = new Set(s); if (open ?? n.has(p)) n.delete(p); else n.add(p); return n })
  const add = async (parent: string) => { const p = await newFolder(vault.id, parent); flip(parent, true); setAt(`dir:${p}`) }
  const put = async (what: string, to: string) => {
    if (what.startsWith('dir:')) { const p = await placeFolder(vault.id, what.slice(4), to); setAt(`dir:${p}`) } else { await placeDoc(what, to); setAt(what) }
    flip(to, true)
  }
  const drop = (path: string) => ({
    onDragOver: (e: DragEvent) => { if (!e.dataTransfer.types.includes(DRAG)) return; e.preventDefault(); e.stopPropagation(); setOver(path) },
    onDragLeave: () => setOver(undefined),
    onDrop: (e: DragEvent) => { const what = e.dataTransfer.getData(DRAG); setOver(undefined); if (!what) return; e.preventDefault(); e.stopPropagation(); void put(what, path) },
  })
  const drag = (id: string) => ({ draggable: true, onDragStart: (e: DragEvent) => { e.dataTransfer.setData(DRAG, id); e.dataTransfer.effectAllowed = 'move' }, onDragEnd: () => setOver(undefined) })
  const loose = docs.filter((d) => !d.folder && d.category !== '其他')
  const sort = async () => {
    const ids = await sortDocs(docs)
    toast({ text: `已归好 ${ids.length} 份文件`, action: { label: '撤销', run: async () => { for (const id of ids) await placeDoc(id, '') } } })
  }
  const level = (x: Shelf<Doc>, deep: number): ReactNode => <ul>
    {x.dirs.map((d) => { const open = !shut.has(d.path); return (
      <li key={d.path}><div className={`node ${dir === d.path ? 'on' : ''} ${over === d.path ? 'over' : ''}`} style={{ paddingLeft: 4 + deep * 20 }} {...drag(`dir:${d.path}`)} {...drop(d.path)}>
        <button className={`turn-i ${open ? 'open' : ''}`} aria-label={`${open ? '合上' : '展开'} ${d.name}`} aria-expanded={open} onClick={() => flip(d.path)}><Icon n="next" /></button>
        <button className="node-b" aria-current={dir === d.path} onClick={() => { if (dir === d.path) flip(d.path); setAt(`dir:${d.path}`) }}><Icon n="dir" /><span className="clip">{d.name}</span><small>{d.count}</small></button></div>
        {open && level(d, deep + 1)}</li>
    ) })}
    {x.docs.map((d) => { const name = fileName(owner(vault), { ...d, titleEn: d.titleEn ?? '' }, 'zh'); return (
      <li key={d.id}><div className={`node ${doc?.id === d.id ? 'on' : ''}`} style={{ paddingLeft: 28 + deep * 20 }} {...drag(d.id)}>
        <button className="node-b" aria-current={doc?.id === d.id} title={name} onClick={() => setAt(d.id)} onDoubleClick={() => view(d, name)}><Icon n="file" /><span className="clip">{name}</span></button></div></li>
    ) })}
  </ul>
  return (
    <div className="shelf">
      <section aria-label="文件夹" className={over === '' ? 'over' : ''} {...drop('')}>
        <header><button className="btn slim" onClick={() => void add(dir ?? '')}><Icon n="plus" />新建文件夹</button><button className="btn slim plain" disabled={!loose.length} onClick={() => void sort()}>按类别归好</button></header>
        <div className="nodes">{level(root, 0)}</div>
      </section>
      <section aria-label="详情" className="detail">{dir !== undefined ? <FolderInfo key={dir} vault={vault} path={dir} count={docs.filter((d) => d.folder === dir || d.folder?.startsWith(`${dir}/`)).length} dirs={dirs} go={(p) => setAt(p && `dir:${p}`)} move={(to) => void put(`dir:${dir}`, to)} />
        : doc && <FileInfo key={doc.id} vault={vault} d={doc} dirs={dirs} move={(to) => void put(doc.id, to)} />}</section>
    </div>
  )
}
const TOP = '全部文件'
const Where = ({ value, dirs, set }: { value: string; dirs: string[]; set: (p: string) => void }) => (
  <Combobox label="所在文件夹" search="搜索文件夹" value={value || '/'} options={[{ id: '/', label: TOP }, ...dirs.map((p) => ({ id: p, label: p.replaceAll('/', ' / ') }))]} onChange={(p) => { const to = p === '/' ? '' : p; if (to !== value) set(to) }} />
)
function FolderInfo({ vault, path, count, dirs, go, move }: { vault: Vault; path: string; count: number; dirs: string[]; go: (p: string) => void; move: (to: string) => void }) {
  const name = dirName(path)
  return <>
    <div className="big-i"><Icon n="dir" /></div>
    <label>名称<Line value={name} label="文件夹名称" save={(x) => { const n = cleanFolder(x); if (n) void placeFolder(vault.id, path, parentOf(path), n).then(go) }} /></label>
    <div className="f"><span>所在文件夹</span><Where value={parentOf(path)} dirs={dirs.filter((p) => p !== path && !p.startsWith(`${path}/`))} set={move} /></div>
    <p className="dim small">{count} 个文件</p>
    <div className="row"><span className="grow" /><button className="btn slim ghost-bad" onClick={async () => { if (await sure({ title: `删除文件夹「${name}」？`, body: '里面的文件会挪到上一层，不会删掉。', action: '删除文件夹' })) { await dropFolder(vault.id, path); go(parentOf(path)) } }}>删除文件夹</button></div>
  </>
}
function FileInfo({ vault, d, dirs, move }: { vault: Vault; d: Doc; dirs: string[]; move: (to: string) => void }) {
  const ext = extOf(d.name)
  const full = (l: 'zh' | 'en') => fileName(owner(vault), { ...d, titleEn: d.titleEn ?? '' }, l)
  const name = (l: 'zh' | 'en') => { const n = full(l); return n.slice(0, n.length - ext.length) }
  const busy = d.status === 'pending' || d.status === 'parsing'
  return <>
    <div className="big-i"><Icon n="file" /><small>{ext.slice(1).toUpperCase()}</small></div>
    <label>中文文件名<Line value={name('zh')} label="中文文件名" save={(x) => void updateDoc(d.id, (y) => { y.file = cleanName(x) })} /></label>
    <label>英文文件名<Line value={name('en')} label="英文文件名" save={(x) => void updateDoc(d.id, (y) => { y.fileEn = cleanName(x) })} /></label>
    <div className="f"><span>所在文件夹</span><Where value={d.folder ?? ''} dirs={dirs} set={move} /></div>
    <label>备注<Line empty value={d.remark ?? ''} label="备注" save={(x) => void updateDoc(d.id, (y) => { y.remark = x || undefined })} /></label>
    <p className="dim small">原名 {d.name}<br />{[d.category !== '其他' ? d.category : '', size(d.size), day(d.createdAt)].filter(Boolean).join('，')}{d.error ? <><br />{d.error}</> : null}</p>
    <div className="row"><button className="btn main slim" onClick={() => view(d, full('zh'))}>打开</button><button className="btn slim" disabled={busy} title="让 AI 从头再读一遍" onClick={() => void updateDoc(d.id, (y) => { y.status = 'pending'; y.error = undefined })}>{busy ? '正在整理' : '重新整理'}</button><span className="grow" />
      <button className="icon danger" title="删除文件" aria-label={`删除 ${d.name}`} onClick={async () => { if (await sure({ title: `删除「${full('zh')}」？`, body: '原件会被删掉，已经整理出的资料会保留。', action: '删除' })) await deleteDoc(d.id) }}><Icon n="trash" /></button></div>
  </>
}
/** 一行输入，离开时保存 */
function Line({ value, save, label, empty }: { value: string; save: (s: string) => void; label: string; empty?: boolean }) {
  const [v, set] = useState(value)
  useEffect(() => set(value), [value])
  return <input className="input" aria-label={label} value={v} onChange={(e) => set(e.target.value)} onBlur={() => { const x = v.trim(); if (!x && !empty) set(value); else if (x !== value) save(x) }} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur() }} />
}

// ---- 连接器 ----
function Connectors({ vault, sources, connect, setTidying }: { vault: Vault; sources: Source[]; connect: (address: string, token: string, every?: number) => Promise<boolean>; setTidying: (id: string) => void }) {
  const [url, setUrl] = useState('')
  const [token, setToken] = useState('')
  const [every, setEvery] = useState(-1)
  const [outline, setOutline] = useState<Source>()
  const add = (address: string, t = '') => void connect(address, t, every).then((ok) => { if (ok) { setUrl(''); setToken('') } })
  const job = (s: Source) => ({ id: `conn:${s.id}`, vaultId: vault.id, name: s.name, icon: s.kind === 'web' ? 'globe' : 'plug' })
  const again = (s: Source) => void startJob({ ...job(s), step: '请在弹出的窗口中授权' }, async (h) => { const x = await reconnect(s, ''); h.step('正在记下里面有哪些内容'); await indexSource(x).catch(() => null); return `「${x.name}」已重新连接` })
  const update = (s: Source) => void startJob({ ...job(s), step: '正在更新' }, async () => ((await refresh(s)) ? { text: `「${s.name}」有新内容，还没有整理`, tidy: s.id } : `「${s.name}」已是最新`))
  const work = useJobs().filter((j) => !j.end)
  const on = (id: string) => work.some((j) => j.id === id)
  return (
    <>
      <form className="hook" onSubmit={(e) => { e.preventDefault(); add(url, token.trim()) }}>
        <Icon n="plug" />
        <input required aria-label="地址" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="网页或 MCP 地址" />
        <input type="password" autoComplete="off" aria-label="访问令牌" value={token} onChange={(e) => setToken(e.target.value)} placeholder="访问令牌，可不填" />
        <Every value={every} set={setEvery} />
        <button className="btn main" disabled={on(`link:${url}`)}>连接</button>
      </form>
      <ul className="conns">{sources.map((s) => { const busy = on(`conn:${s.id}`); return (
        <li key={s.id}><span className="conn-i"><Icon n={s.kind === 'web' ? 'globe' : 'plug'} /></span>
          <div className="grow"><b className="clip">{s.name}</b><p className={`small clip ${s.trouble ? 'bad' : 'dim'}`} title={s.trouble ?? s.url}>{[s.url.replace(/^https?:\/\/|\/$/g, ''), s.offline ? '还没有授权' : s.trouble ? `上次更新失败：${s.trouble}` : s.news ? '有新内容还没整理' : s.at ? `${day(s.at)}整理过` : '', s.offline || writable(s) ? '' : '只读'].filter(Boolean).join('，')}</p></div>
          <Every value={everyOf(s)} set={(n) => void patchSource(s.id, { every: n })} name={s.name} />
          <button className="icon" title={s.seen ? `立即更新，上次是${day(s.seen)}` : '立即更新'} aria-label={`更新 ${s.name}`} disabled={busy || s.offline} onClick={() => update(s)}><Icon n="again" /></button>
          <Pop className="menu" label={`${s.name} 的更多操作`} button={<span className="icon"><Icon n="more" /></span>}>{(close) => <>
            {s.kind === 'mcp' && <button type="button" onClick={() => { close(); setOutline(s) }}><Icon n="list" />看目录</button>}
            {!s.offline && (s.kind === 'mcp' || s.signedIn) && <button type="button" disabled={busy} title="换账号，或改成可以写入" onClick={() => { close(); again(s) }}><Icon n="plug" />重新授权</button>}
            <button type="button" className="bad" onClick={async () => { close(); if (await sure({ title: `移除「${s.name}」？`, body: '保存的授权和目录会删掉，已经整理出的资料会保留。', action: '移除' })) await removeSource(s.id) }}><Icon n="trash" />移除</button>
          </>}</Pop>
          {s.offline ? <button className="btn" disabled={busy} onClick={() => again(s)}>重新连接</button> : <button className={`btn ${s.news ? 'main' : ''}`} disabled={busy} aria-label={`整理 ${s.name}`} onClick={() => setTidying(s.id)}>整理</button>}
        </li>
      ) })}</ul>
      {outline && <Outline s={outline} close={() => setOutline(undefined)} />}
    </>
  )
}
const Every = ({ value, set, name }: { value: number; set: (n: number) => void; name?: string }) => (
  <Combobox plain label={name ? `${name} 的更新时机` : '更新时机'} value={String(value)} options={EVERY.map(([n, t]) => ({ id: String(n), label: t }))} onChange={(x) => set(+x)} />
)
/** 整理前说一句要什么，只读相关的页面 */
function Tidy({ s, ready, go, close }: { s: Source; ready: boolean; go: (note: string) => void; close: () => void }) {
  const [v, set] = useState('')
  return (
    <Modal title={`整理 ${s.name}`} close={close}>
      <form className="write ask-tidy" onSubmit={(e) => { e.preventDefault(); if (ready) go(v.trim()) }}>
        <textarea aria-label="备注" placeholder="备注" autoFocus value={v} onChange={(e) => set(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.form!.requestSubmit() } }} />
        <div className="row"><ModelPicker /><span className="grow" /><button className="btn main" disabled={!ready}>开始整理</button></div>
      </form>
    </Modal>
  )
}
/** 记住的目录：页面标题，加上读过之后的一句概括 */
function Outline({ s, close }: { s: Source; close: () => void }) {
  const idx = useLive(() => getIndex(s.id), [s.id])
  const line = (x: SourceIndex['items'][0]) => <li key={x.id}><span>{pathOf(idx!, x)}</span>{x.sum && <small>{x.sum}</small>}</li>
  const items = idx?.items ?? []
  const read = items.filter((x) => x.sum)
  return <Modal title={`${s.name} 的目录`} close={close}><p className="dim small">{items.length ? `记得 ${items.length} 个页面${read.length ? `，读过 ${read.length} 个` : ''}` : '还没有目录'}</p><ul className="outline">{[...read, ...items.filter((x) => !x.sum)].slice(0, 300).map(line)}</ul></Modal>
}

// ---- 填写记忆 ----
function Memory({ vault }: { vault: Vault }) {
  const memory = useLive(() => memoryOf(vault.id), [vault.id]) ?? {}
  const hosts = Object.entries(memory).map(([h, m]) => ({ h, n: Object.values(m).filter((x) => x.ref).length })).sort((a, b) => b.n - a.n)
  if (!hosts.length) return <p className="none">还没有填写过网页</p>
  return (
      <ul className="list">{hosts.map(({ h, n }) => <li key={h}><Icon n="globe" /><div className="grow"><b>{h}</b><p className="dim small">记住了 {n} 个字段</p></div><button className="link danger" onClick={async () => { if (await sure({ title: `忘掉 ${h}？`, body: '下次在这个网站填写时会重新识别。', action: '忘掉' })) await forget(vault.id, h) }}>忘掉</button></li>)}</ul>
  )
}
