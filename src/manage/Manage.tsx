// 资料页：左边选用户，右边是这个用户的一整页档案；模型、用量、导入导出收在左下角
import { useEffect, useState } from 'react'
import { createVault, deleteVault, firstVault, isBlank, listVaults } from '../lib/db.ts'
import { jobs } from '../lib/jobs.ts'
import { getActiveVault, setActiveVault } from '../lib/store.ts'
import { Avatar, Icon, SureHost, ToastHost, useLive } from '../ui/kit.tsx'
import { Dossier } from './Dossier.tsx'
import { Backup, Models, Usage } from './Settings.tsx'

const PAGES = { model: ['模型', 'chip', Models], usage: ['用量', 'bars', Usage], backup: ['导入与导出', 'box', Backup] } as const
type Page = keyof typeof PAGES
const read = (): Page | '' => { const h = location.hash.slice(1); return h in PAGES ? (h as Page) : '' }

export function Manage() {
  const [page, setPage] = useState(read)
  const vaults = useLive(listVaults, [])
  const active = useLive(getActiveVault, [])
  useEffect(() => {
    const h = () => { setPage(read()) }
    addEventListener('hashchange', h)
    return () => removeEventListener('hashchange', h)
  }, [])
  // 第一次打开时有一个可以直接开始用的用户；自己删光的不再冒出来
  useEffect(() => {
    if (vaults && !vaults.length) void firstVault()
  }, [vaults])
  if (!vaults || active === undefined) return null
  const vault = vaults.find((v) => v.id === active) ?? vaults.at(0)
  const pick = async (id: string) => {
    await setActiveVault(id)
    location.hash = ''
    // 新建后什么都没放、一个字都没写的用户，离开时直接丢掉。等输入框把草稿存好再看
    await new Promise((ok) => setTimeout(ok, 150))
    for (const v of vaults) if (v.id !== id && !jobs().some((j) => j.vaultId === v.id) && (await isBlank(v))) await deleteVault(v.id)
  }
  const create = async () => { if (!page && vault && (await isBlank(vault))) return; await pick((await createVault()).id) }
  const Body = page ? PAGES[page][2] : null
  return (
    <div className={`m ${Body || !vault ? '' : 'has-dock'}`}>
      <nav className="rail" aria-label="用户与设置">
        <div className="brand"><img src="icons/128.png" alt="" />顺手</div>
        <div className="rail-list">
          {vaults.map((v) => <button key={v.id} aria-current={!page && v.id === vault?.id ? 'page' : undefined} onClick={() => void pick(v.id)}><Avatar v={v} /><span className="clip">{v.name}</span></button>)}
          <button className="quiet" onClick={() => void create()}><i className="slot"><Icon n="plus" /></i>新建用户</button>
        </div>
        <div className="rail-foot">{(Object.keys(PAGES) as Page[]).map((p) => <button key={p} className="quiet" aria-current={p === page ? 'page' : undefined} onClick={() => { location.hash = p }}><i className="slot"><Icon n={PAGES[p][1]} /></i>{PAGES[p][0]}</button>)}</div>
      </nav>
      {Body ? <main className="page" key={page}><div><Body /></div></main> : vault ? <Dossier key={vault.id} vault={vault} /> : <main className="page none"><button className="btn main" onClick={() => void create()}>新建用户</button><button className="btn" onClick={() => { location.hash = 'backup' }}>导入</button></main>}
      <SureHost /><ToastHost />
    </div>
  )
}
