<script setup lang="ts">
import { createOrderFromPending, createWorkOrder, fetchOrderNoRules, fetchVehicleByPlate, getShopCategoriesWithStandard, getSpecialPaintList, ocrRecognizeImage, uploadPendingImage } from '@/api/paint'
import type { MyScope, OrderNoRule } from '@/api/paint'
import type { CreateWorkOrderItemDto, PaintSpecialPaint, PaintStandard, PaintVehicle } from '@/api/types/paint'
import { compressImage } from '@/utils/image-compress'
import { pickImageFiles } from '@/utils/pick-files'
import { analyzeOrderNoErrors } from '@/utils/order-no-rule'
import { phoneRegex, plateNumberRegex, vinRegex } from '@/utils/validators'
import { fetchPaintVehiclePage } from '@/api/paint'

const VIN_SUFFIX_PLATE_RE = /^[A-Z0-9]{6,8}$/
import { computeItemPaintCount, computeTotalPaintCount, formatAutoPaintCount, getPaintDecimalLength, normalizeOverridePaintCount } from '@/utils/paint-count'
import { applyOcrFields } from '@/utils/ocr-fields'
import { recentMonthOptions } from '@/utils/month-options'
import { earliestTenureDate, getMyScopeCached } from '@/utils/tenure'
import { describeUploadError, uploadCompressed } from '@/composables/useImageUpload'
import { useShopOptions } from '@/composables/useShopOptions'
import { canCreateWorkOrder, canOcr, canPending, isSuperAdmin } from '@/utils/permission'
import { formatMoney, previewItemsAmount } from '@/utils/price-amount'
import { useLeaveGuard } from '@/composables/useLeaveGuard'
import AddPartPicker from '@/components/AddPartPicker.vue'
import AppActionBar from '@/components/AppActionBar.vue'

const route = useRoute()
const router = useRouter()
// 方式：拍照/上传（false）与手动录入（true）
const isManual = ref(false)
// 门店走 dict store 共享缓存，全应用只请求一次（原为每页各自 getShopList）
const { shops, ensureShops } = useShopOptions({ includeAll: false })
const standards = ref<PaintStandard[]>([])
const specialPaints = ref<PaintSpecialPaint[]>([])
const submitting = ref(false)
const plateNumberError = ref('')
const vinError = ref('')
const phoneError = ref('')
const orderNoError = ref('')
const orderNoRules = ref<OrderNoRule[]>([])
const ocrVinCorrectionMsg = ref('')
// 建单权限（响应式，与后端 @UsePermissions 同口径）：
// - 手动录入：paint:work-order:create
// - 拍照上传：paint:pending-image:upload，且需 create-order（直接建单）或 batch-ocr（OCR 建单）之一
// - OCR 识别填充：paint:work-order:batch-ocr（F11：与编辑页 / 部位工作台 / 批量 OCR 同一口径）
const allowManual = computed(() => canCreateWorkOrder())
const allowDirectCreate = computed(() => canPending('upload') && canPending('create-order'))
const allowOcrMode = computed(() => canPending('upload') && canOcr())
const allowUpload = computed(() => allowDirectCreate.value || allowOcrMode.value)
const allowOcr = computed(() => canOcr())

// 车辆主数据自动填充
const vehicleLookingUp = ref(false)
const vehicleFound = ref<PaintVehicle | null>(null)
const vehicleMatchedFields = ref<string[]>([])

// 校验正则统一维护在 utils/validators（车牌/手机号/车架号）

const form = reactive({
  shopId: '',
  orderNo: '',
  orderDate: '',
  settlementMonth: '',
  plateNumber: '',
  carModel: '',
  vin: '',
  brand: '',
  customerName: '',
  phone: '',
  remark: '',
  items: [] as CreateWorkOrderItemDto[],
})

// 车架号即时校验：非必填，填了就实时校验格式；错误保持显示直到修正或清空
watch(() => form.vin, (v) => {
  const val = (v || '').trim()
  vinError.value = val && !vinRegex.test(val.toUpperCase()) ? '车架号应为17位字母数字（不含I、O、Q）' : ''
})

const shopName = computed(() => {
  const shop = shops.value.find(s => s.id === form.shopId)
  return shop?.name || ''
})

const currentShopPriceCfg = computed<Record<string, any>>(() => {
  const raw = (shops.value.find(s => s.id === form.shopId) as any)?.priceRuleConfig
  try { return raw ? JSON.parse(raw) : {} } catch { return {} }
})
const allowVinSuffixPlate = computed(() => Boolean(currentShopPriceCfg.value.allowVinSuffixPlate))
const autoGenerateOrderNo = computed(() => Boolean(currentShopPriceCfg.value.autoGenerateOrderNo))
const showCreateAmount = computed(
  () => isSuperAdmin() && Boolean(currentShopPriceCfg.value.enabled && currentShopPriceCfg.value.showAmount !== false),
)
const createAmountPreview = computed(() =>
  previewItemsAmount(currentShopPriceCfg.value, form.items, form.carModel),
)

const showShopPicker = ref(false)
const showDatePicker = ref(false)
const showMonthPicker = ref(false)

// 批量上传模式：
//  'create' = 直接创建工单：图片作为当前工单的 BEFORE 图（需先提交创建工单拿到工单号）
//  'ocr'    = OCR 创建工单：图片进图片池，OCR 后自动按门店/结算月份 + OCR 资料补建新工单
const uploadMode = ref<'create' | 'ocr'>(allowOcrMode.value ? 'ocr' : 'create')

// 权限变化时校正建单方式与上传方式，避免停留在无权限面板
watch([allowManual, allowUpload], ([manual, upload]) => {
  if (manual && !upload)
    isManual.value = true
  else if (!manual && upload)
    isManual.value = false
})
watch([allowDirectCreate, allowOcrMode], () => {
  if (uploadMode.value === 'create' && !allowDirectCreate.value && allowOcrMode.value)
    uploadMode.value = 'ocr'
  else if (uploadMode.value === 'ocr' && !allowOcrMode.value && allowDirectCreate.value)
    uploadMode.value = 'create'
}, { immediate: true })
// 提交创建工单成功后记录工单 id，供“直接创建工单”模式上传图片使用
const createdOrderId = ref<string>('')
const createdOrderNo = ref<string>('')

// 在岗期 scope：会话级缓存，与月份/日期选项共用（加载失败宽松降级为近 30 天）
const scope = ref<MyScope | null>(null)

// 结算月份选择列统一走 recentMonthOptions（当月及往前共 13 个月 ∩ 在岗期，最早到入职月）
const monthColumns = computed(() => recentMonthOptions({ months: 13, scope: scope.value }))

// 本地时区格式化为 yyyy-MM-dd（避免 toISOString 的 UTC 截断出现前一天）
function formatLocalDate(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

const dateColumns = computed(() => {
  const list = []
  const now = new Date()
  // 起始日：默认近 30 天；门店员工有入职时间时，从入职日开始显示
  const defaultStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29)
  const hire = earliestTenureDate(scope.value)
  const start = hire ?? defaultStart
  for (let i = 0; ; i++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i)
    if (d < start)
      break
    const value = formatLocalDate(d)
    const weekDay = ['日', '一', '二', '三', '四', '五', '六'][d.getDay()]
    const label = `${value} 周${weekDay}`
    list.push({ text: label, value })
  }
  return list
})

