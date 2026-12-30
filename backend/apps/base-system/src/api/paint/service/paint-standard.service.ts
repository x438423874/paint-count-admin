import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';

import { PrismaService } from '@lib/shared/prisma/prisma.service';

import {
  computeEffectiveCoefficient,
  parseOptionalFinalCoefficient,
  parseOptionalMergeRatio,
  parseShopPriceRuleConfig,
  type ShopPriceRuleConfig,
} from './price-rule-config';

@Injectable()
export class PaintStandardService {
  constructor(private readonly prisma: PrismaService) {}

  async findByShopId(shopId: string) {
    return (this.prisma as any).paintStandard.findMany({
      where: { shopId },
      include: { category: true },
      orderBy: { category: { sortOrder: 'asc' } },
    });
  }

  /**
   * 获取门店的可用类别及标准：标准模板 + 门店专属覆盖。按使用频次排序（使用越多的部位越靠前）
   *
   * 返回的 coefficient 必须是**生效系数**（门店专属标准 > 标准模板），
   * 与 `WorkOrderService` 的幅数计算口径保持一致，
   * 否则工单录入页看到的系数和实际算出的幅数会对不上。
   *
   * 字段说明：
   * - `templateItemId`：标准模板项 id（始终存在）
   * - `standardId`：门店专属标准 id（paint_standard），未设置覆盖时为 null。
   *   历史实现错误地返回了模板项 id，导致 `PUT/DELETE /paint/standard/:id` 命中不了记录。
   */
  async findShopCategoriesWithStandard(shopId: string) {
    // 查找门店关联的标准模板 + 门店专属标准
    const shop = await (this.prisma as any).paintShop.findUnique({
      where: { id: shopId },
      include: {
        standardTemplate: { include: { items: { include: { category: true, specialPaint: true } } } },
        standards: { include: { category: true } },
      },
    });

    if (!shop) throw new NotFoundException('门店不存在');

    // 元价换算价格配置（用于附加赠送/特殊漆忽略/车型专属标记，部位与基础系数统一走标准模板 + 门店系数）
    const priceConfig = parseShopPriceRuleConfig(shop.priceRuleConfig);
    if (!shop.standardTemplate || !shop.standardTemplate.items?.length) {
      return [];
    }

    // 门店专属标准（覆盖模板）
    const overrideMap = new Map<string, any>();
    for (const std of shop.standards || []) {
      overrideMap.set(std.categoryId, std);
    }

    // 统计每个部位的使用频次（该门店所有工单中该部位被使用的次数）
    const usageCounts = await (this.prisma as any).paintWorkOrderItem.groupBy({
      by: ['categoryId'],
      where: {
        order: { shopId },
      },
      _sum: { quantity: true },
    });
    const usageMap = new Map<string, number>();
    for (const uc of usageCounts) {
      usageMap.set(uc.categoryId, uc._sum.quantity || 0);
    }

    const ignoreSpecial = priceConfig.enabled && Boolean(priceConfig.ignoreSpecialPaint);
    const giftSet = new Set<string>(
      priceConfig.enabled ? priceConfig.items.filter(it => it.isGift).map(it => it.categoryId) : [],
    );
    const modelCoeffMap = new Map<string, { keyword: string; coefficient: number }[]>();
    if (priceConfig.enabled) {
      for (const rule of priceConfig.modelRules) {
        const list = modelCoeffMap.get(rule.categoryId) || [];
        list.push({ keyword: rule.keyword, coefficient: computeEffectiveCoefficient(rule, priceConfig.basePaintPrice) });
        modelCoeffMap.set(rule.categoryId, list);
      }
    }

    // 统一按模板项目读取（门店系数为同步覆盖），按使用频次降序排序
    const items = (shop.standardTemplate.items || []).map((item: any) => {
      const override = overrideMap.get(item.categoryId);
      return {
        categoryId: item.categoryId,
        category: item.category,
        coefficient: override ? override.coefficient : item.coefficient,
        newPartAddition: priceConfig.enabled ? 0 : (override ? override.newPartAddition || 0 : item.newPartAddition || 0),
        alias: override?.alias || item.alias || item.category?.name || null,
        specialPaintId: ignoreSpecial ? null : override?.specialPaintId || item.specialPaintId || null,
        specialPaint: ignoreSpecial ? null : item.specialPaint || null,
        isGift: giftSet.has(item.categoryId),
        ignoreSpecialPaint: ignoreSpecial,
        modelCoefficients: modelCoeffMap.get(item.categoryId) || [],
        templateItemId: item.id,
        standardId: override?.id ?? null,
        _usageCount: usageMap.get(item.categoryId) || 0,
      };
    });

    items.sort((a: any, b: any) => {
      // 使用频次高的在前
      if (b._usageCount !== a._usageCount) return b._usageCount - a._usageCount;
      // 频次相同，按sortOrder排
      return (a.category?.sortOrder || 0) - (b.category?.sortOrder || 0);
    });

    return items.map(({ _usageCount, ...rest }: any) => rest);
  }

