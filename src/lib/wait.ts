// 任何一步都不能无限等下去：别的窗口、内嵌页面、旧版本留下的窗口都可能不再回应。

export class Late extends Error {}
/** 限时等待。超时抛出 say */
export function within<T>(p: Promise<T>, ms: number, say: string): Promise<T> {
  let t: ReturnType<typeof setTimeout>
  return Promise.race([p, new Promise<never>((_, no) => { t = setTimeout(() => no(new Late(say)), ms) })]).finally(() => clearTimeout(t))
}

/** 跨窗口排队。占着位置不放的（页面冻住、扩展更新后留下的旧窗口）到时间就跳过，不会把后面的都堵死 */
export async function exclusive<T>(name: string, fn: () => Promise<T>, patience = 1200, limit = 8000): Promise<T> {
  const run = () => within(fn(), limit, '浏览器存储没有响应，请再试一次')
  const quit = new AbortController()
  const t = setTimeout(() => quit.abort(), patience)
  let on = false
  try {
    return await navigator.locks.request(name, { signal: quit.signal }, () => { on = true; clearTimeout(t); return run() })
  } catch (e) {
    if (on || !quit.signal.aborted) throw e
    return await navigator.locks.request(name, { steal: true }, run)
  } finally { clearTimeout(t) }
}
