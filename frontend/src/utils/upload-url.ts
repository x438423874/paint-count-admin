/**
 * 上传文件的受控访问 URL。
 *
 * 后端已在 API 响应中统一为 /uploads/... 路径追加短期 HMAC 签名（expires + sig），
 * 前端直接请求相对路径即可（生产 nginx / 本地 vite 代理转发到后端），
 * 不再把登录 JWT 拼到 URL 查询参数上。
 */
export function resolveUploadUrl(url?: string | null): string {
  return url || '';
}
