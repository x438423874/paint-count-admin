import type { PaintOrderStatus } from '@/service/api';

/**
 * 工单状态（PaintOrderStatus）统一映射
 *
 * 原先 work-order(index, detail-modal) / vehicle-history-drawer / seal / adjustment 各自维护一份 状态 -> 文案/tag颜色 映射，已出现多处口径漂移：
 * PENDING 的颜色在 vehicle-history 是 info 其余是 warning；AUDITED/SETTLED 的颜色在 work-order/index 与 seal 相反；adjustment 甚至把 DRAFT
 * 的文案 写成了「待审核」。此处统一定义（与移动端 H5 的 order-status 常量口径一致）， 全端共用。
 */

type TagType = 'default' | 'primary' | 'info' | 'success' | 'warning' | 'error';

/** 清漆状态胶囊色（唯一 6 种：灰 / 橙 / 蓝 / 绿 / 红） */
export type PaintStatusTone = 'gray' | 'orange' | 'blue' | 'green' | 'red';

/** NaiveUI NTag 的 type（保留兼容；作废归灰，不再用红色） */
export const PAINT_ORDER_STATUS_TAG_TYPE: Record<string, TagType> = {
  DRAFT: 'default',
  PENDING: 'warning',
  AUDITED: 'info',
  SETTLED: 'success',
  ABNORMAL: 'error',
  VOID: 'default',
  /** 后端遗留状态，兜底保留 */
  COMPLETED: 'success'
};

/** 清漆状态胶囊：草稿灰 / 待审核橙 / 已审核蓝 / 已结算绿 / 异常红 / 作废灰 */
export const PAINT_ORDER_STATUS_TONE: Record<string, PaintStatusTone> = {
  DRAFT: 'gray',
  PENDING: 'orange',
  AUDITED: 'blue',
  SETTLED: 'green',
  ABNORMAL: 'red',
  VOID: 'gray',
  COMPLETED: 'green'
};

/** 完整文案 */
export const PAINT_ORDER_STATUS_LABEL: Record<string, string> = {
  DRAFT: '草稿',
  PENDING: '待审核',
  AUDITED: '已审核',
  SETTLED: '已结算',
  ABNORMAL: '异常',
  VOID: '作废',
  COMPLETED: '已完成'
};

/** tag 颜色，未识别状态回退 default */
export function getPaintOrderStatusTagType(status?: string | null): TagType {
  return PAINT_ORDER_STATUS_TAG_TYPE[status || ''] || 'default';
}

/** 文案，未识别状态回退状态码本身 */
export function getPaintOrderStatusLabel(status?: string | null): string {
  if (!status) return '-';
  return PAINT_ORDER_STATUS_LABEL[status] || status;
}

/** 兼容旧用法：PaintOrderStatus 全量映射的文案表 */
export const paintOrderStatusLabel: Record<PaintOrderStatus, string> = {
  DRAFT: '草稿',
  PENDING: '待审核',
  AUDITED: '已审核',
  SETTLED: '已结算',
  ABNORMAL: '异常',
  VOID: '作废'
};

/** 状态胶囊色，未识别回退 gray */
export function getPaintOrderStatusTone(status?: string | null): PaintStatusTone {
  return PAINT_ORDER_STATUS_TONE[status || ''] || 'gray';
}

/** 图片池状态（清漆口径：待匹配 / 待确认 / 已归类 / 失败） */
export const PENDING_IMAGE_STATUS_LABEL: Record<string, string> = {
  PENDING: '待匹配',
  NEEDS_REVIEW: '待确认',
  MATCHED: '已归类',
  MANUAL: '已归类',
  FAILED: '识别失败'
};

export const PENDING_IMAGE_STATUS_TONE: Record<string, PaintStatusTone> = {
  PENDING: 'orange',
  NEEDS_REVIEW: 'blue',
  MATCHED: 'green',
  MANUAL: 'green',
  FAILED: 'red'
};

export function getPendingImageStatusLabel(status?: string | null): string {
  if (!status) return '-';
  return PENDING_IMAGE_STATUS_LABEL[status] || status;
}

export function getPendingImageStatusTone(status?: string | null): PaintStatusTone {
  return PENDING_IMAGE_STATUS_TONE[status || ''] || 'gray';
}
