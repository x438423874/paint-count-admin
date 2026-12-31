<script setup lang="ts">
import {
  batchSettleWorkOrders,
  batchUnsettleWorkOrders,
  exportWorkOrderExcel,
  findDuplicateWorkOrders,
  getCategories,
  getWorkOrderPage,
  getWorkOrderSettlements,
  getWorkOrderStatusCounts,
  mergeWorkOrders,
  ocrRecognizeImage,
  updateWorkOrder,
} from '@/api/paint'
import type { MyScope } from '@/api/paint'
import type { PageResult, PaintCategory, PaintOrderStatus, PaintWorkOrder, WorkOrderStatusCounts } from '@/api/types/paint'
import { getMyScopeCached, getMyScopeSync, latestTenureMonth, monthInTenure } from '@/utils/tenure'
import { showDialog, showNotify } from 'vant'
import { compressImage } from '@/utils/image-compress'
import { saveBlobFile } from '@/utils/save-file'
import { fetchImageAsFile } from '@/composables/useImageUpload'
import { recentMonthOptions } from '@/utils/month-options'
import {
  canAccessPendingImage,
  canAccessVehicle,
  canBatchSettle,
  canBatchUnsettle,
  canExportWorkOrder,
  canMergeWorkOrder,
  canOcr as canOcrRole,
  isSuperAdmin,
} from '@/utils/permission'
import { canViewShopAmount, formatMoney } from '@/utils/price-amount'
import { useShopOptions } from '@/composables/useShopOptions'
import AppOrderTicket from '@/components/AppOrderTicket.vue'
import AppSheet from '@/components/AppSheet.vue'
import AppEmpty from '@/components/AppEmpty.vue'
import OrderStatusTag from '@/components/OrderStatusTag.vue'

const router = useRouter()
// 权限点异步加载完成后需自动刷新入口/按钮显隐，使用 computed 而非一次性取值
const allowBatchOcr = computed(() => canOcrRole())
const allowImagePool = computed(() => canAccessPendingImage())
const allowBatchSettle = computed(() => canBatchSettle())
const allowBatchUnsettle = computed(() => canBatchUnsettle())
const allowVehicle = computed(() => canAccessVehicle())
const allowExport = computed(() => canExportWorkOrder())
const allowMerge = computed(() => canMergeWorkOrder())

function getCurrentMonth() {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
}

/** 默认结算月份：当前月；已缓存在岗期且不含当前月时回退到任期内最新月 */
function getDefaultMonth() {
  const cur = getCurrentMonth()
  const cachedScope = getMyScopeSync()
  if (cachedScope && !monthInTenure(cur, cachedScope))
    return latestTenureMonth(cachedScope) ?? ''
  return cur
}

const searchForm = reactive({
  plateNumber: '',
  shopId: '',
  // 默认查看当前结算月份（在岗期不含当前月时由 loadScope 回退到任期内最新月）
  settlementMonth: getDefaultMonth(),
  status: '' as PaintOrderStatus | '',
  isRework: undefined as boolean | undefined,
  categoryId: '' as string,
  isNewPart: undefined as boolean | undefined,
  isAdjustment: false as boolean,
})

// 门店走 dict store 共享缓存，全应用只请求一次（原为每页各自 getShopList）
const { shops, shopColumns, ensureShops, getShopName } = useShopOptions()
const categories = ref<PaintCategory[]>([])
const orders = ref<PaintWorkOrder[]>([])
const loading = ref(false)
const finished = ref(false)
const current = ref(1)
// 每页大小：平衡首屏速度和加载次数
const size = 20
const totalPaintCount = ref(0)
const summaryAmount = ref<number | null>(null)
const showSummaryAmount = computed(
  () => isSuperAdmin() && summaryAmount.value !== null && canViewShopAmount(searchForm.shopId || null, shops.value),
)

function showOrderAmount(order: PaintWorkOrder): boolean {
  if (!isSuperAdmin())
    return false
  return canViewShopAmount(order.shopId, shops.value) && (order as any).totalAmount !== undefined
}
// 汇总「共 N 单」来自分页接口 data.total（不随搜索词变化，见设计方案 5.2）
const totalOrders = ref(0)
// 四类加载状态（V2 P0-2）：加载失败原因 / 分页失败
const loadError = ref('')
const loadingMoreError = ref(false)
// 列表请求序号：只接受最后一次响应，reset 可打断进行中的旧请求
let listReqSeq = 0
// 标记是否已初始化（区分 onMounted 首次加载和 onActivated 重新激活）
let hasInitialized = false

// 总幅数显示格式：默认1位小数，实际值有2位小数时显示2位（与编辑页幅数规则一致）
function formatPaintCount(val?: number | null): string {
  const n = Number(val ?? 0)
  const decimals = String(n).split('.')[1]?.length ?? 0
  return n.toFixed(Math.min(Math.max(decimals, 1), 2))
}
const refreshing = ref(false)

const statusCounts = reactive({
  total: 0,
  draft: 0,
  pending: 0,
  audited: 0,
  settled: 0,
  abnormal: 0,
})

const statusOptions = [
  { label: '全部', value: '', key: 'total' },
  { label: '草稿', value: 'DRAFT', key: 'draft' },
  { label: '待审核', value: 'PENDING', key: 'pending' },
  { label: '已审核', value: 'AUDITED', key: 'audited' },
  { label: '已结算', value: 'SETTLED', key: 'settled' },
  { label: '异常', value: 'ABNORMAL', key: 'abnormal' },
]

const activeStatus = ref(0)
const showFilterPopup = ref(false)

const scope = ref<MyScope | null>(null)
// 月份列统一走 recentMonthOptions（全部月份 + 近 12 个月 ∩ 在岗期）
const monthColumns = computed(() => recentMonthOptions({ includeAll: true, scope: scope.value }))

// ==================== 数据可见范围提示（在岗期口径） ====================

// 数据范围提示的关闭状态按「登录会话」存储：本次登录内关闭不再显示，重新登录后恢复
const SCOPE_HINT_DISMISS_KEY = 'paint-h5-wo-scope-hint-dismissed'
const scopeHintDismissed = ref(!!sessionStorage.getItem(SCOPE_HINT_DISMISS_KEY))

function dismissScopeHint() {
  scopeHintDismissed.value = true
  sessionStorage.setItem(SCOPE_HINT_DISMISS_KEY, '1')
}

const scopeHintText = computed(() => {
  if (!scope.value || scope.value.kind !== 'tenure')
    return ''
  // ISO 时间按本地时区格式化为 yyyy-MM-dd（避免 UTC 截断出现前一天）
  const fmt = (v?: string | null) => {
    if (!v)
      return ''
    const d = new Date(v)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  }
  const parts = scope.value.shops.map((s) => {
    const start = fmt(s.startAt)
    if (s.endAt)
      return `${s.shopName}（${start} ~ ${fmt(s.endAt)}，已离岗）`
    return `${s.shopName}（${start} 至今）`
  })
  return `数据范围：仅可查看您在岗期间结算的工单（按结算月份归属）。${parts.join('；')}`
})

async function loadScope() {
  scope.value = await getMyScopeCached()
  // 任期加载后，若默认/已选结算月份超出在岗期则回退到任期内最新月并刷新列表
  if (searchForm.settlementMonth && !monthInTenure(searchForm.settlementMonth, scope.value)) {
    searchForm.settlementMonth = latestTenureMonth(scope.value) ?? ''
    if (loading.value || hasInitialized)
      reloadList()
  }
}

let categoriesLoaded = false
async function loadCategories() {
  try {
    const res = await getCategories()
    categories.value = (res as any) || []
    categoriesLoaded = true
  }
  catch {
    categories.value = []
  }
}

/** 部位选项只在首次打开筛选面板时加载，避免占用首屏请求；已选部位筛选时提前加载 */
function openFilter() {
  showFilterPopup.value = true
  if (!categoriesLoaded)
    loadCategories()
}

function applyStatusCounts(counts?: WorkOrderStatusCounts) {
  if (!counts)
    return
  Object.assign(statusCounts, {
    total: counts.total || 0,
    draft: counts.draft || 0,
    pending: counts.pending || 0,
    audited: counts.audited || 0,
    settled: counts.settled || 0,
    abnormal: counts.abnormal || 0,
    void: counts.void || 0,
  })
}

async function loadStatusCounts() {
  try {
    const res = await getWorkOrderStatusCounts(searchForm.shopId || undefined, searchForm.settlementMonth || undefined)
    applyStatusCounts(res as any as WorkOrderStatusCounts)
  }
  catch {
    // ignore
  }
}

function buildOrderParams(page: number, withCounts = page === 1) {
  const params: any = {
    current: page,
    size,
    // 列表卡不展示工单项明细，精简投影减小响应体与服务端联表开销
    lite: true,
  }
  if (withCounts)
    params.withCounts = true
  if (searchForm.plateNumber)
    params.plateNumber = searchForm.plateNumber
  if (searchForm.shopId)
    params.shopId = searchForm.shopId
  if (searchForm.settlementMonth)
    params.settlementMonth = searchForm.settlementMonth
  if (searchForm.status)
    params.status = searchForm.status
  if (searchForm.isRework !== undefined)
    params.isRework = searchForm.isRework
  if (searchForm.categoryId)
    params.categoryId = searchForm.categoryId
  if (searchForm.isNewPart !== undefined)
    params.isNewPart = searchForm.isNewPart
  if (searchForm.isAdjustment)
    params.isAdjustment = true
  return params
}

