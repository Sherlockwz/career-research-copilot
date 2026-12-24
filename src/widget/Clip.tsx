// 把网页整理到连接器：在一棵树里选位置，选怎么写，图片和截图一起带过去
import { useEffect, useMemo, useRef, useState } from 'react'
import type { IndexItem, Source, SourceIndex, Vault } from '../lib/types.ts'
import type { Analysis } from '../lib/ai.ts'
import { buildIndex, rowsOf, search } from '../lib/mcp.ts'
import * as page from '../lib/page.ts'
import { BROAD } from '../lib/refresh.ts'
import { clipPage, HOW, refreshTools, ways, writable, type Clipped, type How } from '../lib/sources.ts'
import { getClipTo, getIndex, setClipTo, sourcesOf } from '../lib/store.ts'
import { Icon, msg, openManage, useLive } from '../ui/kit.tsx'

type Info = { host: string; path: string; title: string }
/** 树上的一行：连接器、空间，或一个页面 */
interface Node { key: string; title: string; icon: string; emoji?: string; source: Source; dest: string; item?: IndexItem; kids?: Node[]; /** 展开时才去读 */ lazy?: boolean }
const ICON = { folder: 'dir', database: 'table', row: 'file' } as const

function grow(s: Source, idx: SourceIndex | null, rows: Record<string, IndexItem[]>): Node[] {
  const items = [...(idx?.items ?? []), ...Object.entries(rows).flatMap(([k, xs]) => (k.startsWith(`${s.id}|`) ? xs : []))]
  const ids = new Set(items.map((x) => x.id))
  const under = Map.groupBy(items, (x) => (x.parent && ids.has(x.parent) ? x.parent : `s:${x.space ?? ''}`))
  const node = (x: IndexItem, seen: string[]): Node => ({
    key: `${s.id}|p:${x.id}`, title: x.title, icon: x.kind ? ICON[x.kind] : 'file', emoji: x.icon, source: s, dest: `p:${x.id}`, item: x,
    kids: seen.includes(x.id) ? [] : (under.get(x.id) ?? []).map((y) => node(y, [...seen, x.id])), lazy: x.kind === 'database' && !!s.uses?.rows && !rows[`${s.id}|${x.id}`],
  })
  const spaces = (idx?.spaces ?? []).map((sp): Node => ({ key: `${s.id}|s:${sp.id}`, title: sp.name, icon: 'box', source: s, dest: `s:${sp.id}`, kids: (under.get(`s:${sp.id}`) ?? []).map((x) => node(x, [])) }))
  // 没有空间概念的服务，直接新建在它的默认位置
  return [...(spaces.length ? spaces : [{ key: `${s.id}|r:`, title: '默认位置', icon: 'box', source: s, dest: 'r:' } as Node]), ...(under.get('s:') ?? []).map((x) => node(x, []))]
}
const walk = (ns: Node[], f: (n: Node, up: Node[]) => void, up: Node[] = []): void => { for (const n of ns) { f(n, up); walk(n.kids ?? [], f, [...up, n]) } }

