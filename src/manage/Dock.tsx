// 右侧固定的 AI 面板。中间一张卡片对应一个来源（一份文件、一句话、一个连接器），从读取、提问到改动都在同一张卡片里走完；底部是输入框，位置不变。
import { useEffect, useRef, useState } from 'react'
import type { Ask, Change, Doc, From, Source, Vault } from '../lib/types.ts'
import { deleteDoc, updateDoc, updateVault } from '../lib/db.ts'
import { acceptHeld, addFiles, answerAsks, confirmDocs, moveHeld, refuseHeld, say, textFile } from '../lib/ingest.ts'
import { accept, blocks, live, reject, type Answer, type Block } from '../lib/review.ts'
import { gather, named } from '../lib/sources.ts'
import { getDraft, setActiveVault, setDraft } from '../lib/store.ts'
import { fieldName, owner } from '../lib/vault.ts'
import { Flow, Icon, sure, toast, useLater } from '../ui/kit.tsx'
import { ModelPicker } from '../ui/ModelPicker.tsx'
import type { Act } from './Dossier.tsx'

export const size = (n: number) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`)

/** 接受或拒绝，之后几秒内可以撤销 */
export async function decide(vault: Vault, ids: string[], ok: boolean) {
  const old = structuredClone({ groups: vault.groups, changes: vault.changes })
  const after = await updateVault(vault.id, (v) => (ok ? accept : reject)(v, ids))
  toast({
    text: `已${ok ? '接受' : '拒绝'} ${ids.length} 处改动${ok ? '' : '，内容已还原'}`,
    action: { label: '撤销', run: () => updateVault(vault.id, (v) => { if (v.updatedAt === after.updatedAt) Object.assign(v, old); else toast({ bad: true, text: '资料后来又改过，不能撤销了' }) }) },
  })
}

interface Q { id: string; q: string; from: string; options: string[]; multi?: boolean; about?: string; write: boolean; doc?: Doc; ask?: Ask }
const SKIP = '跳过这个问题'
/** 本页面已经开始解析的文件由上层跟踪，其余处于 parsing 的是上次中断的 */
interface Props { vault: Vault; docs: Doc[]; sources: Source[]; ready: boolean; act: Act; started: Set<string>; parse: (id: string) => void; onTidy: (id: string) => void; onJump: (group: string, key?: string) => void; connect: (address: string, token: string) => Promise<void> }

export function Dock({ vault, docs, sources, ready, act, started, parse, onTidy, onJump, connect }: Props) {
  const [text, setText] = useState('')
  const [over, setOver] = useState(false)
  const [answers, setAnswers] = useState<Record<string, Omit<Answer, 'id'>>>({})
  const pick = useRef<HTMLInputElement>(null)
  const later = useLater((x) => void setDraft(vault.id, x))
  useEffect(() => { void getDraft(vault.id).then((x) => x && setText((t) => t || x)) }, [vault.id])
  const type = (x: string) => { setText(x); later.set(x) }

  const staged = docs.filter((d) => d.status === 'staged').sort((a, b) => a.createdAt - b.createdAt)
  const changes = live(vault)
  const cards = trays(vault, docs)
  const feed = useRef<HTMLDivElement>(null)
  // 新来的卡片在最下面，挨着输入框
  const last = cards.at(-1)?.id
  const had = useRef(last)
  useEffect(() => { if (last && last !== had.current) setTimeout(() => feed.current?.scrollTo({ top: feed.current.scrollHeight, behavior: 'smooth' }), 240); had.current = last }, [last])
  const files = async (fs: File[]) => {
    if (!fs.length) return
    const { skipped } = await addFiles(vault.id, fs)
    if (skipped.length) toast({ bad: true, text: skipped.join('；') })
  }
  const look = (t: string) => async (queries: string[]) => {
    if (!sources.length) return null
    act.step('正在连接器中查找')
    const got = await gather(named(sources, t), queries, 1500)
    act.step('正在整理')
    return got
  }
  const told = (r: { made: number; asked: number; reply: string }) => (r.made || r.asked ? '' : r.reply || '没有需要更新的内容')
  const submit = () => {
    const t = text.trim()
    if ((!t && !staged.length) || act.busy) return
    // 有待处理的文件时，框里的话就是对这批文件的说明
    if (staged.length) return void act.run('正在整理', async () => { await confirmDocs(staged.map((d) => d.id), t); type(''); return '' })
    const link = t.match(/^((?:https?:\/\/)?[\w-]+(?:\.[\w-]+)+(?::\d+)?(?:[/?#]\S*)?|https?:\/\/\S+)(?:\s+(\S{8,}))?$/)
    if (link) return void connect(link[1], link[2] ?? '').then(() => type(''), () => {})
    if (!ready) return act.tell('先在上面选一个模型', true)
    void act.run('正在整理', async () => {
      if (t.length > 400) {
        const { ids, skipped } = await addFiles(vault.id, [textFile(t)])
        await confirmDocs(ids)
        type('')
        return skipped.join('；')
      }
      const r = await say(vault.id, t, { kind: 'say', name: '你的描述', at: Date.now() }, look(t))
      type('')
      return told(r)
    })
  }

  const answered = (c: Q) => { const a = answers[c.id]; return !!a && (a.picks.length > 0 || !!a.text.trim()) }
  const send = (filled: Q[]) => void act.run('正在处理你的回答', async () => {
    const asks: Answer[] = []
    for (const c of filled) {
      const a = answers[c.id]
      if (c.doc) {
        if (a.picks[0] === 0) await acceptHeld(c.doc.id)
        else if (a.picks[0] === 1) { const v = await moveHeld(c.doc.id); if (v) toast({ text: `已放到「${v.name}」名下`, action: { label: '去看看', run: () => setActiveVault(v.id) } }) }
        else await refuseHeld(c.doc.id)
      } else if (!c.ask!.fix && !c.ask!.hold && a.picks.some((i) => c.options[i] === SKIP)) await updateVault(vault.id, (v) => { v.asks = v.asks?.filter((x) => x.id !== c.id) })
      else asks.push({ id: c.id, ...a })
    }
    const open = asks.some((a) => { const q = vault.asks?.find((x) => x.id === a.id); return q && !q.fix && !q.hold })
    if (open && !ready) throw new Error('先在上面选一个模型，回答要交给它更新资料')
    const r = asks.length ? await answerAsks(vault.id, asks, look('')) : null
    setAnswers((x) => Object.fromEntries(Object.entries(x).filter(([id]) => !filled.some((c) => c.id === id))))
    return r && (r.made || r.asked || r.reply) ? told(r) : `已处理 ${filled.length} 个回答`
  })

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
  const status = act.busy || (reading.length > 1 ? `正在阅读 ${reading.length} 份文件` : reading.length ? `正在阅读 ${reading[0].name}` : '')
  return (
    <aside className="dock" aria-label="AI 整理">
      <header><h2>AI 整理</h2><ModelPicker /></header>
      <div className={`feed ${over ? 'over' : ''} ${cards.length ? '' : 'empty'}`} ref={feed}>
        {!cards.length && <button className="dropin" onClick={() => pick.current?.click()}><Icon n="file" /><b>{over ? '松手就收下' : '拖入或选择文件'}</b></button>}
        <Flow items={cards} id={(t) => t.id}>{(t) => {
          const doc = t.doc && QUEUED.includes(t.doc.status) ? t.doc : undefined
          const ids = t.blocks.flatMap((b) => b.changes.map((c) => c.id))
          const filled = t.asks.filter(answered)
          return (
            <article className="tray" aria-label={t.name}>
              <header><Icon n={t.icon} /><b className="clip" title={t.name}>{t.name}</b><small className="dim">{doc ? size(doc.size) : ''}</small>
                {doc && <button className="icon" title="移走" aria-label={`移走 ${doc.name}`} disabled={doc.status === 'parsing' && started.has(doc.id)} onClick={() => void deleteDoc(doc.id)}><Icon n="x" /></button>}</header>
              {doc && <FileState d={doc} ready={ready} on={started.has(doc.id)} retry={() => parse(doc.id)} />}
              {t.asks.map((c) => <Question key={c.id} c={c} a={answers[c.id] ?? { picks: [], text: '' }} set={(a) => setAnswers((x) => ({ ...x, [c.id]: a }))} />)}
              {t.asks.length > 0 && <footer><span className="grow dim small">{t.asks.length > 1 ? `${filled.length} / ${t.asks.length}` : ''}</span><button className="btn main slim" disabled={!filled.length || !!act.busy} onClick={() => send(filled)}>提交回答</button></footer>}
              {t.blocks.map((b) => <Diff key={b.id} b={b} vault={vault} jump={onJump} />)}
              {t.blocks.length > 1 && <footer><span className="grow dim small">{ids.length} 处改动</span><button className="link danger" onClick={() => void decide(vault, ids, false)}>拒绝</button><button className="link" onClick={() => void decide(vault, ids, true)}>接受</button></footer>}
            </article>
          )
        }}</Flow>
      </div>
      <div className="dock-bar">
        <p className={`small ${act.note?.bad && !status ? 'bad' : 'dim'}`} role="status" title={status || act.note?.text}>
          {status ? <><span className="spin" /><span className="clamp">{status}</span></> : act.note && <><span className="clamp">{act.note.text}</span>{act.note.tidy && <button className="link" onClick={() => onTidy(act.note!.tidy!)}>现在整理</button>}</>}
        </p>
        {changes.length > 0 && <><button className="btn slim" aria-label="全部拒绝" onClick={async () => { if (await sure({ title: `拒绝全部 ${changes.length} 处改动？`, body: '资料会还原成改动之前的样子。', action: '全部拒绝' })) await decide(vault, changes.map((c) => c.id), false) }}>全部拒绝</button>
          <button className="btn main slim" aria-label="全部接受" onClick={() => void decide(vault, changes.map((c) => c.id), true)}>全部接受 {changes.length}</button></>}
      </div>
      <div className={`write ${over ? 'over' : ''}`}>
        <textarea aria-label="添加资料" value={text} disabled={!!act.busy} onChange={(e) => type(e.target.value)} onBlur={later.flush}
          placeholder={staged.length ? '补充说明' : '说点什么，或拖入文件'}
          onPaste={(e) => { if (e.clipboardData.files.length) { e.preventDefault(); void files([...e.clipboardData.files]) } }}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit() } }} />
        <div className="row"><button className="icon" title="选文件" aria-label="选文件" onClick={() => pick.current?.click()}><Icon n="clip" /></button><span className="grow" /><button className="btn main slim" disabled={(!text.trim() && !staged.length) || !!act.busy} onClick={submit}>{staged.length ? `整理 ${staged.length} 份` : '整理'}</button></div>
        <input ref={pick} type="file" multiple hidden onChange={(e) => { const fs = [...(e.target.files ?? [])]; e.target.value = ''; void files(fs) }} />
      </div>
    </aside>
  )
}

const QUEUED: Doc['status'][] = ['staged', 'pending', 'parsing', 'error']
/** 一张卡片：同一个来源的文件、问题和改动 */
interface Tray { id: string; name: string; icon: string; at: number; doc?: Doc; asks: Q[]; blocks: Block[] }
function trays(vault: Vault, docs: Doc[]): Tray[] {
  const by = new Map<string, Tray>()
  const at = (f: From): Tray => {
    const id = f.kind === 'say' ? `say:${f.at}` : `${f.kind}:${f.id ?? f.name}`
    const t = by.get(id) ?? { id, name: f.name, icon: f.kind === 'doc' ? 'file' : f.kind === 'conn' ? 'plug' : f.kind === 'page' ? 'globe' : 'user', at: f.at, asks: [], blocks: [] }
    by.set(id, t)
    return t
  }
  for (const d of docs) {
    const other = d.held?.groups.find((g) => g.type === 'basic')?.fields.name
    if (!QUEUED.includes(d.status) && !other) continue
    const t = at({ kind: 'doc', id: d.id, name: d.name, at: d.createdAt })
    t.doc = d
    if (other) t.asks.push({ id: `held:${d.id}`, from: d.name, doc: d, write: false, q: `文件上的名字是「${other}」，现有资料是「${owner(vault).name}」。怎么处理？`, options: ['是同一个，存进来', `放到「${other}」名下`, '内容不要'] })
  }
  for (const a of vault.asks ?? []) at(a.from).asks.push({ id: a.id, ask: a, q: a.q, from: a.from.name, options: a.fix || a.hold ? a.options : [...a.options, SKIP], multi: a.multi, about: a.about, write: !a.hold })
  for (const b of blocks(vault)) at(b.from).blocks.push(b)
  return [...by.values()].sort((a, b) => a.at - b.at)
}

/** 文件还没读完时的那一行，从放进来到读完高度不变 */
function FileState({ d, ready, on, retry }: { d: Doc; ready: boolean; on: boolean; retry: () => void }) {
  const [v, set] = useState(d.remark ?? '')
  // 先在界面上变，再存
  const [keep, setKeep] = useState(!d.once)
  useEffect(() => setKeep(!d.once), [d.once])
  const later = useLater((x) => void updateDoc(d.id, (y) => { y.remark = x || undefined }).catch(() => {}))
  const broken = d.status === 'error' || (d.status === 'parsing' && !on)
  return (
    <div className="stage">
      {d.status === 'staged' ? <><input aria-label={`${d.name} 的备注`} value={v} placeholder="备注" onChange={(e) => { set(e.target.value); later.set(e.target.value) }} onBlur={later.flush} />
        <label className="check"><input type="checkbox" checked={keep} onChange={(e) => { const once = !e.target.checked; setKeep(!once); void updateDoc(d.id, (x) => { x.once = once }) }} />留原件</label></>
        : broken ? <><span className="bad clip small grow" title={d.error}>{d.error ?? '上次没有读完'}</span><button className="link small" disabled={!ready} onClick={retry}>重试</button></>
          : <span className="row dim small">{ready ? <><span className="spin" />正在阅读</> : '选好模型后自动开始'}</span>}
    </div>
  )
}

function Question({ c, a, set }: { c: Q; a: Omit<Answer, 'id'>; set: (a: Omit<Answer, 'id'>) => void }) {
  const toggle = (i: number) => {
    const skip = c.options[i] === SKIP
    if (!c.multi || skip) return set({ picks: [i], text: skip ? '' : a.text })
    set({ ...a, picks: a.picks.includes(i) ? a.picks.filter((x) => x !== i) : [...a.picks.filter((x) => c.options[x] !== SKIP), i] })
  }
  return (
    <fieldset className="ask">
      <legend>{c.q}</legend>
      {c.about && <blockquote className="small">{c.about}</blockquote>}
      {c.options.map((o, i) => <label key={i}><input type={c.multi ? 'checkbox' : 'radio'} name={c.id} checked={a.picks.includes(i)} onChange={() => toggle(i)} /><span>{o}</span></label>)}
      {c.write && <input className="own" aria-label={`${c.q} 自己写`} placeholder="或者自己写" value={a.text} onChange={(e) => set({ picks: c.multi ? a.picks.filter((i) => c.options[i] !== SKIP) : [], text: e.target.value })} />}
    </fieldset>
  )
}

const Two = ({ name, yes, no }: { name: string; yes: () => void; no: () => void }) => (
  <span className="two"><button className="icon yes" title="接受" aria-label={`接受 ${name}`} onClick={yes}><Icon n="check" /></button><button className="icon danger" title="拒绝，还原" aria-label={`拒绝 ${name}`} onClick={no}><Icon n="x" /></button></span>
)
/** 资料页里的标记，和面板里的操作一致 */
export const Mark = ({ vault, changes, name }: { vault: Vault; changes: Change[]; name: string }) =>
  <Two name={name} yes={() => void decide(vault, changes.map((c) => c.id), true)} no={() => void decide(vault, changes.map((c) => c.id), false)} />

const WORD = { add: '新增', set: '修改', del: '删除' }
/** 一条资料的改动：名称能点过去看，下面一行一项 */
function Diff({ b, vault, jump }: { b: Block; vault: Vault; jump: (group: string, key?: string) => void }) {
  const type = vault.groups.find((g) => g.id === b.id)?.type ?? 'other'
  const name = [b.section, b.title].filter(Boolean).join(' / ')
  const all = b.changes.map((c) => c.id)
  // 整条新增或删除的，标题里有的不重复，其余连成一段；点名称看全部
  const rest = b.fields.map(([, x]) => x.replace(/\s*\n\s*/g, '；')).filter((x) => !b.title.includes(x)).join('，')
  return (
    <section className={`diff is-${b.kind}`} aria-label={name}>
      <header><small>{WORD[b.kind]}</small>{b.kind === 'del' ? <b className="clip grow">{name}</b> : <button className="link clip grow" title="在资料里查看" onClick={() => jump(b.id)}>{name}</button>}<Two name={name} yes={() => void decide(vault, all, true)} no={() => void decide(vault, all, false)} /></header>
      {b.kind === 'set' ? b.changes.map((c) => {
        const label = fieldName({ type }, c.key!, c.now ?? c.old ?? '', vault.kind)
        return <div key={c.id} className="line2"><button onClick={() => jump(b.id, c.key)} title="在资料里查看"><span className="dim">{label}</span><span>{c.old && <del>{c.old}</del>}{c.now ? <ins>{c.now}</ins> : <em className="dim">清空</em>}</span></button>{b.changes.length > 1 && <Two name={label} yes={() => void decide(vault, [c.id], true)} no={() => void decide(vault, [c.id], false)} />}</div>
      }) : rest && <p className={`lines3 ${b.kind === 'del' ? 'dim' : ''}`} title={b.fields.map(([k, x]) => `${k}：${x}`).join('\n')}>{rest}</p>}
    </section>
  )
}
