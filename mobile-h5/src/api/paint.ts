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
  return request.get<{ total: number, pending: number, audited: number, settled: number }>('/paint/work-order/status-counts', { params: { shopId, settlementMonth } })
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

/** OCR 识别模式：basic 仅基础资料 / items 仅部位 / all 全部 */
export type OcrMode = 'basic' | 'items' | 'all'

export function quickCreateWorkOrder(file: File, shopId: string, settlementMonth?: string, enableOcr = true, ocrMode: OcrMode = 'all') {
  const formData = new FormData()
  formData.append('file', file)
  formData.append('shopId', shopId)
  formData.append('enableOcr', enableOcr ? 'true' : 'false')
  formData.append('ocrMode', ocrMode)
  if (settlementMonth)
    formData.append('settlementMonth', settlementMonth)

  return request.post<PaintWorkOrder>('/paint/work-order/quick-create', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
    timeout: enableOcr ? 120000 : 60000,
  })
}

// OCR 识别（不创建工单，仅返回识别结果）
export function ocrRecognizeImage(file: File, shopId?: string, ocrMode: OcrMode = 'all') {
  const formData = new FormData()
  formData.append('file', file)
  if (shopId)
    formData.append('shopId', shopId)
  formData.append('ocrMode', ocrMode)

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
    items?: {
      categoryId?: string
      matchedName: string
      rawText: string
      quantity: number
      newPartQuantity: number
      matched: boolean
      matchSource?: string
      replacement?: boolean
      newPartAddition?: number
      suggestions?: {
        categoryId: string
        name: string
        score: number
        reason: string
      }[]
    }[]
  }>('/paint/work-order/ocr', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
    timeout: 120000,
  })
}

/** L3：门店历史部位频次，用于常用部位排序与歧义候选排序 */
export function getCategoryFrequency(shopId: string) {
  return request.get<Record<string, number>>('/paint/work-order/category-frequency', {
    params: { shopId },
  })
}

/** L5：人工把图上原文改判为正确部位，写入学习表供下次识别优先命中 */
export function submitOcrCorrection(data: { shopId: string, rawText: string, categoryId: string }) {
  return request.post('/paint/work-order/ocr-correction', data)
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

// ==================== OCR 部位映射（门店专属称呼 → 系统部位） ====================

export interface OcrAliasRow {
  id: string
  shopId: string
  shopName: string
  rawText: string
  categoryId: string
  categoryName: string
  hitCount: number
  confirmCount: number
  status: string
  updatedAt: string
}

/** 门店映射分页（超管全店，门店用户限本店） */
export function fetchOcrAliasPage(params: { shopId?: string, keyword?: string, current?: number, size?: number }) {
  return request.get<{ records: OcrAliasRow[], total: number, current: number, size: number }>('/paint/ocr-alias/page', { params })
}

/** 新增/覆盖门店映射（超管或本店管理员） */
export function upsertOcrAlias(data: { shopId: string, rawText: string, categoryId: string }) {
  return request.post<OcrAliasRow>('/paint/ocr-alias', data)
}

/** 更新映射 */
export function updateOcrAlias(id: string, data: { rawText?: string, categoryId?: string }) {
  return request.put<OcrAliasRow>(`/paint/ocr-alias/${id}`, data)
}

/** 删除映射 */
export function deleteOcrAlias(id: string) {
  return request.delete(`/paint/ocr-alias/${id}`)
}