export function Clip({ tabId, vault, info, a }: { tabId: number; vault: Vault; info: Info; a?: Analysis }) {
  const all = useLive(() => sourcesOf(vault.id), [vault.id])
  const last = useLive(getClipTo, [])
  const [what, setWhat] = useState<'page' | 'read'>(a ? 'read' : 'page')
  const [note, setNote] = useState('')
  const [step, setStep] = useState('')
  const [err, setErr] = useState('')
  const [made, setMade] = useState<Clipped & { source: Source }>()
  const [picked, setPicked] = useState('')
  const [how, setHow] = useState<How>()
  const [open, setOpen] = useState<Set<string>>()
  const [rows, setRows] = useState<Record<string, IndexItem[]>>({})
  const [loading, setLoading] = useState('')
  const [q, setQ] = useState('')
  const [found, setFound] = useState<Record<string, IndexItem[]>>({})
  const abort = useRef<AbortController>(null)
  const stamp = all?.map((s) => s.id).join()
  // 旧版本接入的连接器还没记过能怎么写；目录每次打开都在后台更新
  useEffect(() => {
    for (const s of all ?? []) if (s.kind === 'mcp' && !s.offline) void (async () => {
      const t = s.uses ? s : await refreshTools(s)
      if (writable(t)) await buildIndex(t, BROAD)
    })().catch(() => {})
  }, [stamp])
  const list = useMemo(() => (all ?? []).filter(writable), [all])
  const idxs = useLive(async () => Object.fromEntries(await Promise.all(list.map(async (s) => [s.id, await getIndex(s.id)] as const))), [list.map((s) => s.id).join()])
  const tree = useMemo((): Node[] => {
    if (!idxs) return []
    const of = (s: Source) => { const i = idxs[s.id] ?? null; const more = found[s.id]?.filter((x) => !i?.items.some((y) => y.id === x.id)) ?? []; return grow(s, more.length ? { at: 0, spaces: i?.spaces ?? [], items: [...(i?.items ?? []), ...more] } : i, rows) }
    return list.length === 1 ? of(list[0]) : list.map((s) => ({ key: s.id, title: s.name, icon: 'plug', source: s, dest: '', kids: of(s) }))
  }, [idxs, list, rows, found])
  const flat = useMemo(() => { const m = new Map<string, { n: Node; up: Node[] }>(); walk(tree, (n, up) => m.set(n.key, { n, up })); return m }, [tree])
  // 默认停在上次的位置
  const home = list.find((s) => s.id === last) ?? list[0]
  const usual = [home && `${home.id}|${home.dest}`, ...[...flat.values()].filter((x) => x.n.dest && x.n.source.id === home?.id).map((x) => x.n.key)].find((k) => k && flat.has(k)) ?? ''
  const at = flat.get(picked) ?? flat.get(usual)
  const can = at?.n.dest ? ways(at.n.source, at.n.item) : []
  const way = how && can.includes(how) ? how : can[0]
  const shut = open ?? new Set(at ? [...at.up.map((x) => x.key), ...(at.n.item ? [] : [at.n.key])] : [])
  const term = q.trim().toLowerCase()
  const hits = term ? [...flat.values()].filter((x) => x.n.item && x.n.title.toLowerCase().includes(term)).slice(0, 80) : []
  // 目录列不全的服务，直接去搜
  useEffect(() => {
    if (term.length < 2) return
    const t = setTimeout(() => { for (const s of list) if (!s.listTool && s.searchTool) void search(s, term).then((hs) => setFound((f) => ({ ...f, [s.id]: [...(f[s.id] ?? []), ...hs.filter((h) => h.id && !f[s.id]?.some((y) => y.id === h.id)).map((h) => ({ id: h.id, title: h.title || '未命名' }))] }))).catch(() => {}) }, 400)
    return () => clearTimeout(t)
  }, [term, list])
  const toggle = (n: Node) => {
    const next = new Set(shut)
    if (next.has(n.key)) { next.delete(n.key); return setOpen(next) }
    setOpen(next.add(n.key))
    if (n.lazy) {
      setLoading(n.key)
      void rowsOf(n.source, n.item!).then((xs) => setRows((r) => ({ ...r, [`${n.source.id}|${n.item!.id}`]: xs }))).catch((e) => setErr(msg(e))).finally(() => setLoading(''))
    }
  }

  // ---- 图片 ----
  const [pics, setPics] = useState<{ key: string; src: string; name: string; on: boolean; blob?: Blob }[]>([])
  useEffect(() => { void page.pageImages(tabId).then((xs) => setPics((p) => [...p.filter((x) => x.blob), ...xs.map((x, i) => ({ key: x.src, src: x.src, name: x.alt || `图片 ${i + 1}`, on: x.big && i < 6 }))])).catch(() => {}) }, [tabId])
  const [snipping, setSnipping] = useState(false)
  const snip = async () => {
    setSnipping(true); setErr('')
    try {
      const b = await page.snip(tabId)
      if (b) setPics((p) => [{ key: `snip${Date.now()}`, src: URL.createObjectURL(b), name: `截图 ${p.filter((x) => x.blob).length + 1}`, on: true, blob: b }, ...p])
    } catch (e) { setErr(msg(e)) } finally { setSnipping(false) }
  }
  const images = !!at?.n.source.uses?.attach && what === 'page'

  if (!all || !idxs) return null
  if (!list.length) return <div className="clip-none"><Icon n="plug" /><p>还没有可以写入的连接器</p><button className="btn main" onClick={() => openManage()}>去连接</button></div>

  const go = async () => {
    if (!at || !way) return
    const ctl = (abort.current = new AbortController())
    setErr('')
    setStep('正在读取页面')
    try {
      const shots = []
      const lost: string[] = []
      if (images) for (const p of pics.filter((x) => x.on)) {
        ctl.signal.throwIfAborted()
        try { const b = p.blob ?? await page.fetchImage(tabId, p.src); shots.push({ name: `${p.name.replace(/[\\/:*?"<>|]/g, ' ').slice(0, 60)}.${b.type.split('/')[1]?.replace('jpeg', 'jpg').replace('svg+xml', 'svg') ?? 'png'}`, blob: b }) } catch { lost.push(p.name) }
      }
      const t = await chrome.tabs.get(tabId)
      const work = clipPage({
        tabId, source: at.n.source, dest: at.n.dest, item: at.n.item, how: way, note: note.trim(), images: shots,
        info: { host: info.host, title: info.title, url: t.url ?? `https://${info.host}${info.path}` },
        ready: what === 'read' && a ? { title: `分析：${info.title || info.host}`, markdown: asMarkdown(a) } : undefined,
      }, (s) => { if (!ctl.signal.aborted) setStep(s) }, ctl.signal)
      const got = await Promise.race([work, new Promise<never>((_, no) => ctl.signal.addEventListener('abort', () => no(ctl.signal.reason), { once: true }))])
      await setClipTo(at.n.source.id)
      setMade({ ...got, source: at.n.source, note: [got.note, lost.length ? `${lost.length} 张图片取不到` : ''].filter(Boolean).join('；') })
    } catch (e) { if (!ctl.signal.aborted) setErr(msg(e)) } finally { setStep('') }
  }

  if (made) return <Done made={made} again={() => setMade(undefined)} />
  const line = ({ n, up }: { n: Node; up: Node[] }, flatly = false) => {
    const many = !!n.kids?.length || !!n.lazy
    const on = shut.has(n.key)
    return (
      <li key={n.key} role="treeitem" aria-selected={n.key === at?.n.key} aria-expanded={many && !flatly ? on : undefined} style={{ paddingLeft: flatly ? 4 : up.length * 16 }}>
        <button type="button" className="twist" aria-label={`${on ? '合上' : '展开'} ${n.title}`} style={{ visibility: many && !flatly ? 'visible' : 'hidden' }} onClick={() => toggle(n)}>{loading === n.key ? <span className="spin" /> : <Icon n="next" />}</button>
        <button type="button" className="leaf" title={n.title} onClick={() => { if (n.dest) setPicked(n.key); else toggle(n) }} onDoubleClick={() => { if (many) toggle(n) }}>{n.emoji ? <i>{n.emoji}</i> : <Icon n={n.icon} />}<span className="clip">{n.title}</span>{flatly && up.length > 0 && <small className="clip">{up.map((x) => x.title).join(' / ')}</small>}</button>
      </li>
    )
  }
  const lines = (ns: Node[], up: Node[] = []): React.ReactNode[] => ns.flatMap((n) => [line({ n, up }), ...(shut.has(n.key) ? lines(n.kids ?? [], [...up, n]) : [])])
  return (
    <div className="clipper">
      {a && <div className="seg wide" role="group" aria-label="整理什么"><button aria-pressed={what === 'page'} onClick={() => setWhat('page')}>页面内容</button><button aria-pressed={what === 'read'} onClick={() => setWhat('read')}>分析结果</button></div>}
      <div className="tree">
        <label className="tree-find"><Icon n="find" /><input aria-label="搜索位置" placeholder="搜索" value={q} onChange={(e) => setQ(e.target.value)} /></label>
        <ul role="tree" aria-label="位置">{term ? hits.length ? hits.map((x) => line(x, true)) : <li className="dim small">没有找到</li> : lines(tree)}</ul>
        <div className="how seg wide" role="group" aria-label="怎么写">{can.length ? can.map((h) => <button key={h} type="button" aria-pressed={way === h} onClick={() => setHow(h)}>{h === 'child' && at?.n.item ? '新建子页面' : HOW[h]}</button>) : <span className="dim small">这里不能写入</span>}</div>
      </div>
      {images && <div className="pics" aria-label="图片"><button type="button" className="snip" disabled={snipping} onClick={() => void snip()}><Icon n="crop" />截图</button>
        {pics.map((p) => <button key={p.key} type="button" aria-pressed={p.on} aria-label={p.name} title={p.name} onClick={() => setPics((xs) => xs.map((x) => (x.key === p.key ? { ...x, on: !x.on } : x)))}><img src={p.src} alt="" referrerPolicy="no-referrer" /><i><Icon n="check" /></i></button>)}</div>}
      {what === 'page' && <input className="input" aria-label="备注" placeholder="备注" value={note} onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && !step) void go() }} />}
      {step ? <button className="btn big" onClick={() => { abort.current?.abort(); setStep('') }}><span className="spin" /><span className="clip">{step}</span><span className="dim small">停止</span></button>
        : <button className="btn main big" disabled={!way} onClick={() => void go()}><span className="clip">{at && way ? `${way === 'child' ? '新建到' : way === 'row' ? '存进' : '写进'}「${at.n.title}」` : '选一个位置'}</span></button>}
      <p className="clip-err small bad" role="alert" title={err}>{err}</p>
    </div>
  )
}