  async setShopStandards(shopId: string, standards: { categoryId: string; coefficient: number; newPartAddition?: number; alias?: string }[]) {
    const shop = await (this.prisma as any).paintShop.findUnique({ where: { id: shopId } });
    if (!shop) throw new NotFoundException('店铺不存在');
    if (parseShopPriceRuleConfig(shop.priceRuleConfig).enabled) {
      throw new BadRequestException('该门店已启用价格换算，幅数标准由「元价配置」统一生成，请在元价换算/门店元价设置中修改');
    }

    await (this.prisma as any).paintStandard.deleteMany({ where: { shopId } });

    if (standards.length === 0) return [];

    return (this.prisma as any).paintStandard.createManyAndReturn({
      data: standards.map(s => ({
        shopId,
        categoryId: s.categoryId,
        coefficient: s.coefficient,
        newPartAddition: s.newPartAddition || 0,
        alias: s.alias || null,
        unit: '幅',
      })),
    });
  }

  async updateStandard(id: string, data: { coefficient?: number; newPartAddition?: number; alias?: string }) {
    await this.assertShopNotPriceModeByStandardId(id);
    return (this.prisma as any).paintStandard.update({
      where: { id },
      data,
    });
  }

  async deleteStandard(id: string) {
    await this.assertShopNotPriceModeByStandardId(id);
    return (this.prisma as any).paintStandard.delete({ where: { id } });
  }

  private async assertShopNotPriceModeByStandardId(id: string) {
    const std = await (this.prisma as any).paintStandard.findUnique({ where: { id }, select: { shopId: true } });
    if (!std?.shopId) return;
    const shop = await (this.prisma as any).paintShop.findUnique({ where: { id: std.shopId }, select: { priceRuleConfig: true } });
    if (parseShopPriceRuleConfig(shop?.priceRuleConfig).enabled) {
      throw new BadRequestException('该门店已启用元价设置，幅数由元价设置同步到标准模板，不允许单独修改或删除门店系数');
    }
  }

  /** 查询单个标准所属门店 ID，用于数据权限校验 */
  async findShopIdByStandardId(id: string): Promise<string | null> {
    const standard = await (this.prisma as any).paintStandard.findUnique({
      where: { id },
      select: { shopId: true },
    });
    return standard?.shopId ?? null;
  }

  /** 读取门店「按元价换算幅数标准」配置（附启用前备份是否存在标记） */
  async getPriceConfig(shopId: string): Promise<ShopPriceRuleConfig & { hasBackup?: boolean }> {
    const shop = await this.prisma.paintShop.findUnique({
      where: { id: shopId },
      select: { id: true, priceRuleConfig: true, priceRuleBackup: true },
    });
    if (!shop) throw new NotFoundException('门店不存在');
    return { ...parseShopPriceRuleConfig(shop.priceRuleConfig), hasBackup: Boolean(shop.priceRuleBackup) };
  }