async function loadOrders(reset = false, options: { clear?: boolean } = {}) {
  // 分页加载：loading / 已结束 / 分页失败待重试时不再触发；reset 允许打断旧请求
  if (!reset && (loading.value || finished.value || loadingMoreError.value))
    return

  if (reset) {
    current.value = 1
    finished.value = false
    loadingMoreError.value = false
    loadError.value = ''
    if (options.clear) {
      orders.value = []
      totalOrders.value = 0
      totalPaintCount.value = 0
      summaryAmount.value = null
    }
  }
  else {
    loadingMoreError.value = false
  }

  const seq = ++listReqSeq
  const page = reset ? 1 : current.value
  loading.value = true
  try {
    const params = buildOrderParams(page)
    const res = await getWorkOrderPage(params)
    if (seq !== listReqSeq)
      return
    const data = res as any as PageResult<PaintWorkOrder>
    const list = data.records || []
    if (data.statusCounts)
      applyStatusCounts(data.statusCounts)
    else if (reset)
      // 后端未升级 withCounts 时（分页响应不带 statusCounts）退回独立计数接口
      void loadStatusCounts()

    if (reset) {
      orders.value = list
      totalOrders.value = Number(data.total ?? list.length)
      totalPaintCount.value = data.totalPaintCount || 0
      summaryAmount.value = (data as any).totalAmount ?? null
    }
    else {
      orders.value = [...orders.value, ...list]
      if (data.total !== undefined)
        totalOrders.value = Number(data.total)
      if (data.totalPaintCount !== undefined)
        totalPaintCount.value = data.totalPaintCount || 0
      summaryAmount.value = (data as any).totalAmount ?? null
    }
    loadError.value = ''

    if (list.length < size) {
      finished.value = true
    }
    else if (reset) {
      current.value = 2
    }
    else {
      current.value = page + 1
    }
  }
  catch (e: any) {
    if (seq !== listReqSeq)
      return
    if (reset) {
      // 有旧数据（下拉刷新）时保留旧内容并标记更新失败；无旧数据时显示错误态
      loadError.value = e?.message || '工单加载失败，请重试'
      if (options.clear) {
        orders.value = []
        totalOrders.value = 0
        totalPaintCount.value = 0
        summaryAmount.value = null
      }
    }
    else {
      // 分页失败：保留已加载列表，不把 finished 设为 true，允许点击重试
      loadingMoreError.value = true
    }
  }
  finally {
    if (seq === listReqSeq)
      loading.value = false
  }
}

function retryLoadMore() {
  loadingMoreError.value = false
  loadOrders(false)
}

// ===== 列表脏标记：详情页/建单页删除或改状态后设置，列表返回时据此静默刷新 =====
const LIST_DIRTY_KEY = 'work-order-list-dirty'

function consumeListDirty(): boolean {
  const dirty = sessionStorage.getItem(LIST_DIRTY_KEY) === '1'
  if (dirty)
    sessionStorage.removeItem(LIST_DIRTY_KEY)
  return dirty
}

/**
 * 静默重载已加载的各页（筛选条件不变，替换现有列表）：
 * 修复详情页删除/改状态后 keepAlive 与 sessionStorage 缓存的列表行过期问题，
 * 完成后尽量保持原滚动位置
 */
async function refreshLoadedOrdersSilently() {
  if (loading.value)
    return
  const seq = ++listReqSeq
  const pages = Math.max(1, Math.ceil(orders.value.length / size))
  const prevScroll = window.scrollY || document.documentElement.scrollTop || 0
  loading.value = true
  try {
    const collected: PaintWorkOrder[] = []
    let totalPaint = totalPaintCount.value
    let totalCount = totalOrders.value
    let sawShortPage = false
    for (let page = 1; page <= pages; page++) {
      const res = await getWorkOrderPage(buildOrderParams(page, page === 1))
      if (seq !== listReqSeq)
        return
      const data = res as any as PageResult<PaintWorkOrder>
      const list = data.records || []
      if (data.statusCounts)
        applyStatusCounts(data.statusCounts)
      else
        void loadStatusCounts()
      totalPaint = data.totalPaintCount || 0
      if (data.total !== undefined)
        totalCount = Number(data.total)
      collected.push(...list)
      if (list.length < size) {
        sawShortPage = true
        break
      }
    }
    orders.value = collected
    totalPaintCount.value = totalPaint
    totalOrders.value = totalCount
    finished.value = sawShortPage
    current.value = pages + 1
    loadError.value = ''
    saveListState()
    nextTick(() => window.scrollTo(0, prevScroll))
  }
  catch {
    // 静默刷新失败时保留现有列表（状态计数仍会照常刷新）
  }
  finally {
    if (seq === listReqSeq)
      loading.value = false
  }
}

const exporting = ref(false)

// 跨月结算明细弹层：点击「跨月结算·另结X幅」标签查看同单号各月已结工单
const crossMonth = reactive({
  show: false,
  loading: false,
  orderNo: '',
  currentMonth: '',
  list: [] as { id: string, settlementMonth: string | null, totalPaintCount: string, status: string }[],
})

async function openCrossMonth(order: PaintWorkOrder) {
  crossMonth.orderNo = order.orderNo || ''
  crossMonth.currentMonth = order.settlementMonth || ''
  crossMonth.list = []
  crossMonth.show = true
  crossMonth.loading = true
  try {
    const res: any = await getWorkOrderSettlements(crossMonth.orderNo, searchForm.shopId || undefined)
    crossMonth.list = (res as any) || []
  }
  catch (e: any) {
    crossMonth.show = false
    showNotify({ type: 'danger', message: e?.response?.data?.message || '查询失败' })
  }
  finally {
    crossMonth.loading = false
  }
}

// 导出方式选择：明细台账（含各部位列）/ 幅数汇总（只含总幅数），后端同接口按 mode 区分
const showExportSheet = ref(false)
const exportActions = [
  { name: '导出明细台账', subname: '含日期、车型、车牌、工单号及各部位幅数列' },
  { name: '导出幅数汇总', subname: '只含单号、车牌与总幅数' },
]

function onExport() {
  if (exporting.value)
    return
  if (!searchForm.shopId) {
    showNotify({ type: 'warning', message: '导出前请先在「筛选」中选择门店' })
    openFilter()
    return
  }
  showExportSheet.value = true
}

function onExportSelect(_action: any, index: number) {
  showExportSheet.value = false
  doExport(index === 0 ? 'detail' : 'summary')
}

/** 按当前门店/结算月导出工单 Excel（mode=detail 台账明细 / summary 幅数汇总） */
async function doExport(mode: 'detail' | 'summary') {
  if (exporting.value)
    return
  exporting.value = true
  try {
    const blob: any = await exportWorkOrderExcel(searchForm.shopId, searchForm.settlementMonth || undefined, mode)
    const filename = `${getShopName(searchForm.shopId) || '工单'}_${mode === 'summary' ? '幅数汇总' : '台账明细'}_${searchForm.settlementMonth || '全部'}.xlsx`
    const saved = saveBlobFile(blob instanceof Blob ? blob : new Blob([blob]), filename)
    if (!saved) {
      // 微信内置浏览器不支持 blob 下载，引导用户在系统浏览器打开后再导出
      showDialog({
        title: '微信内暂不支持直接下载',
        message: '请点击右上角「···」选择「在浏览器打开」，再重新导出表格。',
        confirmButtonText: '我知道了',
      })
      return
    }
    showNotify({ type: 'success', message: '已开始下载' })
  }
  catch (e: any) {
    showNotify({ type: 'danger', message: e?.response?.data?.message || e?.message || '导出失败' })
  }
  finally {
    exporting.value = false
  }
}

// 当前已生效筛选条件签名：避免点击月份已即时刷新后，再点「应用筛选」重复请求
let lastLoadedFilterKey = ''

function currentFilterKey() {
  return JSON.stringify([
    searchForm.plateNumber.trim(),
    searchForm.shopId,
    searchForm.settlementMonth,
    searchForm.status,
    searchForm.isRework ?? null,
    searchForm.categoryId,
    searchForm.isNewPart ?? null,
    searchForm.isAdjustment,
  ])
}

/** 按当前筛选条件重新加载列表（分页结果同时带回状态计数，无需再单独请求） */
function reloadList() {
  lastLoadedFilterKey = currentFilterKey()
  loadOrders(true, { clear: true })
}

async function onRefresh() {
  refreshing.value = true
  lastLoadedFilterKey = currentFilterKey()
  // 下拉刷新保留旧内容，失败时标记「更新失败」；分页结果同时带回状态计数
  await loadOrders(true)
  refreshing.value = false
}

