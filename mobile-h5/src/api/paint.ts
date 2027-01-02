import request from '@/utils/request'
import type {
  CategoryBreakdown,
  CreateVehicleDto,
  CreateWorkOrderDto,
  MonthlyStatistics,
  PagePendingImageDto,
  PageResult,
  PageVehicleDto,
  PageWorkOrderDto,
  PaintCategory,
  PaintOrderImage,
  PaintPendingImage,
  PaintShop,
  PaintSpecialPaint,
  PaintStandard,
  PaintVehicle,
  PaintWorkOrder,
  PendingImageStatus,
  PendingImageStatusCounts,
  ShopComparison,
  StatisticsOverview,
  UpdateVehicleDto,
  UpdateWorkOrderDto,
  VehicleHistorySummary,
  YearOverview,
} from './types/paint'

// ===== 门店 API =====

export function getShopList() {
  return request.get<PaintShop[]>('/paint/shop/list')
}

export function getShopDetail(id: string) {
  return request.get<PaintShop>(`/paint/shop/${id}`)
}

// ===== 数据可见范围（在岗期提示） =====

export interface MyScopeShop {
  shopId: string
  shopName: string
  startAt: string
  endAt: string | null
}

export interface MyScope {
  kind: 'all' | 'none' | 'tenure'
  shops: MyScopeShop[]
}

export function getMyScope() {
  return request.get<MyScope>('/paint/user-shop/my-scope')
}

export function getMyPerms() {
  return request.get<string[]>('/paint/user-shop/my-perms')
}

// ===== 工单 API =====

export function getWorkOrderPage(params: PageWorkOrderDto) {
  return request.get<PageResult<PaintWorkOrder>>('/paint/work-order/page', { params })
}

export function getWorkOrderStatusCounts(shopId?: string, settlementMonth?: string) {
  return request.get<{ total: number, draft: number, pending: number, audited: number, settled: number, abnormal: number, void?: number }>('/paint/work-order/status-counts', { params: { shopId, settlementMonth } })
}

/** 导出工单 Excel 台账（Blob，由调用方触发下载） */
export function exportWorkOrderExcel(shopId: string, settlementMonth?: string, mode: 'detail' | 'summary' = 'detail') {
  return request.get<Blob>('/paint/work-order/export', {
    params: { shopId, settlementMonth, mode },
    responseType: 'blob',
    timeout: 120000,
  })
}

/** 同单号各结算月工单摘要（跨月结算明细弹层） */
export interface WorkOrderSettlementSummary {
  id: string
  orderNo: string
  settlementMonth: string | null
  totalPaintCount: string
  status: string
  orderDate?: string | null
  shop?: { id: string, name: string }
}

/** 按工单号查询各结算月工单摘要 */
export function getWorkOrderSettlements(orderNo: string, shopId?: string) {
  return request.get<WorkOrderSettlementSummary[]>('/paint/work-order/by-order-no', { params: { orderNo, shopId } })
}

export function getWorkOrderDetail(id: string) {
  return request.get<PaintWorkOrder>(`/paint/work-order/${id}`)
}

export function createWorkOrder(data: CreateWorkOrderDto) {
  return request.post<PaintWorkOrder>('/paint/work-order', data)
}

export function updateWorkOrder(data: UpdateWorkOrderDto) {
  return request.put<PaintWorkOrder>('/paint/work-order', data)
}

export function deleteWorkOrder(id: string) {
  return request.delete(`/paint/work-order/${id}`)
}

export function findDuplicateWorkOrders(orderNo: string, excludeId?: string, settlementMonth?: string) {
  return request.get<PaintWorkOrder[]>(`/paint/work-order/duplicates/${orderNo}`, { params: { ...(excludeId ? { excludeId } : {}), ...(settlementMonth ? { settlementMonth } : {}) } })
}

export function mergeWorkOrders(targetId: string, sourceIds: string[]) {
  return request.post<PaintWorkOrder>('/paint/work-order/merge', { targetId, sourceIds })
}

export function auditWorkOrder(id: string, auditedBy?: string) {
  return request.post<PaintWorkOrder>('/paint/work-order/audit', { id, auditedBy })
}

export function unauditWorkOrder(id: string) {
  return request.post<PaintWorkOrder>(`/paint/work-order/unaudit/${id}`)
}

