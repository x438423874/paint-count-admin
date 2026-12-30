import { BadRequestException } from '@nestjs/common';

import { roundHalfUp } from './paint-calculation';

/** 按元价换算幅数标准：普通部位价格项 */
export interface PriceRuleItemInput {
  categoryId: string;
  /** 元价（元/部位），赠送时为 0 */
  price: number;
  /** 是否赠送（赠送参考系数为 0，但建单下拉可选；如填了最终幅数仍按最终幅数） */
  isGift?: boolean;
  /** 最终幅数（系数）：实际给师傅结算的幅数标准，留空/null 则使用参考幅数（单价÷默认金额） */
  finalCoefficient?: number | null;
  /**
   * 合并统计到的主部位 ID（如「前后杠半喷」→「前后杠」）。
   * 仅影响 Excel 导出：该部位不单独成列，数量 × mergeRatio 后并入主部位列；建单、算幅、金额均按本部位自身系数计算。
   */
  mergeToCategoryId?: string;
  /** 合并比例（0~1，默认 0.5）：半喷为 0.5，导出时主部位列按「数量 × 比例」累计 */
  mergeRatio?: number;
}

/** 导出合并统计规则 */
export interface PriceMergeRule {
  mergeToCategoryId: string;
  mergeRatio: number;
}

/** 车型专属价格规则（如全车喷漆按具体车型一口价/台） */
export interface PriceModelRuleInput {
  categoryId: string;
  /** 车型关键词（工单 carModel 包含即命中，忽略空格与大小写） */
  keyword: string;
  /** 元价（元/台 或 元/件） */
  price: number;
  /** 最终幅数（系数）：留空/null 则用 price ÷ 默认金额 */
  finalCoefficient?: number | null;
}

/** 门店「按元价换算幅数标准」配置（存于 PaintShop.priceRuleConfig） */
export interface ShopPriceRuleConfig {
  enabled: boolean;
  /** 默认金额（元/幅），默认 165 */
  basePaintPrice: number;
  /** 是否忽略特殊车漆（开启后算幅不使用特殊漆倍数，建单接口也不返回特殊漆配置） */
  ignoreSpecialPaint?: boolean;
  /** 无原厂工单号：建单未填工单号时自动生成唯一工单号 */
  autoGenerateOrderNo?: boolean;
  /** 车牌栏允许填写车架尾号（6~8 位纯字母数字，排除标准车牌格式） */
  allowVinSuffixPlate?: boolean;
  /** 价格换算挂钩同步的标准模板 ID（开启时元价设置自动同步部位与系数到此模板并锁定） */
  syncTemplateId?: string;
  /** 是否显示产值金额（默认 true；开启后仍仅超级管理员可见，关闭后所有人隐藏） */
  showAmount?: boolean;
  items: PriceRuleItemInput[];
  modelRules: PriceModelRuleInput[];
}

export const DEFAULT_BASE_PAINT_PRICE = 165;

export function getDefaultPriceRuleConfig(): ShopPriceRuleConfig {
  return {
    enabled: false,
    basePaintPrice: DEFAULT_BASE_PAINT_PRICE,
    ignoreSpecialPaint: false,
    autoGenerateOrderNo: false,
    allowVinSuffixPlate: false,
    showAmount: true,
    items: [],
    modelRules: [],
  };
}

/** 解析可选最终幅数（系数）：空/非法返回 null；合法非负数保留最多 4 位小数 */
export function parseOptionalFinalCoefficient(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 9999) return null;
  return roundHalfUp(n, 4);
}

/** 解析可选合并比例：空/非法返回 null；合法范围 (0, 1]，保留最多 4 位小数 */
export function parseOptionalMergeRatio(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0 || n > 1) return null;
  return roundHalfUp(n, 4);
}

