<script setup lang="ts">
import { getLatestSettlementMonth, getPendingImageStatusCounts, getStatisticsOverview, getWorkOrderPage } from '@/api/paint'
import type { PageResult, PaintWorkOrder, StatisticsOverview } from '@/api/types/paint'
import { canAccessPendingImage, canAccessVehicle, canCreateWorkOrder } from '@/utils/permission'
import { getMyScopeCached, latestTenureMonth, monthInTenure } from '@/utils/tenure'
import type { MyScope } from '@/api/paint'
import { useShopOptions } from '@/composables/useShopOptions'
import { useUserStore } from '@/stores'

// 权限点异步加载完成后需自动刷新入口显隐，使用 computed 而非一次性取值
const allowEdit = computed(() => canCreateWorkOrder())
const allowVehicle = computed(() => canAccessVehicle())
const allowImagePool = computed(() => canAccessPendingImage())
const userStore = useUserStore()

const currentMonth = computed(() => {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
})

const router = useRouter()
// 门店走 dict store 共享缓存，全应用只请求一次（原为每页各自 getShopList）
const { shops, ensureShops, getShopName } = useShopOptions()
const selectedShopId = ref('')
const shopName = ref('全部门店')
const recentOrders = ref<PaintWorkOrder[]>([])
const orderTotal = ref(0)
const overview = ref<StatisticsOverview | null>(null)
// 图片池识别失败数量（跨月份统计，不点进图片池也能在首页看到提醒）
const pendingFailed = ref(0)
const loading = ref(false)
const refreshing = ref(false)
// 四态（V2 P0-2）：分别记录统计 / 最近工单失败，保留上次成功数据，不渲染假 0（F03）
const overviewError = ref(false)
const orderError = ref(false)

const scope = ref<MyScope | null>(null)

const selectedMonth = ref(currentMonth.value)
const showShopPicker = ref(false)
const showMonthPicker = ref(false)

// 单门店账号：范围条门店显示为静态文本（无箭头），并自动选中该门店
const singleShop = computed(() => {
  if (scope.value?.kind === 'tenure' && scope.value.shops.length === 1)
    return scope.value.shops[0]
  if (shops.value.length === 1)
    return { shopId: shops.value[0].id, shopName: shops.value[0].name }
  return null
})
const canSwitchShop = computed(() => !singleShop.value && shops.value.length > 1)

const greeting = computed(() => {
  const h = new Date().getHours()
  if (h < 6)
    return '夜深了'
  if (h < 12)
    return '上午好'
  if (h < 18)
    return '下午好'
  return '晚上好'
})

const displayName = computed(() => {
  const info = userStore.userInfo as any
  return info.nickname || info.username || '师傅'
})

const avatarChar = computed(() => (displayName.value || '我').slice(0, 1))

const roleLabel = computed(() => {
  const roles: string[] = (userStore.userInfo as any).roles || []
  const map: Record<string, string> = {
    ROLE_SUPER: '超级管理员',
    R_SUPER: '超级管理员',
    ROLE_ADMIN: '管理员',
    ROLE_SHOP_ADMIN: '门店管理员',
    ROLE_SHOP_STAFF: '门店员工',
    ROLE_FINANCE: '财务',
    ROLE_VIEWER: '只读用户',
  }
  for (const r of roles) {
    if (map[r])
      return map[r]
  }
  return roles[0] || '门店成员'
})

const monthTag = computed(() => {
  const m = selectedMonth.value
  if (!m)
    return ''
  const mm = Number(m.split('-')[1])
  return `${mm} 月结算`
})

const todoTotal = computed(() => {
  const orderTodo = overview.value
    ? Number(overview.value.pendingOrders || 0) + Number(overview.value.abnormalOrders || 0)
    : 0
  return orderTodo + pendingFailed.value
})

