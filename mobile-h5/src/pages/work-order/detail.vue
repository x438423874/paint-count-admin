<script setup lang="ts">
import type { OrderNoRule, WorkOrderLogRow,
} from '@/api/paint'
import {
  auditWorkOrder,
  deleteWorkOrder,
  deleteWorkOrderImage,
  fetchOrderNoRules,
  fetchPaintVehiclePage,
  fetchVehicleByPlate,
  fetchWorkOrderLogs,
  getCategoryFrequency,
  getShopCategoriesWithStandard,
  getSpecialPaintList,
  getWorkOrderDetail,
  ocrRecognizeImage,
  setAbnormal,
  settleWorkOrder,
  unauditWorkOrder,
  unsettleWorkOrder,
  updateWorkOrder,
  uploadWorkOrderImage,
} from '@/api/paint'
import type { CreateWorkOrderItemDto, PaintSpecialPaint, PaintStandard, PaintVehicle, PaintWorkOrder } from '@/api/types/paint'
import { compressImage } from '@/utils/image-compress'
import { pickImageFiles } from '@/utils/pick-files'
import { resolveImageUrl } from '@/utils/image-url'
import { phoneRegex, plateNumberRegex } from '@/utils/validators'
import { computeTotalPaintCount, formatAutoPaintCount, getPaintDecimalLength, normalizeOverridePaintCount, resolveStandardForCarModel } from '@/utils/paint-count'
import { applyOcrFields } from '@/utils/ocr-fields'
import {
  addEditItemNewPart,
  buildItemFormula,
  formatDate,
  formatLogTime,
  formatSpecialPaintName,
  getItemAutoPaintCount,
  isAbnormalStatus,
  isAuditedStatus,
  isPaintOverridden,
  isUnauditedStatus,
  logActionLabel,
  shouldShowItemFoot,
  viewSpecialPaintText,
} from './detail-helpers'
import { describeUploadError, fetchImageAsFile, uploadCompressed } from '@/composables/useImageUpload'
import AddPartPicker from '@/components/AddPartPicker.vue'
import AppActionBar from '@/components/AppActionBar.vue'
import AppSheet from '@/components/AppSheet.vue'
import AppPhotoStrip from '@/components/AppPhotoStrip.vue'
import type { CheckPart } from '@/components/AppPhotoStrip.vue'
import OrderStatusTag from '@/components/OrderStatusTag.vue'
import { canAbnormal, canAudit, canDelete, canOcr, canSettle, canUnaudit, canUnsettle, canUpdateWorkOrder } from '@/utils/permission'
import { canViewShopAmount, formatMoney, previewItemsAmount } from '@/utils/price-amount'
import { earliestTenureDate, getMyScopeCached } from '@/utils/tenure'
import { validateOrderNo } from '@/utils/order-no-rule'
import { useShopOptions } from '@/composables/useShopOptions'
import { useLeaveGuard } from '@/composables/useLeaveGuard'
import { confirmAction } from '@/composables/useConfirm'

/** 图片任务失败项（V2 P0-1） */
interface ImageTaskFailure {
  kind: 'upload' | 'delete'
  key: string
  message: string
}

/** 待上传图片队列项：失败项保留 File / 预览 / 错误信息，成功后移出队列 */
interface PendingUpload {
  key: string
  file: File
  previewUrl: string
  error?: string
}

// 权限标志：权限点异步加载完成后需自动刷新按钮显隐，统一使用 computed
const allowAudit = computed(() => canAudit())
const allowUnaudit = computed(() => canUnaudit())
const allowSettle = computed(() => canSettle())
const allowUnsettle = computed(() => canUnsettle())
const allowAbnormal = computed(() => canAbnormal())
const allowDelete = computed(() => canDelete())
const allowEdit = computed(() => canUpdateWorkOrder())
const allowOcr = computed(() => canOcr())

const route = useRoute()
const router = useRouter()
const orderId = ref('')
const order = ref<PaintWorkOrder | null>(null)
// 返工备注输入（loadDetail 中会根据工单初始化，声明前置）
const reworkRemarkInput = ref('')
const loading = ref(false)
const loadError = ref('')
// 门店走 dict store 共享缓存，全应用只请求一次（原为每页各自 getShopList）
const { shops, ensureShops } = useShopOptions()
const isEditing = ref(false)
const saving = ref(false)
const editLoading = ref(false)
const ocrCorrectionMode = ref(false)

// 详情页操作栏：核心操作随状态常驻，次要操作收进「更多」面板
const showMoreActions = ref(false)
// 封单月份的工单只读：后端会拒绝修改，前端直接隐藏操作入口
const sealed = computed(() => !!(order.value as any)?._isSealed)
// 跨月结算关联的在岗期外工单：允许只读查看，但不可操作
const viewOnly = computed(() => !!(order.value as any)?._viewOnly)
// 客户信息脱敏：无查看客户权限者后端返回脱敏值，编辑表单隐藏客户字段
const customerMasked = computed(() => !!(order.value as any)?._customerMasked)
const readOnly = computed(() => sealed.value || viewOnly.value)
const readOnlyNotice = computed(() =>
  sealed.value ? '该结算月份已封单，工单不可审核、结算或修改' : '该工单不在您的在岗期间内，仅可查看',
)

// 查看态基本信息：默认 4 项（车型 / 品牌 / 客户 / 结算月份），展开后共 10 项（含备注）
const showAllInfo = ref(false)
const defaultInfo = computed(() => {
  const o = order.value
  if (!o)
    return []
  return [
    { label: '车型', value: o.carModel || '-' },
    { label: '品牌', value: o.brand || '-' },
    { label: '客户名称', value: o.customerName || '-' },
    { label: '结算月份', value: o.settlementMonth || '-' },
  ]
})
const moreInfo = computed(() => {
  const o = order.value
  if (!o)
    return []
  return [
    { label: '车牌号', value: o.plateNumber || '-', full: false },
    { label: '车架号', value: o.vin || '-', full: false },
    { label: '所属门店', value: getShopName(o.shopId), full: false },
    { label: '联系电话', value: o.phone || '-', full: false },
    { label: '工单日期', value: formatDate(o.orderDate) || '-', full: false },
    { label: '备注', value: o.remark || '-', full: true },
  ]
})

// 更多操作（收进「⋯」面板）：返工开关也从阅读流移出
const moreActions = computed(() => {
  const o = order.value
  const s = o?.status
  const list: { name: string, icon: string, danger?: boolean, warn?: boolean }[] = []
  // 查看操作记录对所有有查看权限的用户开放（含只读/离岗查看）
  list.push({ name: '操作记录', icon: 'notes-o' })
  if (s && !isUnauditedStatus(s) && s !== 'SETTLED' && s !== 'VOID' && allowEdit.value && !readOnly.value && o.images && o.images.length) {
    list.push({ name: '修正OCR', icon: 'scan', warn: true })
  }
  if (o && s !== 'SETTLED' && s !== 'VOID' && allowEdit.value && !readOnly.value) {
    list.push({ name: o.isRework ? '取消返工' : '返工标记', icon: 'replay', warn: true })
  }
  if (s && isAuditedStatus(s) && allowUnaudit.value && !readOnly.value) {
    list.push({ name: '取消审核', icon: 'revoke', warn: true })
  }
  if (s && isAuditedStatus(s) && allowAbnormal.value && !readOnly.value) {
    list.push({ name: '标记异常', icon: 'warning-o', warn: true })
  }
  if (s && isUnauditedStatus(s) && allowDelete.value && !readOnly.value) {
    list.push({ name: '删除', icon: 'delete-o', danger: true })
  }
  return list
})
function onMoreSelect(action: { name: string }) {
  showMoreActions.value = false
  switch (action.name) {
    case '操作记录':
      openLogSheet()
      break
    case '修正OCR':
      enterOcrCorrection()
      break
    case '返工标记':
    case '取消返工':
      openReworkSheet()
      break
    case '取消审核':
      handleUnaudit()
      break
    case '标记异常':
      openAbnormalPopup()
      break
    case '删除':
      handleDelete()
      break
  }
}

// 底部主操作（随状态与权限变化，不出现两个实心蓝按钮）
const primaryAction = computed<{ text: string, run: () => void } | null>(() => {
  const o = order.value
  if (!o)
    return null
  if (isUnauditedStatus(o.status) && allowAudit.value && !readOnly.value)
    return { text: '审核通过', run: handleAudit }
  if (isAuditedStatus(o.status) && allowSettle.value && !readOnly.value)
    return { text: '结算', run: handleSettle }
  return null
})

// OCR 识别状态
const ocrLoading = ref(false)
const showImagePicker = ref(false)

// 车辆主数据自动填充
const vehicleLookingUp = ref(false)
const vehicleFound = ref<PaintVehicle | null>(null)
const vehicleMatchedFields = ref<string[]>([])
/** 最近一次已按其数据匹配/填充过的车牌号：车牌未变时不重复覆盖已填字段 */
const vehiclePlateApplied = ref('')
// 查看模式下的车辆主数据（展示累计工单数等信息）
const viewModeVehicle = ref<PaintVehicle | null>(null)

// 编辑表单
const editForm = reactive({
  orderNo: '',
  plateNumber: '',
  carModel: '',
  vin: '',
  brand: '',
  orderDate: '',
  settlementMonth: '',
  customerName: '',
  phone: '',
  remark: '',
  items: [] as CreateWorkOrderItemDto[],
})

const detailAmountText = computed(() => {
  if (!order.value || !canViewShopAmount(order.value.shopId, shops.value))
    return ''
  if (isEditing.value) {
    const shop = shops.value.find(s => s.id === order.value?.shopId) as any
    let cfg: any = null
    try { cfg = shop?.priceRuleConfig ? JSON.parse(shop.priceRuleConfig) : null } catch { cfg = null }
    return `产值 ${formatMoney(previewItemsAmount(cfg, editForm.items, editForm.carModel))}`
  }
  if ((order.value as any).totalAmount === undefined)
    return ''
  return `产值 ${formatMoney((order.value as any).totalAmount)}`
})

// 编辑基本信息三组折叠：默认展开车辆
const editGroupOpen = reactive({
  vehicle: true,
  customer: false,
  order: false,
})

// 编辑表单校验
const editOrderNoError = ref('')
const editPlateNumberError = ref('')
// 车架号不做格式校验（OCR 易误读、临牌车/特殊车辆 VIN 常不合规），字段为非必填

const editPhoneError = ref('')
const editOrderNoRules = ref<OrderNoRule[]>([])
const ocrVinCorrectionMsg = ref('')
// OCR 工单号核对：候选值 / 提示 / 本次 OCR 填充字段，编辑页首屏直接可见
const ocrOrderNoCandidates = ref<string[]>([])
const ocrOrderNoNotice = ref('')
const ocrFilledLabels = ref<string[]>([])
const ocrOrderNoFilled = ref(false)

const editOrderNoValidation = computed(() => validateOrderNo(editForm.orderNo, editOrderNoRules.value))
const orderNoCandidates = computed(() => {
  const merged = [...ocrOrderNoCandidates.value, ...editOrderNoValidation.value.candidates]
  return Array.from(new Set(merged.filter(Boolean))).slice(0, 5)
})
const editOrderNoErrorText = computed(() => {
  if (editOrderNoError.value)
    return editOrderNoError.value
  if (!editForm.orderNo.trim())
    return ''
  return editOrderNoValidation.value.valid ? '' : editOrderNoValidation.value.message
})
// 校验正则统一维护在 utils/validators（车牌/手机号/车架号）

// 日期选择器（最早可选日期 = 员工入职时间；未加载/超管降级为 2020）
const tenureMinDate = ref(new Date(2020, 0, 1))
const showEditDatePicker = ref(false)
const editDatePickerValues = ref<string[]>(['2024', '01', '01'])

function onEditDateConfirm({ selectedValues }: any) {
  editForm.orderDate = selectedValues.join('-')
  showEditDatePicker.value = false
}

// 结算月份选择器
const showEditSettlementMonthPicker = ref(false)
const editSettlementMonthPickerValue = computed<string[]>({
  get: () => (editForm.settlementMonth ? editForm.settlementMonth.split('-') : []),
  set: (val) => {
    editForm.settlementMonth = val.join('-')
  },
})

function onEditSettlementMonthConfirm({ selectedValues }: { selectedValues: string[] }) {
  editForm.settlementMonth = selectedValues.join('-')
  showEditSettlementMonthPicker.value = false
}

// 编辑用的标准
const VIN_SUFFIX_PLATE_RE = /^[A-Z0-9]{6,8}$/
const editShopPriceCfg = computed<Record<string, any>>(() => {
  const raw = (shops.value.find(s => s.id === order.value?.shopId) as any)?.priceRuleConfig
  try { return raw ? JSON.parse(raw) : {} } catch { return {} }
})
const editAllowVinSuffixPlate = computed(() => Boolean(editShopPriceCfg.value.allowVinSuffixPlate))
/** 当前工单是否可展示产值金额（仅超管且门店元价开启显示产值） */
const canShowDetailAmount = computed(() => {
  if (!order.value)
    return false
  return canViewShopAmount(order.value.shopId, shops.value)
})
/**
 * 单个部位产值金额文案：
 *  - 查看态优先用后端落库的 amount，缺失时按当前门店元价实时预览
 *  - 编辑态按当前元价实时预览（数量为 0 不显示）
 * 无权限/门店未开启显示产值时返回空串
 */
function itemAmountText(item: any, editing = false): string {
  if (!canShowDetailAmount.value)
    return ''
  if (!editing && item?.amount !== null && item?.amount !== undefined && item?.amount !== '') {
    return formatMoney(item.amount)
  }
  const cfg = editShopPriceCfg.value
  if (!cfg?.enabled)
    return ''
  if (editing && Number(item?.quantity) <= 0)
    return ''
  return formatMoney(previewItemsAmount(cfg, [item], editing ? editForm.carModel : order.value?.carModel))
}
const editStandards = ref<PaintStandard[]>([])
/** 正在进行的部位标准加载任务：编辑态加载中点「添加部位」时等它结束再自动打开 */
let standardsLoadTask: Promise<void> | null = null
/** 点击「添加部位」后正在等待部位标准加载（按钮显示加载中，避免首次点击被吞） */
const addPartWaiting = ref(false)
const specialPaints = ref<PaintSpecialPaint[]>([])
// 编辑模式下的总幅数（项目 + 标准 + 特殊车漆）
const editIgnoreSpecialPaint = computed(() => editStandards.value.some(s => (s as any).ignoreSpecialPaint))
const editEffectiveSpecialPaints = computed(() => (editIgnoreSpecialPaint.value ? [] : specialPaints.value))
const editTotalPaintCount = computed(() => computeTotalPaintCount(editForm.items, editStandards.value, editEffectiveSpecialPaints.value, editForm.carModel))
const showCategoryPicker = ref(false)
const editingItemIndex = ref(-1)
/** 添加部位后短暂高亮的项目卡下标（滚动定位用） */
const justAddedItemIndex = ref(-1)
let justAddedTimer: ReturnType<typeof setTimeout> | null = null
// 添加部位：统一弹层（内部切换「列表挑选 / 对照照片」，纯手动选择）
const showAddPartPicker = ref(false)
// 乐观锁 409 冲突保护状态
const showConflictSheet = ref(false)
const conflictBanner = ref(false)
const conflictProbeTime = ref('')
const conflictHandling = ref(false)
/** L3 门店历史频次：categoryId -> 出现次数，打开选择器时加载 */
const partFrequencies = ref<Record<string, number>>({})
const categoryColumns = computed(() => {
  const currentItem = editForm.items[editingItemIndex.value]
  const currentCategoryId = currentItem?.categoryId
  const selectedIds = new Set(editForm.items
    .filter((_, idx) => idx !== editingItemIndex.value)
    .map(i => i.categoryId)
    .filter(Boolean) as string[])
  function formatPartCoefficient(val: unknown) {
    return Number((Number(val) || 0).toFixed(2)).toString()
  }
  return editStandards.value
    .filter(s => !selectedIds.has(s.categoryId) || s.categoryId === currentCategoryId)
    .map(s => ({
      text: `${s.category?.name || s.alias || s.categoryId} (${formatPartCoefficient(resolveStandardForCarModel(s, editForm.carModel).coefficient)}幅)`,
      value: s.categoryId,
    }))
})

