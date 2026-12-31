<script setup lang="ts">
import { getMonthlyStatistics, getCategoryBreakdown, getShopComparison, getStatisticsOverview, getLatestSettlementMonth } from '@/api/paint'
import type { MonthlyStatistics, CategoryBreakdown, ShopComparison, DailyStat, StatisticsOverview } from '@/api/types/paint'
import type { MyScope } from '@/api/paint'
import { monthInTenure, latestTenureMonth, getMyScopeCached } from '@/utils/tenure'
import { useShopOptions } from '@/composables/useShopOptions'
import AppContextBar from '@/components/AppContextBar.vue'

const currentMonth = `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}`

const selectedMonth = ref(currentMonth)
const selectedShopId = ref('')
// 门店走 dict store 共享缓存，全应用只请求一次（原为每页各自 getShopList）
const { shops, ensureShops } = useShopOptions()
const monthlyData = ref<MonthlyStatistics[]>([])
const dailyData = ref<DailyStat[]>([])
const categoryData = ref<CategoryBreakdown[]>([])
const shopData = ref<ShopComparison[]>([])
const overview = ref<StatisticsOverview | null>(null)
const loading = ref(false)
const refreshing = ref(false)
// P0-2：失败保留旧数据并标记「更新失败」；无旧数据时显示错误态
const loadError = ref('')
let statsSeq = 0

const showMonthPicker = ref(false)
const showShopPicker = ref(false)

const selectedShopName = computed(() =>
  selectedShopId.value ? (shops.value.find(s => s.id === selectedShopId.value)?.name || '门店') : '全部门店')

// ==================== 数据可见范围（在岗期口径） ====================

const scope = ref<MyScope | null>(null)

async function loadScope() {
  scope.value = await getMyScopeCached()
}

async function initDefaultMonth() {
  let fallback = currentMonth
  // 默认月份必须在任期内：最新结算月超任期时，回退到任期内最新月份
  if (!monthInTenure(fallback, scope.value))
    fallback = latestTenureMonth(scope.value) || currentMonth
  try {
    const latest = await getLatestSettlementMonth()
    const latestMonth = (latest as any as string | null) || fallback
    selectedMonth.value = monthInTenure(latestMonth, scope.value) ? latestMonth : fallback
  }
  catch {
    selectedMonth.value = fallback
  }
}

const hasAnyData = computed(() =>
  !!overview.value || monthlyData.value.length > 0 || categoryData.value.length > 0 || shopData.value.length > 0)

async function loadStatistics() {
  const seq = ++statsSeq
  loading.value = true
  try {
    const [monthlyRes, categoryRes, shopRes, overviewRes] = await Promise.allSettled([
      getMonthlyStatistics(selectedMonth.value, selectedShopId.value || undefined),
      getCategoryBreakdown(selectedMonth.value, selectedShopId.value || undefined),
      getShopComparison(selectedMonth.value),
      getStatisticsOverview(selectedMonth.value, selectedShopId.value || undefined),
    ])
    if (seq !== statsSeq)
      return
    const errors: string[] = []
    if (monthlyRes.status === 'fulfilled') {
      monthlyData.value = monthlyRes.value as any as MonthlyStatistics[]
      dailyData.value = monthlyData.value.flatMap(m => m.dailyStats || [])
    }
    else {
      errors.push((monthlyRes.reason as any)?.message || '月度统计加载失败')
    }
    if (categoryRes.status === 'fulfilled') {
      categoryData.value = categoryRes.value as any as CategoryBreakdown[]
    }
    else {
      errors.push((categoryRes.reason as any)?.message || '部位分布加载失败')
    }
    if (shopRes.status === 'fulfilled') {
      shopData.value = shopRes.value as any as ShopComparison[]
    }
    else {
      errors.push((shopRes.reason as any)?.message || '门店对比加载失败')
    }
    if (overviewRes.status === 'fulfilled') {
      overview.value = (overviewRes.value as any as StatisticsOverview) || null
    }
    else {
      errors.push((overviewRes.reason as any)?.message || '状态概览加载失败')
    }
    loadError.value = errors.length ? errors[0] : ''
  }
  catch (e: any) {
    if (seq === statsSeq)
      loadError.value = e?.message || '统计数据加载失败'
  }
  finally {
    if (seq === statsSeq)
      loading.value = false
  }
}

async function onRefresh() {
  refreshing.value = true
  await loadStatistics()
  refreshing.value = false
}