/** 加载图片池识别失败数量（无权限或失败时保持上次结果，不打扰主流程） */
async function loadPendingFailed() {
  if (!allowImagePool.value) {
    pendingFailed.value = 0
    return
  }
  try {
    const res: any = await getPendingImageStatusCounts(selectedShopId.value || undefined)
    pendingFailed.value = Number(res?.FAILED || 0)
  }
  catch {
    // 忽略，保留上次值
  }
}

async function initDefaultMonth() {
  try {
    const latest = await getLatestSettlementMonth()
    const latestMonth = (latest as any as string | null) || currentMonth.value
    // 默认月份若超出在岗期，回退到任期内最新月份
    selectedMonth.value = monthInTenure(latestMonth, scope.value)
      ? latestMonth
      : (latestTenureMonth(scope.value) ?? currentMonth.value)
  }
  catch {
    selectedMonth.value = currentMonth.value
  }
}

function initSingleShop() {
  if (singleShop.value) {
    selectedShopId.value = singleShop.value.shopId
    shopName.value = singleShop.value.shopName || getShopName(singleShop.value.shopId)
  }
}

// 请求序号：快速切换门店/月份时只接受最后一次响应（V2 P0-2）
let reqSeq = 0

async function loadData() {
  const seq = ++reqSeq
  loading.value = true
  const params = {
    settlementMonth: selectedMonth.value,
    ...(selectedShopId.value ? { shopId: selectedShopId.value } : {}),
  }
  const [orderRes, overviewRes] = await Promise.allSettled([
    getWorkOrderPage({ current: 1, size: 3, lite: true, ...params }),
    getStatisticsOverview(selectedMonth.value, selectedShopId.value || undefined),
  ])
  if (seq !== reqSeq)
    return
  void loadPendingFailed()

  if (overviewRes.status === 'fulfilled') {
    overview.value = (overviewRes.value as any as StatisticsOverview) || null
    overviewError.value = false
  }
  else {
    // 失败保留上次成功数据，标记更新失败（无旧数据时显示错误卡，不渲染 0）
    overviewError.value = true
  }

  if (orderRes.status === 'fulfilled') {
    const pageData = orderRes.value as any as PageResult<PaintWorkOrder>
    recentOrders.value = pageData.records || []
    orderTotal.value = Number((pageData as any).total || recentOrders.value.length || 0)
    orderError.value = false
  }
  else {
    orderError.value = true
  }
  loading.value = false
}

async function onRefresh() {
  refreshing.value = true
  await loadData()
  refreshing.value = false
}

function onShopConfirm(value: string) {
  selectedShopId.value = value
  shopName.value = value ? getShopName(value) : '全部门店'
  loadData()
}

function onMonthConfirm(month: string) {
  selectedMonth.value = month
  loadData()
}

function goManualCreate() {
  router.push({ name: 'WorkOrderCreate', query: { mode: 'manual' } })
}

function goToOrderList() {
  router.push({ name: 'WorkOrder' })
}

function goToOrderDetail(id: string) {
  router.push({ name: 'WorkOrderDetail', query: { id } })
}

function goToStatistics() {
  router.push({ name: 'Statistics' })
}

function goToVehicle() {
  router.push({ name: 'Vehicle' })
}

function goToImagePool() {
  router.push({ name: 'PendingImage' })
}

function goToPendingFailed() {
  router.push({ name: 'PendingImage', query: { status: 'FAILED' } })
}

function goToLog() {
  router.push('/work-order-log')
}

function goToProfile() {
  router.push({ name: 'Profile' })
}

// 携带状态筛选跳转工单列表（工单页 onMounted/onActivated 读取该标记）
function goToOrderListWithStatus(status?: string) {
  if (status)
    sessionStorage.setItem('work-order-status-query', status)
  router.push({ name: 'WorkOrder' })
}

function formatOrderDate(dateStr?: string) {
  if (!dateStr)
    return '-'
  return dateStr.slice(5, 10)
}

function orderMeta(order: PaintWorkOrder) {
  const parts = [order.carModel || '-', formatOrderDate(order.orderDate)]
  if (!selectedShopId.value && (order as any).shop?.name)
    parts.push((order as any).shop.name)
  return parts.join(' · ')
}

