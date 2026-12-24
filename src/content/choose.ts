/**
 * 在网页那一侧运行：替用户点「上传」，网页要打开选文件窗口时，直接把用户挑好的文件交给它。
 * 用于平时没有上传框、点了才临时建一个的网页；只接受拖入的，改用拖放。
 * 会被序列化后注入，不能引用外面的东西。
 */
export async function chooseFile(key: string, f: { name: string; mime: string; data: string }): Promise<boolean> {
  const deep = (r: Document | ShadowRoot): HTMLElement | null => {
    const hit = r.querySelector<HTMLElement>(`[data-zhitian-up="${key}"]`)
    if (hit) return hit
    for (const x of r.querySelectorAll('*')) { const y = x.shadowRoot && deep(x.shadowRoot); if (y) return y }
    return null
  }
  const el = deep(document)
  if (!el) return false
  const file = new File([Uint8Array.from(atob(f.data), (x) => x.charCodeAt(0))], f.name, { type: f.mime })
  const carry = () => { const d = new DataTransfer(); d.items.add(file); return d }
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
  let done = false
  const give = (i: HTMLInputElement) => {
    if (done) return
    done = true
    // 不少网页先打开窗口、后面才写「选好以后做什么」
    setTimeout(() => {
      i.files = carry().files
      for (const t of ['input', 'change']) i.dispatchEvent(new Event(t, { bubbles: true }))
    }, 30)
  }
  const isFile = (x: unknown): x is HTMLInputElement => x instanceof HTMLInputElement && x.type === 'file'
  const P = HTMLInputElement.prototype
  const E = EventTarget.prototype
  const W = window as unknown as { showOpenFilePicker?: unknown }
  const old = { click: HTMLElement.prototype.click, show: P.showPicker, send: E.dispatchEvent, pick: W.showOpenFilePicker }
  const click = function (this: HTMLElement) { if (isFile(this)) give(this); else old.click.call(this) }
  const caught = (e: Event) => { const t = e.composedPath()[0]; if (isFile(t)) { e.preventDefault(); give(t) } }
  HTMLElement.prototype.click = click
  P.showPicker = function () { if (isFile(this)) give(this); else old.show.call(this) }
  E.dispatchEvent = function (e) { if (isFile(this) && e.type === 'click') { give(this); return true } return old.send.call(this, e) }
  if (old.pick) W.showOpenFilePicker = async () => { done = true; return [{ kind: 'file', name: file.name, getFile: async () => file, queryPermission: async () => 'granted', requestPermission: async () => 'granted' }] }
  document.addEventListener('click', caught, true)
  try {
    const inputs = () => [...document.querySelectorAll<HTMLInputElement>('input[type=file]')]
    const before = new Set(inputs())
    for (const t of ['mousedown', 'mouseup']) el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, composed: true, view: window }))
    el.click()
    for (let i = 0; i < 30 && !done; i++) {
      await wait(50)
      // 点了以后弹出一个窗口，里面才有上传框
      const fresh = i > 5 && inputs().find((x) => !before.has(x))
      if (fresh) give(fresh)
    }
    if (!done) {
      const drag = (t: string) => { const e = new DragEvent(t, { bubbles: true, cancelable: true, composed: true, dataTransfer: carry() }); el.dispatchEvent(e); return e.defaultPrevented }
      drag('dragenter')
      done = drag('dragover') && drag('drop')
    }
    await wait(80)
    return done
  } finally {
    HTMLElement.prototype.click = old.click
    P.showPicker = old.show
    E.dispatchEvent = old.send
    if (old.pick) W.showOpenFilePicker = old.pick
    document.removeEventListener('click', caught, true)
  }
}
