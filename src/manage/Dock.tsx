// 右侧固定的 AI 面板：上面分「文件、提问、改动」三页，下面是输入框。大小不变，内容在里面滚动，不推动资料页。
import { useEffect, useRef, useState } from 'react'
import type { Ask, Change, Doc, Source, Vault } from '../lib/types.ts'
import { deleteDoc, updateDoc, updateVault } from '../lib/db.ts'
import { acceptHeld, addFiles, answerAsks, confirmDocs, moveHeld, refuseHeld, say, textFile } from '../lib/ingest.ts'
import { keyLabel } from '../lib/concepts.ts'
import { accept, blocks, live, reject, type Answer, type Block } from '../lib/review.ts'
import { gather, named } from '../lib/sources.ts'
import { getDraft, setActiveVault, setDraft } from '../lib/store.ts'
import { owner } from '../lib/vault.ts'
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

type Pane = '文件' | '提问' | '改动'
interface Card { id: string; q: string; from: string; options: string[]; multi?: boolean; about?: string; write: boolean; doc?: Doc; ask?: Ask }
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
  const queue = docs.filter((d) => ['staged', 'pending', 'parsing', 'error'].includes(d.status)).sort((a, b) => a.createdAt - b.createdAt)
  const held = docs.flatMap((d): Card[] => {
    const other = d.held?.groups.find((g) => g.type === 'basic')?.fields.name
    return other ? [{ id: `held:${d.id}`, from: d.name, doc: d, write: false, q: `这份文件上的名字是「${other}」，现有资料是「${owner(vault).name}」。怎么处理？`, options: ['是同一个，存进来', `放到「${other}」名下`, '内容不要'] }] : []
  })
  const cards: Card[] = [...held, ...(vault.asks ?? []).map((a): Card => ({ id: a.id, ask: a, q: a.q, from: a.from.name, options: a.fix || a.hold ? a.options : [...a.options, SKIP], multi: a.multi, about: a.about, write: !a.hold }))]
  const changes = live(vault)
  const count: Record<Pane, number> = { 文件: queue.length, 提问: cards.length, 改动: changes.length }

  // 当前这页空了，才换到还有事要做的那一页；正在看的时候只更新数字
  const [pane, setPane] = useState<Pane>(() => (cards.length ? '提问' : changes.length ? '改动' : '文件'))
  const [n1, n2, n3] = [count.文件, count.提问, count.改动]
  useEffect(() => { if (!count[pane]) setPane(n2 ? '提问' : n3 ? '改动' : n1 ? '文件' : pane) }, [n1, n2, n3])

  const files = async (fs: File[]) => {
    if (!fs.length) return
    const { ids, skipped } = await addFiles(vault.id, fs)
    if (ids.length) setPane('文件')
    if (skipped.length) toast({ bad: true, text: skipped.join('；') })
  }
  const look = (t: string) => async (queries: string[]) => {
    if (!sources.length) return null
    act.step('正在连接器中查找')
    const got = await gather(named(sources, t), queries, 1500)
    act.step('正在整理')
    return got
  }
  const told = (r: { made: number; asked: number; reply: string }) => {
    if (r.made) setPane('改动')
    else if (r.asked) setPane('提问')
    return r.made || r.asked ? [r.made ? `改了 ${r.made} 处` : '', r.asked ? `有 ${r.asked} 个问题要问你` : ''].filter(Boolean).join('，') : r.reply || '没有需要更新的内容'
  }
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
        if (ids.length) setPane('文件')
        type('')
        return skipped.join('；')
      }
      const r = await say(vault.id, t, { kind: 'say', name: '你的描述', at: Date.now() }, look(t))
      type('')
      return told(r)
    })
  }

  const filled = cards.filter((c) => { const a = answers[c.id]; return !!a && (a.picks.length > 0 || !!a.text.trim()) })
  const send = () => void act.run('正在处理你的回答', async () => {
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

  const once = staged.length > 0 && staged.every((d) => d.once)
  const reading = docs.filter((d) => started.has(d.id) && (d.status === 'parsing' || (d.status === 'pending' && ready)))
  const status = act.busy || (reading.length ? `正在阅读 ${reading[0].name}${reading.length > 1 ? ` 等 ${reading.length} 份` : ''}` : '')
  return (
    <aside className="dock" aria-label="AI 整理">
      <header><h2>AI 整理</h2><ModelPicker /></header>
      <div className="tabs" role="tablist">{(['文件', '提问', '改动'] as Pane[]).map((p) => <button key={p} role="tab" aria-selected={p === pane} onClick={() => setPane(p)}>{p}<small className={p === '提问' && count[p] ? 'hot' : ''}>{count[p] || ''}</small></button>)}</div>
      <div className="dock-pane" role="tabpanel" key={pane}>
        {pane === '文件' ? <>
          <div className="dock-list">{queue.length ? <Flow items={queue} id={(d) => d.id}>{(d) => <FileRow d={d} ready={ready} on={started.has(d.id)} retry={() => parse(d.id)} />}</Flow> : <p className="none">把文件拖到页面任意位置，可以一次放很多份。每份都能单独写备注、决定留不留原件。扫描件和图片也能读。</p>}</div>
          <footer><span className="grow dim small">{staged.length ? `${staged.length} 份待整理` : ''}</span>{staged.length > 0 && <button className="link small" onClick={() => void Promise.all(staged.map((d) => updateDoc(d.id, (x) => { x.once = !once })))}>{once ? '原件都留着' : '原件都不留'}</button>}</footer>
        </> : pane === '提问' ? <>
          <div className="dock-list">{cards.length ? <Flow items={cards} id={(c) => c.id}>{(c) => <Question c={c} a={answers[c.id] ?? { picks: [], text: '' }} set={(a) => setAnswers((x) => ({ ...x, [c.id]: a }))} />}</Flow> : <p className="none">AI 拿不准，或新内容和现有资料对不上时，会在这里问你，不会自己决定。</p>}</div>
          <footer><span className="grow dim small">{cards.length ? `已答 ${filled.length} / ${cards.length}，可以分几次提交` : ''}</span><button className="btn main" disabled={!filled.length || !!act.busy} onClick={send}>提交回答</button></footer>
        </> : <>
          <div className="dock-list">{changes.length ? <Flow items={blocks(vault)} id={(b) => b.id}>{(b) => <Diff b={b} vault={vault} jump={onJump} />}</Flow> : <p className="none">AI 每次改了资料的哪里，会一条条列在这里，由你接受或拒绝。</p>}</div>
          <footer><span className="grow dim small">{changes.length ? '已先写入，拒绝就还原' : ''}</span>
            <button className="btn" disabled={!changes.length} onClick={async () => { if (await sure({ title: `拒绝全部 ${changes.length} 处改动？`, body: '资料会还原成改动之前的样子。', action: '全部拒绝' })) await decide(vault, changes.map((c) => c.id), false) }}>全部拒绝</button>
            <button className="btn main" disabled={!changes.length} onClick={() => void decide(vault, changes.map((c) => c.id), true)}>全部接受</button></footer>
        </>}
      </div>
      <div className={`composer ${over ? 'over' : ''}`}>
        <p className={`dock-state small ${act.note?.bad && !status ? 'bad' : ''}`} role="status" title={status || act.note?.text}>
          {status ? <><span className="spin" /><span className="clamp">{status}</span></> : act.note ? <><span className="clamp">{act.note.text}</span>{act.note.tidy && <button className="link" onClick={() => onTidy(act.note!.tidy!)}>现在整理</button>}</> : <span className="clamp">{over ? '松手就收下' : staged.length ? '想统一说明的话写在下面，不写也行' : '文件、文字、网址、一句话都可以'}</span>}
        </p>
        <textarea aria-label="添加资料" value={text} disabled={!!act.busy} onChange={(e) => type(e.target.value)} onBlur={later.flush}
          placeholder={staged.length ? '例如：都是 2024 年之后的，只看获奖' : '例如：手机号换成 138…，上个月刚拿了软考证书'}
          onPaste={(e) => { if (e.clipboardData.files.length) { e.preventDefault(); void files([...e.clipboardData.files]) } }}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit() } }} />
        <div className="row"><button className="btn" onClick={() => pick.current?.click()}><Icon n="clip" />选文件</button><span className="grow" /><button className="btn main" disabled={(!text.trim() && !staged.length) || !!act.busy} onClick={submit}>{staged.length ? `整理 ${staged.length} 份` : '交给 AI'}</button></div>
        <input ref={pick} type="file" multiple hidden onChange={(e) => { const fs = [...(e.target.files ?? [])]; e.target.value = ''; void files(fs) }} />
      </div>
    </aside>
  )
}

