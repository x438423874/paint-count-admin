<script setup lang="ts">
import {
  deletePaintVehicle,
  fetchPaintVehiclePage,
} from '@/api/paint'
import type { PageResult, PaintVehicle } from '@/api/types/paint'
import { canManageVehicle, canVehicleDelete, canVehicleUpdate } from '@/utils/permission'
import { showNotify } from 'vant'
import { confirmDeleteVehicle } from '@/composables/useConfirm'
import AppSheet from '@/components/AppSheet.vue'
import AppEmpty from '@/components/AppEmpty.vue'

const route = useRoute()
const router = useRouter()

// 权限控制（响应式）：新增 vehicle:create / 编辑 vehicle:update / 删除 vehicle:delete
const allowCreate = computed(() => canManageVehicle())
const allowUpdate = computed(() => canVehicleUpdate())
const allowDelete = computed(() => canVehicleDelete())

// 搜索表单
const searchForm = reactive({
  plateNumber: '',
  customerName: '',
  phone: '',
  vin: '',
})

const vehicles = ref<PaintVehicle[]>([])
const loading = ref(false)
const finished = ref(false)
const current = ref(1)
// 每页大小：平衡首屏速度和加载次数（718条数据按10条需72次请求，20条只需36次）
const size = 20
const total = ref(0)
const refreshing = ref(false)
const showFilterPopup = ref(false)
const loadError = ref(false)

const activeFilterCount = computed(() =>
  [searchForm.customerName, searchForm.phone, searchForm.vin].filter(v => !!String(v || '').trim()).length)

// 滑动状态标记（避免滑动时触发点击跳转）
const swiping = ref(false)

// 加载车辆列表
async function loadVehicles(reset = false) {
  if (loading.value)
    return
  if (!reset && finished.value)
    return

  if (reset) {
    current.value = 1
    vehicles.value = []
    finished.value = false
    loadError.value = false
  }

  loading.value = true
  try {
    const params: any = {
      current: current.value,
      size,
    }
    if (searchForm.plateNumber)
      params.plateNumber = searchForm.plateNumber.trim().toUpperCase()
    if (searchForm.customerName)
      params.customerName = searchForm.customerName
    if (searchForm.phone)
      params.phone = searchForm.phone
    if (searchForm.vin)
      params.vin = searchForm.vin.trim().toUpperCase()

    const res = await fetchPaintVehiclePage(params)
    const data = res as any as PageResult<PaintVehicle>
    const list = data.records || []

    if (reset) {
      vehicles.value = list
      total.value = data.total || 0
    }
    else {
      vehicles.value = [...vehicles.value, ...list]
      if (data.total !== undefined)
        total.value = data.total || 0
    }

    if (list.length < size) {
      finished.value = true
    }
    else {
      current.value++
    }
  }
  catch {
    if (reset) {
      loadError.value = true
    }
    else {
      showNotify({ type: 'danger', message: '加载车辆列表失败' })
    }
  }
  finally {
    loading.value = false
  }
}

function retryLoad() {
  loadError.value = false
  loadVehicles(true)
}

function clearOneFilter(key: 'customerName' | 'phone' | 'vin') {
  searchForm[key] = ''
  loadVehicles(true)
}

// 下拉刷新
async function onRefresh() {
  refreshing.value = true
  await loadVehicles(true)
  refreshing.value = false
}

// 搜索
function onSearch() {
  loadVehicles(true)
}

// 重置筛选
function resetFilter() {
  searchForm.customerName = ''
  searchForm.phone = ''
  searchForm.vin = ''
  showFilterPopup.value = false
  loadVehicles(true)
}

// 确认筛选
function confirmFilter() {
  showFilterPopup.value = false
  loadVehicles(true)
}

// 跳转编辑页
function goToEdit(id: string) {
  if (swiping.value)
    return
  if (!allowUpdate.value) {
    showNotify({ type: 'warning', message: '无编辑车辆权限' })
    return
  }
  saveListState()
  sessionStorage.setItem('vehicle-edit-from-list', '1')
  router.push({ name: 'VehicleEdit', query: { mode: 'edit', id } })
}

