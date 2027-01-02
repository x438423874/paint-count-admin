<script setup lang="ts">
import {
  autoMatchPendingImage,
  correctPendingImageOcr,
  createOrderFromPending,
  deletePendingImage,
  getPendingImageCandidates,
  getPendingImagePage,
  getPendingImageStatusCounts,
  getWorkOrderPage,
  manualMatchPendingImage,
  retryFailedPendingImages,
  retryOcrPendingImage,
  uploadPendingImage,
} from '@/api/paint'
import type { PaintPendingImage, PendingImageStatus, PendingImageStatusCounts } from '@/api/types/paint'
import { showImagePreview, showNotify } from 'vant'
import { confirmAction } from '@/composables/useConfirm'
import { describeUploadError, uploadCompressed } from '@/composables/useImageUpload'
import { recentMonthOptions } from '@/utils/month-options'
import { resolveImageUrl } from '@/utils/image-url'
import { canAccessPendingImage, canPending } from '@/utils/permission'
import { computed, onActivated, onDeactivated, onMounted, onUnmounted } from 'vue'
import { useShopOptions } from '@/composables/useShopOptions'
import AppSheet from '@/components/AppSheet.vue'
import AppEmpty from '@/components/AppEmpty.vue'
import OrderStatusTag from '@/components/OrderStatusTag.vue'

const router = useRouter()
// 卡片操作区显隐：任一图片池操作权限（响应式，权限点加载/变更后自动刷新）
const allowActions = computed(() => canAccessPendingImage())

// 门店走 dict store 共享缓存，全应用只请求一次（原为每页各自 getShopList）
const { ensureShops, getShopName } = useShopOptions()
const selectedShopId = ref('')
const selectedMonth = ref('')
const selectedStatus = ref<PendingImageStatus | ''>('')
const keyword = ref('')

// 上传门槛：需已选门店 + 已选结算月（封单校验由后端兜底）
const canUpload = computed(() => canPending('upload') && !!selectedShopId.value && !!selectedMonth.value)

const list = ref<PaintPendingImage[]>([])
const loading = ref(false)
const finished = ref(false)
const current = ref(1)
const size = 20
const refreshing = ref(false)
const loadFailed = ref(false)
const loadError = ref('')

const counts = reactive<PendingImageStatusCounts>({ PENDING: 0, MATCHED: 0, NEEDS_REVIEW: 0, MANUAL: 0, FAILED: 0, total: 0 })
const failedCount = computed(() => Number(counts.FAILED || 0))
const reviewCount = computed(() => Number(counts.NEEDS_REVIEW || 0))
const retryingAll = ref(false)

const statusOptions: { label: string, value: PendingImageStatus | '' }[] = [
  { label: '全部', value: '' },
  { label: '待匹配', value: 'PENDING' },
  { label: '待确认', value: 'NEEDS_REVIEW' },
  { label: '已归类', value: 'MATCHED' },
  { label: '失败', value: 'FAILED' },
]
const activeStatus = ref(0)

// 状态标签对应的计数（合并到 tab 标题上显示，替代原独立统计条）
const tabStat = computed<Record<string, number>>(() => ({
  '': counts.total,
  'PENDING': counts.PENDING,
  'NEEDS_REVIEW': counts.NEEDS_REVIEW,
  'MATCHED': counts.MATCHED + counts.MANUAL,
  'FAILED': counts.FAILED,
}))

const statusLabel: Record<string, string> = {
  PENDING: '待匹配',
  MATCHED: '已归类',
  NEEDS_REVIEW: '待确认',
  MANUAL: '人工',
  FAILED: '失败',
}
const statusTone: Record<string, string> = {
  PENDING: 'orange',
  MATCHED: 'green',
  NEEDS_REVIEW: 'blue',
  MANUAL: 'green',
  FAILED: 'red',
}
// 图片来源：POOL=图片池直接上传（用于匹配已有工单）；CREATE=新建工单时带图上传
const sourceLabel: Record<string, string> = {
  POOL: '图片池',
  CREATE: '建单上传',
}

/** OCR 生命周期：PENDING/PROCESSING 表示识别中，用户可离开页面 */
function ocrState(item: PaintPendingImage): 'processing' | 'done' | 'failed' {
  const s = item.ocrStatus
  if (s === 'PENDING' || s === 'PROCESSING')
    return 'processing'
  if (s === 'FAILED')
    return 'failed'
  return 'done'
}

/** 已识别基础资料字段数 */
function ocrFilledCount(item: PaintPendingImage) {
  const fields = [
    item.ocrOrderNo,
    item.ocrPlateNumber,
    item.ocrVin,
    item.ocrCarModel,
    item.ocrBrand,
    item.ocrCustomerName,
    item.ocrPhone,
    item.ocrDate,
  ]
  return fields.filter(v => v !== undefined && v !== null && String(v).trim() !== '').length
}

// 轮询：存在“识别中”卡片时，每 3s 原地刷新状态（保留滚动位置），全部完成自动停止
let pollTimer: ReturnType<typeof setInterval> | null = null
const hasRecognizing = computed(() => list.value.some(it => ocrState(it) === 'processing'))
const processingCount = computed(() => list.value.filter(it => ocrState(it) === 'processing').length)
// 记录本轮是否出现过“识别中”，用于识别完成后给出结果提示
let wasRecognizing = false

/** 识别全部结束后的结果提示（失败数量来自最新计数） */
function onRecognizeFinished() {
  if (failedCount.value > 0) {
    showNotify({ type: 'warning', message: `识别完成，有 ${failedCount.value} 张识别失败，请查看并重试`, duration: 4000 })
  }
  else {
    showNotify({ type: 'success', message: '图片识别完成' })
  }
}

