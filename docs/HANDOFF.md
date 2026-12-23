# 交接指南

先看 [README](../README.md) 了解功能与命令。本文说明代码在哪、为什么这样设计。

## 代码地图

```
panel.html / manage.html   侧边栏、管理页（同时是选项页）
public/manifest.json       扩展清单
scripts/build.mjs          两次构建：页面与后台用 ESM；content.js 单独打成 IIFE
scripts/package.mjs        dist/ → release/zhitian-v<版本>.zip
src/background.ts          打开侧边栏、快捷键、旧版迁移、暂存用户改动
src/content/dom.ts         ★ 找控件、推断标签与区块
src/content/index.ts       ★ 填入、撤销、定位、监听用户改动
src/lib/concepts.ts        ★ 字段概念表：标准键 ↔ 中英文写法
src/lib/match.ts           ★ 本地匹配、多段经历编号、附件匹配
src/lib/fill.ts            ★ 一键填写的完整流程
src/lib/ai.ts              全部提示词
src/lib/llm.ts             两种协议、参数兼容、用量记录
src/lib/mcp.ts             MCP 客户端（Streamable HTTP、OAuth）
src/lib/docs.ts, ingest.ts 文件取文字、入库、解析合并
src/lib/vault.ts           信息库的取值、合并、写回（纯函数）
src/lib/db.ts, store.ts    IndexedDB（信息库、原件）/ chrome.storage（设置、用量、记忆）
src/lib/page.ts            扩展页面 → 网页的桥，汇总各 iframe
src/panel, src/manage      界面
tests/                     单元测试；tests/e2e 为真实浏览器测试
```

## 一次填写的流程

识别页面 → 本地匹配 → 剩余字段合并问一次模型 → 仍缺的去 MCP 查 → 填入 → 分成已填、待核对、没填上。

模型优先返回引用（`@education.0.school`）而不是值，由程序取值并适配控件格式。引用不存在、选项对不上、MCP 答案在原文中找不到的，一律丢弃。

## 改动时要守住的约定

- **不混人**：带「紧急联系人」「父亲」等限定的字段不使用本人信息，存回时用 `fullLabel` 带上归属；换信息库先撤销上一位的内容。
- **不越界**：不提交表单，不勾选单个同意框，不碰密码、验证码、支付字段；MCP 只调用只读工具。
- **不浪费**：能本地解决的不问模型；新增请求都要带 `task` 以进入用量统计。
- `sectionOf` 中同级标题互相隔断，否则字段会归到上一个区块。
- 待存改动由后台和侧边栏同时读写，必须经过 `changeEdits`。
- 不要内置模型名，会过时；可选参数被接口拒绝时由 `llm.ts` 自动去掉重试。
- `body` 的字体必须显式声明，Chrome 会给扩展页面注入 `font-size: 75%`。

## 常见修改

| 想做的事 | 位置 |
| --- | --- |
| 某个字段认不出 | `concepts.ts` 加写法，并在 `tests/match.test.ts` 补用例 |
| 某组件库的下拉或日期填不上 | `dom.ts` 的 `SELECT_BOX` / `DATE_BOX`，`content/index.ts` 的 `pickFromCombo` / `setRange` |
| 标签取错 | `dom.ts` 的 `labelOf` / `nearbyLabel` |
| 发布新版 | 同步改 `package.json` 与 `public/manifest.json` 的版本，`npm run package`，更新 README 下载链接 |

## 待办

- 省市区级联选择器。
- 自动点击「添加一条」以容纳多段经历。
- 用真实招聘网站积累更多识别用例。
