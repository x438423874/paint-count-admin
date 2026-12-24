/**
 * 签名图片 URL 过期自动恢复（纯逻辑模块，不依赖框架与 request，便于独立测试）。
 *
 * 原理：捕获阶段监听 <img> 的 error 事件，若失败地址属于 /uploads/paint/，
 * 调用后端需登录态的重签接口换取新 30 分钟签名 URL 并替换 img.src。
 * - 同一图片元素最多重试 maxRetries 次，图片成功加载后计数清零（含 Vant ImagePreview 弹窗内大图）；
 * - 同一路径并发 401 合并为一次重签请求，并对新签名缓存 25 分钟避免重复请求。
 */

export type SignFetcher = (uploadRelativePath: string) => Promise<string | null>

export interface RecoverableImage {
  currentSrc?: string
  src: string
}

export function extractUploadRelativePath(src: string): string | null {
  if (!src || typeof src !== 'string')
    return null
  const m = /\/uploads\/paint\/([^/?#\s]+)\/([^/?#\s]+)\/([^/?#\s]+)/.exec(src)
  return m ? `/uploads/paint/${m[1]}/${m[2]}/${m[3]}` : null
}

export function buildResignedImageSrc(originalSrc: string, signedPath: string, currentOrigin: string): string {
  try {
    const u = new URL(originalSrc, currentOrigin)
    const idx = u.pathname.indexOf('/uploads/paint/')
    const prefix = idx >= 0 ? u.pathname.slice(0, idx) : ''
    const originPart = u.origin !== currentOrigin ? u.origin : ''
    return `${originPart}${prefix}${signedPath}`
  }
  catch {
    return signedPath
  }
}

export function createUploadImageRecovery(fetchSigned: SignFetcher, maxRetries = 2) {
  const attempts = new WeakMap<object, number>()
  const inflight = new Map<string, Promise<string | null>>()
  const cache = new Map<string, { url: string, expireAt: number }>()

  function getSigned(relPath: string): Promise<string | null> {
    const hit = cache.get(relPath)
    if (hit && hit.expireAt > Date.now())
      return Promise.resolve(hit.url)
    const pending = inflight.get(relPath)
    if (pending)
      return pending
    const p = fetchSigned(relPath)
      .then((url) => {
        if (url)
          cache.set(relPath, { url, expireAt: Date.now() + 25 * 60_000 })
        return url || null
      })
      .catch(() => null)
      .finally(() => {
        inflight.delete(relPath)
      })
    inflight.set(relPath, p)
    return p
  }

  async function handleImageError(img: RecoverableImage, currentOrigin: string): Promise<boolean> {
    const src = img?.currentSrc || img?.src || ''
    const relPath = extractUploadRelativePath(src)
    if (!relPath)
      return false
    const count = attempts.get(img) || 0
    if (count >= maxRetries)
      return false
    attempts.set(img, count + 1)
    const signed = await getSigned(relPath)
    if (!signed)
      return false
    img.src = buildResignedImageSrc(src, signed, currentOrigin)
    return true
  }

  function resetAttempts(img: object): void {
    attempts.delete(img)
  }

  return { handleImageError, resetAttempts }
}

export function installUploadImageRecovery(fetchSigned: SignFetcher): void {
  if (typeof window === 'undefined')
    return
  const recovery = createUploadImageRecovery(fetchSigned)
  window.addEventListener(
    'error',
    (ev) => {
      const t = ev.target as (EventTarget & RecoverableImage) | null
      if (!t || (t as unknown as HTMLElement).tagName !== 'IMG')
        return
      recovery.handleImageError(t, window.location.origin).catch(() => undefined)
    },
    true,
  )
  window.addEventListener(
    'load',
    (ev) => {
      const t = ev.target as EventTarget | null
      if (!t || (t as unknown as HTMLElement).tagName !== 'IMG')
        return
      recovery.resetAttempts(t)
    },
    true,
  )
}
