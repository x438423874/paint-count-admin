import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '@lib/shared/prisma/prisma.service';

/** 只剥掉与部位语义无关的动作前缀和结构化分隔符。
 *  「更换/换新/新」必须保留：更换件要选内侧/里外部位并标新件，
 *  若与「喷漆机盖」归一成同一条，各店的学习映射就混了。 */
const PART_ACTION_RE = /^(喷漆|喷|维修|修复|做漆|钣金|拆装|补漆|整备)\s*/;

export function normalizePartText(text: string): string {
  return (text || '').trim().replace(/[\s_＿]/g, '').replace(PART_ACTION_RE, '').trim();
}

/**
 * OCR 部位学习闭环（L3 频次先验 + L5 人工校正回写）
 *
 * - 频次：从 paint_work_order_item 按门店聚合，给常用部位快捷条排序；
 * - 校正：把「图上原文 → 系统部位」的人工改判写入别名表，
 *   下次 OCR 匹配时优先命中，避免同一模糊写法反复改。
 */
@Injectable()
export class PaintOcrLearningService {
  private readonly logger = new Logger(PaintOcrLearningService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** 门店历史频次：categoryId -> 出现次数 */
  async getFrequencies(shopId: string): Promise<Record<string, number>> {
    // Prisma 6 的 groupBy 不支持按 _count 排序，直接用聚合 SQL 更稳
    const rows = await this.prisma.$queryRaw<Array<{ categoryId: string, cnt: bigint }>>`
      SELECT i.category_id AS categoryId, COUNT(*) AS cnt
      FROM paint_work_order_item i
      JOIN paint_work_order o ON o.id = i.order_id
      WHERE o.shop_id = ${shopId}
      GROUP BY i.category_id
      ORDER BY cnt DESC
      LIMIT 200
    `;
    const result: Record<string, number> = {};
    for (const row of rows) {
      result[row.categoryId] = Number(row.cnt);
    }
    return result;
  }

  /** 人工选定参考部位：同一原文归一化后只留一条，确认次数 +1，直接生效（无需审核）。
   *  例：为「后内杠」选了「前后杠」，之后「喷漆后内杠」「后内杠半喷」都按这条走。 */
  async recordCorrection(shopId: string, rawText: string, categoryId: string): Promise<void> {
    const text = normalizePartText(rawText).slice(0, 100);
    if (!text || !categoryId) return;
    try {
      await this.prisma.paintOcrCategoryAlias.upsert({
        where: { shopId_rawText: { shopId, rawText: text } },
        create: {
          shopId,
          rawText: text,
          categoryId,
          hitCount: 1,
          confirmCount: 1,
          status: 'CONFIRMED',
        },
        update: {
          categoryId,
          hitCount: { increment: 1 },
          confirmCount: { increment: 1 },
          status: 'CONFIRMED',
        },
      });
    } catch (error) {
      // 学习失败不能阻塞录单
      this.logger.warn(`记录 OCR 部位改判失败: ${(error as Error).message}`);
    }
  }

  /** 已转正的别名：rawText -> categoryId，供 OCR 匹配优先使用 */
  async getConfirmedAliases(shopId: string): Promise<Record<string, string>> {
    const rows = await this.prisma.paintOcrCategoryAlias.findMany({
      where: { shopId, status: 'CONFIRMED' },
      select: { rawText: true, categoryId: true },
    });
    const result: Record<string, string> = {};
    for (const row of rows) {
      const key = normalizePartText(row.rawText);
      if (key) result[key] = row.categoryId;
    }
    return result;
  }

  // ==================== 管理端：门店部位映射（别名/学习条目）维护 ====================

  /** 按 id 查单条（权限校验用） */
  async findById(id: string) {
    return this.prisma.paintOcrCategoryAlias.findUnique({ where: { id } });
  }

  /** 按 id 查样式规则单条（权限校验用） */
  async findStyleRuleById(id: string) {
    return this.prisma.paintOcrStyleRule.findUnique({ where: { id } });
  }

  /** 分页查询门店映射条目，带部位名与门店名。
   *  超管可看全部门店；门店用户通过 shopIds 限定在自己有权限的门店内。 */
  async pageAdmin(params: { shopId?: string, keyword?: string, current: number, size: number, accessibleShopIds?: string[] | null }) {
    const where: Record<string, unknown> = {};
    if (params.shopId) where.shopId = params.shopId;
    else if (params.accessibleShopIds) where.shopId = { in: params.accessibleShopIds };
    if (params.keyword) where.rawText = { contains: params.keyword };
    const [rows, total] = await Promise.all([
      this.prisma.paintOcrCategoryAlias.findMany({
        where,
        orderBy: [{ updatedAt: 'desc' }],
        skip: (params.current - 1) * params.size,
        take: params.size,
      }),
      this.prisma.paintOcrCategoryAlias.count({ where }),
    ]);
    const categoryIds = [...new Set(rows.map(r => r.categoryId))];
    const shopIds = [...new Set(rows.map(r => r.shopId))];
    const [categories, shops] = await Promise.all([
      categoryIds.length
        ? this.prisma.paintItemCategory.findMany({ where: { id: { in: categoryIds } }, select: { id: true, name: true } })
        : [],
      shopIds.length
        ? this.prisma.paintShop.findMany({ where: { id: { in: shopIds } }, select: { id: true, name: true } })
        : [],
    ]);
    const catName = new Map(categories.map(c => [c.id, c.name]));
    const shopName = new Map(shops.map(s => [s.id, s.name]));
    return {
      records: rows.map(r => ({
        ...r,
        categoryName: catName.get(r.categoryId) || r.categoryId,
        shopName: shopName.get(r.shopId) || r.shopId,
      })),
      total,
      current: params.current,
      size: params.size,
    };
  }

  /** 手动录入/覆盖门店映射（管理页新增、编辑同一入口，直接生效） */
  async upsertManual(shopId: string, rawText: string, categoryId: string) {
    const text = normalizePartText(rawText).slice(0, 100);
    if (!text || !categoryId) return null;
    return this.prisma.paintOcrCategoryAlias.upsert({
      where: { shopId_rawText: { shopId, rawText: text } },
      create: { shopId, rawText: text, categoryId, hitCount: 1, confirmCount: 0, status: 'CONFIRMED' },
      update: { categoryId, status: 'CONFIRMED' },
    });
  }

  /** 更新单条（改原文或改部位） */
  async updateOne(id: string, data: { rawText?: string, categoryId?: string }) {
    const patch: Record<string, unknown> = {};
    if (data.rawText !== undefined) {
      const text = normalizePartText(data.rawText).slice(0, 100);
      if (!text) return null;
      patch.rawText = text;
    }
    if (data.categoryId !== undefined) patch.categoryId = data.categoryId;
    if (Object.keys(patch).length === 0) return null;
    return this.prisma.paintOcrCategoryAlias.update({ where: { id }, data: patch });
  }

  /** 删除单条（学错/门店不再这样称呼时清理） */
  async removeOne(id: string) {
    await this.prisma.paintOcrCategoryAlias.delete({ where: { id } });
  }

  // ==================== 工单样式规则（识别特征 → 字段映射） ====================

  /** 工单样式匹配：表头关键词 / 工单号前缀，命中返回规则（OCR 取字段映射用） */
  async matchStyleRule(shopId: string, orderNo: string, sheetTitle: string) {
    const rules = await this.prisma.paintOcrStyleRule.findMany({
      where: { shopId, enabled: true },
    });
    if (rules.length === 0) return null;
    const no = (orderNo || '').trim().toUpperCase();
    const title = (sheetTitle || '').trim();
    for (const r of rules) {
      const prefix = (r.orderNoPrefix || '').toUpperCase();
      if (prefix && no.startsWith(prefix)) return r;
      if (title && r.titleKeyword && title.includes(r.titleKeyword)) return r;
    }
    return null;
  }

  /** 样式规则命中计数（失败静默） */
  async incrementStyleRuleHit(id: string): Promise<void> {
    try {
      await this.prisma.paintOcrStyleRule.update({
        where: { id },
        data: { hitCount: { increment: 1 } },
      });
    } catch {}
  }

  /** 样式规则列表 */
  async listStyleRules(shopId: string) {
    const rows = await this.prisma.paintOcrStyleRule.findMany({
      where: { shopId },
      orderBy: { updatedAt: 'desc' },
    });
    const shop = shopId
      ? await this.prisma.paintShop.findUnique({ where: { id: shopId }, select: { name: true } })
      : null;
    const shopName = new Map<string, string>();
    if (!shopId) {
      const shops = await this.prisma.paintShop.findMany({ select: { id: true, name: true } });
      for (const s of shops) shopName.set(s.id, s.name);
    }
    return rows.map(r => ({ ...r, shopName: shop?.name || shopName.get(r.shopId) || r.shopId }));
  }

  /** 新增样式规则 */
  async createStyleRule(data: {
    shopId: string, titleKeyword: string, orderNoPrefix?: string,
    carModelSource?: string, brandSource?: string, fixedBrand?: string, remark?: string,
  }) {
    return this.prisma.paintOcrStyleRule.create({
      data: {
        shopId: data.shopId,
        titleKeyword: data.titleKeyword,
        orderNoPrefix: data.orderNoPrefix || '',
        carModelSource: data.carModelSource || 'carModelThenSeries',
        brandSource: data.brandSource || 'auto',
        fixedBrand: data.fixedBrand || '',
        remark: data.remark || '',
        enabled: true,
      },
    });
  }

  /** 更新样式规则 */
  async updateStyleRule(id: string, data: {
    titleKeyword?: string, orderNoPrefix?: string,
    carModelSource?: string, brandSource?: string, fixedBrand?: string,
    remark?: string, enabled?: boolean,
  }) {
    const patch: Record<string, unknown> = {};
    if (data.titleKeyword !== undefined) patch.titleKeyword = data.titleKeyword;
    if (data.orderNoPrefix !== undefined) patch.orderNoPrefix = data.orderNoPrefix;
    if (data.carModelSource !== undefined) patch.carModelSource = data.carModelSource;
    if (data.brandSource !== undefined) patch.brandSource = data.brandSource;
    if (data.fixedBrand !== undefined) patch.fixedBrand = data.fixedBrand;
    if (data.remark !== undefined) patch.remark = data.remark;
    if (data.enabled !== undefined) patch.enabled = data.enabled;
    if (Object.keys(patch).length === 0) return null;
    return this.prisma.paintOcrStyleRule.update({ where: { id }, data: patch });
  }

  /** 删除样式规则 */
  async removeStyleRule(id: string) {
    await this.prisma.paintOcrStyleRule.delete({ where: { id } });
  }

  // ==================== 门店字段映射配置（车型/品牌来源） ====================

  /** 读取门店字段映射配置（PaintShop.ocrConfig JSON） */
  async getFieldConfig(shopId: string) {
    const shop = await this.prisma.paintShop.findUnique({
      where: { id: shopId },
      select: { name: true, ocrConfig: true },
    });
    let cfg: Record<string, unknown> = {};
    try {
      cfg = JSON.parse(shop?.ocrConfig || '{}');
    } catch {
      cfg = {};
    }
    return {
      shopId,
      shopName: shop?.name || shopId,
      carModelSource: cfg.carModelSource || 'carModelThenSeries',
      brandSource: cfg.brandSource || 'auto',
      fixedBrand: cfg.fixedBrand || '',
    };
  }

  /** 保存门店字段映射配置 */
  async saveFieldConfig(shopId: string, cfg: {
    carModelSource?: string, brandSource?: string, fixedBrand?: string,
  }) {
    const shop = await this.prisma.paintShop.findUnique({
      where: { id: shopId },
      select: { name: true, ocrConfig: true },
    });
    let current: Record<string, unknown> = {};
    try {
      current = JSON.parse(shop?.ocrConfig || '{}');
    } catch {
      current = {};
    }
    if (cfg.carModelSource !== undefined) current.carModelSource = cfg.carModelSource;
    if (cfg.brandSource !== undefined) current.brandSource = cfg.brandSource;
    if (cfg.fixedBrand !== undefined) current.fixedBrand = cfg.fixedBrand;
    await this.prisma.paintShop.update({
      where: { id: shopId },
      data: { ocrConfig: JSON.stringify(current) },
    });
    return this.getFieldConfig(shopId);
  }
}