function formatCount(val?: number | string | null) {
  if (val === undefined || val === null || val === '')
    return '0'
  const num = Number(val)
  if (Number.isNaN(num))
    return '0'
  if (Number.isInteger(num))
    return String(num)
  return num.toFixed(1).replace(/\.0$/, '')
}

onMounted(async () => {
  scope.value = await getMyScopeCached()
  await ensureShops()
  initSingleShop()
  await initDefaultMonth()
  loadData()
})

// 从图片池/其他页面返回首页时刷新失败提醒，避免处理完仍显示旧数量
onActivated(() => {
  void loadPendingFailed()
})
</script>

<template>
  <div class="home-page">
    <van-pull-refresh v-model="refreshing" @refresh="onRefresh">
      <div class="home-inner">
        <!-- 品牌行 -->
        <header class="home-head">
          <div class="brand-row">
            <span class="brand-mark">
              <van-icon name="brush-o" size="16" />
            </span>
            <span class="brand-name">漆账本</span>
            <button type="button" class="avatar" aria-label="进入我的" @click="goToProfile">
              <span class="avatar-circle">{{ avatarChar }}</span>
            </button>
          </div>
          <h1 class="greet">
            {{ greeting }}，{{ displayName }}
          </h1>
          <div class="greet-sub">
            {{ roleLabel }}<template v-if="shopName">
              · {{ shopName }}
            </template>
          </div>
        </header>

        <!-- 范围条：门店 / 月份 -->
        <AppContextBar
          :shop-name="shopName"
          :month="selectedMonth"
          :can-switch-shop="canSwitchShop"
          @shop="showShopPicker = true"
          @month="showMonthPicker = true"
        />

        <!-- 主面板 -->
        <div v-if="loading && !overview && !overviewError" class="hero hero-skeleton">
          <van-skeleton title :row="3" />
        </div>
        <div v-else-if="overviewError && !overview" class="error-card">
          <div class="err-ico">
            <van-icon name="warning-o" size="22" />
          </div>
          <div class="err-main">
            <b>本月数据加载失败</b>
            <span>请检查网络后重试，当前不显示任何统计数字</span>
          </div>
          <button type="button" class="cc-btn sec sm" @click="loadData">
            重试
          </button>
        </div>
        <section v-else-if="overview" class="hero">
          <div class="hero-top">
            <span class="hero-label">本月总幅数</span>
            <span class="hero-tag">{{ monthTag }}</span>
          </div>
          <div class="hero-num">
            {{ formatCount(overview.totalPaintCount) }}<small>幅</small>
          </div>
          <div class="hero-meta">
            <div>
              <b>{{ overview.totalOrders || 0 }}</b>
              <span>工单</span>
            </div>
            <div>
              <b>{{ overview.settledOrders || 0 }}</b>
              <span>已结算</span>
            </div>
            <div>
              <b>{{ overview.settlementRate || 0 }}%</b>
              <span>结算率</span>
            </div>
          </div>
        </section>

        <!-- 有旧数据但刷新失败：保留旧内容 + 更新失败提示 -->
        <button
          v-if="overviewError && overview"
          type="button"
          class="retry-strip"
          @click="loadData"
        >
          <van-icon name="warning-o" size="14" />
          <span>数据更新失败，当前显示上次结果 · 点击重试</span>
        </button>

        <!-- 需要处理 -->
        <template v-if="overview || pendingFailed > 0">
          <div class="cc-sec">
            <h2>
              需要处理
              <span v-if="todoTotal > 0" class="cnt">{{ todoTotal }}</span>
            </h2>
          </div>

          <template v-if="todoTotal > 0">
            <button
              v-if="pendingFailed > 0"
              type="button"
              class="task"
              @click="goToPendingFailed"
            >
              <span class="task-ico red">
                <van-icon name="warning-o" size="19" />
              </span>
              <span class="task-main">
                <span class="task-title"><b>{{ pendingFailed }}</b> 张图片识别失败</span>
                <span class="task-sub">上传的工单图片未识别成功，点击查看并重试</span>
              </span>
              <span class="task-go">去处理 <van-icon name="arrow" size="13" /></span>
            </button>
            <button
              v-if="overview && overview.pendingOrders > 0"
              type="button"
              class="task"
              @click="goToOrderListWithStatus('PENDING')"
            >
              <span class="task-ico orange">
                <van-icon name="clock-o" size="19" />
              </span>
              <span class="task-main">
                <span class="task-title"><b>{{ overview.pendingOrders }}</b> 单待审核</span>
                <span class="task-sub">审核通过后才能进入结算</span>
              </span>
              <span class="task-go">去审核 <van-icon name="arrow" size="13" /></span>
            </button>
            <button
              v-if="overview && overview.abnormalOrders > 0"
              type="button"
              class="task"
              @click="goToOrderListWithStatus('ABNORMAL')"
            >
              <span class="task-ico red">
                <van-icon name="warning-o" size="19" />
              </span>
              <span class="task-main">
                <span class="task-title"><b>{{ overview.abnormalOrders }}</b> 单异常</span>
                <span class="task-sub">需补充异常原因并核实</span>
              </span>
              <span class="task-go">去处理 <van-icon name="arrow" size="13" /></span>
            </button>
          </template>
          <div v-else class="task task-clear">
            <span class="task-ico green">
              <van-icon name="passed" size="19" />
            </span>
            <span class="task-main">
              <span class="task-title">待办已清空</span>
              <span class="task-sub">本月没有待审核、异常工单及识别失败图片</span>
            </span>
          </div>
        </template>

        <!-- 手动录入（文字次级入口；主 CTA 为底栏中央建单键） -->
        <div v-if="allowEdit" class="cta-block">
          <button type="button" class="link-btn" @click="goManualCreate">
            <van-icon name="edit" size="16" />
            手动录入工单
            <van-icon name="arrow" size="13" />
          </button>
        </div>

        <!-- 常用工具 -->
        <div class="cc-sec">
          <h2>常用工具</h2>
        </div>
        <div class="tools">
          <button v-if="allowImagePool" type="button" class="tool" @click="goToImagePool">
            <span class="tool-ico"><van-icon name="photo-o" size="19" /></span>
            图片池
            <span v-if="pendingFailed > 0" class="tool-badge">{{ pendingFailed }}</span>
          </button>
          <button v-if="allowVehicle" type="button" class="tool" @click="goToVehicle">
            <span class="tool-ico"><van-icon name="logistics" size="19" /></span>
            车辆管理
          </button>
          <button type="button" class="tool" @click="goToStatistics">
            <span class="tool-ico"><van-icon name="chart-trending-o" size="19" /></span>
            数据统计
          </button>
          <button type="button" class="tool" @click="goToLog">
            <span class="tool-ico"><van-icon name="records" size="19" /></span>
            操作日志
          </button>
        </div>

        <!-- 最近工单 -->
        <div class="cc-sec">
          <h2>最近工单</h2>
          <button type="button" class="more" @click="goToOrderList">
            全部{{ orderTotal ? ` ${orderTotal} 单` : '' }}
            <van-icon name="arrow" size="12" />
          </button>
        </div>

        <div v-if="loading && !recentOrders.length && !orderError" class="ticket-list">
          <van-skeleton v-for="i in 2" :key="i" title :row="2" class="ticket-skeleton" />
        </div>
        <div v-else-if="orderError && !recentOrders.length" class="error-card">
          <div class="err-ico">
            <van-icon name="warning-o" size="22" />
          </div>
          <div class="err-main">
            <b>最近工单加载失败</b>
            <span>请检查网络后重试</span>
          </div>
          <button type="button" class="cc-btn sec sm" @click="loadData">
            重试
          </button>
        </div>
        <div v-else-if="!recentOrders.length" class="cc-card empty-card">
          <AppEmpty
            description="本月暂无工单"
            hint="点击底栏中央「建单」拍照上传，或手动录入工单"
            icon="orders-o"
          />
        </div>
        <div v-else class="ticket-list">
          <AppOrderTicket
            v-for="order in recentOrders"
            :key="order.id"
            :order="order"
            :meta="orderMeta(order)"
            :duplicate-count="order._isDuplicate ? (order._duplicateCount || 2) : 0"
            :can-merge="false"
            @click="goToOrderDetail(order.id)"
          />
          <button
            v-if="orderError"
            type="button"
            class="retry-strip"
            @click="loadData"
          >
            <van-icon name="warning-o" size="14" />
            <span>列表更新失败，当前显示上次结果 · 点击重试</span>
          </button>
        </div>
      </div>
    </van-pull-refresh>

    <!-- 门店选择器 -->
    <ShopPicker v-model:show="showShopPicker" :model-value="selectedShopId" @confirm="onShopConfirm" />

    <!-- 月份选择器 -->
    <TenureMonthPicker
      v-model:show="showMonthPicker"
      :model-value="selectedMonth"
      :months="13"
      title="选择结算月份"
      @confirm="onMonthConfirm"
    />
  </div>