async function pollStatuses() {
  try {
    // 关键：轮询固定拉第 1 页（覆盖已加载的全部卡片），不能用 current（它是“下一页”页码，
    // 之前误用 current 导致轮询永远拉空页、识别中的卡片永不更新、还无限轮询）
    const pollSize = Math.max(size, list.value.length || size)
    const res: any = await getPendingImagePage({
      current: 1,
      size: pollSize,
      shopId: selectedShopId.value || undefined,
      settlementMonth: selectedMonth.value || undefined,
      status: (selectedStatus.value || undefined) as any,
      keyword: keyword.value || undefined,
    })
    const records = (res?.records || []) as PaintPendingImage[]
    const total = Number(res?.total || 0)
    list.value = records
    // 已识别并自动归类/建单的图片会从图片池删除，直接用最新记录替换列表即可同步移除；
    // 重新对齐下一页页码，后续上滑加载用去重避免与已加载记录重复
    current.value = Math.floor(records.length / size) + 1
    finished.value = records.length >= total || records.length < pollSize
  }
  catch {
    // 轮询失败忽略，下一轮继续
  }
  await loadCounts()
  if (!hasRecognizing.value) {
    stopPolling()
    if (wasRecognizing) {
      wasRecognizing = false
      onRecognizeFinished()
    }
  }
}

function startPollingIfNeeded() {
  // 页面不可见时暂停轮询，回到前台再继续
  if (typeof document !== 'undefined' && document.hidden)
    return
  if (hasRecognizing.value) {
    wasRecognizing = true
    if (!pollTimer)
      pollTimer = setInterval(pollStatuses, 3000)
  }
  else if (pollTimer) {
    stopPolling()
  }
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
}

function onVisibilityChange() {
  if (document.hidden) {
    stopPolling()
  }
  else if (hasRecognizing.value) {
    void pollStatuses()
    startPollingIfNeeded()
  }
}

const showShopPicker = ref(false)
const showMonthPicker = ref(false)

function onShopConfirm(value: string) {
  selectedShopId.value = value
  onSearch()
}

// 月份列统一走 recentMonthOptions（全部月份 + 近 12 个月）
const monthColumns = computed(() => recentMonthOptions({ includeAll: true }))

async function loadCounts() {
  try {
    const res = await getPendingImageStatusCounts(selectedShopId.value || undefined, selectedMonth.value || undefined)
    Object.assign(counts, res)
  }
  catch {
    // ignore
  }
}

// 递增令牌：重置加载时让过期响应失效，避免并发/竞态导致列表不刷新或错乱
let loadToken = 0

async function loadData(reset = false) {
  // 滚动加载（非重置）时才受 loading/finished/失败限制；重置（刷新/切换筛选）必须执行
  if (!reset && (loading.value || finished.value || loadFailed.value))
    return
  if (reset) {
    current.value = 1
    list.value = []
    finished.value = false
    loadFailed.value = false
    loadError.value = ''
  }
  const token = ++loadToken
  loading.value = true
  try {
    const res: any = await getPendingImagePage({
      current: current.value,
      size,
      shopId: selectedShopId.value || undefined,
      settlementMonth: selectedMonth.value || undefined,
      status: (selectedStatus.value || undefined) as any,
      keyword: keyword.value || undefined,
    })
    if (token !== loadToken)
      return // 已有更新的请求，丢弃本次过期结果
    const records = res?.records || []
    const existingIds = new Set(list.value.map((it: PaintPendingImage) => it.id))
    const freshRecords = records.filter((r: PaintPendingImage) => !existingIds.has(r.id))
    list.value.push(...freshRecords)
    if (list.value.length >= (res?.total || 0) || records.length === 0) {
      finished.value = true
    }
    current.value++
  }
  catch (e: any) {
    if (token === loadToken) {
      loadFailed.value = true
      if (reset)
        loadError.value = e?.message || '图片池加载失败，请重试'
    }
  }
  finally {
    if (token === loadToken) {
      loading.value = false
      refreshing.value = false
      startPollingIfNeeded()
    }
  }
}

function retryLoad() {
  loadFailed.value = false
  loadError.value = ''
  loadData(true)
}

// ===== 无限滚动（IntersectionObserver） =====
const sentinelRef = ref<HTMLElement | null>(null)
let scrollObserver: IntersectionObserver | null = null

function setupObserver() {
  if (!sentinelRef.value)
    return
  if (scrollObserver) {
    scrollObserver.disconnect()
    scrollObserver = null
  }
  scrollObserver = new IntersectionObserver(
    (entries) => {
      if (entries[0]?.isIntersecting && !loading.value && !finished.value && !loadFailed.value)
        loadData(false)
    },
    { root: null, rootMargin: '200px', threshold: 0 },
  )
  scrollObserver.observe(sentinelRef.value)
}

function onRefresh() {
  loadData(true)
  loadCounts()
}

/** 筛选条件变化：重置列表并重新加载（列表 + 计数） */
function applyFilter() {
  loadData(true)
  loadCounts()
}

function onStatusChange(idx: number) {
  selectedStatus.value = statusOptions[idx].value as any
  applyFilter()
}

function setStatus(idx: number) {
  if (activeStatus.value === idx)
    return
  activeStatus.value = idx
  onStatusChange(idx)
}

/** 按状态值切换页签（顶部提醒条 / 首页任务跳转用） */
function jumpToStatus(status: PendingImageStatus | '') {
  const idx = statusOptions.findIndex(o => o.value === status)
  if (idx >= 0)
    setStatus(idx)
}

/** 一键重试全部识别失败的图片 */
async function onRetryAllFailed() {
  if (!canPending('retry')) {
    showNotify({ type: 'warning', message: '无重试识别权限' })
    return
  }
  if (retryingAll.value)
    return
  retryingAll.value = true
  try {
    const res: any = await retryFailedPendingImages({
      shopId: selectedShopId.value || undefined,
      settlementMonth: selectedMonth.value || undefined,
    })
    const retried = Number(res?.retried || 0)
    if (retried > 0) {
      showNotify({ type: 'success', message: `已提交 ${retried} 张重新识别，正在后台处理…` })
      // 重试后状态变为“识别中”，失败页签会清空；切到全部页签可直接看到识别进度
      if (selectedStatus.value === 'FAILED')
        jumpToStatus('')
      else
        onRefresh()
    }
    else {
      showNotify({ type: 'primary', message: '暂无识别失败的图片' })
      onRefresh()
    }
  }
  catch (e: any) {
    showNotify({ type: 'danger', message: e?.message || '批量重试失败' })
  }
  finally {
    retryingAll.value = false
  }
}

function onSearch() {
  applyFilter()
}

// ==================== 上传 ====================
const uploading = ref(false)
const uploadDone = ref(0)
const uploadTotal = ref(0)

