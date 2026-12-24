// 字段概念表：标准键 ↔ 中英文写法。匹配、解析结果归一化和管理界面都以此为准。
import type { GroupType, Kind } from './types.ts'
import { norm } from './text.ts'

export interface Concept {
  key: string
  type: GroupType
  zh: string
  re: RegExp
  /** 只有处于对应区块（教育经历、工作经历……）里才成立的通用词 */
  generic?: boolean
}

const c = (type: GroupType, key: string, zh: string, re: RegExp, generic = false): Concept => ({ type, key, zh, re, generic })

// 顺序即优先级：越具体越靠前。正则作用于「小写、保留空格」的标签文本
export const CONCEPTS: Concept[] = [
  // 证件：每份一条。有效期、签发日期必须说清是哪一份的，见 match.ts
  c('document', 'title', '证件名称', /证件名称/),
  c('document', 'number', '号码', /^号码$/),
  c('document', 'issueDate', '签发日期', /(身份证|护照|证件|passport|identity|identif|\bid\b).{0,16}(签发|发证|颁发|issu)\S{0,3}.{0,4}(日期|时间|日|date)?|(签发|发证)(日期|时间)|date of issue|issu(e|ed|ing|ance) date/),
  c('document', 'expiryDate', '有效期至', /((身份证|护照|证件|passport|identity|identif|\bid\b).{0,16})?(有效(期限?|日期|截止)(截?止|至)?(日期|时间)?|到期(日期?|时间)|失效日期|expir\w*( date)?|valid (until|till|thru|through|to)|validity)/),
  c('document', 'issuer', '签发机关', /(签发|发证)(机关|机构|单位|地点?)|issuing (authority|office|body|place)|place of issue/),
  // 基本信息
  c('basic', 'nameEn', '英文名', /英文(姓)?名|姓名拼音|拼音|english name|name in english/),
  c('basic', 'lastName', '姓', /^姓(氏)?$|last ?name|family ?name|surname/),
  c('basic', 'firstName', '名', /^名(字)?$|first ?name|given ?name|forename/),
  c('basic', 'phoneCode', '手机区号', /区号|国家代码|country ?code|dial(ing)? ?code|phone ?code/),
  c('basic', 'email', '邮箱', /邮箱|电子邮件|邮件地址|e-?mail( address)?/),
  c('basic', 'phone', '手机号', /手机|联系电话|电话号?码?$|联系方式|移动电话|phone|mobile|\btel\b|telephone|cell/),
  c('basic', 'gender', '性别', /性别|gender|\bsex\b/),
  c('basic', 'birthday', '出生日期', /出生(日期|年月|时间)|生日|birth ?(day|date)|date of birth|\bdob\b/),
  c('basic', 'age', '年龄', /年龄|周岁|\bage\b/),
  c('basic', 'idType', '证件类型', /证件(类型|类别|种类)|id ?type|document type|type of (id\b|identif)|identif\w+ (document )?type/),
  c('basic', 'idNumber', '证件号码', /身份证|证件号|id ?(card|number|no\b)|national id|identif\w+ (document )?(number|no\b)/),
  c('basic', 'passport', '护照号', /护照|passport/),
  c('basic', 'nationality', '国籍', /国籍|nationality|citizen/),
  c('basic', 'ethnicity', '民族', /民族|ethnic/),
  c('basic', 'politics', '政治面貌', /政治面貌|political/),
  c('basic', 'marriage', '婚姻状况', /婚姻|婚否|marital/),
  c('basic', 'nativePlace', '籍贯', /籍贯|native place|出生地|place of birth/),
  c('basic', 'hukou', '户口所在地', /户(口|籍)(.{0,3}(所在|登记))?(地址|地)?|hukou/),
  c('basic', 'height', '身高', /身高|height/),
  c('basic', 'weight', '体重', /体重|weight/),
  c('basic', 'wechat', '微信号', /微信|wechat|weixin/),
  c('basic', 'qq', 'QQ', /\bqq\b|qq号/),
  c('basic', 'github', 'GitHub', /github/),
  c('basic', 'linkedin', 'LinkedIn', /linkedin|领英/),
  c('basic', 'homepage', '个人主页', /个人(主页|网站|网址)|博客|作品集|home ?page|personal (web)?site|website|portfolio|blog/),
  c('basic', 'postcode', '邮编', /邮(政)?编(码)?|post(al)? ?code|\bzip\b/),
  c('basic', 'expectedSalary', '期望薪资', /(期望|意向|expected|desired).{0,6}(薪|工资|salary|compensation)/),
  c('basic', 'expectedCity', '期望城市', /(期望|意向|目标|preferred|desired).{0,6}(城市|地点|地区|city|location)/),
  c('basic', 'availableDate', '到岗时间', /到岗|入职时间|可入职|available (from|date)|start working|earliest start/),
  c('basic', 'homeAddress', '家庭住址', /家庭.{0,3}(住|地)址|家庭所在地|(home|permanent|family) (mailing )?address/),
  c('basic', 'address', '通讯地址', /(通讯|联系|居住|详细|收货|邮寄|现住)(地)?址|^地址$|street|(?<!\b(school|university|institution|college|company|employer|office|bank|web|ip)('s)?\s)address/),
  c('basic', 'province', '省份', /^省(份)?$|所在省|province|^state$/),
  c('basic', 'city', '现居城市', /现居|(?<![校院司位构口籍])所在(城市|地)|居住(城市|地)|常住|^城市$|current (city|location)|^city$|^location$|(place|city) of residence|(current|permanent) residence|residential (address|region)/),
  c('basic', 'country', '国家/地区', /^国家|所在国|国家.?地区|^country/),
  c('basic', 'summary', '自我介绍', /自我(介绍|评价|描述)|个人(简介|介绍|评价|总结|优势)|self.?(intro|evaluation|description)|about (you|me|yourself)|\bbio\b|personal (summary|statement)/),
  c('basic', 'hobbies', '兴趣爱好', /兴趣|爱好|特长|hobb/),
  c('basic', 'name', '姓名', /name in chinese|chinese (full )?name|中文(姓)?名|姓名|真实姓名|名字|称呼|联系人$|full ?name|your ?name|legal name|^name$|applicant name/),

  // 教育
  c('education', 'address', '学校地址', /(学校|院校|学院|school|university|college|institution)('s)?.{0,3}(地址|address)/),
  c('education', 'city', '学校所在地', /(学校|院校)所在(地|城市)/),
  c('education', 'school', '学校', /学校|院校|毕业院|就读(于|单位)|大学名|university|college|school|institution/),
  c('education', 'department', '学院', /学院|院系|系别|department|faculty/),
  c('education', 'degreeType', '学习形式', /学习形式|是否全日制|培养方式|study mode/),
  c('education', 'degree', '学历', /学历|学位|degree|education level|qualification/),
  c('education', 'major', '专业', /专业|major|field of study|discipline|程序.?方向/),
  c('education', 'gpa', 'GPA', /\bgpa\b|绩点|平均分|成绩$/),
  c('education', 'rank', '专业排名', /排名|\brank/),
  c('education', 'courses', '主修课程', /课程|course/),
  c('education', 'startDate', '入学时间', /入学|enrol/),
  c('education', 'endDate', '毕业时间', /毕业(时间|日期|年)|graduat/),
  c('education', 'studentId', '学号', /学号|student (id|no|number)/),
  c('education', 'advisor', '导师', /导师|advisor|supervisor/),

  // 工作 / 实习（work 与 internship 共用键）
  c('work', 'address', '单位地址', /(公司|单位|工作|办公|employer|company|office|work\w*)('s)?.{0,3}(地址|address)/),
  c('work', 'city', '工作地点', /工作(地点|城市)|work(ing)? (location|city)/),
  c('work', 'organization', '公司/单位', /公司|单位|雇主|企业|实习(单位|机构)|^机构名称|company|employer|organi[sz]ation/),
  c('work', 'role', '职位', /职位|职务|岗位|担任|job title|position|\btitle\b|\brole\b/),
  c('work', 'department', '部门', /部门|department|team/),
  c('work', 'description', '工作内容', /(工作|实习)(内容|描述|职责|经历描述|业绩)|responsibilit|job description/),
  c('work', 'reference', '证明人', /证明人/),

  // 项目 / 科研
  c('project', 'title', '项目名称', /项目名|project (name|title)|^project$/),
  c('project', 'role', '项目角色', /项目(角色|职责|职务)|project role/),
  c('project', 'link', '项目链接', /项目(链接|地址|网址)|project (url|link)/),
  c('project', 'description', '项目描述', /项目(描述|介绍|内容|简介|成果)|project description/),
  c('research', 'title', '课题名称', /课题|研究(题目|项目)/),

  // 考试：每场一条
  c('exam', 'title', '考试名称', /(考试|测试)(名称|类型|类别|种类|项目)|(test|exam\w*) (type|name|taken)|(type|name) of (the )?(english )?(\w+ )?(test|exam)|english (test|exam\w*)$|(language|proficiency) test$/),
  c('exam', 'listening', '听力', /听力|listening/),
  c('exam', 'reading', '阅读', /阅读(?!并)|reading/),
  c('exam', 'writing', '写作', /写作|writing/),
  c('exam', 'speaking', '口语', /口语|speaking/),
  c('exam', 'score', '总分', /总分|考试成绩|分数|(overall|total|test|exam|toefl|ielts|gre|gmat|pte|cet-?[46]) (score|band|result)|(托福|雅思|四级|六级).{0,3}(总分|分数|成绩)|band score|^scores?$/),
  c('exam', 'resultDate', '出分日期', /(results?|scores?)( (release|report|issue)d?)? date|date of (the )?(results?|scores?)|出分(日期|时间)?|成绩(公布|发布|出具)(日期|时间)?/),
  c('exam', 'appointment', '预约号', /appointment (no\b|number|id\b)|预约(编?号|号码)/),
  c('exam', 'date', '考试日期', /考试(日期|时间)|(test|exam\w*) date|date of (the )?(test|exam\w*)/),
  c('exam', 'number', '准考证号/成绩单编号', /准考证|成绩单编号|(test report form|trf|registration|candidate|test|exam\w*) (no\b|number|id\b)/),

  // 奖项 / 证书 / 论文 / 语言 / 技能 / 家庭
  c('award', 'title', '奖项名称', /(获奖|奖项|奖励|荣誉|竞赛|奖学金)(名称|经历|情况)?|award|honou?r|scholarship/),
  c('award', 'date', '获奖时间', /获奖(时间|日期)|date awarded/),
  c('award', 'level', '奖项级别', /(获奖|奖项|奖励)?(级别|等级)|award level/),
  c('certificate', 'title', '证书名称', /证书(名|$)|资格证|certificat|licen[sc]e/),
  c('certificate', 'number', '证书编号', /证书(编号|号)|(certificate|licen[sc]e) (no\b|number|id\b)/),
  c('publication', 'title', '论文题目', /论文(题目|标题|名称)|title of (the )?(publication|paper|article|work)|(paper|article|publication) title|论文|发表|publication/),
  c('publication', 'venue', '期刊/会议', /(发表|出版|期刊|会议|刊物|论文).{0,2}(刊物|期刊|会议|名称)|期刊|会议名|刊物|刊名|出版社|出版商|journal|conference|venue|publisher/),
  c('publication', 'authors', '作者', /作者|author/),
  c('language', 'language', '语种', /语种|外语|语言(名称|种类|$)|^languages?$/),
  c('language', 'level', '语言水平', /(语言|外语|英语)(水平|能力|等级|成绩)|四六级|cet|toefl|ielts|雅思|托福|proficiency/),
  c('skill', 'items', '技能', /技能|skill|擅长|技术栈/),
  c('family', 'name', '家属姓名', /(家庭成员|家属|亲属)(姓名)?/),
  c('family', 'relation', '关系', /与本人关系|关系$|relationship/),

  // 需要区块语境的通用词
  c('other', 'startDate', '开始时间', /开始|起始|^从$|\bstart|^from$|begin/, true),
  c('other', 'endDate', '结束时间', /结束|截止|终止|至今|^至$|^到$|\bend\b|end ?date|^to$|finish/, true),
  c('other', 'date', '时间', /时间|日期|年月|\bdate\b|period|duration/, true),
  c('other', 'description', '描述', /描述|说明|内容|职责|详情|description|details|summary/, true),
  c('other', 'title', '名称', /名称|标题|\bname\b|title/, true),
  c('other', 'city', '地点', /地点|城市|location|city/, true),
  c('other', 'address', '地址', /地址|address/, true),
  c('other', 'country', '国家/地区', /国家|country|territory/, true),
  c('other', 'province', '省份', /省份|province/, true),
  c('other', 'postcode', '邮编', /邮编|post(al)? ?code/, true),
  c('other', 'link', '链接', /链接|网址|url|link/, true),
  c('other', 'level', '级别', /级别|等级|level/, true),
  c('other', 'role', '角色', /角色|role/, true),
  c('other', 'issuer', '颁发机构', /颁发|授予|发证|issu/, true),
]

/** 公司、机构用的基本信息。name 是公司名而不是人名 */
export const ORG_CONCEPTS: Concept[] = [
  c('basic', 'nameEn', '英文名称', /英文(名|全称)|(company|business) name in english/),
  c('basic', 'creditCode', '统一社会信用代码', /信用代码|营业执照(号|编号)|注册号|税号|纳税人识别号|registration (no|number)|tax (id|number)|\bein\b/),
  c('basic', 'legalPerson', '法定代表人', /法人|法定代表人|legal representative/),
  c('basic', 'capital', '注册资本', /注册资(本|金)|registered capital/),
  c('basic', 'founded', '成立日期', /成立(日期|时间|年)|founded|incorporat|established/),
  c('basic', 'scope', '经营范围', /经营范围|主营业务|business scope/),
  c('basic', 'industry', '所属行业', /行业|industry|sector/),
  c('basic', 'size', '人员规模', /规模|员工(人)?数|人数|company size|employees/),
  c('basic', 'bank', '开户银行', /开户(行|银行)|bank name/),
  c('basic', 'bankAccount', '银行账号', /(银行|对公)?账(号|户)|bank account/),
  c('basic', 'contactTitle', '联系人职位', /职位|职务|job title/),
  c('basic', 'contactName', '联系人', /联系人|经办人|负责人|^姓名$|contact (name|person)|your name|full name/),
  c('basic', 'phone', '联系电话', /电话|手机|联系方式|phone|mobile|\btel\b/),
  c('basic', 'email', '邮箱', /邮箱|电子邮件|e-?mail( address)?/),
  c('basic', 'homepage', '官网', /官网|网站|网址|website|home ?page|\burl\b/),
  c('basic', 'regAddress', '注册地址', /注册地(址)?|registered address/),
  c('basic', 'address', '办公地址', /地址|address/),
  c('basic', 'postcode', '邮编', /邮(政)?编(码)?|post(al)? ?code|\bzip\b/),
  c('basic', 'summary', '简介', /(公司|企业|单位|机构)?(简介|介绍|概况)|about|description/),
  c('basic', 'name', '名称', /(公司|企业|单位|机构|组织|商户|店铺|供应商|客户)(全称|名称|名)?$|^(全称|名称)$|company|organi[sz]ation|business name|legal name|employer/),
]
export const conceptsFor = (kind: Kind) => (kind === 'org' ? ORG_CONCEPTS : CONCEPTS)

export const TYPE_LABEL: Record<GroupType, string> = {
  basic: '基本信息', document: '证件', education: '教育经历', work: '工作经历', internship: '实习经历', project: '项目经历',
  research: '科研经历', award: '获奖荣誉', certificate: '证书证明', publication: '论文成果', exam: '考试成绩', language: '语言能力',
  skill: '技能', family: '家庭成员', qa: '常用问答', other: '其他信息',
}

const SECTION_RE: [GroupType, RegExp][] = [
  ['family', /家庭|家属|亲属|family/],
  ['education', /教育|学历|学业|就读|education|academic (background|qualification|record|history|detail)|degrees? obtained/],
  ['internship', /实习|internship/],
  ['research', /科研|研究经历|课题|research/],
  ['project', /项目|project/],
  ['award', /获奖|奖项|奖励|荣誉|竞赛|award|honou?r/],
  ['certificate', /证书|资格|certificat|licen|(professional|vocational|other) qualification|^qualifications?$/],
  ['publication', /论文|著作|发表|publication/],
  ['exam', /考试成绩|考试信息|(语言|英语|标准化)考试|test scores?|exam(ination)?s?\b|(language|english) (proficiency )?tests?\b/],
  ['language', /语言能力|外语|languages?/],
  ['skill', /技能|skill/],
  ['work', /工作经[历验]|任职|从业|职业经历|\bwork(ing)?\b|(professional|employment) (experience|history|record)|\bemployment\b|experience/],
  ['basic', /基本信息|个人信息|联系(方式|信息)|求职意向|basic|personal (info|detail)|contact/],
]
export function sectionType(s: string): GroupType | null {
  const t = s.toLowerCase()
  // 「实习生申请表」是整张表的标题，不代表区块
  if (/申请|登记|报名|招聘|投递|application|registration|\bapply\b/.test(t)) return null
  return SECTION_RE.find(([, re]) => re.test(t))?.[0] ?? (examOf(s) ? 'exam' : null)
}

/** 界面与提示词里给键取中文名；自定义标签原样返回 */
export function keyLabel(type: GroupType, key: string, kind: Kind = 'person'): string {
  if (kind === 'org' && type === 'basic') return ORG_CONCEPTS.find((x) => x.key === key)?.zh ?? key
  const t = type === 'internship' ? 'work' : type
  return (
    CONCEPTS.find((x) => x.key === key && x.type === t) ??
    CONCEPTS.find((x) => x.key === key && x.type === 'other') ??
    CONCEPTS.find((x) => x.key === key)
  )?.zh ?? key
}

/** 各类型新增时默认给出的空字段 */
export const TEMPLATE: Record<GroupType, string[]> = {
  basic: ['name', 'phone', 'email', 'gender', 'birthday', 'city'],
  document: ['title', 'number', 'issueDate', 'expiryDate', 'issuer'],
  education: ['school', 'degree', 'major', 'startDate', 'endDate', 'gpa', 'city', 'address'],
  work: ['organization', 'role', 'startDate', 'endDate', 'city', 'address', 'description'],
  internship: ['organization', 'role', 'startDate', 'endDate', 'city', 'address', 'description'],
  project: ['title', 'role', 'startDate', 'endDate', 'description'],
  research: ['title', 'role', 'startDate', 'endDate', 'description'],
  award: ['title', 'level', 'date', 'issuer'],
  certificate: ['title', 'number', 'date', 'issuer'],
  publication: ['title', 'authors', 'venue', 'date', 'link'],
  exam: ['title', 'score', 'listening', 'reading', 'writing', 'speaking', 'date', 'resultDate', 'number', 'appointment', 'expiryDate'],
  language: ['language', 'level'],
  skill: ['items'],
  family: ['name', 'relation', 'phone', 'organization'],
  qa: ['question', 'answer'],
  other: ['title', 'description'],
}

/** 把「微信号」「WeChat」之类归一成标准键；认不出就保留原标签 */
export function canonicalKey(type: GroupType, label: string, kind: Kind = 'person'): string {
  const raw = label.trim()
  if (kind === 'org' && type === 'basic') {
    return ORG_CONCEPTS.find((k) => k.key === raw || norm(k.zh) === norm(raw))?.key ?? (raw.length > 8 ? raw : ORG_CONCEPTS.find((k) => k.re.test(raw.toLowerCase()))?.key ?? raw)
  }
  if (/^(question|answer)$/.test(raw)) return raw
  // 「籍贯（省）」只是其中一级，不能当成整个籍贯
  if (/（(国家|省|市|区县|街道|年|月|日|第 \d+ 个)）$/.test(raw)) return raw
  const t = type === 'internship' ? 'work' : type
  const known = (k: Concept) => k.type === t || (k.type === 'other' && type !== 'basic')
  const direct = CONCEPTS.find((k) => known(k) && (k.key === raw || norm(k.zh) === norm(raw)))
  if (direct) return direct.key
  if (TEMPLATE[type].includes(raw)) return raw
  // 带限定词的（紧急联系人电话）不能并进本人字段
  if (QUALIFIED.test(raw)) return raw
  if (raw.length > 8) {
    // 「Ethnic Group」「Mobile Phone Number」这样长一点但说的就是标准项的，也要认得
    const s = raw.toLowerCase().replace(/[(（【[].*?([)）】\]]|$)/g, ' ').replace(/\b(your|the|of|please|enter|input|select|applicant'?s?|personal|number|no|group|status|full)\b|请(输入|填写|选择)|您的?|你的?/g, ' ').trim()
    const size = s.replace(/[^a-z\u4e00-\u9fff]/g, '').length
    if (!size || /[?？]|是否|吗/.test(raw)) return raw
    return CONCEPTS.find((k) => k.type === t && (s.match(k.re)?.[0].replace(/[^a-z\u4e00-\u9fff]/g, '').length ?? 0) / size >= 0.6)?.key ?? raw
  }
  return CONCEPTS.find((k) => k.type === t && k.re.test(raw.toLowerCase()))?.key ?? raw
}

/** 是不是标准项 */
export const isKnown = (type: GroupType, key: string, kind: Kind = 'person') => keyLabel(type, key, kind) !== key

/** 说的是别人，不是本人 */
export const QUALIFIED =
  /紧急|父|母|配偶|家长|监护|推荐人|导师|证明人|领队|队长|负责人|内推|介绍人|公司(邮箱|电话|地址)|单位(电话|地址)|emergency|referee|reference|referr|parent|father|mother|spouse|guardian|supervisor|manager/i

/** 公司填表时，只有这些才算「别人」 */
export const QUALIFIED_ORG = /紧急|父|母|配偶|家长|推荐人|证明人|emergency|referee|referr/i

/** 说的是哪一种考试。托福的成绩不能填到雅思的框里 */
const EXAMS: [string, RegExp][] = [
  ['托福', /托福|toefl/i], ['雅思', /雅思|ielts/i], ['GRE', /\bgre\b/i], ['GMAT', /\bgmat\b/i], ['PTE', /\bpte\b|pearson test/i], ['多邻国', /多邻国|duolingo/i],
  ['大学英语六级', /(大学)?英语六级|六级|cet[-\s]?6|college english test.{0,8}(6|six)/i], ['大学英语四级', /(大学)?英语四级|四级|cet[-\s]?4|college english test.{0,8}(4|four)/i],
  ['剑桥英语', /剑桥(英语|商务)|cambridge english|\b(cae|cpe|fce)\b/i], ['SAT', /\bsat\b/i], ['日语能力考', /日语能力|\bjlpt\b/i], ['普通话水平测试', /普通话/],
]
/** 同时说了两种的（托福/雅思成绩）不算说清楚 */
export const examOf = (s: string): string | null => { const xs = EXAMS.filter(([, re]) => re.test(s)); return xs.length === 1 ? xs[0][0] : null }

/** 说的是哪一份证件。有效期、签发日期只有知道是哪份的才有用 */
const PAPERS: [string, RegExp][] = [
  ['护照', /护照|passport/i], ['港澳通行证', /港澳|往来港|hong ?kong.{0,12}permit/i], ['台湾通行证', /台湾.{0,4}通行证|往来台湾/i], ['居留许可', /居留|residence permit/i], ['签证', /签证|\bvisa\b/i],
  ['驾驶证', /驾驶证|驾照|driv\w+ licen/i], ['社保卡', /社保卡/i], ['学生证', /学生证|student (id|card)/i], ['居民身份证', /身份证(?!件)|(identity|\bid) card|national id|resident id/i],
]
export const PAPER_NAMES = ['居民身份证', '护照', '港澳通行证']
/** 基本信息里的几块，各是说什么的 */
const PARTS: [string, RegExp][] = [
  ['联系方式', /^(phone|phoneCode|email|wechat|qq|github|linkedin|homepage)$|电话|邮箱/],
  ['现居地', /^(country|province|city|区县|街道|address|homeAddress|postcode)$|现居|居住(地|城市)/],
  ['籍贯与户口', /^(nativePlace|hukou)$|籍贯|户口|户籍|出生地/],
  ['求职意向', /^(expected\w+|availableDate)$|期望|意向/],
  ['身份', /^(name\w*|lastName|firstName|gender|birthday|age|nationality|ethnicity|politics|marriage|id\w+|passport|height|weight)$/],
]
export const BASIC_PARTS = ['身份', '联系方式', '现居地', '籍贯与户口', '求职意向', '其他'] as const
export const basicPart = (key: string, name: string): (typeof BASIC_PARTS)[number] => {
  const k = key.replace(/^~/, '')
  return (PARTS.find(([, re]) => re.test(k))?.[0] ?? PARTS.find(([, re]) => re.test(name))?.[0] ?? '其他') as (typeof BASIC_PARTS)[number]
}
export const paperOf = (s: string): string | null => PAPERS.find(([, re]) => re.test(s))?.[0] ?? null
