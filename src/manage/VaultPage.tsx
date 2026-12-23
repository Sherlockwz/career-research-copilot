import { useEffect, useRef, useState } from 'react'
import type { Doc, Group, GroupType, Vault } from '../lib/types.ts'
import { canonicalKey, keyLabel, TEMPLATE, TYPE_LABEL } from '../lib/concepts.ts'
import { createVault, deleteDoc, deleteVault, docsOf, listVaults, updateDoc, updateVault } from '../lib/db.ts'
import { acceptHeld, addFiles, addText, moveHeld, parseAll } from '../lib/ingest.ts'
import { DOC_CATEGORIES } from '../lib/match.ts'
import { getActiveVault, getModel, modelReady, setActiveVault } from '../lib/store.ts'
import { groupsOf, groupTitle, uid } from '../lib/vault.ts'
import { Avatar, Icon, msg, useLive } from '../ui/kit.tsx'

const ORDER = Object.keys(TYPE_LABEL) as GroupType[]
/** 本页面正在解析的文件；其余处于 parsing 的是上次中断的 */
const running = new Set<string>()
const parse = async (ids: string[]) => { ids.forEach((i) => running.add(i)); try { await parseAll(ids) } finally { ids.forEach((i) => running.delete(i)) } }

export function VaultPage() {
  const vaults = useLive(listVaults, [])
  const active = useLive(getActiveVault, [])
  const ready = useLive(async () => modelReady(await getModel()), [])
  const [naming, setNaming] = useState(false)
  if (!vaults || active === undefined) return null
  const vault = vaults.find((v) => v.id === active) ?? vaults[0]
  const create = async (name: string) => { await setActiveVault((await createVault(name)).id); setNaming(false) }
  return (
    <>
      <div className="stack">
        <h1>信息库</h1>
        <div className="chips">
          {vaults.map((v) => <button key={v.id} className="chip" aria-pressed={v.id === vault?.id} onClick={() => void setActiveVault(v.id)}><Avatar id={v.id} name={v.name} />{v.name}</button>)}
          {naming || !vaults.length ? (
            <form className="row" onSubmit={(e) => { e.preventDefault(); const n = String(new FormData(e.currentTarget).get('n')).trim(); if (n) void create(n) }}>
              <input className="input" name="n" autoFocus placeholder="给谁用？例如：我、妈妈、公司" aria-label="信息库名称" style={{ width: 230 }} />
              <button className="btn main">创建</button>
              {vaults.length > 0 && <button type="button" className="btn" onClick={() => setNaming(false)}>取消</button>}
            </form>
          ) : <button className="btn" onClick={() => setNaming(true)}><Icon n="plus" />新建</button>}
        </div>
      </div>
      {vault && <Files key={`f${vault.id}`} vault={vault} ready={!!ready} />}
      {vault && <Info key={vault.id} vault={vault} />}
    </>
  )
}

function Files({ vault, ready }: { vault: Vault; ready: boolean }) {
  const docs = useLive(() => docsOf(vault.id), [vault.id]) ?? []
  const pick = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  const [note, setNote] = useState('')
  const [paste, setPaste] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const add = async (files: File[]) => {
    if (!files.length) return
    const { ids, skipped } = await addFiles(vault.id, files)
    setNote(skipped.join('；'))
    await parse(ids)
  }
  const waiting = docs.filter((d) => d.status === 'pending' && !running.has(d.id))
  return (
    <section className="stack">
      <input ref={pick} type="file" multiple hidden onChange={(e) => { void add([...(e.target.files ?? [])]); e.target.value = '' }} />
      <button className={`drop${over ? ' over' : ''}`} onClick={() => pick.current?.click()} onDragOver={(e) => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); void add([...e.dataTransfer.files]) }}>
        <b><Icon n="up" /> 拖入或选择文件</b>
        <span className="muted small">简历、奖状、证书、实习证明、成绩单……支持 PDF、Word、Excel、PPT、图片和文本</span>
        <span className="muted small">内容自动整理进「{vault.name}」，原件保存在本机，填表时可直接作为附件上传</span>
      </button>
      {!ready && <p className="note warn">还没有配置模型，文件会先保存。<a className="link" href="#model">去配置</a>后即可解析。</p>}
      {note && <p className="note">{note}</p>}
      {paste === null ? <button className="link small" style={{ justifySelf: 'start' }} onClick={() => setPaste('')}>没有文件？粘贴一段文字</button> : (
        <div className="stack">
          <textarea className="input" rows={5} autoFocus value={paste} onChange={(e) => setPaste(e.target.value)} placeholder="粘贴简历、自我介绍或任何包含个人信息的文字" aria-label="粘贴文字" />
          <div className="row">
            <button className="btn main" disabled={busy || !ready || !paste.trim()} onClick={async () => {
              setBusy(true)
              try {
                const { added, other } = await addText(vault.id, '粘贴的文字', paste)
                if (other) setNote(`文字里的姓名是「${other}」，与当前信息库不同，没有存入。请先切换或新建信息库。`)
                else { setNote(`已整理 ${added} 条信息`); setPaste(null) }
              } catch (e) { setNote(msg(e)) } finally { setBusy(false) }
            }}>{busy ? <><span className="spin" />正在整理</> : '整理进信息库'}</button>
            <button className="btn" onClick={() => setPaste(null)}>取消</button>
          </div>
        </div>
      )}
      {ready && waiting.length > 0 && <div className="note row between"><span>{waiting.length} 份文件还没解析</span><button className="btn sm" onClick={() => void parse(waiting.map((d) => d.id))}>全部解析</button></div>}
      {docs.length > 0 && <div className="card">{docs.map((d) => <DocRow key={d.id} d={d} ready={ready} />)}</div>}
    </section>
  )
}