</template>

<route lang="json5">
{
  name: 'Home'
}
</route>

<style lang="less" scoped>
.home-page {
  min-height: 100vh;
  background: var(--color-bg);
}

.home-inner {
  padding: calc(8px + env(safe-area-inset-top)) 16px calc(96px + env(safe-area-inset-bottom));
}

.home-head {
  padding-top: 4px;
}

.brand-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.brand-mark {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border-radius: 8px;
  background: var(--signal-action);
  color: var(--text-invert);
}

.brand-name {
  font-size: 13px;
  font-weight: 700;
  color: var(--text-regular);
  letter-spacing: 0.2px;
}

.avatar {
  margin-left: auto;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  margin-right: -5px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  cursor: pointer;
}

.avatar-circle {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border-radius: 50%;
  background: var(--plate-border);
  color: var(--signal-action-press);
  font-size: 13px;
  font-weight: 700;
}

.greet {
  margin: 12px 0 0;
  font-size: 24px;
  font-weight: 700;
  letter-spacing: -0.3px;
  line-height: 1.3;
  color: var(--text-primary);
}

.greet-sub {
  margin-top: 3px;
  font-size: 12.5px;
  color: var(--text-secondary);
}

/* 主面板 */
.hero {
  margin-top: 14px;
  padding: 18px 18px 14px;
  border-radius: 20px;
  background: var(--signal-action);
  color: var(--text-invert);
  position: relative;
  overflow: hidden;

  &::after {
    content: '';
    position: absolute;
    right: -46px;
    top: -56px;
    width: 170px;
    height: 170px;
    border-radius: 50%;
    border: 26px solid rgba(255, 255, 255, 0.09);
    pointer-events: none;
  }
}

