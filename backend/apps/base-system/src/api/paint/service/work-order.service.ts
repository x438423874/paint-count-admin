import { Injectable, NotFoundException, BadRequestException, ConflictException, Inject } from '@nestjs/common';
import { PaintImageType, PaintOrderStatus, Prisma } from '@prisma/client';
import { Jimp } from 'jimp';
import { WINSTON_MODULE_PROVIDER } from 'nest-winston';
import { Logger } from 'winston';

import { MetricsService } from '@lib/shared/metrics/metrics.service';
import { PaginationResult } from '@lib/shared/prisma/pagination';
import { PrismaService } from '@lib/shared/prisma/prisma.service';


import { SealService } from '../seal/seal.service';
import { CreateWorkOrderDto, UpdateWorkOrderDto, PageWorkOrderDto, WorkOrderItemDto } from '../work-order/dto/work-order.dto';

import { maskCustomerName, maskPhone, maskVin } from './customer-masking.util';
import {
  calculatePaintCount,
  centsToPaintCount,
  findDuplicateCategoryIds,
  isValidMonthString,
  normalizePlateNumber,
  resolveOrderSettlementMonth,
  shouldMigrateSettlementMonth,
  toPaintCents,
  toOrderAccessWhere,
  type OrderAccessScope,
} from './paint-calculation';
import { PaintImageService } from './paint-image.service';
import { PaintStatsCache } from './paint-stats-cache';
import { PaintVehicleService, type VehicleFieldKey } from './paint-vehicle.service';
import {
  assertValidPlateOrSuffix,
  buildAutoOrderNoBase,
  computeEffectiveCoefficient,
  computeItemPriceAmount,
  sumOrderItemAmounts,
  findModelCoefficient,
  isVinSuffixPlate,
  parseShopPriceRuleConfig,
  type ShopPriceRuleConfig,
} from './price-rule-config';


interface OrderItemCreateData {
  categoryId: string;
  quantity: number;
  paintCount: number;
  newPartQuantity: number;
  specialPaintId?: string | null;
  specialPaintMultiplier?: number | null;
  unitPrice?: number | null;
  amount?: number | null;
  overrideAmount?: number;
}

interface ItemDataWithOrderId extends OrderItemCreateData {
  orderId: string;
}

