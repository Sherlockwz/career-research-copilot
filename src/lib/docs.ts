// 从文件里取出文字；没有文字层的（扫描件、照片）转成压缩后的图片交给视觉模型
import { strFromU8, unzipSync } from 'fflate'
import type { ImagePart } from './llm.ts'

export interface DocContent { text: string; images: ImagePart[]; note?: string }

const MAX_SCAN_PAGES = 24
/** 图片长边的像素。再大只会更慢，字已经看得清 */
const SIDE = 1680
export interface Reader { signal?: AbortSignal; on?: (s: string) => void }
const decode = (s: string) =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([\da-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, '&')
export const tidy = (s: string) => s.replace(/\r/g, '').replace(/[ \t\u00a0\u3000]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{2,}/g, '\n').trim()

/** docx / pptx / xlsx 都是 zip 包里的 XML，直接取文字即可 */
export function officeText(bytes: Uint8Array, ext: string): string {
  const want = { docx: /^word\/(document|header\d*|footer\d*)\.xml$/, pptx: /^ppt\/slides\/slide\d+\.xml$/, xlsx: /^xl\/(sharedStrings|worksheets\/sheet\d+)\.xml$/ }[ext]!
  const files = unzipSync(bytes, { filter: (f) => want.test(f.name) })
  const num = (s: string) => +(s.match(/(\d+)\.xml$/)?.[1] ?? 0)
  const names = Object.keys(files).sort((a, b) => num(a) - num(b))
  if (ext === 'xlsx') {
    const strings = [...(files['xl/sharedStrings.xml'] ? strFromU8(files['xl/sharedStrings.xml']) : '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => decode([...m[1].matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map((t) => t[1]).join('')))
    return names.filter((n) => n.includes('worksheets')).map((n) =>
      [...strFromU8(files[n]).matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)].map((row) =>
        [...row[1].matchAll(/<c([^>]*)>([\s\S]*?)<\/c>/g)].map(([, attr, body]) => {
          const v = body.match(/<v>([^<]*)<\/v>/)?.[1] ?? body.match(/<t[^>]*>([^<]*)<\/t>/)?.[1] ?? ''
          return /t="s"/.test(attr) ? strings[+v] ?? '' : decode(v)
        }).filter(Boolean).join(' | ')).filter(Boolean).join('\n')).join('\n')
  }
  return names.map((n) => decode(
    strFromU8(files[n]).replace(/<w:tab\/>|<w:br\/>|<a:br\/>/g, ' ').replace(/<\/w:tc>/g, ' | ').replace(/<\/(w:p|a:p|w:tr)>/g, '\n').replace(/<(w:instrText|w:delText)[^>]*>[^<]*<\/\1>/g, '').replace(/<[^>]+>/g, ''),
  )).join('\n')
}

async function shrink(source: CanvasImageSource, w: number, h: number): Promise<ImagePart> {
  const k = Math.min(1, SIDE / Math.max(w, h))
  const c = new OffscreenCanvas(Math.round(w * k), Math.round(h * k))
  const g = c.getContext('2d')!
  g.fillStyle = '#fff'
  g.fillRect(0, 0, c.width, c.height)
  g.drawImage(source, 0, 0, c.width, c.height)
  const bytes = new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: 0.92 })).arrayBuffer())
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return { mime: 'image/jpeg', data: btoa(s) }
}

/** 把 PDF 里一小块一小块的文字接起来。真有空隙才加空格，不把一个词拆成一个一个字 */
export function joinItems(items: readonly object[]): string {
  let out = ''
  let end: { x: number; y: number; h: number } | undefined
  for (const it of items as { str?: string; hasEOL?: boolean; width?: number; height?: number; transform?: number[] }[]) {
    if (it.str === undefined) continue
    const [x, y, h] = [it.transform?.[4] ?? 0, it.transform?.[5] ?? 0, it.height || 10]
    if (it.str && end && !/\s$/.test(out) && !/^\s/.test(it.str) && (Math.abs(y - end.y) > h * 0.6 || x - end.x > h * 0.2 || x < end.x - h)) out += ' '
    out += it.str
    if (it.str) end = { x: x + (it.width ?? 0), y, h }
    if (it.hasEOL) { out += '\n'; end = undefined }
  }
  // 两端对齐、加了字距的中文，字和字之间会被认成有空格
  const cjk = '[\\u3400-\\u9fff\\u3000-\\u303f\\uff00-\\uffef]'
  return out.split('\n').map((l) => (new RegExp(`${cjk} ${cjk} ${cjk}`).test(l) && (l.match(new RegExp(`(?<=${cjk}) (?=${cjk})`, 'g'))?.length ?? 0) > (l.match(new RegExp(cjk, 'g'))?.length ?? 0) * 0.4 ? l.replace(new RegExp(`(?<=${cjk}) (?=${cjk})`, 'g'), '') : l)).join('\n')
}