// 跳转新增页
function goToAdd() {
  if (!allowCreate.value) {
    showNotify({ type: 'warning', message: '无新增车辆权限' })
    return
  }
  router.push({ name: 'VehicleEdit', query: { mode: 'add' } })
}

// 跳转历史工单
function goHistory(v: PaintVehicle) {
  router.push({
    name: '/work-order/vehicle-history',
    query: { id: v.id, plate: v.plateNumber },
  })
}

// 删除车辆
async function handleDelete(id: string) {
  if (!allowDelete.value) {
    showNotify({ type: 'warning', message: '无删除车辆权限' })
    return
  }
  try {
    await confirmDeleteVehicle()
    await deletePaintVehicle(id)
    showNotify({ type: 'success', message: '删除成功' })
    // 从列表中移除
    vehicles.value = vehicles.value.filter(v => v.id !== id)
    total.value = Math.max(0, total.value - 1)
  }
  catch {
    // 用户取消或删除失败
  }
}

// 格式化日期
function formatDate(dateStr?: string | null) {
  if (!dateStr)
    return '-'
  return dateStr.slice(0, 10)
}

// ===== 列表状态缓存 =====
const LIST_STATE_KEY = 'vehicle-list-state'
const STATE_MAX_AGE = 5 * 60 * 1000
// 标记是否已初始化（区分 onMounted 首次加载和 onActivated 重新激活）
let hasInitialized = false

function saveListState() {
  sessionStorage.setItem(
    LIST_STATE_KEY,
    JSON.stringify({
      searchForm: { ...searchForm },
      current: current.value,
      vehicles: vehicles.value,
      finished: finished.value,
      total: total.value,
      scrollTop: window.scrollY || document.documentElement.scrollTop || document.body.scrollTop || 0,
      timestamp: Date.now(),
    }),
  )
}

function restoreListState(): boolean {
  const raw = sessionStorage.getItem(LIST_STATE_KEY)
  if (!raw)
    return false
  try {
    const state = JSON.parse(raw)
    if (!state.timestamp || Date.now() - state.timestamp > STATE_MAX_AGE) {
      clearListState()
      return false
    }
    Object.assign(searchForm, state.searchForm || {})
    if (state.current !== undefined)
      current.value = state.current
    if (state.vehicles)
      vehicles.value = state.vehicles
    if (state.finished !== undefined)
      finished.value = state.finished
    if (state.total !== undefined)
      total.value = state.total
    nextTick(() => {
      window.scrollTo(0, state.scrollTop || 0)
    })
    return true
  }
  catch {
    clearListState()
    return false
  }
}

function clearListState() {
  sessionStorage.removeItem(LIST_STATE_KEY)
}

/**
 * onMounted 首次加载
 */
function initOnMounted() {
  // 检查是否需要强制刷新（从编辑页返回且数据有变更）
  const needRefresh = sessionStorage.getItem('vehicle-list-need-refresh') === '1'
  if (needRefresh) {
    sessionStorage.removeItem('vehicle-list-need-refresh')
    clearListState()
    loadVehicles(true)
    return
  }

  const fromEdit = sessionStorage.getItem('vehicle-edit-from-list') === '1'
  if (fromEdit) {
    sessionStorage.removeItem('vehicle-edit-from-list')
    const restored = restoreListState()
    if (restored)
      return
  }
  clearListState()
  loadVehicles(true)
}

/**
 * onActivated 重新激活（keepAlive 组件从编辑页返回）
 */
function reactivateOnActivated(fromEditExit: boolean) {
  // 检查是否需要强制刷新（编辑页保存/删除后）
  const needRefresh = sessionStorage.getItem('vehicle-list-need-refresh') === '1'
  if (needRefresh) {
    sessionStorage.removeItem('vehicle-list-need-refresh')
    clearListState()
    loadVehicles(true)
    return
  }

  if (fromEditExit) {
    sessionStorage.removeItem('vehicle-edit-from-list')
    // 恢复滚动位置（keepAlive 内存缓存保留了列表）
    const raw = sessionStorage.getItem(LIST_STATE_KEY)
    if (raw) {
      try {
        const state = JSON.parse(raw)
        if (state.timestamp && Date.now() - state.timestamp <= STATE_MAX_AGE) {
          nextTick(() => window.scrollTo(0, state.scrollTop || 0))
        }
      }
      catch { /* ignore */ }
    }
  }
  // 重新设置 IntersectionObserver
  nextTick(() => setupScrollObserver())
}

