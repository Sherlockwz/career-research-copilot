// 正在进行的整理：每一件单独显示进度、单独停止，互不阻塞，也不占住输入框。只存在于打开的资料页里。
export interface Job {
  id: string
  /** 属于哪个用户 */
  vaultId: string
  /** 显示在用户那一侧的内容：文件名、说的话、连接器名 */
  name: string
  icon: string
  /** 正在做什么 */
  step: string
  at: number
  /** 正在处理用户的回答，进度显示在「提交回答」里 */
  reply?: boolean
  /** 排队中 */
  waiting?: boolean
  /** 结束后的一句说明；没有说明的直接消失 */
  end?: { text: string; bad?: boolean; tidy?: string; answer?: { cites: { group: string; key?: string; name: string }[]; files: string[] } }
  stop: () => void
}
export interface Hand { signal: AbortSignal; step: (s: string) => void }

let all: Job[] = []
const listeners = new Set<() => void>()
const put = (next: Job[]) => { all = next; listeners.forEach((f) => f()) }
export const jobs = () => all
export const onJobs = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f) } }
export const dropJob = (id: string) => put(all.filter((j) => j.id !== id))
const patch = (id: string, p: Partial<Job>) => put(all.map((j) => (j.id === id ? { ...j, ...p } : j)))

/** 同一条队伍里一件一件来；不同队伍互不影响 */
const lanes = new Map<string, { size: number; on: number; wait: (() => void)[] }>()
async function enter(lane: string, size: number, signal: AbortSignal): Promise<() => void> {
  const l = lanes.get(lane) ?? { size, on: 0, wait: [] }
  lanes.set(lane, l)
  const leave = () => { l.on--; l.wait.shift()?.() }
  if (l.on >= l.size) await new Promise<void>((ok, no) => {
    const go = () => { signal.removeEventListener('abort', quit); ok() }
    const quit = () => { l.wait = l.wait.filter((x) => x !== go); no(signal.reason) }
    l.wait.push(go)
    signal.addEventListener('abort', quit, { once: true })
  })
  l.on++
  return leave
}

type Out = Job['end'] | string | void
/** 开始一件事。返回是否做成；停止的不算出错，直接消失 */
export async function startJob(j: Pick<Job, 'id' | 'vaultId' | 'name' | 'icon' | 'reply'> & { step?: string; lane?: string; size?: number }, run: (h: Hand) => Promise<Out>): Promise<boolean> {
  if (all.some((x) => x.id === j.id && !x.end)) return false
  const ctl = new AbortController()
  put([...all.filter((x) => x.id !== j.id), { id: j.id, vaultId: j.vaultId, name: j.name, icon: j.icon, reply: j.reply, step: j.step ?? '', at: Date.now(), waiting: true, stop: () => ctl.abort() }])
  let leave: (() => void) | undefined
  try {
    leave = await enter(j.lane ?? j.id, j.size ?? 1, ctl.signal)
    patch(j.id, { waiting: false, at: Date.now() })
    const work = run({ signal: ctl.signal, step: (step) => { if (!ctl.signal.aborted) patch(j.id, { step }) } })
    // 停止时马上放手，不等还没回应的请求
    const got = await Promise.race([work, new Promise<never>((_, no) => ctl.signal.addEventListener('abort', () => no(ctl.signal.reason), { once: true }))])
    const end = typeof got === 'string' ? (got ? { text: got } : undefined) : got || undefined
    if (end) patch(j.id, { end }); else dropJob(j.id)
    return true
  } catch (e) {
    if (ctl.signal.aborted) dropJob(j.id)
    else patch(j.id, { end: { text: (e as Error).message, bad: true } })
    return false
  } finally { leave?.() }
}
