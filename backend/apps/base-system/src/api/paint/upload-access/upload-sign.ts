import { createHmac, timingSafeEqual } from 'node:crypto';

/** 图片签名 URL 有效期：30 分钟（按分钟对齐生成，保证同分钟内返回的 URL 一致以命中浏览器缓存） */
export const UPLOAD_SIGN_TTL_SECONDS = 30 * 60;

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function computeSignature(
  secret: string,
  shopCode: string,
  month: string,
  file: string,
  expires: number,
): string {
  const payload = JSON.stringify(['uploads-paint', safeDecode(shopCode), safeDecode(month), safeDecode(file), expires]);
  return createHmac('sha256', secret).update(payload).digest('hex');
}

/**
 * 为后端响应中的 `/uploads/paint/{shopCode}/{month}/{file}` 相对路径追加短期签名参数。
 * 非该格式的路径（外链、blob、非图片资源、已带查询参数）原样返回。
 */
export function signUploadImageUrl(
  url: string,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): string {
  if (!url || !secret || !url.startsWith('/uploads/paint/')) return url;
  const match = /^\/uploads\/paint\/([^/?#]+)\/([^/?#]+)\/([^/?#]+)$/.exec(url);
  if (!match) return url;
  const [, shopCode, month, file] = match;
  const expires = Math.floor(nowSeconds / 60) * 60 + UPLOAD_SIGN_TTL_SECONDS;
  const sig = computeSignature(secret, shopCode, month, file, expires);
  return `${url}?expires=${expires}&sig=${sig}`;
}

/** 校验图片签名 URL 的 expires 与 sig（签名绑定具体文件路径，过期或篡改均拒绝） */
export function verifyUploadImageSignature(
  secret: string,
  shopCode: string,
  month: string,
  file: string,
  expiresRaw?: string | number,
  sigRaw?: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  if (!secret || !expiresRaw || !sigRaw || typeof sigRaw !== 'string') return false;
  const expires = typeof expiresRaw === 'number' ? expiresRaw : Number(expiresRaw);
  if (!Number.isFinite(expires) || expires < nowSeconds) return false;
  const expected = computeSignature(secret, shopCode, month, file, expires);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(sigRaw, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
