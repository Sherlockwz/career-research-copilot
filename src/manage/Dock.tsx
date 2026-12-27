// 右侧固定的 AI 面板，一来一回像对话：你给文件或说一句，下面接着是它的进度、提问和改动。每件事各自进行、各自能停，输入框一直可用。
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Ask, Change, Doc, From, Source, Vault } from '../lib/types.ts'
import { calledBy, deleteDoc, listVaults, updateDoc, updateVault } from '../lib/db.ts'
import { acceptHeld, addFiles, answerAsks, confirmDocs, moveHeld, refuseHeld, say, textFile } from '../lib/ingest.ts'
import { dropJob, jobs, onJobs, startJob, type Hand, type Job } from '../lib/jobs.ts'
import { accept, blocks, live, reject, type Answer, type Block } from '../lib/review.ts'
import { isAsking } from '../lib/shelf.ts'
import { view } from '../ui/cite.ts'
import { gather, named } from '../lib/sources.ts'
import { getDraft, setActiveVault, setDraft } from '../lib/store.ts'
import { fileName } from '../lib/match.ts'
import { fieldName, owner, whose } from '../lib/vault.ts'
import { Flow, Icon, msg, sure, toast, useLater, useLive } from '../ui/kit.tsx'
import { ModelPicker } from '../ui/ModelPicker.tsx'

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
/** 按选项直接处理，不用模型 */
const local = (a: Ask) => !!(a.read || a.fix || a.hold || a.join || a.move || a.name)
export const useJobs = () => useSyncExternalStore(onJobs, jobs)
interface Props { vault: Vault; docs: Doc[]; sources: Source[]; ready: boolean; parse: (d: Doc) => void; onTidy: (id: string) => void; onJump: (group: string, key?: string) => void; link: (address: string, token: string, note: string) => Promise<boolean> }