function onShopConfirm(value: string) {
  if (value === form.shopId)
    return
  if (hasFilledItems.value) {
    // 切换门店会清空已填项目：保留确认，不静默丢弃（V2 P0-4）
    showConfirmDialog({
      title: '切换门店？',
      message: '切换门店会清空已填的喷漆项目，是否继续？',
      confirmButtonText: '切换门店',
      cancelButtonText: '取消',
    }).then(() => {
      applyShop(value)
    }).catch(() => {})
    return
  }
  applyShop(value)
}

function applyShop(value: string) {
  form.shopId = value
  if (value) {
    loadStandards(value)
    loadOrderNoRules(value)
  }
  else {
    standards.value = []
    form.items = []
  }
}

function onDateConfirm(value: string) {
  form.orderDate = value
  if (value && value.length >= 7) {
    form.settlementMonth = value.slice(0, 7)
  }
}

async function loadSpecialPaints() {
  try {
    const res = await getSpecialPaintList(true)
    specialPaints.value = (res as any as PaintSpecialPaint[]) || []
  }
  catch {
    specialPaints.value = []
  }
}

async function loadStandards(shopId: string) {
  try {
    const res = await getShopCategoriesWithStandard(shopId)
    standards.value = (res as any as PaintStandard[]).filter(s => Number(s.coefficient) > 0 || (s as any).isGift)
    form.items = standards.value.map(s => ({
      categoryId: s.categoryId,
      quantity: 0,
      newPartQuantity: 0,
      specialPaintId: undefined,
    }))
  }
  catch {
    standards.value = []
    form.items = []
  }
}

async function loadOrderNoRules(shopId: string) {
  try {
    const res = await fetchOrderNoRules(shopId)
    orderNoRules.value = (res as any as OrderNoRule[]) || []
  }
  catch {
    orderNoRules.value = []
  }
}

const ignoreSpecialPaint = computed(() => standards.value.some(s => (s as any).ignoreSpecialPaint))
const effectiveSpecialPaints = computed(() => (ignoreSpecialPaint.value ? [] : specialPaints.value))

// 总幅数计算（统一走 utils/paint-count，与详情页编辑口径一致）
const totalPaintCount = computed(() => computeTotalPaintCount(form.items, standards.value, effectiveSpecialPaints.value, form.carModel))

/**
 * 负幅数自动识别为调整单：
 * 任一提交项的幅数为负，整单即作为调整单提交（用于抵消/订正月报），
 * 统计时只贡献幅数、不计入工单数与车辆数。
 */
const isAdjustmentOrder = computed(() =>
  form.items.some(
    item =>
      item.quantity > 0
      && item.overridePaintCount !== undefined
      && item.overridePaintCount !== null
      && item.overridePaintCount < 0,
  ),
)

/** 获取单个 item 的自动计算幅数 */
function getItemAutoPaintCount(index: number): number {
  const item = form.items[index]
  if (!item || !item.quantity || item.quantity <= 0)
    return 0
  const std = standards.value.find(s => s.categoryId === item.categoryId)
  return computeItemPaintCount(item, std, effectiveSpecialPaints.value, form.carModel)
}

function getStandard(categoryId: string) {
  return standards.value.find(s => s.categoryId === categoryId)
}

// 幅数小数位控制：默认显示1位小数，聚焦输入时允许输入2位小数
const paintFocusIndex = ref<number | null>(null)

function onPaintCountBlur(item: CreateWorkOrderItemDto) {
  paintFocusIndex.value = null
  normalizeOverridePaintCount(item)
}

// 特殊车漆选项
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
  if (editingSpecialPaintIndex.value >= 0 && form.items[editingSpecialPaintIndex.value]) {
    form.items[editingSpecialPaintIndex.value].specialPaintId = value || undefined
  }
}

function getSpecialPaintName(specialPaintId?: string) {
  if (!specialPaintId)
    return '无'
  const sp = specialPaints.value.find(s => s.id === specialPaintId)
  return sp ? `${sp.name} x${sp.multiplier}` : '无'
}

// ===== 喷漆项目：仅展示已填 / 已有覆盖幅数的项目（P0-4 / V2 P0-4） =====
const visibleItems = computed(() =>
  form.items
    .map((item, index) => ({ item, index, std: getStandard(item.categoryId) }))
    .filter(({ item }) => item.quantity > 0 || (item.overridePaintCount !== undefined && item.overridePaintCount !== null)),
)

const hasFilledItems = computed(() => visibleItems.value.length > 0)

const selectedCategoryIds = computed(() =>
  form.items.filter(i => i.quantity > 0).map(i => i.categoryId),
)

const showAddPartPicker = ref(false)

function openAddPart() {
  if (!form.shopId) {
    showNotify({ type: 'warning', message: '请先选择门店' })
    return
  }
  if (standards.value.length === 0) {
    showNotify({ type: 'warning', message: '部位标准加载中，请稍后重试' })
    return
  }
  if (selectedCategoryIds.value.length >= standards.value.length) {
    showNotify({ type: 'warning', message: '所有部位已选择' })
    return
  }
  showAddPartPicker.value = true
}

function onAddPartsConfirm(selections: Array<{ id: string, quantity: number, newPartQuantity?: number }>) {
  for (const sel of selections) {
    const item = form.items.find(i => i.categoryId === sel.id)
    if (!item)
      continue
    // 同一部位重复添加：数量合并，不静默新增或丢弃（V2 P0-4）
    const addQty = Math.max(1, Number(sel.quantity) || 1)
    item.quantity = Math.min(99, (item.quantity || 0) + addQty)
    item.newPartQuantity = Math.min(item.quantity, Math.max(item.newPartQuantity || 0, Number(sel.newPartQuantity) || 0))
  }
}

function removeItem(index: number) {
  const item = form.items[index]
  if (!item)
    return
  item.quantity = 0
  item.newPartQuantity = 0
  item.specialPaintId = undefined
  item.overridePaintCount = undefined
}

function onItemQuantityChange(index: number) {
  const item = form.items[index]
  if (!item)
    return
  if (!item.quantity || item.quantity <= 0) {
    const ov = item.overridePaintCount
    if (ov !== undefined && ov !== null && ov < 0) {
      // 负幅数调整行：最小数量约束为 1，不允许数量 0 静默提交（V2 P0-4）
      item.quantity = 1
      showNotify({ type: 'warning', message: '调整单数量不能为 0，可点右上角删除该行' })
      return
    }
    // 普通项目数量归零：清空覆盖值并收起，不保留数量 0 的异常行
    item.quantity = 0
    item.newPartQuantity = 0
    item.overridePaintCount = undefined
    return
  }
  if (item.newPartQuantity && item.newPartQuantity > item.quantity) {
    item.newPartQuantity = item.quantity
  }
}

