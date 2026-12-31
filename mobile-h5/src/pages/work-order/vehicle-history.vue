<script setup lang="ts">
import { fetchVehicleByPlate, fetchVehicleHistory } from '@/api/paint'
import type { PaintWorkOrder, VehicleHistorySummary } from '@/api/types/paint'
import AppEmpty from '@/components/AppEmpty.vue'
import AppOrderTicket from '@/components/AppOrderTicket.vue'

const route = useRoute()
const router = useRouter()

const vehicleId = ref((route.query.id as string) || '')
const plateNumber = ref((route.query.plate as string) || '')
const loading = ref(false)
const loadError = ref(false)
const records = ref<PaintWorkOrder[]>([])
const total = ref(0)
const summary = ref<VehicleHistorySummary | null>(null)
const scope = ref<'all_shops' | 'current_shop'>('all_shops')
const resolvedVehicleId = ref('') // 可能从车牌号解析得到

function formatDate(val?: string | null) {
  if (!val)
    return '-'
  const d = new Date(val)
  if (Number.isNaN(d.getTime()))
    return val
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function ticketMeta(order: PaintWorkOrder) {
  const date = formatDate(order.orderDate)
  const shop = order.shop?.name || '-'
  return `${date} · ${shop}`
}

function ticketTags(order: PaintWorkOrder) {
  const tags: Array<{ text: string }> = []
  if (order.settlementMonth)
    tags.push({ text: `结算 ${order.settlementMonth}` })
  return tags
}

async function loadData() {
  // 优先用 vehicleId，否则先通过车牌号查询获取 vehicleId
  let vid = vehicleId.value || resolvedVehicleId.value
  if (!vid && plateNumber.value) {
    try {
      const v = await fetchVehicleByPlate(plateNumber.value)
      if (v) {
        resolvedVehicleId.value = v.id
        vid = v.id
        // 补充车牌号（可能从 API 返回标准化后的大写车牌）
        if (!plateNumber.value)
          plateNumber.value = v.plateNumber
      }
    }
    catch { /* ignore */ }
  }
  if (!vid) {
    showNotify({ type: 'warning', message: '未找到该车牌的车辆记录' })
    return
  }
  loading.value = true
  loadError.value = false
  try {
    const data = await fetchVehicleHistory(vid, {
      current: 1,
      size: 50,
      scope: scope.value,
    })
    records.value = data.records || []
    total.value = data.total || 0
    summary.value = data.summary || null
  }
  catch {
    loadError.value = true
  }
  finally {
    loading.value = false
  }
}

function changeScope(val: 'all_shops' | 'current_shop') {
  if (scope.value === val)
    return
  scope.value = val
  loadData()
}

function goOrderDetail(orderId: string) {
  router.push({ name: 'WorkOrderDetail', query: { id: orderId } })
}

function onTicketClick(order: Record<string, any>) {
  if (order?.id)
    goOrderDetail(String(order.id))
}

function goBack() {
  // 直接打开/PWA 冷启动时没有上一页历史，退回车辆列表而不是无响应
  if (window.history.state?.back)
    history.back()
  else
    router.replace({ name: 'Vehicle' })
}

onMounted(() => {
  if (!vehicleId.value && !plateNumber.value) {
    showNotify({ type: 'warning', message: '缺少车辆参数' })
    return
  }
  loadData()
})
</script>

<template>
  <div class="vehicle-history-page">
    <van-nav-bar
      class="cc-navbar"
      title="历史工单"
      left-arrow
      safe-area-inset-top
      @click-left="goBack"
    />

    <div class="vh-body">
      <div class="vh-plate-row">
        <span v-if="plateNumber" class="plate">{{ plateNumber }}</span>
        <span class="vh-sub">共 {{ total }} 单</span>
      </div>

      <!-- 统计摘要 -->
      <div v-if="summary" class="cc-card hist-summary">
        <div class="hs-row">
          <div class="hs-item">
            <b class="cc-num">{{ summary.totalOrders }}</b>
            <span>累计工单</span>
          </div>
          <div class="hs-item">
            <b class="cc-num">{{ Number(summary.totalPaintCount).toFixed(1) }}</b>
            <span>累计幅数</span>
          </div>
          <div class="hs-item">
            <b class="cc-num">{{ summary.shopCount }}</b>
            <span>门店数</span>
          </div>
        </div>
        <div class="hs-meta">
          <span>首次 {{ formatDate(summary.firstOrderAt) }}</span>
          <span>最近 {{ formatDate(summary.lastOrderAt) }}</span>
        </div>
        <div v-if="summary.reworkCount > 0 || summary.abnormalCount > 0" class="hs-flags">
          <span v-if="summary.reworkCount > 0" class="pill orange">返工 {{ summary.reworkCount }}</span>
          <span v-if="summary.abnormalCount > 0" class="pill red">异常 {{ summary.abnormalCount }}</span>
        </div>
      </div>

      <!-- 范围切换 -->
      <div class="seg vh-seg">
        <button
          type="button"
          class="seg-btn"
          :class="{ on: scope === 'all_shops' }"
          @click="changeScope('all_shops')"
        >
          全部门店
        </button>
        <button
          type="button"
          class="seg-btn"
          :class="{ on: scope === 'current_shop' }"
          @click="changeScope('current_shop')"
        >
          当前门店
        </button>
      </div>

      <!-- 工单列表 -->
      <div class="order-list">
        <div v-if="loading && records.length === 0" class="skeleton-list">
          <div v-for="i in 3" :key="i" class="skeleton-ticket">
            <div class="sk sk-plate" />
            <div class="sk sk-line" />
            <div class="sk sk-line short" />
          </div>
        </div>

        <div v-else-if="loadError && records.length === 0" class="state-card">
          <AppEmpty description="历史工单加载失败" hint="请检查网络后重试" icon="warning-o" />
          <button type="button" class="cc-btn sm state-btn" @click="loadData">
            重新加载
          </button>
        </div>

        <template v-else-if="records.length > 0">
          <div class="ticket-list">
            <AppOrderTicket
              v-for="order in records"
              :key="order.id"
              :order="order"
              :meta="ticketMeta(order)"
              :tags="ticketTags(order)"
              compact
              @click="onTicketClick"
            />
          </div>
          <div class="list-footer">
            共 {{ total }} 条历史工单
          </div>
        </template>

        <div v-else class="empty-tip">
          <AppEmpty description="暂无历史工单" />
        </div>
      </div>
    </div>
  </div>
</template>

<route lang="json5">
{
  name: '/work-order/vehicle-history',
  meta: {
    hideNavBar: true
  }
}
</route>

<style scoped lang="less">
.vehicle-history-page {
  min-height: 100vh;
  background: var(--color-bg);
  padding-bottom: 24px;
}

.vh-body {
  padding: 0 14px;
}

.vh-plate-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 4px 0 12px;
}

