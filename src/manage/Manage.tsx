import { useEffect, useState } from 'react'
import { Icon } from '../ui/kit.tsx'
import { VaultPage } from './VaultPage.tsx'
import { SourcePage } from './SourcePage.tsx'
import { ModelPage } from './ModelPage.tsx'
import { DataPage } from './DataPage.tsx'

const TABS = [
  ['vault', '信息库', 'user', VaultPage],
  ['source', '数据源', 'plug', SourcePage],
  ['model', '模型与用量', 'chip', ModelPage],
  ['data', '备份与记忆', 'box', DataPage],
] as const

export function Manage() {
  const read = () => TABS.find(([id]) => id === location.hash.slice(1)) ?? TABS[0]
  const [tab, set] = useState<(typeof TABS)[number]>(read)
  useEffect(() => {
    const h = () => set(read())
    addEventListener('hashchange', h)
    return () => removeEventListener('hashchange', h)
  }, [])
  const Page = tab[3]
  return (
    <div className="m">
      <nav className="m-nav" aria-label="主导航">
        <div className="brand"><img src="icons/128.png" alt="" />智填</div>
        {TABS.map(([id, label, icon]) => <button key={id} aria-current={id === tab[0] ? 'page' : undefined} onClick={() => { location.hash = id }}><Icon n={icon} />{label}</button>)}
      </nav>
      <main className="m-main"><Page /></main>
    </div>
  )
}