/** 整页一个颜色的是空白页，不用看 */
function blank(c: HTMLCanvasElement): boolean {
  const s = new OffscreenCanvas(48, 48)
  const g = s.getContext('2d', { willReadFrequently: true })!
  g.drawImage(c, 0, 0, 48, 48)
  const d = g.getImageData(0, 0, 48, 48).data
  let [lo, hi] = [255, 0]
  for (let i = 0; i < d.length; i += 4) { const y = (d[i] + d[i + 1] + d[i + 2]) / 3; lo = Math.min(lo, y); hi = Math.max(hi, y) }
  return hi - lo < 6
}

async function readPdf(file: Blob, { signal, on }: Reader): Promise<DocContent> {
  const pdfjs = await import('pdfjs-dist')
  pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default
  const dir = chrome.runtime.getURL('pdfjs/')
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), cMapUrl: `${dir}cmaps/`, cMapPacked: true, standardFontDataUrl: `${dir}standard_fonts/`, wasmUrl: `${dir}wasm/` })
  const pdf = await task.promise.catch((e: Error) => { throw new Error(e.name === 'PasswordException' ? 'PDF 有密码，请先解除密码' : 'PDF 无法打开，文件可能已损坏') })
  try {
    const parts: string[] = []
    // 逐页判断：几乎没有文字的页是扫描件或图片，转成图片看
    const scans: number[] = []
    for (let i = 1; i <= pdf.numPages; i++) {
      signal?.throwIfAborted()
      const page = await pdf.getPage(i)
      const { items } = await page.getTextContent()
      const t = joinItems(items)
      parts.push(t)
      // 看过的页不留在内存里
      page.cleanup()
      if (t.replace(/\s/g, '').length < 40) scans.push(i)
    }
    const text = tidy(parts.join('\n'))
    const images: ImagePart[] = []
    for (const [n, i] of scans.slice(0, MAX_SCAN_PAGES).entries()) {
      signal?.throwIfAborted()
      on?.(`正在看第 ${i} 页，${n + 1} / ${Math.min(scans.length, MAX_SCAN_PAGES)}`)
      const page = await pdf.getPage(i)
      const base = page.getViewport({ scale: 1 })
      const viewport = page.getViewport({ scale: SIDE / Math.max(base.width, base.height) })
      const canvas = document.createElement('canvas')
      canvas.width = viewport.width
      canvas.height = viewport.height
      await page.render({ canvas, viewport }).promise
      if (!blank(canvas)) images.push(await shrink(canvas, canvas.width, canvas.height))
      canvas.width = canvas.height = 0
      page.cleanup()
    }
    return { text, images, note: scans.length > MAX_SCAN_PAGES ? `图片页共 ${scans.length} 页，只识别了前 ${MAX_SCAN_PAGES} 页` : undefined }
  } finally { void task.destroy() }
}

/** 返回 null 表示这种格式只能保存，不能解析 */
export async function readDoc(name: string, mime: string, blob: Blob, how: Reader = {}): Promise<DocContent | null> {
  const ext = name.toLowerCase().split('.').pop() ?? ''
  if (ext === 'pdf' || mime === 'application/pdf') return readPdf(blob, how)
  if (['docx', 'pptx', 'xlsx'].includes(ext)) {
    try { return { text: tidy(officeText(new Uint8Array(await blob.arrayBuffer()), ext)), images: [] } } catch { throw new Error('文件无法打开，可能已损坏或加密') }
  }
  if (/^(txt|md|markdown|csv|json|html?|xml|rtf|tex)$/.test(ext) || mime.startsWith('text/')) {
    let t = await blob.text()
    if (/^html?$/.test(ext)) t = new DOMParser().parseFromString(t, 'text/html').body.innerText
    return { text: tidy(t), images: [] }
  }
  if (mime.startsWith('image/') && !/svg|heic|heif/.test(mime)) {
    const bmp = await createImageBitmap(blob).catch(() => { throw new Error('图片无法打开') })
    return { text: '', images: [await shrink(bmp, bmp.width, bmp.height)] }
  }
  return null
}

export async function sha(blob: Blob): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))].map((b) => b.toString(16).padStart(2, '0')).join('')
}