async function onAfterRead(fileItem: any) {
  if (!canPending('upload')) {
    showNotify({ type: 'warning', message: '无上传图片权限' })
    return
  }
  // 支持多选
  const files: any[] = Array.isArray(fileItem) ? fileItem : [fileItem]
  if (!selectedShopId.value) {
    showNotify({ type: 'warning', message: '请先选择门店' })
    return
  }
  if (!selectedMonth.value) {
    showNotify({ type: 'warning', message: '请先选择结算月份' })
    return
  }
  uploading.value = true
  uploadTotal.value = files.length
  uploadDone.value = 0
  for (const f of files) {
    // 压缩 + 上传（429/5xx 自动重试，统一走 useImageUpload）
    const result = await uploadCompressed(
      f.file as File,
      (compressed, thumbnail) => uploadPendingImage(compressed, selectedShopId.value, selectedMonth.value || undefined, 'POOL', thumbnail),
    )
    if (result.ok) {
      uploadDone.value++
    }
    else {
      showNotify({ type: 'danger', message: `上传失败: ${describeUploadError(result.error)}` })
    }
  }
  uploading.value = false
  if (uploadDone.value === uploadTotal.value) {
    showNotify({ type: 'success', message: `上传完成 ${uploadDone.value}/${uploadTotal.value}，正在后台识别…` })
  }
  else {
    showNotify({ type: 'warning', message: `上传完成 ${uploadDone.value}/${uploadTotal.value}，部分失败` })
  }
  onRefresh()
}

// ==================== 操作 ====================
async function onAutoMatch(item: PaintPendingImage) {
  if (!canPending('match')) {
    showNotify({ type: 'warning', message: '无匹配工单权限' })
    return
  }
  try {
    const res: any = await autoMatchPendingImage(item.id)
    if (res?.status === 'MATCHED' || res?.status === 'MANUAL') {
      showNotify({ type: 'success', message: '已归类' })
    }
    else if (res?.status === 'NEEDS_REVIEW') {
      showNotify({ type: 'warning', message: '命中多个候选，请人工确认' })
    }
    else {
      showNotify({ type: 'primary', message: res?.remark || '暂无匹配' })
    }
    onRefresh()
  }
  catch (e: any) {
    showNotify({ type: 'danger', message: e?.message || '操作失败' })
  }
}

async function onRetryOcr(item: PaintPendingImage) {
  if (!canPending('retry')) {
    showNotify({ type: 'warning', message: '无重试识别权限' })
    return
  }
  try {
    await retryOcrPendingImage(item.id)
    showNotify({ type: 'success', message: '已提交重试，正在后台识别…' })
    onRefresh()
  }
  catch (e: any) {
    showNotify({ type: 'danger', message: e?.message || '操作失败' })
  }
}

async function onCreateOrder(item: PaintPendingImage) {
  if (!canPending('create-order')) {
    showNotify({ type: 'warning', message: '无补建工单权限' })
    return
  }
  // 防重复预检：同结算月内同工单号的工单可能已通过 Excel 导入存在。
  // 命中时直接引导「一键归类到该工单」，而不是补建出重复单（幅数会重复计入结算）。
  const orderNo = (item.ocrOrderNo || '').trim()
  if (orderNo) {
    try {
      const res: any = await getWorkOrderPage({
        shopId: selectedShopId.value || undefined,
        settlementMonth: selectedMonth.value || undefined,
        orderNo,
        current: 1,
        size: 1,
      })
      const existed = res?.records?.[0]
      if (existed) {
        if (!canPending('assign')) {
          showNotify({ type: 'warning', message: `系统已存在工单 ${existed.orderNo || orderNo}，当前账号无归类权限` })
          return
        }
        confirmAction({
          title: '发现系统已有该工单',
          message: `系统已存在工单号 ${orderNo} 的工单（可能为导入数据）。是否直接把这张图片归类到该工单？`,
        })
          .then(async () => {
            try {
              await manualMatchPendingImage(item.id, existed.id)
              showNotify({ type: 'success', message: `已归类到工单 ${existed.orderNo || orderNo}` })
              onRefresh()
            }
            catch (e: any) {
              showNotify({ type: 'danger', message: e?.response?.data?.message || e?.message || '归类失败' })
            }
          })
          .catch(() => void 0)
        return
      }
    }
    catch {
      // 预检失败不阻断补建，后端仍有兜底校验
    }
  }

  confirmAction({
    title: '补建工单',
    message: '将用 OCR 基础资料创建一条无幅数工单并归类该图片，是否继续？',
  }).then(async () => {
    try {
      await createOrderFromPending(item.id, selectedMonth.value || undefined)
      showNotify({ type: 'success', message: '已补建工单并归类' })
      onRefresh()
    }
    catch (e: any) {
      showNotify({ type: 'danger', message: e?.response?.data?.message || e?.message || '操作失败' })
    }
  }).catch(() => void 0)
}

function onDelete(item: PaintPendingImage) {
  if (!canPending('delete')) {
    showNotify({ type: 'warning', message: '无删除图片权限' })
    return
  }
  confirmAction({
    title: '删除图片',
    message: '确定删除该图片？',
  }).then(async () => {
    try {
      await deletePendingImage(item.id)
      showNotify({ type: 'success', message: '已删除' })
      onRefresh()
    }
    catch (e: any) {
      showNotify({ type: 'danger', message: e?.message || '操作失败' })
    }
  }).catch(() => void 0)
}

/** 每张卡片的主操作：按状态 × 来源只给一个（5.6） */
function primaryAction(item: PaintPendingImage): { text: string, run: () => void } | null {
  if (item._sealed || ocrState(item) === 'processing')
    return null
  if ((item.status === 'MATCHED' || item.status === 'MANUAL') && item.matchedOrderId) {
    return { text: '查看工单', run: () => router.push({ name: 'WorkOrderDetail', query: { id: item.matchedOrderId as string } }) }
  }
  if (item.status === 'FAILED' && canPending('retry'))
    return { text: '重试识别', run: () => onRetryOcr(item) }
  if (item.status === 'NEEDS_REVIEW' && canPending('assign'))
    return { text: '确认归类', run: () => openMatchPopup(item) }
  if (item.source === 'POOL' && canPending('assign'))
    return { text: '指派工单', run: () => openMatchPopup(item) }
  if (item.source === 'CREATE' && canPending('create-order') && item.status !== 'MATCHED' && item.status !== 'MANUAL')
    return { text: '补建工单', run: () => onCreateOrder(item) }
  if (canPending('match'))
    return { text: '匹配工单', run: () => onAutoMatch(item) }
  return null
}