/** 安全解析门店 JSON 配置，非法/为空时返回默认未启用配置 */
export function parseShopPriceRuleConfig(raw?: string | null): ShopPriceRuleConfig {
  const fallback = getDefaultPriceRuleConfig();
  if (!raw || typeof raw !== 'string') return fallback;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fallback;
    const basePaintPrice = Number(parsed.basePaintPrice);
    return {
      enabled: Boolean(parsed.enabled),
      basePaintPrice: Number.isFinite(basePaintPrice) && basePaintPrice > 0 ? basePaintPrice : DEFAULT_BASE_PAINT_PRICE,
      ignoreSpecialPaint: Boolean(parsed.ignoreSpecialPaint),
      autoGenerateOrderNo: Boolean(parsed.autoGenerateOrderNo),
      allowVinSuffixPlate: Boolean(parsed.allowVinSuffixPlate),
      syncTemplateId:
        typeof parsed.syncTemplateId === 'string' && parsed.syncTemplateId.trim() ? parsed.syncTemplateId.trim() : undefined,
      showAmount: parsed.showAmount === undefined ? true : Boolean(parsed.showAmount),
      items: Array.isArray(parsed.items)
        ? parsed.items
            .filter((it: any) => it && typeof it.categoryId === 'string' && it.categoryId.trim())
            .map((it: any) => {
              const categoryId = it.categoryId.trim();
              const rawMergeTo = typeof it.mergeToCategoryId === 'string' ? it.mergeToCategoryId.trim() : '';
              const mergeToCategoryId = rawMergeTo && rawMergeTo !== categoryId ? rawMergeTo : undefined;
              const parsedRatio = parseOptionalMergeRatio(it.mergeRatio);
              return {
                categoryId,
                price: Number.isFinite(Number(it.price)) && Number(it.price) >= 0 ? Number(it.price) : 0,
                isGift: Boolean(it.isGift),
                finalCoefficient: parseOptionalFinalCoefficient(it.finalCoefficient),
                ...(mergeToCategoryId
                  ? { mergeToCategoryId, mergeRatio: parsedRatio ?? 0.5 }
                  : {}),
              };
            })
        : [],
      modelRules: Array.isArray(parsed.modelRules)
        ? parsed.modelRules
            .filter((r: any) => r && typeof r.categoryId === 'string' && r.categoryId.trim() && typeof r.keyword === 'string' && r.keyword.trim())
            .map((r: any) => ({
              categoryId: r.categoryId.trim(),
              keyword: r.keyword.trim(),
              price: Number.isFinite(Number(r.price)) && Number(r.price) >= 0 ? Number(r.price) : 0,
              finalCoefficient: parseOptionalFinalCoefficient(r.finalCoefficient),
            }))
        : [],
    };
  } catch {
    return fallback;
  }
}

/** 由元价与默认金额计算部位参考幅数（系数），保留 4 位小数 */
export function computePriceCoefficient(price: number, basePaintPrice: number, isGift?: boolean): number {
  if (isGift || price <= 0 || basePaintPrice <= 0) return 0;
  return roundHalfUp(price / basePaintPrice, 4);
}

/**
 * 读取门店导出合并统计规则（categoryId → 主部位与比例）
 * 仅启用价格换算且主部位同时配置在同一元价配置中时生效；老门店/未配置门店返回空 Map，导出行为不变
 */
export function getPriceMergeRuleMap(
  config: ShopPriceRuleConfig | null | undefined,
): Map<string, PriceMergeRule> {
  const map = new Map<string, PriceMergeRule>();
  if (!config?.enabled || !Array.isArray(config.items)) return map;
  const itemIds = new Set(config.items.map(it => it.categoryId));
  for (const it of config.items) {
    const target = typeof it.mergeToCategoryId === 'string' ? it.mergeToCategoryId.trim() : '';
    if (!target || target === it.categoryId) continue;
    if (!itemIds.has(target)) continue;
    map.set(it.categoryId, {
      mergeToCategoryId: target,
      mergeRatio: parseOptionalMergeRatio(it.mergeRatio) ?? 0.5,
    });
  }
  return map;
}

/** 最终生效系数：最终幅数已填（非空，含手填 0）优先；否则用参考幅数 */
export function computeEffectiveCoefficient(
  item: { price: number; isGift?: boolean; finalCoefficient?: number | null },
  basePaintPrice: number,
): number {
  const finalC = parseOptionalFinalCoefficient(item.finalCoefficient);
  if (finalC !== null) return finalC;
  return computePriceCoefficient(item.price, basePaintPrice, item.isGift);
}

/** 按工单车型匹配专属系数（命中返回系数，未命中返回 undefined 走门店默认系数） */
export function findModelCoefficient(
  config: ShopPriceRuleConfig | null | undefined,
  categoryId: string,
  carModel?: string | null,
): number | undefined {
  if (!config?.enabled || !config.modelRules?.length || !carModel) return undefined;
  const cm = carModel.replace(/\s+/g, '').toLowerCase();
  if (!cm) return undefined;
  const hit = config.modelRules.find(r => {
    if (r.categoryId !== categoryId || !r.keyword) return false;
    const kw = r.keyword.replace(/\s+/g, '').toLowerCase();
    return kw.length > 0 && cm.includes(kw);
  });
  return hit ? computeEffectiveCoefficient(hit, config.basePaintPrice) : undefined;
}