export function Dock({ vault, docs, sources, ready, parse, onTidy, onJump, link }: Props) {
  const [text, setText] = useState('')
  const [over, setOver] = useState(false)
  const [answers, setAnswers] = useState<Record<string, Omit<Answer, 'id'>>>({})
  const pick = useRef<HTMLInputElement>(null)
  const later = useLater((x) => void setDraft(vault.id, x))
  useEffect(() => { void getDraft(vault.id).then((x) => x && setText((t) => t || x)) }, [vault.id])
  const type = (x: string) => { setText(x); later.set(x) }

  const work = useJobs()
  const vaults = useLive(listVaults, []) ?? []
  const staged = docs.filter((d) => d.status === 'staged' && !work.some((j) => j.id === `doc:${d.id}` && !j.end)).sort((a, b) => a.createdAt - b.createdAt)
  const changes = live(vault)
  const turns = turnsOf(vault, docs, work, vaults)
  const feed = useRef<HTMLDivElement>(null)
  // 新来的在最下面，挨着输入框
  const last = turns.at(-1)?.id
  const had = useRef(last)
  // 提问都答完、改动都处理完的，这一段整个消失，不留一句话在那里
  const open = useRef(new Set<string>())
  useEffect(() => {
    for (const t of turns) {
      if (t.asks.length || t.blocks.length) open.current.add(t.id)
      else if (t.job && !t.job.end) open.current.delete(t.id)
      else if (open.current.has(t.id) && t.job?.end && !t.job.end.bad && !t.job.end.tidy) dropJob(t.id)
    }
  })
  useEffect(() => { if (last && last !== had.current) setTimeout(() => feed.current?.scrollTo({ top: feed.current.scrollHeight, behavior: 'smooth' }), 240); had.current = last }, [last])
  // 最后一条的回答出来了，也滚到看得见的地方
  const said = turns.at(-1)?.job?.end?.answer
  useEffect(() => { if (said) setTimeout(() => feed.current?.scrollTo({ top: feed.current.scrollHeight, behavior: 'smooth' }), 240) }, [said])
  const files = async (fs: File[]) => {
    if (!fs.length) return
    try {
      const { skipped } = await addFiles(vault.id, fs)
      if (skipped.length) toast({ bad: true, text: skipped.join('；') })
    } catch (e) { toast({ bad: true, text: `没有收下文件：${msg(e)}` }) }
  }
  const look = (t: string, h: Hand) => async (queries: string[]) => {
    if (!sources.length) return null
    h.step('正在连接器中查找')
    const got = await gather(named(sources, t), queries, 1500)
    h.step('正在整理')
    return got
  }
  const told = (r: Awaited<ReturnType<typeof say>>) => (r.answer ? { text: r.reply, answer: r.answer } : r.reply) || (r.made || r.asked ? '' : '没有需要更新的内容')
  // 说出去的话立刻变成一条，输入框马上空出来；没做成就把话还给输入框
  const submit = () => {
    const t = text.trim()
    if (!t && !staged.length) return
    const back = (ok: boolean) => { if (!ok) setText((x) => { if (x) return x; later.set(t); return t }) }
    if (staged.length) { type(''); return void confirmDocs(staged.map((d) => d.id), t).catch((e) => { back(false); toast({ bad: true, text: msg(e) }) }) }
    const url = t.match(/^((?:https?:\/\/)?[\w-]+(?:\.[\w-]+)+(?::\d+)?(?:[/?#]\S*)?|https?:\/\/\S+)(?:\s+([\s\S]+))?$/)
    // 网址后面跟着一串密钥的是访问令牌，跟着话的是备注
    const more = url?.[2]?.trim() ?? ''
    const key = /^[\w.~+/=-]{16,}$/.test(more)
    if (url && (!more || key || /^https?:/i.test(t))) { type(''); return void link(url[1], key ? more : '', key ? '' : more).then(back) }
    if (!ready) return toast({ bad: true, text: '先选一个模型' })
    type('')
    if (t.length > 400) return void (async () => {
      const { ids, skipped } = await addFiles(vault.id, [textFile(t)])
      await confirmDocs(ids)
      if (skipped.length) toast(skipped.join('；'))
    })()
    const at = Date.now()
    // 接着问的时候，知道前面在说什么
    const past = work.filter((j) => j.vaultId === vault.id && j.end?.answer).slice(-3).map((j) => `问：${j.name}\n答：${j.end!.text.slice(0, 400)}`).join('\n')
    // 改资料要一句一句来，后一句能看到前一句的结果
    void startJob({ id: `say:${at}`, vaultId: vault.id, name: t, icon: 'user', ...(isAsking(t) ? { lane: `ask:${vault.id}`, size: 2, step: '正在查资料' } : { lane: `edit:${vault.id}`, step: '正在整理' }) }, async (h) => told(await say(vault.id, t, { kind: 'say', name: t.slice(0, 60), at }, look(t, h), t, h, false, past))).then(back)
  }

  const answered = (c: Q) => { const a = answers[c.id]; return !!a && (a.picks.length > 0 || !!a.text.trim()) }
  const send = (t: Turn, filled: Q[]) => void startJob({ id: t.id, vaultId: vault.id, name: t.name, icon: t.icon, reply: true, lane: `edit:${vault.id}`, step: '正在处理回答' }, async (h) => {
    const asks: Answer[] = []
    for (const c of filled) {
      const a = answers[c.id]
      if (c.doc) {
        if (a.picks[0] === 0) await acceptHeld(c.doc.id)
        else if (a.picks[0] === 1) { const v = await moveHeld(c.doc.id); if (v) toast({ text: `已放到「${v.name}」名下`, action: { label: '去看看', run: () => setActiveVault(v.id) } }) }
        else await refuseHeld(c.doc.id)
      } else if (!local(c.ask!) && a.picks.some((i) => c.options[i] === SKIP)) await updateVault(vault.id, (v) => { v.asks = v.asks?.filter((x) => x.id !== c.id) })
      else asks.push({ id: c.id, ...a })
    }
    const open = asks.some((a) => { const q = vault.asks?.find((x) => x.id === a.id); return q && (!local(q) || q.read || (q.move && !a.picks.length)) })
    if (open && !ready) throw new Error('先选一个模型，回答要交给它更新资料')
    const r = asks.length ? await answerAsks(vault.id, asks, look('', h), h) : null
    setAnswers((x) => Object.fromEntries(Object.entries(x).filter(([id]) => !filled.some((c) => c.id === id))))
    if (r?.reply) toast(r.reply)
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

  return (
    <aside className="dock" aria-label="AI 助手">
      <header><h2>AI 助手</h2>
        {changes.length > 0 && <div className="row"><button className="btn slim plain" aria-label="全部拒绝" onClick={async () => { if (await sure({ title: `拒绝全部 ${changes.length} 处改动？`, body: '资料会还原成改动之前的样子。', action: '全部拒绝' })) await decide(vault, changes.map((c) => c.id), false) }}>全部拒绝</button>
          <button className="btn main slim" aria-label="全部接受" onClick={() => void decide(vault, changes.map((c) => c.id), true)}>全部接受 {changes.length}</button></div>}
      </header>
      <div className={`feed ${over ? 'over' : ''}`} ref={feed}>
        {!turns.length && <button className="dropin" onClick={() => pick.current?.click()}><span><Icon n="file" /></span><b>{over ? '松手就收下' : '拖入或选择文件'}</b></button>}
        <Flow items={turns} id={(t) => t.id}>{(t) => {
          const { job } = t
          const busy = !!job && !job.end
          const ids = t.blocks.flatMap((b) => b.changes.map((c) => c.id))
          const filled = t.asks.filter(answered)
          return (
            <article className="turn" aria-label={t.name}>
              {t.doc?.status === 'staged' && !busy ? <Staged d={t.doc} /> : <>
                <p className={`mine ${t.icon === 'user' ? 'said' : ''}`} title={t.name}>{t.icon !== 'user' && <Icon n={t.icon} />}<span>{t.name}</span></p>
                {(t.doc || job || t.asks.length > 0 || t.blocks.length > 0) && <div className="reply">
                  {!(busy && job.reply && t.asks.length > 0) && <State d={t.doc} job={job} ready={ready} retry={() => t.doc && parse(t.doc)} onTidy={onTidy} docs={docs} vault={vault} jump={onJump} />}
                  {t.asks.map((c) => <Question key={c.id} c={c} off={busy} a={answers[c.id] ?? { picks: [], text: '' }} set={(a) => setAnswers((x) => ({ ...x, [c.id]: a }))} />)}
                  {t.asks.length > 0 && (busy && job.reply ? <div className="btn reply-go is-busy"><Doing job={job} /></div> : <button className="btn main reply-go" disabled={!filled.length || busy} onClick={() => send(t, filled)}><span>提交回答</span>{t.asks.length > 1 && <small>{filled.length} / {t.asks.length}</small>}<Icon n="up" /></button>)}
                  {t.blocks.length > 0 && <div className="diffs">{t.blocks.map((b) => <Diff key={b.key} b={b} vault={vault} jump={onJump} />)}
                    {t.blocks.length > 1 && <footer><span className="grow dim small">{ids.length} 处改动</span><button className="link danger" onClick={() => void decide(vault, ids, false)}>拒绝</button><button className="link" onClick={() => void decide(vault, ids, true)}>接受</button></footer>}</div>}
                </div>}
              </>}
            </article>
          )
        }}</Flow>
      </div>
      <div className={`write ${over ? 'over' : ''}`}>
        <textarea aria-label="添加资料" value={text} onChange={(e) => type(e.target.value)} onBlur={later.flush}
          placeholder={staged.length ? '备注' : '问资料，或说要改什么'}
          onPaste={(e) => { if (e.clipboardData.files.length) { e.preventDefault(); void files([...e.clipboardData.files]) } }}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit() } }} />
        <div className="row"><button className="icon" title="选文件" aria-label="选文件" onClick={() => pick.current?.click()}><Icon n="plus" /></button><ModelPicker /><span className="grow" />
          <button className="btn main send" aria-label={staged.length ? `整理 ${staged.length} 份` : '发送'} title={staged.length ? `整理 ${staged.length} 份` : '发送'} disabled={!text.trim() && !staged.length} onClick={submit}>{staged.length > 0 && <span>整理 {staged.length} 份</span>}<Icon n="up" /></button></div>
        <input ref={pick} type="file" multiple hidden onChange={(e) => { const fs = [...(e.target.files ?? [])]; e.target.value = ''; void files(fs) }} />
      </div>
    </aside>
  )
}

const QUEUED: Doc['status'][] = ['staged', 'pending', 'parsing', 'error']
/** 一来一回：你给的文件或说的话，接着是它的进度、提问和改动 */
interface Turn { id: string; name: string; icon: string; at: number; doc?: Doc; job?: Job; asks: Q[]; blocks: Block[] }
function turnsOf(vault: Vault, docs: Doc[], work: Job[], vaults: Vault[]): Turn[] {
  const by = new Map<string, Turn>()
  const at = (f: From): Turn => {
    // 看文件是因为用户说了那句话，改动就列在那句话下面
    if (f.said) return at({ kind: 'say', ...f.said })
    const id = f.kind === 'say' ? `say:${f.at}` : `${f.kind}:${f.id ?? f.name}`
    const t = by.get(id) ?? { id, name: f.name, icon: f.kind === 'doc' ? 'file' : f.kind === 'conn' ? (f.url ? 'globe' : 'plug') : f.kind === 'page' ? 'globe' : 'user', at: f.at, asks: [], blocks: [] }
    by.set(id, t)
    return t
  }
  for (const d of docs) {
    const other = d.held && (d.who?.name ?? d.held.groups.find((g) => g.type === 'basic')?.fields.name)
    if (!QUEUED.includes(d.status) && !other) continue
    const t = at({ kind: 'doc', id: d.id, name: d.name, at: d.createdAt })
    if (QUEUED.includes(d.status)) t.doc = d
    if (other) t.asks.push({ id: `held:${d.id}`, from: d.name, doc: d, write: false, q: `文件上的名字是「${other}」，现有资料是「${whose(vault)[0] ?? vault.name}」。怎么处理？`, options: ['是同一个，存进来', calledBy(vaults, other) ? `放到「${other}」名下` : `新建用户「${other}」，放到名下`, '内容不要'] })
  }
  for (const a of vault.asks ?? []) at(a.from).asks.push({ id: a.id, ask: a, q: a.q, from: a.from.name, options: local(a) ? a.options : [...a.options, SKIP], multi: a.multi, about: a.about, write: !a.hold && !a.join && !a.read })
  for (const b of blocks(vault)) at(b.from).blocks.push(b)
  for (const j of work) if (j.vaultId === vault.id) {
    const t = by.get(j.id) ?? { id: j.id, name: j.name, icon: j.icon, at: j.at, asks: [], blocks: [] }
    by.set(j.id, { ...t, job: j, ...(t.icon === 'user' ? { name: j.name } : {}) })
  }
  return [...by.values()].sort((a, b) => a.at - b.at)
}

/** 还没开始整理的文件：备注和要不要留原件 */
function Staged({ d }: { d: Doc }) {
  const [v, set] = useState(d.remark ?? '')
  // 先在界面上变，再存
  const [keep, setKeep] = useState(!d.once)
  useEffect(() => setKeep(!d.once), [d.once])
  const later = useLater((x) => void updateDoc(d.id, (y) => { y.remark = x || undefined }).catch(() => {}))
  return (
    <div className="staged">
      <header><Icon n="file" /><b className="clip" title={d.name}>{d.name}</b><small className="dim">{size(d.size)}</small><button className="icon" title="移走" aria-label={`移走 ${d.name}`} onClick={() => void deleteDoc(d.id)}><Icon n="x" /></button></header>
      <div><input aria-label={`${d.name} 的备注`} value={v} placeholder="备注" onChange={(e) => { set(e.target.value); later.set(e.target.value) }} onBlur={later.flush} />
        <label className="check"><input type="checkbox" checked={keep} onChange={(e) => { const once = !e.target.checked; setKeep(!once); void updateDoc(d.id, (x) => { x.once = once }) }} />留原件</label></div>
    </div>
  )
}

/** 做到哪了、用了多久、停止 */
function Doing({ job }: { job: Job }) {
  const [, tick] = useState(0)
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t) }, [])
  const s = Math.floor((Date.now() - job.at) / 1000)
  return <><span className="spin" /><span className="clip grow" role="status" title={job.step}>{job.waiting ? '排队中' : job.step || '正在阅读'}</span>{!job.waiting && s > 2 && <time>{s < 60 ? `${s} 秒` : `${Math.floor(s / 60)} 分 ${s % 60} 秒`}</time>}<button className="link" aria-label={`停止 ${job.name}`} onClick={job.stop}>停止</button></>
}

