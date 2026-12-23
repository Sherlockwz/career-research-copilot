import { useRef, useState } from 'react'
import { exportBackup, importBackup } from '../lib/db.ts'
import { allMemory, forget } from '../lib/store.ts'
import { msg, useLive } from '../ui/kit.tsx'

export function DataPage() {
  const memory = useLive(allMemory, []) ?? {}
  const pick = useRef<HTMLInputElement>(null)
  const [note, setNote] = useState('')
  const hosts = Object.entries(memory).map(([h, m]) => ({ h, n: Object.values(m).filter((x) => x.ref).length })).sort((a, b) => b.n - a.n)
  const save = async () => {
    const u = URL.createObjectURL(await exportBackup())
    Object.assign(document.createElement('a'), { href: u, download: `智填备份-${new Date().toISOString().slice(0, 10)}.json` }).click()
    setTimeout(() => URL.revokeObjectURL(u), 60_000)
  }
  return (
    <>
      <h1>备份与记忆</h1>
      <section className="card pad stack">
        <h2>备份</h2>
        <p className="muted">所有资料只存在这台电脑的浏览器里，卸载扩展会一并删除。备份包含全部信息库和文件，未加密，请妥善保管；不含 API Key 和数据源授权。</p>
        <div className="row"><button className="btn main" onClick={() => void save()}>导出备份</button><button className="btn" onClick={() => pick.current?.click()}>导入备份</button></div>
        <input ref={pick} type="file" accept=".json" hidden onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) try { setNote(`已导入 ${await importBackup(await f.text())} 个信息库`) } catch (x) { setNote(x instanceof SyntaxError ? '这不是智填的备份文件' : msg(x)) } }} />
        {note && <p className="note">{note}</p>}
      </section>
      <section className="card pad stack">
        <div className="row between"><h2>站点记忆</h2>{hosts.length > 0 && <button className="link bad small" onClick={() => { if (confirm('清除所有站点的记忆？')) void forget() }}>全部清除</button>}</div>
        <p className="muted">记住每个网站的字段对应信息库的哪一项，再次填写不用再问模型。这里不含个人内容，所有信息库共用。某个网站总是填错时，清除后重新填写即可。</p>
        {hosts.length > 0 ? <table><thead><tr><th>网站</th><th className="n">已记住字段</th><th /></tr></thead><tbody>{hosts.map(({ h, n }) => <tr key={h}><td>{h}</td><td className="n">{n}</td><td className="n"><button className="link small" onClick={() => void forget(h)}>清除</button></td></tr>)}</tbody></table> : <p className="faint">填写过表单后会出现在这里。</p>}
      </section>
    </>
  )
}