export function quickCreateWorkOrder(file: File, shopId: string, settlementMonth?: string, enableOcr = true) {
  const formData = new FormData()
  formData.append('file', file)
  formData.append('shopId', shopId)
  formData.append('enableOcr', enableOcr ? 'true' : 'false')
  if (settlementMonth)
    formData.append('settlementMonth', settlementMonth)

  return request.post<PaintWorkOrder>('/paint/work-order/quick-create', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
    timeout: enableOcr ? 120000 : 60000,
  })
}

// OCR 识别（不创建工单，仅返回基础信息）
export function ocrRecognizeImage(file: File, shopId?: string) {
  const formData = new FormData()
  formData.append('file', file)
  if (shopId)
    formData.append('shopId', shopId)

  return request.post<{
    plateNumber: string
    orderNo: string
    customerName: string
    phone: string
    carModel: string
    vin: string
    brand: string
    date: string
    rawText: string
    orderNoValid?: boolean
    orderNoCandidates?: string[]
    vinCorrected?: boolean
    vinOriginal?: string
  }>('/paint/work-order/ocr', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
    timeout: 120000,
  })
}

/** 门店历史部位频次，用于手动选部位按常用排序 */
export function getCategoryFrequency(shopId: string) {
  return request.get<Record<string, number>>('/paint/work-order/category-frequency', {
    params: { shopId },
  })
}

export function uploadWorkOrderImage(orderId: string, file: File, imageType: string = 'BEFORE', thumbnail?: File) {
  const formData = new FormData()
  formData.append('file', file)
  formData.append('imageType', imageType)
  if (thumbnail)
    formData.append('thumbnail', thumbnail)
  return request.post(`/paint/work-order/${orderId}/images`, formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  })
}

export function deleteWorkOrderImage(imageId: string) {
  return request.delete(`/paint/work-order/images/${imageId}`)
}

// ===== 幅数标准 API =====

export function getCategories() {
  return request.get<PaintCategory[]>('/paint/standard-template/categories')
}

export function getShopCategoriesWithStandard(shopId: string) {
  return request.get<PaintStandard[]>(`/paint/standard/shop/${shopId}/categories`)
}

export interface ShopPriceRuleItem {
  categoryId: string
  price: number
  isGift?: boolean
  finalCoefficient?: number | null
  /** 合并统计到的主部位 ID（半喷等部位导出时并入主部位列） */
  mergeToCategoryId?: string | null
  /** 合并比例（0~1，默认 0.5） */
  mergeRatio?: number | null
}

export interface ShopPriceModelRule {
  categoryId: string
  keyword: string
  price: number
  finalCoefficient?: number | null
}

export interface ShopPriceRuleConfig {
  enabled: boolean
  basePaintPrice: number
  ignoreSpecialPaint?: boolean
  autoGenerateOrderNo?: boolean
  allowVinSuffixPlate?: boolean
  showAmount?: boolean
  items: ShopPriceRuleItem[]
  modelRules: ShopPriceModelRule[]
  hasBackup?: boolean
}

export function getShopPriceConfig(shopId: string) {
  return request.get<ShopPriceRuleConfig>(`/paint/standard/shop/${shopId}/price-config`)
}

export function saveShopPriceConfig(shopId: string, data: ShopPriceRuleConfig & { recalcPendingOrders?: boolean }) {
  return request.put<ShopPriceRuleConfig & { recalculatedOrders: number, skippedSealedOrders: number, backupCreated?: boolean }>(
    `/paint/standard/shop/${shopId}/price-config`,
    data,
  )
}

export interface ShopPriceRecalcPreview {
  affectedOrders: number
  skippedSealedOrders: number
  totalPaintDelta: number
  details: Array<{
    orderId: string
    orderNo: string | null
    plateNumber: string | null
    settlementMonth: string | null
    oldTotal: number
    newTotal: number
    delta: number
  }>
}

export function previewShopPriceConfigRecalc(shopId: string, data: ShopPriceRuleConfig) {
  return request.post<ShopPriceRecalcPreview>(
    `/paint/standard/shop/${shopId}/price-config/recalc-preview`,
    data,
  )
}

export function restoreShopPriceConfig(shopId: string) {
  return request.post<{ restoredStandards: number, restoredConfig: boolean }>(
    `/paint/standard/shop/${shopId}/price-config/restore`,
  )
}

/** 添加半喷部位：查找或创建「主部位+半喷」部位分类（仅返回分类，不保存配置） */
export function ensureShopHalfSprayCategory(shopId: string, mainCategoryId: string) {
  return request.post<{ category: { id: string, name: string, code: string }, created: boolean, mergeRatio: number }>(
    `/paint/standard/shop/${shopId}/price-config/half-spray-category`,
    { mainCategoryId },
  )
}

