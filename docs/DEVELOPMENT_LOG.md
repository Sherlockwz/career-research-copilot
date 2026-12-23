# 开发历程 · 求职科研助手 Chrome 插件

> 本文件按时间顺序记录**做了什么、为什么这么做、踩过哪些坑**。
> 目的：让接手者快速了解演进过程，不必逐行读代码去推断意图。

---

## 第 1 轮：从零搭建三大功能（初版）

### 架构决策
以「个人结构化数据（ProfileData）」为中枢，五个运行端：

- **Popup**（React）：主入口 —— 数据完整度、扫描当前页、进入预填。
- **Options页**（React）：模型设置 / 简历导入 / 数据编辑 / 预填映射管理。
- **Side Panel**（React）：展示匹配建议与套词草稿（比 popup 空间大）。
- **Background（Service Worker）**：LLM 调用代理 + 消息路由 + 存储协调。**API Key 只在这里读**。
- **Content Script**：注入页面，负责抓正文、探测表单、填入+高亮。

数据流：`PDF/网页文本 → background调 LLM → 结构化 JSON → 本地存储 → UI 展示编辑 → content 预填`。

### 各功能实现要点
- **简历解析**：`lib/resume/pdf.ts` 用 pdf.js 在浏览器本地提取文本 → `lib/prompts` 的结构化 prompt（强制 JSON）→ 合并进ProfileData。
- **页面扫描**：`content/index.ts` 抓正文 + `lib/forms/signature.ts` 启发式识别页面类型（jd / professor / form）→ background 按类型走不同 prompt → side panel 展示。
- **自动预填 + 学习**：`lib/forms/match.ts` 三级匹配（已学映射 > autocomplete 属性 > 中英关键词启发式）→ content 填入并高亮（低置信橙色虚线）→ 用户确认后更新站点映射 + 可回写个人库。

### 关键复用点
- 所有 AI 调用统一走 `lib/llm` + background，避免各处重复实现、避免 Key 泄漏。
- 简历 PDF 与个人主页正文**共用同一条「文本 → 结构化 JSON」管线**。

### 构建阶段踩的坑（都已修复）
1. 机器没装 Node → 下载 Node v22.14.0 arm64 到 `~/.local/node`（免管理员）。
2. `React.ReactNode` 用了React 命名空间但没import（TS2686）→ 改用 `import type { ReactNode }`。
3. `?url` 资源导入缺类型声明（TS2307）→ 新增 `src/vite-env.d.ts`。
4. 缺 `@types/node` → 装上。
5. `FillPanel` 有未使用变量（noUnusedLocals）→ 删除。
6. `manifest.json` 的 `web_accessible_resources` 引用了不存在的 pdf worker 路径 → 去掉手写项，worker 由 vite 自动打包。
7. `default_locale: zh_CN` 但没有 `_locales/` 文件（会导致 Chrome 加载失败）→ 移除该字段。

### 验证方式
- `npm run build`（= `tsc --noEmit && vite build`）通过。
- 用 Node 对纯逻辑单测：`extractJson`（容错解析 4/4）、`matchFields`（中英字段匹配 6/6，含映射优先、无关字段忽略）。

---

## 第 2 轮：按试用反馈改进

试用后提出两点，均已完成并验证：

### 改进 1：模型设置增加国内厂商 + 自定义
- 服务商从 2 家（Claude、OpenAI）扩展到 **5 家**：Claude、OpenAI、**DeepSeek**、**Kimi（月之暗面）**、**自定义（中转站 / 自部署）**。
-架构上抽象出「**请求格式**」概念（`types/index.ts` 的 `PROVIDER_PRESETS` + `ApiFormat`）：
  - Claude 走 **Anthropic Messages API** 格式；
  - 其余四家走 **OpenAI Chat Completions** 兼容格式（DeepSeek、Kimi 官方接口本就是 OpenAI 兼容的）。
- 每家有预设 Base URL / 默认模型 / 获取 Key 提示；选「自定义」时保留用户自填的 Base URL 和模型名。
- `lib/llm/index.ts` 的分发逻辑从「看 provider」改为「看 format」；新增 `supportsJsonMode()` 判断是否用 OpenAI 的 `response_format: json_object`。

