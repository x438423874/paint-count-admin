import { Injectable } from '@nestjs/common';

import { PrismaService } from '@lib/shared/prisma/prisma.service';

/**
 * OCR 门店配置服务：
 * - 工单样式规则（表头关键词 / 工单号前缀 → 字段映射）
 * - 门店字段映射配置（车型/品牌来源）
 */
@Injectable()
export class PaintOcrLearningService {
  constructor(private readonly prisma: PrismaService) {}

  /** 按 id 查样式规则单条（权限校验用） */
  async findStyleRuleById(id: string) {
    return this.prisma.paintOcrStyleRule.findUnique({ where: { id } });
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
