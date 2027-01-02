import axios from 'axios'
import { getRefreshToken, getToken, setRefreshToken, setToken } from '@/utils/auth'

/**
 * access token 续期（单飞 + 跨标签页协调）
 *
 * 结果分三类：
 *  - ok：续期成功，新 token 已写入本地
 *  - invalid：refresh token 明确失效（过期/已吊销/已消费），需要清理登录态并回到登录页
 *  - transient：网络异常、超时、限流或服务端 5xx 等临时错误，保留登录态，稍后可重试
 *
 * 关键点：临时错误绝不能清 token / 跳登录页，否则车间弱网下会频繁被踢出登录。
 */
export type RefreshResult = 'ok' | 'invalid' | 'transient'

const REFRESH_LOCK_KEY = 'paint_h5_refresh_lock'
const REFRESH_CHANNEL = 'paint_h5_token_refresh'
const REFRESH_LOCK_TTL = 15000
const REFRESH_TIMEOUT_MS = 10000
const FOLLOWER_WAIT_MS = 12000

type LeaderMessage
  = | { type: 'done', token: string, refreshToken: string }
    | { type: 'invalid' }
    | { type: 'transient' }

const refreshChannel: BroadcastChannel | null
  = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(REFRESH_CHANNEL) : null

let leaderWaiters: Array<(result: RefreshResult) => void> = []

if (refreshChannel) {
  refreshChannel.onmessage = (ev: MessageEvent<LeaderMessage>) => {
    if (!leaderWaiters.length)
      return
    const waiters = leaderWaiters
    leaderWaiters = []
    const msg = ev.data
    if (msg.type === 'done') {
      setToken(msg.token)
      setRefreshToken(msg.refreshToken)
      waiters.forEach(resolve => resolve('ok'))
    }
    else {
      waiters.forEach(resolve => resolve(msg.type))
    }
  }
}

/** 抢占跨标签页刷新锁；成功表示本标签页作为 leader 执行刷新。 */
function claimLeader(): boolean {
  if (!refreshChannel)
    return true
  const now = Date.now()
  const lock = Number(localStorage.getItem(REFRESH_LOCK_KEY) || 0)
  if (now - lock < REFRESH_LOCK_TTL)
    return false
  localStorage.setItem(REFRESH_LOCK_KEY, String(now))
  return true
}

/** follower 等待 leader 的刷新结果；带超时保护，避免 leader 崩溃后一直挂起。 */
function waitForLeader(): Promise<RefreshResult | 'timeout'> {
  return new Promise((resolve) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout>
    const onResult = (result: RefreshResult) => {
      if (settled)
        return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    timer = setTimeout(() => {
      if (settled)
        return
      settled = true
      const idx = leaderWaiters.indexOf(onResult)
      if (idx !== -1)
        leaderWaiters.splice(idx, 1)
      resolve('timeout')
    }, FOLLOWER_WAIT_MS)
    leaderWaiters.push(onResult)
  })
}

function releaseLeader(msg: LeaderMessage) {
  localStorage.removeItem(REFRESH_LOCK_KEY)
  refreshChannel?.postMessage(msg)
}

interface RefreshError extends Error {
  refreshKind?: RefreshResult
}

function createRefreshError(message: string, kind: RefreshResult): RefreshError {
  const error: RefreshError = new Error(message)
  error.refreshKind = kind
  return error
}

/** 将刷新失败分类：只有服务端明确拒绝（400/401/403）才算登录失效 */
function classifyRefreshError(error: unknown): RefreshResult {
  const kind = (error as RefreshError | undefined)?.refreshKind
  if (kind === 'invalid' || kind === 'transient')
    return kind
  const status = (error as any)?.response?.status
  if (!status)
    return 'transient'
  if (status === 400 || status === 401 || status === 403)
    return 'invalid'
  return 'transient'
}

async function postRefresh(refreshToken: string): Promise<{ token: string, refreshToken: string }> {
  const { data } = await axios.post('/auth/refreshToken', { refreshToken }, {
    baseURL: import.meta.env.VITE_APP_API_BASE_URL,
    timeout: REFRESH_TIMEOUT_MS,
  })
  if ((data?.code === 200 || data?.code === 0) && data.data?.token && data.data?.refreshToken) {
    return { token: data.data.token, refreshToken: data.data.refreshToken }
  }
  const code = data?.code
  const kind: RefreshResult = code === 400 || code === 401 || code === 403 ? 'invalid' : 'transient'
  throw createRefreshError(data?.message || data?.msg || '刷新登录状态失败', kind)
}

async function doRefresh(): Promise<RefreshResult> {
  const usedRefreshToken = getRefreshToken()
  if (!usedRefreshToken)
    return 'invalid'

  try {
    const tokens = await postRefresh(usedRefreshToken)
    setToken(tokens.token)
    setRefreshToken(tokens.refreshToken)
    return 'ok'
  }
  catch (error) {
    const result = classifyRefreshError(error)
    if (result !== 'invalid')
      return result

    // 多标签页场景：另一个标签页可能已用同一 refreshToken 刷新并写入新 token，用最新 token 重试一次
    const latestRefreshToken = getRefreshToken()
    if (latestRefreshToken && latestRefreshToken !== usedRefreshToken) {
      try {
        const tokens = await postRefresh(latestRefreshToken)
        setToken(tokens.token)
        setRefreshToken(tokens.refreshToken)
        return 'ok'
      }
      catch {
        // 忽略，继续按失效处理
      }
    }
    return 'invalid'
  }
}

let refreshPromise: Promise<RefreshResult> | null = null

/** 刷新 access token（同一时刻仅执行一次；跨标签页由 leader 执行，其余复用结果） */
export function refreshAccessToken(): Promise<RefreshResult> {
  if (!getRefreshToken())
    return Promise.resolve('invalid')
  if (!refreshPromise) {
    refreshPromise = runRefresh().finally(() => {
      refreshPromise = null
    })
  }
  return refreshPromise
}

async function runRefresh(): Promise<RefreshResult> {
  if (refreshChannel) {
    if (!claimLeader()) {
      const followed = await waitForLeader()
      if (followed !== 'timeout')
        return followed
      // leader 超时无响应：清理可能残留的锁后尝试接管
      localStorage.removeItem(REFRESH_LOCK_KEY)
      if (!claimLeader()) {
        const retry = await waitForLeader()
        return retry === 'timeout' ? 'transient' : retry
      }
    }
  }

  const result = await doRefresh()
  if (result === 'ok')
    releaseLeader({ type: 'done', token: getToken(), refreshToken: getRefreshToken() })
  else
    releaseLeader({ type: result })
  return result
}
