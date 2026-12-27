// 全项目共享的数据类型

export type GroupType =
  | 'basic' | 'document' | 'education' | 'work' | 'internship' | 'project' | 'research'
  | 'award' | 'certificate' | 'publication' | 'exam' | 'language' | 'skill' | 'family' | 'qa' | 'other'

/** 内容从哪里来：哪份文件、哪个连接器，或用户自己说的 */
export interface From { kind: 'doc' | 'conn' | 'say' | 'page'; id?: string; name: string; at: number; /** 网页的地址 */ url?: string; /** 用户手动改之前，内容是从哪里来的 */ was?: From[]; /** 因为用户的哪句话去看的，进度和改动列在那句话下面 */ said?: { name: string; at: number } }

/** 一组信息：基本信息一组；每段教育/实习/获奖各一组。fields 的键是标准键（见 concepts.ts）或中文自定义标签。 */
export interface Group {
  id: string
  type: GroupType
  fields: Record<string, string>
  /** type 为 other 时的小标题，由模型拟定，如「资质证书」「产品」 */
  section?: string
  from?: From[]
  /** 逐个字段的来源；没有时看 from */
  src?: Record<string, From>
  /** 同一条内容的另一种语言，和 fields 一一对应。来源和改动里用「~键」指它 */
  alt?: Record<string, string>
  /** 技能、课程这类一项一项的内容，每一项分别来自哪里：键 → 项 → 来源 */
  parts?: Record<string, Record<string, From[]>>
  /** 用户改过、或者自动拟的标题：键 → 显示的名字 */
  names?: Record<string, string>
  /** 用户说过就放在这里的键，不再问 */
  kept?: string[]
  /** 改名后并进标准项的旧键 → 现在的键，网页上记住的对应关系还能用 */
  aka?: Record<string, string>
  /** 1.1 及以前的来源，只有名字 */
  source?: string
}

export type Kind = 'person' | 'org'

/** AI 的一处改动，已经写进资料。set 改一个字段，add 新增一条，del 删掉一条（snap 是删掉的内容） */
export interface Change { id: string; from: From; at: number; kind: 'set' | 'add' | 'del'; group: string; key?: string; old?: string; now?: string; snap?: Group; /** 改动前的来源，全部拒绝时还原 */ was?: From[]; wasSrc?: From }
/** 模型提出的问题 */
export interface Doubt { q: string; options: string[]; multi?: boolean; /** 相关的原文 */ about?: string }
/** 等用户回答的问题。fix 为两处说法冲突，选了就直接改；hold 为主人对不上、先没存的内容 */
export interface Ask extends Doubt { id: string; from: From; at: number; say?: string; fix?: { group: string; key: string; current: string; incoming: string }; hold?: Extraction; /** 问要不要把这个网页加进连接器：读到的内容先留着，加入后拿它比较有没有更新 */ join?: Source; /** 不知道要看哪份文件：选好后带着原话去看，ids 与 options 一一对应 */ read?: { text: string; ids: string[] }; /** 回答的是这一条的名称，例如有效期是哪份证件的 */ name?: string; /** 放错地方的一项该归到哪里：to 与 options 一一对应，是条目 id、new:类型、keep 或 del */ move?: { key: string; to: string[] } }

/** 一个用户（一份身份）：某个人，或一家公司、一个机构。同一个人可以有几份 */
export interface Vault {
  id: string
  /** 用户名，只给自己看，和资料里的姓名无关 */
  name: string
  kind: Kind
  /** 1.1 及以前的英文名，现在存在基本信息里 */
  nameEn?: string
  /** 头像底色 */
  color?: string
  /** 用户核对过的翻译：原文 → 另一种语言 */
  en?: Record<string, string>
  /** 模型翻译的、用户还没核对的，先记着免得重复花 token */
  draft?: Record<string, string>
  /** 名称还没定，等第一份资料来命名 */
  unnamed?: boolean
  /** 用户改过的分区标题：类型 → 标题 */
  titles?: Partial<Record<GroupType, string>>
  groups: Group[]
  /** 用户建的文件夹，空的也留着 */
  folders?: string[]
  /** AI 改过、等用户接受或拒绝的地方 */
  changes?: Change[]
  /** AI 拿不准、等用户回答的问题 */
  asks?: Ask[]
  createdAt: number
  updatedAt: number
}

export type DocStatus = 'staged' | 'pending' | 'parsing' | 'done' | 'error' | 'stored'