  /**
   * 添加半喷部位：查找或创建「{主部位}半喷」部位分类（优先复用系统已有半喷部位，如「前后杠半喷」）
   * 仅创建/复用部位分类，不修改元价配置；前端拿到 category 后在元价表追加半喷行（单价、系数按主部位折算）
   */
  async ensureHalfSprayCategory(
    shopId: string,
    mainCategoryId: string,
  ): Promise<{ category: { id: string; name: string; code: string }; created: boolean; mergeRatio: number }> {
    const shop = await this.prisma.paintShop.findUnique({ where: { id: shopId }, select: { id: true } });
    if (!shop) throw new NotFoundException('门店不存在');
    const mainId = String(mainCategoryId || '').trim();
    if (!mainId) throw new BadRequestException('请先选择主部位');
    const main = await this.prisma.paintItemCategory.findUnique({ where: { id: mainId } });
    if (!main || (main.shopId && main.shopId !== shopId)) {
      throw new NotFoundException('主部位不存在');
    }
    if (/半喷/.test(main.name)) {
      throw new BadRequestException('半喷部位不能再添加半喷');
    }

    const halfName = `${main.name}半喷`;
    // 优先复用同名全局半喷部位（如 前后杠半喷 / 车门半喷 / 机盖半喷）
    let category = await this.prisma.paintItemCategory.findFirst({
      where: { shopId: null, name: halfName },
      orderBy: { sortOrder: 'asc' },
    });
    let created = false;
    if (!category) {
      const baseCode = String(main.code || main.id)
        .toUpperCase()
        .replace(/[^A-Z0-9_]/g, '_')
        .slice(0, 40);
      let halfCode = `${baseCode}_HALF`.slice(0, 50);
      // 全局编码唯一性校验：已被其他部位占用时追加序号，避免撞码
      for (let i = 1; i <= 20; i++) {
        const taken = await this.prisma.paintItemCategory.findFirst({ where: { code: halfCode }, select: { id: true, name: true } });
        if (!taken) break;
        if (taken.name === halfName) {
          category = await this.prisma.paintItemCategory.findUnique({ where: { id: taken.id } });
          break;
        }
        halfCode = `${baseCode}_HALF_${i + 1}`.slice(0, 50);
      }
      if (!category) {
        category = await this.prisma.paintItemCategory.create({
          data: {
            name: halfName,
            code: halfCode,
            sortOrder: (main.sortOrder || 0) + 1,
            isSpecial: false,
            shopId: null,
          },
        });
        created = true;
      }
    }
    return {
      category: { id: category.id, name: category.name, code: category.code },
      created,
      mergeRatio: 0.5,
    };
  }