// ===== 无限滚动 =====
const sentinelRef = ref<HTMLElement | null>(null)
let scrollObserver: IntersectionObserver | null = null

function setupScrollObserver() {
  if (!sentinelRef.value)
    return
  if (scrollObserver) {
    scrollObserver.disconnect()
    scrollObserver = null
  }
  scrollObserver = new IntersectionObserver(
    (entries) => {
      const entry = entries[0]
      if (entry.isIntersecting && !loading.value && !finished.value) {
        loadVehicles()
      }
    },
    { root: null, rootMargin: '200px', threshold: 0 },
  )
  scrollObserver.observe(sentinelRef.value)
}

// URL query 预填搜索条件
onMounted(() => {
  const queryPlate = route.query.plateNumber as string
  if (queryPlate) {
    searchForm.plateNumber = queryPlate
  }
  initOnMounted()
  nextTick(() => setupScrollObserver())
  hasInitialized = true
})

onBeforeUnmount(() => {
  if (scrollObserver) {
    scrollObserver.disconnect()
    scrollObserver = null
  }
  hasInitialized = false
})

onActivated(() => {
  // onMounted 之后会触发 onActivated，已初始化则跳过
  if (!hasInitialized) {
    initOnMounted()
    nextTick(() => setupScrollObserver())
    hasInitialized = true
    return
  }
  // 已初始化的重新激活：从编辑页返回时恢复滚动+重设 observer
  const fromEdit = sessionStorage.getItem('vehicle-edit-from-list') === '1'
  reactivateOnActivated(fromEdit)
})
</script>