// 编辑模式下的图片状态（V2 P0-1：失败项保留 File / 预览 / 错误）
const editPendingUploads = ref<PendingUpload[]>([])
const editPendingDeleteIds = ref<string[]>([])
const editImages = computed(() => {
  if (!order.value?.images)
    return []
  return order.value.images.filter(img => !editPendingDeleteIds.value.includes(img.id))
})

// 图片任务：主单已保存但图片未全部完成时的失败记录
const imageFailures = ref<ImageTaskFailure[]>([])
// 主单是否已在本次编辑会话中保存成功（与「仍在编辑」分离，重试只处理图片，不再调 updateWorkOrder）
const orderSaveSucceeded = ref(false)
const hasPendingImageTasks = computed(() => editPendingUploads.value.length > 0 || editPendingDeleteIds.value.length > 0)
const pendingTaskCount = computed(() => editPendingUploads.value.length + editPendingDeleteIds.value.length)

/** 胶片条图片（查看态：已存图；编辑态：未删除的已存图 + 待上传图） */
const stripImages = computed(() => {
  if (isEditing.value) {
    return [
      ...editImages.value.map(img => ({
        key: img.id,
        url: resolveImageUrl(img.url),
        thumbUrl: resolveImageUrl(img.thumbnailUrl || img.url),
      })),
      ...editPendingUploads.value.map(item => ({
        key: item.key,
        url: item.previewUrl,
        thumbUrl: item.previewUrl,
      })),
    ]
  }
  return (order.value?.images || []).map(img => ({
    key: img.id,
    url: resolveImageUrl(img.url),
    thumbUrl: resolveImageUrl(img.thumbnailUrl || img.url),
  }))
})

// 看图核对部位：全屏查看器底部的部位核对数据（只读展示，勾选不改工单）
const photoStripRef = ref<InstanceType<typeof AppPhotoStrip> | null>(null)

function formatCheckPaintCount(v: unknown): number {
  const n = Number(v)
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0
}

const checkParts = computed<CheckPart[]>(() =>
  (order.value?.items || []).map(item => ({
    key: item.id || item.categoryId,
    name: item.category?.name || item.categoryName || item.categoryId,
    quantity: item.quantity,
    newPartQuantity: item.newPartQuantity,
    specialPaintText: viewSpecialPaintText(item),
    paintCount: formatCheckPaintCount(item.paintCount),
  })),
)

const editCheckParts = computed<CheckPart[]>(() =>
  editForm.items.map((it, index) => ({
    key: `edit-${it.categoryId || index}`,
    name: getEditItemName(index) || `项目${index + 1}`,
    quantity: it.quantity,
    newPartQuantity: it.newPartQuantity,
    specialPaintText: it.specialPaintId ? getSpecialPaintName(it.specialPaintId) : '',
    paintCount: formatCheckPaintCount(getEditItemAutoPaintCount(it)),
  })),
)

/** 从「喷漆项目」标题旁一键进入：全屏大图 + 默认展开部位清单 */
function openPartCheck() {
  photoStripRef.value?.openViewer(0, { expandParts: true })
}

/** 传给添加部位选择器的参照图：已存图用缩略图预览、原图 URL 供查看；待上传图用 blob 预览与 File */
const pickerImages = computed(() => [
  ...editImages.value.map(img => ({
    key: img.id,
    previewUrl: resolveImageUrl(img.thumbnailUrl || img.url),
    source: resolveImageUrl(img.url) as string | File,
    label: '已上传',
  })),
  ...editPendingUploads.value.map((item, i) => ({
    key: `pending-${i}`,
    previewUrl: item.previewUrl,
    source: item.file as string | File,
    label: '待上传',
  })),
])

const editSelectedCategoryIds = computed(() =>
  editForm.items.map(i => i.categoryId).filter(Boolean) as string[])

function getShopName(shopId: string) {
  if (!shopId)
    return '-'
  const shop = shops.value.find(s => s.id === shopId)
  return shop?.name || shopId
}

function goBack() {
  if (window.history.state?.back)
    history.back()
  else
    router.replace('/')
}

// 详情请求序号：快速刷新/重试时只接受最后一次响应
let detailSeq = 0
async function loadDetail() {
  if (!orderId.value) {
    loadError.value = '缺少工单参数'
    return
  }
  const seq = ++detailSeq
  loading.value = true
  loadError.value = ''
  try {
    const res = await getWorkOrderDetail(orderId.value)
    if (seq !== detailSeq)
      return
    order.value = res as any as PaintWorkOrder
    reworkRemarkInput.value = order.value?.reworkRemark || ''
    // 操作记录（查看模式展示）
    void loadOrderLogs(orderId.value)
    // 查看模式下：若有车牌号则预查车辆主数据（显示累计工单数等）
    if (order.value?.plateNumber && order.value.plateNumber.trim()) {
      fetchVehicleByPlate(order.value.plateNumber.trim().toUpperCase())
        .then((data) => {
          if (seq === detailSeq)
            viewModeVehicle.value = data
        })
        .catch(() => {
          if (seq === detailSeq)
            viewModeVehicle.value = null
        })
    }
    else {
      viewModeVehicle.value = null
    }
  }
  catch (e: any) {
    if (seq !== detailSeq)
      return
    order.value = null
    reworkRemarkInput.value = ''
    loadError.value = e?.message || '工单加载失败，请重试'
  }
  finally {
    if (seq === detailSeq) {
      loading.value = false
      nextTick(() => {
        window.scrollTo(0, 0)
      })
    }
  }
}

// ==================== 操作记录 ====================
const orderLogs = ref<WorkOrderLogRow[]>([])
const showLogSheet = ref(false)
const logsLoading = ref(false)

async function loadOrderLogs(orderIdValue: string) {
  logsLoading.value = true
  try {
    orderLogs.value = (await fetchWorkOrderLogs(orderIdValue)) as any as WorkOrderLogRow[]
  }
  catch {
    orderLogs.value = []
  }
  finally {
    logsLoading.value = false
  }
}

function openLogSheet() {
  if (!order.value)
    return
  showLogSheet.value = true
  if (!orderLogs.value.length)
    void loadOrderLogs(order.value.id)
}

// ==================== 编辑态脏检查（V2 P0-3） ====================
const baseline = ref('')

/** 编辑表单签名：基础字段 + 项目行（不序列化 File / Object URL） */
function formSignature() {
  if (ocrCorrectionMode.value) {
    return JSON.stringify([
      editForm.orderNo,
      editForm.plateNumber,
      editForm.carModel,
      editForm.vin,
      editForm.brand,
      editForm.orderDate,
      editForm.customerName,
      editForm.phone,
    ])
  }
  return JSON.stringify([
    editForm.orderNo,
    editForm.plateNumber,
    editForm.carModel,
    editForm.vin,
    editForm.brand,
    editForm.orderDate,
    editForm.settlementMonth,
    editForm.customerName,
    editForm.phone,
    editForm.remark,
    editForm.items.map(it => [
      it.categoryId,
      it.quantity,
      it.newPartQuantity || 0,
      it.specialPaintId || '',
      it.overridePaintCount ?? '',
    ]),
  ])
}

const isDirty = computed(() => {
  if (isEditing.value) {
    if (formSignature() !== baseline.value)
      return true
    if (!ocrCorrectionMode.value && hasPendingImageTasks.value)
      return true
    return false
  }
  // 已退出编辑（含「稍后处理」）：仍有待重试的图片队列
  return hasPendingImageTasks.value
})

// 未保存拦截（V2 P0-3）：返回 / 取消 / 路由离开统一走守卫，不重复弹窗
const { confirmDiscard } = useLeaveGuard({
  isDirty: () => isDirty.value,
  isBusy: () => saving.value || ocrLoading.value,
  title: '放弃未保存的修改？',
  message: '当前有未保存的修改或待重试的图片，离开后将丢失（待上传图片需重新选择）。',
  busyMessage: '正在保存或上传，请稍候完成后再离开',
})

function clearPendingQueues() {
  editPendingUploads.value.forEach(item => URL.revokeObjectURL(item.previewUrl))
  editPendingUploads.value = []
  editPendingDeleteIds.value = []
}

async function enterEdit() {
  if (!order.value || !isUnauditedStatus(order.value.status) || readOnly.value || !allowEdit.value)
    return
  ocrCorrectionMode.value = false
  clearEditErrors()
  editGroupOpen.vehicle = true
  editGroupOpen.customer = false
  editGroupOpen.order = false
  isEditing.value = true
  editLoading.value = true
  const lookupPromise = initEditForm(order.value)
  void loadSpecialPaints(order.value.shopId)
  void loadEditOrderNoRules()
  try {
    // 等 standards 加载（会清理与自动值一致的覆盖幅数）与车牌查询回填完成后再建基线
    await Promise.all([lookupPromise, loadEditStandards()])
  }
  finally {
    editLoading.value = false
    baseline.value = formSignature()
  }
}

async function enterOcrCorrection() {
  if (!order.value || !isAuditedStatus(order.value.status) || readOnly.value || !allowEdit.value)
    return
  ocrCorrectionMode.value = true
  clearEditErrors()
  editGroupOpen.vehicle = true
  editGroupOpen.customer = false
  editGroupOpen.order = false
  isEditing.value = true
  editLoading.value = true
  const lookupPromise = initEditForm(order.value)
  void loadEditOrderNoRules()
  try {
    await lookupPromise
  }
  finally {
    editLoading.value = false
    baseline.value = formSignature()
  }
}

function initEditForm(source: PaintWorkOrder) {
  editForm.orderNo = source.orderNo || ''
  editForm.plateNumber = source.plateNumber || ''
  editForm.carModel = source.carModel || ''
  editForm.vin = source.vin || ''
  editForm.brand = source.brand || ''
  editForm.orderDate = source.orderDate ? source.orderDate.slice(0, 10) : ''
  editForm.settlementMonth = source.settlementMonth || ''
  editForm.customerName = source.customerName || ''
  editForm.phone = source.phone || ''
  editForm.remark = source.remark || ''
  editForm.items = (source.items || []).map(item => ({
    categoryId: item.categoryId,
    quantity: item.quantity,
    newPartQuantity: item.newPartQuantity,
    specialPaintId: item.specialPaintId || undefined,
    // 保存已有 paintCount 作为 overridePaintCount，等 standards 加载后清理与自动计算一致的值
    overridePaintCount: item.paintCount !== undefined && item.paintCount !== null ? Number(item.paintCount) : undefined,
  }))
  // 重置车辆匹配状态，并在有车牌时触发一次查询（编辑模式打开时）
  vehicleFound.value = null
  vehicleMatchedFields.value = []
  vehiclePlateApplied.value = ''
  if (editForm.plateNumber && editForm.plateNumber.trim()) {
    const normalized = editForm.plateNumber.trim().toUpperCase()
    vehiclePlateApplied.value = normalized
    return lookupVehicle(normalized)
  }
  return Promise.resolve()
}

// 车辆主数据：按车牌号查询历史车辆并自动填充字段
// overwrite=false: 仅填充空字段（初始加载时用，不覆盖用户已填值）
// overwrite=true: 用车辆主数据覆盖所有字段（用户手动修改车牌号后失焦时用）
async function lookupVehicle(plate: string, overwrite = false) {
  const normalized = (plate || '').trim().toUpperCase()
  if (!normalized || !plateNumberRegex.test(normalized)) {
    if (normalized && editAllowVinSuffixPlate.value && VIN_SUFFIX_PLATE_RE.test(normalized)) {
      vehicleLookingUp.value = true
      try {
        const pageData = await fetchPaintVehiclePage({ vin: normalized, current: 1, size: 50 })
        if ((editForm.plateNumber || '').trim().toUpperCase() !== normalized) return
        const plates = new Set<string>()
        for (const v of pageData?.records || []) {
          const rawVin = String(v.vin || '').replace(/\*/g, '').toUpperCase()
          const plateOk = plateNumberRegex.test(v.plateNumber)
          const vinOk = v.vin?.includes('*') ? rawVin.endsWith(normalized.slice(-6)) : rawVin.endsWith(normalized)
          if (plateOk && vinOk) plates.add(v.plateNumber.toUpperCase())
        }
        if (plates.size === 1) {
          const hitPlate = [...plates][0]
          editForm.plateNumber = hitPlate
          showNotify({ type: 'success', message: `已按车架尾号匹配到车辆：${hitPlate}` })
          await lookupVehicle(hitPlate, overwrite)
          return
        }
        if (plates.size > 1) {
          showNotify({ type: 'warning', message: '该尾号匹配到多台车辆，请核对完整车牌' })
        }
      } catch {
        // 保留原输入
      } finally {
        vehicleLookingUp.value = false
      }
    }
    vehicleFound.value = null
    vehicleMatchedFields.value = []
    return
  }
  if (vehicleFound.value?.plateNumber === normalized && !overwrite)
    return
  vehicleLookingUp.value = true
  try {
    const data = await fetchVehicleByPlate(normalized)
    // 请求返回期间用户已改动/清空车牌：丢弃过期结果，避免旧数据覆盖当前输入
    if ((editForm.plateNumber || '').trim().toUpperCase() !== normalized) {
      return
    }
    if (data) {
      vehicleFound.value = data
      const fieldMap: Array<{ key: 'vin' | 'carModel' | 'brand' | 'customerName' | 'phone', vehicleKey: 'vin' | 'carModel' | 'brand' | 'customerName' | 'phone', label: string }> = [
        { key: 'vin', vehicleKey: 'vin', label: '车架号' },
        { key: 'carModel', vehicleKey: 'carModel', label: '车型' },
        { key: 'brand', vehicleKey: 'brand', label: '品牌' },
        { key: 'customerName', vehicleKey: 'customerName', label: '客户名称' },
        { key: 'phone', vehicleKey: 'phone', label: '电话' },
      ]
      const filled: string[] = []
      for (const { key, vehicleKey, label } of fieldMap) {
        const currentValue = ((editForm as any)[key] || '').trim()
        const vehicleValue = ((data as any)[vehicleKey] || '').trim()
        if (overwrite) {
          // 用户手动修改车牌号：用车辆主数据覆盖（空值也覆盖，即清空工单中不匹配的字段）
          if (vehicleValue && vehicleValue !== currentValue) {
            ;(editForm as any)[key] = vehicleValue
            filled.push(label)
          }
        }
        else {
          // 初始加载：仅填充空字段
          if (!currentValue && vehicleValue) {
            ;(editForm as any)[key] = vehicleValue
            filled.push(label)
          }
        }
      }
      vehicleMatchedFields.value = filled
      if (filled.length > 0) {
        showNotify({ type: 'success', message: `已匹配历史车辆，填充 ${filled.join('、')}（累计 ${data.totalOrderCount} 单）` })
      }
      else {
        showNotify({ type: 'primary', message: `匹配到历史车辆，累计 ${data.totalOrderCount} 单 / ${Number(data.totalPaintCount).toFixed(1)} 幅` })
      }
    }
    else {
      vehicleFound.value = null
      vehicleMatchedFields.value = []
    }
  }
  catch {
    vehicleFound.value = null
    vehicleMatchedFields.value = []
  }
  finally {
    vehicleLookingUp.value = false
  }
}

function onEditPlateNumberBlur() {
  const plate = (editForm.plateNumber || '').trim().toUpperCase()
  // 统一转大写回写（保存与展示一致），并即时校验格式
  editForm.plateNumber = plate
  if (!plate) {
    editPlateNumberError.value = ''
    vehicleFound.value = null
    vehicleMatchedFields.value = []
    vehiclePlateApplied.value = ''
    return
  }
  if (!plateNumberRegex.test(plate)) {
    editPlateNumberError.value = '车牌号格式不正确（普通7位/新能源8位，临牌以"临"结尾）'
    vehicleFound.value = null
    vehicleMatchedFields.value = []
    return
  }
  editPlateNumberError.value = ''
  // 车牌未变（只是聚焦后失焦）：不重复拉取，更不覆盖用户已填字段
  if (plate === (vehiclePlateApplied.value || (order.value?.plateNumber || '').trim().toUpperCase())) {
    if (!vehicleFound.value)
      lookupVehicle(plate)
    return
  }
  // 用户手动修改车牌号后失焦：用车辆主数据覆盖字段
  vehiclePlateApplied.value = plate
  lookupVehicle(plate, true)
}