function setStatus(index: number) {
  const nextStatus = (statusOptions[index].value || '') as PaintOrderStatus | ''
  if (index === activeStatus.value && (searchForm.status || '') === nextStatus)
    return
  activeStatus.value = index
  searchForm.status = nextStatus
  reloadList()
}

function onSearch() {
  reloadList()
}

function resetFilter() {
  searchForm.shopId = shops.value.length === 1 ? shops.value[0].id : ''
  searchForm.settlementMonth = getDefaultMonth()
  searchForm.isRework = undefined
  searchForm.categoryId = ''
  searchForm.isNewPart = undefined
  searchForm.isAdjustment = false
  showFilterPopup.value = false
  reloadList()
}

function confirmFilter() {
  showFilterPopup.value = false
  // 月份已点击即时刷新（签名一致）时不重复请求；上次加载失败则重试
  if (lastLoadedFilterKey !== currentFilterKey() || loadError.value)
    reloadList()
}

/** 月份点击即生效并刷新列表（筛选面板内仍需点「应用筛选」提交其他条件） */
function onMonthSelect(month: string) {
  if (searchForm.settlementMonth === month)
    return
  searchForm.settlementMonth = month
  reloadList()
}

// ===== 筛选胶囊：已生效条件可单独移除 =====
const filterCount = computed(() => {
  let n = 0
  if (searchForm.settlementMonth)
    n++
  if (searchForm.shopId && shops.value.length > 1)
    n++
  if (searchForm.isRework !== undefined)
    n++
  if (searchForm.categoryId)
    n++
  if (searchForm.isNewPart !== undefined)
    n++
  if (searchForm.isAdjustment)
    n++
  return n
})

const activeFilterChips = computed(() => {
  const chips: { key: string, label: string }[] = []
  if (searchForm.plateNumber.trim())
    chips.push({ key: 'keyword', label: `搜索：${searchForm.plateNumber.trim()}` })
  if (searchForm.settlementMonth)
    chips.push({ key: 'month', label: searchForm.settlementMonth })
  if (searchForm.shopId && shops.value.length > 1)
    chips.push({ key: 'shop', label: getShopName(searchForm.shopId) })
  if (searchForm.isRework !== undefined)
    chips.push({ key: 'rework', label: searchForm.isRework ? '返工' : '非返工' })
  if (searchForm.categoryId) {
    const c = categories.value.find(x => x.id === searchForm.categoryId)
    chips.push({ key: 'category', label: c?.name || '部位' })
  }
  if (searchForm.isNewPart !== undefined)
    chips.push({ key: 'newPart', label: '仅新件' })
  if (searchForm.isAdjustment)
    chips.push({ key: 'adjustment', label: '仅调整单' })
  return chips
})

const hasActiveCondition = computed(() =>
  filterCount.value > 0 || !!searchForm.plateNumber.trim() || !!searchForm.status)

function removeFilterChip(key: string) {
  switch (key) {
    case 'keyword':
      searchForm.plateNumber = ''
      break
    case 'month':
      searchForm.settlementMonth = ''
      break
    case 'shop':
      searchForm.shopId = shops.value.length === 1 ? shops.value[0].id : ''
      break
    case 'rework':
      searchForm.isRework = undefined
      break
    case 'category':
      searchForm.categoryId = ''
      break
    case 'newPart':
      searchForm.isNewPart = undefined
      break
    case 'adjustment':
      searchForm.isAdjustment = false
      break
  }
  reloadList()
}

function clearAllFilters() {
  searchForm.plateNumber = ''
  // 空态「清除筛选」清掉默认月份，回到全部月份，避免清完仍停留在无数据的月份
  searchForm.settlementMonth = ''
  searchForm.isRework = undefined
  searchForm.categoryId = ''
  searchForm.isNewPart = undefined
  searchForm.isAdjustment = false
  searchForm.shopId = shops.value.length === 1 ? shops.value[0].id : ''
  searchForm.status = ''
  activeStatus.value = 0
  reloadList()
}

// ===== 右上「⋯」：车辆管理 / 图片池 / 导出 / 批量选择（按权限显隐，修复 F10） =====
const showMoreSheet = ref(false)
const moreActions = computed(() => {
  const list: { name: string, icon: string }[] = []
  if (allowVehicle.value)
    list.push({ name: '车辆管理', icon: 'logistics' })
  // 图片池入口按图片池任一操作权限显隐，避免只读角色或无图片池权限者进入空操作页
  if (allowImagePool.value)
    list.push({ name: '图片池', icon: 'photo-o' })
  if (allowExport.value)
    list.push({ name: exporting.value ? '导出中…' : '导出工单', icon: 'description' })
  if (allowBatchOcr.value)
    list.push({ name: selectionMode.value ? '退出批量选择' : '批量选择', icon: 'checked' })
  return list
})

function onMoreSelect(action: { name: string }) {
  showMoreSheet.value = false
  switch (action.name) {
    case '车辆管理':
      router.push({ name: 'Vehicle' })
      break
    case '图片池':
      router.push({ name: 'PendingImage' })
      break
    case '导出工单':
      onExport()
      break
    case '批量选择':
    case '退出批量选择':
      toggleSelectionMode()
      break
  }
}

function goToDetail(id: string) {
  saveListState()
  sessionStorage.setItem('work-order-detail-from-list', '1')
  router.push({ name: 'WorkOrderDetail', query: { id } })
}

function onPlateClick(order: PaintWorkOrder) {
  if (selectionMode.value) {
    toggleOrderChecked(order.id)
    return
  }
  goVehicleHistory(order)
}

/** 票据卡第二行：车型 · 日期（多门店时追加门店；结算月仅跨月/筛选需要时展示） */
function orderMeta(order: PaintWorkOrder) {
  const parts: string[] = []
  if (order.carModel)
    parts.push(order.carModel)
  if (order.orderDate)
    parts.push(formatDate(order.orderDate).slice(5))
  if (shops.value.length > 1)
    parts.push(getShopName(order.shopId))
  return parts.join(' · ')
}

/** 票据卡第三行中性标签（跨月另结在插槽中单独渲染，合计最多 2 个） */
function ticketTags(order: PaintWorkOrder) {
  const tags: Array<{ text: string }> = []
  if (order._isSealed)
    tags.push({ text: '已封单' })
  if (order.isAdjustment)
    tags.push({ text: '调整单' })
  if (order.isRework)
    tags.push({ text: '返工' })
  const imgCount = order._count?.images ?? order.images?.length ?? 0
  if (imgCount > 0)
    tags.push({ text: `照片 ${imgCount}` })
  return tags.slice(0, order._hasOtherMonthSettlement ? 1 : 2)
}

function goVehicleHistory(order: any) {
  if (!order.plateNumber)
    return
  if (order.vehicleId) {
    router.push({ name: '/work-order/vehicle-history', query: { id: order.vehicleId, plate: order.plateNumber } })
  }
  else {
    router.push({ name: '/work-order/vehicle-history', query: { plate: order.plateNumber } })
  }
}

function formatDate(dateStr?: string) {
  if (!dateStr)
    return '-'
  return dateStr.slice(0, 10)
}

// ===== 列表状态缓存 =====
const LIST_STATE_KEY = 'work-order-list-state'
const STATE_MAX_AGE = 30 * 60 * 1000