<template>
  <div class="vehicle-page">
    <!-- 搜索 + 筛选入口 -->
    <div class="search-row">
      <div class="search-box">
        <van-icon name="search" size="16" />
        <input
          v-model="searchForm.plateNumber"
          class="search-input"
          type="search"
          placeholder="搜索车牌号"
          enterkeyhint="search"
          @keydown.enter="onSearch"
        >
        <button
          v-if="searchForm.plateNumber"
          type="button"
          class="search-clear"
          aria-label="清空搜索"
          @click="searchForm.plateNumber = ''; onSearch()"
        >
          <van-icon name="clear" size="16" />
        </button>
      </div>
      <button
        type="button"
        class="cc-icon-btn bordered filter-btn"
        :class="{ on: activeFilterCount > 0 }"
        aria-label="筛选车辆"
        @click="showFilterPopup = true"
      >
        <van-icon name="filter-o" size="20" />
        <span v-if="activeFilterCount" class="filter-n">{{ activeFilterCount }}</span>
      </button>
    </div>

    <!-- 已生效筛选 -->
    <div v-if="activeFilterCount > 0" class="cc-chips active-filters">
      <span v-if="searchForm.customerName" class="cc-chip on filter-chip">
        客户：{{ searchForm.customerName }}
        <button type="button" class="chip-x" aria-label="移除客户筛选" @click="clearOneFilter('customerName')">
          <van-icon name="cross" size="11" />
        </button>
      </span>
      <span v-if="searchForm.phone" class="cc-chip on filter-chip">
        电话：{{ searchForm.phone }}
        <button type="button" class="chip-x" aria-label="移除电话筛选" @click="clearOneFilter('phone')">
          <van-icon name="cross" size="11" />
        </button>
      </span>
      <span v-if="searchForm.vin" class="cc-chip on filter-chip">
        VIN：{{ searchForm.vin }}
        <button type="button" class="chip-x" aria-label="移除车架号筛选" @click="clearOneFilter('vin')">
          <van-icon name="cross" size="11" />
        </button>
      </span>
    </div>

    <!-- 列表 -->
    <van-pull-refresh v-model="refreshing" @refresh="onRefresh">
      <div class="vehicle-list">
        <div v-if="loadError && vehicles.length === 0" class="state-card">
          <AppEmpty description="车辆列表加载失败" hint="请检查网络后重试" icon="warning-o" />
          <button type="button" class="cc-btn sm state-btn" @click="retryLoad">
            重新加载
          </button>
        </div>

        <AppEmpty v-else-if="vehicles.length === 0 && !loading" description="暂无车辆数据" />

        <template v-else>
          <div class="summary-row">
            <span>共 {{ total }} 辆车</span>
            <span v-if="vehicles.length < total">已显示 {{ vehicles.length }}</span>
          </div>

          <van-swipe-cell
            v-for="v in vehicles"
            :key="v.id"
            class="vehicle-swipe"
            @open="swiping = true"
            @close="swiping = false"
          >
            <div class="cc-card vehicle-card" @click="goToEdit(v.id)">
              <div class="card-top">
                <span class="plate">{{ v.plateNumber }}</span>
                <span class="cc-tag">{{ v.totalOrderCount }} 单</span>
              </div>

              <div class="card-info">
                <div class="info-item">
                  <span class="info-label">车型 / 品牌</span>
                  <span class="info-value">{{ v.carModel || '-' }}{{ v.brand ? ` · ${v.brand}` : '' }}</span>
                </div>
                <div class="info-item">
                  <span class="info-label">累计幅数</span>
                  <span class="info-value paint-count cc-num">{{ Number(v.totalPaintCount).toFixed(1) }} 幅</span>
                </div>
                <div class="info-item">
                  <span class="info-label">客户</span>
                  <span class="info-value">{{ v.customerName || '-' }}</span>
                </div>
                <div class="info-item">
                  <span class="info-label">电话</span>
                  <span class="info-value">{{ v.phone || '-' }}</span>
                </div>
              </div>

              <div class="card-bottom">
                <span class="visit-info">
                  <template v-if="v.lastOrderAt">最近 {{ formatDate(v.lastOrderAt) }}</template>
                  <template v-else>暂无工单</template>
                  <template v-if="v.lastShopName"> · {{ v.lastShopName }}</template>
                </span>
                <button type="button" class="cc-btn ghost xs history-btn" @click.stop="goHistory(v)">
                  历史
                </button>
              </div>
            </div>

            <template #right>
              <van-button
                v-if="allowDelete"
                square
                type="danger"
                text="删除"
                class="delete-btn"
                @click="handleDelete(v.id)"
              />
            </template>
          </van-swipe-cell>

          <div v-if="loading" class="tail-loading">
            <van-loading size="18px">
              加载中…
            </van-loading>
          </div>

          <div v-if="finished && vehicles.length > 0" class="finished-text">
            没有更多了
          </div>

          <div ref="sentinelRef" class="scroll-sentinel" />
        </template>
      </div>
    </van-pull-refresh>

    <!-- 悬浮新增按钮 -->
    <button
      v-if="allowCreate"
      type="button"
      class="fab-create"
      aria-label="新增车辆"
      @click="goToAdd"
    >
      <van-icon name="plus" size="24" />
    </button>

    <!-- 筛选弹层 -->
    <AppSheet v-model:show="showFilterPopup" title="筛选车辆">
      <div class="sheet-form">
        <label class="ef">
          <span class="ef-label">客户名称</span>
          <input v-model="searchForm.customerName" class="ef-input" placeholder="搜索客户名称">
        </label>
        <label class="ef">
          <span class="ef-label">电话</span>
          <input v-model="searchForm.phone" class="ef-input" type="tel" placeholder="搜索电话">
        </label>
        <label class="ef">
          <span class="ef-label">车架号</span>
          <input v-model="searchForm.vin" class="ef-input" placeholder="搜索 VIN">
        </label>
      </div>
      <template #footer>
        <button type="button" class="cc-btn sec" @click="resetFilter">
          重置
        </button>
        <button type="button" class="cc-btn" @click="confirmFilter">
          确定
        </button>
      </template>
    </AppSheet>
  </div>
</template>

<route lang="json5">
{
  name: 'Vehicle',
  meta: {
    keepAlive: true
  }
}
</route>

<style lang="less" scoped>
.vehicle-page {
  min-height: 100vh;
  background: var(--color-bg);
  padding: 0 14px calc(96px + env(safe-area-inset-bottom));
}

