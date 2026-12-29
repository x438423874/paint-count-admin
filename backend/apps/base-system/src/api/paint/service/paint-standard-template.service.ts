import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';

import { PrismaService } from '@lib/shared/prisma/prisma.service';

import { CreateStandardTemplateDto, UpdateStandardTemplateDto } from '../standard/dto/standard-template.dto';

import { parseShopPriceRuleConfig } from './price-rule-config';

@Injectable()
export class PaintStandardTemplateService {
  constructor(private readonly prisma: PrismaService) {}

  /** 返回因挂钩「门店元价设置（已开启价格换算）」而被锁定只读的门店名 */
  private async getLockedShopNames(templateId: string): Promise<string[]> {
    const shops = await this.prisma.paintShop.findMany({
      where: { standardTemplateId: templateId },
      select: { name: true, priceRuleConfig: true },
    });
    return (shops || [])
      .filter(s => parseShopPriceRuleConfig(s.priceRuleConfig).enabled)
      .map(s => s.name);
  }

  private async assertTemplateEditable(templateId: string) {
    const names = await this.getLockedShopNames(templateId);
    if (names.length > 0) {
      throw new BadRequestException(
        `该标准模板已挂钩门店元价设置（${names.join('、')}），部位与幅数由元价设置自动同步并锁定，不允许直接修改或删除；请到「门店管理 → 元价设置」中修改`,
      );
    }
  }

  async create(dto: CreateStandardTemplateDto) {
    const { items, ...data } = dto;
    return this.prisma.paintStandardTemplate.create({
      data: {
        ...data,
        isActive: data.isActive ?? true,
        items: items?.length
          ? {
              create: items.map(i => ({
                categoryId: i.categoryId,
                coefficient: i.coefficient ?? 0,
                newPartAddition: i.newPartAddition ?? 0,
                alias: i.alias || null,
                specialPaintId: i.specialPaintId || null,
                unit: '幅',
              })),
            }
          : undefined,
      },
      include: { items: { include: { category: true, specialPaint: true } } },
    });
  }

  async update(dto: UpdateStandardTemplateDto) {
    const { id, items, ...data } = dto;
    const existing = await this.prisma.paintStandardTemplate.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('标准模板不存在');
    await this.assertTemplateEditable(id);

    if (items !== undefined) {
      // 替换所有项目
      await this.prisma.paintStandardTemplateItem.deleteMany({ where: { templateId: id } });
      if (items.length > 0) {
        await this.prisma.paintStandardTemplateItem.createMany({
          data: items.map(i => ({
            templateId: id,
            categoryId: i.categoryId,
            coefficient: i.coefficient ?? 0,
            newPartAddition: i.newPartAddition ?? 0,
            alias: i.alias || null,
            specialPaintId: i.specialPaintId || null,
            unit: '幅',
          })),
        });
      }
      // 模板项目变更后，自动同步刷新所有已应用该模板的门店标准快照
      await this.syncTemplateToShops(id);
    }

    return this.prisma.paintStandardTemplate.update({
      where: { id },
      data,
      include: { items: { include: { category: true, specialPaint: true } } },
    });
  }

  async delete(id: string) {
    const existing = await this.prisma.paintStandardTemplate.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('标准模板不存在');
    await this.assertTemplateEditable(id);

    // 检查是否有门店正在使用
    const shopCount = await this.prisma.paintShop.count({ where: { standardTemplateId: id } });
    if (shopCount > 0) {
      throw new BadRequestException(`该标准模板已被 ${shopCount} 个门店使用，无法删除`);
    }

    return this.prisma.paintStandardTemplate.delete({ where: { id } });
  }

  async findById(id: string) {
    const tpl = await this.prisma.paintStandardTemplate.findUnique({
      where: { id },
      include: { items: { include: { category: true, specialPaint: true } }, shops: { select: { id: true, name: true, code: true } } },
    });
    if (!tpl) return tpl;
    const names = await this.getLockedShopNames(id);
    return { ...tpl, lockedByPriceRule: names.length > 0, priceRuleShopNames: names };
  }

  async findAll() {
    const list = await this.prisma.paintStandardTemplate.findMany({
      include: { _count: { select: { shops: true, items: true } } },
      orderBy: { createdAt: 'desc' },
    });
    const linkedShops = await this.prisma.paintShop.findMany({
      where: { standardTemplateId: { not: null } },
      select: { standardTemplateId: true, name: true, priceRuleConfig: true },
    });
    const lockMap = new Map<string, string[]>();
    for (const s of linkedShops) {
      if (s.standardTemplateId && parseShopPriceRuleConfig(s.priceRuleConfig).enabled) {
        const arr = lockMap.get(s.standardTemplateId) || [];
        arr.push(s.name);
        lockMap.set(s.standardTemplateId, arr);
      }
    }
    return list.map(t => {
      const names = lockMap.get(t.id) || [];
      return { ...t, lockedByPriceRule: names.length > 0, priceRuleShopNames: names };
    });
  }

  /** 将模板项目同步刷新到所有已应用该模板的门店（覆盖门店标准快照） */
  private async syncTemplateToShops(templateId: string) {
    const template = await this.prisma.paintStandardTemplate.findUnique({
      where: { id: templateId },
      include: { items: true },
    });
    if (!template) throw new NotFoundException('标准模板不存在');

    const shops = await this.prisma.paintShop.findMany({
      where: { standardTemplateId: templateId },
      select: { id: true },
    });
    if (shops.length === 0) return { syncedShops: 0 };

    await this.prisma.$transaction(async tx => {
      await tx.paintStandard.deleteMany({
        where: { shopId: { in: shops.map(s => s.id) } },
      });
      if (template.items.length > 0) {
        await tx.paintStandard.createMany({
          data: shops.flatMap(shop =>
            template.items.map(item => ({
              shopId: shop.id,
              categoryId: item.categoryId,
              coefficient: item.coefficient,
              newPartAddition: item.newPartAddition,
              alias: item.alias,
              unit: item.unit,
            })),
          ),
        });
      }
    });

    return { syncedShops: shops.length };
  }

  /** 将标准模板应用到门店：复制模板项目到门店的 PaintStandard */
  async applyToShop(templateId: string, shopId: string) {
    const template = await this.prisma.paintStandardTemplate.findUnique({
      where: { id: templateId },
      include: { items: true },
    });
    if (!template) throw new NotFoundException('标准模板不存在');

    const shop = await this.prisma.paintShop.findUnique({ where: { id: shopId } });
    if (!shop) throw new NotFoundException('门店不存在');

    try {
      const priceCfg = shop.priceRuleConfig ? JSON.parse(shop.priceRuleConfig) : null;
      if (priceCfg?.enabled) {
        throw new BadRequestException('该门店已启用价格换算，幅数标准由元价配置直接生成，无需套用标准模板');
      }
    } catch (e) {
      if (e instanceof BadRequestException) throw e;
    }

    // 删除门店旧标准，写入模板标准
    await this.prisma.paintStandard.deleteMany({ where: { shopId } });

    if (template.items.length > 0) {
      await this.prisma.paintStandard.createMany({
        data: template.items.map(item => ({
          shopId,
          categoryId: item.categoryId,
          coefficient: item.coefficient,
          newPartAddition: item.newPartAddition,
          alias: item.alias,
          unit: item.unit,
        })),
      });
    }

    // 更新门店关联的标准模板
    await this.prisma.paintShop.update({
      where: { id: shopId },
      data: { standardTemplateId: templateId },
    });

    return { applied: template.items.length };
  }
}
