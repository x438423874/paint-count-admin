import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';

import { PrismaService } from '@lib/shared/prisma/prisma.service';

import { SealService } from '../seal/seal.service';
import { AuditWorkOrderDto } from '../work-order/dto/work-order.dto';

import { PaintStatsCache } from './paint-stats-cache';

@Injectable()
export class WorkOrderAuditService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sealService: SealService,
  ) {}

  private async invalidateMonth(month: string | null | undefined) {
    const targets: string[] = [];
    if (month) {
      targets.push(month, `y${month.slice(0, 4)}`);
    }
    await PaintStatsCache.invalidate(targets).catch(() => undefined);
  }

  /** 审核工单 */
  async audit(dto: AuditWorkOrderDto) {
    const existing = await this.prisma.paintWorkOrder.findUnique({
      where: { id: dto.id },
    });
    if (!existing) throw new NotFoundException('工单不存在');

    // 封单校验
    await this.sealService.assertOrderNotSealed(dto.id);

    if (existing.status === 'AUDITED' || existing.status === 'SETTLED' || existing.status === 'ABNORMAL' || existing.status === 'VOID') {
      throw new BadRequestException('工单已审核或已作废，不能重复审核');
    }

    // 空壳工单防线：非调整单、无部位明细且总幅数为 0 时不允许审核进入结算
    if (!existing.isAdjustment && Number(existing.totalPaintCount || 0) <= 0) {
      const itemCount = await this.prisma.paintWorkOrderItem.count({ where: { orderId: dto.id } });
      if (itemCount === 0) {
        throw new BadRequestException('工单未添加喷漆部位且总幅数为 0，请先补录部位再审核');
      }
    }

    // 带原状态条件的原子更新，防并发重复审核覆盖
    const res = await this.prisma.paintWorkOrder.updateMany({
      where: { id: dto.id, status: existing.status },
      data: {
        auditedAt: new Date(),
        auditedBy: dto.auditedBy || null,
        status: 'AUDITED' as any,
      },
    });
    if (res.count === 0) throw new BadRequestException('工单状态已变化，请刷新后重试');
    await this.invalidateMonth(existing.settlementMonth);
    return this.prisma.paintWorkOrder.findUnique({
      where: { id: dto.id },
      include: { items: { include: { category: true, specialPaint: true } }, shop: true },
    });
  }

  /** 批量审核：逐单复用单个审核逻辑（含封单/状态校验），失败不影响其余工单 */
  async batchAudit(
    ids: string[],
    auditedBy?: string,
  ): Promise<{ success: number; failed: number; errors: { id: string; message: string }[] }> {
    const errors: { id: string; message: string }[] = [];
    let success = 0;
    for (const id of ids) {
      try {
        await this.audit({ id, auditedBy });
        success += 1;
      } catch (e) {
        errors.push({ id, message: e instanceof Error ? e.message : String(e) });
      }
    }
    return { success, failed: errors.length, errors };
  }

  /** 取消审核 */
  async unaudit(id: string) {
    const existing = await this.prisma.paintWorkOrder.findUnique({
      where: { id },
    });
    if (!existing) throw new NotFoundException('工单不存在');

    // 封单校验
    await this.sealService.assertOrderNotSealed(id);

    if (existing.status !== 'AUDITED') {
      throw new BadRequestException('只有已审核且未结算、未异常的工单才能取消审核');
    }

    const res = await this.prisma.paintWorkOrder.updateMany({
      where: { id, status: 'AUDITED' },
      data: {
        auditedAt: null,
        auditedBy: null,
        status: 'PENDING' as any,
      },
    });
    if (res.count === 0) throw new BadRequestException('工单状态已变化，请刷新后重试');
    await this.invalidateMonth(existing.settlementMonth);
    return this.prisma.paintWorkOrder.findUnique({
      where: { id },
      include: { items: { include: { category: true, specialPaint: true } }, shop: true },
    });
  }
}