const totalPaintCount = computed(() => monthlyData.value.reduce((sum, d) => sum + (d.totalPaintCount || 0), 0))
const totalOrderCount = computed(() => monthlyData.value.reduce((sum, d) => sum + (d.totalOrders || 0), 0))
const totalVehicleCount = computed(() => monthlyData.value.reduce((sum, d) => sum + (d.totalVehicles || 0), 0))
const avgPaintPerVehicle = computed(() => totalVehicleCount.value > 0 ? +(totalPaintCount.value / totalVehicleCount.value).toFixed(1) : 0)

// 互斥分段条：已结算 / 已审核未结算（auditedOrders − settledOrders − abnormalOrders） / 待审核 / 异常
const statusSegments = computed(() => {
  const o = overview.value
  if (!o)
    return []
  const settled = Number(o.settledOrders || 0)
  const abnormal = Number(o.abnormalOrders || 0)
  const auditedOnly = Math.max(0, Number(o.auditedOrders || 0) - settled - abnormal)
  const pending = Number(o.pendingOrders || 0)
  const total = settled + auditedOnly + pending + abnormal
  const items = [
    { key: 'settled', label: '已结算', count: settled, color: 'var(--signal-done)' },
    { key: 'audited', label: '已审核未结算', count: auditedOnly, color: 'var(--signal-action)' },
    { key: 'pending', label: '待审核', count: pending, color: 'var(--signal-pending)' },
    { key: 'abnormal', label: '异常', count: abnormal, color: 'var(--signal-danger)' },
  ]
  return items.map(it => ({ ...it, pct: total > 0 ? (it.count / total) * 100 : 0 }))
})

// TenureMonthPicker（PopupPicker）的 confirm 回传纯字符串月份，
// 此前误按 van-picker 原始事件形状解构 { selectedValues }，导致确认无效
function onMonthConfirm(month: string) {
  selectedMonth.value = month
  loadStatistics()
}

function onShopConfirm(value: string) {
  selectedShopId.value = value
  loadStatistics()
}

function formatCount(val: number | undefined | null) {
  if (val === undefined || val === null)
    return '0'
  if (Number.isInteger(val))
    return String(val)
  return val.toFixed(1).replace(/\.0$/, '')
}

const maxDailyPaint = computed(() => Math.max(...dailyData.value.map(d => d.paintCount || 0), 1))
const maxCategoryPaint = computed(() => Math.max(...categoryData.value.map(c => c.totalPaintCount || c.paintCount || 0), 1))
const categoryTotalPaint = computed(() => categoryData.value.reduce((s, c) => s + (c.totalPaintCount || c.paintCount || 0), 0) || 1)
function getCategoryPercent(count: number) {
  return Math.round((count / categoryTotalPaint.value) * 100)
}

function getDailyBarHeight(count: number) {
  const percent = Math.round((count / maxDailyPaint.value) * 100)
  return `${Math.max(percent, 4)}%`
}

function getCategoryBarWidth(count: number) {
  const percent = Math.round((count / maxCategoryPaint.value) * 100)
  return `${Math.max(percent, 4)}%`
}

onMounted(async () => {
  await Promise.all([ensureShops(), loadScope()])
  await initDefaultMonth()
  loadStatistics()
})
</script>