### 改进 2：个人主页从「粘贴正文」改为「粘贴链接自动抓取」
- 原来让用户手动复制主页正文，不合理 → 改成**用户只粘链接**。
- 新增 `lib/resume/fetchPage.ts`：在**background**（有 `<all_urls>` 权限、规避页面 CORS）用 `fetch` 抓HTML → `htmlToText()` 提取正文（去 script/style/nav/footer、解码 HTML 实体）→ 复用已有结构化管线。
- 新增消息类型 `STRUCTURE_URL`，background 里`structureUrl()` 一步完成「抓取 → 结构化」。
- **兜底**：需登录 / 纯 JS 动态渲染的页面可能抓不全，此时给明确提示，并保留可展开的「直接粘贴文本」入口。
- 验证：`htmlToText` 单测 9/9（脚本/样式/导航/页脚剔除、正文与研究方向保留、实体解码）。

---

## 已知局限 / 待验证（留给接手者）

见 `HANDOFF.md` 的「已知问题与待办」。核心几条：
- 真实抓取任意网站未做过大规模实测；学术主页（Google Scholar、SPA 渲染）可能抓不全。
- content script 的表单探测与填入未在大量真实招聘官网上验证。
- 尚无自动化测试框架（目前只有手写的 Node 逻辑验证脚本，未入库）。
- 尚未准备插件图标（`manifest.json` 无 `icons`，Chrome 用默认占位图）。

---

## 第 3 轮：修复页面读取与分析流程（v0.1.1）

- 扩展安装或刷新前已打开的标签页没有内容脚本：消息无接收端时从打包后的 manifest 读取真实脚本路径并按需注入，随后重试；浏览器内置页等给出明确原因。
- 弹窗不再吞掉页面读取错误，提供重新读取和正文摘录，允许手动选择岗位或教授分析。
- 分析请求先入队，侧边栏在点击手势内打开并持续处理模型调用；结果、错误和进度都保存在本地，避免弹窗关闭后丢失。
- 个人主页导入优先读取已打开的同网址标签页 DOM，再回退到静态 HTML 抓取。
- 预填跳过复选框、单选框与不匹配的下拉选项；字段标识在同一页面保持稳定，避免学习到错误字段。
- 增加 `npm test` 回归测试，并让个人数据保存、模型设置保存的失败在界面中可见。

## 第 4 轮：隔离不同求职人的资料（v0.1.2）

- PDF、个人主页、粘贴文本导入统一生成独立的新资料；已有资料时先确认覆盖，取消或解析失败则保留原资料。
- 新增「更换求职人 / 清空之前所有信息」入口。替换或清空时删除旧的简历原文、预填映射和分析结果，保留模型设置与 API Key。
- 个人资料写入使用版本检查，旧窗口或旧表单不能把上一位求职人的快照写回；弹窗在资料变更时重新加载。
- 新增导入隔离、清空及旧数据回写保护的回归测试。

## 第 5 轮：重做为通用表单填写助手（v1.0.0）

- 定位从求职科研扩展到任意网页表单，改名「智填」，界面与代码全部重写；去掉 Tailwind 与 crxjs，旧依赖中的安全告警随之消除。
- 支持多个信息库；文件解析入库并保留原件，可直接作为附件上传；接入 MCP 数据源。
- 模型只保留 OpenAI 与 Anthropic 两种通用协议，地址自定义，模型列表实时读取；新增用量统计。
- 填写改为「本地匹配 → 一次模型请求 → MCP 查找」，不再发送网页正文。
- 识别支持单选、多选、日期、自定义下拉、Shadow DOM、iframe 与上传框。用 Ant Design 5、Element Plus 的真实组件核对过组件内部的数据，由此修正了下拉框识别、选中值读取与日期范围填写。
- 新增单元测试与真实浏览器端到端测试。模型与 MCP 在测试中均为模拟服务。

## 第 6 轮：以用户为中心重新组织（v1.1.0）

- 界面重做：左侧选用户，右侧是一整页档案；去掉类别选择、添加字段等操作，文件、文字、网址、一句话都放进同一个输入框，由模型整理。
- 用户可以是人或公司，名称和类型由第一份资料决定；公司有自己的字段概念表。
- 数据源与填写记忆改为每个用户各自独立；普通网页也可作为数据源；查到的长期信息自动存进资料，可撤回。
- 可保存多个接口和多个模型，填写时选择。
- 侧边栏换成网页右下角的按钮与填写窗口，支持备注；上传框旁增加「从这里选择」，可选中文名或英文名版本。
- 1.0 的模型、数据源、记忆在更新时自动迁移。