function clearEditPlate() {
  editForm.plateNumber = ''
  editPlateNumberError.value = ''
  vehicleFound.value = null
  vehicleMatchedFields.value = []
  vehiclePlateApplied.value = ''
}

function onEditPlateNumberInput() {
  if (vehicleFound.value) {
    const currentPlate = (editForm.plateNumber || '').trim().toUpperCase()
    if (vehicleFound.value.plateNumber !== currentPlate) {
      vehicleFound.value = null
      vehicleMatchedFields.value = []
    }
  }
}

function goVehicleHistory() {
  if (!vehicleFound.value)
    return
  router.push({ name: '/work-order/vehicle-history', query: { id: vehicleFound.value.id, plate: vehicleFound.value.plateNumber } })
}

/** 查看模式下跳转车辆历史（优先用 viewModeVehicle，否则用车牌号重新查询） */
function goViewModeVehicleHistory() {
  if (viewModeVehicle.value) {
    router.push({ name: '/work-order/vehicle-history', query: { id: viewModeVehicle.value.id, plate: viewModeVehicle.value.plateNumber } })
  }
  else if (order.value?.plateNumber) {
    // fallback：没有预查到车辆主数据，用车牌号作为查询参数
    router.push({ name: '/work-order/vehicle-history', query: { plate: order.value.plateNumber } })
  }
}

async function loadEditOrderNoRules() {
  if (!order.value?.shopId) {
    editOrderNoRules.value = []
    return
  }
  try {
    const res = await fetchOrderNoRules(order.value.shopId)
    editOrderNoRules.value = (res as any as OrderNoRule[]) || []
  }
  catch {
    editOrderNoRules.value = []
  }
}

function clearEditErrors() {
  editOrderNoError.value = ''
  editPlateNumberError.value = ''
  editPhoneError.value = ''
  ocrVinCorrectionMsg.value = ''
  ocrOrderNoCandidates.value = []
  ocrOrderNoNotice.value = ''
  ocrFilledLabels.value = []
  ocrOrderNoFilled.value = false
}

function onEditOrderNoInput() {
  editOrderNoError.value = ''
  ocrOrderNoNotice.value = ''
}

function onEditOrderNoBlur() {
  editForm.orderNo = (editForm.orderNo || '').trim().toUpperCase()
}

function applyOrderNoCandidate(candidate: string) {
  editForm.orderNo = candidate
  editOrderNoError.value = ''
  ocrOrderNoNotice.value = ''
}

function clearEditOrderNo() {
  editForm.orderNo = ''
  editOrderNoError.value = ''
  ocrOrderNoNotice.value = ''
}

async function loadSpecialPaints(shopId?: string) {
  // 仅加载该门店关联标准模板下的特殊车漆，避免不同模板间同名车漆重复出现
  const templateId = shopId ? shops.value.find(s => s.id === shopId)?.standardTemplateId : undefined
  try {
    const res = await getSpecialPaintList(true, templateId)
    specialPaints.value = (res as any as PaintSpecialPaint[]) || []
  }
  catch {
    specialPaints.value = []
  }
}

async function loadEditStandards() {
  const shopId = order.value?.shopId
  if (!shopId)
    return
  const task = (async () => {
    try {
      const res = await getShopCategoriesWithStandard(shopId)
      editStandards.value = (res as any as PaintStandard[]).filter(s => Number(s.coefficient) > 0 || (s as any).isGift)
      // 清理与自动计算值一致的 overridePaintCount
      editForm.items.forEach((item) => {
        if (item.overridePaintCount !== undefined && item.overridePaintCount !== null && item.categoryId) {
          const autoCount = getEditItemAutoPaintCount(item)
          if (Math.abs(item.overridePaintCount - autoCount) < 0.01) {
            item.overridePaintCount = undefined
          }
        }
      })
    }
    catch {
      editStandards.value = []
    }
  })()
  standardsLoadTask = task
  try {
    await task
  }
  finally {
    if (standardsLoadTask === task)
      standardsLoadTask = null
  }
}

/** 部位标准仍在加载时等它完成（加载中首次点击「添加部位」不用再点第二次） */
async function waitStandardsLoaded() {
  while (standardsLoadTask) {
    const task = standardsLoadTask
    try {
      await task
    }
    finally {
      if (standardsLoadTask === task)
        standardsLoadTask = null
    }
  }
}

// 取消编辑：有未保存改动先确认；「放弃修改」只退出编辑，不自动返回上一页
async function cancelEdit() {
  if (!(await confirmDiscard()))
    return
  // 主单未保存：放弃本次全部未保存内容（含待上传队列）
  if (!orderSaveSucceeded.value) {
    clearPendingQueues()
    imageFailures.value = []
  }
  conflictBanner.value = false
  showConflictSheet.value = false
  isEditing.value = false
  ocrCorrectionMode.value = false
  editLoading.value = false
}

// OCR 识别（识别工单已有图片或待上传图片，仅识别填入编辑表单，不保存）
function handleOcrRecognize() {
  if (!allowOcr.value)
    return
  const savedImages = editImages.value
  const pendingImages = editPendingUploads.value
  const totalCount = savedImages.length + pendingImages.length

  if (totalCount === 0) {
    showNotify({ type: 'warning', message: '工单无图片，无法识别' })
    return
  }
  // 只有一张图片时直接识别
  if (totalCount === 1) {
    if (savedImages.length === 1) {
      doOcrRecognize(resolveImageUrl(savedImages[0].url))
    }
    else {
      doOcrRecognize(pendingImages[0].file)
    }
    return
  }
  // 多张图片时弹出选择
  showImagePicker.value = true
}

// 选择图片后识别
function onPickImage(url: string) {
  showImagePicker.value = false
  doOcrRecognize(resolveImageUrl(url))
}

// 选择待上传图片后识别
function onPickPendingImage(index: number) {
  showImagePicker.value = false
  const item = editPendingUploads.value[index]
  if (item) {
    doOcrRecognize(item.file)
  }
}

// OCR 识别：来源为待上传的 File 或已保存图片的 URL（URL 来源先拉取转 File）
async function doOcrRecognize(source: File | string) {
  const shopId = order.value?.shopId
  if (!shopId) {
    showNotify({ type: 'warning', message: '门店信息缺失，无法识别' })
    return
  }
  ocrLoading.value = true
  try {
    const raw = typeof source === 'string' ? await fetchImageAsFile(source) : source
    const compressed = await compressImage(raw)
    const result = await ocrRecognizeImage(compressed, shopId)
    applyOcrResult(result)
  }
  catch {
    showNotify({ type: 'danger', message: 'OCR识别失败' })
  }
  finally {
    ocrLoading.value = false
  }
}

// 将 OCR 识别结果应用到编辑表单（基础字段统一走 applyOcrFields，仅填充空白字段）
function applyOcrResult(result: any) {
  const { filledMessages, orderNoCorrected, vinCorrected } = applyOcrFields(editForm, result)

  const candidates = Array.isArray(result.orderNoCandidates) ? result.orderNoCandidates.filter(Boolean) : []
  ocrOrderNoCandidates.value = candidates
  ocrFilledLabels.value = filledMessages.map(msg => msg.split('：')[0])
  const filledOrderNo = filledMessages.some(msg => msg.startsWith('工单号：'))

  // 工单号来自 OCR 时在首屏核对卡中持续提示，避免 toast 一闪而过
  if (orderNoCorrected) {
    ocrOrderNoFilled.value = true
    ocrOrderNoNotice.value = `OCR 工单号不符合门店规则，已自动修正为「${orderNoCorrected}」，请核对或点击候选值`
    showNotify({ type: 'warning', message: `工单号已自动修正为 ${orderNoCorrected}` })
  }
  else if (filledOrderNo) {
    ocrOrderNoFilled.value = true
    ocrOrderNoNotice.value = '工单号由 OCR 识别填入，可能存在 O/0、I/1 等误读，请核对'
  }
  else if (candidates.length > 0) {
    ocrOrderNoFilled.value = true
    ocrOrderNoNotice.value = 'OCR 识别到工单号候选值，如当前工单号有误可点击替换'
  }
  else {
    ocrOrderNoFilled.value = false
    ocrOrderNoNotice.value = ''
  }

  // VIN 车架号修正提示：OCR 识别的 VIN 含易混淆字符（O↔0、I↔1、Q↔0），后端已自动修正
  if (vinCorrected) {
    ocrVinCorrectionMsg.value = `OCR识别车架号含易混淆字符，已自动修正：「${vinCorrected.original}」→「${vinCorrected.corrected}」`
    showNotify({ type: 'warning', message: ocrVinCorrectionMsg.value })
  }
  else {
    ocrVinCorrectionMsg.value = ''
  }

  // OCR 填充完车牌后，触发车辆主数据查询，自动补全 OCR 未识别到的空字段
  if (editForm.plateNumber && editForm.plateNumber.trim()) {
    const normalizedPlate = editForm.plateNumber.trim().toUpperCase()
    vehicleFound.value = null
    vehicleMatchedFields.value = []
    // 记录为已匹配车牌：之后仅聚焦/失焦车牌输入框不会触发覆盖式回填
    vehiclePlateApplied.value = normalizedPlate
    lookupVehicle(normalizedPlate)
  }

  if (filledMessages.length > 0) {
    showNotify({ type: 'success', message: `已填充 ${filledMessages.join('、')}` })
  }
  else if (!orderNoCorrected) {
    showNotify({ type: 'warning', message: '未识别到有效信息或所有字段已填写' })
  }
}

/**
 * 串行执行图片删除 / 上传任务（保持现有串行策略，避免限流）。
 * - scope='all'：处理当前队列全部项（首次保存）
 * - scope='failed'：仅处理上次失败项（重试，不重复上传/删除已成功项）
 * 成功项立即从队列移除；失败项保留 File / 预览 / 错误信息并返回失败记录。
 */
async function runImageTasks(scope: 'all' | 'failed'): Promise<ImageTaskFailure[]> {
  const failures: ImageTaskFailure[] = []
  const failedDeleteIds = new Set(imageFailures.value.filter(f => f.kind === 'delete').map(f => f.key))
  const failedUploadKeys = new Set(imageFailures.value.filter(f => f.kind === 'upload').map(f => f.key))

  for (const imageId of [...editPendingDeleteIds.value]) {
    if (scope === 'failed' && !failedDeleteIds.has(imageId))
      continue
    try {
      await deleteWorkOrderImage(imageId)
      editPendingDeleteIds.value = editPendingDeleteIds.value.filter(id => id !== imageId)
    }
    catch (e: any) {
      failures.push({ kind: 'delete', key: imageId, message: e?.message || '图片删除失败' })
    }
  }

  for (const item of [...editPendingUploads.value]) {
    if (scope === 'failed' && !failedUploadKeys.has(item.key))
      continue
    try {
      const res = await uploadCompressed(item.file, (compressed, thumbnail) => uploadWorkOrderImage(orderId.value, compressed, 'BEFORE', thumbnail))
      if (!res.ok)
        throw new Error(describeUploadError(res.error))
      editPendingUploads.value = editPendingUploads.value.filter(u => u.key !== item.key)
      URL.revokeObjectURL(item.previewUrl)
    }
    catch (e: any) {
      item.error = e?.message || '图片上传失败'
      failures.push({ kind: 'upload', key: item.key, message: item.error })
    }
  }
  return failures
}

/** 全部保存完成：退出编辑、清空队列、刷新详情并提示新合计 */
function finishSaveSuccess() {
  const totalText = formatAutoPaintCount(editTotalPaintCount.value, editForm.items.some(i => i.specialPaintId))
  conflictBanner.value = false
  showConflictSheet.value = false
  const wasOcr = ocrCorrectionMode.value
  isEditing.value = false
  ocrCorrectionMode.value = false
  editLoading.value = false
  orderSaveSucceeded.value = false
  imageFailures.value = []
  clearPendingQueues()
  markListDirty()
  showNotify({ type: 'success', message: wasOcr ? '已保存' : `已保存 · 合计 ${totalText} 幅` })
  void loadDetail()
}

/** 重试失败项：只处理失败的上传/删除，不重复调用 updateWorkOrder */
async function retryFailedImageTasks() {
  if (saving.value || !order.value)
    return
  saving.value = true
  let failures: ImageTaskFailure[] = []
  try {
    failures = await runImageTasks('failed')
  }
  finally {
    saving.value = false
  }
  imageFailures.value = failures
  if (failures.length > 0) {
    const uploadN = failures.filter(f => f.kind === 'upload').length
    const deleteN = failures.filter(f => f.kind === 'delete').length
    const parts: string[] = []
    if (uploadN)
      parts.push(`${uploadN} 张图片未上传`)
    if (deleteN)
      parts.push(`${deleteN} 张图片未删除`)
    showNotify({ type: 'danger', message: `仍有${parts.join('，')}，可稍后重试` })
    return
  }
  if (isEditing.value && formSignature() !== baseline.value) {
    // 图片全部完成，但用户在主单保存后又改了字段 / 项目：这些新修改尚未保存
    showNotify({ type: 'success', message: '图片已全部保存，当前修改尚未保存' })
    return
  }
  finishSaveSuccess()
}

/** 稍后处理：主单已保存、图片未全部完成；退出编辑但失败队列保留在当前页面会话 */
function deferImageTasks() {
  isEditing.value = false
  ocrCorrectionMode.value = false
  editLoading.value = false
  conflictBanner.value = false
  showConflictSheet.value = false
  showNotify({ type: 'warning', message: `工单信息已保存，${pendingTaskCount.value} 张图片待重试` })
}

/** 保存校验未通过：滚到出问题的字段并聚焦（折叠组中的字段先展开） */
async function scrollToField(field: string, focus = true) {
  await nextTick()
  const el = document.querySelector(`[data-field="${field}"]`) as HTMLElement | null
  if (!el)
    return
  el.scrollIntoView({ behavior: 'smooth', block: 'center' })
  if (!focus)
    return
  const input = el.matches('input, textarea') ? el : el.querySelector<HTMLElement>('input, textarea')
  input?.focus({ preventScroll: true })
}

// ==================== 乐观锁 409 冲突保护（不丢草稿） ====================
function isConflictError(e: any): boolean {
  return Number(e?.response?.status) === 409
}

function formatConflictClock(iso?: string | null): string {
  if (!iso)
    return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime()))
    return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

async function probeConflictLatest() {
  if (!order.value)
    return
  const targetId = order.value.id
  try {
    const fresh = await getWorkOrderDetail(targetId) as any as PaintWorkOrder
    if (order.value?.id === targetId && conflictBanner.value)
      conflictProbeTime.value = formatConflictClock(fresh?.updatedAt)
  }
  catch {
    // 探测失败不影响草稿保留；用户仍可执行加载或覆盖动作
  }
}

/** 409：加载最新版本（二次确认后替换表单并重置脏检查基线） */
async function loadLatestForConflict() {
  if (!order.value || conflictHandling.value || saving.value)
    return
  try {
    await confirmAction({
      title: '放弃本地修改并加载最新版本？',
      message: '将放弃当前未保存的字段、项目修改和待上传图片，重新加载同事刚保存的内容。',
      confirmButtonText: '加载最新版本',
    })
  }
  catch {
    return
  }
  conflictHandling.value = true
  editLoading.value = true
  const targetId = order.value.id
  try {
    const fresh = await getWorkOrderDetail(targetId) as any as PaintWorkOrder
    order.value = fresh
    reworkRemarkInput.value = fresh.reworkRemark || ''
    clearPendingQueues()
    imageFailures.value = []
    orderSaveSucceeded.value = false
    const lookupPromise = initEditForm(fresh)
    if (!ocrCorrectionMode.value)
      await Promise.all([lookupPromise, loadEditStandards()])
    else
      await lookupPromise
    baseline.value = formSignature()
    showConflictSheet.value = false
    conflictBanner.value = false
    void loadOrderLogs(targetId)
    showNotify({ type: 'success', message: '已加载最新版本' })
  }
  catch (e: any) {
    showNotify({ type: 'danger', message: e?.message || '加载最新版本失败，请重试' })
  }
  finally {
    conflictHandling.value = false
    editLoading.value = false
  }
}