function saveListState() {
  sessionStorage.setItem(
    LIST_STATE_KEY,
    JSON.stringify({
      searchForm: { ...searchForm },
      activeStatus: activeStatus.value,
      current: current.value,
      orders: orders.value,
      finished: finished.value,
      totalPaintCount: totalPaintCount.value,
      totalOrders: totalOrders.value,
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
    lastLoadedFilterKey = currentFilterKey()
    if (state.activeStatus !== undefined)
      activeStatus.value = state.activeStatus
    if (state.current !== undefined)
      current.value = state.current
    if (state.orders)
      orders.value = state.orders
    if (state.finished !== undefined)
      finished.value = state.finished
    if (state.totalPaintCount !== undefined)
      totalPaintCount.value = state.totalPaintCount
    if (state.totalOrders !== undefined)
      totalOrders.value = state.totalOrders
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

// 首页等携带状态筛选跳转（key 由首页设置，读取后清除）
const STATUS_QUERY_KEY = 'work-order-status-query'
function applyStatusFromSession(): boolean {
  const q = sessionStorage.getItem(STATUS_QUERY_KEY)
  if (!q)
    return false
  sessionStorage.removeItem(STATUS_QUERY_KEY)
  const idx = statusOptions.findIndex(o => o.value === q)
  if (idx === -1)
    return false
  activeStatus.value = idx
  searchForm.status = q as PaintOrderStatus
  return true
}

/**
 * onMounted 首次加载：尝试从 sessionStorage 恢复（如页面刷新场景），否则全新加载
 */
function initOnMounted() {
  const fromDetail = sessionStorage.getItem('work-order-detail-from-list') === '1'
  if (fromDetail) {
    sessionStorage.removeItem('work-order-detail-from-list')
    const restored = restoreListState()
    if (restored) {
      // 详情页有删除/改状态等操作时行数据可能过期：
      // 保留用户筛选条件与浏览位置，仅静默重载已加载页
      // （静默重载会一并刷新状态计数；等 restoreListState 的滚动恢复 nextTick 执行后）
      if (consumeListDirty()) {
        void nextTick(() => refreshLoadedOrdersSilently())
      }
      else {
        loadStatusCounts()
      }
      return
    }
  }
  clearListState()
  applyStatusFromSession()
  reloadList()
}

/**
 * onActivated 重新激活（keepAlive 组件从详情页返回）
 * - 不强制重新加载列表（依赖 keepAlive 内存缓存保留列表数据）
 * - 但需刷新状态计数（详情页可能改了工单状态）
 * - 恢复滚动位置
 * - 重新设置 IntersectionObserver（防止组件被销毁重建后失效）
 * @param fromDetailExit 是否从详情页返回
 */
function reactivateOnActivated(fromDetailExit: boolean) {
  if (fromDetailExit) {
    sessionStorage.removeItem('work-order-detail-from-list')
    // 详情页删除/改状态后，静默重载已加载页修复过期的列表行（同时刷新状态计数）
    const dirty = consumeListDirty()
    if (dirty) {
      void refreshLoadedOrdersSilently()
    }
    else {
      loadStatusCounts()
      // 恢复滚动位置（keepAlive 内存缓存保留了列表，但滚动位置可能丢失）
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
  }
  // 重新设置 IntersectionObserver（组件可能经历了 onDeactivate -> onActivate）
  nextTick(() => setupScrollObserver())
}

// ===== 批量 OCR =====
const selectionMode = ref(false)
const checkedOrderIds = ref<string[]>([])
const showBatchOcr = ref(false)
const batchOcrLoading = ref(false)
const batchOcrMode = ref<'selected' | 'all'>('selected')
const batchOcrCancelled = ref(false)
const batchOcrProgress = ref({ current: 0, total: 0, success: 0, failed: 0, skipped: 0 })
const batchOcrResult = ref<{ success: number, failed: number, skipped: number, details: string[] } | null>(null)

function canBatchOcr(order: PaintWorkOrder): boolean {
  return (order.status === 'DRAFT' || order.status === 'PENDING') && !!order.images && order.images.length > 0
}

const ocrPendingSelectedCount = computed(() => orders.value.filter(o => checkedOrderIds.value.includes(o.id) && canBatchOcr(o)).length)
const ocrPendingAllCount = computed(() => orders.value.filter(o => canBatchOcr(o)).length)

function toggleSelectionMode() {
  selectionMode.value = !selectionMode.value
  if (!selectionMode.value)
    checkedOrderIds.value = []
}

/** 从首页携带状态筛选进入时：清空旧筛选行并重新加载 */
function reloadForStatusQuery() {
  activeStatus.value = statusOptions.findIndex(o => o.value === (searchForm.status || ''))
  if (activeStatus.value < 0)
    activeStatus.value = 0
  reloadList()
}

function toggleOrderChecked(id: string) {
  const idx = checkedOrderIds.value.indexOf(id)
  if (idx >= 0)
    checkedOrderIds.value.splice(idx, 1)
  else checkedOrderIds.value.push(id)
}

const allChecked = computed(() => {
  return orders.value.length > 0 && orders.value.every(o => checkedOrderIds.value.includes(o.id))
})

function toggleSelectAll() {
  if (allChecked.value) {
    checkedOrderIds.value = []
  }
  else {
    checkedOrderIds.value = orders.value.map(o => o.id)
  }
}

function openBatchOcr() {
  if (!allowBatchOcr.value)
    return
  // 先检查是否有可处理的工单
  const pendingSelected = orders.value.filter(o => checkedOrderIds.value.includes(o.id) && canBatchOcr(o))
  const pendingAll = orders.value.filter(o => canBatchOcr(o))
  const pendingCount = checkedOrderIds.value.length > 0 ? pendingSelected.length : pendingAll.length
  if (pendingCount === 0) {
    showNotify({ type: 'warning', message: '没有可OCR处理的工单（需为草稿/待审核、有图片、有空白字段）' })
    return
  }
  batchOcrLoading.value = false
  batchOcrCancelled.value = false
  batchOcrResult.value = null
  batchOcrProgress.value = { current: 0, total: 0, success: 0, failed: 0, skipped: 0 }
  batchOcrMode.value = checkedOrderIds.value.length > 0 ? 'selected' : 'all'
  showBatchOcr.value = true
}

function cancelBatchOcr() {
  batchOcrCancelled.value = true
}

function closeBatchOcr() {
  if (batchOcrLoading.value)
    return
  showBatchOcr.value = false
}

function getOcrPendingOrders(): PaintWorkOrder[] {
  if (batchOcrMode.value === 'selected') {
    return orders.value.filter(o => checkedOrderIds.value.includes(o.id) && canBatchOcr(o))
  }
  return orders.value.filter(o => canBatchOcr(o))
}

async function handleBatchOcrFill() {
  const pendingOrders = getOcrPendingOrders()
  if (pendingOrders.length === 0) {
    showNotify({ type: 'warning', message: '没有符合条件的工单' })
    return
  }

  batchOcrLoading.value = true
  batchOcrCancelled.value = false
  batchOcrResult.value = null
  batchOcrProgress.value = { current: 0, total: pendingOrders.length, success: 0, failed: 0, skipped: 0 }
  const details: string[] = []

  for (const order of pendingOrders) {
    if (batchOcrCancelled.value) {
      details.push(`已取消，剩余 ${pendingOrders.length - batchOcrProgress.value.current} 条未处理`)
      break
    }
    batchOcrProgress.value.current++

    try {
      const imageUrl = order.images![0].url
      const file = await fetchImageAsFile(imageUrl)
      const compressed = await compressImage(file)
      const ocrResult = await ocrRecognizeImage(compressed, order.shopId)

      const updateData: any = { id: order.id }
      const filledFields: string[] = []

      if (!order.plateNumber && ocrResult.plateNumber) {
        updateData.plateNumber = ocrResult.plateNumber
        filledFields.push('车牌号')
      }
      if (ocrResult.orderNo) {
        if (!order.orderNo || order.orderNo !== ocrResult.orderNo) {
          updateData.orderNo = ocrResult.orderNo
          filledFields.push(order.orderNo ? '工单号(覆盖)' : '工单号')
        }
      }
      if (!order.customerName && ocrResult.customerName) {
        updateData.customerName = ocrResult.customerName
        filledFields.push('客户名')
      }
      if (!order.phone && ocrResult.phone) {
        updateData.phone = ocrResult.phone
        filledFields.push('电话')
      }
      if (!order.carModel && ocrResult.carModel) {
        updateData.carModel = ocrResult.carModel
        filledFields.push('车型')
      }
      if (ocrResult.vin) {
        if (!order.vin || order.vin !== ocrResult.vin) {
          updateData.vin = ocrResult.vin
          filledFields.push(order.vin ? '车架号(覆盖)' : '车架号')
        }
        // VIN 修正提示
        if ((ocrResult as any).vinCorrected && (ocrResult as any).vinOriginal) {
          details.push(`${order.orderNo || order.id}: 车架号自动修正「${(ocrResult as any).vinOriginal}」→「${ocrResult.vin}」`)
        }
      }
      if (ocrResult.brand) {
        if (!order.brand || order.brand !== ocrResult.brand) {
          updateData.brand = ocrResult.brand
          filledFields.push(order.brand ? '品牌(覆盖)' : '品牌')
        }
      }
      if (ocrResult.date) {
        const orderDateStr = order.orderDate ? order.orderDate.slice(0, 10) : ''
        if (!orderDateStr || orderDateStr !== ocrResult.date) {
          updateData.orderDate = ocrResult.date
          filledFields.push(orderDateStr ? '工单日期(覆盖)' : '工单日期')
        }
      }

      if (filledFields.length === 0) {
        batchOcrProgress.value.skipped++
        details.push(`${order.orderNo || order.id}: 识别结果无有效数据，跳过`)
        continue
      }

      await updateWorkOrder(updateData)
      batchOcrProgress.value.success++
      details.push(`${order.orderNo || order.id}: 填充 ${filledFields.join('、')}`)
    }
    catch (e: any) {
      batchOcrProgress.value.failed++
      details.push(`${order.orderNo || order.id}: 失败 - ${e?.message || '未知错误'}`)
    }
  }

  batchOcrLoading.value = false
  batchOcrResult.value = {
    success: batchOcrProgress.value.success,
    failed: batchOcrProgress.value.failed,
    skipped: batchOcrProgress.value.skipped,
    details,
  }

  const type = batchOcrProgress.value.failed === 0 ? 'success' : 'warning'
  showNotify({
    type,
    message: `OCR填充完成：成功 ${batchOcrProgress.value.success} 条，失败 ${batchOcrProgress.value.failed} 条，跳过 ${batchOcrProgress.value.skipped} 条`,
  })

  await loadOrders(true)
  selectionMode.value = false
  checkedOrderIds.value = []
}

// ===== 批量结算 =====
const batchSettleLoading = ref(false)
const batchUnsettleLoading = ref(false)

const settleableIds = computed(() => {
  return orders.value
    .filter(o => checkedOrderIds.value.includes(o.id) && o.status === 'AUDITED' && !o._isSealed)
    .map(o => o.id)
})

const unsettleableIds = computed(() => {
  return orders.value
    .filter(o => checkedOrderIds.value.includes(o.id) && o.status === 'SETTLED' && !o._isSealed)
    .map(o => o.id)
})

async function handleBatchSettle() {
  if (!allowBatchSettle.value) {
    showNotify({ type: 'warning', message: '无批量结算权限' })
    return
  }
  const ids = settleableIds.value
  if (ids.length === 0) {
    showNotify({ type: 'warning', message: '选中的工单中没有可结算的（需为已审核且未封单）' })
    return
  }
  batchSettleLoading.value = true
  try {
    const res = await batchSettleWorkOrders(ids)
    if (res.failed === 0) {
      showNotify({ type: 'success', message: `批量结算成功：${res.success} 条` })
    }
    else {
      showNotify({ type: 'warning', message: `结算完成：成功 ${res.success} 条，失败 ${res.failed} 条` })
    }
    checkedOrderIds.value = []
    await loadOrders(true)
  }
  catch (e: any) {
    showNotify({ type: 'danger', message: e?.message || '批量结算失败' })
  }
  finally {
    batchSettleLoading.value = false
  }
}

async function handleBatchUnsettle() {
  if (!allowBatchUnsettle.value) {
    showNotify({ type: 'warning', message: '无批量取消结算权限' })
    return
  }
  const ids = unsettleableIds.value
  if (ids.length === 0) {
    showNotify({ type: 'warning', message: '选中的工单中没有可取消结算的（需为已结算且未封单）' })
    return
  }
  batchUnsettleLoading.value = true
  try {
    const res = await batchUnsettleWorkOrders(ids)
    if (res.failed === 0) {
      showNotify({ type: 'success', message: `批量取消结算成功：${res.success} 条` })
    }
    else {
      showNotify({ type: 'warning', message: `取消结算完成：成功 ${res.success} 条，失败 ${res.failed} 条` })
    }
    checkedOrderIds.value = []
    await loadOrders(true)
  }
  catch (e: any) {
    showNotify({ type: 'danger', message: e?.message || '批量取消结算失败' })
  }
  finally {
    batchUnsettleLoading.value = false
  }
}

function onCardClick(order: PaintWorkOrder) {
  if (selectionMode.value)
    toggleOrderChecked(order.id)
  else goToDetail(order.id)
}

// ===== 合并工单 =====
const showMergePopup = ref(false)
const mergeLoading = ref(false)
const mergeTarget = ref<PaintWorkOrder | null>(null)
const mergeCandidates = ref<PaintWorkOrder[]>([])
const mergeSelectedIds = ref<string[]>([])

async function openMergePopup(order: PaintWorkOrder) {
  if (!allowMerge.value) {
    showNotify({ type: 'warning', message: '无合并工单权限' })
    return
  }
  if (!order.orderNo) {
    showNotify({ type: 'warning', message: '该工单缺少工单号，无法查找重复工单' })
    return
  }
  mergeTarget.value = order
  mergeSelectedIds.value = []
  mergeLoading.value = true
  showMergePopup.value = true
  try {
    const res = await findDuplicateWorkOrders(order.orderNo, order.id, order.settlementMonth)
    const list = (res as any as PaintWorkOrder[]) || []
    mergeCandidates.value = list
    mergeSelectedIds.value = list.map(o => o.id)
  }
  catch {
    showNotify({ type: 'danger', message: '查找重复工单失败' })
    mergeCandidates.value = []
  }
  finally {
    mergeLoading.value = false
  }
}

function toggleMergeSelect(orderId: string) {
  const idx = mergeSelectedIds.value.indexOf(orderId)
  if (idx >= 0)
    mergeSelectedIds.value.splice(idx, 1)
  else mergeSelectedIds.value.push(orderId)
}

async function handleMerge() {
  if (!mergeTarget.value || mergeSelectedIds.value.length === 0)
    return
  mergeLoading.value = true
  try {
    await mergeWorkOrders(mergeTarget.value.id, mergeSelectedIds.value)
    showNotify({ type: 'success', message: '工单合并成功' })
    showMergePopup.value = false
    mergeSelectedIds.value = []
    reloadList()
  }
  catch (e: any) {
    showNotify({ type: 'danger', message: e?.message || '合并失败' })
  }
  finally {
    mergeLoading.value = false
  }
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
        loadOrders()
      }
    },
    { root: null, rootMargin: '200px', threshold: 0 },
  )
  scrollObserver.observe(sentinelRef.value)
}

onMounted(() => {
  // 仅绑定 1 个门店时自动选中（沿用原 loadShops 的副作用，改为消费共享缓存）
  ensureShops().then((list) => {
    if (list.length === 1 && !searchForm.shopId)
      searchForm.shopId = list[0].id
  })
  loadScope()
  initOnMounted()
  // 恢复的筛选条件含部位时需提前加载部位名称用于回显筛选胶囊
  if (searchForm.categoryId)
    loadCategories()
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
  // 已初始化的重新激活：从详情页返回时刷新状态计数+恢复滚动+重设 observer
  const fromDetail = sessionStorage.getItem('work-order-detail-from-list') === '1'
  if (!fromDetail && applyStatusFromSession()) {
    // 从首页携带状态筛选进入，重新加载列表
    reloadForStatusQuery()
  }
  else {
    reactivateOnActivated(fromDetail)
  }
})
</script>

<template>
  <div class="order-page">
    <!-- 顶部标题 + 右上「⋯」 -->
    <div class="page-head">
      <h1 class="cc-h1">
        工单
      </h1>
      <button
        v-if="moreActions.length"
        type="button"
        class="cc-icon-btn"
        aria-label="更多操作"
        @click="showMoreSheet = true"
      >
        <van-icon name="ellipsis" size="22" />
      </button>
    </div>

    <!-- 搜索框：绑定 searchForm.plateNumber（后端已支持车牌号 OR 工单号） -->
    <div class="search-box">
      <van-icon name="search" size="16" class="search-ico" />
      <input
        v-model="searchForm.plateNumber"
        class="search-input"
        type="search"
        placeholder="搜索车牌号 / 工单号"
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

    <!-- 筛选胶囊行：筛选入口 + 已生效条件（可单个 × 掉） -->
    <div class="cc-chips filter-chips">
      <button
        type="button"
        class="cc-chip"
        :class="{ on: filterCount > 0 }"
        @click="openFilter"
      >
        <van-icon name="filter-o" size="14" />
        筛选<span v-if="filterCount > 0" class="chip-n">{{ filterCount }}</span>
      </button>
      <button
        v-for="chip in activeFilterChips"
        :key="chip.key"
        type="button"
        class="cc-chip on"
        :aria-label="`移除筛选 ${chip.label}`"
        @click="removeFilterChip(chip.key)"
      >
        {{ chip.label }}<span class="x">×</span>
      </button>
    </div>

    <!-- 数据可见范围提示（在岗期口径） -->
    <div v-if="scopeHintText && !scopeHintDismissed" class="scope-hint">
      <van-icon name="info-o" size="14" />
      <span>{{ scopeHintText }}</span>
      <button type="button" class="scope-close" aria-label="关闭提示" @click="dismissScopeHint">
        <van-icon name="cross" size="12" />
      </button>
    </div>

    <!-- 状态页签（可横滑，带计数；不新增作废 Tab） -->
    <div class="tabs-wrap">
      <div class="cc-tabs">
        <button
          v-for="(item, index) in statusOptions"
          :key="item.value"
          type="button"
          class="cc-tab"
          :class="{ on: activeStatus === index }"
          @click="setStatus(index)"
        >
          {{ item.label }}<span class="n">{{ statusCounts[item.key as keyof typeof statusCounts] || 0 }}</span>
        </button>
      </div>
    </div>

    <!-- 汇总行：共 N 单 · 合计 X 幅 来自接口聚合（不随搜索词变化） -->
    <div v-if="orders.length > 0 || loading" class="summary-row">
      <span class="sum-main">
        共 {{ totalOrders }} 单 · 合计 {{ formatPaintCount(totalPaintCount) }} 幅
        <template v-if="showSummaryAmount">· 金额 {{ formatMoney(summaryAmount) }}</template>
      </span>
      <span class="sum-sort">重复单置顶 · 工单号升序</span>
    </div>

    <van-pull-refresh v-model="refreshing" @refresh="onRefresh">
      <div class="list-wrap">
        <!-- 旧数据刷新失败：保留旧内容 + 更新失败提示 -->
        <button
          v-if="loadError && orders.length > 0"
          type="button"
          class="retry-strip"
          @click="loadOrders(true)"
        >
          <van-icon name="warning-o" size="14" />
          <span>更新失败，当前显示上次结果 · 点击重试</span>
        </button>

        <!-- 首屏加载骨架 -->
        <div v-if="loading && orders.length === 0" class="skeleton-list">
          <div v-for="i in 3" :key="i" class="skeleton-card">
            <van-skeleton title :row="2" />
          </div>
        </div>

        <!-- 加载失败且无可用数据 -->
        <div v-else-if="loadError && orders.length === 0 && !loading" class="state-card">
          <div class="state-ico">
            <van-icon name="warning-o" size="22" />
          </div>
          <b>工单加载失败</b>
          <span>{{ loadError }}</span>
          <button type="button" class="cc-btn sm" @click="loadOrders(true, { clear: true })">
            重新加载
          </button>
        </div>

        <!-- 空态：区分「无数据」与「筛选无结果」 -->
        <div v-else-if="orders.length === 0 && !loading" class="empty-wrap">
          <AppEmpty
            :description="hasActiveCondition ? '当前条件下暂无工单' : '暂无工单数据'"
            :hint="hasActiveCondition ? '可调整筛选条件或清除筛选' : '点击底栏中央「建单」拍照上传，或手动录入工单'"
            icon="orders-o"
          />
          <button
            v-if="hasActiveCondition"
            type="button"
            class="cc-btn sec sm empty-clear"
            @click="clearAllFilters"
          >
            清除筛选
          </button>
        </div>

        <!-- 票据卡列表 -->
        <div v-else class="ticket-list">
          <AppOrderTicket
            v-for="order in orders"
            :key="order.id"
            :order="order"
            :meta="orderMeta(order)"
            :tags="ticketTags(order)"
            :duplicate-count="order._isDuplicate ? (order._duplicateCount || 2) : 0"
            :plate-clickable="!!order.plateNumber"
            :can-merge="allowMerge"
            :class="{ selecting: selectionMode }"
            @click="onCardClick(order)"
            @merge="(o: Record<string, any>) => openMergePopup(o as PaintWorkOrder)"
            @plate="(o: Record<string, any>) => onPlateClick(o as PaintWorkOrder)"
          >
            <template #leading>
              <span v-if="selectionMode" class="tk-check">
                <van-checkbox
                  :model-value="checkedOrderIds.includes(order.id)"
                  shape="square"
                  @click.stop="toggleOrderChecked(order.id)"
                />
              </span>
            </template>
            <template #tags>
              <button
                v-if="order._hasOtherMonthSettlement"
                type="button"
                class="cc-tag cross-tag"
                @click.stop="openCrossMonth(order)"
              >
                跨月另结 {{ formatPaintCount(order._otherMonthPaintCount ?? 0) }} 幅
              </button>
              <span v-if="showOrderAmount(order)" class="cc-tag" style="color: var(--text-primary, #323233)">
                产值 {{ formatMoney((order as any).totalAmount) }}
              </span>
            </template>
          </AppOrderTicket>
        </div>

        <!-- 尾部提示：已显示最近 N / 总数 · 上滑加载更多 -->
        <div v-if="loading && orders.length > 0" class="tail-loading">
          <van-loading size="18">
            加载中…
          </van-loading>
        </div>
        <button
          v-else-if="loadingMoreError"
          type="button"
          class="tail-retry"
          @click="retryLoadMore"
        >
          加载失败，点击重试
        </button>
        <div v-else-if="orders.length > 0" class="tail-text">
          <template v-if="finished">
            已显示全部 {{ orders.length }} 单
          </template>
          <template v-else>
            已显示最近 {{ orders.length }} / {{ totalOrders }} 单 · 上滑加载更多
          </template>
        </div>

        <div ref="sentinelRef" class="scroll-sentinel" />
      </div>
    </van-pull-refresh>

    <!-- 批量选择底部栏 -->
    <div v-if="selectionMode" class="selection-bar">
      <div class="sb-row">
        <div class="sb-all" @click="toggleSelectAll">
          <van-checkbox :model-value="allChecked" shape="square" />
          <span>全选</span>
        </div>
        <span class="sb-info">已选 <b>{{ checkedOrderIds.length }}</b> 条</span>
        <button type="button" class="cc-btn sec xs" @click="toggleSelectionMode">
          取消
        </button>
      </div>
      <div class="sb-actions">
        <button
          v-if="allowBatchOcr"
          type="button"
          class="cc-btn ghost xs"
          :disabled="ocrPendingSelectedCount === 0"
          @click="openBatchOcr"
        >
          OCR ({{ ocrPendingSelectedCount }})
        </button>
        <button
          v-if="allowBatchSettle"
          type="button"
          class="cc-btn xs"
          :disabled="settleableIds.length === 0 || batchSettleLoading"
          @click="handleBatchSettle"
        >
          {{ batchSettleLoading ? '结算中…' : `批量结算 (${settleableIds.length})` }}
        </button>
        <button
          v-if="allowBatchUnsettle"
          type="button"
          class="cc-btn sec xs"
          :disabled="unsettleableIds.length === 0 || batchUnsettleLoading"
          @click="handleBatchUnsettle"
        >
          {{ batchUnsettleLoading ? '处理中…' : `取消结算 (${unsettleableIds.length})` }}
        </button>
      </div>
    </div>

    <!-- 右上「⋯」更多操作面板 -->
    <AppSheet v-model:show="showMoreSheet" title="更多操作">
      <div class="cc-list-card sheet-list">
        <button
          v-for="a in moreActions"
          :key="a.name"
          type="button"
          class="cc-list-row"
          @click="onMoreSelect(a)"
        >
          <span class="cc-list-ico"><van-icon :name="a.icon" size="18" /></span>
          <span>{{ a.name }}</span>
          <van-icon name="arrow" class="arrow" size="14" />
        </button>
      </div>
    </AppSheet>

    <!-- 筛选面板 -->
    <AppSheet v-model:show="showFilterPopup" title="筛选工单">
      <div class="filter-body">
        <div class="filter-group">
          <div class="fg-title">
            结算月份
          </div>
          <div class="fg-opts">
            <button
              v-for="m in monthColumns"
              :key="m.value"
              type="button"
              class="fg-opt"
              :class="{ on: searchForm.settlementMonth === m.value }"
              @click="onMonthSelect(m.value)"
            >
              {{ m.text }}
            </button>
          </div>
        </div>
        <div class="filter-group">
          <div class="fg-title">
            所属门店
          </div>
          <div class="fg-opts">
            <button
              v-for="s in shopColumns"
              :key="s.value"
              type="button"
              class="fg-opt"
              :class="{ on: searchForm.shopId === s.value }"
              @click="searchForm.shopId = s.value"
            >
              {{ s.text }}
            </button>
          </div>
        </div>
        <div class="filter-group">
          <div class="fg-title">
            返工标记
          </div>
          <div class="fg-opts">
            <button
              type="button"
              class="fg-opt"
              :class="{ on: searchForm.isRework === undefined }"
              @click="searchForm.isRework = undefined"
            >
              全部
            </button>
            <button
              type="button"
              class="fg-opt"
              :class="{ on: searchForm.isRework === true }"
              @click="searchForm.isRework = true"
            >
              是
            </button>
            <button
              type="button"
              class="fg-opt"
              :class="{ on: searchForm.isRework === false }"
              @click="searchForm.isRework = false"
            >
              否
            </button>
          </div>
        </div>
        <div class="filter-group">
          <div class="fg-title">
            调整单
          </div>
          <div class="fg-opts">
            <button
              type="button"
              class="fg-opt"
              :class="{ on: !searchForm.isAdjustment }"
              @click="searchForm.isAdjustment = false"
            >
              全部工单
            </button>
            <button
              type="button"
              class="fg-opt"
              :class="{ on: searchForm.isAdjustment }"
              @click="searchForm.isAdjustment = true"
            >
              仅看调整单
            </button>
          </div>
        </div>
        <div class="filter-group">
          <div class="fg-title">
            部位
          </div>
          <div class="fg-opts">
            <button
              type="button"
              class="fg-opt"
              :class="{ on: searchForm.categoryId === '' }"
              @click="searchForm.categoryId = ''"
            >
              全部部位
            </button>
            <button
              v-for="c in categories"
              :key="c.id"
              type="button"
              class="fg-opt"
              :class="{ on: searchForm.categoryId === c.id }"
              @click="searchForm.categoryId = c.id"
            >
              {{ c.name }}
            </button>
          </div>
        </div>
        <div class="filter-group">
          <div class="fg-title">
            新件
          </div>
          <div class="fg-opts">
            <button
              type="button"
              class="fg-opt"
              :class="{ on: searchForm.isNewPart === undefined }"
              @click="searchForm.isNewPart = undefined"
            >
              全部
            </button>
            <button
              type="button"
              class="fg-opt"
              :class="{ on: searchForm.isNewPart === true }"
              @click="searchForm.isNewPart = true"
            >
              仅新件
            </button>
          </div>
        </div>
      </div>
      <template #footer>
        <button type="button" class="cc-btn sec" @click="resetFilter">
          重置
        </button>
        <button type="button" class="cc-btn" @click="confirmFilter">
          应用筛选
        </button>
      </template>
    </AppSheet>

    <!-- 导出方式选择 -->
    <AppSheet v-model:show="showExportSheet" title="导出工单">
      <div class="cc-list-card sheet-list">
        <button
          v-for="(a, i) in exportActions"
          :key="a.name"
          type="button"
          class="cc-list-row export-row"
          @click="onExportSelect(a, i)"
        >
          <span class="cc-list-ico"><van-icon name="description" size="18" /></span>
          <span class="exp-main">
            <b>{{ a.name }}</b>
            <small>{{ a.subname }}</small>
          </span>
          <van-icon name="arrow" class="arrow" size="14" />
        </button>
      </div>
    </AppSheet>

    <!-- 跨月结算明细 -->
    <van-popup v-model:show="crossMonth.show" position="center" round class="cross-pop">
      <div class="cross-pop-title">
        跨月结算明细
      </div>
      <div class="cross-pop-sub">
        {{ crossMonth.orderNo }}
      </div>
      <div v-if="crossMonth.loading" class="cross-pop-loading">
        <van-loading size="20">
          加载中…
        </van-loading>
      </div>
      <template v-else>
        <button
          v-for="item in crossMonth.list"
          :key="item.id"
          type="button"
          class="cm-item"
          @click="goToDetail(item.id)"
        >
          <span class="cm-month">
            {{ item.settlementMonth || '未结算' }}
            <em v-if="(item.settlementMonth || '') === crossMonth.currentMonth">当前</em>
          </span>
          <span class="cm-count">{{ Number(item.totalPaintCount || 0) }} 幅</span>
          <OrderStatusTag :status="item.status" />
        </button>
        <div v-if="!crossMonth.list.length" class="cross-pop-empty">
          暂无结算记录
        </div>
      </template>
      <button type="button" class="cc-btn sec sm cross-pop-close" @click="crossMonth.show = false">
        关闭
      </button>
    </van-popup>

    <!-- 批量 OCR 弹窗 -->
    <van-popup
      v-model:show="showBatchOcr"
      position="center"
      round
      :close-on-click-overlay="!batchOcrLoading"
      :closeable="!batchOcrLoading"
      class="batch-ocr-popup"
    >
      <div class="batch-ocr-content">
        <div class="batch-ocr-title">
          一键OCR识别填充
        </div>
        <div class="batch-ocr-desc">
          仅处理待审核/草稿状态、含图片且存在空白字段的工单。
        </div>
        <div class="batch-ocr-section-title">
          处理范围
        </div>
        <van-radio-group v-model="batchOcrMode" :disabled="batchOcrLoading" direction="horizontal" class="batch-ocr-mode">
          <van-radio name="selected" :disabled="checkedOrderIds.length === 0">
            选中工单
          </van-radio>
          <van-radio name="all">
            已加载全部
          </van-radio>
        </van-radio-group>
        <div class="batch-ocr-pending">
          可处理数量：<b>{{ batchOcrMode === 'selected' ? ocrPendingSelectedCount : ocrPendingAllCount }} 条</b>
        </div>
        <div v-if="batchOcrLoading || batchOcrResult" class="batch-ocr-progress">
          <div class="progress-head">
            <span>{{ batchOcrProgress.current }} / {{ batchOcrProgress.total }}</span>
          </div>
          <van-progress
            :percentage="batchOcrProgress.total > 0 ? Math.round(batchOcrProgress.current / batchOcrProgress.total * 100) : 0"
            :show-pivot="true"
            stroke-width="6"
          />
          <div class="progress-stats">
            <span class="ok ps">成功 {{ batchOcrProgress.success }}</span>
            <span class="fail ps">失败 {{ batchOcrProgress.failed }}</span>
            <span class="skip ps">跳过 {{ batchOcrProgress.skipped }}</span>
          </div>
        </div>
        <div v-if="batchOcrResult" class="batch-ocr-result">
          <div class="result-summary" :class="{ 'has-failed': batchOcrResult.failed > 0 }">
            OCR填充完成：成功 {{ batchOcrResult.success }} 条，失败 {{ batchOcrResult.failed }} 条，跳过 {{ batchOcrResult.skipped }} 条
          </div>
          <div class="result-details">
            <div v-for="(detail, idx) in batchOcrResult.details" :key="idx" class="detail-line">
              {{ detail }}
            </div>
          </div>
        </div>
        <div class="batch-ocr-actions">
          <button v-if="batchOcrLoading" type="button" class="cc-btn block" @click="cancelBatchOcr">
            取消处理
          </button>
          <button v-else-if="batchOcrResult" type="button" class="cc-btn block" @click="closeBatchOcr">
            关闭
          </button>
          <button
            v-else
            type="button"
            class="cc-btn block"
            :class="{ disabled: (batchOcrMode === 'selected' ? ocrPendingSelectedCount : ocrPendingAllCount) === 0 }"
            :disabled="(batchOcrMode === 'selected' ? ocrPendingSelectedCount : ocrPendingAllCount) === 0"
            @click="handleBatchOcrFill"
          >
            开始识别填充
          </button>
        </div>
      </div>
    </van-popup>

    <!-- 合并重复工单 -->
    <AppSheet v-model:show="showMergePopup" title="合并重复工单">
      <div v-if="mergeLoading && mergeCandidates.length === 0" class="merge-loading">
        <van-loading size="20">
          查找中…
        </van-loading>
      </div>
      <AppEmpty v-else-if="mergeCandidates.length === 0" description="未找到重复工单" icon="search" />
      <div v-else class="merge-body">
        <div class="cc-hint-strip merge-tip">
          <van-icon name="info-o" class="cc-info-ico" />
          <span>仅合并图片；若当前工单缺少车牌号、车型等基础信息会自动补齐；当前工单幅数明细保持不变。</span>
        </div>
        <div class="merge-target">
          <span class="mt-label">当前工单</span>
          <span class="plate">{{ mergeTarget?.plateNumber || '未识别车牌' }}</span>
          <span class="mt-no">{{ mergeTarget?.orderNo || '-' }}</span>
        </div>
        <div class="merge-cands-title">
          选择要合并的工单（已选 {{ mergeSelectedIds.length }} 条）
        </div>
        <div class="merge-cands">
          <div
            v-for="item in mergeCandidates"
            :key="item.id"
            class="merge-cand"
            :class="{ on: mergeSelectedIds.includes(item.id) }"
            @click="toggleMergeSelect(item.id)"
          >
            <van-checkbox
              :model-value="mergeSelectedIds.includes(item.id)"
              shape="square"
              @click.stop
            />
            <span class="mc-main">
              <b>{{ item.plateNumber || '未识别车牌' }}</b>
              <small>{{ item.shop?.name || getShopName(item.shopId) }} · {{ item.images?.length || 0 }} 张图片 · {{ formatDate(item.orderDate) }}</small>
            </span>
          </div>
        </div>
      </div>
      <template #footer>
        <button type="button" class="cc-btn sec" @click="showMergePopup = false">
          取消
        </button>
        <button
          type="button"
          class="cc-btn danger-fill"
          :disabled="mergeSelectedIds.length === 0 || mergeLoading"
          @click="handleMerge"
        >
          {{ mergeLoading ? '合并中…' : `合并选中的 ${mergeSelectedIds.length} 条` }}
        </button>
      </template>
    </AppSheet>
  </div>
</template>

<route lang="json5">
{
  name: 'WorkOrder',
  meta: {
    keepAlive: true
  }
}
</route>

<style lang="less" scoped>
.order-page {
  min-height: 100vh;
  background: var(--color-bg);
  padding: 0 16px calc(110px + env(safe-area-inset-bottom));
}

.page-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: calc(14px + env(safe-area-inset-top)) 0 4px;
}

/* 搜索框 */
.search-box {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 44px;
  margin-top: 8px;
  padding: 0 12px;
  border: 1px solid var(--color-border);
  border-radius: 13px;
  background: var(--color-surface);
  transition: border-color 0.12s ease;

  &:focus-within {
    border-color: var(--signal-action);
    box-shadow: 0 0 0 3px rgba(21, 94, 239, 0.1);
  }
}

.search-ico {
  flex: none;
  color: var(--text-tertiary);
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
  font-weight: 500;
  color: var(--text-primary);

  &::placeholder {
    color: var(--text-tertiary);
    font-weight: 400;
  }

  &::-webkit-search-cancel-button {
    display: none;
  }
}

.search-clear {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  margin-right: -6px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--text-tertiary);
  cursor: pointer;
}