<template>
  <div class="stats-page">
    <div class="page-head">
      <h1 class="cc-h1">数据统计</h1>
    </div>

    <AppContextBar
      :shop-name="selectedShopName"
      :month="selectedMonth"
      :can-switch-shop="shops.length > 1"
      @shop="showShopPicker = true"
      @month="showMonthPicker = true"
    />

    <!-- 旧数据刷新失败 -->
    <button v-if="loadError && hasAnyData && !loading" type="button" class="retry-strip" @click="loadStatistics">
      <van-icon name="warning-o" size="14" />
      <span>数据更新失败，当前显示上次结果 · 点击重试</span>
    </button>
    <div v-else-if="loadError && hasAnyData && loading" class="top-progress" />

    <van-pull-refresh v-model="refreshing" @refresh="onRefresh">
      <!-- 首次加载骨架 -->
      <div v-if="loading && !hasAnyData" class="skeleton-wrap">
        <div class="skeleton-card">
          <van-skeleton title :row="4" />
        </div>
        <div class="skeleton-card">
          <van-skeleton :row="3" />
        </div>
      </div>

      <!-- 加载失败且无可用数据 -->
      <div v-else-if="loadError && !hasAnyData && !loading" class="state-card">
        <div class="state-ico">
          <van-icon name="warning-o" size="22" />
        </div>
        <b>统计数据加载失败</b>
        <span>{{ loadError }}</span>
        <button type="button" class="cc-btn sm" @click="loadStatistics">
          重新加载
        </button>
      </div>

      <template v-else>
        <!-- 主面板：一个主角（总幅数）+ 工单 / 车辆 / 台均 -->
        <div class="kpi">
          <div class="kpi-label">
            总幅数 · {{ selectedMonth }}
          </div>
          <div class="kpi-num">
            {{ formatCount(totalPaintCount) }}<small>幅</small>
          </div>
          <div class="kpi-sub">
            <div class="ks-item">
              <span>工单数</span>
              <b>{{ totalOrderCount }}</b>
            </div>
            <div class="ks-item">
              <span>车辆数</span>
              <b>{{ totalVehicleCount }}</b>
            </div>
            <div class="ks-item">
              <span>台均幅数</span>
              <b>{{ formatCount(avgPaintPerVehicle) }}</b>
            </div>
          </div>
        </div>

        <!-- 工单状态：互斥分段条 + 图例 + 比率 -->
        <div v-if="overview" class="cc-card status-card">
          <div class="sc-head">
            <h2>工单状态</h2>
            <span class="sc-hint">互斥统计，不含草稿</span>
          </div>
          <div class="segbar" role="img" aria-label="工单状态占比">
            <i
              v-for="seg in statusSegments"
              :key="seg.key"
              :style="{ width: `${seg.pct}%`, background: seg.color }"
            />
          </div>
          <div class="seg-legend">
            <div v-for="seg in statusSegments" :key="seg.key" class="sl-item">
              <i :style="{ background: seg.color }" />
              <span class="sl-label">{{ seg.label }}</span>
              <b>{{ seg.count }}</b>
            </div>
          </div>
          <div class="rate-row">
            <div class="rate-item">
              <span>审核率</span>
              <b>{{ formatCount(overview.auditRate) }}%</b>
            </div>
            <div class="rate-item">
              <span>结算率</span>
              <b>{{ formatCount(overview.settlementRate) }}%</b>
            </div>
            <div class="rate-item">
              <span>单均幅数</span>
              <b>{{ formatCount(overview.avgPaintPerOrder) }}</b>
            </div>
          </div>
          <p class="caliber-note">
            口径：已审核 = 已审核未结算 + 已结算 + 异常；异常计入总幅数；返工不计入总幅数<template v-if="overview.reworkOrders">（本月返工 {{ overview.reworkOrders }} 单）</template>。
          </p>
        </div>
        <div v-else class="cc-card empty-mini">
          暂无状态数据
        </div>

        <!-- 每日趋势：柱图只标峰值 -->
        <div v-if="dailyData.length > 0" class="cc-card chart-card">
          <div class="sc-head">
            <h2>每日幅数趋势</h2>
            <span class="sc-hint">峰值 {{ maxDailyPaint }} 幅</span>
          </div>
          <div class="bar-chart-scroll">
            <div class="bar-chart" :style="{ width: `${Math.max(dailyData.length * 34, 100)}px` }">
              <div
                v-for="item in dailyData"
                :key="item.date"
                class="bar-item"
                :class="{ 'is-peak': item.paintCount === maxDailyPaint }"
              >
                <div class="bar-value">
                  <template v-if="item.paintCount === maxDailyPaint && item.paintCount > 0">{{ item.paintCount }}</template>
                </div>
                <div class="bar-wrap">
                  <div class="bar" :style="{ height: getDailyBarHeight(item.paintCount) }" />
                </div>
                <span class="bar-label">{{ item.date.slice(8) }}日</span>
              </div>
            </div>
          </div>
        </div>

        <!-- 部位分布 -->
        <div v-if="categoryData.length > 0" class="cc-card list-card">
          <div class="sc-head">
            <h2>部位幅数分布</h2>
            <span class="sc-hint">{{ formatCount(categoryTotalPaint) }} 幅</span>
          </div>
          <div class="cat-list">
            <div v-for="cat in categoryData" :key="cat.categoryId || cat.categoryName" class="cat-item">
              <div class="cat-head">
                <div class="cat-title">
                  <span class="cat-name">{{ cat.categoryName }}</span>
                  <span class="cat-qty">
                    数量 {{ formatCount(cat.totalCount || cat.orderCount || 0) }}<template v-if="cat.totalNewPartQuantity"> · 新件 {{ formatCount(cat.totalNewPartQuantity) }}</template>
                  </span>
                </div>
                <span class="cat-count">
                  {{ formatCount(cat.totalPaintCount || cat.paintCount || 0) }} 幅
                  <em>{{ getCategoryPercent(cat.totalPaintCount || cat.paintCount || 0) }}%</em>
                </span>
              </div>
              <div class="cat-bar">
                <i :style="{ width: getCategoryBarWidth(cat.totalPaintCount || cat.paintCount || 0) }" />
              </div>
            </div>
          </div>
        </div>

        <!-- 门店对比 -->
        <div v-if="!selectedShopId && shopData.length > 0" class="cc-card list-card">
          <div class="sc-head">
            <h2>门店对比</h2>
          </div>
          <div class="shop-list">
            <div v-for="(shop, idx) in shopData" :key="shop.shopId" class="shop-item">
              <span class="shop-rank" :class="{ top: idx < 3 }">{{ idx + 1 }}</span>
              <div class="shop-main">
                <span class="shop-name">{{ shop.shopName }}</span>
                <span class="shop-sub">{{ shop.totalVehicles }} 台车 / {{ shop.totalOrders }} 单</span>
              </div>
              <span class="shop-count">{{ formatCount(shop.totalPaintCount) }}<small>幅</small></span>
            </div>
          </div>
        </div>
      </template>
    </van-pull-refresh>

    <!-- 月份选择器（在岗期口径，与幅数管理共用组件） -->
    <TenureMonthPicker
      v-model:show="showMonthPicker"
      :model-value="selectedMonth"
      title="选择月份"
      @confirm="onMonthConfirm"
    />

    <!-- 门店选择器 -->
    <ShopPicker v-model:show="showShopPicker" :model-value="selectedShopId" @confirm="onShopConfirm" />
  </div>
