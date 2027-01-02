import type { AxiosError, AxiosInstance, AxiosRequestConfig, AxiosResponse, InternalAxiosRequestConfig } from 'axios'
import axios from 'axios'
import { showNotify } from 'vant'
import router from '@/router'
import { clearLoginCredential, clearToken, getRefreshToken, getToken, getTokenRemainingSeconds } from '@/utils/auth'
import { refreshAccessToken } from '@/utils/token-refresh'
import { resetScopeCache } from '@/utils/tenure'
import { resetPermsCache } from '@/utils/permission'

/** token 失效强制登出时的本地清理（不经 user store，避免循环依赖） */
function forcedLogoutCleanup() {
  resetScopeCache()
  resetPermsCache()
  sessionStorage.clear()
  clearLoginCredential()
  // pinia 相关缓存：门店字典（随账号数据权限变化）、keep-alive 页面实例，异步清理防模块循环
  import('@/stores')
    .then(({ useDictStore, useRouteCacheStore }) => {
      useDictStore().invalidateShops()
      useRouteCacheStore().resetRouteCaches()
    })
    .catch(() => {})
}

let redirectingToLogin = false

/** 清理登录态并跳转登录页（保留当前路径，登录后回到原页面） */
function logoutToLogin() {
  clearToken()
  forcedLogoutCleanup()
  const current = router.currentRoute.value
  if (current.name === 'Login' || redirectingToLogin)
    return
  redirectingToLogin = true
  router.replace({ name: 'Login', query: { redirect: current.fullPath } })
    .finally(() => {
      redirectingToLogin = false
    })
}

export const REQUEST_TOKEN_KEY = 'Authorization'

// 创建 axios 实例
const request = axios.create({
  baseURL: import.meta.env.VITE_APP_API_BASE_URL,
  timeout: 60000,
})

export type RequestError = AxiosError<{
  message?: string
  result?: any
  errorMessage?: string
}>

// 刷新 token 失败后需要重放的请求队列
let taskQueue: Array<{ resolve: (value: any) => void, reject: (reason?: any) => void, config: any }> = []

/** 用最新 token 重放队列中的请求 */
function replayQueue() {
  const queue = [...taskQueue]
  taskQueue = []
  queue.forEach(task => task.resolve(request(task.config)))
}

/** 拒绝队列中的所有请求（刷新失败时调用，避免悬挂） */
function rejectQueue(reason: any) {
  const queue = [...taskQueue]
  taskQueue = []
  queue.forEach(task => task.reject(reason))
}

/** 队列触发的刷新：按结果分别处理，临时网络错误不清理登录态 */
async function handleQueuedRefresh() {
  const result = await refreshAccessToken()
  if (result === 'ok') {
    replayQueue()
    return
  }
  if (result === 'invalid') {
    rejectQueue(new Error('登录状态已失效，请重新登录'))
    logoutToLogin()
    return
  }
  // transient：保留 token，仅拒绝本次请求；下一次请求/页面操作会再次尝试刷新
  rejectQueue(new Error('网络异常，请稍后重试'))
}

// 异常拦截处理器
function errorHandler(error: RequestError): Promise<any> {
  if (error.response) {
    const { data = {}, status } = error.response
    // 把后端返回的业务错误信息直接写到 error.message 上：
    // 页面里统一的 e?.message 提示将显示后端的中文文案，
    // 而不是 axios 默认的 "Request failed with status code xxx"
    const backendMessage: string = (data as any)?.message || (data as any)?.msg || ''
    if (backendMessage)
      error.message = backendMessage
    if (status === 403) {
      showNotify({ type: 'danger', message: backendMessage || '无权限' })
    }
    if (status === 401) {
      // 排除登录接口的 401，避免登录失败时重定向循环
      const requestUrl = error.config?.url || ''
      if (requestUrl.includes('/auth/login')) {
        return Promise.reject(error)
      }

      const refreshTokenValue = getRefreshToken()
      // refreshToken 存在则统一刷新后重放；refreshToken 自身失败直接登出，避免递归刷新
      if (refreshTokenValue && !requestUrl.includes('/auth/refreshToken')) {
        return new Promise((resolve, reject) => {
          taskQueue.push({ resolve, reject, config: error.config })
          if (taskQueue.length === 1) {
            void handleQueuedRefresh()
          }
        })
      }
      logoutToLogin()
    }
  }
  else {
    // 无响应：断网或请求超时，替换 axios 的英文默认文案（Network Error / timeout of ...）
    error.message = /timeout/i.test(String(error?.message || ''))
      ? '请求超时，请稍后重试'
      : '网络异常，请检查网络连接'
  }
  return Promise.reject(error)
}

// 请求拦截器
async function requestHandler(config: InternalAxiosRequestConfig): Promise<InternalAxiosRequestConfig> {
  const accessToken = getToken()
  // access token 剩余有效期 <= 120s（含已过期）时主动续期，避免请求中途过期或白跑一次 401
  if (accessToken && getTokenRemainingSeconds() <= 120) {
    const result = await refreshAccessToken()
    if (result === 'invalid') {
      logoutToLogin()
      return Promise.reject(new Error('登录状态已失效，请重新登录'))
    }
    if (result === 'transient') {
      // 临时网络/服务异常：保留登录态，仅中止本次请求，稍后可重试
      return Promise.reject(new Error('网络异常，请稍后重试'))
    }
  }
  const savedToken = getToken()
  if (savedToken)
    config.headers[REQUEST_TOKEN_KEY] = `Bearer ${savedToken}`

  return config
}

request.interceptors.request.use(requestHandler, errorHandler)

// 响应拦截器
function responseHandler(response: AxiosResponse) {
  const { data } = response
  if (data.code !== undefined && data.code !== 200 && data.code !== 0) {
    showNotify({ type: 'danger', message: data.message || data.msg || '请求错误' })
    return Promise.reject(data)
  }
  return data.data !== undefined ? data.data : data
}

request.interceptors.response.use(responseHandler, errorHandler)

interface RequestInstance extends AxiosInstance {
  <T = any>(url: string, config?: AxiosRequestConfig): Promise<T>
  <T = any>(config: AxiosRequestConfig): Promise<T>
  get: <T = any>(url: string, config?: AxiosRequestConfig) => Promise<T>
  post: <T = any>(url: string, data?: any, config?: AxiosRequestConfig) => Promise<T>
  put: <T = any>(url: string, data?: any, config?: AxiosRequestConfig) => Promise<T>
  delete: <T = any>(url: string, config?: AxiosRequestConfig) => Promise<T>
}

export default request as unknown as RequestInstance
