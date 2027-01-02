import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';

import { Injectable, BadRequestException, NotFoundException, Inject, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { OcrStatus, PaintImageType, PendingImageStatus, Prisma } from '@prisma/client';
import { WINSTON_MODULE_PROVIDER } from 'nest-winston';
import { Logger as WinstonLogger } from 'winston';

import { PaginationResult, pageArgs } from '@lib/shared/prisma/pagination';
import { PrismaService } from '@lib/shared/prisma/prisma.service';

import { CorrectPendingImageOcrDto, PagePendingImageDto } from '../pending-image/dto/pending-image.dto';
import { SealService } from '../seal/seal.service';

import { OcrService } from './ocr.service';
import { correctOrderNo, OrderNoRule } from './order-no-corrector';
import {
  clampText,
  isValidMonthString,
  monthFromDate,
  normalizePlateNumber,
  resolveOrderSettlementMonth,
  sanitizePhoneNumber,
} from './paint-calculation';
import { PaintImageService } from './paint-image.service';
import { PaintVehicleService } from './paint-vehicle.service';
import { BACKEND_ROOT } from './upload-root';
import { WorkOrderLogService, WorkOrderLogAction } from './work-order-log.service';




/**
 * 图片池服务：上传图片到中间池 → OCR 识别（basic 模式，仅基础资料）→
 * 按 orderNo(+shopId+settlementMonth) 自动匹配已有工单 → 只填空缺字段、关联图片，
 * 绝不修改幅数/items/status。
 */
@Injectable()
export class PendingImageService implements OnApplicationBootstrap {
  private readonly logger = new Logger(PendingImageService.name);

  private readonly userNameCache = new Map<string, string>();

  /**
   * OCR 任务队列：批量上传时若同时发起几十路「方向检测 + 主模型 + 兜底模型」请求，
   * 会打满模型接口导致大量 60s 超时（This operation was aborted）被误判为识别失败。
   * 改为进程内 FIFO 限流（默认并发 2，可用 OCR_QUEUE_CONCURRENCY 调整），
   * 单张失败不影响队列，逐张稳定识别。
   */
  private readonly ocrConcurrency = Math.max(1, Number(process.env.OCR_QUEUE_CONCURRENCY) || 2);
  private readonly ocrMaxAutoRetry = Math.max(0, Number(process.env.OCR_MAX_AUTO_RETRY) || 1);
  private readonly ocrQueue: Array<{ pendingId: string; shopId: string; buffer: Buffer; attempt: number }> = [];
  private readonly ocrQueuedIds = new Set<string>();
  private activeOcrCount = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly workOrderLogService: WorkOrderLogService,
    private readonly imageService: PaintImageService,
    private readonly ocrService: OcrService,
    private readonly vehicleService: PaintVehicleService,
    private readonly sealService: SealService,
    @Inject(WINSTON_MODULE_PROVIDER) private readonly winston: WinstonLogger,
  ) {}

  // ==================== 上传 ====================

  /**
   * 上传单张图片到图片池，同步 OCR（basic 模式）+ 自动匹配
   * OCR 失败不阻断上传，仅标记 FAILED。
   */
  /**
   * 上传图片到图片池：仅保存文件 + 创建记录并立即返回（ocrStatus=PENDING）。
   * OCR 识别在后台异步进行（processOcr），用户无需等待即可离开页面。
   */
  async upload(params: {
    shopId: string;
    settlementMonth?: string;
    buffer: Buffer;
    filename: string;
    mimetype: string;
    thumbnailBuffer?: Buffer | null;
    uploadedBy?: string;
    source?: 'POOL' | 'CREATE';
  }) {
    const { shopId, settlementMonth, buffer, filename, mimetype, thumbnailBuffer, uploadedBy, source } = params;

    // 封单防线：指定结算月已封单时不允许再上传图片
    if (settlementMonth) {
      await this.sealService.assertNotSealed(shopId, settlementMonth);
    }

    // 1. 保存图片物理文件（与工单图片同目录结构，便于归类后直接复用 URL）
    const url = await this.imageService.saveImageFile(buffer, filename, shopId, settlementMonth);
    let thumbnailUrl: string | undefined;
    if (thumbnailBuffer) {
      thumbnailUrl = await this.imageService.saveImageFile(thumbnailBuffer, `thumb_${filename}`, shopId, settlementMonth);
    }

    const fileHash = crypto.createHash('md5').update(buffer).digest('hex');

    // 2. 创建池记录（先 PENDING，OCR 尚未开始）
    const pending = await this.prisma.paintPendingImage.create({
      data: {
        shopId,
        settlementMonth: settlementMonth || null,
        url,
        thumbnailUrl,
        fileSize: buffer.length,
        fileHash,
        status: PendingImageStatus.PENDING,
        ocrStatus: OcrStatus.PENDING,
        uploadedBy: uploadedBy || null,
        source: source === 'CREATE' ? 'CREATE' : 'POOL',
      },
    });

    // 3. 异步 OCR（不阻塞上传响应，失败仅更新状态，不影响上传成功）
    this.enqueueOcr(pending.id, shopId, buffer);

    return this.findById(pending.id);
  }

  /** 将 OCR 任务放入进程内队列（按 pendingId 去重，避免重复识别同一张图） */
  private enqueueOcr(pendingId: string, shopId: string, buffer: Buffer, attempt = 0): void {
    if (this.ocrQueuedIds.has(pendingId)) return;
    this.ocrQueuedIds.add(pendingId);
    this.ocrQueue.push({ pendingId, shopId, buffer, attempt });
    if (this.ocrQueue.length > 1) {
      this.logger.log(`图片池 OCR 队列: 等待 ${this.ocrQueue.length} 张，进行中 ${this.activeOcrCount}/${this.ocrConcurrency}`);
    }
    this.pumpOcrQueue();
  }

  /** 启动空闲的 OCR worker，直到队列为空或达到并发上限 */
  private pumpOcrQueue(): void {
    while (this.activeOcrCount < this.ocrConcurrency && this.ocrQueue.length > 0) {
      const task = this.ocrQueue.shift()!;
      this.activeOcrCount++;
      void this.processOcr(task.pendingId, task.shopId, task.buffer, task.attempt)
        .catch(() => {})
        .finally(() => {
          this.activeOcrCount--;
          this.ocrQueuedIds.delete(task.pendingId);
          this.pumpOcrQueue();
        });
    }
  }

  /** 是否为可自动重试的临时错误（超时/网络/限流/服务端 5xx） */
  private isTransientOcrError(error: unknown): boolean {
    const msg = error instanceof Error ? error.message : String(error);
    return /aborted|timeout|超时|fetch failed|network|ECONN|ETIMEDOUT|ENOTFOUND|socket|429|rate.?limit|too many|5\d\d/i.test(msg);
  }

  /** 把 OCR 异常转成用户可读的失败原因（写入 matchRemark，列表直接展示） */
  private describeOcrError(error: unknown): string {
    const msg = error instanceof Error ? error.message : String(error);
    if (/aborted|timeout|超时/i.test(msg)) return 'OCR 识别失败：模型响应超时，请重试';
    if (/fetch failed|network|ECONN|ETIMEDOUT|ENOTFOUND|socket|429|rate.?limit|too many|5\d\d/i.test(msg)) {
      return 'OCR 识别失败：模型服务繁忙，请稍后重试';
    }
    if (/JSON|解析/i.test(msg)) return 'OCR 识别失败：返回结果解析失败，请重试';
    return 'OCR 识别失败，请重试';
  }

  /**
   * 后台异步 OCR：标记 PROCESSING → 识别 → 写入结果 → 自动匹配。
   * 临时错误（超时/网络）自动延迟重试；重试后仍失败或不可重试错误才落 FAILED。
   */
  private async processOcr(pendingId: string, shopId: string, buffer: Buffer, attempt = 0): Promise<void> {
    try {
      await this.prisma.paintPendingImage.update({
        where: { id: pendingId },
        data: { ocrStatus: OcrStatus.PROCESSING },
      });

      const ocr = await this.ocrService.recognizeWithTemplate(buffer, shopId);

      // 工单号规则引导纠正：OCR 常见 O↔0、丢前导 0 等混淆，用门店规则做有界搜索，
      // 仅唯一候选匹配规则时才自动纠正（多候选/无候选保留原值走人工流程）
      let ocrOrderNo = ocr.orderNo || null;
      if (ocrOrderNo) {
        const shop = await this.prisma.paintShop.findUnique({
          where: { id: shopId },
          select: { orderNoRules: true },
        });
        let rules: OrderNoRule[] = [];
        try {
          rules = shop?.orderNoRules ? (JSON.parse(shop.orderNoRules) as OrderNoRule[]) : [];
        } catch {
          rules = [];
        }
        const correction = correctOrderNo(ocrOrderNo, rules);
        if (correction.corrected && correction.corrected !== correction.raw) {
          this.logger.log(
            `工单号自动纠正: ${correction.raw} -> ${correction.corrected} (pending=${pendingId})`,
          );
          ocrOrderNo = correction.corrected;
        }
      }

      await this.prisma.paintPendingImage.update({
        where: { id: pendingId },
        data: {
          ocrOrderNo: clampText(ocrOrderNo, 100) || null,
          ocrPlateNumber: clampText(ocr.plateNumber, 50) || null,
          ocrVin: clampText(ocr.vin, 30) || null,
          ocrCarModel: clampText(ocr.carModel, 100) || null,
          ocrBrand: clampText(ocr.brand, 50) || null,
          ocrCustomerName: clampText(ocr.customerName, 50) || null,
          ocrPhone: sanitizePhoneNumber(ocr.phone) || null,
          ocrDate: clampText(ocr.date, 20) || null,
          ocrRawJson: JSON.stringify(ocr),
          ocrStatus: OcrStatus.DONE,
        },
      });

      // 识别完成后按来源分流：
      //  CREATE（新建工单时上传）→ 用创建时参数（shopId/settlementMonth）+ OCR 资料补建工单，图片直接归属新工单
      //  POOL（图片池直接上传）→ 匹配已有工单
      // 注意：此阶段失败属于「识别成功但自动建单/匹配失败」，不能回写 ocrStatus=FAILED 覆盖已识别结果
      const fresh = await this.prisma.paintPendingImage.findUnique({ where: { id: pendingId } });
      try {
        if (fresh?.source === 'CREATE') {
          await this.createOrderFromPending(pendingId);
        } else {
          await this.autoMatch(pendingId);
        }
      } catch (postErr) {
        const msg = postErr instanceof Error ? postErr.message : String(postErr);
        this.logger.warn(`图片池 OCR 后处理失败 pendingId=${pendingId}: ${msg}`);
        await this.prisma.paintPendingImage
          .update({
            where: { id: pendingId },
            data: {
              status: PendingImageStatus.PENDING,
              matchRemark: clampText(`已识别，自动处理失败：${msg.split('\n')[0]}`, 500),
            },
          })
          .catch(() => {});
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (this.isTransientOcrError(e) && attempt < this.ocrMaxAutoRetry) {
        this.logger.warn(`图片池 OCR 临时失败，稍后自动重试(${attempt + 1}/${this.ocrMaxAutoRetry}) pendingId=${pendingId}: ${msg}`);
        setTimeout(() => {
          this.enqueueOcr(pendingId, shopId, buffer, attempt + 1);
        }, 5000 * (attempt + 1));
        return;
      }
      const remark = this.describeOcrError(e);
      this.logger.warn(`图片池 OCR 失败 pendingId=${pendingId}: ${msg}`);
      await this.prisma.paintPendingImage
        .update({
          where: { id: pendingId },
          data: { ocrStatus: OcrStatus.FAILED, status: PendingImageStatus.FAILED, matchRemark: remark },
        })
        .catch(() => {});
    }
  }

  /**
   * 将图片直接关联到指定工单（创建工单页“直接创建工单”模式使用）
   * 图片作为该工单的 BEFORE 图，不经图片池、不触发 OCR 自动建单/匹配。
   */
  /** 按上传者 id 解析用户名（缓存） */
  private async resolveUsername(userId?: string | null): Promise<string> {
    const uid = userId || ''
    if (!uid) return ''
    const hit = this.userNameCache.get(uid)
    if (hit !== undefined) return hit
    const u = await this.prisma.sysUser.findUnique({ where: { id: uid }, select: { username: true } })
    const name = u?.username || ''
    this.userNameCache.set(uid, name)
    return name
  }

  /** 汇聚点日志：自动匹配/人工指派/重复归档/补建的操作人 = 图片上传者 */
  private async logPendingAction(pending: any, target: { orderId: string; orderNo: string; shopId: string }, action: WorkOrderLogAction, detail?: string) {
    try {
      const actorName = await this.resolveUsername(pending?.uploadedBy)
      await this.workOrderLogService.log(
        target,
        { uid: pending?.uploadedBy || '', username: actorName },
        action, detail,
      )
    } catch { /* 日志失败不影响业务 */ }
  }

  async attachToOrder(params: { imageBuffer: Buffer; fileName: string; mimeType: string; shopId: string; orderId: string; operatorId?: string; operatorName?: string; thumbnailBuffer?: Buffer | null }) {
    const { imageBuffer, fileName, mimeType, shopId, orderId, operatorId, operatorName, thumbnailBuffer } = params

    // 校验工单存在且属于该门店
    const order = await this.prisma.paintWorkOrder.findFirst({ where: { id: orderId, shopId } })
    if (!order) {
      throw new BadRequestException('工单不存在或不属于当前门店')
    }
    await this.sealService.assertOrderNotSealed(order.id)

    const key = `${Date.now()}-${crypto.randomUUID()}-${fileName}`
    const url = await this.imageService.saveImageFile(imageBuffer, key, shopId, undefined)
    let thumbnailUrl: string | undefined
    if (thumbnailBuffer) {
      thumbnailUrl = await this.imageService.saveImageFile(thumbnailBuffer, `thumb_${key}`, shopId, undefined)
    }

    const created = await this.prisma.paintWorkOrderImage.create({
      data: {
        orderId: order.id,
        url,
        thumbnailUrl,
        imageType: PaintImageType.BEFORE,
        fileSize: imageBuffer.length,
        description: operatorName ? `上传人：${operatorName}` : undefined,
      },
    })

    this.logger.log(`图片已直接关联到工单 ${order.orderNo}(${order.id})，imageId=${created.id}`)
    await this.logPendingAction({ uploadedBy: operatorId }, { orderId: order.id, orderNo: order.orderNo || order.id, shopId: order.shopId }, 'IMAGE_ADD', '拍照建单图片关联')
    return created
  }

  /** 从记录的 url 读取原图 buffer（用于重试 / 启动恢复） */
  private async readPendingBuffer(url: string): Promise<Buffer> {
    const absPath = path.join(BACKEND_ROOT, url.replace(/^\//, ''));
    return fs.readFile(absPath);
  }

  // ==================== 自动匹配 ====================

  /**
   * 自动匹配：按 orderNo(+shopId+settlementMonth) 优先，车牌兜底。
   * 命中唯一 → MATCHED 并归类；多个候选 → NEEDS_REVIEW；无 → PENDING。
   */
  async autoMatch(pendingId: string): Promise<{ status: PendingImageStatus; matchedOrderId?: string; remark?: string }> {
    const pending = await this.prisma.paintPendingImage.findUnique({ where: { id: pendingId } });
    if (!pending) throw new NotFoundException('图片池记录不存在');
    if (pending.status === PendingImageStatus.MATCHED || pending.status === PendingImageStatus.MANUAL) {
      return { status: pending.status, matchedOrderId: pending.matchedOrderId || undefined };
    }

    const month = pending.settlementMonth || undefined;
    const orderNo = (pending.ocrOrderNo || '').trim();
    const plate = (pending.ocrPlateNumber || '').trim();

    // 1) orderNo 精确匹配
    if (orderNo) {
      const candidates = await this.prisma.paintWorkOrder.findMany({
        where: { orderNo, shopId: pending.shopId, ...(month ? { settlementMonth: month } : {}) },
        select: { id: true, orderNo: true, plateNumber: true, settlementMonth: true },
      });
      if (candidates.length === 1) {
        await this.applyMatch(pending, candidates[0], `按工单号 ${orderNo} 自动匹配`);
        return { status: PendingImageStatus.MATCHED, matchedOrderId: candidates[0].id, remark: `按工单号 ${orderNo} 自动匹配` };
      }
      if (candidates.length > 1) {
        await this.prisma.paintPendingImage.update({
          where: { id: pendingId },
          data: { status: PendingImageStatus.NEEDS_REVIEW, matchRemark: `工单号 ${orderNo} 命中 ${candidates.length} 条候选，待人工确认` },
        });
        return { status: PendingImageStatus.NEEDS_REVIEW, remark: `工单号命中 ${candidates.length} 条候选` };
      }
    }

    // 2) 车牌兜底匹配
    if (plate) {
      const candidates = await this.prisma.paintWorkOrder.findMany({
        where: { plateNumber: plate, shopId: pending.shopId, ...(month ? { settlementMonth: month } : {}) },
        select: { id: true, orderNo: true, plateNumber: true, settlementMonth: true },
      });
      if (candidates.length === 1) {
        await this.applyMatch(pending, candidates[0], `按车牌 ${plate} 自动匹配（建议核对）`);
        return { status: PendingImageStatus.MATCHED, matchedOrderId: candidates[0].id, remark: `按车牌 ${plate} 自动匹配` };
      }
      if (candidates.length > 1) {
        await this.prisma.paintPendingImage.update({
          where: { id: pendingId },
          data: { status: PendingImageStatus.NEEDS_REVIEW, matchRemark: `车牌 ${plate} 命中 ${candidates.length} 条候选，待人工确认` },
        });
        return { status: PendingImageStatus.NEEDS_REVIEW, remark: `车牌命中 ${candidates.length} 条候选` };
      }
    }

    // 3) 无匹配
    const remark = !orderNo && !plate ? 'OCR 未识别出工单号/车牌，等待人工指派' : '未匹配到对应工单，等待人工指派';
    await this.prisma.paintPendingImage.update({
      where: { id: pendingId },
      data: { status: PendingImageStatus.PENDING, matchRemark: remark },
    });
    return { status: PendingImageStatus.PENDING, remark };
  }

  // ==================== 归类到工单（核心：只填空，不动幅数） ====================

  /**
   * 把池图片归类到指定工单：
   *  - 仅当工单字段为空时填 OCR 值（plateNumber/vin/carModel/brand/customerName/phone/orderDate）
   *  - 关联一张 PaintWorkOrderImage（BEFORE）
   *  - 若新填入车牌且工单无 vehicleId → upsert 车辆并关联
   *  - 绝不修改 totalPaintCount / items / status
   * 标记池记录为指定状态（MATCHED 或 MANUAL）。
   */
  private async applyMatch(
    pending: { id: string; url: string; thumbnailUrl: string | null; fileSize: number | null; settlementMonth: string | null; ocrOrderNo: string | null; ocrPlateNumber: string | null; ocrVin: string | null; ocrCarModel: string | null; ocrBrand: string | null; ocrCustomerName: string | null; ocrPhone: string | null; ocrDate: string | null },
    order: { id: string },
    remark: string,
    status: PendingImageStatus = PendingImageStatus.MATCHED,
  ) {
    const fullOrder = await this.prisma.paintWorkOrder.findUnique({ where: { id: order.id } });
    // 封单防线：目标工单所属结算月已封单时不允许归类
    await this.sealService.assertOrderNotSealed(order.id);
    if (!fullOrder) throw new NotFoundException('目标工单不存在');

    // 作废工单不可归类。已审核/已结算允许「仅归档图片」模式（不改工单任何数据字段）：
    // Excel 导入并审核后的工单，现场补拍照片归档是正常业务，不应被拒之门外。
    const IMAGE_ONLY_STATUSES = ['AUDITED', 'SETTLED'];
    const STATUS_LABEL: Record<string, string> = {
      AUDITED: '已审核',
      SETTLED: '已结算',
      ABNORMAL: '异常',
      VOID: '已作废',
    };
    if (fullOrder.status === 'VOID') {
      const orderNo = fullOrder.orderNo || fullOrder.id;
      throw new BadRequestException(`工单「${orderNo}」已作废，不允许归类图片`);
    }
    const imageOnly = IMAGE_ONLY_STATUSES.includes(fullOrder.status);

    // 只填空字段（按列宽截断，避免 OCR 脏值导致写库失败）
    const fillEmpty = (cur: string | null | undefined, ocrVal: string | null | undefined, max: number): string | undefined => {
      const c = (cur ?? '').trim();
      const n = clampText((ocrVal ?? '').trim(), max);
      if (!n) return undefined;
      if (!c) return n;
      return undefined;
    };

    const newPlate = imageOnly ? undefined : fillEmpty(fullOrder.plateNumber, pending.ocrPlateNumber, 50);
    const newVin = imageOnly ? undefined : fillEmpty(fullOrder.vin, pending.ocrVin, 30);
    const newCarModel = imageOnly ? undefined : fillEmpty(fullOrder.carModel, pending.ocrCarModel, 100);
    const newBrand = imageOnly ? undefined : fillEmpty(fullOrder.brand, pending.ocrBrand, 50);
    const newCustomerName = imageOnly ? undefined : fillEmpty(fullOrder.customerName, pending.ocrCustomerName, 50);
    const newPhone = imageOnly ? undefined : fillEmpty(fullOrder.phone, sanitizePhoneNumber(pending.ocrPhone), 20);
    const newOrderDateStr = imageOnly
      ? undefined
      : fillEmpty(fullOrder.orderDate ? fullOrder.orderDate.toISOString().slice(0, 10) : null, pending.ocrDate, 20);

    await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const updateData: Prisma.PaintWorkOrderUpdateInput = {};

      if (newPlate) updateData.plateNumber = newPlate;
      if (newVin) updateData.vin = newVin;
      if (newCarModel) updateData.carModel = newCarModel;
      if (newBrand) updateData.brand = newBrand;
      if (newCustomerName) updateData.customerName = newCustomerName;
      if (newPhone) updateData.phone = newPhone;
      if (newOrderDateStr) updateData.orderDate = new Date(newOrderDateStr);

      // 若新填入车牌且工单未关联车辆 → upsert 车辆并关联
      const plateToUse = newPlate || fullOrder.plateNumber || '';
      if (plateToUse && !fullOrder.vehicleId) {
        const vehicleId = await this.vehicleService.upsertByPlateWithTx(
          tx,
          {
            plateNumber: plateToUse,
            vin: newVin || fullOrder.vin || undefined,
            carModel: newCarModel || fullOrder.carModel || undefined,
            brand: newBrand || fullOrder.brand || undefined,
            customerName: newCustomerName || fullOrder.customerName || undefined,
            phone: newPhone || fullOrder.phone || undefined,
          },
          fullOrder.shopId,
          newOrderDateStr ? new Date(newOrderDateStr) : fullOrder.orderDate || undefined,
        );
        updateData.vehicle = { connect: { id: vehicleId } };
      }

      if (Object.keys(updateData).length > 0) {
        await tx.paintWorkOrder.update({ where: { id: fullOrder.id }, data: updateData });
      }

      // 关联图片（不复用已有 url，直接新建记录）
      await tx.paintWorkOrderImage.create({
        data: {
          orderId: fullOrder.id,
          url: pending.url,
          thumbnailUrl: pending.thumbnailUrl,
          imageType: PaintImageType.BEFORE,
          fileSize: pending.fileSize,
        },
      });

      // 归类成功后从图片池清除该记录（图片已关联到工单，物理文件保留）
      await tx.paintPendingImage.delete({ where: { id: pending.id } });
    });

    // 事务外：若新关联了车辆，刷新车辆统计
    if (newPlate && !fullOrder.vehicleId) {
      const updated = await this.prisma.paintWorkOrder.findUnique({ where: { id: fullOrder.id }, select: { vehicleId: true } });
      if (updated?.vehicleId) {
        await this.vehicleService.refreshStats(updated.vehicleId).catch(() => void 0);
      }
    }

    this.winston.info?.(`图片池归类成功 pendingId=${pending.id} → orderId=${fullOrder.id} (${remark})`);

    // 操作日志：自动匹配/人工指派/同号归档汇聚到此，操作人 = 图片上传者
    await this.logPendingAction(pending, { orderId: fullOrder.id, orderNo: fullOrder.orderNo || fullOrder.id, shopId: fullOrder.shopId }, 'MATCH', remark)
  }

  // ==================== 人工指派 ====================

  /** 人工指派到指定工单（手动归类），同样只填空字段 + 关联图片 */
  async manualMatch(pendingId: string, orderId: string, remark?: string) {
    const pending = await this.prisma.paintPendingImage.findUnique({ where: { id: pendingId } });
    if (!pending) throw new NotFoundException('图片池记录不存在');
    if (pending.status === PendingImageStatus.MATCHED || pending.status === PendingImageStatus.MANUAL) {
      throw new BadRequestException('该图片已归类，无需重复操作');
    }
    const order = await this.prisma.paintWorkOrder.findUnique({ where: { id: orderId }, select: { id: true } });
    if (!order) throw new NotFoundException('目标工单不存在');

    await this.applyMatch(pending, order, remark || '人工指派归类', PendingImageStatus.MANUAL);
    return { id: pendingId, status: PendingImageStatus.MANUAL, matchedOrderId: order.id };
  }

  // ==================== 补建工单 ====================

  /**
   * 用 OCR 基础资料为池图片补建一条工单（无幅数、无 items、status=PENDING），
   * 并关联图片 + 沉淀车辆。适用于"图片来了但完全没有对应工单"的场景。
   */
  async createOrderFromPending(pendingId: string, settlementMonthOverride?: string) {
    const pending = await this.prisma.paintPendingImage.findUnique({ where: { id: pendingId } });
    if (!pending) throw new NotFoundException('图片池记录不存在');
    if (pending.status === PendingImageStatus.MATCHED || pending.status === PendingImageStatus.MANUAL) {
      throw new BadRequestException('该图片已归类，无需补建');
    }

    // 防重复建单：工单可能已通过 Excel 导入存在（先录台账后补图片的场景）。
    // 业务规则：同一结算月内同工单号不允许重复（幅数会重复计入结算）；跨结算月允许。
    if (settlementMonthOverride && !isValidMonthString(settlementMonthOverride)) {
      throw new BadRequestException('结算月份格式不正确');
    }
    const orderDate = pending.ocrDate ? new Date(pending.ocrDate) : null;
    // 统一写入非空结算月份：显式月份优先，否则按工单日期推导，再兜底当月
    const finalSettlementMonth =
      resolveOrderSettlementMonth(settlementMonthOverride || pending.settlementMonth, orderDate) ||
      monthFromDate(new Date())!;
    // 封单防线：补建目标结算月已封单时不允许操作
    await this.sealService.assertNotSealed(pending.shopId, finalSettlementMonth);
    const ocrOrderNo = (pending.ocrOrderNo || '').trim();
    // 同号处理按上传来源区分（业务规则）：
    //  POOL（图片池上传）→ 同号工单已存在时自动把图片归档到该工单
    //  CREATE（建单页上传，直接创建/OCR 两种模式）→ 不自动归类，照常创建新工单进列表，
    //    由用户在工单列表自行合并（duplicate 标记随返回体带给前端提示）
    const fromPool = pending.source === 'POOL';
    let duplicateOf: { id: string, orderNo: string } | null = null;
    if (ocrOrderNo) {
      const duplicated = await this.prisma.paintWorkOrder.findFirst({
        where: {
          shopId: pending.shopId,
          orderNo: ocrOrderNo,
          settlementMonth: finalSettlementMonth,
          status: { not: 'VOID' },
        },
        select: { id: true, orderNo: true, status: true, settlementMonth: true },
      });
      if (duplicated) {
        if (fromPool) {
          // 图片池上传：自动归档。applyMatch 处理锁定状态（已审核/已结算仅归档图片，作废不会出现在这里）。
          await this.applyMatch(pending, duplicated, '同号工单已存在，图片自动归档');
          return {
            id: pendingId,
            orderId: duplicated.id,
            orderNo: duplicated.orderNo,
            attached: true,
            status: PendingImageStatus.MANUAL,
          };
        }
        duplicateOf = { id: duplicated.id, orderNo: ocrOrderNo };
      }
    }
    const plate = normalizePlateNumber(pending.ocrPlateNumber || '');
    const ocrPhone = sanitizePhoneNumber(pending.ocrPhone);

    // 车牌精确命中系统车辆时，工单的不变属性（VIN/车型/品牌/客户名）优先采用系统沉淀值
    const existingVehicle = plate ? await this.vehicleService.findExactByPlate(plate) : null;
    const orderVin = clampText(existingVehicle?.vin || pending.ocrVin || '', 30);
    const orderCarModel = clampText(existingVehicle?.carModel || pending.ocrCarModel || '', 100);
    const orderBrand = clampText(existingVehicle?.brand || pending.ocrBrand || '', 50);
    const orderCustomerName = clampText(existingVehicle?.customerName || pending.ocrCustomerName || '', 50);

    const order = await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      // 沉淀车辆
      let vehicleId: string | undefined;
      if (plate) {
        vehicleId = await this.vehicleService.upsertByPlateWithTx(
          tx,
          {
            plateNumber: plate,
            vin: pending.ocrVin || undefined,
            carModel: pending.ocrCarModel || undefined,
            brand: pending.ocrBrand || undefined,
            customerName: pending.ocrCustomerName || undefined,
            phone: ocrPhone || undefined,
          },
          pending.shopId,
          orderDate || undefined,
          {
            // 系统已有该车辆时不让 OCR 值改写主档属性（工单上的字段已优先采用系统值）
            preserveAttributesIfExisting: !!existingVehicle,
          },
        );
      }

      const created = await tx.paintWorkOrder.create({
        data: {
          orderNo: pending.ocrOrderNo || null,
          shopId: pending.shopId,
          orderDate,
          plateNumber: clampText(plate, 50) || '',
          carModel: orderCarModel,
          vin: orderVin,
          brand: orderBrand,
          customerName: orderCustomerName,
          phone: ocrPhone,
          vehicleId: vehicleId || null,
          totalPaintCount: 0, // 无幅数
          status: 'PENDING',
          settlementMonth: finalSettlementMonth,
        },
      });

      await tx.paintWorkOrderImage.create({
        data: {
          orderId: created.id,
          url: pending.url,
          thumbnailUrl: pending.thumbnailUrl,
          imageType: PaintImageType.BEFORE,
          fileSize: pending.fileSize,
        },
      });

      // 补建工单并归类成功后，从图片池清除该记录（图片已关联到工单，物理文件保留）
      await tx.paintPendingImage.delete({ where: { id: pending.id } });

      return created;
    });

    if (order.vehicleId) {
      await this.vehicleService.refreshStats(order.vehicleId).catch(() => void 0);
    }
    // 操作日志：图片池 OCR 补建的新工单
    await this.logPendingAction(pending, { orderId: order.id, orderNo: order.orderNo || order.id, shopId: order.shopId }, 'CREATE', '图片池 OCR 补建工单')

    return {
      id: pendingId,
      orderId: order.id,
      orderNo: order.orderNo,
      attached: false,
      duplicate: !!duplicateOf,
      duplicateOfOrderId: duplicateOf?.id,
      status: PendingImageStatus.MANUAL,
    };
  }

  // ==================== 识别结果修正 ====================

  /**
   * 人工修正 OCR 识别结果（仅未归类的图片可修正），并可选择立即重新匹配。
   * 传了哪些字段就覆盖哪些字段，空串表示清空；未传的字段保持原值。
   * 修正后视为识别完成（ocrStatus=DONE），匹配状态复位为 PENDING，
   * 避免记录停留在此前的 FAILED / NEEDS_REVIEW 状态上。
   */
  async correctOcr(pendingId: string, dto: CorrectPendingImageOcrDto) {
    const pending = await this.prisma.paintPendingImage.findUnique({ where: { id: pendingId } });
    if (!pending) throw new NotFoundException('图片池记录不存在');
    if (pending.status === PendingImageStatus.MATCHED || pending.status === PendingImageStatus.MANUAL) {
      throw new BadRequestException('该图片已归类，不能修改识别结果');
    }
    // 封单防线：图片所属结算月已封单时不允许操作
    if (pending.settlementMonth) {
      await this.sealService.assertNotSealed(pending.shopId, pending.settlementMonth);
    }
    // 后台识别任务仍在进行时禁止修正，避免异步回调覆盖人工结果
    if (pending.ocrStatus === OcrStatus.PROCESSING) {
      throw new BadRequestException('图片正在识别中，请稍候再修正');
    }

    const norm = (v?: string | null): string | null => {
      const t = (v ?? '').trim();
      return t.length ? t : null;
    };

    const merged = {
      orderNo: dto.orderNo !== undefined ? norm(clampText(dto.orderNo, 100)) : pending.ocrOrderNo,
      plateNumber: dto.plateNumber !== undefined ? norm(clampText(dto.plateNumber, 50)) : pending.ocrPlateNumber,
      vin: dto.vin !== undefined ? norm(clampText(dto.vin, 30)) : pending.ocrVin,
      carModel: dto.carModel !== undefined ? norm(clampText(dto.carModel, 100)) : pending.ocrCarModel,
      brand: dto.brand !== undefined ? norm(clampText(dto.brand, 50)) : pending.ocrBrand,
      customerName: dto.customerName !== undefined ? norm(clampText(dto.customerName, 50)) : pending.ocrCustomerName,
      phone: dto.phone !== undefined ? norm(clampText(sanitizePhoneNumber(dto.phone), 20)) : pending.ocrPhone,
      date: dto.date !== undefined ? norm(clampText(dto.date, 20)) : pending.ocrDate,
    };

    // 同步原始识别 JSON，保证其它读取方（候选查询、导出等）拿到修正后的值
    let raw: Record<string, unknown> = {};
    try {
      raw = pending.ocrRawJson ? JSON.parse(pending.ocrRawJson) : {};
    } catch {
      raw = {};
    }

    await this.prisma.paintPendingImage.update({
      where: { id: pendingId },
      data: {
        ocrOrderNo: merged.orderNo,
        ocrPlateNumber: merged.plateNumber,
        ocrVin: merged.vin,
        ocrCarModel: merged.carModel,
        ocrBrand: merged.brand,
        ocrCustomerName: merged.customerName,
        ocrPhone: merged.phone,
        ocrDate: merged.date,
        ocrRawJson: JSON.stringify({ ...raw, ...merged }),
        settlementMonth: dto.settlementMonth !== undefined ? norm(dto.settlementMonth) : pending.settlementMonth,
        ocrStatus: OcrStatus.DONE,
        status: PendingImageStatus.PENDING,
        matchRemark: '识别结果已人工修正',
      },
    });

    let match: { status: PendingImageStatus; matchedOrderId?: string; remark?: string } | null = null;
    if (dto.rematch !== false) {
      match = await this.autoMatch(pendingId);
    }

    // 匹配成功时记录已被删除（图片已归入工单），此处返回 null 属正常
    const record = await this.findById(pendingId);
    this.winston.info?.(`图片池识别结果人工修正 pendingId=${pendingId} rematch=${dto.rematch !== false} → ${match?.status ?? 'NONE'}`);
    return { id: pendingId, record, match };
  }

  // ==================== 删除 ====================

  /**
   * 删除池图片记录。
   * 已归类(MATCHED/MANUAL)的：图片已被工单引用，仅删池记录，不删物理文件。
   * 未归类的：同时删物理文件。
   */
  async delete(pendingId: string) {
    const pending = await this.prisma.paintPendingImage.findUnique({ where: { id: pendingId } });
    if (!pending) throw new NotFoundException('图片池记录不存在');

    const isMatched = pending.status === PendingImageStatus.MATCHED || pending.status === PendingImageStatus.MANUAL;
    // 封单防线：已封单月份的图片不允许删除（已归类的按目标工单校验）
    if (pending.matchedOrderId) {
      await this.sealService.assertOrderNotSealed(pending.matchedOrderId);
    } else if (pending.settlementMonth) {
      await this.sealService.assertNotSealed(pending.shopId, pending.settlementMonth);
    }
    if (!isMatched) {
      // 未归类：删物理文件
      await this.imageService.deletePhysicalFiles(pending.url, pending.thumbnailUrl).catch(() => void 0);
    }
    await this.prisma.paintPendingImage.delete({ where: { id: pendingId } });
    return { ok: true };
  }

  // ==================== 查询 ====================

  async findById(id: string) {
    return this.prisma.paintPendingImage.findUnique({
      where: { id },
      include: {
        shop: { select: { id: true, name: true, code: true } },
        order: { select: { id: true, orderNo: true, plateNumber: true, settlementMonth: true, status: true } },
      },
    });
  }

  async page(dto: PagePendingImageDto, accessibleShopIds: string[] | null): Promise<PaginationResult<any>> {
    const { current, size, skip, take } = pageArgs(dto.current, dto.size, 20);

    const where: Prisma.PaintPendingImageWhereInput = {};
    if (dto.shopId) where.shopId = dto.shopId;
    if (dto.settlementMonth) where.settlementMonth = dto.settlementMonth;
    if (dto.status) where.status = dto.status;
    if (dto.keyword && dto.keyword.trim()) {
      const kw = dto.keyword.trim();
      where.OR = [
        { ocrOrderNo: { contains: kw } },
        { ocrPlateNumber: { contains: kw } },
      ];
    }
    // 数据权限：在可访问门店范围内（若指定了门店则进一步限定到该门店）
    if (accessibleShopIds !== null) {
      if (accessibleShopIds.length === 0) return { current, size, total: 0, records: [] };
      where.shopId = dto.shopId
        ? { in: accessibleShopIds, equals: dto.shopId }
        : { in: accessibleShopIds };
    }

    const [records, total] = await Promise.all([
      this.prisma.paintPendingImage.findMany({
        where,
        skip,
        take,
        orderBy: { createdAt: 'desc' },
        include: {
          shop: { select: { id: true, name: true, code: true } },
          order: { select: { id: true, orderNo: true, plateNumber: true, settlementMonth: true, status: true } },
        },
      }),
      this.prisma.paintPendingImage.count({ where }),
    ]);

    // 附带封单标记：已封单(门店,结算月)的图片前端隐藏归类/修改类操作
    const sealPairs = new Set<string>();
    for (const record of records) {
      const month = record.settlementMonth || record.order?.settlementMonth || null;
      if (record.shopId && month) sealPairs.add(`${record.shopId}|${month}`);
    }
    let sealedSet = new Set<string>();
    if (sealPairs.size > 0) {
      const sealedRows = await this.prisma.paintSettlementMonth.findMany({
        where: {
          isSealed: true,
          OR: Array.from(sealPairs).map((pair) => {
            const [shopId, month] = pair.split('|');
            return { shopId, month };
          }),
        },
        select: { shopId: true, month: true },
      });
      sealedSet = new Set(sealedRows.map((r) => `${r.shopId}|${r.month}`));
    }
    for (const record of records) {
      const month = record.settlementMonth || record.order?.settlementMonth || null;
      (record as any)._sealed = !!(record.shopId && month && sealedSet.has(`${record.shopId}|${month}`));
    }

    // 状态统计（仅按当前筛选范围外的全局统计更实用，这里返回当前门店范围的统计）
    return { current, size, total, records };
  }

  /** 状态计数（按门店+月份，含数据权限） */
  async statusCounts(shopId?: string, settlementMonth?: string, accessibleShopIds?: string[] | null) {
    const where: Prisma.PaintPendingImageWhereInput = {};
    if (shopId) where.shopId = shopId;
    if (settlementMonth) where.settlementMonth = settlementMonth;
    if (!shopId && accessibleShopIds !== null && accessibleShopIds !== undefined) {
      if (accessibleShopIds.length === 0) {
        return { PENDING: 0, MATCHED: 0, NEEDS_REVIEW: 0, MANUAL: 0, FAILED: 0, total: 0 };
      }
      where.shopId = { in: accessibleShopIds };
    }
    const grouped = await this.prisma.paintPendingImage.groupBy({
      by: ['status'],
      where,
      _count: { _all: true },
    });
    const result: Record<string, number> = {
      PENDING: 0, MATCHED: 0, NEEDS_REVIEW: 0, MANUAL: 0, FAILED: 0, total: 0,
    };
    let total = 0;
    for (const g of grouped) {
      result[g.status] = g._count._all;
      total += g._count._all;
    }
    result.total = total;
    return result;
  }

  /** 重新 OCR（异步：立即返回，后台重新识别） */
  async retryOcr(pendingId: string) {
    const pending = await this.prisma.paintPendingImage.findUnique({ where: { id: pendingId } });
    if (!pending) throw new NotFoundException('图片池记录不存在');
    if (pending.status === PendingImageStatus.MATCHED || pending.status === PendingImageStatus.MANUAL) {
      throw new BadRequestException('该图片已归类，无需重试');
    }
    // 封单防线：图片所属结算月已封单时不允许操作
    if (pending.settlementMonth) {
      await this.sealService.assertNotSealed(pending.shopId, pending.settlementMonth);
    }

    let buffer: Buffer;
    try {
      buffer = await this.readPendingBuffer(pending.url);
    } catch {
      throw new BadRequestException('图片文件不存在');
    }

    // 重置为处理中并立即返回，后台重新识别
    await this.prisma.paintPendingImage.update({
      where: { id: pendingId },
      data: { ocrStatus: OcrStatus.PROCESSING, status: PendingImageStatus.PENDING, matchRemark: 'OCR 重试中' },
    });

    this.enqueueOcr(pendingId, pending.shopId, buffer);
    return { id: pendingId };
  }

  /** 批量重试识别失败的图片（按当前数据权限/门店/月份范围） */
  async retryFailed(params: { shopId?: string; settlementMonth?: string; accessibleShopIds?: string[] | null }) {
    const where: Prisma.PaintPendingImageWhereInput = { status: PendingImageStatus.FAILED };
    if (params.shopId) {
      where.shopId = params.shopId;
    } else if (params.accessibleShopIds !== null && params.accessibleShopIds !== undefined) {
      if (params.accessibleShopIds.length === 0) return { total: 0, retried: 0, skipped: 0 };
      where.shopId = { in: params.accessibleShopIds };
    }
    if (params.settlementMonth) where.settlementMonth = params.settlementMonth;

    const failed = await this.prisma.paintPendingImage.findMany({
      where,
      select: { id: true },
      orderBy: { createdAt: 'asc' },
      take: 200,
    });
    let retried = 0;
    let skipped = 0;
    for (const item of failed) {
      try {
        await this.retryOcr(item.id);
        retried++;
      } catch {
        skipped++;
      }
    }
    if (retried > 0) this.logger.log(`图片池批量重试失败图片: 提交 ${retried} 张，跳过 ${skipped} 张`);
    return { total: failed.length, retried, skipped };
  }

  /**
   * 应用启动时恢复：扫描因服务重启等原因卡在 PENDING/PROCESSING 的图片，
   * 重新触发后台 OCR，避免记录永久停留在“识别中”。
   */
  async onApplicationBootstrap() {
    try {
      const stuck = await this.prisma.paintPendingImage.findMany({
        where: {
          ocrStatus: { in: [OcrStatus.PENDING, OcrStatus.PROCESSING] },
          status: { notIn: [PendingImageStatus.MATCHED, PendingImageStatus.MANUAL] },
        },
        take: 200,
        orderBy: { createdAt: 'asc' },
      });
      for (const s of stuck) {
        try {
          const buffer = await this.readPendingBuffer(s.url);
          this.enqueueOcr(s.id, s.shopId, buffer);
        } catch {
          // 文件缺失则标记为失败，避免反复重试
          await this.prisma.paintPendingImage
            .update({
              where: { id: s.id },
              data: { ocrStatus: OcrStatus.FAILED, status: PendingImageStatus.FAILED, matchRemark: 'OCR 恢复失败：原图缺失' },
            })
            .catch(() => {});
        }
      }
      if (stuck.length) this.logger.log(`图片池启动恢复：重新触发 ${stuck.length} 条未完成 OCR`);
    } catch (e) {
      this.logger.warn(`图片池启动恢复失败: ${e instanceof Error ? e.message : e}`);
    }
  }

  /** 查询候选工单（NEEDS_REVIEW 时前端展示候选列表用） */
  async findCandidates(pendingId: string) {
    const pending = await this.prisma.paintPendingImage.findUnique({ where: { id: pendingId } });
    if (!pending) throw new NotFoundException('图片池记录不存在');
    const month = pending.settlementMonth || undefined;
    const orderNo = (pending.ocrOrderNo || '').trim();
    const plate = (pending.ocrPlateNumber || '').trim();

    // 已审核/已结算/异常/作废的工单不可再归类，候选列表直接排除，避免用户点错触发拦截报错
    const where: Prisma.PaintWorkOrderWhereInput = {
      shopId: pending.shopId,
      status: { notIn: ['AUDITED', 'SETTLED', 'ABNORMAL', 'VOID'] },
      ...(month ? { settlementMonth: month } : {}),
    };
    if (orderNo) {
      where.OR = [{ orderNo: orderNo }, ...(plate ? [{ plateNumber: plate }] : [])];
    } else if (plate) {
      where.plateNumber = plate;
    } else {
      return [];
    }

    return this.prisma.paintWorkOrder.findMany({
      where,
      select: {
        id: true, orderNo: true, plateNumber: true, carModel: true, settlementMonth: true, status: true, orderDate: true, totalPaintCount: true,
      },
      orderBy: { orderDate: 'desc' },
      take: 20,
    });
  }
}
