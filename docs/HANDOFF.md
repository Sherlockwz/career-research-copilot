# 交接指南

先看 [README](../README.md) 了解功能与命令。本文说明代码在哪、为什么这样设计。

## 代码地图

```
widget.html / manage.html  网页里的填写窗口、资料页（同时是选项页）
public/manifest.json       扩展清单
scripts/build.mjs          两次构建：页面与后台用 ESM；content.js 单独打成 IIFE
scripts/package.mjs        dist/ → release/shunshou-v<版本>.zip
src/background.ts          网页与填写窗口之间传话、图标与快捷键、旧版迁移、暂存用户改动、打开浏览器时和每小时看一次有没有连接器该更新
src/content/overlay.ts     右下角按钮、上传框旁的按钮、填写窗口的位置
src/content/dom.ts         ★ 找控件、推断标签与区块
src/content/choose.ts      在网页那一侧运行：接住网页临时打开的选文件窗口
src/content/index.ts       ★ 填入、撤销、定位、监听用户改动
src/lib/concepts.ts        ★ 字段概念表：标准键 ↔ 中英文写法
src/lib/match.ts           ★ 本地匹配、多段经历编号、附件匹配
src/lib/fill.ts            ★ 一键填写的完整流程
src/lib/judge.ts           ★ 模型的答案能不能直接填（纯函数）；keepTo 保证答案只出自选中的那一条
src/lib/whole.ts           ★ 读文件时照原文补齐正文，找出漏掉的内容（纯函数）
src/lib/pics.ts            ★ 图片在笔记里的位置：占位、找位置、把正文切成几段（纯函数）
src/lib/person.ts          两个名字是不是同一个人：中文对拼音看姓（纯函数）
src/lib/room.ts            ★ 内容太长时怎么分：估大小、按段落切、相关的排前面（纯函数）；模型一次能读多少在 llm.ts 的 room / refit
src/lib/shelf.ts           ★ 文件夹的增删改移、按用户的话找文件、核对数字是不是原文里有的（纯函数）
src/content/fold.ts        点开才显示的栏目：找出来、读全、点开的再收回去
src/ui/cite.ts             内容的来源，资料页和填写窗口共用
src/lib/lang.ts            页面与字段的语言，姓名拆分，中文换英文
src/lib/ai.ts              全部提示词
src/lib/llm.ts             两种协议、参数兼容、用量记录
src/lib/sources.ts         连接器：接入、只读一次的网址（openLink，整理后用 Ask.join 问要不要加入）、查找、整理进资料、把网页写进去（网页与 MCP）
src/lib/note.ts            写进数据库的列、合并后补回附件（纯函数）
src/lib/jobs.ts            正在进行的整理：各自显示进度、各自停止
src/lib/mcp.ts             MCP 客户端（Streamable HTTP、OAuth）、目录，认出对方有哪些写入工具（`USES`）
src/lib/web.ts, refresh.ts 网页连接器取正文、登录后读取；按周期更新
src/lib/docs.ts, ingest.ts 文件取文字、入库、解析合并、一句话更新、回答提问
src/lib/review.ts          ★ AI 改动的记录、接受、拒绝，以及提问（纯函数）
src/lib/vault.ts           用户资料的取值、合并、写回、一句话更新（纯函数）
src/lib/db.ts, store.ts    IndexedDB（用户资料、原件）/ chrome.storage（模型、连接器、用量、记忆）
src/lib/wait.ts            限时等待与限时锁
src/lib/page.ts            扩展页面 → 网页的桥，汇总各 iframe
src/widget                 网页里的窗口；Clip 为整理到连接器
src/manage                 资料页：Dossier 中间一栏，Dock 右边的 AI 助手，Settings 其余页面
src/ui                     共用样式与组件（可搜索下拉、确认弹窗、提示）
tests/                     单元测试；tests/e2e 为真实浏览器测试
```

## 一次填写的流程