.filter-chips {
  margin-top: 10px;
  padding-bottom: 0;

  .chip-n {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 16px;
    height: 16px;
    padding: 0 4px;
    border-radius: 999px;
    background: var(--signal-action);
    color: var(--text-invert);
    font-family: var(--font-number);
    font-size: 11px;
    font-weight: 700;
    line-height: 1;
  }
}

/* 在岗期范围提示 */
.scope-hint {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin-top: 10px;
  padding: 9px 10px;
  border-radius: 10px;
  background: var(--signal-pending-bg);
  color: var(--signal-pending-text);
  font-size: 12px;
  line-height: 1.5;

  > .van-icon {
    flex: none;
    margin-top: 2px;
  }

  span {
    flex: 1;
    min-width: 0;
  }
}

.scope-close {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  margin: -3px -3px 0 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
}

/* 状态页签 */
.tabs-wrap {
  position: sticky;
  top: 0;
  z-index: 15;
  margin: 12px -16px 0;
  padding: 0 8px;
  background: var(--color-bg);

  .cc-tabs {
    border-bottom-color: var(--color-border);
    padding: 0 4px;
  }
}

/* 汇总行 */
.summary-row {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 2px 10px;
  padding: 10px 2px 2px;

  .sum-main {
    font-size: 12.5px;
    font-weight: 600;
    color: var(--text-regular);
  }

  .sum-sort {
    font-size: 11.5px;
    color: var(--text-secondary);
  }
}

