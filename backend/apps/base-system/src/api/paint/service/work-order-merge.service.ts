import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '@lib/shared/prisma/prisma.service';

import { centsToPaintCount, generateMergeGroupId, toOrderAccessWhere, toPaintCents, type OrderAccessScope } from './paint-calculation';
import { PaintStatsCache } from './paint-stats-cache';
import { PaintVehicleService } from './paint-vehicle.service';

const MERGEABLE_STATUSES = new Set(['DRAFT', 'PENDING']);

@Injectable()
export class WorkOrderMergeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly vehicleService: PaintVehicleService,
  ) {}

  /**
   * 合并重复工单（仅限同门店、同结算月、未审核工单）：
   * 1. 图片迁移到目标工单；2. 目标缺失的基础字段由源工单补齐；
   * 3. 部位明细按 categoryId 合并数量并累加原单幅数快照（不重新定价），总幅数按合并后明细重算；
   * 4. 源工单在事务内删除，事务提交后刷新车辆统计与月报缓存。
   */
  async mergeOrders(targetId: string, sourceIds: string[]) {
    const uniqueSourceIds = [...new Set(sourceIds)].filter(id => id && id !== targetId);
    if (uniqueSourceIds.length === 0) {
      throw new BadRequestException('请指定需要合并的源工单（不能只有目标工单本身）');
    }

    const target = await this.prisma.paintWorkOrder.findUnique({
      where: { id: targetId },
      include: { items: true },
    });
    if (!target) throw new NotFoundException('目标工单不存在');
    if (!MERGEABLE_STATUSES.has(target.status)) {
      throw new BadRequestException('只有草稿或待审核状态的工单才能合并，请先取消审核');
    }

    const sources = await this.prisma.paintWorkOrder.findMany({
      where: { id: { in: uniqueSourceIds } },
      include: { items: true },
    });
    if (sources.length !== uniqueSourceIds.length) {
      throw new BadRequestException('部分源工单不存在或已被合并删除，请刷新后重试');
    }

    const vehicleIdsToRefresh = new Set<string>();
    if (target.vehicleId) vehicleIdsToRefresh.add(target.vehicleId);

    const result = await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      // 事务内重读状态，防并发审核后合并
      const freshTarget = await tx.paintWorkOrder.findUnique({ where: { id: targetId } });
      if (!freshTarget || !MERGEABLE_STATUSES.has(freshTarget.status)) {
        throw new BadRequestException('目标工单状态已变更，不能合并');
      }

      const orderedSources: typeof sources = [];
      for (const sourceId of uniqueSourceIds) {
        const source = sources.find(s => s.id === sourceId)!;
        const freshSource = await tx.paintWorkOrder.findUnique({
          where: { id: sourceId },
          select: { status: true, shopId: true, settlementMonth: true },
        });
        if (!freshSource || !MERGEABLE_STATUSES.has(freshSource.status)) {
          throw new BadRequestException(`源工单 ${source.orderNo || sourceId} 状态已变更或不可合并`);
        }
        if (freshSource.shopId !== freshTarget.shopId) {
          throw new BadRequestException('不同门店的工单不能合并');
        }
        if ((freshSource.settlementMonth || '') !== (freshTarget.settlementMonth || '')) {
          throw new BadRequestException('不能合并不同结算月份的工单');
        }
        orderedSources.push(source);
        if (source.vehicleId) vehicleIdsToRefresh.add(source.vehicleId);
      }

      // 补充目标工单缺失的基础信息（按 sourceIds 顺序，取第一个非空值）
      const patchData: Prisma.PaintWorkOrderUpdateInput = {};
      const fieldsToFill: (keyof typeof target)[] = [
        'plateNumber', 'carModel', 'vin', 'brand', 'customerName', 'phone',
        'contactPerson', 'description', 'remark', 'orderNo',
      ];
      for (const field of fieldsToFill) {
        const currentValue = target[field];
        if (currentValue === null || currentValue === undefined || currentValue === '') {
          for (const source of orderedSources) {
            const sourceValue = source[field];
            if (sourceValue !== null && sourceValue !== undefined && sourceValue !== '') {
              (patchData as any)[field] = sourceValue;
              break;
            }
          }
        }
      }

      // 若目标原本未关联车辆而补到了车牌，尝试关联已有车辆主档
      if (!target.vehicleId && patchData.plateNumber && typeof patchData.plateNumber === 'string') {
        const vehicle = await this.vehicleService.findExactByPlate(patchData.plateNumber);
        if (vehicle) patchData.vehicle = { connect: { id: vehicle.id } };
      }

      // 合并部位明细：同 categoryId 数量与新件数累加、幅数快照累加，避免丢部位/丢幅数
      interface MergedItem {
        categoryId: string;
        quantity: number;
        newPartQuantity: number;
        paintCountCents: number;
        specialPaintId: string | null;
        specialPaintMultiplier: Prisma.Decimal | number | null;
        remarks: string | null;
      }
      const mergedMap = new Map<string, MergedItem>();
      for (const item of [...target.items, ...orderedSources.flatMap(s => s.items)]) {
        const prev = mergedMap.get(item.categoryId);
        if (prev) {
          prev.quantity = Math.min(99, prev.quantity + item.quantity);
          prev.newPartQuantity = Math.min(prev.quantity, prev.newPartQuantity + item.newPartQuantity);
          prev.paintCountCents += toPaintCents(item.paintCount);
          if (!prev.specialPaintId && item.specialPaintId) {
            prev.specialPaintId = item.specialPaintId;
            prev.specialPaintMultiplier = item.specialPaintMultiplier;
          }
          if (!prev.remarks && item.remarks) prev.remarks = item.remarks;
        } else {
          mergedMap.set(item.categoryId, {
            categoryId: item.categoryId,
            quantity: item.quantity,
            newPartQuantity: Math.min(item.quantity, item.newPartQuantity),
            paintCountCents: toPaintCents(item.paintCount),
            specialPaintId: item.specialPaintId || null,
            specialPaintMultiplier: item.specialPaintMultiplier,
            remarks: item.remarks || null,
          });
        }
      }
      const mergedItems = [...mergedMap.values()];
      const totalPaintCount = centsToPaintCount(mergedItems.reduce((sum, i) => sum + i.paintCountCents, 0));

      await tx.paintWorkOrderItem.deleteMany({ where: { orderId: targetId } });
      if (mergedItems.length > 0) {
        await tx.paintWorkOrderItem.createMany({
          data: mergedItems.map(m => ({
            orderId: targetId,
            categoryId: m.categoryId,
            quantity: m.quantity,
            newPartQuantity: m.newPartQuantity,
            paintCount: centsToPaintCount(m.paintCountCents),
            specialPaintId: m.specialPaintId,
            specialPaintMultiplier: m.specialPaintMultiplier,
            remarks: m.remarks,
          })),
        });
      }

      // 迁移图片到目标工单并删除源工单
      await tx.paintWorkOrderImage.updateMany({
        where: { orderId: { in: uniqueSourceIds } },
        data: { orderId: targetId },
      });
      // 源单历史操作日志改挂到目标单（保留原 order_no 字段便于追溯原单号），避免删源单后日志断链
      await tx.paintWorkOrderLog.updateMany({
        where: { orderId: { in: uniqueSourceIds } },
        data: { orderId: targetId },
      });
      await tx.paintWorkOrder.deleteMany({ where: { id: { in: uniqueSourceIds } } });

      return tx.paintWorkOrder.update({
        where: { id: targetId },
        data: { mergeGroupId: generateMergeGroupId(target.mergeGroupId), ...patchData, totalPaintCount },
        include: {
          items: { include: { category: true, specialPaint: true } },
          images: { orderBy: { createdAt: 'desc' } },
          shop: true,
        },
      });
    });

    // 事务提交后刷新受影响车辆统计与月报缓存
    for (const vid of vehicleIdsToRefresh) {
      this.vehicleService.refreshStats(vid).catch(() => {});
    }
    if (target.settlementMonth) {
      await PaintStatsCache.invalidate([target.settlementMonth, `y${target.settlementMonth.slice(0, 4)}`]).catch(() => undefined);
    }

    return result;
  }

  /** 查询重复工单列表：强制限定同门店（优先传入 shopId，否则按 excludeId 所属门店兜底）+ 同结算月，排除作废单 */
  async findDuplicateOrders(
    orderNo: string,
    excludeId?: string,
    orderScope?: OrderAccessScope,
    settlementMonth?: string,
    shopId?: string,
  ) {
    let effectiveShopId = shopId;
    if (!effectiveShopId && excludeId) {
      const self = await this.prisma.paintWorkOrder.findUnique({ where: { id: excludeId }, select: { shopId: true } });
      effectiveShopId = self?.shopId;
    }
    const where: Prisma.PaintWorkOrderWhereInput = {
      orderNo,
      status: { not: 'VOID' },
      ...(effectiveShopId ? { shopId: effectiveShopId } : {}),
    };
    if (excludeId) {
      where.id = { not: excludeId };
    }
    const accessWhere =
      !orderScope || orderScope.kind === 'all' ? undefined : toOrderAccessWhere(orderScope);
    if (accessWhere) {
      where.AND = [accessWhere];
    }
    if (settlementMonth !== undefined) {
      where.settlementMonth = settlementMonth || null;
    }
    return this.prisma.paintWorkOrder.findMany({
      where,
      include: {
        items: { include: { category: true } },
        images: { select: { id: true } },
        shop: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: 'asc' },
    });
  }
}