/** 进行中的一行：做到哪了、用了多久、停止。高度不变，内容在里面更新 */
function State({ d, job, ready, retry, onTidy, docs, vault, jump }: { vault: Vault; docs: Doc[]; jump: (group: string, key?: string) => void; d?: Doc; job?: Job; ready: boolean; retry: () => void; onTidy: (id: string) => void }) {
  if (job && !job.end) return <p className="state"><Doing job={job} /></p>
  if (d) {
    const wait = d.status === 'pending' && !ready
    return <p className="state"><span className={`grow ${wait ? 'dim' : 'bad'}`}>{wait ? '选好模型后自动开始' : d.status === 'error' ? d.error : d.status === 'pending' ? '等待开始' : '上次没有读完'}</span>{!wait && <button className="link" onClick={retry}>重试</button>}<button className="icon" title="移走" aria-label={`移走 ${d.name}`} onClick={() => void deleteDoc(d.id)}><Icon n="x" /></button></p>
  }
  if (!job?.end) return null
  if (job.end.answer) return <Told job={job} vault={vault} docs={docs} jump={jump} />
  return <p className={`state ${job.end.bad ? 'bad' : ''}`} role="status"><span className="grow">{job.end.text}</span>{job.end.tidy && <button className="link" onClick={() => { dropJob(job.id); onTidy(job.end!.tidy!) }}>现在整理</button>}<button className="icon" title="知道了" aria-label={`关闭 ${job.name}`} onClick={() => dropJob(job.id)}><Icon n="x" /></button></p>
}

