/**
 * 工单状态（PaintOrderStatus）统一映射
 *
 * 原先 index / work-order(index) / work-order(detail) / vehicle-history
 * 各自维护一份 status -> 文案/颜色/图标 的映射表，改一处容易漏掉其余，
 * 且已出现「待审核 vs 待审」这类文案不一致。此处统一定义，全端共用。
 *
 * 状态色统一走 orderStatusTone()（清漆四种信号色 + 中性灰），
 * 不再维护独立的十六进制色表（原 ORDER_STATUS_COLOR 已删除，F05）。
 */

/** 清漆状态色 tone（与 docs/H5-UI-清漆设计方案.md 3.2 一一对应） */
export type OrderStatusTone = 'orange' | 'blue' | 'green' | 'red' | 'gray'

/** 状态 -> tone 映射 */
export const ORDER_STATUS_TONE: Record<string, OrderStatusTone> = {
  DRAFT: 'gray',
  PENDING: 'orange',
  AUDITED: 'blue',
  SETTLED: 'green',
  ABNORMAL: 'red',
  VOID: 'gray',
}

/** vant Tag 的 type（仅作为 Vant 组件兜底；页面一律用 .pill.{tone} 自绘胶囊） */
export const ORDER_STATUS_TAG_TYPE: Record<string, string> = {
  DRAFT: 'default',
  PENDING: 'warning',
  AUDITED: 'primary',
  SETTLED: 'success',
  ABNORMAL: 'danger',
  VOID: 'default',
}

/** 完整文案（列表、详情等空间充足处） */
export const ORDER_STATUS_LABEL: Record<string, string> = {
  DRAFT: '草稿',
  PENDING: '待审核',
  AUDITED: '已审核',
  SETTLED: '已结算',
  ABNORMAL: '异常',
  VOID: '作废',
}

/** 短文案（空间受限处，如车辆历史工单卡片） */
export const ORDER_STATUS_SHORT_LABEL: Record<string, string> = {
  DRAFT: '草稿',
  PENDING: '待审',
  AUDITED: '已审',
  SETTLED: '已结',
  ABNORMAL: '异常',
  VOID: '作废',
}

/** 详情页状态 banner 的 CSS class 后缀 */
export const ORDER_STATUS_CLASS: Record<string, string> = {
  DRAFT: 'draft',
  PENDING: 'pending',
  AUDITED: 'audited',
  SETTLED: 'settled',
  ABNORMAL: 'abnormal',
  VOID: 'void',
}

/** vant 图标名 */
export const ORDER_STATUS_ICON: Record<string, string> = {
  DRAFT: 'notes-o',
  PENDING: 'clock-o',
  AUDITED: 'success',
  SETTLED: 'balance-o',
  ABNORMAL: 'warning-o',
  VOID: 'cross',
}

/** 状态文案；未知/空返回原值或 '-' */
export function orderStatusLabel(status?: string, short = false): string {
  const map = short ? ORDER_STATUS_SHORT_LABEL : ORDER_STATUS_LABEL
  return map[status || ''] || status || '-'
}

/** 状态语义 tone：替代原 orderStatusColor()，页面用 .pill.{tone} / 左侧状态条 */
export function orderStatusTone(status?: string): OrderStatusTone {
  return ORDER_STATUS_TONE[status || ''] || 'gray'
}

/** vant Tag type */
export function orderStatusTagType(status?: string): string {
  return ORDER_STATUS_TAG_TYPE[status || ''] || 'default'
}

/** banner CSS class 后缀 */
export function orderStatusClass(status?: string): string {
  return ORDER_STATUS_CLASS[status || ''] || 'pending'
}

/** vant 图标名 */
export function orderStatusIcon(status?: string): string {
  return ORDER_STATUS_ICON[status || ''] || 'clock-o'
}