.list-wrap {
  min-height: 40vh;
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

.skeleton-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 10px;
}

.skeleton-card {
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: 16px;
  padding: 14px;
}

.state-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  margin-top: 24px;
  padding: 26px 16px;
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

.empty-wrap {
  display: flex;
  flex-direction: column;
  align-items: center;
}

.empty-clear {
  margin-top: -20px;
}

/* 票据卡列表 */
.ticket-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 10px;

  :deep(.ticket.selecting) {
    padding-left: 48px;
  }
}

.tk-check {
  position: absolute;
  left: 8px;
  top: 50%;
  transform: translateY(-50%);
  display: flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 44px;
  z-index: 2;
}

.cross-tag {
  border: 0;
  font-family: inherit;
  cursor: pointer;
}

/* 尾部提示 */
.tail-loading,
.tail-text,
.tail-retry {
  padding: 16px 0 4px;
  text-align: center;
  font-size: 12px;
  color: var(--text-secondary);
}

.tail-retry {
  display: block;
  width: 100%;
  border: 0;
  background: transparent;
  color: var(--signal-action-press);
  font-family: inherit;
  font-weight: 600;
  cursor: pointer;
}

.scroll-sentinel {
  height: 1px;
}

/* 批量选择底部栏 */
.selection-bar {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 30;
  padding: 10px 14px calc(10px + env(safe-area-inset-bottom));
  background: var(--color-surface);
  border-top: 1px solid var(--color-border);
  box-shadow: var(--shadow-bar);
}

