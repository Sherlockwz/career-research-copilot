// 一项内容是从哪来的：资料页和网页里的填写窗口共用
import type { Doc, From, Group, GroupType, Vault } from '../lib/types.ts'
import { TYPE_LABEL } from '../lib/concepts.ts'
import { groupsOf, groupTitle, originOf } from '../lib/vault.ts'
import type { Origin } from './kit.tsx'

/** 打开原件；浏览器显示不了的格式就下载 */
export const view = (d: Doc, name: string) => {
  const u = URL.createObjectURL(d.blob)
  const a = Object.assign(document.createElement('a'), { href: u })
  if (/^(application\/pdf|image\/(?!svg)|text\/plain)/.test(d.mime)) a.target = '_blank'
  else a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(u), 60_000)
}

export const fromsOf = (g: Group, key: string): From[] => (g.parts?.[key] ? Object.values(g.parts[key]).flat() : originOf(g, key))

type Ref = { id: string; name: string; title?: string; gone?: boolean }
/** 同一个来源只列一次，早的在前。手动改过的，原来的来源照列，最后写改的日期 */
export function origins<D extends Ref>(all: From[], docs: D[], open: (d: D) => void): Origin[] {
  const out = new Map<string, Origin>()
  let hand: From | undefined
  for (const f of all.flatMap((x) => [...(x.was ?? []), x])) {
    if (f.kind === 'say') { if (f.was && f.at > (hand?.at ?? 0)) hand = f; continue }
    const d = f.kind === 'doc' ? docs.find((x) => (f.id ? x.id === f.id : x.name === f.name || x.title === f.name) && !x.gone) : undefined
    const k = `${f.kind}:${d?.id ?? f.id ?? f.name}`
    if (!out.has(k)) out.set(k, { from: f, ...(d ? { open: () => open(d) } : f.url ? { open: () => void window.open(f.url, '_blank', 'noopener') } : {}) })
  }
  return [...[...out.values()].sort((a, b) => a.from.at - b.from.at), ...(hand ? [{ from: hand }] : [])]
}

/** 填进网页的这一项来自哪里。没有文件之类的出处，就写是资料里的哪一条 */
export function originsAt<D extends Ref>(v: Vault, ref: string | undefined, docs: D[], open: (d: D) => void): Origin[] {
  const [, type, at, key] = ref?.match(/^(\w+)\.(?:(\d+)\.)?(.+)$/) ?? []
  const g = type === 'basic' ? v.groups.find((x) => x.type === 'basic') : type && at ? groupsOf(v, type as GroupType)[+at] : undefined
  if (!g) return []
  const got = origins(fromsOf(g, key), docs, open)
  return got.length ? got : [{ from: { kind: 'doc', name: ['资料', TYPE_LABEL[g.type], g.type === 'basic' ? '' : groupTitle(g)].filter(Boolean).join(' / '), at: 0 } }]
}