  /**
   * 保存「按元价换算幅数标准」配置并重新计算部位幅数标准（系数）
   * - 系数 = 元价 ÷ 默认金额（4 位小数），赠送部位系数为 0
   * - 同步写入门店系数表 PaintStandard 与门店标准模板项，保证算幅、前端预览、Excel 系数行一致
   */
  async savePriceConfigAndRecalc(
    shopId: string,
    input: Partial<ShopPriceRuleConfig>,
  ): Promise<ShopPriceRuleConfig & { backupCreated?: boolean }> {
    const shop = await this.prisma.paintShop.findUnique({
      where: { id: shopId },
      include: { standardTemplate: { include: { items: true } } },
    });
    if (!shop) throw new NotFoundException('门店不存在');

    const basePaintPrice = Number(input.basePaintPrice ?? 165);
    if (!Number.isFinite(basePaintPrice) || basePaintPrice <= 0 || basePaintPrice > 100000) {
      throw new BadRequestException('默认金额必须为大于 0 的数字');
    }
    const enabled = Boolean(input.enabled);
    const ignoreSpecialPaint = Boolean(input.ignoreSpecialPaint);
    const oldPriceConfig = parseShopPriceRuleConfig(shop.priceRuleConfig);
    const autoGenerateOrderNo = input.autoGenerateOrderNo !== undefined ? Boolean(input.autoGenerateOrderNo) : Boolean(oldPriceConfig.autoGenerateOrderNo);
    const allowVinSuffixPlate = input.allowVinSuffixPlate !== undefined ? Boolean(input.allowVinSuffixPlate) : Boolean(oldPriceConfig.allowVinSuffixPlate);

    const rawItems = Array.isArray(input.items) ? input.items : [];
    const items = rawItems.map(it => {
      const rawFinal: unknown = it?.finalCoefficient;
      if (rawFinal !== null && rawFinal !== undefined && rawFinal !== '') {
        const n = Number(rawFinal);
        if (!Number.isFinite(n) || n < 0 || n > 9999) {
          throw new BadRequestException('最终幅数必须为 0~9999 之间的数字');
        }
      }
      const categoryId = String(it?.categoryId || '').trim();
      const rawMergeTo = typeof it?.mergeToCategoryId === 'string' ? it.mergeToCategoryId.trim() : '';
      const mergeToCategoryId = rawMergeTo && rawMergeTo !== categoryId ? rawMergeTo : undefined;
      let mergeRatio: number | undefined;
      if (mergeToCategoryId) {
        const rawRatio: unknown = it?.mergeRatio;
        if (rawRatio !== null && rawRatio !== undefined && rawRatio !== '') {
          const n = Number(rawRatio);
          if (!Number.isFinite(n) || n <= 0 || n > 1) {
            throw new BadRequestException('合并统计比例必须为大于 0 且不超过 1 的数字');
          }
        }
        mergeRatio = parseOptionalMergeRatio(rawRatio) ?? 0.5;
      }
      return {
        categoryId,
        price: Number(it?.price),
        isGift: Boolean(it?.isGift),
        finalCoefficient: parseOptionalFinalCoefficient(rawFinal),
        ...(mergeToCategoryId ? { mergeToCategoryId, mergeRatio } : {}),
      };
    });
    for (const it of items) {
      if (!it.categoryId) throw new BadRequestException('部位不能为空');
      if (!Number.isFinite(it.price) || it.price < 0 || it.price > 1000000) {
        throw new BadRequestException('部位单价必须为不小于 0 的数字');
      }
    }
    const itemIds = items.map(it => it.categoryId);
    if (new Set(itemIds).size !== itemIds.length) {
      throw new BadRequestException('同一部位不能重复配置价格');
    }
    const itemIdSet = new Set(itemIds);
    const mergedSourceIds = new Set(items.filter(it => it.mergeToCategoryId).map(it => it.categoryId));
    for (const it of items) {
      if (!it.mergeToCategoryId) continue;
      if (!itemIdSet.has(it.mergeToCategoryId)) {
        throw new BadRequestException('合并统计的目标部位必须在当前元价配置中');
      }
      if (mergedSourceIds.has(it.mergeToCategoryId)) {
        throw new BadRequestException('合并统计只支持一级合并，目标部位不能同时是合并部位');
      }
    }

    const rawModelRules = Array.isArray(input.modelRules) ? input.modelRules : [];
    const modelRules = rawModelRules.map(r => {
      const rawFinal: unknown = r?.finalCoefficient;
      if (rawFinal !== null && rawFinal !== undefined && rawFinal !== '') {
        const n = Number(rawFinal);
        if (!Number.isFinite(n) || n < 0 || n > 9999) {
          throw new BadRequestException('车型专属价格的最终幅数必须为 0~9999 之间的数字');
        }
      }
      return {
        categoryId: String(r?.categoryId || '').trim(),
        keyword: String(r?.keyword || '').trim(),
        price: Number(r?.price),
        finalCoefficient: parseOptionalFinalCoefficient(rawFinal),
      };
    });
    for (const r of modelRules) {
      if (!r.categoryId || !r.keyword) throw new BadRequestException('车型专属价格的部位和车型关键词不能为空');
      if (!Number.isFinite(r.price) || r.price < 0 || r.price > 1000000) {
        throw new BadRequestException('车型专属价格必须为不小于 0 的数字');
      }
    }

    const allCategoryIds = [...new Set([...itemIds, ...modelRules.map(r => r.categoryId)])];
    if (allCategoryIds.length > 0) {
      const found = await this.prisma.paintItemCategory.findMany({
        where: { id: { in: allCategoryIds } },
        select: { id: true },
      });
      if (found.length !== allCategoryIds.length) {
        throw new BadRequestException('包含系统中不存在的部位类别，请使用已有部位');
      }
    }

    const prevParsedCfg = parseShopPriceRuleConfig(shop.priceRuleConfig);
    const normalized: ShopPriceRuleConfig = {
      showAmount: input.showAmount !== undefined ? Boolean(input.showAmount) : prevParsedCfg.showAmount !== false,
      enabled,
      basePaintPrice,
      ignoreSpecialPaint,
      autoGenerateOrderNo,
      allowVinSuffixPlate,
      items,
      modelRules,
    };

    let backupCreated = false;
    await this.prisma.$transaction(async tx => {
      // 首次启用价格换算前，自动快照门店原有系数与旧配置，保证随时可一键回退
      if (enabled && !shop.priceRuleBackup) {
        const existing = await tx.paintStandard.findMany({ where: { shopId } });
        await tx.paintShop.update({
          where: { id: shopId },
          data: {
            priceRuleBackup: JSON.stringify({
              savedAt: new Date().toISOString(),
              priceRuleConfig: shop.priceRuleConfig || null,
              standards: existing.map(s => ({
                categoryId: s.categoryId,
                coefficient: Number(s.coefficient),
                newPartAddition: Number(s.newPartAddition || 0),
                alias: s.alias || null,
                unit: s.unit || '幅',
              })),
            }),
          },
        });
        backupCreated = true;
      }

      if (enabled) {
        // 挂钩标准模板：优先沿用上次同步模板 → 当前独占未共享模板 → 自动创建专属模板（绝不写多店共用模板）
        const prevSyncTplId = parseShopPriceRuleConfig(shop.priceRuleConfig).syncTemplateId;
        let tplId: string | null = null;
        if (prevSyncTplId) {
          const exist = await tx.paintStandardTemplate.findUnique({ where: { id: prevSyncTplId }, select: { id: true } });
          if (exist) tplId = exist.id;
        }
        if (!tplId && shop.standardTemplateId) {
          const otherCount = await tx.paintShop.count({ where: { standardTemplateId: shop.standardTemplateId, id: { not: shopId } } });
          if (otherCount === 0) tplId = shop.standardTemplateId;
        }
        if (!tplId) {
          const tplName = `${shop.name}幅数标准（元价同步）`;
          const found = await tx.paintStandardTemplate.findFirst({ where: { name: tplName }, select: { id: true } });
          if (found) {
            const otherCount = await tx.paintShop.count({ where: { standardTemplateId: found.id, id: { not: shopId } } });
            if (otherCount === 0) tplId = found.id;
          }
          if (!tplId) {
            const createdTpl = await tx.paintStandardTemplate.create({
              data: { name: tplName, description: '由门店元价设置自动同步，模板部位与幅数锁定只读', isActive: true },
            });
            tplId = createdTpl.id;
          }
        }
        normalized.syncTemplateId = tplId;

        // 直接同步元价设置的部位和幅数到标准模板（全量替换，含赠送 0 幅部位）
        const tplRows = items.map(it => ({
          templateId: tplId as string,
          categoryId: it.categoryId,
          coefficient: computeEffectiveCoefficient(it, basePaintPrice),
          newPartAddition: 0,
          unit: '幅',
        }));
        await tx.paintStandardTemplateItem.deleteMany({ where: { templateId: tplId } });
        if (tplRows.length > 0) {
          await tx.paintStandardTemplateItem.createMany({ data: tplRows });
        }

        // 同步门店系数表，保持模板与门店系数完全一致
        await tx.paintStandard.deleteMany({
          where: itemIds.length > 0 ? { shopId, categoryId: { notIn: itemIds } } : { shopId },
        });
        for (const it of items) {
          const coefficient = computeEffectiveCoefficient(it, basePaintPrice);
          await tx.paintStandard.upsert({
            where: { shopId_categoryId: { shopId, categoryId: it.categoryId } },
            update: { coefficient, newPartAddition: 0 },
            create: { shopId, categoryId: it.categoryId, coefficient, newPartAddition: 0, unit: '幅' },
          });
        }

        // 将标准模板绑定到门店
        await tx.paintShop.update({
          where: { id: shopId },
          data: { standardTemplateId: tplId, priceRuleConfig: JSON.stringify(normalized) },
        });
      } else {
        // 关闭价格换算：不再同步模板，保留当前模板绑定与系数，模板自动解除锁定
        await tx.paintShop.update({
          where: { id: shopId },
          data: { priceRuleConfig: JSON.stringify(normalized) },
        });
      }
    });

    return { ...normalized, backupCreated };
  }