const size = (n: number) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`)

function DocRow({ d, ready }: { d: Doc; ready: boolean }) {
  const parsing = d.status === 'parsing' && running.has(d.id)
  const broken = d.status === 'error' || (d.status === 'parsing' && !parsing)
  const other = d.held?.groups.find((g) => g.type === 'basic')?.fields.name
  const view = () => { const u = URL.createObjectURL(d.blob); const a = document.createElement('a'); a.href = u; if (/^(application\/pdf|image\/(?!svg)|text\/plain)/.test(d.mime)) a.target = '_blank'; else a.download = d.name; a.click(); setTimeout(() => URL.revokeObjectURL(u), 60_000) }
  return (
    <div className="doc">
      <div className="row">
        <Icon n="file" />
        <button className="grow" style={{ textAlign: 'left' }} onClick={view} title="打开原件"><span className="clip" style={{ display: 'block', fontWeight: 500 }}>{d.title || d.name}</span><span className="faint small clip" style={{ display: 'block' }}>{d.title ? `${d.name}，` : ''}{size(d.size)}</span></button>
        {parsing && <span className="row small muted"><span className="spin" />正在解析</span>}
        <select className="input" style={{ width: 112 }} value={d.category} aria-label="文件类别" title="填表时按类别匹配上传框" onChange={(e) => void updateDoc(d.id, (x) => { x.category = e.target.value })}>{DOC_CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select>
        {broken && ready && <button className="btn sm" onClick={() => void parse([d.id])}>重试</button>}
        <button className="icon" aria-label={`删除 ${d.name}`} title="删除文件（已整理的信息会保留）" onClick={() => { if (confirm(`删除「${d.name}」？已整理进信息库的内容会保留。`)) void deleteDoc(d.id) }}><Icon n="trash" /></button>
      </div>
      {d.error && !parsing && <p className={`note ${broken ? 'bad' : ''}`}>{d.error}</p>}
      {d.held && other && (
        <div className="note warn row wrap between"><span>文件上的姓名是「{other}」，与这个信息库不同，内容暂未存入。</span>
          <span className="row"><button className="btn sm" onClick={async () => { const v = await moveHeld(d.id); if (v) await setActiveVault(v.id) }}>放到「{other}」的信息库</button><button className="btn sm" onClick={() => void acceptHeld(d.id)}>是同一人，存入</button></span>
        </div>
      )}
      {d.conflicts?.map((c) => (
        <div key={c.key} className="note warn row wrap between"><span>{keyLabel('basic', c.key)}不一致：库中为「{c.current}」，文件中为「{c.incoming}」</span>
          <span className="row">
            <button className="btn sm" onClick={async () => { await updateVault(d.vaultId, (v) => { const g = v.groups.find((x) => x.type === 'basic'); if (g) g.fields[c.key] = c.incoming }); await clear(d.id, c.key) }}>改用文件中的</button>
            <button className="btn sm" onClick={() => void clear(d.id, c.key)}>保持不变</button>
          </span>
        </div>
      ))}
    </div>
  )
}
const clear = (id: string, key: string) => updateDoc(id, (x) => { x.conflicts = x.conflicts?.filter((c) => c.key !== key); if (!x.conflicts?.length) x.conflicts = undefined })

function Info({ vault }: { vault: Vault }) {
  const types = ORDER.filter((t) => t === 'basic' || vault.groups.some((g) => g.type === t))
  const addGroup = (type: GroupType) => updateVault(vault.id, (v) => { v.groups.push({ id: uid(), type, fields: Object.fromEntries(TEMPLATE[type].map((k) => [k, ''])), source: '手动填写' }) })
  return (
    <section className="stack" style={{ gap: 20 }}>
      {types.map((t) => (
        <div key={t} className="stack" style={{ gap: 9 }}>
          <div className="row between"><h2>{TYPE_LABEL[t]}</h2>{t !== 'basic' && t !== 'skill' && <button className="link small" onClick={() => void addGroup(t)}>再加一条</button>}</div>
          {(t === 'basic' ? vault.groups.filter((g) => g.type === 'basic') : groupsOf(vault, t)).map((g) => <GroupCard key={g.id} vault={vault} g={g} />)}
        </div>
      ))}
      <div className="row between wrap">
        <select className="input" style={{ width: 170 }} value="" aria-label="添加其他类别" onChange={(e) => void addGroup(e.target.value as GroupType)}>
          <option value="" disabled>添加其他类别</option>
          {ORDER.filter((t) => !types.includes(t)).map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
        </select>
        <span className="row">
          <button className="link small" onClick={() => { const n = prompt('信息库名称', vault.name)?.trim(); if (n) void updateVault(vault.id, (v) => { v.name = n }) }}>重命名</button>
          <button className="link bad small" onClick={() => { if (confirm(`删除「${vault.name}」和其中保存的所有文件？此操作不能撤销。`)) void deleteVault(vault.id) }}>删除这个信息库</button>
        </span>
      </div>
    </section>
  )
}

const WIDE = new Set(['description', 'summary', 'answer', 'question', 'courses', 'items', 'address', 'hobbies'])

function GroupCard({ vault, g }: { vault: Vault; g: Group }) {
  const set = (fn: (x: Group) => void) => updateVault(vault.id, (v) => { const x = v.groups.find((y) => y.id === g.id); if (x) fn(x) })
  const basic = g.type === 'basic'
  const keys = [...new Set([...(basic ? TEMPLATE.basic : []), ...Object.keys(g.fields)])]
  const rest = TEMPLATE[g.type].filter((k) => !keys.includes(k))
  return (
    <article className="card group">
      {!basic && (
        <header><b className="grow clip">{groupTitle(g)}</b>{g.source && <span className="faint small clip" style={{ maxWidth: 200 }}>来自 {g.source}</span>}
          <button className="icon" aria-label={`删除 ${groupTitle(g)}`} onClick={() => { if (confirm(`删除「${groupTitle(g)}」？`)) void updateVault(vault.id, (v) => { v.groups = v.groups.filter((x) => x.id !== g.id) }) }}><Icon n="trash" /></button>
        </header>
      )}
      <div className="kv">
        {keys.map((k) => <Value key={k} label={keyLabel(g.type, k)} wide={WIDE.has(k) || (g.fields[k] ?? '').length > 60} value={g.fields[k] ?? ''} save={(x) => set((y) => { if (x) y.fields[k] = x; else if (basic && !TEMPLATE.basic.includes(k)) delete y.fields[k]; else y.fields[k] = '' })} />)}
      </div>
      <button className="link small" style={{ marginTop: 11 }} onClick={() => {
        const n = prompt(`字段名称${rest.length ? `，例如：${rest.map((k) => keyLabel(g.type, k)).join('、')}` : ''}`)?.trim()
        if (n) void set((x) => { x.fields[canonicalKey(g.type, n)] ??= '' })
      }}>添加字段</button>
    </article>
  )
}

function Value({ label, value, wide, save }: { label: string; value: string; wide: boolean; save: (v: string) => Promise<unknown> }) {
  const [v, set] = useState(value)
  const dirty = useRef(false)
  useEffect(() => { if (!dirty.current) set(value) }, [value])
  const commit = () => { if (dirty.current) { dirty.current = false; if (v.trim() !== value) void save(v.trim()) } }
  const p = { className: 'input', value: v, onBlur: commit, onChange: (e: { target: { value: string } }) => { dirty.current = true; set(e.target.value) } }
  return <label className={wide ? 'wide' : ''}><span>{label}</span>{wide ? <textarea rows={2} {...p} /> : <input {...p} />}</label>
}