.sb-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

.sb-all {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 40px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  cursor: pointer;
}

.sb-info {
  flex: 1;
  font-size: 12.5px;
  color: var(--text-secondary);

  b {
    font-family: var(--font-number);
    font-size: 14px;
    font-weight: 700;
    color: var(--text-primary);
  }
}

.sb-actions {
  display: flex;
  gap: 8px;
  margin-top: 8px;

  .cc-btn {
    flex: 1;
    min-width: 0;
    padding: 0 8px;
    font-size: 12.5px;
  }
}

/* 弹层内列表 */
.sheet-list {
  margin-top: 0;
}

.export-row {
  height: auto;
  min-height: 60px;
  padding-top: 10px;
  padding-bottom: 10px;

  .exp-main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;

    b {
      font-size: 14.5px;
      font-weight: 600;
      color: var(--text-primary);
    }

    small {
      font-size: 12px;
      font-weight: 400;
      color: var(--text-secondary);
    }
  }
}

/* 筛选面板 */
.filter-body {
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding-top: 4px;
}

.fg-title {
  margin-bottom: 8px;
  font-size: 13px;
  font-weight: 700;
  color: var(--text-primary);
}

.fg-opts {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.fg-opt {
  height: 36px;
  padding: 0 12px;
  border: 1px solid var(--color-border);
  border-radius: 999px;
  background: var(--color-surface);
  color: var(--text-regular);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;

  &.on {
    border-color: var(--signal-action-border);
    background: var(--signal-action-bg);
    color: var(--signal-action-press);
    font-weight: 600;
  }
}

/* 跨月结算明细 */
.cross-pop {
  width: 82%;
  max-width: 320px;
  padding: 18px 16px 14px;
  background: var(--color-surface);
  border-radius: 20px;
}

.cross-pop-title {
  font-size: 16px;
  font-weight: 700;
  color: var(--text-primary);
  text-align: center;
}

.cross-pop-sub {
  margin-top: 4px;
  font-family: var(--font-number);
  font-size: 12px;
  color: var(--text-secondary);
  text-align: center;
  word-break: break-all;
}

.cross-pop-loading {
  padding: 24px 0;
  text-align: center;
}

.cm-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 52px;
  margin-top: 8px;
  padding: 0 10px;
  border: 1px solid var(--color-border);
  border-radius: 12px;
  background: var(--color-surface);
  font-family: inherit;
  text-align: left;
  cursor: pointer;

  &:active {
    background: var(--color-surface-alt);
  }

  .cm-month {
    flex: 1;
    min-width: 0;
    font-family: var(--font-number);
    font-size: 14px;
    font-weight: 600;
    color: var(--text-primary);

    em {
      margin-left: 5px;
      padding: 1px 5px;
      border-radius: 5px;
      background: var(--signal-action-bg);
      color: var(--signal-action-press);
      font-family: var(--font-sans);
      font-size: 11px;
      font-style: normal;
      font-weight: 600;
    }
  }

  .cm-count {
    flex: none;
    font-family: var(--font-number);
    font-size: 13px;
    font-weight: 700;
    color: var(--text-regular);
  }
}

