import { STORAGE_REFRESH_TOKEN_KEY, STORAGE_TOKEN_KEY } from '@/stores/mutation-type'

/** 登录页「记住密码」的本地存储 key（退出/切换账号时清除） */
export const LOGIN_CREDENTIAL_KEY = 'paint-h5-login-credential'

const token = useLocalStorage(STORAGE_TOKEN_KEY, '')
const refreshToken = useLocalStorage(STORAGE_REFRESH_TOKEN_KEY, '')

function isLogin() {
  return !!token.value
}

function getToken() {
  return token.value
}

function setToken(newToken: string) {
  token.value = newToken
}

function getRefreshToken() {
  return refreshToken.value
}

function setRefreshToken(newToken: string) {
  refreshToken.value = newToken
}

function clearToken() {
  token.value = ''
  refreshToken.value = ''
}

/** 清除记住的账号密码（属于上一个账号，切换账号时不能留给下一个人） */
function clearLoginCredential() {
  localStorage.removeItem(LOGIN_CREDENTIAL_KEY)
}

/** 解析 JWT payload（兼容 base64url 字符 -/_ 与缺少的 = 填充） */
function decodeJwtPayload(jwt: string): Record<string, any> | null {
  try {
    const part = jwt.split('.')[1]
    if (!part)
      return null
    const base64 = part.replace(/-/g, '+').replace(/_/g, '/')
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=')
    const payload = JSON.parse(atob(padded))
    return payload && typeof payload === 'object' ? payload : null
  }
  catch {
    return null
  }
}

/** access token 剩余有效秒数；缺失/无法解析返回 -1 */
function getTokenRemainingSeconds(): number {
  const accessToken = getToken()
  if (!accessToken)
    return -1
  const payload = decodeJwtPayload(accessToken)
  if (!payload?.exp || typeof payload.exp !== 'number')
    return -1
  return payload.exp - Math.floor(Date.now() / 1000)
}

/** 解析 JWT payload 中的 exp，判断 token 是否已过期（预留 60 秒缓冲） */
function isTokenExpired(): boolean {
  const accessToken = getToken()
  if (!accessToken)
    return true

  const payload = decodeJwtPayload(accessToken)
  if (!payload)
    return true
  if (!payload.exp || typeof payload.exp !== 'number')
    return false

  // 预留 60 秒缓冲，避免在边界时刻请求失败
  return Date.now() >= (payload.exp - 60) * 1000
}

export {
  isLogin,
  getToken,
  setToken,
  getRefreshToken,
  setRefreshToken,
  clearToken,
  isTokenExpired,
  clearLoginCredential,
  decodeJwtPayload,
  getTokenRemainingSeconds,
}
