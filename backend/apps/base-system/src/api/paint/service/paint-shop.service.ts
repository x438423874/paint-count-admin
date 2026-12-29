import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';

import { PaginationResult, pageArgs } from '@lib/shared/prisma/pagination';
import { PrismaService } from '@lib/shared/prisma/prisma.service';

import { CreateShopDto, UpdateShopDto, PageShopDto } from '../shop/dto/shop.dto';

@Injectable()
export class PaintShopService {
  constructor(private readonly prisma: PrismaService) {}

  async create(dto: CreateShopDto) {
    const data: any = {
      name: dto.name,
      code: dto.code,
      brand: dto.brand,
      address: dto.address,
      phone: dto.phone,
    };

    // 如果指定了标准模板，关联并复制标准到门店
    let template: any = null;
    if (dto.standardTemplateId) {
      template = await this.prisma.paintStandardTemplate.findUnique({
        where: { id: dto.standardTemplateId },
        include: { items: true },
      });
      if (!template) throw new NotFoundException('标准模板不存在');
      data.standardTemplateId = dto.standardTemplateId;
    }

    const shop = await this.prisma.paintShop.create({ data });

    // 如果关联了标准模板，复制模板项目到门店标准
    if (template?.items.length) {
      await this.prisma.paintStandard.createMany({
        data: template.items.map((item: any) => ({
          shopId: shop.id,
          categoryId: item.categoryId,
          coefficient: item.coefficient,
          newPartAddition: item.newPartAddition,
          alias: item.alias,
          unit: item.unit,
        })),
      });
    }

    return this.findById(shop.id);
  }

  async update(dto: UpdateShopDto) {
    const existing = await this.prisma.paintShop.findUnique({ where: { id: dto.id } });
    if (!existing) throw new NotFoundException('店铺不存在');

    const data: any = {
      name: dto.name,
      brand: dto.brand,
      address: dto.address,
      phone: dto.phone,
    };

    // 如果更换了标准模板，重新复制标准到门店
    if (dto.standardTemplateId !== undefined && dto.standardTemplateId !== existing.standardTemplateId) {
      data.standardTemplateId = dto.standardTemplateId || null;

      // 先删除旧标准
      await this.prisma.paintStandard.deleteMany({ where: { shopId: dto.id } });

      if (dto.standardTemplateId) {
        const template = await this.prisma.paintStandardTemplate.findUnique({
          where: { id: dto.standardTemplateId },
          include: { items: true },
        });
        if (!template) throw new NotFoundException('标准模板不存在');

        // 写入模板标准
        if (template.items.length) {
          await this.prisma.paintStandard.createMany({
            data: template.items.map((item: any) => ({
              shopId: dto.id,
              categoryId: item.categoryId,
              coefficient: item.coefficient,
              newPartAddition: item.newPartAddition,
              alias: item.alias,
              unit: item.unit,
            })),
          });
        }
      }
    }

    return this.prisma.paintShop.update({
      where: { id: dto.id },
      data,
      include: { standards: { include: { category: true } }, standardTemplate: true, excelTemplate: { select: { id: true, name: true } } },
    });
  }

  async delete(id: string) {
    const existing = await this.prisma.paintShop.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('店铺不存在');

    // 检查是否有关联的工单
    const orderCount = await this.prisma.paintWorkOrder.count({ where: { shopId: id } });
    if (orderCount > 0) {
      throw new BadRequestException(`该门店有 ${orderCount} 个工单，无法删除`);
    }

    return this.prisma.paintShop.delete({ where: { id } });
  }

  async findById(id: string) {
    return this.prisma.paintShop.findUnique({
      where: { id },
      include: {
        standards: { include: { category: true } },
        standardTemplate: true,
        excelTemplate: { select: { id: true, name: true } },
      },
    });
  }

  async page(dto: PageShopDto, accessibleShopIds?: string[] | null): Promise<PaginationResult<any>> {
    const { current, size, skip, take } = pageArgs(dto.current, dto.size);

    // 数据权限：accessibleShopIds 为 null 表示不限制，数组表示限制到这些门店
    const where = {
      ...(dto.name && { name: { contains: dto.name } }),
      ...(dto.brand && { brand: { contains: dto.brand } }),
      // 空数组表示未绑定任何门店 → 返回空列表；只有 null/undefined（超管/财务）才不限制
      ...(Array.isArray(accessibleShopIds) ? { id: { in: accessibleShopIds } } : {}),
    };
    const [records, total] = await Promise.all([
      this.prisma.paintShop.findMany({
        where,
        skip,
        take,
        orderBy: { createdAt: 'desc' },
        include: { standardTemplate: { select: { id: true, name: true } }, excelTemplate: { select: { id: true, name: true } } },
      }),
      this.prisma.paintShop.count({ where }),
    ]);
    return { current, size, total, records };
  }

  async findAll(accessibleShopIds?: string[] | null) {
    return this.prisma.paintShop.findMany({
      where: accessibleShopIds ? { id: { in: accessibleShopIds } } : undefined,
      orderBy: { createdAt: 'desc' },
      include: { standardTemplate: { select: { id: true, name: true } }, excelTemplate: { select: { id: true, name: true } } },
    });
  }

  async getCategoryAliasMap(shopId: string) {
    const shop = await this.prisma.paintShop.findUnique({
      where: { id: shopId },
      select: { categoryAliasMap: true },
    });
    if (!shop) throw new NotFoundException('店铺不存在');
    try {
      return shop.categoryAliasMap ? JSON.parse(shop.categoryAliasMap) : {};
    } catch {
      return {};
    }
  }

  async updateCategoryAliasMap(shopId: string, aliasMap: Record<string, string>) {
    const shop = await this.prisma.paintShop.findUnique({ where: { id: shopId } });
    if (!shop) throw new NotFoundException('店铺不存在');

    return this.prisma.paintShop.update({
      where: { id: shopId },
      data: { categoryAliasMap: JSON.stringify(aliasMap) },
    });
  }
}