// ==================== 卡片「⋯」次要操作面板 ====================
const showItemMore = ref(false)
const moreItem = ref<PaintPendingImage | null>(null)

const itemMoreActions = computed(() => {
  const item = moreItem.value
  if (!item)
    return []
  const list: { name: string, icon: string, danger?: boolean }[] = []
  if (canCorrect(item))
    list.push({ name: '修正OCR', icon: 'edit' })
  if (!item._sealed && canPending('match'))
    list.push({ name: '重新匹配', icon: 'replay' })
  if (!item._sealed && canPending('create-order') && item.status !== 'MATCHED' && item.status !== 'MANUAL')
    list.push({ name: '补建工单', icon: 'add-o' })
  if (!item._sealed && canPending('delete'))
    list.push({ name: '删除图片', icon: 'delete-o', danger: true })
  return list
})

function openItemMore(item: PaintPendingImage) {
  moreItem.value = item
  showItemMore.value = true
}

function onItemMoreSelect(action: { name: string }) {
  const item = moreItem.value
  showItemMore.value = false
  if (!item)
    return
  switch (action.name) {
    case '修正OCR':
      openCorrectPopup(item)
      break
    case '重新匹配':
      onAutoMatch(item)
      break
    case '补建工单':
      onCreateOrder(item)
      break
    case '删除图片':
      onDelete(item)
      break
  }
}

// ==================== 修正识别结果 ====================
// 待匹配(PENDING)/待确认(NEEDS_REVIEW)/失败(FAILED) 均可修正后重新匹配
function canCorrect(item: PaintPendingImage) {
  return canPending('correct') && !item._sealed && ocrState(item) !== 'processing' && item.status !== 'MATCHED' && item.status !== 'MANUAL'
}

const correctPopup = reactive({
  show: false,
  submitting: false,
  pendingId: '',
  previewUrl: '',
})
const correctForm = reactive<Record<string, string>>({
  orderNo: '',
  plateNumber: '',
  vin: '',
  carModel: '',
  brand: '',
  customerName: '',
  phone: '',
  date: '',
})
const correctMonth = ref('')
const showCorrectMonthPicker = ref(false)

const correctFields: { key: string, label: string, placeholder: string }[] = [
  { key: 'orderNo', label: '工单号', placeholder: '用于匹配工单的关键字段' },
  { key: 'plateNumber', label: '车牌号', placeholder: '工单号缺失时按车牌匹配' },
  { key: 'vin', label: '车架号', placeholder: 'VIN' },
  { key: 'carModel', label: '车型', placeholder: '如 别克君威' },
  { key: 'brand', label: '品牌', placeholder: '如 别克' },
  { key: 'customerName', label: '客户名称', placeholder: '客户姓名' },
  { key: 'phone', label: '电话', placeholder: '联系电话' },
  { key: 'date', label: '工单日期', placeholder: 'YYYY-MM-DD' },
]

function openCorrectPopup(item: PaintPendingImage) {
  if (!canPending('correct')) {
    showNotify({ type: 'warning', message: '无修正识别结果权限' })
    return
  }
  correctPopup.pendingId = item.id
  correctPopup.previewUrl = resolveImageUrl(item.url)
  correctForm.orderNo = item.ocrOrderNo || ''
  correctForm.plateNumber = item.ocrPlateNumber || ''
  correctForm.vin = item.ocrVin || ''
  correctForm.carModel = item.ocrCarModel || ''
  correctForm.brand = item.ocrBrand || ''
  correctForm.customerName = item.ocrCustomerName || ''
  correctForm.phone = item.ocrPhone || ''
  correctForm.date = item.ocrDate || ''
  correctMonth.value = item.settlementMonth || ''
  correctPopup.show = true
}

async function submitCorrect(rematch: boolean) {
  if (!canPending('correct')) {
    showNotify({ type: 'warning', message: '无修正识别结果权限' })
    return
  }
  if (!correctPopup.pendingId)
    return
  correctPopup.submitting = true
  try {
    const res: any = await correctPendingImageOcr(
      correctPopup.pendingId,
      {
        orderNo: correctForm.orderNo,
        plateNumber: correctForm.plateNumber,
        vin: correctForm.vin,
        carModel: correctForm.carModel,
        brand: correctForm.brand,
        customerName: correctForm.customerName,
        phone: correctForm.phone,
        date: correctForm.date,
        settlementMonth: correctMonth.value || '',
      },
      rematch,
    )
    const match = res?.match
    if (!rematch) {
      showNotify({ type: 'success', message: '识别结果已保存' })
    }
    else if (match?.status === 'MATCHED' || match?.status === 'MANUAL') {
      showNotify({ type: 'success', message: '已修正并归类到工单' })
    }
    else if (match?.status === 'NEEDS_REVIEW') {
      showNotify({ type: 'warning', message: '已修正，命中多个候选，请人工指派' })
    }
    else {
      showNotify({ type: 'primary', message: match?.remark || '已修正，仍未匹配到工单' })
    }
    correctPopup.show = false
    onRefresh()
  }
  catch (e: any) {
    showNotify({ type: 'danger', message: e?.message || '操作失败' })
  }
  finally {
    correctPopup.submitting = false
  }
}

// ==================== 人工指派 ====================
const matchPopup = reactive({
  show: false,
  pendingId: '',
  candidates: [] as any[],
  searchKeyword: '',
  searching: false,
})
const searchResults = ref<any[]>([])

function openMatchPopup(item: PaintPendingImage) {
  if (!canPending('assign')) {
    showNotify({ type: 'warning', message: '无指派工单权限' })
    return
  }
  matchPopup.pendingId = item.id
  matchPopup.searchKeyword = ''
  searchResults.value = []
  matchPopup.show = true
  loadCandidates(item.id)
}