.cross-pop-empty {
  padding: 20px 0 8px;
  font-size: 12.5px;
  color: var(--text-secondary);
  text-align: center;
}

.cross-pop-close {
  width: 100%;
  margin-top: 14px;
}

/* 批量 OCR */
.batch-ocr-popup {
  width: 86%;
  max-width: 340px;
  border-radius: 20px;
  overflow: hidden;
}

.batch-ocr-content {
  padding: 20px 16px 16px;
}

.batch-ocr-title {
  font-size: 17px;
  font-weight: 700;
  color: var(--text-primary);
  text-align: center;
}

.batch-ocr-desc {
  margin-top: 6px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-secondary);
  text-align: center;
}

.batch-ocr-section-title {
  margin: 16px 0 8px;
  font-size: 13px;
  font-weight: 700;
  color: var(--text-primary);
}

.batch-ocr-mode {
  gap: 14px;
}

.batch-ocr-pending {
  margin-top: 14px;
  font-size: 12.5px;
  color: var(--text-secondary);

  b {
    font-family: var(--font-number);
    font-size: 14px;
    font-weight: 700;
    color: var(--signal-done-text);
  }
}

.batch-ocr-progress {
  margin-top: 12px;
}

.progress-head {
  margin-bottom: 6px;
  font-family: var(--font-number);
  font-size: 12px;
  color: var(--text-secondary);
}

.progress-stats {
  display: flex;
  gap: 8px;
  margin-top: 10px;

  .ps {
    padding: 2px 8px;
    border-radius: 6px;
    font-size: 12px;
    font-weight: 600;

    &.ok {
      background: var(--signal-done-bg);
      color: var(--signal-done-text);
    }

    &.fail {
      background: var(--signal-danger-bg);
      color: var(--signal-danger-text);
    }

    &.skip {
      background: var(--signal-pending-bg);
      color: var(--signal-pending-text);
    }
  }
}

.batch-ocr-result {
  margin-top: 12px;
  padding: 10px;
  border-radius: 12px;
  background: var(--color-surface-alt);
}

.result-summary {
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.5;
  color: var(--text-regular);

  &.has-failed {
    color: var(--signal-pending-text);
  }
}

.result-details {
  max-height: 150px;
  margin-top: 6px;
  overflow-y: auto;
}

.detail-line {
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-secondary);
  word-break: break-all;
}

.batch-ocr-actions {
  margin-top: 16px;
}

.batch-ocr-actions .cc-btn {
  height: 46px;
  font-size: 15px;
}

/* 合并工单 */
.merge-loading {
  padding: 28px 0;
  text-align: center;
}

.merge-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.merge-tip {
  margin-top: 4px;
}

.merge-target {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 12px;
  background: var(--color-surface-alt);

  .mt-label {
    flex: none;
    font-size: 12px;
    color: var(--text-secondary);
  }

  .mt-no {
    margin-left: auto;
    font-family: var(--font-number);
    font-size: 12px;
    color: var(--text-secondary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}

.merge-cands-title {
  font-size: 13px;
  font-weight: 700;
  color: var(--text-primary);
}

.merge-cands {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.merge-cand {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--color-border);
  border-radius: 12px;
  background: var(--color-surface);
  cursor: pointer;

  &.on {
    border-color: var(--signal-action-border);
    background: var(--signal-action-bg);
  }

  .mc-main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;

    b {
      font-family: var(--font-number);
      font-size: 14px;
      font-weight: 700;
      color: var(--text-primary);
    }

    small {
      font-size: 12px;
      color: var(--text-secondary);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
  }
}

.danger-fill {
  background: var(--signal-danger);
  color: var(--text-invert);

  &:active {
    background: var(--signal-danger-press);
  }
}
</style>