@Injectable()
export class WorkOrderService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly imageService: PaintImageService,
    private readonly metricsService: MetricsService,
    @Inject(WINSTON_MODULE_PROVIDER) private readonly logger: Logger,
    private readonly sealService: SealService,
    private readonly vehicleService: PaintVehicleService,
  ) {}

  /**
   * 一次性查询门店各部位的幅数系数，避免 N+1
   *
   * 系数优先级：**门店专属标准（paint_standard）> 标准模板（paint_standard_template_item）**
   *
   * 历史实现只读标准模板，导致在「门店标准」页维护的门店专属系数对幅数计算完全不生效
   * （页面上改了系数，工单算出来的幅数却没变）。这里先以模板为基线，再用门店标准覆盖。
   */
  private async getShopTemplateItemMap(
    shopId: string,
  ): Promise<{ itemMap: Map<string, { coefficient: number; newPartAddition: number }>; priceConfig: ShopPriceRuleConfig }> {
    const shop = await this.prisma.paintShop.findUnique({
      where: { id: shopId },
      include: {
        standardTemplate: {
          include: { items: true },
        },
        standards: true,
      },
    });

    const map = new Map<string, { coefficient: number; newPartAddition: number }>();
    // 标准模板基线 + 门店系数覆盖（启用元价设置时，模板与门店系数均已由元价设置同步，且禁止手工改）
    for (const item of shop?.standardTemplate?.items || []) {
      map.set(item.categoryId, {
        coefficient: Number(item.coefficient),
        newPartAddition: Number(item.newPartAddition),
      });
    }
    for (const std of (shop as any)?.standards || []) {
      map.set(std.categoryId, {
        coefficient: Number(std.coefficient),
        newPartAddition: parseShopPriceRuleConfig(shop?.priceRuleConfig).enabled ? 0 : Number(std.newPartAddition ?? 0),
      });
    }
    return { itemMap: map, priceConfig: parseShopPriceRuleConfig(shop?.priceRuleConfig) };
  }

  /** 门店历史部位频次：categoryId -> 出现次数（用于手动选部位下拉按常用排序） */
  async getCategoryFrequencies(shopId: string): Promise<Record<string, number>> {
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

  /**
   * 使受影响的统计缓存失效
   * 同时失效月度缓存与对应年度缓存，避免年度趋势停留在旧数据
   */
  private invalidateStatsCache(...months: (string | null | undefined)[]): void {
    const targets = new Set<string>();
    for (const month of months) {
      if (!month) continue;
      targets.add(month);
      const year = month.slice(0, 4);
      if (/^\d{4}$/.test(year)) targets.add(`y${year}`);
    }
    if (targets.size === 0) return;
    PaintStatsCache.invalidate([...targets]).catch(e => {
      this.logger?.warn?.(`统计缓存失效失败: ${e instanceof Error ? e.message : e}`);
    });
  }

  /** 一次性查询多个特殊车漆，避免 N+1 */
  private async getSpecialPaintMap(specialPaintIds: string[]): Promise<Map<string, { id: string; multiplier: number }>> {
    const map = new Map<string, { id: string; multiplier: number }>();
    const uniqueIds = [...new Set(specialPaintIds.filter(Boolean))];
    if (uniqueIds.length === 0) return map;

    const paints = await this.prisma.paintSpecialPaint.findMany({
      where: { id: { in: uniqueIds }, isActive: true },
    });
    for (const paint of paints) {
      map.set(paint.id, { id: paint.id, multiplier: Number(paint.multiplier) });
    }
    return map;
  }

  /** 按厘幅整数累加明细幅数，保证工单总幅数严格等于各明细之和 */
  private sumPaintCount(items: Array<{ paintCount: number }>): number {
    return centsToPaintCount(items.reduce((sum, item) => sum + toPaintCents(item.paintCount), 0));
  }

  /** 校验结算月份格式（空值允许） */
  private assertMonthFormat(month?: string | null): void {
    if (month !== undefined && month !== null && month !== '' && !isValidMonthString(month)) {
      throw new BadRequestException('结算月份格式应为合法的 yyyy-MM');
    }
  }

  /** 批量计算项目幅数与产值金额快照（金额仅价格模式门店生成） */
  private calculateItemsPaintCount(
    items: WorkOrderItemDto[],
    templateItemMap: Map<string, { coefficient: number; newPartAddition: number }>,
    specialPaintMap: Map<string, { id: string; multiplier: number }>,
    priceConfig?: ShopPriceRuleConfig,
    carModel?: string | null,
  ): OrderItemCreateData[] {
    const core = this.computeItemsPaintCore(items, templateItemMap, specialPaintMap, priceConfig, carModel);
    if (!priceConfig?.enabled) return core;
    return core.map((it, idx) => {
      const { unitPrice, amount } = computeItemPriceAmount(
        priceConfig,
        it.categoryId,
        carModel,
        it.quantity,
        items[idx]?.overrideAmount,
      );
      return { ...it, unitPrice, amount };
    });
  }

  /** 批量计算项目幅数，避免每个 item 单独查询数据库 */
  private computeItemsPaintCore(
    items: WorkOrderItemDto[],
    templateItemMap: Map<string, { coefficient: number; newPartAddition: number }>,
    specialPaintMap: Map<string, { id: string; multiplier: number }>,
    priceConfig?: ShopPriceRuleConfig,
    carModel?: string | null,
  ): OrderItemCreateData[] {
    const enabledPriceConfig = priceConfig?.enabled ? priceConfig : undefined;
    const ignoreSpecialPaint = Boolean(enabledPriceConfig?.ignoreSpecialPaint);

    return items.map(item => {
      const qty = Number(item.quantity ?? 1);
      const newQty = Number(item.newPartQuantity ?? 0);
      if (!Number.isInteger(qty) || qty < 1 || qty > 99) {
        throw new BadRequestException('部位数量必须为 1~99 的整数');
      }
      if (!Number.isInteger(newQty) || newQty < 0 || newQty > qty) {
        throw new BadRequestException('新件数量必须为不小于 0 且不大于部位数量的整数');
      }
      if (item.overridePaintCount !== undefined && item.overridePaintCount !== null) {
        if (!Number.isFinite(Number(item.overridePaintCount)) || Math.abs(Number(item.overridePaintCount)) > 9999.99) {
          throw new BadRequestException('覆盖幅数超出允许范围');
        }
      }

      const effectiveSpecialPaintId = ignoreSpecialPaint ? null : item.specialPaintId;
      // 手动覆盖幅数：直接使用用户指定的值，跳过自动计算
      if (item.overridePaintCount !== undefined && item.overridePaintCount !== null) {
        const specialPaint = effectiveSpecialPaintId ? specialPaintMap.get(effectiveSpecialPaintId) : null;
        const specialPaintId = specialPaint ? specialPaint.id : null;
        const specialPaintMultiplier = specialPaint ? specialPaint.multiplier : null;

        return {
          categoryId: item.categoryId,
          quantity: item.quantity || 1,
          paintCount: item.overridePaintCount,
          newPartQuantity: item.newPartQuantity || 0,
          specialPaintId,
          specialPaintMultiplier,
        };
      }

      // 车型专属价格（如全车喷漆按车型一口价/台）优先于部位默认系数；未命中则用门店生效系数
      const modelCoefficient = findModelCoefficient(enabledPriceConfig, item.categoryId, carModel);
      const templateItem = templateItemMap.get(item.categoryId);
      const coefficient = modelCoefficient !== undefined ? modelCoefficient : templateItem?.coefficient ?? 0;
      const newPartAddition = modelCoefficient !== undefined ? 0 : templateItem?.newPartAddition ?? 0;

      const specialPaint = effectiveSpecialPaintId ? specialPaintMap.get(effectiveSpecialPaintId) : null;
      const specialPaintMultiplier = specialPaint ? specialPaint.multiplier : null;
      const specialPaintId = specialPaint ? specialPaint.id : null;

      const result = calculatePaintCount({
        coefficient,
        newPartAddition,
        quantity: item.quantity || 1,
        newPartQuantity: item.newPartQuantity || 0,
        specialPaintMultiplier,
      });

      return {
        categoryId: item.categoryId,
        quantity: result.quantity,
        paintCount: result.paintCount,
        newPartQuantity: result.newPartQuantity,
        specialPaintId,
        specialPaintMultiplier: result.specialPaintMultiplier,
      };
    });
  }

  async quickCreate(shopId: string, buffer: Buffer, filename: string, mimetype: string, settlementMonth?: string, plateNumber?: string, ocrOrderNo?: string, thumbnailBuffer?: Buffer | null, customerName?: string, phone?: string, carModel?: string, vin?: string, brand?: string, orderDate?: string) {
    this.assertMonthFormat(settlementMonth);
    const finalOrderDate: Date | null = orderDate ? new Date(orderDate) : null;
    if (finalOrderDate && Number.isNaN(finalOrderDate.getTime())) {
      throw new BadRequestException('工单日期格式不正确');
    }
    const finalSettlementMonth = resolveOrderSettlementMonth(settlementMonth, finalOrderDate);
    // 封单校验放在写文件之前，避免已封单月份产生孤儿文件
    if (finalSettlementMonth) await this.sealService.assertNotSealed(shopId, finalSettlementMonth);

    // 先保存图片文件（事务外操作，不涉及数据库一致性）
    const url = await this.imageService.saveImageFile(buffer, filename, shopId, finalSettlementMonth, mimetype);
    let thumbnailUrl: string | undefined;
    if (thumbnailBuffer) {
      thumbnailUrl = await this.imageService.saveImageFile(thumbnailBuffer, `thumb_${filename}`, shopId, settlementMonth);
    }

    // 快速创建只录入基础信息，部位由用户后续在工单编辑页手动选择
    const totalPaintCount = 0;

    // 车牌精确命中系统车辆时，工单的不变属性（VIN/车型/品牌/客户名）优先采用系统沉淀值——
    // OCR 对这些字段的识别质量远低于多次工单沉淀 + 人工修正后的主档。
    // 电话是易变联系方式，保留纸质单上的 OCR 识别值。
    const normalizedPlate = normalizePlateNumber(plateNumber).slice(0, 50);
    const existingVehicle = normalizedPlate
      ? await this.vehicleService.findExactByPlate(normalizedPlate)
      : null;
    const orderVin = existingVehicle?.vin || vin || '';
    const orderCarModel = existingVehicle?.carModel || carModel || '';
    const orderBrand = existingVehicle?.brand || brand || '';
    const orderCustomerName = existingVehicle?.customerName || customerName || '';

    // 在事务内创建工单（批量上传时不自动生成工单号，等OCR填充）
    const order = await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      // 按车牌号 upsert 车辆主数据（自动沉淀，全局唯一）
      let vehicleId: string | undefined;
      if (normalizedPlate) {
        vehicleId = await this.vehicleService.upsertByPlateWithTx(tx, {
          plateNumber: normalizedPlate,
          vin: vin || undefined,
          carModel: carModel || undefined,
          brand: brand || undefined,
          customerName: customerName || undefined,
          phone: phone || undefined,
        }, shopId, finalOrderDate || undefined, {
          // 系统已有该车辆时不让 OCR 值改写主档属性（工单上的字段已优先采用系统值）
          preserveAttributesIfExisting: !!existingVehicle,
        });
      }

      const created = await tx.paintWorkOrder.create({
        data: {
          orderNo: ocrOrderNo || null,
          shopId,
          orderDate: finalOrderDate,
          plateNumber: normalizedPlate,
          carModel: orderCarModel,
          vin: orderVin,
          brand: orderBrand,
          customerName: orderCustomerName,
          phone: phone || '',
          vehicleId: vehicleId || null,
          totalPaintCount,
          status: 'PENDING',
          settlementMonth: finalSettlementMonth,
        },
        include: { items: { include: { category: true, specialPaint: true } }, shop: true },
      });

      await tx.paintWorkOrderImage.create({
        data: { orderId: created.id, url, thumbnailUrl, imageType: PaintImageType.BEFORE, fileSize: buffer.length },
      });

      return created;
    });

    // 事务提交后异步刷新车辆统计（不阻塞主流程）
    if (order.vehicleId) {
      this.vehicleService.refreshStats(order.vehicleId).catch((e) => {
        this.logger?.error?.(`刷新车辆统计失败: ${e instanceof Error ? e.message : e}`);
      });
    }

    this.invalidateStatsCache(finalSettlementMonth);

    return this.findById(order.id);
  }

  async create(dto: CreateWorkOrderDto) {
    let totalPaintCount = 0;
    const itemsData: OrderItemCreateData[] = [];

    if (dto.items?.length) {
      const categoryIds = dto.items.map(i => i.categoryId);
      const duplicates = findDuplicateCategoryIds(categoryIds);
      if (duplicates.length > 0) {
        throw new BadRequestException('不能重复选择同一部位');
      }

      const [{ itemMap: templateItemMap, priceConfig }, specialPaintMap] = await Promise.all([
        this.getShopTemplateItemMap(dto.shopId),
        this.getSpecialPaintMap(dto.items.map(i => i.specialPaintId).filter((id): id is string => Boolean(id))),
      ]);
      itemsData.push(...this.calculateItemsPaintCount(dto.items, templateItemMap, specialPaintMap, priceConfig, dto.carModel));
      totalPaintCount = this.sumPaintCount(itemsData);
    } else if (typeof dto.importTotalPaintCount === 'number' && Number.isFinite(dto.importTotalPaintCount)) {
      // 幅数汇总表（如「盛通别克油漆幅数」）：无明细部位列，直接以副数列作为总幅数
      totalPaintCount = dto.importTotalPaintCount;
    }

    this.assertMonthFormat(dto.settlementMonth);
    const orderDateObj = dto.orderDate ? new Date(dto.orderDate) : null;
    if (orderDateObj && Number.isNaN(orderDateObj.getTime())) {
      throw new BadRequestException('工单日期格式不正确');
    }
    const isAdjustment = dto.isAdjustment ?? totalPaintCount < 0;
    const orderStatus: PaintOrderStatus = (isAdjustment ? 'AUDITED' : 'PENDING') as PaintOrderStatus;
    const finalSettlementMonth = resolveOrderSettlementMonth(dto.settlementMonth, orderDateObj);
    if (finalSettlementMonth) await this.sealService.assertNotSealed(dto.shopId, finalSettlementMonth);
    const shopBaseInfo = await this.prisma.paintShop.findUnique({
      where: { id: dto.shopId },
      select: { code: true, priceRuleConfig: true },
    });
    const shopPriceCfg = parseShopPriceRuleConfig(shopBaseInfo?.priceRuleConfig);
    if (shopPriceCfg.allowVinSuffixPlate) {
      assertValidPlateOrSuffix(dto.plateNumber, true);
    }
    const created = await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      // 车架尾号兼容：开启 allowVinSuffixPlate 时，若填的是 6~8 位纯字母数字尾号且系统内完整 VIN 唯一匹配，自动换成完整车牌
      let finalPlate = dto.plateNumber === undefined ? undefined : normalizePlateNumber(dto.plateNumber).slice(0, 50);
      let finalVin = dto.vin;
      let finalCarModel = dto.carModel;
      if (finalPlate && shopPriceCfg.allowVinSuffixPlate && isVinSuffixPlate(finalPlate)) {
        const candidates = await tx.paintVehicle.findMany({
          where: { vin: { endsWith: finalPlate } },
          select: { plateNumber: true, vin: true, carModel: true },
          take: 20,
        });
        const fullVehicles = new Map<string, { vin: string | null; carModel: string | null }>();
        for (const c of candidates) {
          if (/^[\u4e00-\u9fa5]/.test(c.plateNumber)) {
            fullVehicles.set(c.plateNumber, { vin: c.vin, carModel: c.carModel });
          }
        }
        if (fullVehicles.size === 1) {
          const [matchedPlate, info] = [...fullVehicles.entries()][0];
          finalPlate = matchedPlate;
          if (!finalVin && info.vin) finalVin = info.vin;
          if (!finalCarModel && info.carModel) finalCarModel = info.carModel;
        }
      }

      // 按车牌号 upsert 车辆主数据（自动沉淀，全局唯一）
      let vehicleId: string | undefined;
      if (finalPlate && finalPlate.trim()) {
        vehicleId = await this.vehicleService.upsertByPlateWithTx(tx, {
          plateNumber: finalPlate,
          vin: finalVin || undefined,
          carModel: finalCarModel || undefined,
          brand: dto.brand || undefined,
          customerName: dto.customerName || undefined,
          phone: dto.phone || undefined,
          contactPerson: dto.contactPerson || undefined,
        }, dto.shopId, orderDateObj ?? undefined);
      }

      let orderNo = dto.orderNo?.trim() || null;
      if (!orderNo && shopPriceCfg.autoGenerateOrderNo) {
        orderNo = await this.nextUniqueAutoOrderNo(
          tx,
          buildAutoOrderNoBase(orderDateObj, finalPlate, shopBaseInfo?.code),
        );
      }
      const order = await tx.paintWorkOrder.create({
        data: {
          orderNo,
          shopId: dto.shopId,
          orderDate: orderDateObj,
          settlementMonth: finalSettlementMonth,
          carModel: finalCarModel,
          plateNumber: finalPlate,
          vin: finalVin,
          brand: dto.brand,
          customerName: dto.customerName,
          phone: dto.phone,
          contactPerson: dto.contactPerson,
          description: dto.description,
          vehicleId: vehicleId || null,
          totalPaintCount,
          totalAmount: sumOrderItemAmounts(itemsData, shopPriceCfg.enabled),
          remark: dto.remark,
          isAdjustment,
          status: orderStatus,
          items: { create: itemsData },
        },
        include: { items: { include: { category: true, specialPaint: true } }, shop: true },
      });
      return order;
    });

    this.metricsService.recordWorkOrderCreation(dto.shopId, 'manual');
    // 事务提交后再刷新车辆统计与失效缓存，避免回滚后基于未提交数据计算
    if (created.vehicleId) {
      this.vehicleService.refreshStats(created.vehicleId).catch((e) => {
        this.logger?.error?.(`刷新车辆统计失败: ${e instanceof Error ? e.message : e}`);
      });
    }
    this.invalidateStatsCache(created.settlementMonth || finalSettlementMonth);
    return created;
  }

  async update(dto: UpdateWorkOrderDto) {
    const existing = await this.prisma.paintWorkOrder.findUnique({
      where: { id: dto.id },
    });
    if (!existing) throw new NotFoundException('工单不存在');

    // 封单校验
    const month = existing.settlementMonth || this.getMonthFromDate(existing.orderDate);
    if (month) await this.sealService.assertNotSealed(existing.shopId, month);

    const audited = existing.status === 'AUDITED' || existing.status === 'SETTLED' || existing.status === 'ABNORMAL';

    // 已审核（含已结算、异常）的工单只允许修正 OCR 基础字段或返工标记，不能修改项目、门店、结算月份等
    this.assertMonthFormat(dto.settlementMonth);
    if (dto.plateNumber !== undefined) {
      const shopRow = await this.prisma.paintShop.findUnique({ where: { id: existing.shopId }, select: { priceRuleConfig: true } });
      if (parseShopPriceRuleConfig(shopRow?.priceRuleConfig).allowVinSuffixPlate) {
        assertValidPlateOrSuffix(dto.plateNumber, true);
      }
    }
    if ((existing.status === 'SETTLED' || existing.status === 'VOID') && (dto.isRework !== undefined || dto.reworkRemark !== undefined)) {
      throw new BadRequestException('已结算或已作废工单不允许修改返工标记');
    }
    const safeOcrFields = ['orderNo', 'plateNumber', 'customerName', 'phone', 'carModel', 'vin', 'brand', 'orderDate'] as const;
    const unsafeFields = ['shopId', 'settlementMonth', 'contactPerson', 'description', 'remark', 'items', 'isAdjustment'] as const;
    const hasUnsafeField = unsafeFields.some(field => dto[field] !== undefined);
    const isOcrCorrection = safeOcrFields.some(field => dto[field] !== undefined);
    const isReworkUpdate = dto.isRework !== undefined || dto.reworkRemark !== undefined;

    // 已结算的工单不允许修正OCR（含仅基础字段的请求），需先取消结算
    if (existing.status === 'SETTLED' && (isOcrCorrection || hasUnsafeField)) {
      throw new BadRequestException('已结算的工单不允许修正OCR，如需修改请先取消结算');
    }

    if (audited && hasUnsafeField) {
      throw new BadRequestException('已审核的工单只允许修正车牌号、工单号等基础信息');
    }

    if (audited && !isOcrCorrection && !isReworkUpdate) {
      throw new BadRequestException('已审核的工单只允许修正车牌号、工单号等基础信息');
    }

    const updateData: Prisma.PaintWorkOrderUpdateInput = {
      carModel: dto.carModel,
      // 车牌统一 trim + 大写，保证"按车牌去重统计车辆数"时同一台车只算一台
      plateNumber: dto.plateNumber === undefined ? undefined : normalizePlateNumber(dto.plateNumber).slice(0, 50),
      customerName: dto.customerName,
      phone: dto.phone,
      contactPerson: dto.contactPerson,
      description: dto.description,
      remark: dto.remark,
      isRework: dto.isRework,
      reworkRemark: dto.reworkRemark ? dto.reworkRemark.slice(0, 200) : dto.reworkRemark,
      isAdjustment: dto.isAdjustment,
    };

    // 支持编辑工单号（OCR识别可能有误）；开启无单号自动生成的门店留空时保留原编号或按规则补号
    if (dto.orderNo !== undefined) {
      const trimmedOrderNo = (dto.orderNo || '').trim();
      if (trimmedOrderNo) {
        updateData.orderNo = trimmedOrderNo;
      } else {
        const targetShopBase = await this.prisma.paintShop.findUnique({
          where: { id: dto.shopId || existing.shopId },
          select: { code: true, priceRuleConfig: true },
        });
        const cfg = parseShopPriceRuleConfig(targetShopBase?.priceRuleConfig);
        if (cfg.autoGenerateOrderNo) {
          updateData.orderNo = existing.orderNo || (await this.nextUniqueAutoOrderNo(
            this.prisma,
            buildAutoOrderNoBase(
              dto.orderDate !== undefined ? (dto.orderDate ? new Date(dto.orderDate) : null) : existing.orderDate,
              dto.plateNumber !== undefined ? dto.plateNumber : existing.plateNumber,
              targetShopBase?.code,
            ),
          ));
        } else {
          updateData.orderNo = dto.orderNo;
        }
      }
    }

    // 支持编辑工单日期
    if (dto.orderDate !== undefined) {
      updateData.orderDate = dto.orderDate ? new Date(dto.orderDate) : null;
    }

    // 校验目标门店+目标月份未封单（防止跨店/跨月改入已封单月份）
    const targetShopId = dto.shopId || existing.shopId;
    const nextOrderDate = updateData.orderDate !== undefined ? (updateData.orderDate as Date | null) : existing.orderDate;
    const targetMonth = dto.settlementMonth !== undefined
      ? (dto.settlementMonth || resolveOrderSettlementMonth(null, nextOrderDate))
      : (existing.settlementMonth || resolveOrderSettlementMonth(null, nextOrderDate));
    if (targetShopId !== existing.shopId || targetMonth !== month) {
      if (targetMonth) await this.sealService.assertNotSealed(targetShopId, targetMonth);
    }

    // 支持编辑门店
    if (dto.shopId !== undefined) {
      updateData.shop = { connect: { id: dto.shopId } };
    }

    // 支持编辑车架号
    if (dto.vin !== undefined) {
      updateData.vin = dto.vin;
    }

    // 支持编辑品牌
    if (dto.brand !== undefined) {
      updateData.brand = dto.brand;
    }

    // 已审核的 OCR 修正不修改项目、结算月份和总幅数
    if (!audited) {
      // 如果更新项目，一次性查询模板和特殊车漆，避免 N+1
      let calculatedItems: OrderItemCreateData[] | undefined;
      if (dto.items !== undefined) {
        const categoryIds = dto.items.map(i => i.categoryId);
        const duplicates = findDuplicateCategoryIds(categoryIds);
        if (duplicates.length > 0) {
          throw new BadRequestException('不能重复选择同一部位');
        }

        if (dto.items.length) {
          const [{ itemMap: templateItemMap, priceConfig }, specialPaintMap] = await Promise.all([
            this.getShopTemplateItemMap(existing.shopId),
            this.getSpecialPaintMap(dto.items.map(i => i.specialPaintId).filter((id): id is string => Boolean(id))),
          ]);
          const carModel = dto.carModel !== undefined ? dto.carModel : existing.carModel;
          calculatedItems = this.calculateItemsPaintCount(dto.items, templateItemMap, specialPaintMap, priceConfig, carModel);
        } else {
          // 显式传空数组表示清空全部部位，总幅数归零
          calculatedItems = [];
        }
      }

      if (dto.settlementMonth !== undefined || dto.orderDate !== undefined) {
        const oldMonth = existing.settlementMonth || this.getMonthFromDate(existing.orderDate);
        const newMonth = targetMonth;
        updateData.settlementMonth = newMonth;
        // 结算月份变更时迁移图片文件
        if (shouldMigrateSettlementMonth(oldMonth, newMonth)) {
          // 物理文件迁移放到事务提交后执行，避免事务回滚后文件已搬走的错配
        }
      }

      if (calculatedItems) {
        updateData.totalPaintCount = this.sumPaintCount(calculatedItems);
        updateData.totalAmount = sumOrderItemAmounts(calculatedItems, calculatedItems.some(i => i.amount != null));
        updateData.items = calculatedItems.length
          ? { deleteMany: {}, create: calculatedItems }
          : { deleteMany: {} };
      } else {
        updateData.totalPaintCount = existing.totalPaintCount;
      }
    }

    // 乐观锁：客户端传入编辑基准版本 updatedAt 时，在事务内以 FOR UPDATE 行锁比对最新版本，
    // 避免「事务外读完旧版本 → 他人提交 → 本事务覆盖写入」的 TOCTOU 并发覆盖问题。
    const expectedUpdatedAtMs = dto.updatedAt ? new Date(dto.updatedAt).getTime() : null;
    if (dto.updatedAt && (expectedUpdatedAtMs === null || Number.isNaN(expectedUpdatedAtMs))) {
      throw new BadRequestException('updatedAt 格式不正确');
    }

    const updated = await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      if (expectedUpdatedAtMs !== null) {
        const locked = await tx.$queryRaw<Array<{ updated_at: Date | null }>>`
          SELECT updated_at FROM paint_work_order WHERE id = ${dto.id} FOR UPDATE
        `;
        const currentMs = locked[0]?.updated_at ? new Date(locked[0].updated_at).getTime() : null;
        // DATETIME(3) 与 JS Date 均为毫秒精度，允许 1ms 序列化误差兜底
        if (currentMs === null || Math.abs(currentMs - expectedUpdatedAtMs) > 1) {
          throw new ConflictException('工单已被他人修改，请刷新最新内容后再保存');
        }
      }

      // 若车牌号或车辆相关字段有变更，同步 upsert 车辆主数据
      const hasVehicleFieldChange =
        dto.plateNumber !== undefined ||
        dto.vin !== undefined ||
        dto.carModel !== undefined ||
        dto.brand !== undefined ||
        dto.customerName !== undefined ||
        dto.phone !== undefined ||
        dto.contactPerson !== undefined;

      let vehicleId = existing.vehicleId;
      // 记录旧车辆ID，用于车牌变更后刷新旧车辆统计
      const oldVehicleId = existing.vehicleId;
      const plateForVehicle = dto.plateNumber !== undefined ? dto.plateNumber : existing.plateNumber;

      /**
       * 本次请求里用户显式提交的车辆字段，需要以工单为准回写车辆主数据。
       *
       * 典型场景：OCR 把车型识别成 "BYD7150ADHEV1 80KM尊贵型"，用户在工单上修正为
       * "海豹06DM-i"。智能合并策略（新值更长才覆盖）会认为新值"更不完整"而丢弃用户的修正，
       * 导致车辆管理里的主数据永远不跟随工单。
       * 未提交的字段仍走智能合并，避免自动化写入把主数据改坏。
       */
      const overwriteFields: VehicleFieldKey[] = [];
      if (dto.vin !== undefined) overwriteFields.push('vin');
      if (dto.carModel !== undefined) overwriteFields.push('carModel');
      if (dto.brand !== undefined) overwriteFields.push('brand');
      if (dto.customerName !== undefined) overwriteFields.push('customerName');
      if (dto.phone !== undefined) overwriteFields.push('phone');
      if (dto.contactPerson !== undefined) overwriteFields.push('contactPerson');

      if (plateForVehicle && plateForVehicle.trim()) {
        const newVehicleId = await this.vehicleService.upsertByPlateWithTx(tx, {
          plateNumber: normalizePlateNumber(plateForVehicle).slice(0, 50),
          vin: dto.vin !== undefined ? dto.vin || undefined : (existing.vin || undefined),
          carModel: dto.carModel !== undefined ? dto.carModel || undefined : (existing.carModel || undefined),
          brand: dto.brand !== undefined ? dto.brand || undefined : (existing.brand || undefined),
          customerName: dto.customerName !== undefined ? dto.customerName || undefined : (existing.customerName || undefined),
          phone: dto.phone !== undefined ? dto.phone || undefined : (existing.phone || undefined),
          contactPerson: dto.contactPerson !== undefined ? dto.contactPerson || undefined : (existing.contactPerson || undefined),
        }, dto.shopId || existing.shopId, dto.orderDate ? new Date(dto.orderDate) : (existing.orderDate || undefined), { overwriteFields });

        if (newVehicleId !== vehicleId) {
          vehicleId = newVehicleId;
          updateData.vehicle = { connect: { id: newVehicleId } };
        }
      } else if (dto.plateNumber !== undefined && !plateForVehicle?.trim()) {
        // 用户主动清空了车牌，解除车辆关联
        updateData.vehicle = { disconnect: true };
        vehicleId = null;
      }

      // 没有任何车辆字段变更时不调用 upsert，避免无意义写入
      void hasVehicleFieldChange;

      const result = await tx.paintWorkOrder.update({
        where: { id: dto.id },
        data: updateData,
        include: { items: { include: { category: true, specialPaint: true } }, shop: true },
      });

      return { result, vehicleId, oldVehicleId };
    });

    if (!audited && updateData.settlementMonth !== undefined) {
      const oldM = existing.settlementMonth;
      const newM = (updateData.settlementMonth as string | null) || null;
      if (shouldMigrateSettlementMonth(oldM, newM)) {
        await this.imageService.migrateImages(dto.id, oldM, newM).catch((e) => {
          this.logger?.error?.(`结算月份变更后迁移图片失败（URL 保留原目录仍可用）: ${e instanceof Error ? e.message : e}`);
        });
      }
    }

    // 事务提交后异步刷新车辆统计
    // 1) 新车辆（或未变更的当前车辆）统计刷新
    if (updated.vehicleId) {
      this.vehicleService.refreshStats(updated.vehicleId).catch((e) => {
        this.logger?.error?.(`刷新车辆统计失败: ${e instanceof Error ? e.message : e}`);
      });
    }
    // 2) 若车牌变更导致车辆切换，旧车辆统计也需刷新（移除本工单的贡献）
    if (updated.oldVehicleId && updated.oldVehicleId !== updated.vehicleId) {
      this.vehicleService.refreshStats(updated.oldVehicleId).catch((e) => {
        this.logger?.error?.(`刷新旧车辆统计失败: ${e instanceof Error ? e.message : e}`);
      });
    }

    // 结算月份 / 工单日期都可能被修改，新旧月份都要失效
    this.invalidateStatsCache(
      existing.settlementMonth || null,
      updated.result.settlementMonth || null,
      this.getMonthFromDate(existing.orderDate),
      this.getMonthFromDate(updated.result.orderDate),
    );

    return updated.result;
  }

  /** 设置/取消异常标注 */
  async setAbnormal(id: string, isAbnormal: boolean, abnormalRemark?: string) {
    const existing = await this.prisma.paintWorkOrder.findUnique({
      where: { id },
    });
    if (!existing) throw new NotFoundException('工单不存在');

    // 必须已审核才能标记异常
    if (existing.status !== 'AUDITED' && existing.status !== 'ABNORMAL') {
      throw new BadRequestException('工单未审核，不能标记异常');
    }
    await this.sealService.assertOrderNotSealed(id);

    const updated = await this.prisma.paintWorkOrder.update({
      where: { id },
      data: {
        abnormalRemark: isAbnormal ? (abnormalRemark || null) : null,
        status: isAbnormal ? ('ABNORMAL' as any) : ('AUDITED' as any),
      },
    });
    this.invalidateStatsCache(existing.settlementMonth || null, this.getMonthFromDate(existing.orderDate));
    return updated;
  }

  /** 作废工单：不再计入幅数统计与对账 */
  async setVoid(id: string, voidReason?: string, operator?: string) {
    const existing = await this.prisma.paintWorkOrder.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('工单不存在');
    if (existing.status === 'VOID') throw new BadRequestException('该工单已作废');
    // 封单的工单不允许作废
    const delMonth = existing.settlementMonth || this.getMonthFromDate(existing.orderDate) || this.getMonthFromDate(existing.createdAt);
    if (existing.shopId && delMonth) {
      await this.sealService.assertNotSealed(existing.shopId, delMonth);
    }
    const updated = await this.prisma.paintWorkOrder.update({
      where: { id },
      data: {
        status: 'VOID' as any,
        voidReason: voidReason || null,
        voidedAt: new Date(),
        voidedBy: operator || null,
        voidedFromStatus: String(existing.status),
      },
    });
    if (existing.vehicleId) {
      this.vehicleService.refreshStats(existing.vehicleId).catch((e) => {
        this.logger?.error?.(`作废工单后刷新车辆统计失败: ${e instanceof Error ? e.message : e}`);
      });
    }
    this.invalidateStatsCache(existing.settlementMonth || null);
    return updated;
  }

  /** 恢复已作废的工单到作废前的状态 */
  async unvoid(id: string) {
    const existing = await this.prisma.paintWorkOrder.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('工单不存在');
    if (existing.status !== 'VOID') throw new BadRequestException('该工单未作废，无法恢复');
    const restoreMonth = existing.settlementMonth || this.getMonthFromDate(existing.orderDate) || this.getMonthFromDate(existing.createdAt);
    if (existing.shopId && restoreMonth) {
      await this.sealService.assertNotSealed(existing.shopId, restoreMonth);
    }
    const restoredStatus = (existing as any).voidedFromStatus || 'AUDITED';
    const updated = await this.prisma.paintWorkOrder.update({
      where: { id },
      data: {
        status: restoredStatus as any,
        voidReason: null,
        voidedAt: null,
        voidedBy: null,
        voidedFromStatus: null,
      },
    });
    if (existing.vehicleId) {
      this.vehicleService.refreshStats(existing.vehicleId).catch((e) => {
        this.logger?.error?.(`恢复作废工单后刷新车辆统计失败: ${e instanceof Error ? e.message : e}`);
      });
    }
    this.invalidateStatsCache(existing.settlementMonth || null);
    return updated;
  }

  async delete(id: string) {
    const existing = await this.prisma.paintWorkOrder.findUnique({
      where: { id },
    });
    if (!existing) throw new NotFoundException('工单不存在');

    // 封单校验：已封单月份所有工单（含调整单）都不允许删除，需先解封
    const delMonth = existing.settlementMonth || this.getMonthFromDate(existing.orderDate);
    if (delMonth) await this.sealService.assertNotSealed(existing.shopId, delMonth);

    // 已审核（含已结算、异常）的工单不允许删除；但幅数调整单（纠正极）可删除
    if (!existing.isAdjustment && (existing.status === 'AUDITED' || existing.status === 'SETTLED' || existing.status === 'ABNORMAL')) {
      throw new BadRequestException('已审核的工单不允许删除');
    }

    // 先清理关联的图片文件和数据库记录
    await this.imageService.deleteOrderImages(id);

    const vehicleIdToRefresh = existing.vehicleId;

    const result = await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      // 删除数据库中的图片记录
      await tx.paintWorkOrderImage.deleteMany({ where: { orderId: id } });
      // 删除工单项
      await tx.paintWorkOrderItem.deleteMany({ where: { orderId: id } });
      // 删除工单（vehicleId 关系由 onDelete: SetNull 处理，但工单已删除所以无所谓）
      return tx.paintWorkOrder.delete({ where: { id } });
    });

    // 事务提交后异步刷新车辆统计（工单数 -1）
    if (vehicleIdToRefresh) {
      this.vehicleService.refreshStats(vehicleIdToRefresh).catch((e) => {
        this.logger?.error?.(`删除工单后刷新车辆统计失败: ${e instanceof Error ? e.message : e}`);
      });
    }

    this.invalidateStatsCache(delMonth || null, existing.settlementMonth || null);

    return result;
  }

  async findById(id: string, viewCustomer = true) {
    const record = await this.prisma.paintWorkOrder.findUnique({
      where: { id },
      include: {
        items: { include: { category: true, specialPaint: true } },
        images: { orderBy: { createdAt: 'desc' } },
        shop: true,
      },
    });
    const normalized: any = record;
    if (!record) return normalized;

    // 附带封单状态：详情页据此隐藏审核/结算/取消结算等修改入口（与列表口径一致）
    const month = record.settlementMonth || this.getMonthFromDate(record.orderDate);
    const seal = month
      ? await this.prisma.paintSettlementMonth.findUnique({
          where: { shopId_month: { shopId: record.shopId, month } },
          select: { isSealed: true },
        })
      : null;
    const finalized =
      record.status === 'SETTLED' || record.status === 'VOID' || !!seal?.isSealed;
    const customerMasked = !viewCustomer && finalized;
    let result: any = { ...normalized, _isSealed: !!seal?.isSealed, _customerMasked: customerMasked };
    if (customerMasked) {
      result.customerName = maskCustomerName(result.customerName);
      result.phone = maskPhone(result.phone);
      result.vin = maskVin(result.vin);
    }
    return result;
  }

  /**
   * 同单号在各结算月的工单摘要（列表「跨月结算」标签点击后的明细弹层）。
   * 只读汇总且不受查看人在岗期限制：跨月标签本身就是门店维度的事实，
   * 否则后入职员工看不到入职前月份的已结记录，标签幅数也就无从展示。
   */
  async findSettlementsByOrderNo(orderNo: string, shopId?: string, orderScope?: OrderAccessScope) {
    if (!orderNo) throw new BadRequestException('orderNo 不能为空');
    const accessWhere =
      !orderScope || orderScope.kind === 'all' ? undefined : toOrderAccessWhere(orderScope);
    return this.prisma.paintWorkOrder.findMany({
      where: { orderNo, status: { not: 'VOID' }, ...(shopId ? { shopId } : {}), ...(accessWhere ? { AND: [accessWhere] } : {}) },
      select: {
        id: true,
        orderNo: true,
        settlementMonth: true,
        totalPaintCount: true,
        status: true,
        orderDate: true,
        shop: { select: { id: true, name: true } },
      },
      orderBy: [{ settlementMonth: 'asc' }, { createdAt: 'asc' }],
    });
  }

  async page(
    dto: PageWorkOrderDto,
    orderScope?: OrderAccessScope,
    viewCustomer = true,
  ): Promise<PaginationResult<any> & { totalAmount: number | null }> {
    const current = Math.max(1, Number(dto.current) || 1);
    const size = Math.min(200, Math.max(1, Number(dto.size) || 10));

    // 状态筛选：直接按 status 字段筛选
    let statusFilter: Prisma.PaintWorkOrderWhereInput = {};
    const bizStatus = dto.status;
    if (bizStatus) {
      statusFilter = { status: bizStatus as any };
    }

    // 数据权限：all/未传 表示不限制（超管/财务），tenure 按门店在岗期过滤，none 无任何数据
    const accessWhere =
      !orderScope || orderScope.kind === 'all' ? undefined : toOrderAccessWhere(orderScope);

    const where: Prisma.PaintWorkOrderWhereInput = {
      // 若用户传入 shopId，需同时满足数据权限范围
      ...(dto.shopId && { shopId: dto.shopId }),
      // 车牌号 / 工单号 组合搜索（H5 列表共用一个搜索框）
      ...(dto.plateNumber && {
        OR: [
          { plateNumber: { contains: dto.plateNumber } },
          { orderNo: { contains: dto.plateNumber } },
        ],
      }),
      ...(dto.customerName && { customerName: { contains: dto.customerName } }),
      ...(dto.orderNo && { orderNo: { contains: dto.orderNo } }),
      ...(dto.settlementMonth && { settlementMonth: dto.settlementMonth }),
      ...statusFilter,
      ...(dto.isRework !== undefined && { isRework: dto.isRework }),
      ...(dto.isAdjustment !== undefined && {
        isAdjustment: dto.isAdjustment,
      }),
      // 部位 / 新件筛选：组合进同一个 items.some，确保匹配"同一工单项同时满足部位且为新件"
      ...((dto.categoryId || dto.isNewPart) && {
        items: {
          some: {
            ...(dto.categoryId ? { categoryId: dto.categoryId } : {}),
            ...(dto.isNewPart ? { newPartQuantity: { gt: 0 } } : {}),
          },
        },
      }),
      // 叠加数据权限过滤（含在岗期，与 dto.shopId 取交集）
      ...(accessWhere && { AND: [accessWhere] }),
    };

    // 若指定了 dto.shopId 但不在数据权限范围内，直接返回空
    if (
      orderScope?.kind === 'none' ||
      (orderScope?.kind === 'tenure' &&
        dto.shopId &&
        !orderScope.tenures.some(t => t.shopId === dto.shopId))
    ) {
      const empty: any = { current, size, total: 0, records: [] };
      if (dto.withCounts) {
        empty.statusCounts = { total: 0, draft: 0, pending: 0, audited: 0, settled: 0, abnormal: 0, void: 0 };
      }
      return empty;
    }

    // 总数、总幅数聚合、状态计数（可选，一次请求返回，减少 H5 往返）
    // 列表总幅数与月报口径一致：默认排除作废单（显式筛选 VOID 时按筛选条件统计）
    const sumWhere = bizStatus ? where : { ...where, status: { not: 'VOID' as const } };
    const [total, totalPaintCountAgg, statusCounts] = await Promise.all([
      this.prisma.paintWorkOrder.count({ where }),
      this.prisma.paintWorkOrder.aggregate({
        where: sumWhere,
        _sum: { totalPaintCount: true, totalAmount: true },
      }),
      dto.withCounts
        ? this.getStatusCounts(dto.shopId, dto.settlementMonth, orderScope)
        : Promise.resolve(undefined),
    ]);

    // 全局重复置顶：先取轻量字段（id/orderNo/settlementMonth/createdAt）全量排序，
    // 重复计数直接从轻量结果一次遍历统计，避免再一次 groupBy 全表扫描。
    const lightweight = await this.prisma.paintWorkOrder.findMany({
      where,
      select: { id: true, shopId: true, orderNo: true, settlementMonth: true, status: true, createdAt: true },
      orderBy: [{ orderNo: 'asc' }, { createdAt: 'asc' }],
    });
    // 查重键 = 门店 + 工单号 + 结算月；作废单不算重复，也不触发其它工单被判重
    const dupKeyOf = (shopId: string, orderNo?: string | null, m?: string | null) => `${shopId}|${orderNo || ''}|${m || ''}`;
    const duplicateCountMap = new Map<string, number>();
    for (const r of lightweight) {
      if (!r.orderNo || r.status === 'VOID') continue;
      const monthKey = dupKeyOf(r.shopId, r.orderNo, r.settlementMonth);
      // 计数包含自身：单条为 1，>1 才算重复（初始值必须为 0，否则单条会被误判为 2）
      duplicateCountMap.set(monthKey, (duplicateCountMap.get(monthKey) ?? 0) + 1);
    }
    // 全局稳定排序：有效重复工单优先，空工单号排最后，其余按 orderNo/createdAt
    const sortedIds = lightweight
      .map(r => {
        const monthKey = dupKeyOf(r.shopId, r.orderNo, r.settlementMonth);
        const isDup = r.status !== 'VOID' && !!r.orderNo && (duplicateCountMap.get(monthKey) || 1) > 1;
        return { id: r.id, orderNo: r.orderNo, createdAt: r.createdAt, _isDuplicate: isDup };
      })
      .sort((a, b) => {
        if (a._isDuplicate !== b._isDuplicate) return a._isDuplicate ? -1 : 1;
        if (!!a.orderNo !== !!b.orderNo) return a.orderNo ? -1 : 1;
        if (a.orderNo !== b.orderNo) return (a.orderNo || '').localeCompare(b.orderNo || '');
        return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      })
      .map(r => r.id);

    const pageIds = sortedIds.slice((current - 1) * size, current * size);

    if (pageIds.length === 0) {
      return {
        current,
        size,
        total,
        totalPaintCount: Number(totalPaintCountAgg._sum.totalPaintCount || 0),
        totalAmount: totalPaintCountAgg._sum.totalAmount != null ? Number(totalPaintCountAgg._sum.totalAmount) : null,
        records: [],
        ...(statusCounts ? { statusCounts } : {}),
      };
    }

    const pageRecords = await this.prisma.paintWorkOrder.findMany({
      where: { id: { in: pageIds } },
      include: {
        // H5 列表精简模式：列表卡片不展示工单项明细，跳过 items 联表查询与传输
        ...(dto.lite ? {} : { items: { include: { category: true, specialPaint: true } } }),
        // 列表页仅查询首图用于缩略图，避免图片过多导致响应臃肿
        images: { orderBy: { createdAt: 'desc' }, take: 1 },
        // 返回真实图片总数，供列表展示图片数量（不受首图 take:1 限制影响）
        _count: { select: { images: true } },
        shop: { select: { id: true, name: true, code: true } },
      },
    });
    // 按全局排序后的 id 顺序还原本页记录
    const recordById = new Map(pageRecords.map(r => [r.id, r]));
    // 跨月结算识别：同一 orderNo 在多个结算月份均有记录时，需在前端标注"其他月份有结算"
    const pageOrderNos = Array.from(
      new Set(pageRecords.map(r => r.orderNo).filter((n): n is string => !!n)),
    );
    // 跨月识别必须按门店维度统计，不能叠加查看人的数据权限（accessWhere/在岗期）——
    // 否则在岗期之前的历史月份结算会被权限过滤掉，跨月标签对后入职的员工不可见。
    const pageShopIds = Array.from(new Set(pageRecords.map(r => r.shopId).filter((v): v is string => !!v)));
    const crossMonthGroups = pageOrderNos.length
      ? await this.prisma.paintWorkOrder.groupBy({
          by: ['shopId', 'orderNo', 'settlementMonth'],
          where: {
            status: { not: 'VOID' },
            orderNo: { in: pageOrderNos },
            ...(dto.shopId ? { shopId: dto.shopId } : (pageShopIds.length > 0 && { shopId: { in: pageShopIds } })),
          },
          _sum: { totalPaintCount: true },
        })
      : [];
    // shopId|orderNo -> (结算月 -> 该月结算幅数合计)；按门店隔离，杜绝跨店同单号混算
    const monthsByOrderNo = new Map<string, Map<string, number>>();
    for (const g of crossMonthGroups) {
      if (!g.orderNo) continue;
      const key = `${g.shopId}|${g.orderNo}`;
      const byMonth = monthsByOrderNo.get(key) ?? new Map<string, number>();
      const monthKey = g.settlementMonth || '';
      byMonth.set(monthKey, (byMonth.get(monthKey) ?? 0) + Number(g._sum.totalPaintCount ?? 0));
      monthsByOrderNo.set(key, byMonth);
    }
    const enrichedRecords = pageIds
      .map(id => recordById.get(id))
      .filter((r): r is NonNullable<typeof r> => !!r)
      .map(record => {
        const normalized: any = record;
        const isVoid = record.status === 'VOID';
        const monthDupKey = dupKeyOf(record.shopId, record.orderNo, record.settlementMonth);
        const dupCount = !isVoid && record.orderNo ? (duplicateCountMap.get(monthDupKey) || 1) : 1;
        const byMonth = record.orderNo ? monthsByOrderNo.get(`${record.shopId}|${record.orderNo}`) : undefined;
        const currentMonthKey = record.settlementMonth || '';
        let otherMonthPaintCount = 0;
        for (const [mKey, monthSum] of byMonth ?? []) {
          if (mKey !== currentMonthKey) otherMonthPaintCount += monthSum;
        }
        const hasOtherMonthSettlement = !isVoid && (byMonth?.size || 1) > 1;
        return {
          ...normalized,
          _duplicateCount: dupCount,
          _isDuplicate: dupCount > 1,
          _hasOtherMonthSettlement: hasOtherMonthSettlement,
          _otherMonthPaintCount: Number(otherMonthPaintCount.toFixed(2)),
        };
      });

    // 批量查询当前页涉及的所有门店+月份的封单状态
    const shopMonthPairs = new Set<string>();
    for (const record of enrichedRecords) {
      const month = record.settlementMonth || this.getMonthFromDate(record.orderDate);
      if (month && record.shopId) {
        shopMonthPairs.add(`${record.shopId}|${month}`);
      }
    }
    const sealedSet = new Set<string>();
    if (shopMonthPairs.size > 0) {
      const sealConditions = Array.from(shopMonthPairs).map(pair => {
        const [shopId, month] = pair.split('|');
        return { shopId, month };
      });
      const sealedRecords = await this.prisma.paintSettlementMonth.findMany({
        where: {
          OR: sealConditions.map(c => ({ shopId: c.shopId, month: c.month, isSealed: true })),
        },
        select: { shopId: true, month: true },
      });
      for (const sr of sealedRecords) {
        sealedSet.add(`${sr.shopId}|${sr.month}`);
      }
    }
    for (const record of enrichedRecords) {
      const month = record.settlementMonth || this.getMonthFromDate(record.orderDate);
      (record as any)._isSealed = !!(month && record.shopId && sealedSet.has(`${record.shopId}|${month}`));
    }

    // 使用数据库聚合结果，避免内存 reduce
    const totalPaintCount = Number(totalPaintCountAgg._sum.totalPaintCount || 0);

    // 客户信息脱敏（按状态分级）：无 paint:work-order:view-customer 权限者，
    // 仅对完结数据脱敏（已结算/作废/封单月）；进行中的工单（草稿/待审核/已审核/异常）保持明文
    if (!viewCustomer) {
      for (const record of enrichedRecords) {
        const finalized =
          record.status === 'SETTLED' || record.status === 'VOID' || record._isSealed;
        if (finalized) {
          record.customerName = maskCustomerName(record.customerName) as any;
          record.phone = maskPhone(record.phone) as any;
          record.vin = maskVin(record.vin) as any;
          (record as any)._customerMasked = true;
        }
      }
    }
    return {
      current,
      size,
      total,
      totalPaintCount,
      totalAmount: totalPaintCountAgg._sum.totalAmount != null ? Number(totalPaintCountAgg._sum.totalAmount) : null,
      records: enrichedRecords,
      ...(statusCounts ? { statusCounts } : {}),
    };
  }

  /** 统计各状态的工单数量（单次 groupBy，替代 7 次 count 查询） */
  async getStatusCounts(
    shopId?: string,
    settlementMonth?: string,
    orderScope?: OrderAccessScope,
  ) {
    // 数据权限：all/未传 表示不限制，tenure 按门店在岗期过滤，none 无任何数据
    const accessWhere =
      !orderScope || orderScope.kind === 'all' ? undefined : toOrderAccessWhere(orderScope);

    const baseWhere: Prisma.PaintWorkOrderWhereInput = {
      ...(shopId && { shopId }),
      ...(settlementMonth && { settlementMonth }),
      ...(accessWhere && { AND: [accessWhere] }),
    };

    // 若指定了 shopId 但不在数据权限范围内，直接返回 0
    if (
      orderScope?.kind === 'none' ||
      (orderScope?.kind === 'tenure' &&
        shopId &&
        !orderScope.tenures.some(t => t.shopId === shopId))
    ) {
      return { total: 0, draft: 0, pending: 0, audited: 0, settled: 0, abnormal: 0, void: 0 };
    }

    const groups = await this.prisma.paintWorkOrder.groupBy({
      by: ['status'],
      where: baseWhere,
      _count: { _all: true },
      orderBy: { status: 'asc' },
    });
    const counts = { total: 0, draft: 0, pending: 0, audited: 0, settled: 0, abnormal: 0, void: 0 };
    const keyByStatus: Record<string, keyof typeof counts> = {
      DRAFT: 'draft',
      PENDING: 'pending',
      AUDITED: 'audited',
      SETTLED: 'settled',
      ABNORMAL: 'abnormal',
      VOID: 'void',
    };
    for (const g of groups) {
      const n = g._count?._all ?? 0;
      counts.total += n;
      const key = keyByStatus[g.status as string];
      if (key) counts[key] += n;
    }
    return counts;
  }

  async addItems(orderId: string, items: WorkOrderItemDto[]) {
    const order = await this.prisma.paintWorkOrder.findUnique({
      where: { id: orderId },
    });
    if (!order) throw new NotFoundException('工单不存在');

    // 封单校验
    await this.sealService.assertOrderNotSealed(orderId);

    // 已审核（含已结算、异常）的工单不允许添加项目
    if (order.status === 'AUDITED' || order.status === 'SETTLED' || order.status === 'ABNORMAL') {
      throw new BadRequestException('已审核的工单不允许修改');
    }

    // 校验重复部位
    const existingItems = await this.prisma.paintWorkOrderItem.findMany({
      where: { orderId },
      select: { categoryId: true },
    });
    const existingCategoryIds = new Set(existingItems.map(i => i.categoryId));
    for (const item of items) {
      if (existingCategoryIds.has(item.categoryId)) {
        throw new BadRequestException('不能重复选择同一部位');
      }
    }
    // 新增项之间也不能重复
    const newCategoryIds = items.map(i => i.categoryId);
    const duplicates = findDuplicateCategoryIds(newCategoryIds);
    if (duplicates.length > 0) {
      throw new BadRequestException('不能重复选择同一部位');
    }

    const [{ itemMap: templateItemMap, priceConfig }, specialPaintMap] = await Promise.all([
      this.getShopTemplateItemMap(order.shopId),
      this.getSpecialPaintMap(items.map(i => i.specialPaintId).filter((id): id is string => Boolean(id))),
    ]);
    const calculatedItems = this.calculateItemsPaintCount(items, templateItemMap, specialPaintMap, priceConfig, order.carModel);
    const itemsData: ItemDataWithOrderId[] = calculatedItems.map(item => ({ orderId, ...item }));
    const addedPaintCount = this.sumPaintCount(calculatedItems);

    const updated = await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      await tx.paintWorkOrderItem.createMany({ data: itemsData });
      return tx.paintWorkOrder.update({
        where: { id: orderId },
        data: {
          totalPaintCount: { increment: addedPaintCount },
          ...(priceConfig.enabled ? { totalAmount: { increment: sumOrderItemAmounts(calculatedItems, true) ?? 0 } } : {}),
        },
      });
    });
    this.invalidateStatsCache(order.settlementMonth || null);
    return updated;
  }

  /** 供价格配置保存前读取旧系数快照（用于识别手改幅数与重算对比） */
  async getTemplateAndPriceSnapshot(shopId: string) {
    return this.getShopTemplateItemMap(shopId);
  }

  /** 按拟保存的价格配置构造旧/新系数映射（用于保存前只读预览） */
  private buildPriceConfigItemMap(config: ShopPriceRuleConfig): Map<string, { coefficient: number; newPartAddition: number }> {
    const map = new Map<string, { coefficient: number; newPartAddition: number }>();
    if (config?.enabled) {
      for (const it of config.items) {
        map.set(it.categoryId, { coefficient: computeEffectiveCoefficient(it, config.basePaintPrice), newPartAddition: 0 });
      }
    }
    return map;
  }

  /** 构造待重算工单计划（只读），手改判定与存储精度统一按厘幅整数比较 */
  private async buildRecalcPlan(
    shopId: string,
    oldItemMap: Map<string, { coefficient: number; newPartAddition: number }>,
    oldPriceConfig: ShopPriceRuleConfig,
    newItemMap: Map<string, { coefficient: number; newPartAddition: number }>,
    newPriceConfig: ShopPriceRuleConfig,
  ) {
    const sealedRows = await this.prisma.paintSettlementMonth.findMany({
      where: { shopId, isSealed: true },
      select: { month: true },
    });
    const sealedSet = new Set(sealedRows.map(r => r.month));

    const orders = await this.prisma.paintWorkOrder.findMany({
      where: { shopId, status: { in: ['DRAFT', 'PENDING'] }, isAdjustment: false, items: { some: {} } },
      include: { items: true },
    });

    const specialIds = new Set<string>();
    for (const o of orders) {
      for (const it of o.items) {
        if (it.specialPaintId) specialIds.add(it.specialPaintId);
      }
    }
    const specialPaintMap = await this.getSpecialPaintMap([...specialIds]);

    const plan: Array<{ order: any; newCalc: ReturnType<WorkOrderService['calculateItemsPaintCount']>; newTotal: number }> = [];
    let skippedSealedOrders = 0;

    for (const order of orders) {
      if (order.settlementMonth && sealedSet.has(order.settlementMonth)) {
        skippedSealedOrders += 1;
        continue;
      }

      const baseInput: WorkOrderItemDto[] = order.items.map(it => ({
        categoryId: it.categoryId,
        quantity: it.quantity,
        newPartQuantity: it.newPartQuantity,
        specialPaintId: it.specialPaintId ?? undefined,
      }));
      const oldStandard = this.calculateItemsPaintCount(baseInput, oldItemMap, specialPaintMap, oldPriceConfig, order.carModel);
      const newInput: WorkOrderItemDto[] = order.items.map((it, idx) => {
        const cur = Number(it.paintCount);
        const manuallyModified = toPaintCents(cur) !== toPaintCents(oldStandard[idx].paintCount);
        return manuallyModified ? { ...baseInput[idx], overridePaintCount: cur } : baseInput[idx];
      });
      const newCalc = this.calculateItemsPaintCount(newInput, newItemMap, specialPaintMap, newPriceConfig, order.carModel);
      const newTotal = this.sumPaintCount(newCalc);

      const changed = toPaintCents(newTotal) !== toPaintCents(order.totalPaintCount)
        || newCalc.some((c, idx) => toPaintCents(c.paintCount) !== toPaintCents(order.items[idx].paintCount));
      if (!changed) continue;
      plan.push({ order, newCalc, newTotal });
    }
    return { plan, skippedSealedOrders };
  }

  /** 保存前只读预览重算影响（不写库） */
  async previewRecalcUnauditedOrdersByPriceConfig(
    shopId: string,
    oldItemMap: Map<string, { coefficient: number; newPartAddition: number }>,
    oldPriceConfig: ShopPriceRuleConfig,
    previewConfig: ShopPriceRuleConfig,
  ) {
    const newItemMap = this.buildPriceConfigItemMap(previewConfig);
    const { plan, skippedSealedOrders } = await this.buildRecalcPlan(
      shopId, oldItemMap, oldPriceConfig, newItemMap, previewConfig,
    );
    const totalDeltaCents = plan.reduce(
      (sum, e) => sum + toPaintCents(e.newTotal) - toPaintCents(e.order.totalPaintCount), 0,
    );
    return {
      affectedOrders: plan.length,
      skippedSealedOrders,
      totalPaintDelta: centsToPaintCount(totalDeltaCents),
      details: plan.slice(0, 30).map(e => ({
        orderId: e.order.id,
        orderNo: e.order.orderNo,
        plateNumber: e.order.plateNumber,
        settlementMonth: e.order.settlementMonth,
        oldTotal: Number(e.order.totalPaintCount),
        newTotal: e.newTotal,
        delta: centsToPaintCount(toPaintCents(e.newTotal) - toPaintCents(e.order.totalPaintCount)),
      })),
    };
  }

  /**
   * 修改默认金额/元价后，可选重算未封单的草稿/待审核工单幅数
   * - 只处理 DRAFT/PENDING 且非调整单、未封单月份的工单
   * - 与旧系数标准值一致（非手改）的明细按新系数重算；手改过幅数的明细保留原值
   */
  async recalcUnauditedOrdersByPriceConfig(
    shopId: string,
    oldItemMap: Map<string, { coefficient: number; newPartAddition: number }>,
    oldPriceConfig: ShopPriceRuleConfig,
  ): Promise<{ recalculatedOrders: number; skippedSealedOrders: number }> {
    const { itemMap: newItemMap, priceConfig: newPriceConfig } = await this.getShopTemplateItemMap(shopId);
    const { plan, skippedSealedOrders } = await this.buildRecalcPlan(
      shopId, oldItemMap, oldPriceConfig, newItemMap, newPriceConfig,
    );
    const vehicleIds = new Set<string>();

    await this.prisma.$transaction(async tx => {
      for (const { order, newCalc, newTotal } of plan) {
        for (let i = 0; i < order.items.length; i++) {
          await tx.paintWorkOrderItem.update({
            where: { id: order.items[i].id },
            data: {
              paintCount: newCalc[i].paintCount,
              newPartQuantity: newCalc[i].newPartQuantity,
              specialPaintId: newCalc[i].specialPaintId ?? null,
              specialPaintMultiplier: newCalc[i].specialPaintMultiplier ?? null,
              unitPrice: newCalc[i].unitPrice ?? null,
              amount: newCalc[i].amount ?? null,
            },
          });
        }
        await tx.paintWorkOrder.update({
          where: { id: order.id },
          data: { totalPaintCount: newTotal, totalAmount: sumOrderItemAmounts(newCalc, newPriceConfig.enabled) },
        });
        if (order.vehicleId) vehicleIds.add(order.vehicleId);
      }
    });

    for (const vid of vehicleIds) {
      this.vehicleService.refreshStats(vid).catch(e => {
        this.logger?.error?.(`价格重算后刷新车辆统计失败: ${e instanceof Error ? e.message : e}`);
      });
    }
    if (plan.length > 0) {
      PaintStatsCache.invalidate([]).catch(() => {});
    }
    return { recalculatedOrders: plan.length, skippedSealedOrders };
  }

  async removeItem(orderId: string, itemId: string) {
    const order = await this.prisma.paintWorkOrder.findUnique({
      where: { id: orderId },
    });
    if (!order) throw new NotFoundException('工单不存在');

    // 封单校验
    await this.sealService.assertOrderNotSealed(orderId);

    // 已审核（含已结算、异常）的工单不允许删除项目
    if (order.status === 'AUDITED' || order.status === 'SETTLED' || order.status === 'ABNORMAL') {
      throw new BadRequestException('已审核的工单不允许修改');
    }

    const item = await this.prisma.paintWorkOrderItem.findFirst({ where: { id: itemId, orderId } });
    if (!item) throw new NotFoundException('项目不存在');

    const updated = await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      await tx.paintWorkOrderItem.delete({ where: { id: itemId } });
      return tx.paintWorkOrder.update({
        where: { id: orderId },
        data: {
          totalPaintCount: { decrement: Number(item.paintCount) },
          ...(item.amount != null ? { totalAmount: { decrement: Number(item.amount) } } : {}),
        },
      });
    });
    this.invalidateStatsCache(order.settlementMonth || null);
    return updated;
  }

  async uploadImage(orderId: string, url: string, imageType: PaintImageType, description?: string) {
    const order = await this.prisma.paintWorkOrder.findUnique({ where: { id: orderId } });
    if (!order) throw new NotFoundException('工单不存在');

    return this.prisma.paintWorkOrderImage.create({
      data: { orderId, url, imageType, description },
    });
  }

  async saveAndUploadImage(orderId: string, buffer: Buffer, filename: string, mimetype: string, imageType: PaintImageType, description?: string, thumbnailBuffer?: Buffer | null) {
    const order = await this.prisma.paintWorkOrder.findUnique({ where: { id: orderId } });
    if (!order) throw new NotFoundException('工单不存在');
    await this.assertImageMutable(order);

    const url = await this.imageService.saveImageFile(buffer, filename, order.shopId, order.settlementMonth);
    let thumbnailUrl: string | undefined;
    if (thumbnailBuffer) {
      thumbnailUrl = await this.imageService.saveImageFile(thumbnailBuffer, `thumb_${filename}`, order.shopId, order.settlementMonth);
    }
    return this.prisma.paintWorkOrderImage.create({
      data: { orderId, url, thumbnailUrl, imageType, description, fileSize: buffer.length },
    });
  }

  async removeImage(imageId: string) {
    const image = await this.prisma.paintWorkOrderImage.findUnique({ where: { id: imageId } });
    if (!image) throw new NotFoundException('图片不存在');
    const owner = await this.prisma.paintWorkOrder.findUnique({ where: { id: image.orderId } });
    if (owner) await this.assertImageMutable(owner);

    // 删除物理文件
    await this.imageService.deletePhysicalFiles(image.url, image.thumbnailUrl);

    return this.prisma.paintWorkOrderImage.delete({ where: { id: imageId } });
  }

  /** 图片增删限制：封单月份或已结算/已作废工单不允许变更原始凭证图片 */
  private async assertImageMutable(order: { id: string; status: string }) {
    if (order.status === 'SETTLED' || order.status === 'VOID') {
      throw new BadRequestException('已结算或已作废工单不允许增删图片');
    }
    await this.sealService.assertOrderNotSealed(order.id);
  }

  /** 查询图片信息（供权限校验使用） */
  async findImageById(imageId: string) {
    return this.prisma.paintWorkOrderImage.findUnique({
      where: { id: imageId },
      select: { orderId: true },
    });
  }

  /** 获取门店信息（供 controller 拼接文件名使用） */
  async getShopName(shopId: string): Promise<string> {
    const shop = await this.prisma.paintShop.findUnique({ where: { id: shopId }, select: { name: true } });
    return shop?.name || '喷漆';
  }

  /** 获取门店的 Excel 模板配置 */
  async getShopExcelTemplateConfig(shopId: string): Promise<any | null> {
    const shop = await this.prisma.paintShop.findUnique({ where: { id: shopId }, select: { excelTemplateConfig: true } });
    if (!shop) throw new NotFoundException('门店不存在');
    return shop.excelTemplateConfig ? JSON.parse(shop.excelTemplateConfig) : null;
  }

  /** 获取门店的 OCR 品牌/车型映射配置 */
  async getShopOcrConfig(shopId: string): Promise<any | null> {
    const shop = await this.prisma.paintShop.findUnique({ where: { id: shopId }, select: { ocrConfig: true } });
    if (!shop) throw new NotFoundException('门店不存在');
    return shop.ocrConfig ? JSON.parse(shop.ocrConfig) : null;
  }

  /** 保存门店的 OCR 品牌/车型映射配置 */
  async saveShopOcrConfig(shopId: string, config: any): Promise<void> {
    await this.prisma.paintShop.update({ where: { id: shopId }, data: { ocrConfig: JSON.stringify(config) } });
  }

  /** 生成图片缩略图 base64 */
  async generateThumbnailBase64(buffer: Buffer, maxWidth: number): Promise<string> {
    try {
      const image = await Jimp.read(buffer);
      if (image.width > maxWidth) {
        image.resize({ w: maxWidth });
      }
      const thumbBuffer = await image.getBuffer('image/jpeg');
      return `data:image/jpeg;base64,${thumbBuffer.toString('base64')}`;
    } catch {
      return '';
    }
  }

  /** 生成全局不重复工单号：基础号未占用直接用，占用则追加 -2、-3…（同车同日多单不撞号、不触发重复工单标记） */
  private async nextUniqueAutoOrderNo(
    client: Pick<Prisma.TransactionClient, 'paintWorkOrder'>,
    base: string,
  ): Promise<string> {
    for (let seq = 1; seq < 10000; seq++) {
      const candidate = seq === 1 ? base : `${base}-${seq}`;
      const exists = await client.paintWorkOrder.findFirst({ where: { orderNo: candidate }, select: { id: true } });
      if (!exists) return candidate;
    }
    throw new BadRequestException('自动生成工单号失败，请手动填写工单号');
  }

  private getMonthFromDate(date: Date | null | undefined): string | null {
    if (!date) return null;
    const d = new Date(date);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  }
}