识别页面 → 段数不够就点「添加」（`grow`）→ 本地匹配 → 剩余字段合并问一次模型 → 仍缺的去连接器查 → 填入 → 长期有用的自动存进资料 → 分成待确认（`ask`）、没填上（`empty`）、已填好（`filled`）。

模型优先返回引用（`@education.0.school`）而不是值，由程序取值并适配控件格式。

**不编造**是最重要的约定，由程序把关，不只靠提示词（`judge.ts`）：

| 模型的回答 | 处理 |
| --- | --- |
| 引用了资料，值与原文一致 | 直接填 |
| 引用了资料，经过翻译、换算或对应到选项 | 填上，列入待确认 |
| 没有依据、候选不止一个、开放题草稿、连接器里找不到原文 | 不填，作为选项给用户点 |
| 引用不存在、资料里没有的号码、中文写进英文框、不够详细的地址 | 丢掉 |

本地匹配把握低于 `SURE` 的同样只作为选项。
语言由 `fieldLang` 决定：栏目自己的要求 → 页面上的说明（`PageInfo.rules`）→ 页面语言。取值先用资料里现成的那种语言（`variant`），再查翻译记录，最后才问模型。用户没核对过的译文在 `Vault.draft`，每次都提醒；核对过的进 `Vault.en`。

联动下拉每填一级就重新识别，最多 8 轮；下一级迟迟没有选项时先算没填上，由 `watch` 接着等，选项一到就补填。页面自己选上的值带 `PageField.auto`，和资料对不上就改，资料里没有的列入待确认，不算已填，也不算用户补填。

## 添加经历、归属

- 「添加」按钮由 `dom.ts` 的 `adders` 找，看不出加什么的标 `loose`，由用户选或 `analyze` 判断。会跳走的链接只有在页面上没有别的输入框时才算。
- 一次只能填一条的（弹窗、另开一页），待填的几条存在会话存储的 `Queue` 里。换页后由 `overlay` 发 `resume` 把窗口重新打开；列表里出现上一条的名称（`written`）就接着加下一条。永远不替用户点保存。
- `matchFields` 先看页面上已写着哪几条，再给空着的分配；`MatchResult.home` 是用户在这个框里写的东西该存到哪一条。
- 证件一份一条（`document`），`basic.idNumber`、`basic.passport` 只是取值入口，由 `resolveRef` 转到对应的证件。没说是哪份的进 `unsure`，变成选项。
- `tidyKeys` 整理旧资料：证件号归位；看不出是哪份、哪段的写进 `Vault.asks`（`name`、`move`）。
- 资料里有、只是语言不对的，由 `askTranslate` 单独翻译，填上后列入待确认。

## 两种语言与来源

- `Group.fields` 放主语言，`Group.alt` 放另一种语言的写法，合并时按时间、名称配对，不当成冲突。改动记录里 `~key` 指 `alt` 里的那一项。
- `Group.src` 记每个字段的来源；一串内容的字段（技能、描述）在 `Group.parts` 里逐项记。

## AI 改动怎么处理

模型给出的内容分两种：

- **没有冲突的**：直接写进资料，同时用 `track` 记进 `Vault.changes`。拒绝时按记录还原；用户后来自己改过的，不再算待确认。来源同时记到字段上（`Group.src`），界面用角标显示。
- **有冲突或拿不准的**：不写，存进 `Vault.asks`，等用户回答。`applyOps`、`mergeExtraction` 都返回冲突列表，调用方必须转成提问，不能丢掉。

## 改动时要守住的约定

- **布局不动**：资料页三栏、网页窗口（默认 384×780，位置大小由用户拖动）都是固定的，只在各自的区域内滚动。新出现的提示放进预留的位置或浮层（`toast`、`Modal`、`Combobox`），不要插进文档流。端到端测试里的 `steady()` 会检查。
- **用户名不是姓名**：`Vault.name` 是配置名，填表和文件名用 `owner(v)`。

