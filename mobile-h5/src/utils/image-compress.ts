/**
 * 图片压缩工具
 * 将手机拍摄的大图压缩为合理尺寸
 */

/**
 * 压缩图片文件
 * @param file 原始图片文件
 * @param maxSize 最大边长，默认 1920px
 * @param quality JPEG 压缩质量 0-1，默认 0.8
 */
export async function compressImage(
  file: File,
  maxSize = 1920,
  quality = 0.8,
): Promise<File> {
  const originalSize = file.size
  try {
    const canvas = await decodeToCanvas(file, maxSize)
    if (!canvas)
      return file
    try {
      const blob = await canvasToBlob(canvas, quality)
      // 压缩产物异常（如移动端把微信图压成 1x1 空白）时，回退使用原图，避免存成空白图
      if (!blob || blob.size === 0)
        return file
      const isTiny = originalSize > 50 * 1024 && blob.size < 3 * 1024
      if (isTiny)
        return file
      return new File([blob], file.name, { type: 'image/jpeg' })
    }
    finally {
      releaseCanvas(canvas)
    }
  }
  catch {
    // 压缩失败（如浏览器不支持 createImageBitmap / 图片无法解码），直接用原图
    return file
  }
}

/**
 * 解码图片并按最大边长绘制到 canvas。
 * 优先 createImageBitmap（按 EXIF 方向解码，修复微信/iOS 图片被旋转或解码异常的坑）；
 * iOS Safari / 部分 WebView 对 HEIC 等格式不支持 createImageBitmap，退回 <img> 解码。
 */
async function decodeToCanvas(file: File, maxSize: number): Promise<HTMLCanvasElement | null> {
  try {
    let bitmap: ImageBitmap
    try {
      bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
    }
    catch {
      bitmap = await createImageBitmap(file)
    }
    try {
      return resizeCanvas(bitmap, bitmap.width, bitmap.height, maxSize)
    }
    finally {
      bitmap.close()
    }
  }
  catch {
    return decodeViaImageElement(file, maxSize)
  }
}

async function decodeViaImageElement(file: File, maxSize: number): Promise<HTMLCanvasElement | null> {
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.decoding = 'async'
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve()
      img.onerror = () => reject(new Error('图片解码失败'))
      img.src = url
    })
    const width = img.naturalWidth || img.width
    const height = img.naturalHeight || img.height
    if (!width || !height)
      return null
    return resizeCanvas(img, width, height, maxSize)
  }
  catch {
    return null
  }
  finally {
    URL.revokeObjectURL(url)
  }
}

function resizeCanvas(
  source: CanvasImageSource,
  srcWidth: number,
  srcHeight: number,
  maxSize: number,
): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  let width = srcWidth
  let height = srcHeight

  if (width > maxSize || height > maxSize) {
    if (width > height) {
      height = Math.round((height / width) * maxSize)
      width = maxSize
    }
    else {
      width = Math.round((width / height) * maxSize)
      height = maxSize
    }
  }

  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')!
  ctx.drawImage(source, 0, 0, width, height)
  return canvas
}

/** 主动释放 canvas 占用的像素内存（iOS Safari 对 canvas 内存敏感，多张连压时容易崩） */
function releaseCanvas(canvas: HTMLCanvasElement) {
  canvas.width = 0
  canvas.height = 0
}

function canvasToBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    // 极旧内核（旧版安卓 WebView / 微信 X5）没有 canvas.toBlob，退回 dataURL 转 Blob
    if (typeof canvas.toBlob !== 'function') {
      try {
        const dataUrl = canvas.toDataURL('image/jpeg', quality)
        const base64 = dataUrl.split(',')[1] || ''
        const binary = atob(base64)
        const bytes = new Uint8Array(binary.length)
        for (let i = 0; i < binary.length; i++)
          bytes[i] = binary.charCodeAt(i)
        resolve(new Blob([bytes], { type: 'image/jpeg' }))
      }
      catch (err) {
        reject(err instanceof Error ? err : new Error('Canvas toBlob 失败'))
      }
      return
    }
    canvas.toBlob(
      (blob) => {
        if (blob)
          resolve(blob)
        else
          reject(new Error('Canvas toBlob 失败'))
      },
      'image/jpeg',
      quality,
    )
  })
}

/**
 * 生成列表用缩略图（1280px / 0.8 质量，约 150-300KB）
 * @param file 已压缩的主图（避免再次解码原始大图）
 * @param fallback 生成失败时的兜底图（通常传压缩后的主图，避免回退到数 MB 原图）
 */
export async function compressThumbnail(file: File, fallback: File): Promise<File> {
  try {
    const canvas = await decodeToCanvas(file, 1280)
    if (!canvas)
      return fallback
    try {
      const blob = await canvasToBlob(canvas, 0.8)
      if (!blob || blob.size === 0)
        return fallback
      return new File([blob], file.name, { type: 'image/jpeg' })
    }
    finally {
      releaseCanvas(canvas)
    }
  }
  catch {
    return fallback
  }
}