export interface Conflict { group: string; key: string; current: string; incoming: string }

/** 用户资料里的原始文件，blob 存在 IndexedDB，填表时可直接作为附件上传 */
export interface Doc {
  id: string
  vaultId: string
  name: string
  mime: string
  size: number
  hash: string
  blob: Blob
  category: string
  /** 放在哪个文件夹，如「证件/身份证」 */
  folder?: string
  /** 已经按类别放过一次，或用户自己放过，不再自动挪 */
  filed?: boolean
  /** 文件的中英文短名，如「简历」/「Resume」，与姓名组成上传用的文件名 */
  title: string
  titleEn?: string
  /** 用户改过的上传文件名（不含后缀） */
  file?: string
  fileEn?: string
  /** 用户写给 AI 的说明 */
  remark?: string
  /** 只解析、不留原件 */
  once?: boolean
  /** 原件已经删掉，只剩待确认的内容 */
  gone?: boolean
  status: DocStatus
  error?: string
  /** 1.1 及以前的冲突，现在统一放在 Vault.asks */
  conflicts?: { key: string; current: string; incoming: string }[]
  /** 文件上的姓名与用户资料不一致时，先存在这里等用户确认 */
  held?: Extraction
  /** 文件上写的是另一个人的姓名，文件名用这个 */
  who?: { name: string; nameEn?: string }
  /** 用户确认过：姓名虽不同，就是这个用户的 */
  same?: boolean
  createdAt: number
}
export type DocMeta = Omit<Doc, 'blob'>

export interface Extraction {
  kind: Kind
  category: string
  title: string
  titleEn: string
  nameEn: string
  groups: (Omit<Group, 'id' | 'source' | 'from'> & { /** 和现有的哪一条是同一件事，如 education.0 */ same?: string })[]
  asks?: Doubt[]
}

// ---- 页面字段 ----
export type FieldKind = 'text' | 'long' | 'select' | 'combo' | 'radio' | 'checkbox' | 'date' | 'file'

export interface PageField {
  /** `${frameId}:${n}`，n 由页面脚本分配 */
  id: string
  kind: FieldKind
  label: string
  /** 所在区块标题，如「教育经历」 */
  section: string
  name: string
  placeholder: string
  autocomplete: string
  /** input 的 type：email / tel / url / date / month ... */
  inputType: string
  options: string[]
  required: boolean
  maxLength: number
  accept: string
  /** 上传框旁边的说明文字，用来判断要哪份文件 */
  hint?: string
  /** 当前值；为空或由本扩展填入时才会被覆盖 */
  value: string
  ours: boolean
  /** 这个值是网页自己放进去的：linked 为选了上一级后自动带出，first 为下拉框默认停在第一项 */
  auto?: 'linked' | 'first'
}

export interface PageInfo {
  /** 本次加载的标识，刷新后会变 */
  load: number
  host: string
  path: string
  title: string
  heading: string
  /** 页面上关于用什么语言填写的说明 */
  rules?: string[]
}

/** 「添加一段」的按钮：点一下多出一段经历 */
export interface Adder { id: string; type: GroupType; /** 看不出加的是哪一类，type 不算数 */ loose?: boolean; /** 按钮和它所在区块的文字 */ title?: string; /** 这一块里已经写成文字的内容，用来看哪几段已经保存过 */ text: string; /** 被弹窗挡住，现在不能点 */ off?: boolean }
/** 页面上框的颜色：绿的填好了，橙的等确认，红的没填上 */
export type Mark = 'ok' | 'ask' | 'none'

/** 随填写一并交给页面脚本，用户改动字段时原样带回 */
export interface Track { fieldId: string; sig: string; label: string; ref?: string; /** ref 指的是哪一条。条目的先后会变，靠它认准 */ gid?: string; /** 要求英文的字段 */ en?: boolean }

/** 填入指令。value 用于普通字段；docId 用于文件字段 */
export interface FillPlan {
  fieldId: string
  value?: string
  docId?: string
  /** 用户资料引用，如 basic.email、education.0.school；AI 撰写的内容没有引用 */
  ref?: string
  confidence: number
  by: 'memory' | 'rule' | 'ai' | 'mcp'
  /** 已经填上，但请用户看一眼的原因 */
  check?: string
  /** 由资料里的这句话翻译而来 */
  from?: string
}
/** 拿不准时给用户选的一项。ref 为它在资料里的依据 */
export interface Choice { value: string; ref?: string; /** 上传框推荐的文件 */ doc?: string; /** 这是哪一份的，例如护照 */ note?: string }