  /** 一键恢复首次启用价格换算前的门店系数与配置（仅超管可调用） */
  async restorePriceRuleBackup(shopId: string): Promise<{ restoredStandards: number; restoredConfig: boolean }> {
    const shop = await this.prisma.paintShop.findUnique({
      where: { id: shopId },
      select: { id: true, priceRuleBackup: true },
    });
    if (!shop) throw new NotFoundException('门店不存在');
    if (!shop.priceRuleBackup) throw new BadRequestException('该门店没有启用前系数备份，无需恢复');

    let backup: { priceRuleConfig?: string | null; standards?: Array<{ categoryId: string; coefficient: number; newPartAddition?: number; alias?: string | null; unit?: string }> };
    try {
      backup = JSON.parse(shop.priceRuleBackup);
    } catch {
      throw new BadRequestException('启用前系数备份损坏，无法自动恢复');
    }
    const standards = Array.isArray(backup.standards) ? backup.standards : [];

    await this.prisma.$transaction(async tx => {
      await tx.paintStandard.deleteMany({ where: { shopId } });
      for (const s of standards) {
        if (!s?.categoryId) continue;
        await tx.paintStandard.create({
          data: {
            shopId,
            categoryId: s.categoryId,
            coefficient: Number(s.coefficient) || 0,
            newPartAddition: Number(s.newPartAddition || 0),
            alias: s.alias ?? null,
            unit: s.unit || '幅',
          },
        });
      }
      await tx.paintShop.update({
        where: { id: shopId },
        data: { priceRuleConfig: backup.priceRuleConfig ?? null },
      });
    });

    return { restoredStandards: standards.length, restoredConfig: Boolean(backup.priceRuleConfig) };
  }
}