/** 409：保留我的修改并覆盖（先取最新 updatedAt 同步版本号，不动草稿，再重试保存一次） */
async function overwriteWithMyChanges() {
  if (!order.value || conflictHandling.value || saving.value)
    return
  try {
    await confirmAction({
      title: '保留我的修改并覆盖？',
      message: '将保留你的全部表单与图片修改，覆盖同事刚保存的内容。覆盖后对方如需保留其修改，会同样收到冲突提示。',
      danger: true,
      confirmButtonText: '确认覆盖保存',
    })
  }
  catch {
    return
  }
  conflictHandling.value = true
  try {
    const fresh = await getWorkOrderDetail(order.value.id) as any as PaintWorkOrder
    if (!order.value)
      return
    // 只同步乐观锁版本号，不覆盖用户正在编辑的任何字段与图片队列
    order.value.updatedAt = fresh.updatedAt
    showConflictSheet.value = false
    await saveEdit()
  }
  catch (e: any) {
    showNotify({ type: 'danger', message: e?.message || '同步最新版本失败，请稍后重试' })
  }
  finally {
    conflictHandling.value = false
  }
}

async function saveEdit() {
  if (!order.value || saving.value || editLoading.value)
    return
  if (!allowEdit.value) {
    showNotify({ type: 'warning', message: '无编辑工单权限' })
    return
  }

  // 校验工单号规则（实时校验与保存校验共用同一份结果）
  editForm.orderNo = (editForm.orderNo || '').trim().toUpperCase()
  if (editForm.orderNo && !editOrderNoValidation.value.valid) {
    editOrderNoError.value = editOrderNoValidation.value.message
    showNotify({ type: 'warning', message: editOrderNoError.value })
    void scrollToField('orderNo')
    return
  }

  // 校验车牌号（开启车架尾号兼容的门店允许 6~8 位纯字母数字尾号）
  if (editForm.plateNumber && editForm.plateNumber.trim()) {
    editForm.plateNumber = editForm.plateNumber.trim().toUpperCase()
    if (!plateNumberRegex.test(editForm.plateNumber) && !(editAllowVinSuffixPlate.value && VIN_SUFFIX_PLATE_RE.test(editForm.plateNumber))) {
      editPlateNumberError.value = editAllowVinSuffixPlate.value
        ? '车牌格式不正确；车架尾号请输 6~8 位字母数字（不带省份汉字）'
        : '车牌号格式不正确（普通7位/新能源8位，临牌以"临"结尾）'
      showNotify({ type: 'warning', message: editPlateNumberError.value })
      void scrollToField('plate')
      return
    }
  }

  // 车架号不做格式校验（OCR 易误读，特殊车辆 VIN 常不合规），字段为非必填

  // 校验手机号（非必填，填了则校验格式）
  if (editForm.phone && editForm.phone.trim() && !phoneRegex.test(editForm.phone.trim())) {
    editPhoneError.value = '手机号应为11位数字，以1开头'
    showNotify({ type: 'warning', message: editPhoneError.value })
    editGroupOpen.customer = true
    void scrollToField('phone')
    return
  }

  // 校验：有覆盖幅数但数量 ≤0 的行（尤其负幅数调整行）不得被静默过滤
  if (!ocrCorrectionMode.value) {
    const badIndex = editForm.items.findIndex(it => (it.overridePaintCount !== undefined && it.overridePaintCount !== null) && (!it.quantity || it.quantity <= 0))
    if (badIndex >= 0) {
      showNotify({ type: 'warning', message: `「${getEditItemName(badIndex)}」有覆盖幅数但数量为 0，请调整数量或删除该行` })
      void scrollToField(`item-${badIndex}`, false)
      return
    }
    const validItems = editForm.items.filter(item => item.quantity && item.quantity > 0)
    if (validItems.length === 0) {
      showNotify({ type: 'warning', message: '请至少添加一个喷漆项目' })
      return
    }
  }

  saving.value = true
  const targetId = order.value.id

  // 1. 保存主单：失败保留编辑模式、待上传图片与全部输入
  try {
    let savedOrder: { updatedAt?: string | null } | undefined
    const expectedUpdatedAt = order.value?.updatedAt || undefined
    if (ocrCorrectionMode.value) {
      // 修正 OCR：只提交基础字段，不修改项目、不增删图片
      savedOrder = await updateWorkOrder({
        id: targetId,
        updatedAt: expectedUpdatedAt,
        orderNo: editForm.orderNo || undefined,
        plateNumber: editForm.plateNumber || undefined,
        carModel: editForm.carModel || undefined,
        vin: editForm.vin || undefined,
        brand: editForm.brand || undefined,
        orderDate: editForm.orderDate || undefined,
        customerName: editForm.customerName || undefined,
        phone: editForm.phone || undefined,
      })
    }
    else {
      const validItems = editForm.items.filter(item => item.quantity && item.quantity > 0)
      // 负幅数自动识别为调整单（用于抵消/订正月报），统计时只贡献幅数、不计入工单数
      const isAdjustment = validItems.some(
        it => it.overridePaintCount !== undefined && it.overridePaintCount !== null && it.overridePaintCount < 0,
      )
      savedOrder = await updateWorkOrder({
        id: targetId,
        updatedAt: expectedUpdatedAt,
        orderNo: editForm.orderNo || undefined,
        plateNumber: editForm.plateNumber || undefined,
        carModel: editForm.carModel || undefined,
        vin: editForm.vin || undefined,
        brand: editForm.brand || undefined,
        orderDate: editForm.orderDate || undefined,
        settlementMonth: editForm.settlementMonth || undefined,
        customerName: editForm.customerName || undefined,
        phone: editForm.phone || undefined,
        remark: editForm.remark || undefined,
        isAdjustment,
        items: validItems.map((it) => {
          const item: any = {
            categoryId: it.categoryId,
            quantity: it.quantity,
            newPartQuantity: it.newPartQuantity,
            specialPaintId: it.specialPaintId || undefined,
          }
          if (it.overridePaintCount !== undefined && it.overridePaintCount !== null) {
            item.overridePaintCount = it.overridePaintCount
          }
          return item
        }),
      })
    }
    // 同步服务端最新 updatedAt，避免部分图片上传失败留在编辑态时下一次保存误报并发冲突
    if (savedOrder?.updatedAt && order.value) {
      order.value.updatedAt = savedOrder.updatedAt
    }
    // 主单已落库：基线更新为当前表单（之后的新修改才算新的未保存改动）
    orderSaveSucceeded.value = true
    baseline.value = formSignature()
  }
  catch (e: any) {
    saving.value = false
    if (isConflictError(e)) {
      conflictProbeTime.value = ''
      conflictBanner.value = true
      showConflictSheet.value = true
      void probeConflictLatest()
    }
    else {
      showNotify({ type: 'danger', message: e?.message || '工单保存失败，请检查后重试' })
    }
    return
  }

  // 2. 图片任务（仅普通编辑；OCR 修正不增删图片）
  let failures: ImageTaskFailure[] = []
  if (!ocrCorrectionMode.value) {
    failures = await runImageTasks('all')
  }
  saving.value = false

  if (failures.length === 0) {
    finishSaveSuccess()
    return
  }

  // 3. 部分成功：明确提示图片未完成，不退出编辑、不清空失败图片
  imageFailures.value = failures
  const uploadN = failures.filter(f => f.kind === 'upload').length
  const deleteN = failures.filter(f => f.kind === 'delete').length
  const parts: string[] = []
  if (uploadN)
    parts.push(`${uploadN} 张图片未上传`)
  if (deleteN)
    parts.push(`${deleteN} 张图片未删除`)
  try {
    await showConfirmDialog({
      title: '工单信息已保存',
      message: `工单信息已保存，${parts.join('，')}`,
      confirmButtonText: '重试失败项',
      cancelButtonText: '稍后处理',
      closeOnClickOverlay: false,
    })
    await retryFailedImageTasks()
  }
  catch {
    deferImageTasks()
  }
}

function removeEditItem(index: number) {
  const name = getEditItemName(index)
  confirmAction({
    title: '删除部位',
    message: `确认删除「${name}」？`,
    danger: true,
    confirmButtonText: '删除',
  }).then(() => {
    editForm.items.splice(index, 1)
  }).catch(() => {})
}

// 部位数量修改：普通项目数量为 0 时移除；负幅数调整行不得静默删除（最小数量 1）；并收敛新件数量
function onEditQuantityChange(index: number) {
  const item = editForm.items[index]
  if (!item)
    return
  const hasOverride = item.overridePaintCount !== undefined && item.overridePaintCount !== null
  if (!item.quantity || item.quantity <= 0) {
    if (hasOverride && Number(item.overridePaintCount) < 0) {
      item.quantity = 1
      showNotify({ type: 'warning', message: '调整单数量不能为 0，可点右上角删除该行' })
      return
    }
    if (hasOverride)
      item.overridePaintCount = undefined
    removeEditItem(index)
    return
  }
  if (item.newPartQuantity && item.newPartQuantity > item.quantity) {
    item.newPartQuantity = item.quantity
  }
}

/** 添加项目前的公共校验：标准已加载且还有未选部位 */
function ensureAddItemReady(): boolean {
  if (editStandards.value.length === 0) {
    showNotify({
      type: 'warning',
      message: standardsLoadTask ? '部位标准加载中，请稍后重试' : '该门店未配置部位标准，请联系管理员',
    })
    return false
  }
  const selectedIds = new Set(editForm.items.map(i => i.categoryId).filter(Boolean) as string[])
  const hasUnselected = editStandards.value.some(s => !selectedIds.has(s.categoryId))
  if (!hasUnselected) {
    showNotify({ type: 'warning', message: '所有部位已选择' })
    return false
  }
  return true
}

/** 添加部位：统一入口（内部按是否有照片默认「对照照片 / 列表挑选」） */
async function openAddPart() {
  if (addPartWaiting.value)
    return
  // 进入编辑后部位标准仍在加载：首次点击直接等加载完成并自动打开，无需再点一次
  if (editStandards.value.length === 0 && standardsLoadTask) {
    addPartWaiting.value = true
    try {
      await waitStandardsLoaded()
    }
    finally {
      addPartWaiting.value = false
    }
  }
  if (!ensureAddItemReady())
    return
  void loadPartFrequencies(order.value?.shopId)
  showAddPartPicker.value = true
}

/** L3：打开工作台时加载一次门店频次；失败静默，退回模板顺序 */
async function loadPartFrequencies(shopId?: string) {
  if (!shopId || Object.keys(partFrequencies.value).length > 0)
    return
  try {
    partFrequencies.value = await getCategoryFrequency(shopId)
  }
  catch {
    partFrequencies.value = {}
  }
}

function onCategoryMultiConfirm(selections: Array<{ id: string, quantity: number, newPartQuantity?: number }>) {
  let firstIndex = -1
  for (const { id: categoryId, quantity, newPartQuantity } of selections) {
    // 同一部位可重复选用：数量合并到已有项，而不是跳过丢掉
    const existingIndex = editForm.items.findIndex(i => i.categoryId === categoryId)
    if (existingIndex >= 0) {
      const existing = editForm.items[existingIndex]
      existing.quantity = Math.min(99, existing.quantity + quantity)
      existing.newPartQuantity = Math.max(existing.newPartQuantity || 0, Number(newPartQuantity) || 0)
      if (firstIndex < 0)
        firstIndex = existingIndex
      continue
    }
    editForm.items.push({
      categoryId,
      quantity,
      newPartQuantity: Math.min(quantity, Math.max(0, Number(newPartQuantity) || 0)),
    })
    if (firstIndex < 0)
      firstIndex = editForm.items.length - 1
  }
  if (firstIndex >= 0)
    focusEditItem(firstIndex)
}

/** 添加部位后滚到首个新增/合并的项目卡并短暂高亮，避免用户还要自己往下翻 */
function focusEditItem(index: number) {
  nextTick(() => {
    const el = document.querySelector(`[data-field="item-${index}"]`) as HTMLElement | null
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  })
  justAddedItemIndex.value = index
  if (justAddedTimer)
    clearTimeout(justAddedTimer)
  justAddedTimer = setTimeout(() => {
    justAddedItemIndex.value = -1
    justAddedTimer = null
  }, 1600)
}

async function openCategoryPicker(index: number) {
  // 部位标准仍在加载时先等加载完成，避免弹出空的选择器（首次点击无选项）
  if (editStandards.value.length === 0 && standardsLoadTask)
    await waitStandardsLoaded()
  editingItemIndex.value = index
  showCategoryPicker.value = true
}

function onCategoryConfirm(value: string) {
  if (editingItemIndex.value >= 0 && value) {
    editForm.items[editingItemIndex.value].categoryId = value
  }
}

function getEditItemName(index: number) {
  const item = editForm.items[index]
  if (!item)
    return ''
  const std = editStandards.value.find(s => s.categoryId === item.categoryId)
  return std?.category?.name || std?.alias || item.categoryId || `项目${index + 1}`
}

/** 详情页发生删除/审核/结算/异常/返工等影响列表行的操作后标记，列表返回时据此静默刷新 */
function markListDirty() {
  sessionStorage.setItem('work-order-list-dirty', '1')
}

async function handleAudit() {
  if (!order.value || readOnly.value || !allowAudit.value)
    return
  confirmAction({
    title: '审核通过',
    message: '审核后工单将不可修改，确认审核通过？',
  }).then(async () => {
    try {
      await auditWorkOrder(order.value!.id)
      markListDirty()
      showNotify({ type: 'success', message: '已审核通过 · 进入待结算' })
      await loadDetail()
    }
    catch (e: any) {
      showNotify({ type: 'danger', message: e?.message || '审核失败' })
    }
  }).catch(() => {})
}

async function handleUnaudit() {
  if (!order.value || readOnly.value || !allowUnaudit.value)
    return
  confirmAction({
    title: '取消审核',
    message: '确认取消审核？',
  }).then(async () => {
    try {
      await unauditWorkOrder(order.value!.id)
      markListDirty()
      showNotify({ type: 'success', message: '已取消审核' })
      await loadDetail()
    }
    catch (e: any) {
      const msg = e?.message || e?.msg || '取消审核失败'
      showNotify({ type: 'danger', message: msg })
    }
  }).catch(() => {})
}

async function handleDelete() {
  if (!order.value || readOnly.value || !allowDelete.value)
    return
  confirmAction({
    title: '确认删除',
    message: '删除后不可恢复，确认删除？',
    danger: true,
  }).then(async () => {
    try {
      await deleteWorkOrder(order.value!.id)
      markListDirty()
      showNotify({ type: 'success', message: '已删除' })
      setTimeout(() => router.back(), 1000)
    }
    catch (e: any) {
      showNotify({ type: 'danger', message: e?.message || '删除失败' })
    }
  }).catch(() => {})
}

// ===== 结算相关 =====

async function handleSettle() {
  if (!order.value || readOnly.value || !allowSettle.value)
    return
  confirmAction({
    title: '确认结算',
    message: '确认结算此工单？',
  }).then(async () => {
    try {
      await settleWorkOrder(order.value!.id)
      markListDirty()
      showNotify({ type: 'success', message: '结算成功' })
      await loadDetail()
    }
    catch (e: any) {
      showNotify({ type: 'danger', message: e?.message || '结算失败' })
    }
  }).catch(() => {})
}

// ===== 异常标注相关 =====
const showAbnormalPopup = ref(false)
const abnormalFlag = ref(true)
const abnormalRemarkInput = ref('')

function openAbnormalPopup() {
  if (!order.value || !allowAbnormal.value)
    return
  abnormalFlag.value = order.value.status !== 'ABNORMAL'
  abnormalRemarkInput.value = order.value.abnormalRemark || ''
  showAbnormalPopup.value = true
}

async function confirmAbnormal() {
  if (!order.value)
    return
  try {
    await setAbnormal(order.value.id, abnormalFlag.value, abnormalRemarkInput.value || undefined)
    markListDirty()
    showNotify({ type: 'success', message: abnormalFlag.value ? '已标记异常' : '已取消异常' })
    showAbnormalPopup.value = false
    await loadDetail()
  }
  catch (e: any) {
    showNotify({ type: 'danger', message: e?.message || '操作失败' })
  }
}