.hero-skeleton {
  background: var(--color-surface);
  border: 1px solid var(--color-border);

  &::after {
    display: none;
  }
}

.hero-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  position: relative;
  z-index: 1;
}

.hero-label {
  font-size: 12px;
  font-weight: 500;
  color: rgba(255, 255, 255, 0.8);
}

.hero-tag {
  padding: 3px 8px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.16);
  font-size: 11px;
  font-weight: 600;
}

.hero-num {
  position: relative;
  z-index: 1;
  margin-top: 8px;
  font-family: var(--font-number);
  font-size: 44px;
  font-weight: 700;
  line-height: 1.05;
  letter-spacing: -1.2px;
  font-variant-numeric: tabular-nums;

  small {
    margin-left: 4px;
    font-family: var(--font-sans);
    font-size: 13px;
    font-weight: 500;
    opacity: 0.85;
    letter-spacing: 0;
  }
}

.hero-meta {
  position: relative;
  z-index: 1;
  display: flex;
  margin-top: 14px;
  padding-top: 11px;
  border-top: 1px solid rgba(255, 255, 255, 0.2);

  div {
    flex: 1;
  }

  b {
    display: block;
    font-family: var(--font-number);
    font-size: 17px;
    font-weight: 700;
    line-height: 1.2;
    font-variant-numeric: tabular-nums;
  }

  span {
    font-size: 12px;
    color: rgba(255, 255, 255, 0.78);
  }
}