async function handleSubmit(opts?: { skipStrict?: boolean }) {
  if (!allowManual.value) {
    showNotify({ type: 'warning', message: '无建单权限' })
    return
  }
  const skipStrict = opts?.skipStrict ?? false
  if (!form.shopId) {
    showNotify({ type: 'warning', message: '请选择门店' })
    return
  }

  // 校验工单号规则（手动建单校验；图片批量建单放宽：不强制）
  if (!skipStrict && form.orderNo && form.orderNo.trim() && orderNoRules.value.length > 0) {
    const upper = form.orderNo.trim().toUpperCase()
    let matched = false
    for (const rule of orderNoRules.value) {
      try {
        const regex = new RegExp(`^${rule.pattern}$`)
        if (regex.test(upper)) {
          matched = true
          break
        }
      }
      catch {
        continue
      }
    }
    if (!matched) {
      const errors = analyzeOrderNoErrors(upper, orderNoRules.value)
      orderNoError.value = errors.length > 0
        ? errors.join('；')
        : `工单号不符合门店规则（长度应为 ${orderNoRules.value.map(r => r.length).join('/')}）`
      showNotify({ type: 'warning', message: orderNoError.value })
      return
    }
  }

  // 校验车牌号（图片批量建单放宽：仅需门店+结算月份）
  if (!skipStrict) {
    if (!form.plateNumber || !form.plateNumber.trim()) {
      plateNumberError.value = allowVinSuffixPlate.value ? '请输入车牌号或车架尾号' : '请输入车牌号'
      return
    }
    const plateInput = form.plateNumber.trim().toUpperCase()
    form.plateNumber = plateInput
    if (!plateNumberRegex.test(plateInput) && !(allowVinSuffixPlate.value && VIN_SUFFIX_PLATE_RE.test(plateInput))) {
      plateNumberError.value = allowVinSuffixPlate.value
        ? '车牌格式不正确；车架尾号请输 6~8 位字母数字（不带省份汉字）'
        : '车牌号格式不正确（普通7位/新能源8位，临牌以"临"结尾）'
      return
    }
  }

  // 校验车架号（非必填，填了则校验格式）
  if (form.vin && form.vin.trim() && !vinRegex.test(form.vin.trim().toUpperCase())) {
    vinError.value = '车架号应为17位字母数字（不含I、O、Q）'
    return
  }

  // 校验手机号（非必填，填了则校验格式）
  if (form.phone && form.phone.trim() && !phoneRegex.test(form.phone.trim())) {
    phoneError.value = '手机号应为11位数字，以1开头'
    return
  }

  // 保存前校验「有覆盖值但数量 ≤0」的异常行，阻止提交并定位到该行（V2 P0-4）
  const badIndex = form.items.findIndex(item =>
    item.overridePaintCount !== undefined
    && item.overridePaintCount !== null
    && (!item.quantity || item.quantity <= 0),
  )
  if (!skipStrict && badIndex >= 0) {
    const bad = form.items[badIndex]
    const name = getStandard(bad.categoryId)?.category?.name || getStandard(bad.categoryId)?.alias || '喷漆项目'
    showNotify({ type: 'warning', message: `「${name}」有覆盖幅数但数量为 0，请调整数量或删除该行` })
    return
  }

  const validItems = form.items.filter(item => item.quantity > 0)
  if (!skipStrict && validItems.length === 0) {
    showNotify({ type: 'warning', message: '请至少添加一个喷漆项目' })
    return
  }

  submitting.value = true
  try {
    const created = await createWorkOrder({
      shopId: form.shopId,
      orderNo: form.orderNo || undefined,
      orderDate: form.orderDate || undefined,
      settlementMonth: form.settlementMonth || undefined,
      plateNumber: form.plateNumber || undefined,
      carModel: form.carModel || undefined,
      vin: form.vin || undefined,
      brand: form.brand || undefined,
      customerName: form.customerName || undefined,
      phone: form.phone || undefined,
      remark: form.remark || undefined,
      isAdjustment: isAdjustmentOrder.value || undefined,
      items: validItems.length > 0
        ? validItems.map((it) => {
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
          })
        : undefined,
    })
    // 记录新建工单，供“直接创建工单”模式上传图片使用
    createdOrderId.value = created?.id || ''
    createdOrderNo.value = created?.orderNo || ''
    // 新工单不在列表缓存中，标记列表过期（返回列表时静默刷新）
    sessionStorage.setItem('work-order-list-dirty', '1')
    // 保存成功：解除未保存拦截
    baseline.value = formSignature()
    saved.value = true
    showNotify({ type: 'success', message: '创建成功，可继续上传该工单图片' })
  }
  catch {
    showNotify({ type: 'danger', message: '创建失败，请检查填写内容后重试' })
  }
  finally {
    submitting.value = false
  }
}

