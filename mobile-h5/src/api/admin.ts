import request from '@/utils/request'

// ============================================================
// 超管管理中心 API（仅超级管理员在 H5 调用；后端另有权限拦截）
// ============================================================

export interface PageWrap<T> {
  records: T[]
  total: number
  current: number
  size: number
}

// -------------------- 月度对账 & 封单 --------------------

export type ReconcileItemType = 'matched' | 'diff' | 'missing_in_system' | 'extra_in_system' | 'duplicate' | 'voided'

export interface ReconcileSummary {
  excelTotal: number
  systemTotal: number
  diff: number
  excelCount: number
  systemCount: number
  matchedCount: number
  diffCount: number
  missingInSystemCount: number
  extraInSystemCount: number
  duplicateCount: number
  reworkExcludedCount?: number
  reworkExcludedPaintCount?: number
  voidedCount?: number
}

export interface ReconcileItem {
  id?: string
  type: ReconcileItemType
  orderNo: string
  plateNumber: string
  excelPaintCount?: number
  systemPaintCount?: number
  diff?: number
  status?: string
  systemRemark?: string | null
  remark?: string
  source?: 'excel' | 'system'
  count?: number
  isRework?: boolean | null
  reworkRemark?: string | null
  voidReason?: string | null
}

export interface ReconcileResult {
  summary: ReconcileSummary
  items: ReconcileItem[]
}

export interface SealStatusInfo {
  id: string | null
  shopId: string
  month: string
  isSealed: boolean
  sealedAt: string | null
  sealedBy: string | null
  stats?: {
    orderCount: number
    totalPaintCount: number
    reworkCount: number
  }
}

export function reconcileWorkOrderExcel(file: File, shopId: string, settlementMonth: string) {
  const fd = new FormData()
  fd.append('file', file)
  fd.append('shopId', shopId)
  fd.append('settlementMonth', settlementMonth)
  return request.post<ReconcileResult>('/paint/work-order/reconcile', fd, {
    headers: { 'Content-Type': undefined },
    timeout: 120000,
  })
}

export function getSealStatus(shopId: string, month: string) {
  return request.get<SealStatusInfo>('/paint/seal/status', { params: { shopId, month } })
}

export function sealSettlementMonth(shopId: string, month: string, force = false) {
  return request.post('/paint/seal/seal', { shopId, month, force })
}

export function unsealSettlementMonth(shopId: string, month: string) {
  return request.post('/paint/seal/unseal', { shopId, month })
}

// -------------------- 部位 & 特殊车漆 & 标准模板 --------------------

export interface AdminCategory {
  id: string
  name: string
  code: string
  sortOrder: number
  isSpecial: boolean
  shopId?: string | null
}

export interface AdminSpecialPaint {
  id: string
  templateId?: string | null
  name: string
  multiplier: number | string
  description?: string | null
  isActive: boolean
}

export interface TemplateItemInput {
  categoryId: string
  coefficient: number
  newPartAddition?: number
  alias?: string | null
  specialPaintId?: string | null
}

export interface AdminTemplateItem extends TemplateItemInput {
  id?: string
  category?: AdminCategory
  specialPaint?: AdminSpecialPaint | null
}

export interface AdminTemplate {
  id: string
  name: string
  description?: string | null
  version?: string | null
  isActive: boolean
  items?: AdminTemplateItem[]
  _count?: { shops: number, items: number }
}

export function fetchCategoriesAdmin() {
  return request.get<AdminCategory[]>('/paint/standard-template/categories')
}

export function createCategory(data: { name: string, code: string, sortOrder?: number, isSpecial?: boolean }) {
  return request.post<AdminCategory>('/paint/standard-template/categories', data)
}

export function updateCategory(id: string, data: { name?: string, code?: string, sortOrder?: number, isSpecial?: boolean }) {
  return request.put<AdminCategory>(`/paint/standard-template/categories/${id}`, data)
}

export function deleteCategory(id: string) {
  return request.delete(`/paint/standard-template/categories/${id}`)
}

export function fetchSpecialPaints(templateId?: string) {
  return request.get<AdminSpecialPaint[]>('/paint/standard-template/special-paints', {
    params: templateId ? { templateId } : {},
  })
}

export function createSpecialPaint(data: { templateId: string, name: string, multiplier: number, description?: string, isActive?: boolean }) {
  return request.post<AdminSpecialPaint>('/paint/standard-template/special-paint', data)
}

export function updateSpecialPaint(data: { id: string, name?: string, multiplier?: number, description?: string, isActive?: boolean }) {
  return request.put<AdminSpecialPaint>('/paint/standard-template/special-paint', data)
}

export function deleteSpecialPaint(id: string) {
  return request.delete(`/paint/standard-template/special-paint/${id}`)
}

export function fetchTemplates() {
  return request.get<AdminTemplate[]>('/paint/standard-template/list')
}