</template>

<route lang="json5">
{
  name: 'Statistics'
}
</route>

<style lang="less" scoped>
.stats-page {
  min-height: 100vh;
  background: var(--color-bg);
  padding: 0 16px calc(100px + env(safe-area-inset-bottom));
}

.page-head {
  padding: calc(14px + env(safe-area-inset-top)) 0 6px;
}

.top-progress {
  height: 2px;
  margin-top: 8px;
  border-radius: 2px;
  background: var(--signal-action);
  animation: cc-pulse 1.2s ease-in-out infinite;
}

@keyframes cc-pulse {
  0%,
  100% {
    opacity: 0.35;
  }

  50% {
    opacity: 1;
  }
}

.retry-strip {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-height: 40px;
  margin-top: 10px;
  padding: 8px 11px;
  border: 1px solid var(--signal-pending-border);
  border-radius: 10px;
  background: var(--signal-pending-bg);
  color: var(--signal-pending-text);
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  text-align: left;
  cursor: pointer;
}

.skeleton-wrap {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-top: 12px;
}

.skeleton-card {
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: 16px;
  padding: 16px;
}

.state-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  margin-top: 24px;
  padding: 28px 16px;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: 18px;
  text-align: center;

  .state-ico {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 48px;
    height: 48px;
    border-radius: 14px;
    background: var(--signal-danger-bg);
    color: var(--signal-danger);
  }

  b {
    font-size: 15px;
    font-weight: 700;
    color: var(--text-primary);
  }

  span {
    font-size: 12px;
    line-height: 1.5;
    color: var(--text-secondary);
  }

  .cc-btn {
    margin-top: 8px;
  }
}

/* 主面板 */
.kpi {
  margin-top: 12px;
  padding: 18px 16px 14px;
  border-radius: 20px;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  box-shadow: var(--shadow-card);
}

.kpi-label {
  font-size: 12px;
  color: var(--text-secondary);
}

.kpi-num {
  margin-top: 4px;
  font-family: var(--font-number);
  font-size: 44px;
  font-weight: 700;
  letter-spacing: -1px;
  line-height: 1.05;
  font-variant-numeric: tabular-nums;
  color: var(--text-primary);

  small {
    margin-left: 4px;
    font-family: var(--font-sans);
    font-size: 13px;
    font-weight: 500;
    color: var(--text-secondary);
  }
}

.kpi-sub {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid var(--neutral-100);
}

.ks-item {
  display: flex;
  flex-direction: column;
  gap: 3px;

  span {
    font-size: 12px;
    color: var(--text-secondary);
  }

  b {
    font-family: var(--font-number);
    font-size: 18px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    color: var(--text-primary);
  }
}

