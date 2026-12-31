<script setup lang="ts">
import { rootRouteList } from '@/config/routes'

const route = useRoute()
const router = useRouter()

const title = computed(() => {
  const nameMap: Record<string, string> = {
    'Home': '漆账本',
    'WorkOrder': '工单列表',
    'WorkOrderDetail': '工单详情',
    'WorkOrderCreate': '新建工单',
    'Statistics': '数据统计',
    'Profile': '我的',
    'Login': '登录',
    'Vehicle': '车辆管理',
    'VehicleEdit': '车辆信息',
    'WorkOrderLog': '操作日志',
    'PendingImage': '图片池',
    '/manage/reconcile': '月度对账与封单',
    '/manage/basic': '部位与模板管理',
    '/manage/shops': '门店基础设置',
    '/manage/users': '员工账号权限',
  }
  return nameMap[route.name as string] || '漆账本'
})

const isRoot = computed(() => rootRouteList.includes(route.name as any))

const showLeftArrow = computed(() => {
  if (isRoot.value)
    return false
  return true
})

// 支持 route meta.hideNavBar 隐藏全局导航栏（页面自带导航栏时使用）
const hideNavBar = computed(() => {
  return (route.meta as any)?.hideNavBar === true
})

// 根页（首页 / 工单 / 统计 / 我的）自带大标题，不再显示 NavBar，避免双标题（4.2）
const showNav = computed(() => !hideNavBar.value && !isRoot.value)

function onBack() {
  if (window.history.state?.back) {
    history.back()
  }
  else {
    router.replace('/')
  }
}
</script>

<template>
  <VanNavBar
    v-if="showNav"
    :title="title"
    :fixed="true"
    :left-arrow="showLeftArrow"
    safe-area-inset-top
    placeholder
    clickable
    class="cc-navbar"
    @click-left="onBack"
  />
</template>

<style lang="less">
.cc-navbar.van-nav-bar {
  --van-nav-bar-height: 44px;
  --van-nav-bar-title-font-size: 17px;
  --van-nav-bar-icon-color: var(--text-primary);
  --van-nav-bar-title-text-color: var(--text-primary);
  --van-nav-bar-background: var(--color-bg);
  --van-nav-bar-border-color: transparent;

  .van-nav-bar__title {
    font-weight: 700;
  }

  .van-nav-bar__arrow {
    font-size: 20px;
    min-width: 44px;
    height: 44px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .van-nav-bar__left,
  .van-nav-bar__right {
    padding: 0 6px;
  }

  .van-nav-bar__left {
    padding-left: 4px;
  }
}
</style>