/* 错误卡 */
.error-card {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 14px;
  padding: 14px;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: 16px;

  .err-ico {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 38px;
    height: 38px;
    border-radius: 11px;
    background: var(--signal-danger-bg);
    color: var(--signal-danger);
    flex: none;
  }

  .err-main {
    flex: 1;
    min-width: 0;

    b {
      display: block;
      font-size: 14px;
      font-weight: 600;
      color: var(--text-primary);
      line-height: 1.35;
    }

    span {
      display: block;
      margin-top: 2px;
      font-size: 12px;
      color: var(--text-secondary);
      line-height: 1.45;
    }
  }
}

.retry-strip {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  min-height: 40px;
  margin-top: 10px;
  padding: 8px 12px;
  border: 0;
  border-radius: 10px;
  background: var(--signal-pending-bg);
  color: var(--signal-pending-text);
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

/* 需要处理 */
.cnt {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 20px;
  padding: 0 6px;
  border-radius: 999px;
  background: var(--signal-pending-bg);
  color: var(--signal-pending-text);
  font-family: var(--font-number);
  font-size: 11px;
  font-weight: 700;
}

.task {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  min-height: 64px;
  margin-top: 8px;
  padding: 11px 12px;
  border: 1px solid var(--color-border);
  border-radius: 14px;
  background: var(--color-surface);
  text-align: left;
  font-family: inherit;
  cursor: pointer;

  &:active {
    background: var(--color-surface-alt);
  }
}

.task-ico {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 38px;
  height: 38px;
  border-radius: 11px;
  flex: none;

  &.orange {
    background: var(--signal-pending-bg);
    color: var(--signal-pending);
  }

  &.red {
    background: var(--signal-danger-bg);
    color: var(--signal-danger);
  }

  &.green {
    background: var(--signal-done-bg);
    color: var(--signal-done);
  }
}

.task-main {
  display: block;
  flex: 1;
  min-width: 0;
}

.task-title {
  display: block;
  font-size: 15px;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.3;

  b {
    margin-right: 1px;
    font-family: var(--font-number);
    font-size: 20px;
    font-weight: 700;
  }
}

.task-sub {
  display: block;
  margin-top: 2px;
  font-size: 12px;
  color: var(--text-secondary);
}

.task-go {
  display: flex;
  align-items: center;
  gap: 1px;
  margin-left: auto;
  font-size: 12px;
  font-weight: 600;
  color: var(--signal-action-press);
  flex: none;
}

.task-clear {
  cursor: default;

  &:active {
    background: var(--color-surface);
  }
}

.cta-block {
  margin-top: 12px;
}

.link-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  width: 100%;
  height: 44px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--signal-action-press);
  font-family: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

/* 工具 */
.tools {
  display: flex;
  gap: 8px;
}

.tool {
  position: relative;
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 7px;
  padding: 12px 2px 10px;
  border: 1px solid var(--color-border);
  border-radius: 14px;
  background: var(--color-surface);
  color: var(--text-regular);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  line-height: 1.2;
  cursor: pointer;

  &:active {
    background: var(--color-surface-alt);
  }
}

.tool-badge {
  position: absolute;
  top: 4px;
  right: 6px;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--signal-danger);
  color: #fff;
  font-family: var(--font-number);
  font-size: 11px;
  font-weight: 700;
  line-height: 18px;
  text-align: center;
}

.tool-ico {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border-radius: 10px;
  background: var(--signal-action-bg);
  color: var(--signal-action);
}

/* 最近工单 */
.ticket-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ticket-skeleton {
  padding: 14px;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: 16px;
}

.empty-card {
  padding: 6px;
}
</style>