/** 一份文件，从放进来到读完高度不变 */
function FileRow({ d, ready, on, retry }: { d: Doc; ready: boolean; on: boolean; retry: () => void }) {
  const [v, set] = useState(d.remark ?? '')
  // 先在界面上变，再存
  const [keep, setKeep] = useState(!d.once)
  useEffect(() => setKeep(!d.once), [d.once])
  const later = useLater((x) => void updateDoc(d.id, (y) => { y.remark = x || undefined }).catch(() => {}))
  const broken = d.status === 'error' || (d.status === 'parsing' && !on)
  return (
    <div className="stage">
      <Icon n="file" /><b className="clip" title={d.name}>{d.name}</b><small className="dim">{size(d.size)}</small>
      <button className="icon" title="移走" aria-label={`移走 ${d.name}`} disabled={d.status === 'parsing' && on} onClick={() => void deleteDoc(d.id)}><Icon n="x" /></button>
      {d.status === 'staged' ? <><input aria-label={`${d.name} 的备注`} value={v} placeholder="给 AI 的备注，例如：只看第二页" onChange={(e) => { set(e.target.value); later.set(e.target.value) }} onBlur={later.flush} />
        <label className="check"><input type="checkbox" checked={keep} onChange={(e) => { const once = !e.target.checked; setKeep(!once); void updateDoc(d.id, (x) => { x.once = once }) }} />留原件</label></>
        : broken ? <><span className="bad clip small" title={d.error}>{d.error ?? '上次没有读完'}</span><button className="link small" disabled={!ready} onClick={retry}>重试</button></>
          : <span className="row dim small">{ready ? <><span className="spin" />正在阅读</> : '选好模型后自动开始'}</span>}
    </div>
  )
}

