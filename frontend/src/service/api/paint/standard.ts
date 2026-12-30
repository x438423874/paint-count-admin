import { request } from '../../request';
import type { PaintItemCategory, PaintSpecialPaint, PaintStandard, PaintStandardTemplate } from './types';

// ==================== 幅数标准 API ====================

export function fetchPaintCategoryList() {
  return request<PaintItemCategory[]>({
    url: '/paint/standard-template/categories',
    method: 'get'
  });
}

export function fetchShopCategoriesWithStandard(shopId: string) {
  return request<(PaintItemCategory & { standard?: PaintStandard })[]>({
    url: `/paint/standard/shop/${shopId}/categories`,
    method: 'get'
  });
}

export interface ShopPriceRuleItem {
  categoryId: string;
  price: number;
  isGift?: boolean;
  /** 最终幅数（系数），null/空 则用参考幅数 */
  finalCoefficient?: number | null;
  /** 合并统计到的主部位 ID（半喷等部位导出时不单独成列，按比例并入主部位列） */
  mergeToCategoryId?: string | null;
  /** 合并比例（0~1，默认 0.5） */
  mergeRatio?: number | null;
}

export interface ShopPriceModelRule {
  categoryId: string;
  keyword: string;
  price: number;
  /** 最终幅数（系数），null/空 则用参考幅数 */
  finalCoefficient?: number | null;
}

export interface ShopPriceRuleConfig {
  enabled: boolean;
  basePaintPrice: number;
  ignoreSpecialPaint?: boolean;
  autoGenerateOrderNo?: boolean;
  allowVinSuffixPlate?: boolean;
  /** 是否显示产值金额（仅超管可见，关闭后所有人隐藏） */
  showAmount?: boolean;
  items: ShopPriceRuleItem[];
  modelRules: ShopPriceModelRule[];
  /** 是否存在首次启用价格换算前的门店系数备份 */
  hasBackup?: boolean;
}

export function fetchShopPriceConfig(shopId: string) {
  return request<ShopPriceRuleConfig>({
    url: `/paint/standard/shop/${shopId}/price-config`,
    method: 'get'
  });
}

export function saveShopPriceConfig(shopId: string, data: ShopPriceRuleConfig & { recalcPendingOrders?: boolean }) {
  return request<
    ShopPriceRuleConfig & { recalculatedOrders: number; skippedSealedOrders: number; backupCreated?: boolean }
  >({
    url: `/paint/standard/shop/${shopId}/price-config`,
    method: 'put',
    data
  });
}

export interface ShopPriceRecalcPreview {
  affectedOrders: number;
  skippedSealedOrders: number;
  totalPaintDelta: number;
  details: Array<{
    orderId: string;
    orderNo: string | null;
    plateNumber: string | null;
    settlementMonth: string | null;
    oldTotal: number;
    newTotal: number;
    delta: number;
  }>;
}

export function previewShopPriceConfigRecalc(shopId: string, data: ShopPriceRuleConfig) {
  return request<ShopPriceRecalcPreview>({
    url: `/paint/standard/shop/${shopId}/price-config/recalc-preview`,
    method: 'post',
    data
  });
}

export function restoreShopPriceConfig(shopId: string) {
  return request<{ restoredStandards: number; restoredConfig: boolean }>({
    url: `/paint/standard/shop/${shopId}/price-config/restore`,
    method: 'post'
  });
}

export interface ShopHalfSprayCategoryResult {
  category: { id: string; name: string; code: string };
  created: boolean;
  /** 默认合并比例（半喷 0.5） */
  mergeRatio: number;
}

/** 添加半喷部位：查找或创建「主部位+半喷」部位分类（仅返回分类，不保存配置） */
export function ensureShopHalfSprayCategory(shopId: string, mainCategoryId: string) {
  return request<ShopHalfSprayCategoryResult>({
    url: `/paint/standard/shop/${shopId}/price-config/half-spray-category`,
    method: 'post',
    data: { mainCategoryId }
  });
}

// ==================== 部位管理 ====================

export function createPaintCategory(data: { name: string; code: string; sortOrder?: number; isSpecial?: boolean }) {
  return request<PaintItemCategory>({
    url: '/paint/standard-template/categories',
    method: 'post',
    data
  });
}

export function updatePaintCategory(
  id: string,
  data: { name?: string; code?: string; sortOrder?: number; isSpecial?: boolean }
) {
  return request<PaintItemCategory>({
    url: `/paint/standard-template/categories/${id}`,
    method: 'put',
    data
  });
}

export function deletePaintCategory(id: string) {
  return request({
    url: `/paint/standard-template/categories/${id}`,
    method: 'delete'
  });
}

// ==================== 标准模板 ====================

export function fetchStandardTemplateList() {
  return request<PaintStandardTemplate[]>({
    url: '/paint/standard-template/list',
    method: 'get'
  });
}

export function fetchStandardTemplateById(id: string) {
  return request<PaintStandardTemplate>({
    url: `/paint/standard-template/${id}`,
    method: 'get'
  });
}

export function createStandardTemplate(data: {
  name: string;
  description?: string;
  version?: string;
  items?: {
    categoryId: string;
    coefficient: number;
    newPartAddition?: number;
    alias?: string;
    specialPaintId?: string;
  }[];
}) {
  return request<PaintStandardTemplate>({
    url: '/paint/standard-template',
    method: 'post',
    data
  });
}

export function updateStandardTemplate(data: {
  id: string;
  name?: string;
  description?: string;
  version?: string;
  isActive?: boolean;
  items?: {
    categoryId: string;
    coefficient: number;
    newPartAddition?: number;
    alias?: string;
    specialPaintId?: string;
  }[];
}) {
  return request<PaintStandardTemplate>({
    url: '/paint/standard-template',
    method: 'put',
    data
  });
}

export function deleteStandardTemplate(id: string) {
  return request({
    url: `/paint/standard-template/${id}`,
    method: 'delete'
  });
}

export function applyTemplateToShop(templateId: string, shopId: string) {
  return request({
    url: '/paint/standard-template/apply',
    method: 'post',
    data: { templateId, shopId }
  });
}

// ==================== 特殊车漆（通过标准模板管理） ====================

export function fetchSpecialPaintList(templateId?: string, activeOnly?: boolean) {
  const params: any = {};
  if (templateId) params.templateId = templateId;
  if (activeOnly) params.activeOnly = 'true';
  return request<PaintSpecialPaint[]>({
    url: '/paint/standard-template/special-paints',
    method: 'get',
    params
  });
}

export function createSpecialPaint(data: {
  templateId: string;
  name: string;
  multiplier: number;
  description?: string;
  isActive?: boolean;
}) {
  return request<PaintSpecialPaint>({
    url: '/paint/standard-template/special-paint',
    method: 'post',
    data
  });
}

export function deleteSpecialPaint(id: string) {
  return request({
    url: `/paint/standard-template/special-paint/${id}`,
    method: 'delete'
  });
}