async function loadCandidates(id: string) {
  try {
    const res: any = await getPendingImageCandidates(id)
    matchPopup.candidates = res || []
  }
  catch {
    matchPopup.candidates = []
  }
}

async function searchOrders() {
  const kw = matchPopup.searchKeyword.trim()
  if (!kw)
    return
  matchPopup.searching = true
  try {
    const res: any = await getWorkOrderPage({
      shopId: selectedShopId.value || undefined,
      settlementMonth: selectedMonth.value || undefined,
      plateNumber: kw,
      current: 1,
      size: 20,
    } as any)
    // 已审核/已结算/异常/作废的工单不可再归类，过滤掉避免误点触发拦截
    const LOCKED = new Set(['AUDITED', 'SETTLED', 'ABNORMAL', 'VOID'])
    searchResults.value = (res?.records || []).filter((o: any) => !LOCKED.has(o.status))
  }
  catch {
    searchResults.value = []
  }
  finally {
    matchPopup.searching = false
  }
}

async function confirmMatch(orderId: string) {
  if (!canPending('assign')) {
    showNotify({ type: 'warning', message: '无指派工单权限' })
    return
  }
  try {
    await manualMatchPendingImage(matchPopup.pendingId, orderId)
    showNotify({ type: 'success', message: '已归类' })
    matchPopup.show = false
    onRefresh()
  }
  catch (e: any) {
    showNotify({ type: 'danger', message: e?.message || '操作失败' })
  }
}

function openOrigin(item: PaintPendingImage) {
  showImagePreview({ images: [resolveImageUrl(item.url)] })
}

onMounted(async () => {
  const route = useRoute()
  const queryStatus = String(route.query.status || '')
  if (queryStatus && statusOptions.some(o => o.value === queryStatus)) {
    selectedStatus.value = queryStatus as PendingImageStatus
    activeStatus.value = statusOptions.findIndex(o => o.value === queryStatus)
  }
  const shops = await ensureShops()
  // 仅绑定 1 个门店时自动选中（沿用原 loadShops 副作用）
  if (shops.length === 1 && !selectedShopId.value)
    selectedShopId.value = shops[0].id
  document.addEventListener('visibilitychange', onVisibilityChange)
  applyFilter()
  nextTick(() => setupObserver())
})

// 返回页面时刷新（捕获后台识别进度）；离开/卸载时停止轮询
onActivated(() => {
  applyFilter()
  nextTick(() => setupObserver())
})
onDeactivated(() => stopPolling())
onUnmounted(() => {
  stopPolling()
  document.removeEventListener('visibilitychange', onVisibilityChange)
  if (scrollObserver) {
    scrollObserver.disconnect()
    scrollObserver = null
  }
})
</script>