const DID: Record<How, string> = { child: '已新建', append: '已写入', merge: '已并入', row: '已存进数据库', rowEdit: '已更新' }
function Done({ made, again }: { made: Clipped & { source: Source }; again: () => void }) {
  const [back, setBack] = useState('')
  const undo = async () => { setBack('正在还原'); try { await made.undo!(); setBack('已还原') } catch (e) { setBack(msg(e)) } }
  return (
    <div className="did">
      <span className="did-ok"><Icon n="check" /></span>
      <p className="dim">{back || DID[made.how]}</p>
      <button type="button" className="card" disabled={!made.url} title={made.url ? '打开' : undefined} onClick={() => void chrome.tabs.create({ url: made.url })}>
        <Icon n={/row/.test(made.how) ? 'table' : 'file'} /><span className="grow"><b>{made.title}</b><small className="clip">{[made.source.name, made.path].filter(Boolean).join(' / ')}</small></span>{made.url && <Icon n="out" />}
      </button>
      <p className="did-note dim small">{made.note}</p>
      <div className="row"><button className="btn" onClick={again}>再存一次</button>{made.undo && !back && <button className="btn plain" onClick={() => void undo()}>还原</button>}</div>
    </div>
  )
}

const asMarkdown = (a: Analysis) => [a.summary, ...([['契合点', a.match], ['差距', a.gap], ['建议', a.advice]] as const).flatMap(([t, xs]) => (xs.length ? [`## ${t}`, xs.map((x) => `- ${x}`).join('\n')] : [])), ...(a.draft ? ['## 邮件草稿', `**${a.draft.subject}**`, a.draft.body] : [])].join('\n\n')