- **不混人**：带「紧急联系人」「父亲」等限定的字段不使用本人信息，存回时用 `fullLabel` 带上归属；换用户先撤销上一位的内容。
- **按用户隔离**：资料、文件、连接器、填写记忆都带 `vaultId`，删除用户时一并删除。代码里的 `Vault` 就是界面上的「用户」。
- **填写窗口只认后台登记过的请求**：`widget.html` 对网页开放嵌入，但没有经过真实点击（`isTrusted`）登记就什么也不显示。不要去掉这层。
- **不自动上传文件**：只推荐，由用户点。
- **不占住界面**：耗时的事一律用 `startJob`，把 `signal` 一路传到 `fetch`；停止后马上放手，已经读到的部分不丢。模型回应用流式接收，长时间没有新内容就断开重来（`llm.ts` 的 `FIRST`、`IDLE`）。
- **标题可改**：改名存在 `Group.names`，从网页抄来的旧标题存在 `Group.aka`，两者都参与匹配；取标题一律用 `fieldName`。
- **上传框**：没有真正的上传框时，`dom.ts` 的 `uploaders` 找触发它的按钮，`choose.ts` 在点击期间临时接管选文件窗口，用完还原。
- **不能卡死**：跨标签页的锁一律用 `exclusive`，发给网页的请求一律限时；网页里的 iframe 可能永远加载不完，后台也可能随时被 Chrome 停掉。
- **扩展编号固定**：`manifest.json` 里的 `key` 决定编号，改了用户的资料就读不到了。
- 颜色框由 `content/index.ts` 的 `repaint` 维护，页面重画控件后会补上；组件库自己画的下拉框，框画在 `skinOf` 找到的元素上。
- **不越界**：不提交表单，不勾选单个同意框，不碰密码、验证码、支付字段；MCP 只调用只读工具，只有「整理到连接器」会写入，而且从不调用删除类工具。并入原文前后比较长度，缩得太多就不写。
- **接入不整理**：连接和定期更新只记目录，不调用模型；用户点「整理」才读正文。
- 授权用自己开的窗口（`consent`），不用 `launchWebAuthFlow`。有的服务登录后会落在首页，忘了回授权页，`consent` 会带回去。
- 代码内部的 `zhitian`（数据库名等）是旧名字，改了会丢用户数据。
- **不浪费**：能本地解决的不问模型；新增请求都要带 `task` 以进入用量统计。
- `sectionOf` 中同级标题互相隔断，否则字段会归到上一个区块。
- 待存改动由后台和填写窗口同时读写，必须经过 `changeEdits`。点「存进资料」前先 `page.flush`，否则刚打完的字还没报上来。
- 填写时脚本引发的 `input`、`focusout` 也是可信事件，判断用户有没有动过只能看 `keydown`、`pointerdown`、`paste`、`compositionstart`、`drop`。
- 填写窗口可能在页面扫描之前就要填（上传框旁的按钮），按编号取控件一律用 `find`，不要直接读 `controls`。
- 界面上不写解释性的话，不为某一家服务单独做按钮。
- 不要内置模型名，会过时；可选参数被接口拒绝时由 `llm.ts` 自动去掉重试。
- `body` 的字体必须显式声明，Chrome 会给扩展页面注入 `font-size: 75%`。

## 常见修改

| 想做的事 | 位置 |
| --- | --- |
| 某个字段认不出 | `concepts.ts` 加写法，并在 `tests/match.test.ts` 补用例 |
| 某组件库的下拉或日期填不上 | `dom.ts` 的 `SELECT_BOX` / `DATE_BOX`，`content/index.ts` 的 `pickFromCombo` / `setRange` |
| 按钮该出现没出现（或反过来） | `overlay.ts` 的 `worth` |
| 标签取错 | `dom.ts` 的 `labelOf` / `nearbyLabel` |
| 发布新版 | 同步改 `package.json` 与 `public/manifest.json` 的版本，`npm run package`，更新 README 下载链接 |

## 待办

- 单个面板里连续选几级的级联选择器。
- 用真实招聘网站积累更多识别用例。