<template>
  <div class="pending-page">
    <!-- 搜索 + 范围条 + 上传 -->
    <div class="search-box">
      <van-icon name="search" size="16" class="search-ico" />
      <input
        v-model="keyword"
        class="search-input"
        type="search"
        placeholder="搜索工单号 / 车牌"
        enterkeyhint="search"
        @keydown.enter="onSearch"
      >
      <button v-if="keyword" type="button" class="search-clear" aria-label="清空搜索" @click="keyword = ''; onSearch()">
        <van-icon name="clear" size="16" />
      </button>
    </div>

    <div class="scope-row">
      <div class="scope-chips">
        <button type="button" class="scope-chip" @click="showShopPicker = true">
          <van-icon name="shop-o" size="14" />
          <span>{{ getShopName(selectedShopId) }}</span>
          <van-icon name="arrow-down" size="11" />
        </button>
        <button type="button" class="scope-chip" @click="showMonthPicker = true">
          <van-icon name="calendar-o" size="14" />
          <span>{{ selectedMonth || '全部月份' }}</span>
          <van-icon name="arrow-down" size="11" />
        </button>
      </div>
      <van-uploader
        v-if="canPending('upload')"
        :after-read="onAfterRead"
        multiple
        accept="image/jpeg,image/png,image/webp"
        :preview-image="false"
        :disabled="!canUpload"
      >
        <button
          type="button"
          class="cc-btn xs upload-btn"
          :class="{ disabled: !canUpload || uploading }"
          :disabled="!canUpload || uploading"
        >
          <van-icon :name="uploading ? 'loading' : 'photo-o'" size="14" />
          {{ uploading ? `${uploadDone}/${uploadTotal}` : '上传图片' }}
        </button>
      </van-uploader>
    </div>
    <p v-if="canPending('upload') && !canUpload" class="upload-hint">
      {{ !selectedShopId ? '请先选择门店' : '请先选择结算月份' }}后再上传图片
    </p>

    <!-- 识别异常提醒：不点进图片池也能第一时间知道有失败/待确认 -->
    <div
      v-if="failedCount > 0 && selectedStatus !== 'FAILED'"
      class="alert-banner danger"
      role="button"
      tabindex="0"
      @click="jumpToStatus('FAILED')"
    >
      <span class="alert-ico"><van-icon name="warning-o" size="18" /></span>
      <span class="alert-main">
        <b>有 {{ failedCount }} 张图片识别失败</b>
        <span>未生成工单，需重试识别或手动修正</span>
      </span>
      <button
        v-if="canPending('retry')"
        type="button"
        class="alert-btn"
        :disabled="retryingAll"
        @click.stop="onRetryAllFailed"
      >
        {{ retryingAll ? '提交中…' : '全部重试' }}
      </button>
      <van-icon name="arrow" size="14" class="alert-arrow" />
    </div>
    <div
      v-if="reviewCount > 0 && selectedStatus !== 'NEEDS_REVIEW'"
      class="alert-banner info"
      role="button"
      tabindex="0"
      @click="jumpToStatus('NEEDS_REVIEW')"
    >
      <span class="alert-ico"><van-icon name="info-o" size="18" /></span>
      <span class="alert-main">
        <b>有 {{ reviewCount }} 张图片待确认归类</b>
        <span>命中多个候选工单，需人工确认</span>
      </span>
      <van-icon name="arrow" size="14" class="alert-arrow" />
    </div>
    <div v-if="processingCount > 0" class="recognize-strip">
      <van-loading size="14" />
      <span>正在识别 {{ processingCount }} 张图片，完成后自动更新…</span>
    </div>

    <!-- 状态页签（带计数） -->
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
          {{ item.label }}<span class="n" :class="{ danger: item.value === 'FAILED' && failedCount > 0, warn: item.value === 'NEEDS_REVIEW' && reviewCount > 0 }">{{ tabStat[item.value] || 0 }}</span>
        </button>
      </div>
    </div>

    <!-- 列表 -->
    <div class="list-wrapper">
      <van-pull-refresh v-model="refreshing" @refresh="onRefresh">
        <div v-if="loadFailed && !loading" class="state-card">
          <div class="state-ico">
            <van-icon name="warning-o" size="22" />
          </div>
          <b>图片池加载失败</b>
          <span>{{ loadError || '请检查网络后重试' }}</span>
          <button type="button" class="cc-btn sm" @click="retryLoad">
            重新加载
          </button>
        </div>

        <template v-else>
          <AppEmpty
            v-if="!loading && list.length === 0"
            :description="keyword || selectedStatus ? '当前条件下暂无图片' : '暂无图片'"
            :hint="keyword || selectedStatus ? '可调整搜索或切换状态页签' : '选择门店与月份后，点右上「上传图片」'"
            icon="photo-o"
          />

          <div v-for="item in list" :key="item.id" class="img-card">
            <button
              type="button"
              class="img-thumb"
              :aria-label="`查看 ${item.ocrPlateNumber || '图片'} 原图`"
              @click="openOrigin(item)"
            >
              <img :src="resolveImageUrl(item.thumbnailUrl || item.url)" :alt="item.ocrPlateNumber || '工单图片'" loading="lazy">
            </button>

            <div class="img-main">
              <div class="img-tags">
                <span v-if="ocrState(item) === 'processing'" class="pill blue">
                  <van-loading size="10px" />识别中
                </span>
                <span v-else class="pill" :class="statusTone[item.status] || 'gray'">
                  <i class="dot" />{{ statusLabel[item.status] || item.status }}
                </span>
                <span v-if="item.source" class="cc-tag">{{ sourceLabel[item.source] || item.source }}</span>
                <span v-if="item._sealed" class="cc-tag">已封单</span>
              </div>

              <div class="img-no">
                {{ item.ocrOrderNo || '未识别工单号' }}
              </div>
              <div class="img-meta">
                <span class="plate">{{ item.ocrPlateNumber || '未识别车牌' }}</span>
                <span class="meta-txt">{{ item.settlementMonth || '未指定月份' }}</span>
              </div>
              <div class="img-sub">
                <span v-if="item.ocrCarModel">{{ item.ocrCarModel }}</span>
                <span>基础资料 {{ ocrFilledCount(item) }} 项</span>
              </div>
              <div v-if="item.matchRemark || ocrState(item) === 'failed'" class="img-remark" :class="{ danger: ocrState(item) === 'failed' }">
                {{ item.matchRemark || 'OCR 识别失败，请点击下方「重试识别」' }}
              </div>
              <div v-if="item.matchedOrderId && item.order" class="img-matched">
                已归类：{{ item.order.orderNo || item.order.plateNumber || item.order.id }}
              </div>

              <div v-if="allowActions" class="img-actions">
                <span v-if="ocrState(item) === 'processing'" class="recognizing-hint">识别中，请稍候…</span>
                <template v-else>
                  <button type="button" class="cc-btn ghost xs view-btn" @click="openOrigin(item)">
                    看原图
                  </button>
                  <button
                    v-if="primaryAction(item)"
                    type="button"
                    class="cc-btn xs grow"
                    @click="primaryAction(item)!.run()"
                  >
                    {{ primaryAction(item)!.text }}
                  </button>
                  <button
                    v-if="itemMoreActions.length || (!item._sealed && (canPending('match') || canPending('delete') || canPending('create-order') || canCorrect(item)))"
                    type="button"
                    class="cc-icon-btn bordered more-btn"
                    aria-label="更多操作"
                    @click="openItemMore(item)"
                  >
                    <van-icon name="ellipsis" size="18" />
                  </button>
                </template>
              </div>
            </div>
          </div>

          <div v-if="loading" class="tail-loading">
            <van-loading size="18">
              加载中…
            </van-loading>
          </div>
          <div v-else-if="finished && list.length > 0" class="tail-text">
            已显示全部 {{ list.length }} 张
          </div>
          <div ref="sentinelRef" class="scroll-sentinel" />
        </template>
      </van-pull-refresh>
    </div>

    <!-- 门店选择 -->
    <ShopPicker v-model:show="showShopPicker" :model-value="selectedShopId" @confirm="onShopConfirm" />
    <!-- 月份选择 -->
    <PopupPicker
      v-model:show="showMonthPicker"
      :columns="monthColumns"
      :model-value="selectedMonth"
      title="选择月份"
      @confirm="(v: string) => { selectedMonth = v; onSearch() }"
    />

    <!-- 卡片「⋯」操作面板 -->
    <AppSheet v-model:show="showItemMore" title="图片操作">
      <div class="cc-list-card sheet-list">
        <button
          v-for="a in itemMoreActions"
          :key="a.name"
          type="button"
          class="cc-list-row"
          :class="{ danger: a.danger }"
          @click="onItemMoreSelect(a)"
        >
          <span class="cc-list-ico"><van-icon :name="a.icon" size="18" /></span>
          <span>{{ a.name }}</span>
          <van-icon name="arrow" class="arrow" size="14" />
        </button>
      </div>
    </AppSheet>

    <!-- 修正月份选择 -->
    <PopupPicker
      v-model:show="showCorrectMonthPicker"
      :columns="monthColumns"
      :model-value="correctMonth"
      title="选择月份"
      @confirm="(v: string) => { correctMonth = v }"
    />

    <!-- 修正识别结果弹层 -->
    <AppSheet v-model:show="correctPopup.show" title="修正识别结果">
      <div class="correct-body">
        <button type="button" class="correct-preview" @click="showImagePreview({ images: [correctPopup.previewUrl] })">
          <img :src="correctPopup.previewUrl" alt="图片预览">
          <span class="cp-tip">点击查看大图</span>
        </button>
        <div class="sheet-form">
          <label v-for="f in correctFields" :key="f.key" class="ef">
            <span class="ef-label">{{ f.label }}</span>
            <input v-model="correctForm[f.key]" class="ef-input" :placeholder="f.placeholder">
          </label>
          <button type="button" class="ef ef-btn" @click="showCorrectMonthPicker = true">
            <span class="ef-label">结算月份</span>
            <span class="ef-val" :class="{ ph: !correctMonth }">{{ correctMonth || '不限月份' }}</span>
            <van-icon name="arrow" size="12" />
          </button>
        </div>
        <div class="cc-hint-strip correct-tip">
          <van-icon name="info-o" class="cc-info-ico" />
          <span>结算月份用于限定匹配范围，留空则在该门店全部月份中匹配。</span>
        </div>
      </div>
      <template #footer>
        <button type="button" class="cc-btn sec" :disabled="correctPopup.submitting" @click="submitCorrect(false)">
          仅保存
        </button>
        <button type="button" class="cc-btn" :disabled="correctPopup.submitting" @click="submitCorrect(true)">
          {{ correctPopup.submitting ? '保存中…' : '保存并重新匹配' }}
        </button>
      </template>
    </AppSheet>

    <!-- 人工指派弹层 -->
    <AppSheet v-model:show="matchPopup.show" title="人工指派到工单">
      <div class="match-body">
        <div class="match-section-title">
          候选工单<span class="match-sub">（按 OCR 工单号 / 车牌匹配）</span>
        </div>
        <div v-if="matchPopup.candidates.length" class="match-list">
          <div
            v-for="o in matchPopup.candidates"
            :key="o.id"
            class="match-item"
            @click="confirmMatch(o.id)"
          >
            <div class="match-item-main">
              <div class="match-row1">
                <OrderStatusTag :status="o.status" />
                <span class="match-no">{{ o.orderNo || '(无工单号)' }}</span>
              </div>
              <div class="match-row2">
                <span class="match-plate">{{ o.plateNumber || '无车牌' }}</span>
                <span v-if="o.carModel" class="match-extra">{{ o.carModel }}</span>
                <span v-if="o.settlementMonth" class="match-extra">{{ o.settlementMonth }}</span>
              </div>
            </div>
            <span class="cc-btn ghost xs match-btn">归类</span>
          </div>
        </div>
        <AppEmpty v-else description="无候选工单，可手动搜索" icon="search" />

        <div class="match-section-title">
          手动搜索工单
        </div>
        <div class="search-box match-search">
          <van-icon name="search" size="16" class="search-ico" />
          <input
            v-model="matchPopup.searchKeyword"
            class="search-input"
            type="search"
            placeholder="工单号 / 车牌"
            enterkeyhint="search"
            @keydown.enter="searchOrders"
          >
          <button type="button" class="search-btn" :disabled="matchPopup.searching" @click="searchOrders">
            {{ matchPopup.searching ? '搜索中…' : '搜索' }}
          </button>
        </div>
        <div v-if="searchResults.length" class="match-list">
          <div
            v-for="o in searchResults"
            :key="o.id"
            class="match-item"
            @click="confirmMatch(o.id)"
          >
            <div class="match-item-main">
              <div class="match-row1">
                <OrderStatusTag :status="o.status" />
                <span class="match-no">{{ o.orderNo || '(无工单号)' }}</span>
              </div>
              <div class="match-row2">
                <span class="match-plate">{{ o.plateNumber || '无车牌' }}</span>
                <span v-if="o.carModel" class="match-extra">{{ o.carModel }}</span>
                <span v-if="o.settlementMonth" class="match-extra">{{ o.settlementMonth }}</span>
              </div>
            </div>
            <span class="cc-btn ghost xs match-btn">归类</span>
          </div>
        </div>
      </div>
    </AppSheet>
  </div>
