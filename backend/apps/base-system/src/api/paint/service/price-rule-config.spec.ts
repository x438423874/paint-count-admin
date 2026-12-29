import { BadRequestException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { WINSTON_MODULE_PROVIDER } from 'nest-winston';

import { MetricsService } from '@lib/shared/metrics/metrics.service';
import { PrismaService } from '@lib/shared/prisma/prisma.service';

import { SealService } from '../seal/seal.service';

import { PaintImageService } from './paint-image.service';
import { PaintStandardService } from './paint-standard.service';
import { PaintVehicleService } from './paint-vehicle.service';
import { assertValidPlateOrSuffix } from './price-rule-config';
import {
  buildAutoOrderNoBase,
  computeEffectiveCoefficient,
  computeItemPriceAmount,
  computePriceCoefficient,
  findModelCoefficient,
  isVinSuffixPlate,
  parseShopPriceRuleConfig,
  sumOrderItemAmounts,
  type ShopPriceRuleConfig,
} from './price-rule-config';
import { WorkOrderService } from './work-order.service';

jest.mock('@lib/shared/redis/redis.util', () => ({
  RedisUtility: {
    client: jest.fn().mockResolvedValue(null),
    get instance() {
      return {
        incr: jest.fn().mockResolvedValue(1),
        set: jest.fn().mockResolvedValue('OK'),
        expire: jest.fn().mockResolvedValue(1),
        smembers: jest.fn().mockResolvedValue([]),
        get: jest.fn().mockResolvedValue(null),
      };
    },
  },
}));

describe('按元价换算幅数标准（V3 简化方案）', () => {
  describe('纯函数', () => {
    it('computePriceCoefficient 按 165 默认金额换算并保留 4 位小数，赠送为 0', () => {
      expect(computePriceCoefficient(165, 165)).toBe(1);
      expect(computePriceCoefficient(180, 165)).toBe(1.0909);
      expect(computePriceCoefficient(290, 165)).toBe(1.7576);
      expect(computePriceCoefficient(85, 165)).toBe(0.5152);
      expect(computePriceCoefficient(40, 165)).toBe(0.2424);
      expect(computePriceCoefficient(0, 165, true)).toBe(0);
      expect(computePriceCoefficient(180, 165, true)).toBe(0);
      // 修改默认金额后可按新金额重算
      expect(computePriceCoefficient(180, 170)).toBe(1.0588);
    });

    it('parseShopPriceRuleConfig 容错处理空值与坏 JSON，老门店默认未启用', () => {
      expect(parseShopPriceRuleConfig(null).enabled).toBe(false);
      expect(parseShopPriceRuleConfig('{bad json').enabled).toBe(false);
      const parsed = parseShopPriceRuleConfig(
        JSON.stringify({ enabled: true, basePaintPrice: 165, ignoreSpecialPaint: true, items: [{ categoryId: 'a', price: 180 }] }),
      );
      expect(parsed.enabled).toBe(true);
      expect(parsed.basePaintPrice).toBe(165);
      expect(parsed.items).toEqual([{ categoryId: 'a', price: 180, isGift: false, finalCoefficient: null }]);
    });

    it('computeEffectiveCoefficient：最终幅数留空用参考幅数，填了（含0）用最终幅数', () => {
      // 留空/null/'' → 参考幅数（180÷165=1.0909）
      expect(computeEffectiveCoefficient({ price: 180, finalCoefficient: null }, 165)).toBe(1.0909);
      expect(computeEffectiveCoefficient({ price: 85 }, 165)).toBe(0.5152);
      // 填了最终幅数（如取整 1.1、0.5、整数 2）→ 优先用最终幅数
      expect(computeEffectiveCoefficient({ price: 180, finalCoefficient: 1.1 }, 165)).toBe(1.1);
      expect(computeEffectiveCoefficient({ price: 85, finalCoefficient: 0.5 }, 165)).toBe(0.5);
      expect(computeEffectiveCoefficient({ price: 85, finalCoefficient: 0 }, 165)).toBe(0);
      // 赠送部位未填最终幅数为 0，填了最终幅数也可按最终幅数给
      expect(computeEffectiveCoefficient({ price: 0, isGift: true }, 165)).toBe(0);
      expect(computeEffectiveCoefficient({ price: 0, isGift: true, finalCoefficient: 0.3 }, 165)).toBe(0.3);
      // 修改默认金额时：已填最终幅数不变，未填跟随新参考幅数
      expect(computeEffectiveCoefficient({ price: 180, finalCoefficient: 1.1 }, 170)).toBe(1.1);
      expect(computeEffectiveCoefficient({ price: 180, finalCoefficient: null }, 170)).toBe(1.0588);
    });

    it('无工单号/车架尾号辅助函数：尾号合法性判定与自动工单号基础串', () => {
      // 6~8 位纯字母数字视为车架尾号；5 位过短/9 位过长、含汉字、以及旧 6 位标准车牌均不算尾号
      expect(isVinSuffixPlate('123456')).toBe(true);
      expect(isVinSuffixPlate('k12345')).toBe(false); // K12345 符合旧 6 位车牌格式，不当尾号
      expect(isVinSuffixPlate('987654')).toBe(true);
      expect(isVinSuffixPlate('PG123456')).toBe(true);
      expect(isVinSuffixPlate('12345')).toBe(false);
      expect(isVinSuffixPlate('123456789')).toBe(false);
      expect(isVinSuffixPlate('J12345')).toBe(false);
      expect(isVinSuffixPlate('粤A123')).toBe(false);
      expect(isVinSuffixPlate('12345678901')).toBe(false);

      // 开启尾号门店的服务端硬校验：合法车牌/6~8位尾号/空值放行，残缺汉字牌与5位尾号拦截
      expect(() => assertValidPlateOrSuffix('粤A12345', true)).not.toThrow();
      expect(() => assertValidPlateOrSuffix('粤B12345D', true)).not.toThrow();
      expect(() => assertValidPlateOrSuffix('555666', true)).not.toThrow();
      expect(() => assertValidPlateOrSuffix('', true)).not.toThrow();
      expect(() => assertValidPlateOrSuffix('12345', true)).toThrow(BadRequestException);
      expect(() => assertValidPlateOrSuffix('粤A123', true)).toThrow(BadRequestException);

      // 工单号基础串纯字母数字与短横线，带门店编码防跨店撞号
      const dt = new Date(2026, 11, 29, 10, 0, 0);
      expect(buildAutoOrderNoBase(dt, '粤A12345', 'YF')).toBe('YF20261229-A12345');
      expect(buildAutoOrderNoBase(dt, '123456', 'YF')).toBe('YF20261229-123456');
      expect(buildAutoOrderNoBase(dt, '粤AD12345', 'YF')).toBe('YF20261229-AD12345');

      const parsed = parseShopPriceRuleConfig(JSON.stringify({ enabled: true, basePaintPrice: 165, autoGenerateOrderNo: true, allowVinSuffixPlate: true, items: [] }));
      expect(parsed.autoGenerateOrderNo).toBe(true);
      expect(parsed.allowVinSuffixPlate).toBe(true);
      // 默认老配置不带这两个开关时为 false，不影响存量门店
      expect(parseShopPriceRuleConfig(null).autoGenerateOrderNo).toBe(false);
    });

    it('findModelCoefficient 按车型关键词命中（忽略空格大小写），未命中走默认', () => {
      const config: ShopPriceRuleConfig = {
        enabled: true,
        basePaintPrice: 165,
        items: [],
        modelRules: [
          { categoryId: 'full_ext', keyword: '汉兰达', price: 2200 },
          { categoryId: 'full_ext', keyword: '凯美瑞', price: 2100 },
        ],
      };
      expect(findModelCoefficient(config, 'full_ext', '广汽丰田 汉兰达 2.0T')).toBe(13.3333);
      expect(findModelCoefficient(config, 'full_ext', '凯美瑞')).toBe(12.7273);
      expect(findModelCoefficient(config, 'full_ext', '雷凌')).toBeUndefined();
      expect(findModelCoefficient(config, 'door', '汉兰达')).toBeUndefined();
      expect(findModelCoefficient({ ...config, enabled: false }, 'full_ext', '汉兰达')).toBeUndefined();
    });
  });

  describe('PaintStandardService 价格配置与系数同步', () => {
    let service: PaintStandardService;
    let prisma: any;

    beforeEach(() => {
      prisma = {
        paintShop: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'shop-yf',
            name: '广州元丰',
            standardTemplateId: 'tpl-yf',
            standardTemplate: { items: [] },
            priceRuleConfig: null,
          }),
          update: jest.fn().mockResolvedValue({}),
          count: jest.fn().mockResolvedValue(0),
          findMany: jest.fn().mockResolvedValue([]),
        },
        paintItemCategory: {
          findMany: jest.fn().mockImplementation(async ({ where }: any) => where.id.in.map((id: string) => ({ id }))),
        },
        paintStandard: {
          findMany: jest.fn().mockResolvedValue([]),
          upsert: jest.fn().mockResolvedValue({}),
          deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
          create: jest.fn().mockResolvedValue({}),
        },
        paintStandardTemplateItem: {
          upsert: jest.fn().mockResolvedValue({}),
          deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
          createMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
        paintStandardTemplate: {
          findUnique: jest.fn().mockResolvedValue({ id: 'tpl-yf' }),
          findFirst: jest.fn().mockResolvedValue(null),
          create: jest.fn().mockResolvedValue({ id: 'new-tpl' }),
        },
        $transaction: jest.fn(async (fn: any) => fn(prisma)),
      };
      service = new PaintStandardService(prisma);
    });

    it('启用价格换算挂钩同步部位与幅数到标准模板并绑定，修改默认金额可重算；关闭后不再写模板', async () => {
      const base = {
        enabled: true,
        basePaintPrice: 165,
        ignoreSpecialPaint: true,
        items: [
          { categoryId: 'front_hood', price: 180 },
          { categoryId: 'mudguard', price: 0, isGift: true },
        ],
        modelRules: [],
      };
      await service.savePriceConfigAndRecalc('shop-yf', base);
      expect(prisma.paintStandard.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { shopId_categoryId: { shopId: 'shop-yf', categoryId: 'front_hood' } },
          update: expect.objectContaining({ coefficient: 1.0909 }),
        }),
      );
      // 同步写入挂钩的标准模板项并绑定模板到门店
      expect(prisma.paintStandardTemplateItem.deleteMany).toHaveBeenCalledWith({ where: { templateId: 'tpl-yf' } });
      expect(prisma.paintStandardTemplateItem.createMany).toHaveBeenCalledWith({
        data: expect.arrayContaining([
          expect.objectContaining({ templateId: 'tpl-yf', categoryId: 'front_hood', coefficient: 1.0909 }),
        ]),
      });
      expect(prisma.paintShop.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ standardTemplateId: 'tpl-yf' }) }),
      );
      expect(prisma.paintStandard.deleteMany).toHaveBeenCalledWith({
        where: { shopId: 'shop-yf', categoryId: { notIn: ['front_hood', 'mudguard'] } },
      });
      // 关闭价格换算时不清理门店已有系数、不再写模板
      prisma.paintStandard.deleteMany.mockClear();
      prisma.paintStandardTemplateItem.deleteMany.mockClear();
      await service.savePriceConfigAndRecalc('shop-yf', { ...base, enabled: false });
      expect(prisma.paintStandard.deleteMany).not.toHaveBeenCalled();
      expect(prisma.paintStandardTemplateItem.deleteMany).not.toHaveBeenCalled();

      prisma.paintStandard.upsert.mockClear();
      await service.savePriceConfigAndRecalc('shop-yf', { ...base, basePaintPrice: 170 });
      expect(prisma.paintStandard.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          update: expect.objectContaining({ coefficient: 1.0588 }),
        }),
      );
      // 原始元价仍按 180 保留，未被反算污染
      const savedJson = JSON.parse(prisma.paintShop.update.mock.calls.at(-1)[0].data.priceRuleConfig);
      expect(savedJson.items[0].price).toBe(180);
      expect(savedJson.basePaintPrice).toBe(170);

      // 填了最终幅数的部位写入最终幅数，未填的写入新参考幅数
      prisma.paintStandard.upsert.mockClear();
      await service.savePriceConfigAndRecalc('shop-yf', {
        ...base,
        basePaintPrice: 170,
        items: [
          { categoryId: 'front_hood', price: 180, finalCoefficient: 1.2 },
          { categoryId: 'mudguard', price: 0, isGift: true },
        ],
      });
      expect(prisma.paintStandard.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ update: expect.objectContaining({ coefficient: 1.2 }) }),
      );
      // 负数最终幅数拒绝
      await expect(
        service.savePriceConfigAndRecalc('shop-yf', {
          ...base,
          items: [{ categoryId: 'front_hood', price: 180, finalCoefficient: -1 }],
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('首次启用自动备份旧系数，重复保存不覆盖备份，恢复时还原旧系数与旧配置', async () => {
      prisma.paintStandard.findMany.mockResolvedValueOnce([
        { categoryId: 'door', coefficient: 1.25, newPartAddition: 0.2, alias: '车门', unit: '幅' },
      ]);
      const base = {
        enabled: true,
        basePaintPrice: 165,
        items: [{ categoryId: 'front_hood', price: 180 }],
        modelRules: [],
      };
      const saved = await service.savePriceConfigAndRecalc('shop-yf', base);
      expect(saved.backupCreated).toBe(true);
      const backupUpdate = (prisma.paintShop.update.mock.calls as any[][]).find(c => c[0].data.priceRuleBackup);
      expect(backupUpdate).toBeTruthy();
      const backup = JSON.parse(backupUpdate![0].data.priceRuleBackup);
      expect(backup.standards).toEqual([
        { categoryId: 'door', coefficient: 1.25, newPartAddition: 0.2, alias: '车门', unit: '幅' },
      ]);

      // 第二次保存不覆盖已有备份
      prisma.paintShop.findUnique.mockResolvedValueOnce({
        id: 'shop-yf',
        name: '广州元丰',
        priceRuleConfig: JSON.stringify(base),
        priceRuleBackup: JSON.stringify(backup),
      });
      prisma.paintShop.update.mockClear();
      const saved2 = await service.savePriceConfigAndRecalc('shop-yf', { ...base, basePaintPrice: 170 });
      expect(saved2.backupCreated).toBe(false);
      expect((prisma.paintShop.update.mock.calls as any[][]).some(c => c[0].data.priceRuleBackup)).toBe(false);

      // 恢复旧系数与旧配置
      prisma.paintShop.findUnique.mockResolvedValueOnce({
        id: 'shop-yf',
        priceRuleBackup: JSON.stringify({ ...backup, priceRuleConfig: '{"enabled":false}' }),
      });
      const res = await service.restorePriceRuleBackup('shop-yf');
      expect(res).toEqual({ restoredStandards: 1, restoredConfig: true });
      expect(prisma.paintStandard.deleteMany).toHaveBeenCalledWith({ where: { shopId: 'shop-yf' } });
      expect(prisma.paintStandard.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ categoryId: 'door', coefficient: 1.25, newPartAddition: 0.2 }),
      });
      expect(prisma.paintShop.update).toHaveBeenCalledWith({
        where: { id: 'shop-yf' },
        data: { priceRuleConfig: '{"enabled":false}' },
      });

      // 无备份时拒绝
      prisma.paintShop.findUnique.mockResolvedValueOnce({ id: 'shop-yf', priceRuleBackup: null });
      await expect(service.restorePriceRuleBackup('shop-yf')).rejects.toBeInstanceOf(BadRequestException);
    });

    it('重复部位、不存在部位、非法默认金额会被拒绝', async () => {
      await expect(
        service.savePriceConfigAndRecalc('shop-yf', {
          enabled: true,
          basePaintPrice: 0,
          items: [],
        } as any),
      ).rejects.toBeInstanceOf(BadRequestException);

      await expect(
        service.savePriceConfigAndRecalc('shop-yf', {
          enabled: true,
          basePaintPrice: 165,
          items: [
            { categoryId: 'door', price: 165 },
            { categoryId: 'door', price: 170 },
          ],
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      prisma.paintItemCategory.findMany.mockResolvedValueOnce([{ id: 'door' }]);
      await expect(
        service.savePriceConfigAndRecalc('shop-yf', {
          enabled: true,
          basePaintPrice: 165,
          items: [
            { categoryId: 'door', price: 165 },
            { categoryId: 'missing-cat', price: 100 },
          ],
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('findShopCategoriesWithStandard：价格配置启用时返回 isGift/modelCoefficients 并隐藏特殊漆，未启用时保持原样', async () => {
      const rawConfig = JSON.stringify({
        enabled: true,
        basePaintPrice: 165,
        ignoreSpecialPaint: true,
        items: [
          { categoryId: 'mudguard', price: 0, isGift: true },
          { categoryId: 'full_ext', price: 2200 },
        ],
        modelRules: [{ categoryId: 'full_ext', keyword: '汉兰达', price: 2200 }],
      });
      // 部位与系数统一走挂钩的标准模板，配置只附加赠送/忽略特殊漆/车型专属标记
      prisma.paintShop.findUnique.mockResolvedValueOnce({
        id: 'shop-yf',
        priceRuleConfig: rawConfig,
        standards: [],
        standardTemplate: {
          items: [
            { id: 'ti1', categoryId: 'mudguard', coefficient: 0, newPartAddition: 0, specialPaintId: null, specialPaint: null, category: { id: 'mudguard', name: '挡泥板', sortOrder: 1 } },
            { id: 'ti2', categoryId: 'full_ext', coefficient: 13.3333, newPartAddition: 0, specialPaintId: null, specialPaint: null, category: { id: 'full_ext', name: '全车外表', sortOrder: 2 } },
          ],
        },
      });
      prisma.paintWorkOrderItem = { groupBy: jest.fn().mockResolvedValue([]) };

      const res = await service.findShopCategoriesWithStandard('shop-yf');
      expect(res[0].isGift).toBe(true);
      expect(res[0].specialPaint).toBeNull();
      expect(res[0].specialPaintId).toBeNull();
      expect(res[1].modelCoefficients).toEqual([{ keyword: '汉兰达', coefficient: 13.3333 }]);

      // 老门店未配置 priceRuleConfig → 原行为不变
      prisma.paintShop.findUnique.mockResolvedValueOnce({
        id: 'shop-old',
        priceRuleConfig: null,
        standards: [],
        standardTemplate: {
          items: [
            {
              id: 'ti1',
              categoryId: 'door',
              coefficient: 1,
              newPartAddition: 0,
              specialPaintId: 'sp-1',
              specialPaint: { id: 'sp-1', name: '珍珠漆' },
              category: { id: 'door', name: '车门', sortOrder: 1 },
            },
          ],
        },
      });
      const oldRes = await service.findShopCategoriesWithStandard('shop-old');
      expect(oldRes[0].isGift).toBe(false);
      expect(oldRes[0].specialPaintId).toBe('sp-1');
    });
  });

  describe('WorkOrderService 建单与重算集成', () => {
    let service: WorkOrderService;
    let prisma: any;

    const buildShop = (priceConfigRaw: string | null, coeff = 1.09) => ({
      id: 'shop-yf',
      priceRuleConfig: priceConfigRaw,
      standards: [{ categoryId: 'front_hood', coefficient: coeff, newPartAddition: 0 }, { categoryId: 'full_ext', coefficient: 12.7273, newPartAddition: 0 }],
      standardTemplate: {
        items: [
          { categoryId: 'front_hood', coefficient: 1.4, newPartAddition: 0 },
          { categoryId: 'full_ext', coefficient: 12.7273, newPartAddition: 0 },
        ],
      },
    });

    beforeEach(async () => {
      prisma = {
        paintShop: { findUnique: jest.fn() },
        paintSpecialPaint: { findMany: jest.fn().mockResolvedValue([{ id: 'sp-1', multiplier: 1.5 }]) },
        paintSettlementMonth: { findMany: jest.fn().mockResolvedValue([]) },
        paintWorkOrder: {
          create: jest.fn(async ({ data }: any) => ({
            id: 'o1',
            vehicleId: 'veh-1',
            settlementMonth: data.settlementMonth || null,
            ...data,
            items: data.items?.create || [],
          })),
          findMany: jest.fn(),
          update: jest.fn().mockResolvedValue({}),
        },
        paintWorkOrderItem: { update: jest.fn().mockResolvedValue({}) },
        $transaction: jest.fn(async (fn: any) => fn(prisma)),
      };
      const module: TestingModule = await Test.createTestingModule({
        providers: [
          WorkOrderService,
          { provide: PrismaService, useValue: prisma },
          { provide: PaintImageService, useValue: {} },
          { provide: SealService, useValue: { assertNotSealed: jest.fn().mockResolvedValue(undefined) } },
          {
            provide: PaintVehicleService,
            useValue: { refreshStats: jest.fn().mockResolvedValue(undefined) },
          },
          { provide: MetricsService, useValue: { recordWorkOrderCreation: jest.fn() } },
          { provide: WINSTON_MODULE_PROVIDER, useValue: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } },
        ],
      }).compile();
      service = module.get(WorkOrderService);
    });

    it('启用价格配置：普通部位按系数算幅、车型专属包干优先、特殊漆忽略、手改优先', async () => {
      const priceConfig = JSON.stringify({
        enabled: true,
        basePaintPrice: 165,
        ignoreSpecialPaint: true,
        items: [{ categoryId: 'front_hood', price: 180 }],
        modelRules: [{ categoryId: 'full_ext', keyword: '汉兰达', price: 2200 }],
      });
      prisma.paintShop.findUnique.mockResolvedValue(buildShop(priceConfig));

      const created = await service.create({
        shopId: 'shop-yf',
        carModel: '汉兰达 四驱',
        items: [
          { categoryId: 'full_ext', quantity: 1 },
          { categoryId: 'front_hood', quantity: 1, specialPaintId: 'sp-1' },
        ],
      } as any);

      expect(created.totalPaintCount).toBe(14.42); // 13.33 + 1.09
      expect(created.items[0].paintCount).toBe(13.33);
      expect(created.items[1].paintCount).toBe(1.09);
      expect(created.items[1].specialPaintId).toBeNull(); // ignoreSpecialPaint 生效

      // 手改 overridePaintCount 仍然最优先
      const manual = await service.create({
        shopId: 'shop-yf',
        carModel: '汉兰达',
        items: [{ categoryId: 'front_hood', quantity: 1, overridePaintCount: 1.5 }],
      } as any);
      expect(manual.totalPaintCount).toBe(1.5);
    });

    it('未启用价格配置的老门店：系数与特殊漆倍数保持原逻辑', async () => {
      prisma.paintShop.findUnique.mockResolvedValue(buildShop(null));
      const created = await service.create({
        shopId: 'shop-old',
        carModel: '任意车型',
        items: [{ categoryId: 'front_hood', quantity: 1, specialPaintId: 'sp-1' }],
      } as any);
      // 门店专属覆盖系数 1.09 × 1.5 = 1.635 → 四舍五入 1.64
      expect(created.totalPaintCount).toBe(1.64);
      expect(created.items[0].specialPaintId).toBe('sp-1');
    });

    it('重算未审核工单：跳过封单月份与调整单，保留手改幅数', async () => {
      const newCfg = JSON.stringify({ enabled: true, basePaintPrice: 165, items: [{ categoryId: 'front_hood', price: 180 }] });
      prisma.paintShop.findUnique.mockResolvedValue({
        ...buildShop(newCfg, 1.0909),
        standards: [{ categoryId: 'front_hood', coefficient: 1.0909, newPartAddition: 0 }],
      });
      prisma.paintSettlementMonth.findMany.mockResolvedValue([{ month: '2026-11' }]);
      prisma.paintWorkOrder.findMany.mockResolvedValue([
        {
          id: 'o-pending',
          status: 'PENDING',
          isAdjustment: false,
          settlementMonth: '2026-12',
          vehicleId: 'veh-1',
          carModel: '卡罗拉',
          totalPaintCount: 1,
          items: [{ id: 'it1', categoryId: 'front_hood', quantity: 1, newPartQuantity: 0, paintCount: 1, specialPaintId: null }],
        },
        {
          id: 'o-sealed',
          status: 'PENDING',
          isAdjustment: false,
          settlementMonth: '2026-11',
          vehicleId: null,
          carModel: '卡罗拉',
          totalPaintCount: 1,
          items: [{ id: 'it2', categoryId: 'front_hood', quantity: 1, newPartQuantity: 0, paintCount: 1, specialPaintId: null }],
        },
        {
          id: 'o-manual',
          status: 'PENDING',
          isAdjustment: false,
          settlementMonth: '2026-12',
          vehicleId: null,
          carModel: '卡罗拉',
          totalPaintCount: 2.5,
          items: [{ id: 'it3', categoryId: 'front_hood', quantity: 1, newPartQuantity: 0, paintCount: 2.5, specialPaintId: null }],
        },
      ]);

      const oldMap = new Map([['front_hood', { coefficient: 1, newPartAddition: 0 }]]);
      const res = await service.recalcUnauditedOrdersByPriceConfig('shop-yf', oldMap, parseShopPriceRuleConfig(null));

      expect(res).toEqual({ recalculatedOrders: 1, skippedSealedOrders: 1 });
      expect(prisma.paintWorkOrder.update).toHaveBeenCalledTimes(1);
      expect(prisma.paintWorkOrder.update).toHaveBeenCalledWith({
        where: { id: 'o-pending' },
        data: { totalPaintCount: 1.09, totalAmount: 180 },
      });
    });

    it('保存前预览影响工单（不写库），且 4 位小数系数×大数量不误判为手改', async () => {
      prisma.paintWorkOrder.findMany.mockResolvedValue([
        {
          id: 'o-big',
          status: 'PENDING',
          isAdjustment: false,
          settlementMonth: '2026-12',
          vehicleId: null,
          orderNo: 'YF20261212-TEST',
          plateNumber: '粤A12345',
          carModel: '卡罗拉',
          totalPaintCount: 108, // 旧系数 1.0909 × 99 = 107.9991 → 108.00
          items: [{ id: 'it-big', categoryId: 'front_hood', quantity: 99, newPartQuantity: 0, paintCount: 108, specialPaintId: null }],
        },
      ]);
      prisma.paintSettlementMonth.findMany.mockResolvedValue([]);

      const oldMap = new Map([['front_hood', { coefficient: 1.0909, newPartAddition: 0 }]]);
      const oldCfg = parseShopPriceRuleConfig(JSON.stringify({
        enabled: true,
        basePaintPrice: 165,
        items: [{ categoryId: 'front_hood', price: 180 }],
      }));
      const previewCfg = parseShopPriceRuleConfig(JSON.stringify({
        enabled: true,
        basePaintPrice: 170,
        items: [{ categoryId: 'front_hood', price: 180 }],
      }));

      const preview = await service.previewRecalcUnauditedOrdersByPriceConfig('shop-yf', oldMap, oldCfg, previewCfg);
      expect(preview.affectedOrders).toBe(1);
      expect(preview.skippedSealedOrders).toBe(0);
      expect(preview.details[0].newTotal).toBe(104.82); // 1.0588 × 99，旧自动幅数未被误判为手改
      expect(preview.totalPaintDelta).toBe(-3.18);
      expect(prisma.paintWorkOrder.update).not.toHaveBeenCalled();
      expect(prisma.paintWorkOrderItem.update).not.toHaveBeenCalled();
    });
  });

  describe('产值金额快照与汇总', () => {
    const cfg = parseShopPriceRuleConfig(JSON.stringify({
      enabled: true,
      basePaintPrice: 165,
      items: [
        { categoryId: 'front_hood', price: 188 },
        { categoryId: 'full_car', price: 2000 },
        { categoryId: 'fender_liner', price: 80, isGift: true },
      ],
      modelRules: [{ categoryId: 'full_car', keyword: '汉兰达', price: 2200 }],
    }));

    it('showAmount 默认开启，显式 false 可关闭', () => {
      expect(parseShopPriceRuleConfig(null).showAmount).toBe(true);
      expect(parseShopPriceRuleConfig(JSON.stringify({ enabled: true, showAmount: false })).showAmount).toBe(false);
    });

    it('普通部位按单价×数量，金额保留 2 位小数', () => {
      expect(computeItemPriceAmount(cfg, 'front_hood', '凯美瑞', 2)).toEqual({ unitPrice: 188, amount: 376 });
    });

    it('车型专属单价优先（关键词忽略大小写与空格）', () => {
      expect(computeItemPriceAmount(cfg, 'full_car', '丰田 汉兰达 2.5L', 1)).toEqual({ unitPrice: 2200, amount: 2200 });
      expect(computeItemPriceAmount(cfg, 'full_car', '凯美瑞', 1)).toEqual({ unitPrice: 2000, amount: 2000 });
    });

    it('赠送部位金额恒为 0（即便传入手改金额）', () => {
      expect(computeItemPriceAmount(cfg, 'fender_liner', '凯美瑞', 2, 100)).toEqual({ unitPrice: 0, amount: 0 });
    });

    it('overrideAmount 手改金额覆盖自动计算，未配置部位单价为 0', () => {
      expect(computeItemPriceAmount(cfg, 'front_hood', '凯美瑞', 1, 166.666)).toEqual({ unitPrice: 188, amount: 166.67 });
      expect(computeItemPriceAmount(cfg, 'unknown_cat', '凯美瑞', 3)).toEqual({ unitPrice: 0, amount: 0 });
    });

    it('sumOrderItemAmounts 按分累加、未启用返回 null、空金额返回 null', () => {
      expect(sumOrderItemAmounts([{ amount: 188.1 }, { amount: 0 }, { amount: 0.2 }], true)).toBe(188.3);
      expect(sumOrderItemAmounts([{ amount: 188 }], false)).toBeNull();
      expect(sumOrderItemAmounts([{ amount: null }], true)).toBeNull();
    });
  });
});
