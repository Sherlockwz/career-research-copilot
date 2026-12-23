// 把 dist/ 打成 release/ 下的安装包
import { zipSync } from 'fflate'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

const { version } = JSON.parse(readFileSync('dist/manifest.json', 'utf8'))
const files = {}
for (const e of readdirSync('dist', { recursive: true, withFileTypes: true })) {
  if (!e.isFile()) continue
  const path = join(e.parentPath, e.name)
  files[relative('dist', path).split(sep).join('/')] = readFileSync(path)
}
const out = `release/shunshou-v${version}.zip`
writeFileSync(out, zipSync(files, { level: 9 }))
console.log('已生成', out)