</template>

<route lang="json5">
{
  name: 'PendingImage'
}
</route>

<style lang="less" scoped>
.pending-page {
  min-height: 100vh;
  background: var(--color-bg);
  padding: 0 16px calc(96px + env(safe-area-inset-bottom));
}

.search-box {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 44px;
  margin-top: 10px;
  padding: 0 12px;
  border: 1px solid var(--color-border);
  border-radius: 13px;
  background: var(--color-surface);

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

.scope-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 10px;
}

.scope-chips {
  flex: 1;
  min-width: 0;
  display: flex;
  gap: 8px;
  overflow-x: auto;
  scrollbar-width: none;

  &::-webkit-scrollbar {
    display: none;
  }
}

.scope-chip {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  height: 36px;
  padding: 0 11px;
  border: 1px solid var(--color-border);
  border-radius: 999px;
  background: var(--color-surface);
  color: var(--text-regular);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;

  span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .van-icon:first-child {
    color: var(--text-secondary);
  }

  .van-icon:last-child {
    color: var(--text-tertiary);
  }
}

.upload-btn {
  flex: none;
  height: 40px;
}

.upload-hint {
  margin: 6px 2px 0;
  font-size: 12px;
  color: var(--text-secondary);
}

.alert-banner {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 10px;
  padding: 10px 12px;
  border-radius: 13px;
  cursor: pointer;

  &.danger {
    background: var(--signal-danger-bg);
    border: 1px solid rgba(220, 38, 38, 0.18);
    color: var(--signal-danger-text);
  }

  &.info {
    background: var(--signal-action-bg);
    border: 1px solid rgba(21, 94, 239, 0.16);
    color: var(--signal-action-press);
  }

  .alert-ico {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .alert-main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;

    b {
      font-size: 13px;
      font-weight: 700;
      line-height: 1.35;
    }

    span {
      font-size: 11.5px;
      opacity: 0.82;
      line-height: 1.35;
    }
  }

  .alert-btn {
    flex: none;
    height: 30px;
    padding: 0 10px;
    border: 0;
    border-radius: 8px;
    background: var(--signal-danger);
    color: #fff;
    font-family: inherit;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;

    &:disabled {
      opacity: 0.6;
    }
  }

  .alert-arrow {
    flex: none;
    opacity: 0.7;
  }
}

.recognize-strip {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 8px;
  padding: 7px 10px;
  border-radius: 10px;
  background: var(--signal-action-bg);
  color: var(--signal-action-press);
  font-size: 12px;
}