// ===== 返工标记相关（从阅读流移入「⋯」面板） =====
const reworkSaving = ref(false)
const showReworkSheet = ref(false)
const reworkDraft = ref(false)

function openReworkSheet() {
  if (!order.value)
    return
  reworkDraft.value = !!order.value.isRework
  reworkRemarkInput.value = order.value.reworkRemark || ''
  showReworkSheet.value = true
}

async function toggleRework(isRework: boolean): Promise<boolean> {
  if (!order.value || reworkSaving.value || !allowEdit.value)
    return false
  reworkSaving.value = true
  try {
    await updateWorkOrder({
      id: order.value.id,
      isRework,
      reworkRemark: isRework ? (reworkRemarkInput.value || undefined) : undefined,
    })
    markListDirty()
    showNotify({ type: 'success', message: isRework ? '已标记返工' : '已取消返工' })
    await loadDetail()
    return true
  }
  catch (e: any) {
    showNotify({ type: 'danger', message: e?.message || '操作失败' })
    return false
  }
  finally {
    reworkSaving.value = false
  }
}

async function confirmRework() {
  const ok = await toggleRework(reworkDraft.value)
  if (ok)
    showReworkSheet.value = false
}

async function handleUnsettle() {
  if (!order.value || readOnly.value || !allowUnsettle.value)
    return
  confirmAction({
    title: '确认取消结算',
    message: '确认取消结算？',
  }).then(async () => {
    try {
      await unsettleWorkOrder(order.value!.id)
      markListDirty()
      showNotify({ type: 'success', message: '已取消结算' })
      await loadDetail()
    }
    catch (e: any) {
      showNotify({ type: 'danger', message: e?.message || '取消结算失败' })
    }
  }).catch(() => {})
}

