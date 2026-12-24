import assert from 'node:assert/strict'
import test from 'node:test'
import { cleanFolder, foldersOf, freePath, grounded, moved, SAYS_FILE, shelve, whichFiles } from '../src/lib/shelf.ts'

test('文件夹：上级自动补齐，空的也在，数得清一共几个文件', () => {
  const docs = [{ id: 'a', folder: '证件/身份证' }, { id: 'b', folder: '证件' }, { id: 'c' }]
  assert.deepEqual(foldersOf(['空的'], docs), ['空的', '证件', '证件/身份证'])
  const t = shelve(['空的'], docs)
  assert.deepEqual([t.count, t.docs.length, t.dirs.map((d) => [d.name, d.count])], [3, 1, [['空的', 0], ['证件', 2]]])
  assert.equal(freePath(['新建文件夹'], '', '新建文件夹'), '新建文件夹 2')
  assert.equal(cleanFolder(' 证/件 '), '证 件')
})
test('文件夹改名、换地方：里面的跟着走，名字相近的不动，不能放进自己里面', () => {
  assert.equal(moved('证件/身份证', '证件', '材料/证件'), '材料/证件/身份证')
  assert.equal(moved('证件照', '证件', '材料'), '证件照')
  assert.equal(moved('a/b', 'a', 'a/b/a'), 'a/b')
})
const files = [
  { id: '1', name: '扫描件001.pdf', title: '居民身份证', category: '身份证件' },
  { id: '2', name: '简历最终版.pdf', title: '简历', category: '简历' },
  { id: '3', name: 'IMG_3.png', title: '名片', category: '其他', about: '云帆数据' },
]
test('找文件：点名的、模型挑的优先，再按关键词找，找不到不猜', () => {
  assert.deepEqual(whichFiles('看一下简历最终版', [], [], files), ['2'])
  assert.deepEqual(whichFiles('身份证日期更新一下，pdf 里有', ['身份证'], [], files), ['1'])
  assert.deepEqual(whichFiles('补一下公司', ['云帆数据'], [], files), ['3'])
  assert.deepEqual(whichFiles('随便看看', [], ['3'], files), ['3'])
  assert.deepEqual(whichFiles('把电话补上，文件里有', ['电话'], [], files), [])
})
test('说到文件了没有', () => {
  assert.ok(['我的pdf文件里有', '简历里写了', '上传的那份'].every((x) => SAYS_FILE.test(x)))
  assert.ok(!['电话改成 13900000000', '政治面貌是党员'].some((x) => SAYS_FILE.test(x)))
})
test('数字要在原文里：换了写法算，没有的不算', () => {
  const src = '有效期限 2024.05.06-2034.05.05 电话 139 1111 2222 签发 20240506'
  assert.ok(grounded('2024-05-06', src) && grounded('2034-05-05', src) && grounded('13911112222', src) && grounded('长期', src))
  assert.ok(!grounded('2025-05-06', src) && !grounded('2024-07-06', '2024.05.06'))
  assert.ok(grounded('2024-05-06', '2024年5月6日'))
})
