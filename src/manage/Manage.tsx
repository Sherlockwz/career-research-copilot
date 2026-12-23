// 资料页：左边选用户，右边是这个用户的一整页档案；模型、用量、备份收在左下角
import { useEffect, useState } from 'react'
import { createVault, listVaults } from '../lib/db.ts'
import { getActiveVault, setActiveVault } from '../lib/store.ts'
import { Avatar, Icon, useLive } from '../ui/kit.tsx'
import { Dossier } from './Dossier.tsx'
import { Backup, Models, Usage } from './Settings.tsx'

const PAGES = { model: ['模型', 'chip', Models], usage: ['用量', 'bars', Usage], backup: ['备份', 'box', Backup] } as const
type Page = keyof typeof PAGES
const read = (): Page | '' => { const h = location.hash.slice(1); return h in PAGES ? (h as Page) : '' }

export function Manage() {
  const [page, setPage] = useState(read)
  const vaults = useLive(listVaults, [])
  const active = useLive(getActiveVault, [])
  useEffect(() => {
    const h = () => { setPage(read()); scrollTo(0, 0) }
    addEventListener('hashchange', h)
    return () => removeEventListener('hashchange', h)
  }, [])
  if (!vaults || active === undefined) return null
  const vault = vaults.find((v) => v.id === active) ?? vaults[0]
  const pick = async (id: string) => { await setActiveVault(id); location.hash = '' }
  // 空白用户已经有一个时直接用它，不重复新建
  const create = async () => pick((vaults.find((v) => v.unnamed) ?? (await createVault())).id)
  const Body = page ? PAGES[page][2] : null
  return (
    <div className="m">
      <nav className="rail" aria-label="用户与设置">
        <div className="brand"><img src="icons/128.png" alt="" />智填</div>
        <div className="rail-list">
          {vaults.map((v) => <button key={v.id} aria-current={!page && v.id === vault?.id ? 'page' : undefined} onClick={() => void pick(v.id)}><Avatar id={v.id} name={v.unnamed ? '' : v.name} /><span className="clip">{v.name}</span></button>)}
          <button className="quiet" onClick={() => void create()}><i className="slot"><Icon n="plus" /></i>新建用户</button>
        </div>
        <div className="rail-foot">{(Object.keys(PAGES) as Page[]).map((p) => <button key={p} className="quiet" aria-current={p === page ? 'page' : undefined} onClick={() => { location.hash = p }}><i className="slot"><Icon n={PAGES[p][1]} /></i>{PAGES[p][0]}</button>)}</div>
      </nav>
      <main className="page">{Body ? <Body /> : <Dossier key={vault?.id ?? 'none'} vault={vault} />}</main>
    </div>
  )
}
