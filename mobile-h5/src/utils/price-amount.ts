import { isSuperAdmin } from '@/utils/permission'

/** 元价设置产值金额：仅超级管理员可见且门店 showAmount 开启时展示 */

export function isShopAmountEnabled(priceRuleConfig?: string | null): boolean {
  try {
    const cfg = priceRuleConfig ? JSON.parse(priceRuleConfig) : null
    return Boolean(cfg?.enabled && cfg?.showAmount !== false)
  } catch {
    return false
  }
}

export function canViewShopAmount(shopId?: string | null, shops?: Array<{ id: string; priceRuleConfig?: string | null }>): boolean {
  if (!isSuperAdmin()) return false
  const shop = (shops || []).find(s => s.id === shopId)
  if (!shop) return true // 找不到门店缓存时（超管）允许由金额字段是否存在决定展示
  return isShopAmountEnabled(shop.priceRuleConfig)
}

export function formatMoney(v: number | string | null | undefined): string {
  if (v === null || v === undefined || v === '' || Number.isNaN(Number(v))) return '—'
  return `¥${Number(v).toFixed(2)}`
}

export function previewItemsAmount(priceConfig: any, items: any[], carModel?: string | null): number {
  if (!priceConfig?.enabled || !Array.isArray(items)) return 0
  const itemRules: any[] = priceConfig.items || []
  const modelRules: any[] = priceConfig.modelRules || []
  const cm = (carModel || '').replace(/\s+/g, '').toLowerCase()
  let cents = 0
  for (const it of items) {
    const catId = it.categoryId
    if (!catId) continue
    if (it.quantity !== undefined && it.quantity !== null && Number(it.quantity) <= 0 && it.overrideAmount == null) continue
    const rule = itemRules.find(r => r.categoryId === catId)
    if (rule?.isGift) continue
    let price = rule ? Number(rule.price) || 0 : 0
    if (cm && modelRules.length) {
      const hit = modelRules.find(
        r => r.categoryId === catId && r.keyword && cm.includes(String(r.keyword).replace(/\s+/g, '').toLowerCase()),
      )
      if (hit) price = Number(hit.price) || 0
    }
    const manual = it.overrideAmount
    const lineAmount =
      manual !== null && manual !== undefined && manual !== '' && Number.isFinite(Number(manual))
        ? Number(manual)
        : price * (Number(it.quantity) || 0)
    cents += Math.round(lineAmount * 100)
  }
  return Math.round(cents) / 100
}