export interface ApplyItem { fieldId: string; value?: string; file?: { name: string; mime: string; data: string }; review: boolean; /** 上传框被页面换掉时，按标签找回来 */ like?: string }
/** options：点开自定义下拉框后看到的选项，没选中时用来再匹配一次 */
export interface ApplyResult { fieldId: string; ok: boolean; shown: string; options?: string[]; why?: string }

/** ask 为拿不准：有 value 的已经填上、等用户看一眼，没有的等用户从 choices 里选 */
export type Outcome = 'filled' | 'ask' | 'empty'
export interface FillResult {
  field: PageField
  outcome: Outcome
  value?: string
  note?: string
  ref?: string
  choices?: Choice[]
  /** 由资料里的这句话翻译而来 */
  from?: string
}

// ---- 设置 ----
export type Protocol = 'openai' | 'anthropic'
/** 一个接口地址。models 是从接口取回的列表，at 为取回时间。本机的模型服务可以没有 apiKey */
export interface Provider { id: string; protocol: Protocol; baseUrl: string; apiKey: string; models: string[]; /** 列表里没有、用户手动输入过的 */ typed?: string[]; at?: number }
/** active 是上一次使用的模型，写作 `${providerId}|${model}` */
export interface ModelSettings { active: string; providers: Provider[] }

export type TaskKind = 'fill' | 'parse' | 'edit' | 'mcp' | 'analyze' | 'clip' | 'test'
export interface UsageEntry {
  at: number
  task: TaskKind
  model: string
  /** 发生在哪个站点或哪份文件 */
  target: string
  input: number
  cached: number
  output: number
}

/** 连接器里会写入的工具，写入前由程序按参数表拼好 */
/** 能往已有内容里写的工具。args 是这个工具里各个参数叫什么 */
export type UseKind = 'append' | 'replace' | 'attach' | 'db' | 'rows' | 'row' | 'rowEdit'
export interface Use { name: string; args: Partial<Record<'page' | 'body' | 'file' | 'mime' | 'data' | 'db' | 'row' | 'values' | 'limit', string>> }
export interface WriteTool { name: string; props: Record<string, { type?: unknown; items?: unknown }>; required: string[] }

/** 连接器，属于某个用户。web 为普通网页，正文缓存在 text */
export interface Source {
  id: string
  vaultId: string
  kind: 'mcp' | 'web'
  text?: string
  /** 最近一次读取或整理的时间 */
  at?: number
  name: string
  url: string
  token: string
  /** OAuth 登录得到的续期信息 */
  oauth?: { clientId: string; tokenEndpoint: string; refreshToken: string; expiresAt: number }
  searchTool: string
  searchArg: string
  readTool: string
  readArg: string
  tools: string[]
  /** 列出空间、列出页面的工具，用来建目录 */
  spacesTool?: string
  listTool?: string
  listArg?: string
  writes?: WriteTool[]
  uses?: Partial<Record<UseKind, Use>>
  /** 网页要登录后才能看，用浏览器里的登录状态读取 */
  signedIn?: boolean
  /** 导入来的连接器不带授权，要重新连接 */
  offline?: boolean
  /** 什么时候更新目录或网页内容：正数为隔几天，-1 每次打开浏览器，-2 每次使用插件，0 只手动。没有时按 7 天 */
  every?: number
  /** 上次更新成功、上次尝试的时间，和失败的原因 */
  seen?: number
  tried?: number
  trouble?: string
  /** 上次整理之后内容有变化 */
  news?: boolean
  /** 上次整理页面时选的位置 */
  dest?: string
}

/** 连接器的目录：大概有哪些内容，找东西时直接去读 */
export interface IndexItem { id: string; title: string; parent?: string; space?: string; /** 不写就是普通页面 */ kind?: 'folder' | 'database' | 'row'; icon?: string; /** 读过之后记下的一句话 */ sum?: string }
export interface SourceIndex { at: number; spaces: { id: string; name: string }[]; items: IndexItem[] }

/** 页面上被用户改过的值，等待存入用户资料 */
export interface Edit { host: string; sig: string; label: string; long: boolean; value: string; ref?: string; gid?: string; en?: boolean; vaultId: string }

/** 网页里的填写窗口要做什么 */
export interface WidgetRequest { mode: 'fill' | 'pick'; go?: boolean; field?: PageField; at: number }