// ===== 特殊车漆 API =====

export function getSpecialPaintList(activeOnly = true, templateId?: string) {
  const params: Record<string, string> = {}
  if (activeOnly)
    params.activeOnly = 'true'
  if (templateId)
    params.templateId = templateId
  return request.get<PaintSpecialPaint[]>('/paint/standard-template/special-paints', {
    params,
  })
}

// ===== 统计 API =====

export function getMonthlyStatistics(settlementMonth?: string, shopId?: string) {
  return request.get<MonthlyStatistics[]>('/paint/statistics/monthly', { params: { settlementMonth, shopId } })
}

export function getCategoryBreakdown(settlementMonth?: string, shopId?: string) {
  return request.get<CategoryBreakdown[]>('/paint/statistics/category', { params: { settlementMonth, shopId } })
}

export function getShopComparison(settlementMonth?: string) {
  return request.get<ShopComparison[]>('/paint/statistics/comparison', { params: { settlementMonth } })
}

export function getYearOverview(year?: number, shopId?: string) {
  return request.get<YearOverview[]>('/paint/statistics/year-overview', { params: { year, shopId } })
}

export function getStatisticsOverview(settlementMonth?: string, shopId?: string) {
  return request.get<StatisticsOverview>('/paint/statistics/overview', { params: { settlementMonth, shopId } })
}

export function getLatestSettlementMonth() {
  return request.get<string | null>('/paint/statistics/latest-month')
}

// ===== 结算 API =====

export function settleWorkOrder(orderId: string, settlementMonth?: string) {
  return request.post<PaintWorkOrder>(`/paint/work-order/${orderId}/settlement`, { settlementMonth })
}

export function unsettleWorkOrder(orderId: string) {
  return request.post<PaintWorkOrder>(`/paint/work-order/${orderId}/unsettle`)
}

export function batchSettleWorkOrders(ids: string[]) {
  return request.post<{ success: number, failed: number, errors: { id: string, message: string }[] }>('/paint/work-order/batch-settle', { ids })
}

export function batchUnsettleWorkOrders(ids: string[]) {
  return request.post<{ success: number, failed: number, errors: { id: string, message: string }[] }>('/paint/work-order/batch-unsettle', { ids })
}

export function setAbnormal(orderId: string, isAbnormal: boolean, abnormalRemark?: string) {
  return request.post(`/paint/work-order/${orderId}/abnormal`, { isAbnormal, abnormalRemark })
}

// ===== 工单号规则 API =====

export interface OrderNoRule {
  pattern: string
  length: number
  description?: string
}

export function fetchOrderNoRules(shopId: string) {
  return request.get<OrderNoRule[]>('/paint/work-order/order-no-rules', { params: { shopId } })
}

// ===== 车辆主数据 API =====

/** 按车牌号查询车辆（工单表单自动填充用） */
export function fetchVehicleByPlate(plateNumber: string) {
  return request.get<PaintVehicle | null>(`/paint/vehicle/by-plate/${encodeURIComponent(plateNumber)}`)
}

/** 查询车辆历史工单 + 统计摘要 */
export function fetchVehicleHistory(
  vehicleId: string,
  params?: { current?: number, size?: number, scope?: 'current_shop' | 'all_shops', shopId?: string },
) {
  return request.get<{ records: PaintWorkOrder[], total: number, summary: VehicleHistorySummary }>(
    `/paint/vehicle/${vehicleId}/history-orders`,
    { params },
  )
}

/** 分页查询车辆（按数据权限过滤） */
export function fetchPaintVehiclePage(params: PageVehicleDto) {
  return request.get<PageResult<PaintVehicle>>('/paint/vehicle/page', { params })
}

/** 新增车辆 */
export function createPaintVehicle(data: CreateVehicleDto) {
  return request.post<PaintVehicle>('/paint/vehicle', data)
}

/** 编辑车辆 */
export function updatePaintVehicle(data: UpdateVehicleDto) {
  return request.put<PaintVehicle>('/paint/vehicle', data)
}

/** 删除车辆（仅解除关联，不删工单） */
export function deletePaintVehicle(id: string) {
  return request.delete(`/paint/vehicle/${id}`)
}

/** 查询车辆详情 */
export function fetchVehicleById(id: string) {
  return request.get<PaintVehicle>(`/paint/vehicle/${id}`)
}

// ===== 图片池 API =====

