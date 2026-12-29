import type { CreateWorkOrderItemDto, PaintSpecialPaint, PaintStandard } from '@/api/types/paint'
import { computeItemPaintCount, resolveStandardForCarModel } from '@/utils/paint-count'

/** 详情页基础状态判断与展示纯函数（从 detail.vue 抽出，便于复用与单测） */

export function isUnauditedStatus(status?: string): boolean {
  return status === 'DRAFT' || status === 'PENDING'
}

export function isAuditedStatus(status?: string): boolean {
  return status === 'AUDITED'
}

export function isAbnormalStatus(status?: string): boolean {
  return status === 'ABNORMAL'
}

export function viewSpecialPaintText(item: { specialPaint?: { name?: string, multiplier?: string | number | null } | null } | null | undefined): string {
  const sp = item?.specialPaint
  if (!sp?.name)
    return ''
  return sp.multiplier !== undefined && sp.multiplier !== null ? `${sp.name} ×${sp.multiplier}` : sp.name
}

export function formatDate(dateStr: string): string {
  if (!dateStr)
    return ''
  return dateStr.slice(0, 10)
}

const LOG_ACTION_LABEL: Record<string, string> = {
  CREATE: '创建',
  IMPORT: 'Excel 导入',
  UPDATE: '编辑',
  DELETE: '删除',
  AUDIT: '审核',
  UNAUDIT: '取消审核',
  SETTLE: '结算',
  UNSETTLE: '取消结算',
  VOID: '作废',
  UNVOID: '恢复作废',
  ABNORMAL: '标记异常',
  UNABNORMAL: '取消异常',
  REWORK: '返工标记',
  MERGE: '合并',
  ITEM_ADD: '添加部位',
  ITEM_DEL: '删除部位',
  IMAGE_ADD: '上传图片',
  IMAGE_DEL: '删除图片',
  MATCH: '图片归类',
  OCR_CORRECT: 'OCR 修正',
}

export function logActionLabel(action: string): string {
  return LOG_ACTION_LABEL[action] || action
}

export function formatLogTime(createdAt: string): string {
  const d = new Date(createdAt)
  if (Number.isNaN(d.getTime()))
    return createdAt
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function getItemAutoPaintCount(
  item: CreateWorkOrderItemDto,
  standards: PaintStandard[],
  specialPaints: PaintSpecialPaint[],
  carModel?: string | null,
): number {
  if (!item.quantity || item.quantity <= 0)
    return 0
  const std = standards.find(s => s.categoryId === item.categoryId)
  return computeItemPaintCount(item, std, specialPaints, carModel)
}

export function isPaintOverridden(item: CreateWorkOrderItemDto): boolean {
  return item.overridePaintCount !== undefined && item.overridePaintCount !== null
}

export function getItemNewPartAddition(item: CreateWorkOrderItemDto, standards: PaintStandard[]): number {
  const std = standards.find(s => s.categoryId === item.categoryId)
  return Number(std?.newPartAddition) || 0
}

export function addEditItemNewPart(item: CreateWorkOrderItemDto): void {
  if (!item.quantity || item.quantity <= 0)
    return
  item.newPartQuantity = 1
}

/** 幅数算式说明：系数×数量 + 新件加成，再乘特殊车漆倍率 */
export function buildItemFormula(
  item: CreateWorkOrderItemDto,
  standards: PaintStandard[],
  specialPaints: PaintSpecialPaint[],
  carModel?: string | null,
): string {
  if (!item.quantity || item.quantity <= 0)
    return ''
  const std = resolveStandardForCarModel(standards.find(s => s.categoryId === item.categoryId), carModel)
  if (!std)
    return ''
  const num = (v: number) => String(Number(v.toFixed(2)))
  const parts: string[] = [`${num(Number(std.coefficient) || 0)}×${item.quantity}`]
  const addition = Number(std.newPartAddition) || 0
  if ((item.newPartQuantity || 0) > 0 && addition > 0)
    parts.push(`+ 新件${item.newPartQuantity}×${num(addition)}`)
  const sp = specialPaints.find(s => s.id === item.specialPaintId)
  if (sp && Number(sp.multiplier) && Number(sp.multiplier) !== 1)
    parts.push(`× ${num(Number(sp.multiplier))}`)
  if (parts.length === 1 && item.quantity <= 1)
    return ''
  return parts.join(' ')
}

export function shouldShowItemFoot(
  item: CreateWorkOrderItemDto,
  standards: PaintStandard[],
  specialPaints: PaintSpecialPaint[],
): boolean {
  if (isPaintOverridden(item))
    return true
  if (specialPaints.length > 0 && item.quantity > 0)
    return true
  const hasNewPart = (item.newPartQuantity || 0) > 0 && getItemNewPartAddition(item, standards) > 0
  const sp = specialPaints.find(s => s.id === item.specialPaintId)
  return hasNewPart || Boolean(sp && Number(sp.multiplier) && Number(sp.multiplier) !== 1)
}

export function formatSpecialPaintName(specialPaintId: string | undefined, specialPaints: PaintSpecialPaint[]): string {
  if (!specialPaintId)
    return '无'
  const sp = specialPaints.find(s => s.id === specialPaintId)
  return sp ? `${sp.name} x${sp.multiplier}` : '无'
}
