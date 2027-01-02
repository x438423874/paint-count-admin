import { createRouter, createWebHistory } from 'vue-router'
import { handleHotUpdate, routes } from 'vue-router/auto-routes'

import NProgress from 'nprogress'
import 'nprogress/nprogress.css'
import { showToast } from 'vant'

import type { EnhancedRouteLocation } from './types'
import { useRouteCacheStore, useUserStore } from '@/stores'
import { clearLocalSession } from '@/stores/modules/user'

import { clearToken, getRefreshToken, isLogin, isTokenExpired } from '@/utils/auth'
import { refreshAccessToken } from '@/utils/token-refresh'
import { ensureMyPerms, hasPerm, isPermsReady, isSuperAdmin } from '@/utils/permission'
import setPageTitle from '@/utils/set-page-title'

NProgress.configure({ showSpinner: true, parent: '#app' })

const router = createRouter({
  history: createWebHistory(import.meta.env.VITE_APP_PUBLIC_PATH),
  routes,
  scrollBehavior() {
    return { top: 0, left: 0 }
  },
})

// This will update routes at runtime without reloading the page
if (import.meta.hot)
  handleHotUpdate(router)

// 不需要登录的页面
const whiteList = ['Login']

// 页面级权限：进入页面前校验权限点（入口显隐之外的双保险，防止直接输入 URL 进入）
// 数组内为「任一满足」：如建单页手动录入需 create、拍照上传需图片池上传权
const PAGE_PERMS: Record<string, string[]> = {
  '/work-order/create': ['paint:work-order:create', 'paint:pending-image:create-order', 'paint:work-order:batch-ocr'], // 手动录入 / 直接建单 / OCR 建单（页面内再校验 upload 权）
  '/pending-image': [
    'paint:pending-image:upload',
    'paint:pending-image:match',
    'paint:pending-image:assign',
    'paint:pending-image:create-order',
    'paint:pending-image:correct',
    'paint:pending-image:retry',
    'paint:pending-image:delete',
  ], // 图片池
  '/vehicle': ['paint:vehicle:create', 'paint:vehicle:update', 'paint:vehicle:delete'], // 车辆管理
  '/vehicle/edit': ['paint:vehicle:create', 'paint:vehicle:update', 'paint:vehicle:delete'],
}

router.beforeEach(async (to: EnhancedRouteLocation) => {
  NProgress.start()

  const routeCacheStore = useRouteCacheStore()
  const userStore = useUserStore()

  // Route cache
  routeCacheStore.addRoute(to)

  // Set page title
  setPageTitle(to.name)

  let authenticated = isLogin() && !isTokenExpired()

  // access token 已过期（默认 30 分钟）但 refresh token 仍有效（默认 7 天）时先尝试续期：
  // 以前这里直接 clearToken 跳登录页，导致空闲半小时后再打开/切页就被踢出登录
  if (!authenticated && getRefreshToken()) {
    const result = await refreshAccessToken()
    if (result === 'ok') {
      authenticated = true
    }
    else if (result === 'invalid') {
      clearToken()
      clearLocalSession()
    }
    else {
      // 网络异常/服务临时不可用：保留登录态，不踢回登录页；放行本次导航，接口层会再次尝试续期
      showToast({ message: '网络异常，稍后会自动重试', forbidClick: true })
      return true
    }
  }

  if (authenticated) {
    if (!userStore.userInfo?.uid) {
      try {
        await userStore.info()
      }
      catch {
        // 401 已由请求拦截器清理并跳转登录；网络异常保留登录态，页面自行重试
        if (!isLogin())
          return
      }
    }

    // 每次已登录导航都确保权限点已就绪：刷新后本地已持久化 userInfo 时不会重新走 info()，
    // 必须在这里补拉 my-perms，否则权限判断会退回角色码（管理端改权限后 H5 不生效）
    await ensureMyPerms()

    // 管理中心（/manage/*）仅超级管理员可用：非超管即使手输 URL 也拦截回首页
    if (to.path.startsWith('/manage/') && !isSuperAdmin()) {
      showToast({ message: '仅超级管理员可使用管理功能', forbidClick: true })
      router.replace({ name: 'Home' })
      return
    }

    // 页面级权限校验（权限点与后端 Casbin 同一口径；加载失败宽松放行，API 层兜底）
    const requiredPerms = PAGE_PERMS[to.path]
    if (requiredPerms && isPermsReady() && !requiredPerms.some(perm => hasPerm(perm))) {
      showToast({ message: '无权限访问该页面', forbidClick: true })
      router.replace({ name: 'Home' })
      return
    }

    if (to.name === 'Login') {
      router.replace({ name: 'Home' })
    }
  }
  else {
    clearToken()

    if (!whiteList.includes(to.name as string)) {
      router.replace({ name: 'Login', query: { redirect: to.fullPath } })
    }
  }
})

router.afterEach(() => {
  NProgress.done()
})

export default router