function Question({ c, a, set }: { c: Card; a: Omit<Answer, 'id'>; set: (a: Omit<Answer, 'id'>) => void }) {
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
      <p className="dim small clip">来自 {c.from}</p>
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
function Diff({ b, vault, jump }: { b: Block; vault: Vault; jump: (group: string, key?: string) => void }) {
  const type = vault.groups.find((g) => g.id === b.id)?.type ?? 'other'
  const name = [b.section, b.title].filter(Boolean).join(' / ')
  const all = b.changes.map((c) => c.id)
  return (
    <article className={`diff is-${b.kind}`}>
      <header>{b.kind === 'del' ? <b className="clip">{name}</b> : <button className="link clip" title="在资料里查看" onClick={() => jump(b.id)}>{name}</button>}<small>{WORD[b.kind]}</small></header>
      {b.kind === 'set' ? b.changes.map((c) => {
        const label = keyLabel(type, c.key!, vault.kind)
        return <div key={c.id} className="line2"><button onClick={() => jump(b.id, c.key)} title="在资料里查看"><span className="dim">{label}</span><span>{c.old && <del>{c.old}</del>}{c.now ? <ins>{c.now}</ins> : <em className="dim">清空</em>}</span></button>{b.changes.length > 1 && <Two name={label} yes={() => void decide(vault, [c.id], true)} no={() => void decide(vault, [c.id], false)} />}</div>
      }) : b.fields.map(([k, x]) => <div key={k} className="line2"><button disabled={b.kind === 'del'} onClick={() => jump(b.id)}><span className="dim">{k}</span><span className="lines4">{b.kind === 'del' ? <del>{x}</del> : <ins>{x}</ins>}</span></button></div>)}
      <footer><span className="grow dim small clip">来自 {b.from.name}</span><button className="link danger" onClick={() => void decide(vault, all, false)}>拒绝</button><button className="link" onClick={() => void decide(vault, all, true)}>接受</button></footer>
    </article>
  )
}
