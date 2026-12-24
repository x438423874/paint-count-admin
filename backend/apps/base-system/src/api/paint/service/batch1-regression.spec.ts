import { BadRequestException } from '@nestjs/common';

import { SealService } from '../seal/seal.service';

import { OcrService } from './ocr.service';
import {
  calculatePaintCount,
  isValidMonthString,
  monthFromDate,
  normalizePlateNumber,
  resolveOrderSettlementMonth,
} from './paint-calculation';
import { PaintImageService } from './paint-image.service';
import { PaintShopService } from './paint-shop.service';
import { WorkOrderAuditService } from './work-order-audit.service';
import { WorkOrderMergeService } from './work-order-merge.service';
import { WorkOrderService } from './work-order.service';

jest.mock('./paint-stats-cache', () => ({
  PaintStatsCache: {
    invalidate: jest.fn().mockResolvedValue(undefined),
    get: jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue(undefined),
    buildKey: jest.fn().mockResolvedValue('k'),
  },
}));

describe('第一批修复回归测试', () => {
  describe('幅数计算精度与月份/车牌工具', () => {
    it('明细幅数先四舍五入到 2 位，避免 0.3*3 浮点尾差', () => {
      const r = calculatePaintCount({
        coefficient: 0.3,
        newPartAddition: 0.05,
        quantity: 3,
        newPartQuantity: 1,
        specialPaintMultiplier: 1.1,
      });
      // (0.3*2 + 0.35*1) * 1.1 = 0.95 * 1.1 = 1.045 -> 1.05
      expect(Number.isFinite(r.paintCount)).toBe(true);
      expect(Math.round(r.paintCount * 100)).toBe(r.paintCount * 100);
    });

    it('车牌归一化去除间隔点、空格、横线并转大写', () => {
      expect(normalizePlateNumber(' 粤a·12345 ')).toBe('粤A12345');
      expect(normalizePlateNumber('粤A 123·45')).toBe('粤A12345');
      expect(normalizePlateNumber('ＥＦ·12345')).toBe('EF12345');
    });

    it('月份格式校验与归属月推导', () => {
      expect(isValidMonthString('2026-12')).toBe(true);
      expect(isValidMonthString('2026-13')).toBe(false);
      expect(isValidMonthString('../../etc')).toBe(false);
      expect(monthFromDate(new Date(2026, 4, 2))).toBe('2026-05');
      expect(resolveOrderSettlementMonth('2026-06', '2026-05-02')).toBe('2026-06');
      expect(resolveOrderSettlementMonth('', new Date(2026, 11, 1))).toBe('2026-12');
    });
  });

  describe('OCR 基础字段清洗与品牌推断', () => {
    function makeOcr(llmPayload: Record<string, any>) {
      const llmMock = { recognize: jest.fn().mockResolvedValue(llmPayload) };
      const prismaMock = { paintShop: { findUnique: jest.fn().mockResolvedValue(null) } };
      const metricsMock = { recordOcrRecognition: jest.fn() };
      const noRuleMock = { getRules: jest.fn().mockResolvedValue([]), correct: jest.fn() };
      const learningMock = { matchStyleRule: jest.fn().mockResolvedValue(null), incrementStyleRuleHit: jest.fn() };
      const svc = new OcrService(prismaMock as any, llmMock as any, metricsMock as any, noRuleMock as any, learningMock as any);
      return svc;
    }

    const base = {
      plateNumber: '', orderNo: '', customerName: '', phone: '', carModel: '',
      carSeries: '', vin: '', brand: '', date: '', rawText: 'raw',
    };

    it('车牌去 · 与空格、工单号去 No. 与内部空格、客户名去标签前缀、电话去 +86', async () => {
      const svc = makeOcr({
        ...base,
        plateNumber: '粤a·12345',
        orderNo: ' No. S44A 123456789 ',
        customerName: '客户：张三',
        phone: '+86 138-0013-8000',
        carModel: '车型：宋PLUS',
        date: '2026/12/5',
      });
      const res = await svc.recognizeWithTemplate(Buffer.from('x'), 'shop-1');
      expect(res.plateNumber).toBe('粤A12345');
      expect(res.orderNo).toBe('S44A123456789');
      expect(res.customerName).toBe('张三');
      expect(res.phone).toBe('13800138000');
      expect(res.carModel).toBe('宋PLUS');
      expect(res.date).toBe('2026-12-05');
    });

    it('非法日历日期（2026-13-45、非闰年2月29日）置空', async () => {
      const svc = makeOcr({ ...base, date: '2026-13-45' });
      expect((await svc.recognizeWithTemplate(Buffer.from('x'))).date).toBe('');

      const svc2 = makeOcr({ ...base, date: '2026-02-29' });
      expect((await svc2.recognizeWithTemplate(Buffer.from('x'))).date).toBe('');

      const svc3 = makeOcr({ ...base, date: '2028-02-29' });
      expect((await svc3.recognizeWithTemplate(Buffer.from('x'))).date).toBe('2028-02-29');
    });

    it('汉兰达不被「汉」误判为比亚迪；江铃/别克车型不误判', async () => {
      const svc = makeOcr({ ...base, brand: '', carModel: '汉兰达 2.0T 四驱' });
      const res = await svc.recognizeWithTemplate(Buffer.from('x'));
      expect(res.brand).toBe('丰田');

      const svcByd = makeOcr({ ...base, brand: '', carModel: '汉EV 冠军版' });
      expect((await svcByd.recognizeWithTemplate(Buffer.from('x'))).brand).toBe('比亚迪');
    });
  });

  describe('工单合并：限制状态/门店/月份，且保留合并部位与幅数', () => {
    function buildMergePrisma(target: any, sources: any[]) {
      const tx: any = {
        paintWorkOrder: {
          findUnique: jest.fn(async ({ where: { id } }: any) => {
            if (id === target.id) return { ...target };
            const s = sources.find(x => x.id === id);
            return s ? { status: s.status, shopId: s.shopId, settlementMonth: s.settlementMonth } : null;
          }),
          update: jest.fn(async (args: any) => args.data),
          deleteMany: jest.fn(async () => ({ count: sources.length })),
        },
        paintWorkOrderItem: {
          deleteMany: jest.fn(async () => ({ count: 0 })),
          createMany: jest.fn(async () => ({ count: 1 })),
        },
        paintWorkOrderImage: { updateMany: jest.fn(async () => ({ count: 1 })) },
        paintWorkOrderLog: { updateMany: jest.fn(async () => ({ count: 2 })) },
      };
      return {
        prisma: {
          paintWorkOrder: {
            findUnique: jest.fn().mockResolvedValue(target),
            findMany: jest.fn().mockResolvedValue(sources),
          },
          $transaction: jest.fn(async (fn: any) => fn(tx)),
        } as any,
        tx,
      };
    }

    it('跨店合并被拒绝', async () => {
      const target = { id: 't1', shopId: 's1', settlementMonth: '2026-12', status: 'PENDING', items: [], mergeGroupId: null };
      const src = { id: 's1', shopId: 's2', settlementMonth: '2026-12', status: 'PENDING', items: [] };
      const { prisma } = buildMergePrisma(target, [src]);
      const svc = new WorkOrderMergeService(prisma, { findExactByPlate: jest.fn(), refreshStats: jest.fn() } as any);
      await expect(svc.mergeOrders('t1', ['s1'])).rejects.toThrow('不同门店');
    });

    it('已结算工单不允许作为合并目标', async () => {
      const target = { id: 't1', shopId: 's1', settlementMonth: '2026-12', status: 'SETTLED', items: [] };
      const svc = new WorkOrderMergeService({ paintWorkOrder: { findUnique: jest.fn().mockResolvedValue(target) } } as any, {} as any);
      await expect(svc.mergeOrders('t1', ['s2'])).rejects.toThrow(BadRequestException);
    });

    it('正常合并：相同部位数量合并、不同部位保留，总幅数等于明细之和', async () => {
      const target: any = {
        id: 't1', shopId: 's1', settlementMonth: '2026-12', status: 'PENDING', mergeGroupId: null,
        plateNumber: '', vehicleId: null, carModel: '', vin: '', brand: '', customerName: '', phone: '', contactPerson: '', description: '', remark: '', orderNo: 'NO1',
        items: [{ categoryId: 'cat-door', quantity: 1, newPartQuantity: 0, paintCount: 1.0, specialPaintId: null, specialPaintMultiplier: null, remarks: null }],
      };
      const src: any = {
        id: 's1', shopId: 's1', settlementMonth: '2026-12', status: 'PENDING', vehicleId: null, orderNo: 'NO1',
        plateNumber: '粤A11111', carModel: '汉EV', vin: '', brand: '', customerName: '', phone: '', contactPerson: '', description: '', remark: '',
        items: [
          { categoryId: 'cat-door', quantity: 1, newPartQuantity: 1, paintCount: 1.5, specialPaintId: null, specialPaintMultiplier: null, remarks: null },
          { categoryId: 'cat-hood', quantity: 2, newPartQuantity: 0, paintCount: 1.6, specialPaintId: null, specialPaintMultiplier: null, remarks: null },
        ],
      };
      const { prisma, tx } = buildMergePrisma(target, [src]);
      const svc = new WorkOrderMergeService(prisma, { findExactByPlate: jest.fn().mockResolvedValue(null), refreshStats: jest.fn() } as any);
      const res: any = await svc.mergeOrders('t1', ['s1']);
      expect(res.totalPaintCount).toBeCloseTo(4.1, 2);
      const items = tx.paintWorkOrderItem.createMany.mock.calls[0][0].data;
      expect(items).toHaveLength(2);
      const door = items.find((i: any) => i.categoryId === 'cat-door');
      expect(door.quantity).toBe(2);
      expect(door.newPartQuantity).toBe(1);
      expect(door.paintCount).toBeCloseTo(2.5, 2);
      expect(res.plateNumber).toBe('粤A11111');
    });
  });

  describe('编辑清空部位与封单/权限边界', () => {
    it('update 传 items: [] 时清空全部明细并将总幅数归零', async () => {
      const prisma: any = {
        paintWorkOrder: {
          findUnique: jest.fn().mockResolvedValue({ id: 'o1', shopId: 'sh1', status: 'PENDING', settlementMonth: '2026-12', orderDate: new Date('2026-12-05'), totalPaintCount: 3, items: [{ id: 'i1' }] }),
          update: jest.fn(async (args: any) => ({ id: 'o1', ...args.data, settlementMonth: args.data.settlementMonth || '2026-12', orderDate: new Date('2026-12-05') })),
        },
        $transaction: jest.fn(async (fn: any) => fn(prisma)),
      };
      const svc = new WorkOrderService(prisma, {} as any, {} as any, console as any, { assertNotSealed: jest.fn() } as any, {} as any);
      await svc.update({ id: 'o1', items: [] } as any);
      const updateArgs = prisma.paintWorkOrder.update.mock.calls[0][0];
      expect(updateArgs.data.items).toEqual({ deleteMany: {} });
      expect(updateArgs.data.totalPaintCount).toBe(0);
    });

    it('封单状态统计排除作废单', async () => {
      const prisma: any = {
        paintShop: { findUnique: jest.fn().mockResolvedValue({ id: 'sh1' }) },
        paintSettlementMonth: { findUnique: jest.fn().mockResolvedValue({ shopId: 'sh1', month: '2026-12', isSealed: false }) },
        paintWorkOrder: { aggregate: jest.fn().mockResolvedValue({ _count: 2, _sum: { totalPaintCount: 5 } }) },
      };
      const seal = new SealService(prisma);
      await seal.getSealStatus('sh1', '2026-12');
      expect(prisma.paintWorkOrder.aggregate.mock.calls[0][0].where.status).toEqual({ not: 'VOID' });
    });

    it('未绑定门店用户门店分页返回空而非全部门店', async () => {
      const prisma: any = {
        paintShop: {
          findMany: jest.fn().mockResolvedValue([]),
          count: jest.fn().mockResolvedValue(0),
        },
      };
      const svc = new PaintShopService(prisma);
      await svc.page({ current: 1, size: 10 } as any, []);
      expect(prisma.paintShop.findMany.mock.calls[0][0].where.id).toEqual({ in: [] });
    });

    it('审核空壳工单（无部位且0幅）被拒绝', async () => {
      const prisma: any = {
        paintWorkOrder: {
          findUnique: jest.fn().mockResolvedValue({ id: 'o1', status: 'PENDING', isAdjustment: false, totalPaintCount: 0, settlementMonth: '2026-12' }),
        },
        paintWorkOrderItem: { count: jest.fn().mockResolvedValue(0) },
      };
      const svc = new WorkOrderAuditService(prisma, { assertOrderNotSealed: jest.fn() } as any);
      await expect(svc.audit({ id: 'o1' } as any)).rejects.toThrow('请先补录部位');
    });
  });
});