// 车辆主数据：按车牌号查询历史车辆并自动填充空字段（与 OCR 策略一致：仅填充空字段，不覆盖用户已填值）
async function lookupVehicle(plate: string) {
  const normalized = (plate || '').trim().toUpperCase()
  if (!normalized || !plateNumberRegex.test(normalized)) {
    if (normalized && allowVinSuffixPlate.value && VIN_SUFFIX_PLATE_RE.test(normalized)) {
      vehicleLookingUp.value = true
      try {
        const pageData = await fetchPaintVehiclePage({ vin: normalized, current: 1, size: 50 })
        if ((form.plateNumber || '').trim().toUpperCase() !== normalized) return
        const plates = new Set<string>()
        for (const v of pageData?.records || []) {
          const rawVin = String(v.vin || '').replace(/\*/g, '').toUpperCase()
          const plateOk = plateNumberRegex.test(v.plateNumber)
          const vinOk = v.vin?.includes('*') ? rawVin.endsWith(normalized.slice(-6)) : rawVin.endsWith(normalized)
          if (plateOk && vinOk) plates.add(v.plateNumber.toUpperCase())
        }
        if (plates.size === 1) {
          const hitPlate = [...plates][0]
          form.plateNumber = hitPlate
          showNotify({ type: 'success', message: `已按车架尾号匹配到车辆：${hitPlate}` })
          await lookupVehicle(hitPlate)
          return
        }
        if (plates.size > 1) {
          showNotify({ type: 'warning', message: '该尾号匹配到多台车辆，请核对完整车牌；或按尾号保存' })
        }
      } catch {
        // 尾号查询失败时保留原输入，由后端兜底处理
      } finally {
        vehicleLookingUp.value = false
      }
    }
    vehicleFound.value = null
    vehicleMatchedFields.value = []
    return
  }
  // 已匹配到同一车牌则不重复查询
  if (vehicleFound.value?.plateNumber === normalized)
    return
  vehicleLookingUp.value = true
  try {
    const data = await fetchVehicleByPlate(normalized)
    if (data) {
      vehicleFound.value = data
      const fieldMap: Array<{ key: 'vin' | 'carModel' | 'brand' | 'customerName' | 'phone' | 'contactPerson', vehicleKey: 'vin' | 'carModel' | 'brand' | 'customerName' | 'phone' | 'contactPerson', label: string }> = [
        { key: 'vin', vehicleKey: 'vin', label: '车架号' },
        { key: 'carModel', vehicleKey: 'carModel', label: '车型' },
        { key: 'brand', vehicleKey: 'brand', label: '品牌' },
        { key: 'customerName', vehicleKey: 'customerName', label: '客户名称' },
        { key: 'phone', vehicleKey: 'phone', label: '电话' },
        { key: 'contactPerson', vehicleKey: 'contactPerson', label: '联系人' },
      ]
      const filled: string[] = []
      for (const { key, vehicleKey, label } of fieldMap) {
        const currentValue = ((form as any)[key] || '').trim()
        const vehicleValue = ((data as any)[vehicleKey] || '').trim()
        if (!currentValue && vehicleValue) {
          ;(form as any)[key] = vehicleValue
          filled.push(label)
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

function onPlateNumberBlur() {
  const plate = (form.plateNumber || '').trim().toUpperCase()
  if (!plate) {
    vehicleFound.value = null
    vehicleMatchedFields.value = []
    return
  }
  lookupVehicle(plate)
}

function onPlateNumberInput() {
  // 车牌号被修改时清除匹配状态（下次 blur 时重新查询）
  if (vehicleFound.value) {
    const currentPlate = (form.plateNumber || '').trim().toUpperCase()
    if (vehicleFound.value.plateNumber !== currentPlate) {
      vehicleFound.value = null
      vehicleMatchedFields.value = []
    }
  }
}

// 跳转车辆历史工单页
function goVehicleHistory() {
  if (!vehicleFound.value)
    return
  router.push({ name: '/work-order/vehicle-history', query: { id: vehicleFound.value.id, plate: vehicleFound.value.plateNumber } })
}

// 上传前置校验：门店 + 结算月份必填（上传提升为清晰的主操作，未选时说明原因）
const uploadReady = computed(() => !!form.shopId && !!form.settlementMonth)

function startUpload() {
  if (!allowUpload.value) {
    showNotify({ type: 'warning', message: '无上传图片权限' })
    return
  }
  if (!form.shopId) {
    showNotify({ type: 'warning', message: '请先选择门店' })
    return
  }
  if (!form.settlementMonth) {
    showNotify({ type: 'warning', message: '请先选择结算月份' })
    return
  }
  pickFilesAndUpload()
}

// 批量快速创建相关状态
const batchCreating = ref(false)
const batchProgress = ref({ current: 0, total: 0, success: 0, failed: 0 })
const batchResults = ref<Array<{ fileName: string, success: boolean, message: string }>>([])
const showBatchResult = ref(false)

function pickFilesAndUpload() {
  pickImageFiles({
    multiple: true,
    onFiles: (files) => {
      batchQuickCreate(files).catch((err) => {
        // 兜底：异常时也要关掉 loading（forbidClick 会锁住页面）并给出提示
        closeToast()
        batchCreating.value = false
        showNotify({ type: 'danger', message: err?.message || '上传失败，请重试' })
      })
    },
  })
}

async function batchQuickCreate(files: File[]) {
  if (uploadMode.value === 'create' && !allowDirectCreate.value) {
    showNotify({ type: 'warning', message: '无直接建单权限，请切换上传方式' })
    return
  }
  batchCreating.value = true
  batchProgress.value = { current: 0, total: files.length, success: 0, failed: 0 }
  batchResults.value = []
  showLoadingToast({
    message: `上传中 0/${batchProgress.value.total}`,
    forbidClick: true,
    duration: 0,
  })

  // 串行上传（压缩 + 429/5xx 自动重试统一走 useImageUpload），避免并发压垮后端和触发限流
  for (const file of files) {
    batchProgress.value.current++

    // 每张图片独立处理。直接创建工单：先上传图片到图片池（成功即已安全落库），
    // 再立即为该图片补建独立工单并归档（一图一单）；
    // 同号工单已存在时：建单页照常创建新工单（由用户在列表合并），仅图片池上传才自动归档；
    // 补建失败图片仍在图片池可补建。
    let createdOrderNoForImage = ''
    let pendingCreateWarn = ''
    let attachedToExisting = false
    let createdDuplicate = false
    const doUpload = async (compressed: File, thumbnail: File) => {
      if (uploadMode.value !== 'create') {
        // OCR 创建工单：上传到图片池，后端 OCR 后自动按门店/结算月份 + OCR 资料补建工单
        return uploadPendingImage(compressed, form.shopId, form.settlementMonth || undefined, 'CREATE', thumbnail)
      }
      const pending: any = await uploadPendingImage(compressed, form.shopId, form.settlementMonth || undefined, 'CREATE', thumbnail)
      if (!pending?.id)
        return pending
      try {
        const order: any = await createOrderFromPending(pending.id, form.settlementMonth || undefined)
        createdOrderNoForImage = order?.orderNo || order?.order?.orderNo || ''
        attachedToExisting = !!order?.attached
        createdDuplicate = !!order?.duplicate
      }
      catch (e: any) {
        const msg: string = e?.message || ''
        // OCR 已自动归类（图片已有归属工单）：等同成功
        if (msg.includes('已归类'))
          return pending
        // 补建失败：图片已安全在图片池，不算上传失败，提示稍后在图片池补建
        createdOrderNoForImage = ''
        pendingCreateWarn = msg || '补建工单失败'
        return pending
      }
      return pending
    }
    const result = await uploadCompressed(file, doUpload)

    if (result.ok) {
      batchProgress.value.success++
      batchResults.value.push({
        fileName: file.name,
        success: true,
        message: uploadMode.value === 'create'
          ? (createdOrderNoForImage
              ? (attachedToExisting
                  ? `图片已归档到已有工单 ${createdOrderNoForImage}`
                  : (createdDuplicate ? `已创建工单 ${createdOrderNoForImage}（同号工单已存在，请在工单列表合并）` : `已创建工单 ${createdOrderNoForImage}，图片已归档`))
              : `图片已上传${pendingCreateWarn ? `（${pendingCreateWarn}，可稍后在图片池补建工单）` : ''}`)
          : '已加入图片池，OCR 后将自动建单',
      })
    }
    else {
      batchProgress.value.failed++
      const status = result.error?.response?.status || result.error?.statusCode
      // 401 未登录不重试，直接提示并跳登录
      if (status === 401) {
        showNotify({ type: 'danger', message: '登录已过期，请重新登录' })
        setTimeout(() => router.push({ name: 'Login' }), 1500)
      }
      batchResults.value.push({ fileName: file.name, success: false, message: describeUploadError(result.error) })
    }

    // 更新进度提示
    showLoadingToast({
      message: `上传中 ${batchProgress.value.current}/${batchProgress.value.total}`,
      forbidClick: true,
      duration: 0,
    })
  }

  closeToast()
  batchCreating.value = false
  showBatchResult.value = true
}

// 批量结果确认：OCR 模式有成功则前往图片池；直接创建模式图片已关联工单，留在当前页
function onBatchResultConfirm() {
  // 仅关闭结果弹窗，留在当前页（图片池/工单列表均可从菜单进入，不再自动跳转）
  showBatchResult.value = false
}

// OCR 识别状态
const ocrLoading = ref(false)

// OCR 识别（仅识别填入表单，不创建工单；仅基础资料，只填空字段）
function handleOcrRecognize() {
  if (!allowOcr.value || !allowManual.value)
    return
  if (!form.shopId) {
    showNotify({ type: 'warning', message: '请先选择门店' })
    return
  }
  pickImageFiles({
    onFiles: (files) => {
      const file = files[0]
      if (file)
        recognizeForForm(file).catch(() => undefined)
    },
  })
}

async function recognizeForForm(file: File) {
  ocrLoading.value = true
  try {
    const compressed = await compressImage(file)
    const result = await ocrRecognizeImage(compressed, form.shopId)

    // 基础字段填充统一走 applyOcrFields（仅填充空白字段，与详情页口径一致）
    const { filledMessages, orderNoCorrected, vinCorrected } = applyOcrFields(form, result)

    if (filledMessages.length > 0) {
      showNotify({ type: 'success', message: `已填充 ${filledMessages.join('、')}` })
    }

    // 工单号修正提示：OCR 识别的工单号不符合规则，后端已自动修正
    if (orderNoCorrected) {
      showNotify({ type: 'warning', message: `工单号已自动修正为 ${orderNoCorrected}` })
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
    if (form.plateNumber && form.plateNumber.trim()) {
      // 重置匹配状态，强制重新查询（OCR 可能更新了车牌）
      vehicleFound.value = null
      vehicleMatchedFields.value = []
      await lookupVehicle(form.plateNumber)
    }

    if (filledMessages.length === 0 && !orderNoCorrected) {
      showNotify({ type: 'warning', message: '未识别到有效信息或所有字段已填写' })
    }
  }
  catch {
    showNotify({ type: 'danger', message: 'OCR 识别失败，请重试或手动填写' })
  }
  finally {
    ocrLoading.value = false
  }
}

// ===== 未保存拦截（V2 P0-3） =====
function formSignature() {
  const base = [
    form.shopId,
    form.orderNo,
    form.orderDate,
    form.settlementMonth,
    form.plateNumber,
    form.carModel,
    form.vin,
    form.brand,
    form.customerName,
    form.phone,
    form.remark,
  ].join('|')
  const items = form.items
    .filter(i => i.quantity > 0 || (i.overridePaintCount !== undefined && i.overridePaintCount !== null) || i.specialPaintId)
    .map(i => `${i.categoryId}:${i.quantity}:${i.newPartQuantity || 0}:${i.specialPaintId || ''}:${i.overridePaintCount ?? ''}`)
    .join(';')
  return `${base}||${items}`
}

const baseline = ref('')
const saved = ref(false)
/** 是否已实际填写内容（仅切换门店/结算月份不算，避免误触发「放弃新建工单」提示） */
function hasUserContent(): boolean {
  return Boolean(
    form.orderNo.trim()
    || form.plateNumber.trim()
    || form.orderDate
    || form.carModel.trim()
    || form.vin.trim()
    || form.brand.trim()
    || form.customerName.trim()
    || form.phone.trim()
    || form.remark.trim()
    || form.items.some(i => i.quantity > 0 || (i.overridePaintCount !== undefined && i.overridePaintCount !== null) || i.specialPaintId),
  )
}
const isDirty = computed(() => !saved.value && baseline.value !== '' && formSignature() !== baseline.value && hasUserContent())

useLeaveGuard({
  isDirty: () => isDirty.value,
  isBusy: () => submitting.value || batchCreating.value,
  title: '放弃新建工单？',
  message: '当前填写的内容尚未提交，离开后将丢失。',
  busyMessage: '正在提交或上传，请稍候完成后再离开',
})

onMounted(async () => {
  const requestedManual = (route.query.mode as string) === 'manual'
  if (requestedManual && allowManual.value)
    isManual.value = true
  else if (allowUpload.value)
    isManual.value = false
  else
    isManual.value = allowManual.value
  const today = formatLocalDate(new Date())
  // 工单日期默认不填，可通过OCR识别填充
  form.settlementMonth = today.slice(0, 7)
  loadSpecialPaints()
  // 在岗期 scope（月份/日期选项用）
  scope.value = await getMyScopeCached()
  // 仅绑定 1 个门店时自动选中并加载其标准/工单号规则（沿用原 loadShops 副作用）
  const list = await ensureShops()
  if (list.length === 1 && !form.shopId) {
    form.shopId = list[0].id
    await loadStandards(form.shopId)
    loadOrderNoRules(form.shopId)
  }
  // 对账缺单「补建工单」跳转预填（?shopId=&settlementMonth=&plateNumber=&orderNo=）
  const qShopId = route.query.shopId as string
  if (qShopId && list.some(s => s.id === qShopId) && qShopId !== form.shopId) {
    form.shopId = qShopId
    await loadStandards(form.shopId)
    loadOrderNoRules(form.shopId)
  }
  const qMonth = route.query.settlementMonth as string
  if (qMonth && /^\d{4}-\d{2}$/.test(qMonth))
    form.settlementMonth = qMonth
  if (route.query.plateNumber)
    form.plateNumber = String(route.query.plateNumber).toUpperCase()
  if (route.query.orderNo)
    form.orderNo = String(route.query.orderNo)
  // 系统自动回填完成后再建立脏检查基线，避免把默认值误判为用户修改（V2 P0-3）
  baseline.value = formSignature()
})
</script>

<template>
  <div class="create-page">
    <div class="create-inner">
      <template v-if="allowManual || allowUpload">
        <!-- 归属（必填，前置） -->
        <div class="owner-card">
          <button type="button" class="cc-field owner-row" @click="showShopPicker = true">
            <span class="owner-label">门店<i class="cc-req">*</i></span>
            <span class="f-val" :class="{ 'f-ph': !shopName }">{{ shopName || '请选择门店' }}</span>
            <van-icon name="arrow" size="14" class="f-arrow" />
          </button>
          <button type="button" class="cc-field owner-row" @click="showMonthPicker = true">
            <span class="owner-label">结算月份<i class="cc-req">*</i></span>
            <span class="f-val" :class="{ 'f-ph': !form.settlementMonth }">{{ form.settlementMonth || '请选择结算月份' }}</span>
            <van-icon name="arrow" size="14" class="f-arrow" />
          </button>
        </div>

        <!-- 方式分段控件（仅同时具备两种方式权限时展示） -->
        <div v-if="allowUpload && allowManual" class="seg mode-seg" role="tablist" aria-label="建单方式">
          <button
            type="button"
            class="seg-btn"
            :class="{ on: !isManual }"
            role="tab"
            :aria-selected="!isManual"
            @click="isManual = false"
          >
            <van-icon name="photograph" size="16" />拍照 / 上传
          </button>
          <button
            type="button"
            class="seg-btn"
            :class="{ on: isManual }"
            role="tab"
            :aria-selected="isManual"
            @click="isManual = true"
          >
            <van-icon name="edit" size="16" />手动录入
          </button>
        </div>

        <!-- 拍照 / 上传面板 -->
        <template v-if="!isManual">
          <div class="form-sec-title mode-sec-title">
            上传方式
          </div>
          <button
            v-if="allowDirectCreate"
            type="button"
            class="mode-card"
            :class="{ on: uploadMode === 'create' }"
            :aria-pressed="uploadMode === 'create'"
            @click="uploadMode = 'create'"
          >
            <span class="mode-radio">
              <van-icon name="success" size="13" />
            </span>
            <span class="mode-body">
              <span class="mode-title">直接建单</span>
              <span class="mode-desc">每张图片上传成功后自动创建一个独立工单（一图一单），图片作为该工单的施工前照片</span>
            </span>
          </button>
          <button
            v-if="allowOcrMode"
            type="button"
            class="mode-card"
            :class="{ on: uploadMode === 'ocr' }"
            :aria-pressed="uploadMode === 'ocr'"
            @click="uploadMode = 'ocr'"
          >
            <span class="mode-radio">
              <van-icon name="success" size="13" />
            </span>
            <span class="mode-body">
              <span class="mode-title">OCR 建单</span>
              <span class="mode-desc">图片存入图片池，系统后台 OCR 识别后按门店 / 结算月份自动补建新工单</span>
            </span>
          </button>

          <button
            type="button"
            class="upload-zone"
            :class="{ disabled: !uploadReady }"
            :aria-disabled="!uploadReady"
            @click="startUpload"
          >
            <span class="uz-ico">
              <van-icon name="photograph" size="26" />
            </span>
            <span class="uz-title">{{ uploadReady ? '选择照片上传' : '请先选择门店与结算月份' }}</span>
            <span class="uz-sub">支持一次选择多张；每张图片的处理结果都会单独列出</span>
          </button>

          <div class="cc-hint-strip upload-hint">
            <van-icon name="info-o" size="15" class="cc-info-ico" />
            <span v-if="uploadMode === 'create'">直接建单：每张图片上传后立即生成一条独立工单，适合现场拍照即建单。</span>
            <span v-else>OCR 建单：图片先进入图片池，识别后需在图片池确认归类或补建工单。</span>
          </div>
        </template>

        <!-- 手动录入面板 -->
        <template v-else>
          <!-- 车辆信息 -->
          <div class="form-sec">
            <div class="form-sec-title">
              <span>车辆信息</span>
              <button
                v-if="allowOcr"
                type="button"
                class="ocr-link"
                :disabled="ocrLoading"
                @click="handleOcrRecognize"
              >
                <van-icon name="scan" size="15" />{{ ocrLoading ? '识别中…' : 'OCR 识别填充' }}
              </button>
            </div>
            <p v-if="allowOcr" class="ocr-note">
              仅识别基础资料，只填充空字段
            </p>
            <div class="form-grid">
              <div class="field-wrap full">
                <div class="cc-field" :class="{ err: !!plateNumberError }">
                  <input
                    v-model="form.plateNumber"
                    :placeholder="allowVinSuffixPlate ? '车牌号 或 车架尾号（必填）' : '车牌号（必填）'"
                    maxlength="12"
                    @blur="onPlateNumberBlur"
                    @input="() => { plateNumberError = ''; onPlateNumberInput() }"
                  >
                  <span v-if="vehicleLookingUp" class="f-suffix">查询中…</span>
                </div>
                <div v-if="plateNumberError" class="field-err">
                  {{ plateNumberError }}
                </div>
              </div>

              <div v-if="vehicleFound" class="vehicle-hit full">
                <span class="vehicle-hit-text">
                  已匹配历史车辆{{ vehicleMatchedFields.length ? `，已填充：${vehicleMatchedFields.join('、')}` : '' }}（累计 {{ vehicleFound.totalOrderCount }} 单 / {{ Number(vehicleFound.totalPaintCount).toFixed(1) }} 幅）
                </span>
                <button type="button" class="cc-btn ghost xs" @click="goVehicleHistory">
                  历史 {{ vehicleFound.totalOrderCount }} 单
                </button>
              </div>

              <div class="field-wrap">
                <div class="cc-field">
                  <input v-model="form.carModel" placeholder="车型">
                </div>
              </div>
              <div class="field-wrap">
                <div class="cc-field">
                  <input v-model="form.brand" placeholder="品牌">
                </div>
              </div>
              <div class="field-wrap full">
                <div class="cc-field" :class="{ err: !!vinError || !!ocrVinCorrectionMsg }">
                  <input
                    v-model="form.vin"
                    placeholder="车架号（VIN，选填）"
                    @input="ocrVinCorrectionMsg = ''"
                  >
                </div>
                <div v-if="vinError || ocrVinCorrectionMsg" class="field-err">
                  {{ vinError || ocrVinCorrectionMsg }}
                </div>
              </div>
              <div class="field-wrap">
                <div class="cc-field">
                  <input v-model="form.customerName" placeholder="客户名称（选填）">
                </div>
              </div>
              <div class="field-wrap">
                <div class="cc-field" :class="{ err: !!phoneError }">
                  <input
                    v-model="form.phone"
                    type="tel"
                    inputmode="tel"
                    placeholder="联系电话（选填）"
                    @input="phoneError = ''"
                  >
                </div>
                <div v-if="phoneError" class="field-err">
                  {{ phoneError }}
                </div>
              </div>
              <div class="field-wrap full">
                <textarea
                  v-model="form.remark"
                  class="cc-textarea"
                  rows="2"
                  placeholder="备注（选填）"
                />
              </div>
            </div>
          </div>

          <!-- 工单信息 -->
          <div class="form-sec">
            <div class="form-sec-title">
              <span>工单信息</span>
            </div>
            <div class="form-grid">
              <div class="field-wrap">
                <div class="cc-field" :class="{ err: !!orderNoError }">
                  <input v-model="form.orderNo" :placeholder="autoGenerateOrderNo ? '工单号（留空自动按日期+车牌生成）' : '工单号（选填）'" @input="orderNoError = ''">
                </div>
                <div v-if="orderNoError" class="field-err">
                  {{ orderNoError }}
                </div>
              </div>
              <button type="button" class="cc-field field-btn" @click="showDatePicker = true">
                <span class="f-val" :class="{ 'f-ph': !form.orderDate }">{{ form.orderDate || '工单日期（可选）' }}</span>
                <van-icon name="calendar-o" size="16" class="f-arrow" />
              </button>
            </div>
          </div>

          <!-- 喷漆项目（仅展示已填 / 已有覆盖幅数的项目） -->
          <div class="form-sec">
            <div class="form-sec-title">
              <span>喷漆项目</span>
              <span class="items-total">
                预计合计 <b class="cc-num">{{ formatAutoPaintCount(totalPaintCount, form.items.some(i => i.specialPaintId)) }}</b> 幅
                <span v-if="showCreateAmount" style="margin-left: 8px">金额 {{ formatMoney(createAmountPreview) }}</span>
              </span>
            </div>

            <div v-if="isAdjustmentOrder" class="adjust-hint">
              <van-icon name="warning-o" size="13" />
              <span>含负幅数，将作为「调整单」提交：只冲抵统计幅数，不计入工单数</span>
            </div>

            <div v-if="visibleItems.length === 0" class="items-empty">
              <van-icon name="notes-o" size="22" />
              <span>还没有喷漆项目，点击下方「添加部位」选择</span>
            </div>

            <div v-for="row in visibleItems" :key="row.item.categoryId" class="item-card">
              <div class="item-head">
                <span class="item-name">{{ row.std?.category?.name || row.std?.alias || '喷漆项目' }}</span>
                <button
                  type="button"
                  class="item-del"
                  :aria-label="`移除 ${row.std?.category?.name || '该部位'}`"
                  @click="removeItem(row.index)"
                >
                  <van-icon name="cross" size="16" />
                </button>
              </div>
              <div class="item-grid">
                <div class="ei-cell">
                  <div class="ei-label">
                    数量
                  </div>
                  <van-stepper
                    v-model="row.item.quantity"
                    min="0"
                    :max="99"
                    button-size="32px"
                    input-width="34px"
                    @change="() => onItemQuantityChange(row.index)"
                  />
                </div>
                <div v-if="Number(row.std?.newPartAddition) > 0" class="ei-cell">
                  <div class="ei-label">
                    新件
                  </div>
                  <van-stepper
                    v-model="row.item.newPartQuantity"
                    min="0"
                    :max="row.item.quantity"
                    button-size="32px"
                    input-width="34px"
                  />
                </div>
                <div class="ei-cell">
                  <div class="ei-label">
                    幅数
                  </div>
                  <div class="paint-ctl">
                    <van-stepper
                      v-if="row.item.overridePaintCount !== undefined && row.item.overridePaintCount !== null"
                      :model-value="row.item.overridePaintCount"
                      min="-99"
                      max="99"
                      step="0.1"
                      :decimal-length="getPaintDecimalLength(paintFocusIndex, row.index, row.item.overridePaintCount)"
                      button-size="32px"
                      input-width="44px"
                      @focus="paintFocusIndex = row.index"
                      @blur="onPaintCountBlur(row.item)"
                      @update:model-value="(val: number) => { row.item.overridePaintCount = val }"
                    />
                    <button
                      v-else
                      type="button"
                      class="paint-auto"
                      title="点击改为手动输入（-99 ~ 99，可负数）"
                      @click="row.item.overridePaintCount = Number(formatAutoPaintCount(getItemAutoPaintCount(row.index), Boolean(row.item.specialPaintId)))"
                    >
                      {{ formatAutoPaintCount(getItemAutoPaintCount(row.index), Boolean(row.item.specialPaintId)) }}
                    </button>
                    <button
                      v-if="row.item.overridePaintCount !== undefined && row.item.overridePaintCount !== null"
                      type="button"
                      class="paint-clear"
                      aria-label="恢复自动计算"
                      @click="row.item.overridePaintCount = undefined"
                    >
                      <van-icon name="cross" size="13" />
                    </button>
                  </div>
                </div>
              </div>
              <div v-if="!ignoreSpecialPaint && specialPaints.length > 0 && row.item.quantity > 0" class="special-row">
                <span class="ei-label">特殊车漆</span>
                <button type="button" class="special-btn" @click="openSpecialPaintPicker(row.index)">
                  {{ getSpecialPaintName(row.item.specialPaintId) }}
                  <van-icon name="arrow" size="12" />
                </button>
              </div>
            </div>

            <button type="button" class="cc-btn ghost add-part-btn" @click="openAddPart">
              <van-icon name="plus" size="16" />添加部位
            </button>
          </div>
        </template>
      </template>
      <div v-else class="no-perm-card">
        <van-icon name="lock" size="28" />
        <b>当前账号无建单权限</b>
        <span>请联系管理员为账号分配建单或图片池相关权限</span>
      </div>
    </div>

    <!-- 底部主按钮 -->
    <AppActionBar
      v-if="allowManual || allowUpload"
      :show-total="isManual"
      :total="formatAutoPaintCount(totalPaintCount, form.items.some(i => i.specialPaintId))"
      label="预计合计"
    >
      <button
        v-if="!isManual"
        type="button"
        class="cc-btn grow"
        :class="{ disabled: !uploadReady }"
        @click="startUpload"
      >
        <van-icon name="photograph" size="18" />选择照片
      </button>
      <button
        v-else
        type="button"
        class="cc-btn grow"
        :class="{ disabled: submitting || !form.shopId }"
        :disabled="submitting"
        @click="handleSubmit()"
      >
        {{ submitting ? '提交中…' : '提交工单' }}
      </button>
    </AppActionBar>

    <!-- 选择器 -->
    <ShopPicker
      v-model:show="showShopPicker"
      :model-value="form.shopId"
      :include-all="false"
      @confirm="onShopConfirm"
    />

    <PopupPicker
      v-model:show="showMonthPicker"
      :columns="monthColumns"
      :model-value="form.settlementMonth"
      title="选择结算月份"
      @confirm="(v: string) => { form.settlementMonth = v }"
    />

    <PopupPicker
      v-model:show="showDatePicker"
      :columns="dateColumns"
      :model-value="form.orderDate"
      title="选择工单日期"
      @confirm="onDateConfirm"
    />

    <!-- 特殊车漆选择器 -->
    <PopupPicker
      v-model:show="showSpecialPaintPicker"
      :columns="specialPaintOptions"
      title="特殊车漆"
      @confirm="onSpecialPaintConfirm"
    />

    <!-- 添加部位：复用统一部位选择器（新建页无参照图） -->
    <AddPartPicker
      v-model:show="showAddPartPicker"
      :standards="standards"
      :selected-ids="selectedCategoryIds"
      :car-model="form.carModel"
      :images="[]"
      @confirm="onAddPartsConfirm"
    />

    <!-- 批量上传结果弹窗 -->
    <van-dialog
      v-model:show="showBatchResult"
      :title="batchProgress.success > 0 ? (uploadMode === 'create' ? '已创建工单' : '已加入图片池') : '上传完成'"
      confirm-button-text="完成"
      :show-cancel-button="batchProgress.failed > 0"
      cancel-button-text="返回"
      @confirm="onBatchResultConfirm"
      @cancel="onBatchResultConfirm"
    >
      <div class="batch-result">
        <div class="batch-sum">
          <span class="bs-item ok">成功 {{ batchProgress.success }}</span>
          <span class="bs-item fail">失败 {{ batchProgress.failed }}</span>
          <span class="bs-item total">共 {{ batchProgress.total }}</span>
        </div>
        <div
          v-for="(item, index) in batchResults"
          :key="index"
          class="batch-row"
        >
          <van-icon
            :name="item.success ? 'success' : 'cross'"
            size="16"
            :color="item.success ? 'var(--signal-done)' : 'var(--signal-danger)'"
          />
          <div class="batch-row-main">
            <div class="batch-file">
              {{ item.fileName }}
            </div>
            <div class="batch-msg">
              {{ item.message }}
            </div>
          </div>
        </div>
      </div>
    </van-dialog>
  </div>
</template>

<route lang="json5">
{
  name: 'WorkOrderCreate'
}
</route>

<style lang="less" scoped>
.create-page {
  min-height: 100vh;
  background: var(--color-bg);
  padding-bottom: calc(104px + env(safe-area-inset-bottom));
}

.create-inner {
  padding: 12px 16px 0;
}

.no-perm-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  margin-top: 24px;
  padding: 32px 16px;
  border: 1px solid var(--color-border);
  border-radius: 16px;
  background: var(--color-surface);
  color: var(--text-tertiary);
  text-align: center;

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

/* 归属 */
.owner-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.owner-row {
  width: 100%;
  border: 1px solid var(--color-border);
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  background: var(--color-surface);

  &:active {
    background: var(--color-surface-alt);
  }
}

.owner-label {
  width: 68px;
  flex: none;
  font-size: 13px;
  font-weight: 500;
  color: var(--text-secondary);
}

.f-arrow {
  color: var(--text-tertiary);
  flex: none;
}

.mode-seg {
  margin-top: 14px;
}

.mode-sec-title {
  margin-top: 18px;
  margin-bottom: 0;
}

.mode-card {
  display: flex;
  align-items: flex-start;
  gap: 11px;
  width: 100%;
  margin-top: 8px;
  padding: 13px 12px;
  border: 1.5px solid var(--color-border);
  border-radius: 14px;
  background: var(--color-surface);
  text-align: left;
  font-family: inherit;
  cursor: pointer;

  &.on {
    border-color: var(--signal-action);
    background: var(--signal-action-bg);

    .mode-radio {
      border-color: var(--signal-action);
      background: var(--signal-action);
      color: var(--text-invert);

      :deep(.van-icon) {
        opacity: 1;
      }
    }
  }
}

.mode-radio {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  margin-top: 1px;
  border: 1.5px solid var(--color-border-strong);
  border-radius: 50%;
  background: var(--color-surface);
  color: transparent;
  flex: none;

  :deep(.van-icon) {
    opacity: 0;
  }
}

.mode-body {
  display: block;
  min-width: 0;
}

.mode-title {
  display: block;
  font-size: 14.5px;
  font-weight: 700;
  line-height: 1.35;
  color: var(--text-primary);
}

.mode-desc {
  display: block;
  margin-top: 2px;
  font-size: 12px;
  line-height: 1.55;
  color: var(--text-secondary);
}

.upload-zone {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 100%;
  margin-top: 12px;
  padding: 26px 16px 22px;
  border: 1.5px dashed var(--color-border-strong);
  border-radius: 16px;
  background: var(--color-surface);
  font-family: inherit;
  text-align: center;
  cursor: pointer;

  &:active {
    background: var(--signal-action-bg);
  }

  &.disabled {
    opacity: 0.72;
    border-color: var(--color-border);
    background: var(--neutral-100);
  }
}

.uz-ico {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 52px;
  height: 52px;
  margin-bottom: 10px;
  border-radius: 16px;
  background: var(--signal-action-bg);
  color: var(--signal-action);
}

.uz-title {
  font-size: 15px;
  font-weight: 700;
  color: var(--text-primary);
}

.uz-sub {
  margin-top: 4px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-secondary);
}

.upload-hint {
  margin-top: 12px;
}

/* 表单分组 */
.form-sec {
  margin-top: 18px;
}

.form-sec-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
  font-size: 13px;
  font-weight: 700;
  color: var(--text-regular);

  span {
    font-size: 12px;
    font-weight: 500;
    color: var(--text-secondary);
  }
}

.ocr-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 36px;
  padding: 0 10px;
  border: 0;
  border-radius: 10px;
  background: var(--signal-action-bg);
  color: var(--signal-action-press);
  font-family: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;

  &:disabled {
    opacity: 0.6;
  }
}

.ocr-note {
  margin: -2px 0 8px;
  font-size: 12px;
  color: var(--text-secondary);
}

.form-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;

  .full {
    grid-column: 1 / -1;
  }

  .cc-field {
    height: 46px;
  }
}

.field-wrap {
  min-width: 0;
}

.cc-field.err {
  border-color: var(--signal-danger);
}

.field-err {
  margin-top: 4px;
  font-size: 12px;
  color: var(--signal-danger-text);
  line-height: 1.4;
}

.f-suffix {
  flex: none;
  font-size: 12px;
  color: var(--text-secondary);
}

.field-btn {
  width: 100%;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  background: var(--color-surface);
}

.vehicle-hit {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 11px;
  border-radius: 10px;
  background: var(--signal-done-bg);
  color: var(--signal-done-text);
  font-size: 12px;
  line-height: 1.45;
}

.vehicle-hit-text {
  flex: 1;
  min-width: 0;
}

.cc-textarea {
  width: 100%;
  min-height: 64px;
  padding: 11px 12px;
  border: 1px solid var(--color-border);
  border-radius: 12px;
  background: var(--color-surface);
  font-family: inherit;
  font-size: 14px;
  font-weight: 500;
  line-height: 1.5;
  color: var(--text-primary);
  resize: vertical;
  outline: 0;

  &::placeholder {
    color: var(--text-tertiary);
    font-weight: 400;
  }

  &:focus {
    border-color: var(--signal-action);
  }
}

.items-total {
  font-size: 12px;
  color: var(--text-secondary);

  b {
    font-family: var(--font-number);
    font-size: 15px;
    font-weight: 700;
    color: var(--text-primary);
  }
}

.adjust-hint {
  display: flex;
  align-items: flex-start;
  gap: 5px;
  margin-bottom: 10px;
  padding: 8px 10px;
  border-radius: 10px;
  background: var(--signal-pending-bg);
  color: var(--signal-pending-text);
  font-size: 12px;
  line-height: 1.45;
}

.items-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 22px 12px;
  border: 1px dashed var(--color-border);
  border-radius: 14px;
  color: var(--text-secondary);
  font-size: 12px;
  text-align: center;
}

.item-card {
  margin-top: 10px;
  padding: 11px 12px;
  border: 1px solid var(--color-border);
  border-radius: 14px;
  background: var(--color-surface);
}

.item-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 36px;
}