export function fetchTemplateDetail(id: string) {
  return request.get<AdminTemplate>(`/paint/standard-template/${id}`)
}

export function createTemplate(data: { name: string, description?: string, version?: string, items?: TemplateItemInput[] }) {
  return request.post<AdminTemplate>('/paint/standard-template', data)
}

export function updateTemplate(data: { id: string, name?: string, description?: string, version?: string, isActive?: boolean, items?: TemplateItemInput[] }) {
  return request.put<AdminTemplate>('/paint/standard-template', data)
}

export function deleteTemplate(id: string) {
  return request.delete(`/paint/standard-template/${id}`)
}

// -------------------- 门店基础设置 & 工单号规则 --------------------

export interface AdminShop {
  id: string
  name: string
  code: string
  brand: string
  address?: string | null
  phone?: string | null
  status?: string
  standardTemplateId?: string | null
  standardTemplate?: { id: string, name: string } | null
}

export interface OrderNoRule {
  pattern: string
  length: number
  description?: string
}

export function fetchShopPageAdmin(params: { current?: number, size?: number, name?: string, brand?: string }) {
  return request.get<PageWrap<AdminShop>>('/paint/shop/page', { params })
}

export function createShop(data: { name: string, code: string, brand: string, address?: string, phone?: string, standardTemplateId?: string }) {
  return request.post('/paint/shop', data)
}

export function updateShop(data: { id: string, name?: string, brand?: string, address?: string, phone?: string, standardTemplateId?: string }) {
  return request.put('/paint/shop', data)
}

export function getOrderNoRules(shopId: string) {
  return request.get<OrderNoRule[]>('/paint/work-order/order-no-rules', { params: { shopId } })
}

export function saveOrderNoRules(shopId: string, rules: OrderNoRule[]) {
  return request.post('/paint/work-order/order-no-rules', { shopId, rules })
}

export function analyzeOrderNoRules(shopId: string) {
  return request.post<OrderNoRule[]>('/paint/work-order/analyze-order-no-rules', { shopId })
}

// -------------------- 用户 / 角色 / 门店绑定 --------------------

export interface AdminUserShopRef {
  shopId: string
  shopName: string
  startAt?: string | null
  endAt?: string | null
}

export interface AdminUser {
  id: string
  username: string
  realName?: string | null
  phoneNumber?: string | null
  email?: string | null
  avatar?: string | null
  domain?: string
  status?: string
  roles?: string[]
  shops?: AdminUserShopRef[]
}

export interface AdminRole {
  id: string
  code: string
  name: string
  description?: string | null
  status?: string
}

export interface BoundShopItem {
  id: string
  name: string
  code: string
  tenureId?: string
  startAt?: string | null
  endAt?: string | null
}

export async function fetchUsers(params?: { current?: number, size?: number, username?: string, realName?: string }) {
  // 后端 PageDto size 上限 100；未指定精确搜索时自动翻页拉全量（上限 2000 人保护）
  if (params?.size || params?.username || params?.realName) {
    const size = Math.min(Math.max(Number(params?.size || 100), 1), 100)
    return request.get<PageWrap<AdminUser>>('/user', { params: { ...params, current: 1, size } })
  }
  const first = await request.get<PageWrap<AdminUser>>('/user', { params: { current: 1, size: 100 } })
  const total = Number(first?.total || 0)
  const records = [...(first?.records || [])]
  const maxPages = Math.min(Math.ceil(total / 100), 20)
  if (maxPages > 1) {
    const rest = await Promise.all(
      Array.from({ length: maxPages - 1 }, (_, i) =>
        request.get<PageWrap<AdminUser>>('/user', { params: { current: i + 2, size: 100 } })),
    )
    rest.forEach(r => records.push(...(r?.records || [])))
  }
  return { ...(first as PageWrap<AdminUser>), records }
}

export function createUser(data: { username: string, password: string, domain?: string, realName?: string, phoneNumber?: string, email?: string }) {
  return request.post('/user', { domain: 'built-in', ...data })
}

export function updateUser(data: { id: string, username: string, realName?: string | null, phoneNumber?: string | null, email?: string | null, password?: string }) {
  return request.put('/user', data)
}

export function deleteUser(id: string) {
  return request.delete(`/user/${id}`)
}

export function fetchRoles() {
  return request.get<PageWrap<AdminRole>>('/role', { params: { current: 1, size: 100 } })
}

export function fetchUserRoleIds(userId: string) {
  return request.get<string[]>(`/authorization/user-roles/${userId}`)
}

export function assignUserRoles(userId: string, roleIds: string[]) {
  return request.post('/authorization/assign-user-roles', { userId, roleIds })
}

export function fetchUserBoundShops(userId: string) {
  return request.get<BoundShopItem[]>(`/paint/user-shop/user/${userId}`)
}

export function bindUserShops(userId: string, shopIds: string[]) {
  return request.put(`/paint/user-shop/user/${userId}`, { shopIds })
}
