/**
 * 文件保存（跨系统：iOS Safari / Android Chrome / 鸿蒙浏览器 / 桌面浏览器 / 微信内置浏览器）
 *
 * 各系统差异：
 * - 微信内置浏览器（iOS WKWebView / 安卓与鸿蒙 XWeb）：不支持 blob 下载，a[download] 静默失败，
 *   需要引导用户「在浏览器打开」后再导出；
 * - iOS Safari / Android Chrome / 鸿蒙浏览器 / 桌面浏览器：a[download] 可用；
 * - 旧内核（不支持 download 属性）：退回当前窗口打开 blob 地址；
 * - objectURL 不能 click 后立即 revoke：部分浏览器（iOS Safari、旧版 Android WebView）会因此中断下载。
 */

/** 是否微信内置浏览器（含 iOS / 安卓 / 鸿蒙微信） */
export function isWeChatBrowser(): boolean {
  return /MicroMessenger/i.test(navigator.userAgent)
}

/**
 * 保存 Blob 为文件。
 * @returns true 已触发保存；false 当前环境不支持直接保存（微信内置浏览器），由调用方给出引导提示
 */
export function saveBlobFile(blob: Blob, filename: string): boolean {
  if (isWeChatBrowser())
    return false

  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.rel = 'noopener'
  a.style.display = 'none'
  document.body.appendChild(a)

  if ('download' in HTMLAnchorElement.prototype) {
    a.click()
  }
  else {
    // 极旧内核不支持 download：直接打开 blob 地址（用户可通过返回键回到应用）
    window.location.href = url
  }
  a.remove()

  // 延迟释放，避免下载尚未开始就被 revoke
  window.setTimeout(() => URL.revokeObjectURL(url), 30000)
  return true
}