.item-name {
  font-size: 15px;
  font-weight: 600;
  color: var(--text-primary);
}

.item-del {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  margin-right: -6px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--text-tertiary);
  cursor: pointer;
}

.item-grid {
  display: grid;
  grid-template-columns: 1fr 1fr 1.15fr;
  gap: 8px;
  margin-top: 8px;
}

.ei-cell {
  min-width: 0;

  :deep(.van-stepper) {
    width: 100%;
    height: 40px;
    background: var(--neutral-100);
    border: 1px solid var(--color-border);
    border-radius: 10px;
    overflow: hidden;
  }

  :deep(.van-stepper__minus),
  :deep(.van-stepper__plus) {
    width: 32px;
    height: 40px;
    background: transparent;
    color: var(--text-regular);
  }

  :deep(.van-stepper__input) {
    height: 40px;
    background: transparent;
    font-family: var(--font-number);
    font-size: 16px;
    font-weight: 700;
    color: var(--text-primary);
  }
}

.ei-label {
  margin-bottom: 4px;
  font-size: 12px;
  color: var(--text-secondary);
}

.paint-ctl {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.paint-auto {
  flex: 1;
  min-width: 0;
  height: 40px;
  padding: 0 8px;
  border: 1px solid var(--color-border);
  border-radius: 10px;
  background: var(--neutral-100);
  color: var(--text-primary);
  font-family: var(--font-number);
  font-size: 16px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
}

.paint-clear {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 40px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: var(--signal-danger-bg);
  color: var(--signal-danger-text);
  flex: none;
  cursor: pointer;
}

.special-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 8px;
  padding: 0 4px 0 10px;
  min-height: 40px;
  border: 1px solid var(--color-border);
  border-radius: 10px;
  background: var(--color-surface-alt);

  .ei-label {
    margin-bottom: 0;
  }
}

.special-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 40px;
  padding: 0 8px;
  border: 0;
  background: transparent;
  color: var(--text-regular);
  font-family: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

.add-part-btn {
  width: 100%;
  height: 46px;
  margin-top: 10px;
  border-radius: 12px;
  font-size: 14px;
}

.batch-result {
  max-height: 400px;
  overflow-y: auto;
  padding: 12px 16px;
}

.batch-sum {
  display: flex;
  gap: 8px;
  margin-bottom: 12px;
}

.bs-item {
  display: inline-flex;
  align-items: center;
  height: 24px;
  padding: 0 9px;
  border-radius: 999px;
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

  &.total {
    background: var(--tag-neutral-bg);
    color: var(--tag-neutral-text);
  }
}

.batch-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 0;
  border-bottom: 1px solid var(--neutral-100);

  &:last-child {
    border-bottom: 0;
  }
}

.batch-row-main {
  flex: 1;
  min-width: 0;
}

.batch-file {
  font-size: 13px;
  color: var(--text-regular);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.batch-msg {
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.45;
}
</style>
