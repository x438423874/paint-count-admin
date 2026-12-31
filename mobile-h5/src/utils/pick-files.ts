/**
 * 图片文件选择（H5 统一入口）
 *
 * iOS Safari / 微信 WKWebView 下，动态创建且未挂载到 DOM 的 <input type="file">
 * 会在系统相册选择器打开期间被垃圾回收：用户选完照片回到页面后 change 事件
 * 永远不会触发，页面表现为「选完照片没有任何反应、也没有任何提示」。
 * 多选照片时 iOS 还要逐张把 HEIC 转成 JPEG，耗时更长，元素更容易被回收。
 *
 * 这里统一把 input 挂到 body（离屏隐藏）并保持引用，选完后移除；同时监听
 * window focus 做兜底：即使 change 事件丢失，也能从 input.files 里拿到结果。
 */

export interface PickImageOptions {
  /** 是否允许多选，默认 false */
  multiple?: boolean
  /** 选中文件后的回调（取消选择时不会触发） */
  onFiles: (files: File[]) => void
}

/** 上一次未结束的选择流程清理函数，避免重复点击残留多个 input */
let cleanupActive: (() => void) | null = null

function readFiles(input: HTMLInputElement): File[] {
  return Array.from(input.files || [])
}

export function pickImageFiles(options: PickImageOptions): void {
  cleanupActive?.()

  const input = document.createElement('input')
  input.type = 'file'
  input.accept = 'image/*'
  // 不设置 capture，允许用户选择"拍照"或"从相册选择"
  input.multiple = !!options.multiple
  input.setAttribute('aria-hidden', 'true')
  input.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;pointer-events:none;'

  let settled = false
  function finish() {
    if (settled)
      return
    settled = true
    window.removeEventListener('focus', onWindowFocus)
    input.onchange = null
    input.remove()
    if (cleanupActive === finish)
      cleanupActive = null
  }

  // 兜底：相册关闭后 window 重新获得焦点，change 有时晚于 focus 派发，稍等再读取
  function onWindowFocus() {
    window.setTimeout(() => {
      if (settled)
        return
      const files = readFiles(input)
      finish()
      if (files.length > 0)
        options.onFiles(files)
    }, 500)
  }

  input.onchange = (e: Event) => {
    const files = readFiles(e.target as HTMLInputElement)
    finish()
    if (files.length > 0)
      options.onFiles(files)
  }
  // 新版浏览器取消选择会触发 cancel 事件，及时清理
  input.addEventListener('cancel', () => finish())

  window.addEventListener('focus', onWindowFocus)
  document.body.appendChild(input)
  cleanupActive = finish
  input.click()
}