/** 问资料得到的回答：原样能复制，依据和文件能点过去看 */
function Told({ job, vault, docs, jump }: { vault: Vault; job: Job; docs: Doc[]; jump: (group: string, key?: string) => void }) {
  const [copied, setCopied] = useState(false)
  const { text, answer } = job.end!
  const files = answer!.files.flatMap((id) => docs.find((d) => d.id === id) ?? [])
  return (
    <div className="told">
      <div role="status">{text && <span>{text}</span>}
        {answer!.cites.map((c) => <button key={c.group + c.key} className="cite" title={`在资料里查看「${c.name}」`} onClick={() => jump(c.group, c.key)}>{c.name}</button>)}
        {files.map((d) => { const n = fileName(owner(vault), { ...d, titleEn: d.titleEn ?? '' }, 'zh'); return <button key={d.id} className="cite" title={`打开 ${n}`} onClick={() => void view(d, n)}><Icon n="file" />{n}</button> })}</div>
      <div className="acts">{text && <button className="icon" title={copied ? '已复制' : '复制'} aria-label="复制" onClick={async () => { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1500) }}><Icon n={copied ? 'check' : 'copy'} /></button>}
        <button className="icon" title="移走" aria-label={`关闭 ${job.name}`} onClick={() => dropJob(job.id)}><Icon n="x" /></button></div>
    </div>
  )
}

function Question({ c, a, set, off }: { c: Q; off: boolean; a: Omit<Answer, 'id'>; set: (a: Omit<Answer, 'id'>) => void }) {
  const toggle = (i: number) => {
    const skip = c.options[i] === SKIP
    if (!c.multi || skip) return set({ picks: [i], text: skip ? '' : a.text })
    set({ ...a, picks: a.picks.includes(i) ? a.picks.filter((x) => x !== i) : [...a.picks.filter((x) => c.options[x] !== SKIP), i] })
  }
  return (
    <fieldset className="ask" disabled={off}>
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