function handleAddImage() {
  pickImageFiles({
    multiple: true,
    onFiles: (files) => {
      for (const file of files) {
        const previewUrl = URL.createObjectURL(file)
        editPendingUploads.value.push({
          key: `up-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          file,
          previewUrl,
        })
      }
    },
  })
}

/** 胶片条删除：已存图记入待删除队列，待上传图直接从队列移除 */
function onStripRemove(index: number) {
  const savedCount = editImages.value.length
  if (index < savedCount) {
    const img = editImages.value[index]
    if (img)
      deleteImage(img.id)
  }
  else {
    removePendingUpload(index - savedCount)
  }
}

function deleteImage(imageId: string) {
  if (!editPendingDeleteIds.value.includes(imageId)) {
    editPendingDeleteIds.value.push(imageId)
  }
}

function removePendingUpload(index: number) {
  const item = editPendingUploads.value[index]
  if (item)
    URL.revokeObjectURL(item.previewUrl)
  editPendingUploads.value.splice(index, 1)
}

// 编辑模式下的总幅数和部位数
/** 获取编辑模式下单个 item 的自动计算幅数 */
function getEditItemAutoPaintCount(item: CreateWorkOrderItemDto): number {
  return getItemAutoPaintCount(item, editStandards.value, editEffectiveSpecialPaints.value, editForm.carModel)
}

// 幅数小数位控制：默认显示1位小数，聚焦输入时允许输入2位小数
const paintFocusIndex = ref<number | null>(null)

function onPaintCountBlur(item: CreateWorkOrderItemDto) {
  paintFocusIndex.value = null
  normalizeOverridePaintCount(item)
}

/** 本店该部位的新件加成（>0 才显示新件输入） */
function editItemNewPartAddition(item: CreateWorkOrderItemDto) {
  const std = resolveStandardForCarModel(editStandards.value.find(s => s.categoryId === item.categoryId), editForm.carModel)
  return Number(std?.newPartAddition) || 0
}

/** 幅数算式说明：系数×数量 + 新件加成，再乘特殊车漆倍率 */
function editItemFormula(item: CreateWorkOrderItemDto) {
  return buildItemFormula(item, editStandards.value, editEffectiveSpecialPaints.value, editForm.carModel)
}

/** 项目卡底部行：有特殊车漆可选、手改幅数、或存在新件/车漆加成说明时才显示 */
function showEditItemFoot(item: CreateWorkOrderItemDto) {
  return shouldShowItemFoot(item, editStandards.value, editEffectiveSpecialPaints.value)
}

// 特殊车漆选项（编辑模式）
const specialPaintOptions = computed(() => [
  { text: '无', value: '' },
  ...specialPaints.value.map(sp => ({ text: `${sp.name} x${sp.multiplier}`, value: sp.id })),
])

const showSpecialPaintPicker = ref(false)
const editingSpecialPaintIndex = ref(-1)

function openSpecialPaintPicker(index: number) {
  editingSpecialPaintIndex.value = index
  showSpecialPaintPicker.value = true
}

function onSpecialPaintConfirm(value: string) {
  const index = editingSpecialPaintIndex.value
  if (index < 0 || !editForm.items[index])
    return
  const item = editForm.items[index]
  const nextId = value || undefined
  if ((item.specialPaintId || undefined) === nextId)
    return
  item.specialPaintId = nextId
  // 系数变化后，原有覆盖幅数不再匹配自动计算值时清除覆盖，保证按新系数重算
  if (item.overridePaintCount !== undefined && item.overridePaintCount !== null) {
    const autoCount = getEditItemAutoPaintCount(item)
    if (Math.abs(item.overridePaintCount - autoCount) >= 0.01)
      item.overridePaintCount = undefined
  }
}

function getSpecialPaintName(specialPaintId?: string) {
  return formatSpecialPaintName(specialPaintId, specialPaints.value)
}

// 查看模式下的部位数
const viewPartCount = computed(() => {
  if (!order.value?.items)
    return 0
  return order.value.items.reduce((sum, item) => sum + (item.quantity || 0), 0)
})

onMounted(async () => {
  orderId.value = (route.query.id as string) || ''
  window.scrollTo(0, 0)
  ensureShops()
  loadDetail()
  const hire = earliestTenureDate(await getMyScopeCached())
  if (hire)
    tenureMinDate.value = hire
})
</script>

<template>
  <div class="detail-page">
    <van-notice-bar
      v-if="!loading && order && readOnly"
      wrapable
      :scrollable="false"
      left-icon="info-o"
      :text="readOnlyNotice"
    />

    <!-- 首次加载骨架 -->
    <div v-if="loading && !order" class="loading-wrap">
      <div class="skeleton-card">
        <van-skeleton title :row="2" />
      </div>
      <div class="skeleton-card">
        <van-skeleton :row="3" />
      </div>
      <div class="skeleton-card">
        <van-skeleton :row="2" />
      </div>
    </div>

    <!-- 加载失败（V2 P0-2）：错误态 + 重试/返回，不渲染空白 -->
    <div v-else-if="loadError && !order" class="state-card">
      <div class="state-ico">
        <van-icon name="warning-o" size="22" />
      </div>
      <b>工单加载失败</b>
      <span>{{ loadError }}</span>
      <div class="state-actions">
        <button type="button" class="cc-btn sec sm" @click="goBack">
          返回
        </button>
        <button type="button" class="cc-btn sm" @click="loadDetail">
          重新加载
        </button>
      </div>
    </div>

    <template v-else-if="order">
      <div v-if="loading" class="top-progress" />

      <div class="detail-content" :class="{ 'is-editing': isEditing }">
        <!-- 409 内联警示条：关闭弹层后仍常驻提示，直到保存成功或退出编辑 -->
        <div v-if="isEditing && conflictBanner" class="conflict-strip" role="alert">
          <van-icon name="warning-o" size="16" />
          <span class="conflict-strip-text">工单刚被他人更新，本次修改尚未保存，你的草稿已保留。</span>
          <button type="button" class="conflict-strip-btn" :disabled="saving || conflictHandling" @click="showConflictSheet = true">
            处理
          </button>
        </div>
        <!-- 主单已保存但图片未全部完成：可见的重试入口 -->
        <button
          v-if="!isEditing && hasPendingImageTasks"
          type="button"
          class="retry-banner"
          @click="retryFailedImageTasks"
        >
          <van-icon name="warning-o" size="16" />
          <span>工单信息已保存，{{ pendingTaskCount }} 张图片待重试（离开页面后需重新选择）</span>
          <b>重试</b>
        </button>

        <!-- 编辑态状态条 / 查看态票据头 -->
        <div v-if="isEditing" class="edit-head">
          <span class="eh-kicker"><van-icon :name="ocrCorrectionMode ? 'scan' : 'edit'" size="12" /> {{ ocrCorrectionMode ? 'OCR 修正' : '正在编辑' }}</span>
          <span class="eh-meta">
            {{ editForm.carModel || '未填写车型' }} · {{ getShopName(order.shopId) }} · {{ editForm.settlementMonth || '未选择结算月' }}
          </span>
        </div>
        <div v-else class="dt-ticket">
          <div class="dt-main">
            <div class="dt-row">
              <span class="plate big">{{ order.plateNumber || '未识别车牌' }}</span>
              <OrderStatusTag :status="order.status" />
              <span v-if="order.isAdjustment" class="cc-tag">调整单</span>
              <span v-if="order.isRework" class="cc-tag">返工</span>
            </div>
            <div class="dt-no">
              {{ order.orderNo }}
            </div>
            <div class="dt-meta">
              <span>{{ order.carModel || '未填写车型' }}</span>
              <span class="dot">·</span>
              <span>{{ getShopName(order.shopId) }}</span>
              <span class="dot">·</span>
              <span>{{ order.settlementMonth || '-' }}</span>
            </div>
            <button
              v-if="viewModeVehicle && viewModeVehicle.totalOrderCount > 0"
              type="button"
              class="cc-btn ghost xs dt-history"
              @click="goViewModeVehicleHistory"
            >
              历史 {{ viewModeVehicle.totalOrderCount }} 单
            </button>
          </div>
          <div class="dt-count">
            <span>合计</span>
            <b>{{ Number(order.totalPaintCount || 0) }}<small>幅</small></b>
            <em v-if="detailAmountText" style="font-style: normal; font-size: 12px; font-weight: 600; color: var(--color-primary, #1989fa); margin-top: 4px">{{ detailAmountText }}</em>
          </div>
        </div>

        <!-- 编辑态：工单核对卡（工单号 + 车牌号同卡首屏可改；OCR 填充收进卡片右上角） -->
        <div
          v-if="isEditing"
          class="on-card"
          :class="{ 'is-warn': !editOrderNoValidation.valid || Boolean(ocrOrderNoNotice) || Boolean(editPlateNumberError) }"
        >
          <div class="on-head">
            <span class="on-ico"><van-icon name="orders-o" size="15" /></span>
            <b class="on-title">工单核对</b>
            <button
              v-if="allowOcr"
              type="button"
              class="on-ocr-btn"
              :class="{ 'is-done': ocrFilledLabels.length > 0 || Boolean(ocrOrderNoNotice) }"
              :disabled="ocrLoading"
              @click="handleOcrRecognize"
            >
              <van-icon :name="ocrLoading ? 'loading' : 'scan'" size="14" />
              <span>{{ ocrLoading ? '识别中' : (ocrFilledLabels.length || ocrOrderNoNotice ? '重新识别' : 'OCR 填充') }}</span>
            </button>
          </div>
          <div v-if="ocrFilledLabels.length" class="on-ocr-result">
            <van-icon name="passed" size="13" />
            <span>已识别填入：{{ ocrFilledLabels.join('、') }}，请核对后保存</span>
          </div>

          <!-- 工单号 -->
          <div class="on-field-group">
            <div class="on-field-label">
              <span>工单号</span>
              <span v-if="!ocrOrderNoNotice && !editOrderNoErrorText" class="on-field-hint">
                O/0、I/1 易认错{{ editOrderNoRules.length ? ` · 规则 ${editOrderNoRules.map(r => `${r.length}位`).join('/ ')}` : '' }}
              </span>
            </div>
            <div class="on-field">
              <input
                v-model="editForm.orderNo"
                class="on-input"
                :class="{ 'is-invalid': Boolean(editOrderNoErrorText) }"
                placeholder="请输入工单号"
                inputmode="text"
                autocapitalize="characters"
                autocomplete="off"
                spellcheck="false"
                data-field="orderNo"
                @input="onEditOrderNoInput"
                @blur="onEditOrderNoBlur"
              >
              <button v-if="editForm.orderNo" type="button" class="on-clear" aria-label="清空工单号" @click="clearEditOrderNo">
                <van-icon name="clear" size="17" />
              </button>
            </div>
            <div v-if="orderNoCandidates.length" class="on-candidates">
              <span class="on-cand-label">候选修正</span>
              <button
                v-for="candidate in orderNoCandidates"
                :key="candidate"
                type="button"
                class="on-chip"
                @click="applyOrderNoCandidate(candidate)"
              >
                {{ candidate }}
              </button>
            </div>
            <div v-if="ocrOrderNoNotice" class="on-note warn">
              <van-icon name="warning-o" />
              <span>{{ ocrOrderNoNotice }}</span>
            </div>
            <div v-if="editOrderNoErrorText" class="on-note danger">
              <van-icon name="warning-o" />
              <span>{{ editOrderNoErrorText }}</span>
            </div>
          </div>

          <!-- 车牌号 -->
          <div class="on-field-group">
            <div class="on-field-label">
              <span>{{ editAllowVinSuffixPlate ? '车牌 / 车架尾号' : '车牌号' }}</span>
              <span class="on-field-hint">{{ editAllowVinSuffixPlate ? '完整车牌或车架尾号 6~8 位' : '7 位 · 新能源 8 位 · 临牌带「临」' }}</span>
            </div>
            <div class="on-field">
              <input
                v-model="editForm.plateNumber"
                class="on-input on-input--plate"
                :class="{ 'is-invalid': Boolean(editPlateNumberError) }"
                placeholder="请输入车牌号"
                inputmode="text"
                autocapitalize="characters"
                autocomplete="off"
                spellcheck="false"
                data-field="plate"
                @input="onEditPlateNumberInput(); editPlateNumberError = ''"
                @blur="onEditPlateNumberBlur"
              >
              <button v-if="editForm.plateNumber" type="button" class="on-clear" aria-label="清空车牌号" @click="clearEditPlate">
                <van-icon name="clear" size="17" />
              </button>
            </div>
            <div v-if="editPlateNumberError" class="on-note danger">
              <van-icon name="warning-o" />
              <span>{{ editPlateNumberError }}</span>
            </div>
            <div v-if="vehicleLookingUp" class="on-note info">
              <van-icon name="clock-o" />
              <span>正在匹配本店历史车辆…</span>
            </div>
            <div v-else-if="vehicleFound" class="cc-hint-strip vehicle-hit">
              <van-icon name="passed" class="cc-info-ico" />
              <span>已匹配历史车辆{{ vehicleMatchedFields.length ? `，已填充：${vehicleMatchedFields.join('、')}` : '' }}（累计 {{ vehicleFound.totalOrderCount }} 单 / {{ Number(vehicleFound.totalPaintCount).toFixed(1) }} 幅）</span>
              <button type="button" class="hit-link" @click="goVehicleHistory">
                查看
              </button>
            </div>
          </div>
        </div>

        <!-- 异常 / 返工原因 -->
        <div v-if="isAbnormalStatus(order.status)" class="reason-strip danger">
          <van-icon name="warning-o" />
          <span>异常原因：{{ order.abnormalRemark || '未填写' }}</span>
        </div>
        <div v-if="order.isRework && order.reworkRemark && !isEditing" class="reason-strip">
          <van-icon name="warning-o" />
          <span>返工原因：{{ order.reworkRemark }}</span>
        </div>

        <!-- 喷漆项目 · 查看 -->
        <template v-if="!isEditing">
          <div class="sec-head">
            <h2>喷漆项目<span class="cnt">{{ order.items?.length || 0 }}</span></h2>
            <div class="sec-head-side">
              <button
                v-if="stripImages.length && order.items?.length"
                type="button"
                class="part-check-btn"
                @click="openPartCheck"
              >
                <van-icon name="photograph" size="13" />
                对照照片核对
              </button>
              <span class="sec-hint">部位 {{ viewPartCount }}</span>
              <span v-if="detailAmountText" class="sec-sum sec-amount">{{ detailAmountText }}</span>
            </div>
          </div>
          <div v-if="order.items && order.items.length" class="cc-list-card item-list">
            <div v-for="item in order.items" :key="item.id" class="v-item">
              <div class="v-item-main">
                <span class="v-item-name">{{ item.category?.name || item.categoryName || item.categoryId }}</span>
                <span class="v-item-meta">
                  <span>数量 {{ item.quantity }}</span>
                  <span v-if="item.newPartQuantity" class="v-new-tag">新件 {{ item.newPartQuantity }}</span>
                  <span v-if="item.specialPaint?.name" class="sp">{{ viewSpecialPaintText(item) }}</span>
                </span>
              </div>
              <div class="v-item-right">
                <span class="v-item-count"><b>{{ Number(item.paintCount) }}</b><small>幅</small></span>
                <span v-if="itemAmountText(item)" class="v-item-amount">{{ itemAmountText(item) }}</span>
              </div>
            </div>
          </div>
          <AppEmpty v-else description="暂无喷漆项目" icon="notes-o" />
        </template>

        <!-- 喷漆项目 · 编辑 -->
        <template v-else-if="!ocrCorrectionMode">
          <div class="sec-head">
            <h2>
              喷漆项目<span class="cnt">{{ editForm.items.length }}</span>
              <span class="sec-sum">合计 {{ formatAutoPaintCount(editTotalPaintCount, editForm.items.some(i => i.specialPaintId)) }} 幅</span>
              <span v-if="detailAmountText" class="sec-sum sec-amount">{{ detailAmountText }}</span>
            </h2>
          </div>
          <div v-if="editForm.items.length" class="edit-items">
            <div
              v-for="(item, index) in editForm.items"
              :key="index"
              class="cc-card edit-item"
              :class="{ 'is-override': isPaintOverridden(item), 'is-new-part': item.newPartQuantity > 0, 'is-just-added': justAddedItemIndex === index }"
              :data-field="`item-${index}`"
            >
              <div class="ei-head">
                <span class="ei-idx">{{ index + 1 }}</span>
                <button type="button" class="ei-name" @click="openCategoryPicker(index)">
                  <span>{{ getEditItemName(index) }}</span>
                  <van-icon name="arrow-down" size="12" />
                </button>
                <span v-if="item.newPartQuantity > 0" class="ei-new-badge">新件 ×{{ item.newPartQuantity }}</span>
                <div class="ei-paint">
                  <van-stepper
                    v-if="isPaintOverridden(item)"
                    class="ei-paint-stepper"
                    :model-value="item.overridePaintCount"
                    min="-99"
                    max="99"
                    step="0.1"
                    :decimal-length="getPaintDecimalLength(paintFocusIndex, index, item.overridePaintCount)"
                    @focus="paintFocusIndex = index"
                    @blur="onPaintCountBlur(item)"
                    @update:model-value="(val: number) => { item.overridePaintCount = val }"
                  />
                  <button
                    v-else
                    type="button"
                    class="ei-paint-auto"
                    :class="{ 'is-special': Boolean(item.specialPaintId) }"
                    aria-label="手动修改幅数"
                    @click="item.overridePaintCount = Number(formatAutoPaintCount(getEditItemAutoPaintCount(item), Boolean(item.specialPaintId)))"
                  >
                    <b>{{ formatAutoPaintCount(getEditItemAutoPaintCount(item), Boolean(item.specialPaintId)) }}</b>
                    <small>幅</small>
                    <van-icon name="edit" size="11" />
                  </button>
                </div>
                <button type="button" class="ei-del" aria-label="删除该部位" @click="removeEditItem(index)">
                  <van-icon name="delete-o" size="17" />
                </button>
              </div>

              <div class="ei-params">
                <div class="ei-field">
                  <span class="ei-label">数量</span>
                  <van-stepper
                    v-model="item.quantity"
                    min="0"
                    max="99"
                    @change="onEditQuantityChange(index)"
                  />
                </div>
                <template v-if="editItemNewPartAddition(item) > 0">
                  <div v-if="item.newPartQuantity > 0" class="ei-field">
                    <span class="ei-label is-new">新件</span>
                    <van-stepper v-model="item.newPartQuantity" min="0" :max="item.quantity" />
                  </div>
                  <button
                    v-else-if="item.quantity > 0"
                    type="button"
                    class="ei-newchip"
                    @click="addEditItemNewPart(item)"
                  >
                    <van-icon name="plus" size="11" />
                    <span>新件</span>
                    <em>+{{ editItemNewPartAddition(item) }}</em>
                  </button>
                </template>
              </div>

              <div v-if="itemAmountText(item, true)" class="ei-amount">
                <span>产值</span>
                <b>{{ itemAmountText(item, true) }}</b>
              </div>

              <div v-if="showEditItemFoot(item)" class="ei-foot">
                <button
                  v-if="!editIgnoreSpecialPaint && specialPaints.length > 0 && item.quantity > 0"
                  type="button"
                  class="ei-special-chip"
                  :class="{ on: Boolean(item.specialPaintId) }"
                  @click="openSpecialPaintPicker(index)"
                >
                  <span class="chip-k">特殊车漆</span>
                  <b>{{ item.specialPaintId ? getSpecialPaintName(item.specialPaintId) : '未选' }}</b>
                  <van-icon name="arrow" size="11" />
                </button>
                <button
                  v-if="isPaintOverridden(item)"
                  type="button"
                  class="paint-clear"
                  @click="item.overridePaintCount = undefined"
                >
                  恢复自动（{{ formatAutoPaintCount(getEditItemAutoPaintCount(item), Boolean(item.specialPaintId)) }}）
                </button>
                <span v-else-if="editItemFormula(item)" class="ei-formula">{{ editItemFormula(item) }}</span>
              </div>
            </div>
          </div>
          <div v-else class="cc-card items-empty">
            还没有喷漆项目，点击下方「添加部位」开始。
          </div>
          <div class="add-item-row is-single">
            <button type="button" class="add-entry primary" :disabled="addPartWaiting" @click="openAddPart">
              <van-loading v-if="addPartWaiting" size="16" color="currentColor" />
              <van-icon v-else name="plus" size="16" />
              {{ addPartWaiting ? '部位加载中…' : '添加部位' }}
            </button>
          </div>
        </template>

        <!-- 照片预览与核对（位于喷漆项目下方） -->
        <template v-if="!isEditing">
          <div class="sec-head">
            <h2>工单照片<span class="cnt">{{ order.images?.length || 0 }}</span></h2>
            <span v-if="order.images?.length" class="sec-hint">点击图片放大 · 下方缩略图切换</span>
          </div>
          <AppPhotoStrip
            v-if="stripImages.length"
            ref="photoStripRef"
            :images="stripImages"
            :parts="checkParts"
            hero
          />
          <div v-else class="cc-card photo-empty">
            <AppEmpty description="暂无照片" hint="可在编辑工单时补充照片" icon="photo-o" />
          </div>
        </template>
        <template v-else-if="!ocrCorrectionMode">
          <div class="sec-head">
            <h2>工单照片<span class="cnt">{{ stripImages.length }}</span></h2>
            <span class="sec-hint">{{ stripImages.length ? '点击图片放大 · 缩略图切换 · × 移除' : '保存时可补充照片' }}</span>
          </div>
          <AppPhotoStrip
            ref="photoStripRef"
            :images="stripImages"
            :parts="editCheckParts"
            hero
            editable
            removable
            @add="handleAddImage"
            @remove="onStripRemove"
          />
          <div v-if="editPendingUploads.some(u => u.error)" class="cc-hint-strip err-hint">
            <van-icon name="warning-o" class="cc-info-ico" />
            <span>有图片上次上传失败，保存时会重新上传；已成功上传的图片不会重复上传。</span>
          </div>
        </template>

        <!-- 基本信息 · 查看（默认 4 项 + 展开全部 10 项） -->
        <template v-if="!isEditing">
          <div class="sec-head">
            <h2>基本信息</h2>
            <button type="button" class="more-btn-text" @click="showAllInfo = !showAllInfo">
              {{ showAllInfo ? '收起' : '展开全部 10 项' }}
              <van-icon :name="showAllInfo ? 'arrow-up' : 'arrow-down'" size="11" />
            </button>
          </div>
          <div class="cc-card info-card">
            <div class="info-grid">
              <div v-for="f in defaultInfo" :key="f.label" class="info-cell">
                <span class="info-label">{{ f.label }}</span>
                <span class="info-val">{{ f.value }}</span>
              </div>
              <template v-if="showAllInfo">
                <div v-for="f in moreInfo" :key="f.label" class="info-cell" :class="{ full: f.full }">
                  <span class="info-label">{{ f.label }}</span>
                  <span class="info-val">{{ f.value }}</span>
                </div>
              </template>
            </div>
          </div>
          <div class="cc-list-card">
            <button type="button" class="cc-list-row" @click="openLogSheet">
              <span class="cc-list-ico"><van-icon name="notes-o" size="18" /></span>
              <span>操作记录</span>
              <van-icon name="arrow" class="arrow" size="14" />
            </button>
          </div>
        </template>

        <!-- 基本信息 · 编辑（车辆 / 客户 / 工单三组折叠；车牌号与工单号同在首屏核对卡） -->
        <template v-else>
          <div class="edit-groups">
            <!-- 车辆信息 -->
            <div class="cc-card edit-group">
              <button type="button" class="eg-head" @click="editGroupOpen.vehicle = !editGroupOpen.vehicle">
                <span class="eg-ico"><van-icon name="logistics" size="15" /></span>
                <span class="eg-title">车辆信息</span>
                <span class="eg-sum">{{ editForm.carModel || '未填写车型' }}</span>
                <van-icon :name="editGroupOpen.vehicle ? 'arrow-up' : 'arrow-down'" size="12" />
              </button>
              <div v-show="editGroupOpen.vehicle" class="eg-body">
                <label class="ef">
                  <span class="ef-label">车型</span>
                  <input v-model="editForm.carModel" class="ef-input" placeholder="请输入车型">
                </label>
                <label class="ef">
                  <span class="ef-label">车架号</span>
                  <input
                    v-model="editForm.vin"
                    class="ef-input"
                    placeholder="请输入车架号(VIN)"
                    @input="ocrVinCorrectionMsg = ''"
                  >
                  <span v-if="ocrVinCorrectionMsg" class="ef-err">{{ ocrVinCorrectionMsg }}</span>
                </label>
                <label class="ef">
                  <span class="ef-label">品牌</span>
                  <input v-model="editForm.brand" class="ef-input" placeholder="请输入品牌">
                </label>
              </div>
            </div>

            <!-- 客户信息 -->
            <div class="cc-card edit-group">
              <button type="button" class="eg-head" @click="editGroupOpen.customer = !editGroupOpen.customer">
                <span class="eg-ico"><van-icon name="contact-o" size="15" /></span>
                <span class="eg-title">客户信息</span>
                <span class="eg-sum">{{ customerMasked ? '无查看权限' : (editForm.customerName || '未填写') }}</span>
                <van-icon :name="editGroupOpen.customer ? 'arrow-up' : 'arrow-down'" size="12" />
              </button>
              <div v-show="editGroupOpen.customer" class="eg-body">
                <template v-if="!customerMasked">
                  <label class="ef">
                    <span class="ef-label">客户名称</span>
                    <input v-model="editForm.customerName" class="ef-input" placeholder="请输入客户名称">
                  </label>
                  <label class="ef">
                    <span class="ef-label">联系电话</span>
                    <input
                      v-model="editForm.phone"
                      class="ef-input"
                      type="tel"
                      placeholder="请输入电话"
                      data-field="phone"
                      @input="editPhoneError = ''"
                    >
                    <span v-if="editPhoneError" class="ef-err">{{ editPhoneError }}</span>
                  </label>
                </template>
                <p v-else class="ef-masked">
                  无查看客户信息权限，客户字段不可编辑
                </p>
              </div>
            </div>

            <!-- 工单信息 -->
            <div class="cc-card edit-group">
              <button type="button" class="eg-head" @click="editGroupOpen.order = !editGroupOpen.order">
                <span class="eg-ico"><van-icon name="records-o" size="15" /></span>
                <span class="eg-title">工单信息</span>
                <span class="eg-sum">{{ editForm.settlementMonth || editForm.orderDate || '未填写' }}</span>
                <van-icon :name="editGroupOpen.order ? 'arrow-up' : 'arrow-down'" size="12" />
              </button>
              <div v-show="editGroupOpen.order" class="eg-body">
                <button type="button" class="ef ef-btn" @click="showEditDatePicker = true">
                  <span class="ef-label">工单日期</span>
                  <span class="ef-val" :class="{ ph: !editForm.orderDate }">{{ editForm.orderDate || '请选择日期' }}</span>
                  <van-icon name="arrow" size="12" />
                </button>
                <button type="button" class="ef ef-btn" @click="showEditSettlementMonthPicker = true">
                  <span class="ef-label">结算月份</span>
                  <span class="ef-val" :class="{ ph: !editForm.settlementMonth }">{{ editForm.settlementMonth || '请选择月份' }}</span>
                  <van-icon name="arrow" size="12" />
                </button>
                <label class="ef ef-textarea">
                  <span class="ef-label">备注</span>
                  <textarea v-model="editForm.remark" class="ef-input" rows="2" placeholder="请输入备注" />
                </label>
              </div>
            </div>
          </div>
        </template>
      </div>

      <!-- 底部操作条：合计 + 编辑 + 主操作 + ⋯；编辑态：合计 + 取消 + 保存修改 -->
      <AppActionBar :total="isEditing ? formatAutoPaintCount(editTotalPaintCount, editForm.items.some(i => i.specialPaintId)) : Number(order.totalPaintCount || 0)">
        <template v-if="isEditing">
          <button type="button" class="cc-btn sec" :disabled="saving" @click="cancelEdit">
            取消
          </button>
          <button
            type="button"
            class="cc-btn grow"
            :class="{ disabled: saving || editLoading, dirty: isDirty && !saving && !editLoading }"
            :disabled="saving || editLoading"
            @click="saveEdit"
          >
            {{ saving ? '保存中…' : (editLoading ? '加载中…' : '保存修改') }}
          </button>
        </template>
        <template v-else>
          <button v-if="isUnauditedStatus(order.status) && allowEdit && !readOnly" type="button" class="cc-btn sec" @click="enterEdit">
            编辑
          </button>
          <button v-if="primaryAction" type="button" class="cc-btn grow" @click="primaryAction.run">
            {{ primaryAction.text }}
          </button>
          <button v-if="order.status === 'SETTLED' && allowUnsettle && !readOnly" type="button" class="cc-btn sec" @click="handleUnsettle">
            取消结算
          </button>
          <button v-if="isAbnormalStatus(order.status) && allowAbnormal && !readOnly" type="button" class="cc-btn sec danger-text" @click="openAbnormalPopup">
            取消异常
          </button>
          <button
            v-if="moreActions.length"
            type="button"
            class="cc-icon-btn bordered"
            aria-label="更多操作"
            @click="showMoreActions = true"
          >
            <van-icon name="ellipsis" size="20" />
          </button>
        </template>
      </AppActionBar>

      <!-- 更多操作面板 -->
      <AppSheet v-model:show="showMoreActions" title="更多操作">
        <div class="cc-list-card more-card">
          <button
            v-for="a in moreActions"
            :key="a.name"
            type="button"
            class="cc-list-row more-row"
            :class="{ danger: a.danger, warn: a.warn }"
            @click="onMoreSelect(a)"
          >
            <span class="cc-list-ico"><van-icon :name="a.icon" size="18" /></span>
            <span>{{ a.name }}</span>
            <van-icon name="arrow" class="arrow" size="14" />
          </button>
        </div>
      </AppSheet>

      <!-- 返工标记弹层（从阅读流移出，避免误触） -->
      <AppSheet v-model:show="showReworkSheet" title="返工标记">
        <div class="rework-sheet">
          <div class="rw-row">
            <span>是否返工</span>
            <van-switch v-model="reworkDraft" size="24" />
          </div>
          <label v-if="reworkDraft" class="ef ef-textarea">
            <span class="ef-label">返工原因（选填）</span>
            <textarea v-model="reworkRemarkInput" class="ef-input" rows="3" placeholder="请输入返工原因" />
          </label>
          <div v-else class="cc-hint-strip">
            <van-icon name="info-o" class="cc-info-ico" />
            <span>关闭后该工单不再标记为返工，返工不计入总幅数。</span>
          </div>
        </div>
        <template #footer>
          <button type="button" class="cc-btn sec" @click="showReworkSheet = false">
            取消
          </button>
          <button type="button" class="cc-btn" :disabled="reworkSaving" @click="confirmRework">
            {{ reworkSaving ? '保存中…' : '保存' }}
          </button>
        </template>
      </AppSheet>

      <!-- 操作记录弹层 -->
      <AppSheet v-model:show="showLogSheet" title="操作记录">
        <div v-if="logsLoading" class="log-loading">
          <van-loading size="20">
            加载中...
          </van-loading>
        </div>
        <div v-else-if="orderLogs.length" class="log-list">
          <div v-for="log in orderLogs" :key="log.id" class="log-row">
            <span class="log-action" :class="{ danger: log.action === 'DELETE' || log.action === 'VOID' }">
              {{ logActionLabel(log.action) }}
            </span>
            <span class="log-text">
              <span v-if="log.orderNo && order && log.orderNo !== order.orderNo" class="log-src-tag">原单 {{ log.orderNo }}</span>
              <template v-if="log.detail && log.detail !== logActionLabel(log.action)">{{ log.detail }} · </template>
              <template v-if="log.username">{{ log.username }}</template>
            </span>
            <span class="log-time">{{ formatLogTime(log.createdAt) }}</span>
          </div>
        </div>
        <AppEmpty v-else description="暂无操作记录" icon="notes-o" />
      </AppSheet>

      <!-- 异常标注弹层 -->
      <AppSheet v-model:show="showAbnormalPopup" :title="abnormalFlag ? '标记异常' : '取消异常'">
        <div v-if="abnormalFlag" class="cc-hint-strip ab-hint">
          <van-icon name="warning-o" class="cc-info-ico" />
          <span>标记异常后该工单将无法结算，需处理后再取消异常。</span>
        </div>
        <label class="ef ef-textarea">
          <span class="ef-label">异常原因</span>
          <textarea
            v-model="abnormalRemarkInput"
            class="ef-input"
            rows="3"
            :placeholder="abnormalFlag ? '请输入异常原因' : '备注（选填）'"
          />
        </label>
        <template #footer>
          <button type="button" class="cc-btn sec" @click="showAbnormalPopup = false">
            取消
          </button>
          <button type="button" class="cc-btn" @click="confirmAbnormal">
            {{ abnormalFlag ? '确认标记' : '确认取消异常' }}
          </button>
        </template>
      </AppSheet>

      <!-- 多图片选择弹层（OCR 选择识别图片） -->
      <AppSheet v-model:show="showImagePicker" title="选择要识别的图片">
        <div class="picker-grid">
          <button
            v-for="(img, index) in editImages"
            :key="`saved-${img.id}`"
            type="button"
            class="picker-item"
            @click="onPickImage(img.url)"
          >
            <img :src="resolveImageUrl(img.thumbnailUrl || img.url)" :alt="`图 ${index + 1}`">
            <span class="picker-index">{{ index + 1 }}</span>
          </button>
          <button
            v-for="(item, index) in editPendingUploads"
            :key="item.key"
            type="button"
            class="picker-item"
            @click="onPickPendingImage(index)"
          >
            <img :src="item.previewUrl" :alt="`图 ${editImages.length + index + 1}`">
            <span class="picker-index">{{ editImages.length + index + 1 }}</span>
          </button>
        </div>
      </AppSheet>

      <!-- 分类选择器（单选：修改已有部位类别；换部位不清空覆盖幅数，沿用原行为） -->
      <PopupPicker
        v-model:show="showCategoryPicker"
        :columns="categoryColumns"
        title="选择部位"
        @confirm="onCategoryConfirm"
      />

      <!-- 添加部位：统一弹层（默认列表挑选，有照片时可内切对照照片） -->
      <AddPartPicker
        v-model:show="showAddPartPicker"
        :standards="editStandards"
        :selected-ids="editSelectedCategoryIds"
        :car-model="editForm.carModel"
        :images="pickerImages"
        :frequencies="partFrequencies"
        @confirm="onCategoryMultiConfirm"
      />

      <!-- 409 并发修改冲突处理弹层（草稿全程保留） -->
      <AppSheet v-model:show="showConflictSheet" title="工单刚被他人修改" :close-on-click-overlay="!(saving || conflictHandling)">
        <div class="conflict-sheet-body">
          <p class="conflict-desc">
            同事于 <b class="conflict-clock">{{ conflictProbeTime || '刚刚' }}</b> 保存了这个工单，系统已拦下本次保存，避免互相覆盖。
          </p>
          <div class="conflict-draft-box">
            你当前的表单修改与待处理图片均已保留，关闭此窗口也不会丢失。
          </div>
          <div class="conflict-actions">
            <button type="button" class="cc-btn conflict-primary" :disabled="conflictHandling || saving" @click="loadLatestForConflict">
              {{ conflictHandling ? '处理中…' : '查看并加载最新版本（推荐）' }}
            </button>
            <button type="button" class="conflict-cover-btn" :disabled="conflictHandling || saving" @click="overwriteWithMyChanges">
              保留我的修改并覆盖
            </button>
            <button type="button" class="conflict-keep-btn" :disabled="conflictHandling || saving" @click="showConflictSheet = false">
              暂不处理，继续编辑草稿
            </button>
          </div>
        </div>
      </AppSheet>

      <!-- 特殊车漆选择器（编辑模式） -->
      <PopupPicker
        v-model:show="showSpecialPaintPicker"
        :columns="specialPaintOptions"
        title="特殊车漆"
        @confirm="onSpecialPaintConfirm"
      />

      <!-- 编辑日期选择器 -->
      <van-popup v-model:show="showEditDatePicker" position="bottom" round>
        <van-date-picker
          v-model="editDatePickerValues"
          title="选择工单日期"
          :min-date="tenureMinDate"
          :max-date="new Date()"
          @confirm="onEditDateConfirm"
          @cancel="showEditDatePicker = false"
        />
      </van-popup>

      <!-- 编辑结算月份选择器 -->
      <van-popup v-model:show="showEditSettlementMonthPicker" position="bottom" round>
        <van-date-picker
          v-model="editSettlementMonthPickerValue"
          title="选择结算月份"
          :columns-type="['year', 'month']"
          :min-date="tenureMinDate"
          :max-date="new Date()"
          @confirm="onEditSettlementMonthConfirm"
          @cancel="showEditSettlementMonthPicker = false"
        />
      </van-popup>
    </template>
  </div>
</template>

<route lang="json5">
{
  name: 'WorkOrderDetail'
}
</route>

<style lang="less" scoped>
.detail-page {
  min-height: 100vh;
  background: var(--color-bg);
  padding-bottom: calc(92px + env(safe-area-inset-bottom));
}

.top-progress {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  height: 2px;
  z-index: 60;
  background: var(--signal-action);
  animation: cc-progress 1.1s linear infinite;
}

@keyframes cc-progress {
  0% {
    transform: translateX(-60%);
  }

  100% {
    transform: translateX(60%);
  }
}

.loading-wrap {
  padding: 12px 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.skeleton-card {
  background: var(--color-surface);
  border-radius: 16px;
  padding: 16px;
  box-shadow: var(--shadow-card);
}

/* 错误态 */
.state-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  margin: 40px 16px;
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
}

.state-actions {
  display: flex;
  gap: 10px;
  margin-top: 8px;
}

.detail-content {
  padding: 12px 16px 0;
}

/* 待重试图片入口 */
.retry-banner {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 48px;
  margin-bottom: 12px;
  padding: 10px 12px;
  border: 1px solid var(--signal-pending-border);
  border-radius: 12px;
  background: var(--signal-pending-bg);
  color: var(--signal-pending-text);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.4;
  text-align: left;
  cursor: pointer;

  span {
    flex: 1;
    min-width: 0;
  }

  b {
    flex: none;
    color: var(--signal-action-press);
    font-size: 13px;
  }
}

/* 编辑态摘要头 */
/* 编辑态：顶部状态条（单行，替代原摘要卡片） */
.edit-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: 12px;
}

.eh-kicker {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 8px;
  border-radius: 999px;
  background: var(--signal-action-bg);
  color: var(--signal-action-press);
  font-size: 11.5px;
  font-weight: 700;
  line-height: 1;
  white-space: nowrap;
}

.eh-meta {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  color: var(--text-secondary);
}

/* 编辑态：工单核对卡 */
.on-card {
  margin-top: 6px;
  padding: 10px 12px;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: 16px;
  box-shadow: var(--shadow-card);

  &.is-warn {
    border-color: var(--signal-pending-border);
  }
}

.on-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.on-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 14px;
  font-weight: 700;
  line-height: 1.3;
  color: var(--text-primary);
}

.on-ico {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: 9px;
  background: var(--signal-action-bg);
  color: var(--signal-action-press);
}

/* OCR 填充入口：原独立面板收进核对卡右上角 */
.on-ocr-btn {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--signal-action-border);
  border-radius: 99px;
  background: var(--signal-action-bg);
  color: var(--signal-action-press);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;

  &:active {
    border-color: var(--signal-action);
    background: var(--signal-action);
    color: var(--text-invert);
  }

  &.is-done {
    border-color: var(--color-border-strong);
    background: var(--color-surface);
    color: var(--text-regular);
  }

  &:disabled {
    opacity: 0.6;
  }
}

.on-ocr-result {
  display: flex;
  align-items: flex-start;
  gap: 5px;
  margin-top: 8px;
  padding: 7px 9px;
  border-radius: 9px;
  background: var(--signal-done-bg);
  color: var(--signal-done-text);
  font-size: 12px;
  line-height: 1.4;

  .van-icon {
    flex: none;
    margin-top: 1px;
  }
}

.on-field-group {
  margin-top: 8px;
}

.on-field-label {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 5px;
  font-size: 12px;
  line-height: 1.3;
  color: var(--text-secondary);

  > span:first-child {
    flex: none;
    font-weight: 600;
    color: var(--text-regular);
  }
}

.on-field-hint {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: right;
  font-size: 11px;
  color: var(--text-tertiary);
}

.on-field {
  position: relative;
}

.on-input {
  width: 100%;
  height: 44px;
  padding: 0 40px 0 12px;
  border: 1px solid var(--color-border-strong);
  border-radius: 11px;
  background: var(--color-surface-alt);
  color: var(--text-primary);
  font-family: var(--font-number);
  /* 21 位长工单号需在 320~390 宽度下完整显示，字号随屏宽收敛，避免被右侧清空按钮裁切 */
  font-size: clamp(13px, 4.3vw, 18px);
  font-weight: 700;
  letter-spacing: 0.02em;
  outline: none;
  box-sizing: border-box;
  transition:
    border-color 0.15s ease-out,
    box-shadow 0.15s ease-out,
    background-color 0.15s ease-out;

  &::placeholder {
    color: var(--text-tertiary);
    font-family: var(--font-sans);
    font-size: 14px;
    font-weight: 400;
    letter-spacing: 0;
  }

  &:focus {
    border-color: var(--signal-action);
    background: var(--color-surface);
    box-shadow: 0 0 0 3px rgba(21, 94, 239, 0.12);
  }

  &.is-invalid {
    border-color: var(--signal-pending);
    box-shadow: 0 0 0 3px rgba(234, 88, 12, 0.1);
  }
}

.on-input--plate {
  font-size: 20px;
  letter-spacing: 0.04em;
}

.on-clear {
  position: absolute;
  top: 50%;
  right: 5px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--text-tertiary);
  transform: translateY(-50%);
  cursor: pointer;

  &:active {
    color: var(--text-secondary);
  }
}

.on-candidates {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: 10px;
}

.on-cand-label {
  font-size: 11.5px;
  color: var(--text-secondary);
}

.on-chip {
  display: inline-flex;
  align-items: center;
  height: 28px;
  padding: 0 9px;
  border: 1px solid var(--signal-action-border);
  border-radius: 8px;
  background: var(--signal-action-bg);
  color: var(--signal-action-press);
  font-family: var(--font-number);
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.02em;
  cursor: pointer;

  &:active {
    border-color: var(--signal-action);
    background: var(--signal-action);
    color: #fff;
  }
}

.on-note {
  display: flex;
  align-items: flex-start;
  gap: 5px;
  margin-top: 8px;
  padding: 7px 9px;
  border-radius: 9px;
  font-size: 12px;
  line-height: 1.45;

  .van-icon {
    flex: none;
    margin-top: 1px;
    font-size: 14px;
  }

  &.warn {
    background: var(--signal-pending-bg);
    color: var(--signal-pending-text);
  }

  &.danger {
    background: var(--signal-danger-bg);
    color: var(--signal-danger-text);
  }

  &.info {
    background: var(--neutral-100);
    color: var(--text-secondary);
  }
}

/* 票据头 */
.dt-ticket {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 14px;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: 18px;
  box-shadow: var(--shadow-card);
}

.dt-main {
  flex: 1;
  min-width: 0;
}

.dt-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;

  .plate.big {
    height: 32px;
    padding: 0 10px;
    font-size: 20px;
    border-radius: 9px;
  }
}

.dt-no {
  margin-top: 8px;
  font-family: var(--font-number);
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.3px;
  color: var(--text-regular);
  word-break: break-all;
}

.dt-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  margin-top: 4px;
  font-size: 12px;
  color: var(--text-secondary);

  .dot {
    color: var(--text-tertiary);
  }
}

.dt-history {
  margin-top: 8px;
}

.dt-count {
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  line-height: 1.1;

  > span {
    font-size: 12px;
    color: var(--text-secondary);
  }

  b {
    font-family: var(--font-number);
    font-size: 30px;
    font-weight: 700;
    letter-spacing: -0.5px;
    font-variant-numeric: tabular-nums;
    color: var(--text-primary);
    white-space: nowrap;
  }

  small {
    margin-left: 2px;
    font-family: var(--font-sans);
    font-size: 12px;
    font-weight: 500;
    color: var(--text-secondary);
  }
}

/* 异常 / 返工原因 */
.reason-strip {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin-top: 10px;
  padding: 9px 11px;
  border-radius: 10px;
  background: var(--signal-pending-bg);
  color: var(--signal-pending-text);
  font-size: 12.5px;
  line-height: 1.5;

  &.danger {
    background: var(--signal-danger-bg);
    color: var(--signal-danger-text);
  }
}

/* 区块标题 */
.detail-content.is-editing {
  padding-top: 6px;

  .sec-head {
    margin: 12px 0 8px;
  }
}

.sec-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin: 20px 0 8px;

  h2 {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0;
    font-size: 16px;
    font-weight: 700;
    line-height: 1.3;
    color: var(--text-primary);
  }

  .cnt {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 18px;
    height: 18px;
    padding: 0 5px;
    border-radius: 999px;
    background: var(--neutral-200);
    color: var(--text-secondary);
    font-family: var(--font-number);
    font-size: 11px;
    font-weight: 700;
  }

  .sec-hint {
    font-size: 12px;
    color: var(--text-secondary);
  }
}

/* 编辑态项目标题行：合计跟在标题后，右侧「＋ 添加」常驻 */
.sec-sum {
  margin-left: 2px;
  font-size: 12px;
  font-weight: 500;
  color: var(--text-secondary);
  white-space: nowrap;
}

/* 喷漆部位区域的产值合计（仅超管且门店开启显示产值时出现） */
.sec-amount {
  color: var(--color-primary, #1989fa);
  font-family: var(--font-number);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.more-btn-text {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  min-height: 44px;
  padding: 0 0 0 8px;
  border: 0;
  background: transparent;
  color: var(--signal-action-press);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}

.sec-head-side {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.part-check-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 30px;
  padding: 4px 10px;
  border: 1px solid var(--signal-action-border);
  border-radius: 999px;
  background: var(--signal-action-bg);
  color: var(--signal-action);
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.photo-empty {
  padding: 0;

  :deep(.cc-empty) {
    padding: 20px 16px;
  }
}

/* 查看态项目行 */
.item-list {
  margin-top: 0;
}

.v-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--neutral-100);

  &:last-child {
    border-bottom: 0;
  }
}

.v-item-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.v-item-name {
  font-size: 14.5px;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.35;
  word-break: break-all;
}

.v-item-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 10px;
  font-size: 12px;
  color: var(--text-secondary);

  .sp {
    padding: 1px 6px;
    border-radius: 5px;
    background: var(--tag-neutral-bg);
    color: var(--tag-neutral-text);
    font-weight: 500;
  }

  .v-new-tag {
    padding: 1px 6px;
    border-radius: 5px;
    background: var(--signal-pending);
    color: var(--text-invert);
    font-weight: 700;
  }
}

.v-item-right {
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 2px;
  white-space: nowrap;
}

.v-item-count {
  flex: none;
  white-space: nowrap;

  b {
    font-family: var(--font-number);
    font-size: 18px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    color: var(--text-primary);
  }

  small {
    margin-left: 2px;
    font-size: 12px;
    color: var(--text-secondary);
  }
}

.v-item-amount {
  font-family: var(--font-number);
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--color-primary, #1989fa);
}

/* 编辑态项目卡：部位 + 幅数结果在头部，数量/新件参数行，特殊漆/算式在脚部 */
.edit-items {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.cc-btn.dirty {
  position: relative;

  &::after {
    content: '';
    position: absolute;
    top: 8px;
    right: 12px;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--signal-pending);
  }
}

.edit-item {
  padding: 10px 12px 11px;

  &.is-override {
    border-color: var(--signal-action-border);
  }
  &.is-new-part {
    border-color: var(--signal-pending-border);
  }
  /* 刚添加的部位：短暂蓝色描边脉冲，帮用户定位新增行 */
  &.is-just-added {
    border-color: var(--signal-action);
    animation: edit-item-flash 1.6s ease-out;
  }
}

@keyframes edit-item-flash {
  0% {
    box-shadow: 0 0 0 4px rgba(21, 94, 239, 0.26);
  }
  100% {
    box-shadow: 0 0 0 0 rgba(21, 94, 239, 0);
  }
}

.ei-new-badge {
  flex: none;
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 7px;
  border-radius: 7px;
  background: var(--signal-pending);
  color: var(--text-invert);
  font-size: 11px;
  font-weight: 700;
  line-height: 1;
  white-space: nowrap;
}

.ei-head {
  display: flex;
  align-items: center;
  gap: 6px;
}

/* 编辑态单个部位产值 */
.ei-amount {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px dashed var(--neutral-100);
  font-size: 12px;
  color: var(--text-secondary);

  b {
    font-family: var(--font-number);
    font-size: 13px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    color: var(--color-primary, #1989fa);
  }
}

.ei-idx {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 6px;
  background: var(--neutral-100);
  color: var(--text-secondary);
  font-family: var(--font-number);
  font-size: 11.5px;
  font-weight: 700;
}

.ei-name {
  flex: 1;
  min-width: 0;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 38px;
  padding: 0 2px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--text-primary);
  font-family: inherit;
  font-size: 15px;
  font-weight: 700;
  text-align: left;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;

  span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .van-icon {
    color: var(--text-tertiary);
    flex: none;
  }

  &:active {
    background: var(--neutral-100);
  }
}

.ei-paint {
  flex: none;
  display: flex;
  align-items: center;
}

/* 幅数结果胶囊：点数字进入手改 */
.ei-paint-auto {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 2px;
  height: 34px;
  padding: 0 9px;
  border: 1px dashed var(--color-border-strong);
  border-radius: 9px;
  background: var(--color-surface-alt);
  color: var(--text-primary);
  font-family: var(--font-number);
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;

  b {
    font-size: 17px;
    font-weight: 700;
    line-height: 1;
  }

  small {
    font-size: 12px;
    color: var(--text-secondary);
  }

  .van-icon {
    margin-left: 2px;
    color: var(--text-tertiary);
  }

  &.is-special {
    border-style: solid;
    border-color: var(--signal-action-border);
    background: var(--signal-action-bg);

    b {
      color: var(--signal-action-press);
    }

    .van-icon {
      color: var(--signal-action);
    }
  }

  &:active {
    background: var(--neutral-100);
  }
}

.ei-paint-stepper {
  --van-stepper-background: var(--neutral-100);
  --van-stepper-input-background: transparent;
  --van-stepper-input-width: 26px;
  --van-stepper-input-height: 34px;
  --van-stepper-input-font-size: 15px;
  --van-stepper-border-radius: 9px;
  --van-stepper-button-icon-size: 12px;
  --van-stepper-button-icon-color: var(--text-regular);
  --van-stepper-input-text-color: var(--text-primary);
  border: 1px solid var(--signal-action-border);
  border-radius: 9px;
  height: 36px;
  overflow: hidden;
}

.ei-paint-stepper :deep(.van-stepper__minus),
.ei-paint-stepper :deep(.van-stepper__plus) {
  width: 28px;
  height: 34px;
}

.ei-paint-stepper :deep(.van-stepper__input) {
  height: 34px;
  font-family: var(--font-number);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.ei-del {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 36px;
  margin-right: -4px;
  padding: 0;
  border: 0;
  border-radius: 9px;
  background: transparent;
  color: var(--text-tertiary);
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;

  &:active {
    background: var(--signal-danger-bg);
    color: var(--signal-danger);
  }
}

/* 参数行：数量 / 新件（标签内联，节省一行高度） */
.ei-params {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 6px;
}

.ei-field {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.ei-label {
  flex: none;
  font-size: 12px;
  line-height: 1;
  color: var(--text-secondary);

  &.is-new {
    display: inline-flex;
    align-items: center;
    height: 24px;
    padding: 0 6px;
    border-radius: 7px;
    background: var(--signal-pending);
    color: var(--text-invert);
    font-size: 11.5px;
    font-weight: 700;
  }
}

/* 新件默认收起：橙色虚线胶囊「＋ 新件 +0.1」，点一下记为 1 件再展开步进器 */
.ei-newchip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 40px;
  padding: 0 11px;
  border: 1px dashed var(--signal-pending);
  border-radius: 10px;
  background: var(--signal-pending-bg);
  color: var(--signal-pending-text);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 700;
  line-height: 1;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;

  .van-icon {
    color: var(--signal-pending-text);
  }

  em {
    font-style: normal;
    font-family: var(--font-number);
    font-weight: 700;
    color: var(--signal-pending-text);
  }

  &:active {
    background: color-mix(in srgb, var(--signal-pending) 18%, var(--signal-pending-bg));
  }
}

.ei-field :deep(.van-stepper) {
  --van-stepper-background: var(--neutral-100);
  --van-stepper-input-background: transparent;
  --van-stepper-input-width: 24px;
  --van-stepper-input-height: 38px;
  --van-stepper-input-font-size: 15px;
  --van-stepper-border-radius: 10px;
  --van-stepper-button-icon-size: 13px;
  --van-stepper-button-icon-color: var(--text-regular);
  --van-stepper-input-text-color: var(--text-primary);
  border: 1px solid var(--color-border);
  border-radius: 10px;
  height: 40px;
  overflow: hidden;
}

.ei-field :deep(.van-stepper__minus),
.ei-field :deep(.van-stepper__plus) {
  width: 34px;
  height: 38px;
}

.ei-field :deep(.van-stepper__input) {
  height: 38px;
  font-family: var(--font-number);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

/* 脚部：特殊车漆胶囊 + 算式 / 恢复自动 */
.ei-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 8px;
}

.ei-special-chip {
  flex: 0 1 auto;
  min-width: 0;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: var(--neutral-100);
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;

  .chip-k {
    flex: none;
  }

  b {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 600;
    color: var(--text-tertiary);
  }

  .van-icon {
    flex: none;
    color: var(--text-tertiary);
  }

  &.on {
    border-color: var(--signal-action-border);
    background: var(--signal-action-bg);
    color: var(--signal-action-press);

    b,
    .van-icon {
      color: var(--signal-action-press);
    }
  }
}

.paint-clear {
  flex: none;
  padding: 4px 2px;
  border: 0;
  background: transparent;
  color: var(--signal-action-press);
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
}

.ei-formula {
  margin-left: auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--font-number);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  color: var(--text-tertiary);
}

.items-empty {
  padding: 18px 14px;
  font-size: 13px;
  color: var(--text-secondary);
  text-align: center;
}

.add-item-row {
  display: grid;
  grid-template-columns: 1.08fr 1fr;
  gap: 8px;
  margin-top: 8px;

  &.is-single {
    grid-template-columns: 1fr;

    .add-entry.primary {
      border-color: var(--signal-action);
      background: var(--signal-action);
      color: var(--text-invert);
      height: 48px;

      .van-icon {
        color: var(--text-invert);
      }

      &:active {
        background: var(--signal-action-press);
      }
    }
  }

  .add-entry {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    height: 46px;
    min-width: 0;
    padding: 0 10px;
    border: 1px solid var(--color-border);
    border-radius: 12px;
    background: var(--color-surface);
    color: var(--text-regular);
    font-family: inherit;
    font-size: 14px;
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;

    .van-icon {
      flex: none;
      color: var(--text-secondary);
    }

    &:active {
      background: var(--neutral-100);
    }

    &:disabled {
      cursor: default;
      opacity: 0.85;
    }

    &.primary {
      border-color: var(--signal-action-border);
      background: var(--signal-action-bg);
      color: var(--signal-action-press);

      .van-icon {
        color: var(--signal-action);
      }

      &:active {
        border-color: var(--signal-action);
        background: var(--signal-action);
        color: var(--text-invert);

        .van-icon {
          color: var(--text-invert);
        }
      }
    }
  }
}

.err-hint {
  margin-top: 8px;
}

/* 查看态基本信息 */
.info-card {
  padding: 14px;
}

.info-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px 12px;
}

.info-cell {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;

  &.full {
    grid-column: 1 / -1;
  }
}

.info-label {
  font-size: 12px;
  color: var(--text-secondary);
}

.info-val {
  font-size: 14px;
  font-weight: 500;
  color: var(--text-primary);
  line-height: 1.45;
  word-break: break-all;
}

/* 编辑态：基础信息三组折叠 */
.edit-groups {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 16px;
}

.edit-group {
  padding: 0 14px;
}

.eg-head {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 50px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--text-primary);
  font-family: inherit;
  text-align: left;
  cursor: pointer;
}

.eg-ico {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: 9px;
  background: var(--neutral-100);
  color: var(--text-secondary);
}

.eg-title {
  font-size: 14.5px;
  font-weight: 700;
  flex: none;
}

.eg-sum {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: right;
  font-size: 12px;
  color: var(--text-secondary);
}

.eg-head .van-icon {
  color: var(--text-tertiary);
  flex: none;
}

.eg-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding-bottom: 14px;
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
  line-height: 1.2;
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
  line-height: 1.4;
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

.ef-err {
  font-size: 12px;
  color: var(--signal-danger-text);
  line-height: 1.4;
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
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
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

.ef-textarea .ef-input {
  height: auto;
  padding: 10px 12px;
  resize: none;
  line-height: 1.5;
}

.ef-masked {
  margin: 0;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--neutral-100);
  font-size: 12px;
  color: var(--text-secondary);
}

.vehicle-hit {
  align-items: center;
  margin-top: 8px;

  span {
    flex: 1;
    min-width: 0;
  }
}

.hit-link {
  flex: none;
  height: 32px;
  padding: 0 8px;
  border: 0;
  background: transparent;
  color: var(--signal-action-press);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}

/* 更多操作面板 */
.more-card {
  margin-top: 0;
}

.more-row {
  &.warn .cc-list-ico {
    color: var(--signal-pending-text);
    background: var(--signal-pending-bg);
  }

  &.danger {
    color: var(--signal-danger-text);

    .cc-list-ico {
      color: var(--signal-danger-text);
      background: var(--signal-danger-bg);
    }
  }
}

/* 返工弹层 */
.rework-sheet {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.rw-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 52px;
  padding: 0 2px;
  border-bottom: 1px solid var(--neutral-100);
  font-size: 14.5px;
  font-weight: 500;
  color: var(--text-primary);
}

/* 操作记录 */
.log-loading {
  padding: 28px 0;
  text-align: center;
}

.log-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 11px 0;
  border-bottom: 1px solid var(--neutral-100);

  &:last-child {
    border-bottom: 0;
  }
}

.conflict-strip {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
  padding: 10px 12px;
  border: 1px solid var(--signal-pending-border);
  border-radius: 12px;
  background: var(--signal-pending-bg);
  color: var(--signal-pending-text);
  font-size: 12.5px;
  line-height: 1.5;

  > .van-icon {
    flex: none;
  }

  .conflict-strip-text {
    flex: 1;
    min-width: 0;
  }

  .conflict-strip-btn {
    flex: none;
    height: 36px;
    padding: 0 12px;
    border: 1px solid var(--signal-pending-border);
    border-radius: 9px;
    background: var(--color-surface);
    color: var(--signal-pending-text);
    font-family: inherit;
    font-size: 12.5px;
    font-weight: 700;

    &:active {
      background: var(--signal-pending-bg);
    }
  }
}

.conflict-sheet-body {
  padding-bottom: 6px;

  .conflict-desc {
    margin: 0 0 12px;
    font-size: 13.5px;
    color: var(--text-regular);
    line-height: 1.7;

    b {
      color: var(--text-primary);
      font-family: var(--font-number);
    }
  }

  .conflict-draft-box {
    padding: 10px 12px;
    border: 1px solid var(--signal-pending-border);
    border-radius: 12px;
    background: var(--signal-pending-bg);
    color: var(--signal-pending-text);
    font-size: 12.5px;
    line-height: 1.6;
  }

  .conflict-actions {
    display: flex;
    flex-direction: column;
    gap: 10px;
    margin-top: 16px;
  }

  .conflict-primary {
    width: 100%;
    height: 50px;
    font-size: 15px;
  }

  .conflict-cover-btn {
    width: 100%;
    height: 50px;
    border: 1px solid var(--signal-pending-border);
    border-radius: 14px;
    background: var(--signal-pending-bg);
    color: var(--signal-pending-text);
    font-family: inherit;
    font-size: 15px;
    font-weight: 700;

    &:disabled {
      opacity: 0.5;
    }
  }

  .conflict-keep-btn {
    width: 100%;
    height: 44px;
    border: 0;
    border-radius: 10px;
    background: transparent;
    color: var(--text-secondary);
    font-family: inherit;
    font-size: 13.5px;
    font-weight: 600;

    &:active {
      background: var(--neutral-100);
    }
  }

  .conflict-primary:disabled {
    opacity: 0.5;
  }
}

.log-action {
  flex: none;
  padding: 2px 7px;
  border-radius: 6px;
  background: var(--tag-neutral-bg);
  color: var(--tag-neutral-text);
  font-size: 12px;
  font-weight: 600;

  &.danger {
    background: var(--signal-danger-bg);
    color: var(--signal-danger-text);
  }
}

.log-text {
  flex: 1;
  min-width: 0;
  font-size: 12.5px;
  color: var(--text-regular);
  line-height: 1.45;
  word-break: break-all;
}

.log-src-tag {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 6px;
  margin: 0 6px 2px 0;
  border-radius: 5px;
  background: var(--signal-pending-bg);
  color: var(--signal-pending-text);
  font-size: 11px;
  font-weight: 600;
  vertical-align: middle;
}

.log-time {
  flex: none;
  font-family: var(--font-number);
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
}

/* 图片选择（OCR） */
.picker-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
  padding-top: 4px;
}

.picker-item {
  position: relative;
  padding: 0;
  border: 0;
  border-radius: 12px;
  overflow: hidden;
  aspect-ratio: 1;
  background: var(--neutral-100);
  cursor: pointer;

  img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
}

/* iOS < 15 / 旧版安卓 WebView 不支持 aspect-ratio：用 padding-bottom 撑成正方形 */
@supports not (aspect-ratio: 1) {
  .picker-item {
    height: 0;
    padding-bottom: 100%;

    img {
      position: absolute;
      top: 0;
      right: 0;
      bottom: 0;
      left: 0;
    }
  }
}

.picker-index {
  position: absolute;
  left: 5px;
  top: 5px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 20px;
  padding: 0 5px;
  border-radius: 6px;
  background: rgba(11, 21, 38, 0.66);
  color: var(--text-invert);
  font-family: var(--font-number);
  font-size: 11px;
  font-weight: 700;
}

.ab-hint {
  margin-bottom: 12px;
}
</style>