.search-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 0 0;
}

.search-box {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 44px;
  padding: 0 12px;
  border: 1px solid var(--color-border);
  border-radius: 13px;
  background: var(--color-surface);
  color: var(--text-tertiary);

  &:focus-within {
    border-color: var(--signal-action);
    box-shadow: 0 0 0 3px var(--signal-action-bg);
  }
}

.search-input {
  flex: 1;
  min-width: 0;
  height: 100%;
  border: 0;
  outline: 0;
  background: transparent;
  font-family: inherit;
  font-size: 14px;
  color: var(--text-primary);
  -webkit-appearance: none;

  &::placeholder {
    color: var(--text-tertiary);
  }

  &::-webkit-search-cancel-button {
    display: none;
  }
}

.search-clear {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 44px;
  margin-right: -8px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--text-tertiary);
}

.filter-btn {
  position: relative;
  width: 44px;
  height: 44px;
  border-radius: 13px;

  &.on {
    border-color: var(--signal-action-border);
    background: var(--signal-action-bg);
    color: var(--signal-action-press);
  }
}

.filter-n {
  position: absolute;
  top: -5px;
  right: -5px;
  min-width: 17px;
  height: 17px;
  padding: 0 4px;
  border-radius: 999px;
  background: var(--signal-action);
  color: var(--text-invert);
  font-family: var(--font-number);
  font-size: 11px;
  font-weight: 700;
  line-height: 17px;
  text-align: center;
}

.active-filters {
  padding: 10px 0 0;
}

.filter-chip {
  height: 32px;
  padding: 0 6px 0 10px;
  gap: 2px;
}

.chip-x {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 30px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--signal-action-press);
}

.vehicle-list {
  padding: 10px 0 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-height: 60vh;
}

.summary-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 2px 2px;
  font-size: 12px;
  color: var(--text-secondary);
}

.vehicle-swipe {
  border-radius: 16px;
  overflow: hidden;
}

.vehicle-card {
  padding: 13px 14px;
  border-radius: 16px;
  box-shadow: var(--shadow-card);

  &:active {
    background: var(--color-surface-alt);
  }
}

.card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 10px;
}

.card-info {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px 12px;
  margin-bottom: 10px;
}

.info-item {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.info-label {
  font-size: 12px;
  color: var(--text-tertiary);
}

.info-value {
  font-size: 13px;
  color: var(--text-regular);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.paint-count {
  color: var(--signal-action-press);
  font-weight: 700;
}

.card-bottom {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 10px;
  border-top: 1px solid var(--neutral-100);
}

.visit-info {
  min-width: 0;
  font-size: 12px;
  color: var(--text-tertiary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.history-btn {
  flex: none;
  height: 36px;
  padding: 0 14px;
  border-radius: 10px;
}

.delete-btn {
  height: 100%;
}

.tail-loading {
  display: flex;
  justify-content: center;
  padding: 12px 0;
  font-size: 12px;
  color: var(--text-secondary);
}

.finished-text {
  text-align: center;
  padding: 8px 0 4px;
  font-size: 12px;
  color: var(--text-tertiary);
}

.scroll-sentinel {
  height: 1px;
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

.fab-create {
  position: fixed;
  right: 16px;
  bottom: calc(24px + env(safe-area-inset-bottom));
  width: 52px;
  height: 52px;
  border: 0;
  border-radius: 50%;
  background: var(--signal-action);
  color: var(--text-invert);
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 8px 20px rgba(21, 94, 239, 0.32);
  z-index: 20;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;

  &:active {
    background: var(--signal-action-press);
    transform: scale(0.96);
  }
}

.sheet-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding-bottom: 4px;
}

.ef {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ef-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
}

.ef-input {
  width: 100%;
  height: 48px;
  padding: 0 12px;
  border: 1px solid var(--color-border);
  border-radius: 12px;
  background: var(--color-surface);
  font-family: inherit;
  font-size: 14px;
  color: var(--text-primary);
  outline: 0;

  &:focus {
    border-color: var(--signal-action);
    box-shadow: 0 0 0 3px var(--signal-action-bg);
  }

  &::placeholder {
    color: var(--text-tertiary);
  }
}
</style>