.tabs-wrap {
  position: sticky;
  top: 0;
  z-index: 15;
  margin: 10px -16px 0;
  padding: 0 8px;
  background: var(--color-bg);

  .cc-tabs {
    padding: 0 4px;
  }

  :deep(.cc-tab .n.danger) {
    background: var(--signal-danger-bg) !important;
    color: var(--signal-danger-text) !important;
  }

  :deep(.cc-tab .n.warn) {
    background: var(--signal-pending-bg) !important;
    color: var(--signal-pending-text) !important;
  }
}

.list-wrapper {
  min-height: 40vh;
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

.img-card {
  display: flex;
  gap: 12px;
  margin-top: 10px;
  padding: 12px;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: 16px;
}

.img-thumb {
  flex: none;
  width: 84px;
  height: 84px;
  padding: 0;
  border: 0;
  border-radius: 12px;
  overflow: hidden;
  background: var(--neutral-100);
  cursor: pointer;

  img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
}

.img-main {
  flex: 1;
  min-width: 0;
}

.img-tags {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.img-no {
  margin-top: 7px;
  font-family: var(--font-number);
  font-size: 13px;
  font-weight: 600;
  color: var(--text-regular);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.img-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 6px;

  .plate {
    height: 24px;
    font-size: 13px;
    padding: 0 7px;
    border-radius: 6px;
  }

  .meta-txt {
    font-size: 12px;
    color: var(--text-secondary);
  }
}

.img-sub {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 10px;
  margin-top: 5px;
  font-size: 12px;
  color: var(--text-secondary);
}

.img-remark {
  margin-top: 5px;
  font-size: 12px;
  line-height: 1.45;
  color: var(--signal-pending-text);

  &.danger {
    padding: 5px 8px;
    border-radius: 8px;
    background: var(--signal-danger-bg);
    color: var(--signal-danger-text);
    font-weight: 500;
  }
}

.img-matched {
  margin-top: 5px;
  font-size: 12px;
  color: var(--signal-done-text);
}

.img-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 10px;

  .cc-btn {
    height: 40px;
    font-size: 13px;
    padding: 0 12px;
  }

  .cc-btn.grow {
    flex: 1;
    min-width: 0;
  }

  .view-btn {
    flex: none;
  }
}

.more-btn {
  width: 40px;
  height: 40px;
  border-radius: 10px;
}

.recognizing-hint {
  font-size: 12px;
  color: var(--text-secondary);
}

.tail-loading,
.tail-text {
  padding: 16px 0 4px;
  text-align: center;
  font-size: 12px;
  color: var(--text-secondary);
}

.scroll-sentinel {
  height: 1px;
}

/* 弹层通用 */
.sheet-list {
  margin-top: 0;
}

.cc-list-row.danger {
  color: var(--signal-danger-text);

  .cc-list-ico {
    color: var(--signal-danger-text);
    background: var(--signal-danger-bg);
  }
}

.correct-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding-top: 4px;
}

.correct-preview {
  position: relative;
  width: 100%;
  height: 150px;
  padding: 0;
  border: 0;
  border-radius: 12px;
  overflow: hidden;
  background: var(--color-surface-alt);
  cursor: pointer;

  img {
    width: 100%;
    height: 100%;
    object-fit: contain;
    display: block;
  }

  .cp-tip {
    position: absolute;
    right: 8px;
    bottom: 8px;
    padding: 2px 7px;
    border-radius: 6px;
    background: rgba(11, 21, 38, 0.62);
    color: var(--text-invert);
    font-size: 12px;
  }
}

.sheet-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.ef {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.ef-label {
  font-size: 12px;
  color: var(--text-secondary);
}

.ef-input {
  width: 100%;
  height: 48px;
  padding: 0 12px;
  border: 1px solid var(--color-border);
  border-radius: 12px;
  background: var(--color-surface);
  color: var(--text-primary);
  font-family: inherit;
  font-size: 14px;
  font-weight: 500;
  outline: none;
  box-sizing: border-box;

  &::placeholder {
    color: var(--text-tertiary);
    font-weight: 400;
  }

  &:focus {
    border-color: var(--signal-action);
    box-shadow: 0 0 0 3px rgba(21, 94, 239, 0.12);
  }
}

.ef.ef-btn {
  flex-direction: row;
  align-items: center;
  gap: 8px;
  height: 48px;
  padding: 0 12px;
  border: 1px solid var(--color-border);
  border-radius: 12px;
  background: var(--color-surface);
  font-family: inherit;
  text-align: left;
  cursor: pointer;

  .ef-label {
    flex: none;
  }

  .ef-val {
    flex: 1;
    min-width: 0;
    text-align: right;
    font-size: 14px;
    font-weight: 500;
    color: var(--text-primary);

    &.ph {
      color: var(--text-tertiary);
      font-weight: 400;
    }
  }

  .van-icon {
    color: var(--text-tertiary);
    flex: none;
  }
}

.correct-tip {
  margin-top: 2px;
}

/* 人工指派 */
.match-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-top: 4px;
}

.match-section-title {
  font-size: 13px;
  font-weight: 700;
  color: var(--text-primary);

  .match-sub {
    font-weight: 400;
    font-size: 12px;
    color: var(--text-secondary);
  }
}

.match-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.match-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--color-border);
  border-radius: 12px;
  background: var(--color-surface);
  cursor: pointer;

  &:active {
    background: var(--color-surface-alt);
  }
}

.match-item-main {
  flex: 1;
  min-width: 0;
}

.match-row1 {
  display: flex;
  align-items: center;
  gap: 6px;
}

.match-no {
  font-family: var(--font-number);
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.match-row2 {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 8px;
  margin-top: 4px;
  font-size: 12px;
  color: var(--text-secondary);
}

.match-plate {
  font-family: var(--font-number);
  font-weight: 600;
  color: var(--plate-text);
}

.match-btn {
  flex: none;
  height: 36px;
  padding: 0 12px;
  font-size: 12.5px;
  border-radius: 9px;
}

.match-search {
  margin-top: 0;
}

.search-btn {
  flex: none;
  height: 32px;
  padding: 0 10px;
  border: 0;
  border-radius: 8px;
  background: var(--signal-action-bg);
  color: var(--signal-action-press);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;

  &:disabled {
    opacity: 0.6;
  }
}
</style>
