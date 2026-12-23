// 全项目共享的数据类型

export type GroupType =
  | 'basic' | 'education' | 'work' | 'internship' | 'project' | 'research'
  | 'award' | 'certificate' | 'publication' | 'language' | 'skill' | 'family' | 'qa' | 'other'

/** 一组信息：基本信息一组；每段教育/实习/获奖各一组。fields 的键是标准键（见 concepts.ts）或中文自定义标签。 */
export interface Group {
  id: string
  type: GroupType
  fields: Record<string, string>
  /** type 为 other 时的小标题，由模型拟定，如「资质证书」「产品」 */
  section?: string
  /** 来源：文件名、数据源名 */
  source?: string
}

export type Kind = 'person' | 'org'

/** 一个用户：某个人，或一家公司、一个机构 */
export interface Vault {
  id: string
  name: string
  kind: Kind
  /** 英文名或拼音，用于英文文件名 */
  nameEn?: string
  /** 名称还没定，等第一份资料来命名 */
  unnamed?: boolean
  groups: Group[]
  createdAt: number
  updatedAt: number
}

export type DocStatus = 'pending' | 'parsing' | 'done' | 'error' | 'stored'

export interface Conflict { key: string; current: string; incoming: string }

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
  /** 文件的中英文短名，如「简历」/「Resume」，与姓名组成上传用的文件名 */
  title: string
  titleEn?: string
  status: DocStatus
  error?: string
  conflicts?: Conflict[]
  /** 文件上的姓名与用户资料不一致时，先存在这里等用户确认 */
  held?: Extraction
  createdAt: number
}
export type DocMeta = Omit<Doc, 'blob'>

export interface Extraction {
  kind: Kind
  category: string
  title: string
  titleEn: string
  nameEn: string
  groups: Omit<Group, 'id' | 'source'>[]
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
  /** 当前值；为空或由本扩展填入时才会被覆盖 */
  value: string
  ours: boolean
}

export interface PageInfo {
  /** 本次加载的标识，刷新后会变 */
  load: number
  host: string
  path: string
  title: string
  heading: string
}

/** 随填写一并交给页面脚本，用户改动字段时原样带回 */
export interface Track { fieldId: string; sig: string; label: string; ref?: string }

/** 填入指令。value 用于普通字段；docId 用于文件字段 */
export interface FillPlan {
  fieldId: string
  value?: string
  docId?: string
  /** 用户资料引用，如 basic.email、education.0.school；AI 撰写的内容没有引用 */
  ref?: string
  confidence: number
  by: 'memory' | 'rule' | 'ai' | 'mcp'
}

export interface ApplyItem { fieldId: string; value?: string; file?: { name: string; mime: string; data: string }; review: boolean }
export interface ApplyResult { fieldId: string; ok: boolean; shown: string }

export type Outcome = 'filled' | 'review' | 'empty'
export interface FillResult {
  field: PageField
  outcome: Outcome
  value?: string
  note?: string
  ref?: string
}

// ---- 设置 ----
export type Protocol = 'openai' | 'anthropic'
/** 一个接口地址，可以挂多个模型 */
export interface Provider { id: string; protocol: Protocol; baseUrl: string; apiKey: string; models: string[] }
/** active 为 `${providerId}|${model}` */
export interface ModelSettings { active: string; providers: Provider[] }

export type TaskKind = 'fill' | 'parse' | 'edit' | 'mcp' | 'analyze' | 'test'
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

/** 数据源，属于某个用户。web 为普通网页，正文缓存在 text */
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
}

/** 页面上被用户改过的值，等待存入用户资料 */
export interface Edit { host: string; sig: string; label: string; long: boolean; value: string; ref?: string; vaultId: string }

/** 网页里的填写窗口要做什么 */
export interface WidgetRequest { mode: 'fill' | 'pick'; go?: boolean; field?: PageField; at: number }