.vh-sub {
  font-size: 12px;
  color: var(--text-secondary);
}

.hist-summary {
  padding: 16px 14px 14px;
}

.hs-row {
  display: flex;
  align-items: flex-end;
  justify-content: space-around;
}

.hs-item {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;

  b {
    font-family: var(--font-number);
    font-size: 24px;
    font-weight: 700;
    letter-spacing: -0.4px;
    line-height: 1.1;
    color: var(--text-primary);
    font-variant-numeric: tabular-nums;
  }

  span {
    font-size: 12px;
    color: var(--text-secondary);
  }
}

.hs-meta {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid var(--neutral-100);
  font-size: 12px;
  color: var(--text-secondary);
}

.hs-flags {
  display: flex;
  gap: 6px;
  margin-top: 10px;
}

.vh-seg {
  margin: 12px 0;
}

.order-list {
  padding-bottom: 8px;
}

.ticket-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.skeleton-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.skeleton-ticket {
  padding: 14px;
  border: 1px solid var(--color-border);
  border-radius: 16px;
  background: var(--color-surface);
}

.sk {
  border-radius: 6px;
  background: var(--tag-neutral-bg);
  animation: sk-pulse 1.3s ease-in-out infinite;
}

.sk-plate {
  width: 96px;
  height: 26px;
  margin-bottom: 12px;
}

.sk-line {
  width: 100%;
  height: 14px;
  margin-bottom: 8px;
}

.sk-line.short {
  width: 56%;
  margin-bottom: 0;
}

@keyframes sk-pulse {
  0%,
  100% {
    opacity: 0.55;
  }
  50% {
    opacity: 1;
  }
}

.state-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 20px 0 8px;
  border: 1px solid var(--color-border);
  border-radius: 16px;
  background: var(--color-surface);
}

.state-btn {
  margin: 0 0 18px;
  min-width: 132px;
}

.empty-tip {
  padding: 24px 0;
}

.list-footer {
  text-align: center;
  color: var(--text-tertiary);
  font-size: 12px;
  padding: 14px 0 4px;
}
</style>