.cc-card {
  margin-top: 12px;
}

.sc-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;

  h2 {
    margin: 0;
    font-size: 15px;
    font-weight: 700;
    color: var(--text-primary);
  }
}

.sc-hint {
  font-size: 12px;
  color: var(--text-secondary);
}

.empty-mini {
  padding: 20px 14px;
  font-size: 13px;
  color: var(--text-secondary);
  text-align: center;
}

/* 互斥分段条 */
.segbar {
  display: flex;
  gap: 2px;
  height: 10px;
  margin-top: 14px;
  border-radius: 5px;
  overflow: hidden;
  background: var(--neutral-100);

  i {
    display: block;
    height: 100%;
    min-width: 2px;
  }
}

.seg-legend {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px 12px;
  margin-top: 12px;
}

.sl-item {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;

  i {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 50%;
  }

  .sl-label {
    font-size: 12px;
    color: var(--text-secondary);
    white-space: nowrap;
  }

  b {
    margin-left: auto;
    font-family: var(--font-number);
    font-size: 15px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    color: var(--text-primary);
  }
}

.rate-row {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid var(--neutral-100);
}

.rate-item {
  display: flex;
  flex-direction: column;
  gap: 3px;

  span {
    font-size: 12px;
    color: var(--text-secondary);
  }

  b {
    font-family: var(--font-number);
    font-size: 18px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    color: var(--text-primary);
  }
}

.caliber-note {
  margin: 12px 0 0;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--text-secondary);
}

/* 每日趋势 */
.bar-chart-scroll {
  margin-top: 12px;
  overflow-x: auto;
  scrollbar-width: none;

  &::-webkit-scrollbar {
    display: none;
  }
}

.bar-chart {
  display: flex;
  align-items: flex-end;
  gap: 2px;
  height: 136px;
}

.bar-item {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
  height: 100%;
  min-width: 0;
}

.bar-value {
  height: 16px;
  font-family: var(--font-number);
  font-size: 11px;
  font-weight: 700;
  line-height: 16px;
  color: var(--signal-action-press);
}

.bar-wrap {
  display: flex;
  align-items: flex-end;
  justify-content: center;
  width: 100%;
  height: 100px;
}

.bar {
  width: 14px;
  max-width: 100%;
  border-radius: 4px 4px 0 0;
  background: var(--plate-border);
  transition: height 0.2s ease;
}

.bar-item.is-peak .bar {
  background: var(--signal-action);
}

.bar-label {
  font-size: 11px;
  color: var(--text-secondary);
  white-space: nowrap;
}

/* 部位分布 */
.cat-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-top: 14px;
}

.cat-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}

.cat-title {
  min-width: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 8px;
}

.cat-name {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

.cat-qty {
  font-size: 12px;
  color: var(--text-secondary);
}

.cat-count {
  flex: none;
  font-family: var(--font-number);
  font-size: 14px;
  font-weight: 700;
  color: var(--text-primary);
  white-space: nowrap;

  em {
    margin-left: 4px;
    font-family: var(--font-sans);
    font-size: 11.5px;
    font-style: normal;
    font-weight: 500;
    color: var(--text-secondary);
  }
}

.cat-bar {
  height: 6px;
  margin-top: 6px;
  border-radius: 3px;
  background: var(--tag-neutral-bg);
  overflow: hidden;

  i {
    display: block;
    height: 100%;
    border-radius: 3px;
    background: var(--signal-action);
  }
}

/* 门店对比 */
.shop-list {
  display: flex;
  flex-direction: column;
  margin-top: 6px;
}

.shop-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 11px 0;
  border-bottom: 1px solid var(--neutral-100);

  &:last-child {
    border-bottom: 0;
    padding-bottom: 0;
  }
}

.shop-rank {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 8px;
  background: var(--neutral-100);
  color: var(--text-secondary);
  font-family: var(--font-number);
  font-size: 12px;
  font-weight: 700;

  &.top {
    background: var(--signal-action-bg);
    color: var(--signal-action-press);
  }
}

.shop-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.shop-name {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.shop-sub {
  font-size: 12px;
  color: var(--text-secondary);
}

.shop-count {
  flex: none;
  font-family: var(--font-number);
  font-size: 18px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: var(--text-primary);
  white-space: nowrap;

  small {
    margin-left: 2px;
    font-family: var(--font-sans);
    font-size: 12px;
    font-weight: 500;
    color: var(--text-secondary);
  }
}
</style>