export function getPendingImagePage(params: PagePendingImageDto) {
  return request.get<PageResult<PaintPendingImage>>('/paint/pending-image/page', { params })
}

export function getPendingImageStatusCounts(shopId?: string, settlementMonth?: string) {
  return request.get<PendingImageStatusCounts>('/paint/pending-image/status-counts', { params: { shopId, settlementMonth } })
}

export function getPendingImageDetail(id: string) {
  return request.get<PaintPendingImage>(`/paint/pending-image/${id}`)
}

export function getPendingImageCandidates(id: string) {
  return request.get<any[]>(`/paint/pending-image/${id}/candidates`)
}

/**
 * 上传单张图片到图片池（同步 OCR + 自动匹配）
 * @param file 图片文件
 * @param shopId 门店 id
 * @param settlementMonth 结算月份（可选）
 * @param source 图片来源：POOL=图片池直接上传（用于匹配已有工单）；CREATE=新建工单时带图上传
 */
export function uploadPendingImage(file: File, shopId: string, settlementMonth?: string, source: 'POOL' | 'CREATE' = 'POOL', thumbnail?: File) {
  const formData = new FormData()
  formData.append('file', file)
  formData.append('shopId', shopId)
  if (settlementMonth)
    formData.append('settlementMonth', settlementMonth)
  formData.append('source', source)
  if (thumbnail)
    formData.append('thumbnail', thumbnail)
  return request.post<PaintPendingImage>('/paint/pending-image/upload', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
    timeout: 120000,
  })
}

export function autoMatchPendingImage(id: string) {
  return request.post<{ status: PendingImageStatus, matchedOrderId?: string, remark?: string }>(`/paint/pending-image/${id}/auto-match`)
}

/** 上传图片直接关联到指定工单（作为 BEFORE 图，不进图片池）。用于创建工单页“直接创建工单”模式。 */
export function uploadPendingImageToOrder(file: File, shopId: string, orderId: string, thumbnail?: File) {
  const formData = new FormData()
  formData.append('file', file)
  formData.append('shopId', shopId)
  formData.append('orderId', orderId)
  if (thumbnail)
    formData.append('thumbnail', thumbnail)
  return request.post<PaintOrderImage>('/paint/pending-image/attach-to-order', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
    timeout: 120000,
  })
}

export function manualMatchPendingImage(id: string, orderId: string) {
  return request.post<PaintPendingImage>(`/paint/pending-image/${id}/match`, { orderId })
}

export function createOrderFromPending(id: string, settlementMonth?: string) {
  return request.post<PaintPendingImage>(`/paint/pending-image/${id}/create-order`, { settlementMonth })
}

/** 人工修正图片池记录的 OCR 识别结果（rematch=true 时保存后立即重新匹配） */
export function correctPendingImageOcr(
  id: string,
  payload: {
    orderNo?: string
    plateNumber?: string
    vin?: string
    carModel?: string
    brand?: string
    customerName?: string
    phone?: string
    date?: string
    settlementMonth?: string
  },
  rematch = true,
) {
  return request.post<{
    id: string
    record: PaintPendingImage | null
    match: { status: PendingImageStatus, matchedOrderId?: string, remark?: string } | null
  }>(`/paint/pending-image/${id}/correct-ocr`, { ...payload, rematch })
}

export function retryOcrPendingImage(id: string) {
  return request.post<PaintPendingImage>(`/paint/pending-image/${id}/retry-ocr`, {}, { timeout: 120000 })
}

export function retryFailedPendingImages(params: { shopId?: string, settlementMonth?: string } = {}) {
  return request.post<{ total: number, retried: number, skipped: number }>('/paint/pending-image/retry-failed', params, { timeout: 120000 })
}

export function deletePendingImage(id: string) {
  return request.delete(`/paint/pending-image/${id}`)
}

// ==================== 工单操作日志 ====================

export interface WorkOrderLogRow {
  id: string
  orderId: string
  orderNo: string
  shopId: string
  userId: string
  username: string
  action: string
  detail: string | null
  ip: string | null
  createdAt: string
}

/** 全局操作日志分页（按账号门店权限过滤） */
export function fetchWorkOrderLogPage(params: { shopId?: string, action?: string, current?: number, size?: number }) {
  return request.get<{ records: WorkOrderLogRow[], total: number, current: number, size: number }>('/paint/work-order-log/page', { params })
}

/** 某工单的操作流水 */
export function fetchWorkOrderLogs(orderId: string) {
  return request.get<WorkOrderLogRow[]>(`/paint/work-order-log/by-order/${orderId}`)
}