const STANDARD_PLATE_PROVINCE = '京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼使领军警海空北沈兰济南广成武翼';
const STANDARD_PLATE_RE = new RegExp(
  `^(([${STANDARD_PLATE_PROVINCE}][A-Z][A-HJ-NP-Z0-9]{4,5}[A-HJ-NP-Z0-9挂学警港澳])|[A-Z][A-HJ-NP-Z0-9]{5})(?:临)?$`,
);

/** 是否为合法的车架尾号登记值：6~8 位纯字母数字，且不是标准车牌（排除旧 6 位车牌误判与残缺汉字车牌） */
export function isVinSuffixPlate(value?: string | null): boolean {
  const v = String(value || '').trim().toUpperCase();
  if (STANDARD_PLATE_RE.test(v)) return false;
  return /^[A-Z0-9]{6,8}$/.test(v);
}

/** 开启车架尾号兼容门店的后端车牌/尾号硬校验（空值放行；非法格式抛 400） */
export function assertValidPlateOrSuffix(plate?: string | null, allowVinSuffix?: boolean): void {
  const v = String(plate || '').trim().toUpperCase();
  if (!v) return;
  if (STANDARD_PLATE_RE.test(v)) return;
  if (allowVinSuffix && isVinSuffixPlate(v)) return;
  throw new BadRequestException(
    allowVinSuffix ? '车牌格式不正确；若填车架尾号请输 6~8 位字母数字（不带省份汉字）' : '车牌格式不正确',
  );
}

/** 自动生成工单号基础串：门店编码 + 日期(YYYYMMDD) + '-' + 车牌/尾号中的字母数字部分（与结算月份取本地年月日口径一致） */
export function buildAutoOrderNoBase(
  orderDate: Date | null | undefined,
  plateOrSuffix: string | null | undefined,
  shopCode?: string | null,
): string {
  const d = orderDate && !Number.isNaN(orderDate.getTime()) ? orderDate : new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const shopPart = String(shopCode || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) || 'NO';
  const plateAscii = String(plateOrSuffix || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 20) || 'AUTO';
  return `${shopPart}${ymd}-${plateAscii}`;
}

/** 计算单行产值金额（单价快照与金额快照）：车型专属单价优先，赠送部位金额恒为 0 */
export function computeItemPriceAmount(
  config: ShopPriceRuleConfig,
  categoryId: string,
  carModel: string | null | undefined,
  quantity: number,
  overrideAmount?: number | null,
): { unitPrice: number; amount: number } {
  const itemRule = config.items.find(i => i.categoryId === categoryId);
  if (itemRule?.isGift) {
    return { unitPrice: 0, amount: 0 };
  }
  let unitPrice = itemRule ? Number(itemRule.price) || 0 : 0;
  if (config.modelRules?.length && carModel) {
    const cm = carModel.replace(/\s+/g, '').toLowerCase();
    const hit = config.modelRules.find(
      r => r.categoryId === categoryId && r.keyword && cm.includes(r.keyword.replace(/\s+/g, '').toLowerCase()),
    );
    if (hit) unitPrice = Number(hit.price) || 0;
  }
  unitPrice = roundHalfUp(unitPrice, 2);
  let amount = roundHalfUp(unitPrice * (Number(quantity) || 0), 2);
  if (overrideAmount !== null && overrideAmount !== undefined && Number.isFinite(Number(overrideAmount))) {
    amount = roundHalfUp(Number(overrideAmount), 2);
  }
  return { unitPrice, amount };
}

/** 汇总工单产值金额（按分整数累加避免浮点误差；未启用价格换算返回 null） */
export function sumOrderItemAmounts(items: Array<{ amount?: number | null }>, enabled: boolean): number | null {
  if (!enabled) return null;
  let cents = 0;
  let hasVal = false;
  for (const it of items) {
    if (it.amount === null || it.amount === undefined) continue;
    cents += Math.round(Number(it.amount) * 100);
    hasVal = true;
  }
  return hasVal ? roundHalfUp(cents / 100, 2) : null;
}
