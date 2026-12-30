import { BadRequestException } from '@nestjs/common';

import { PaintStandardService } from './paint-standard.service';
import { getPriceMergeRuleMap, parseShopPriceRuleConfig } from './price-rule-config';

describe('半喷部位合并统计', () => {
  describe('配置解析与合并规则', () => {
    it('parseShopPriceRuleConfig 保留合并字段，缺省比例按 0.5，自合并被忽略', () => {
      const cfg = parseShopPriceRuleConfig(
        JSON.stringify({
          enabled: true,
          basePaintPrice: 165,
          items: [
            { categoryId: 'bumper', price: 173, finalCoefficient: 1 },
            { categoryId: 'bumper_half', price: 86.5, finalCoefficient: 0.5, mergeToCategoryId: 'bumper', mergeRatio: 0.5 },
            { categoryId: 'x', price: 10, mergeToCategoryId: 'x', mergeRatio: 0.5 },
          ],
        }),
      );
      expect(cfg.items[1]).toEqual({
        categoryId: 'bumper_half',
        price: 86.5,
        isGift: false,
        finalCoefficient: 0.5,
        mergeToCategoryId: 'bumper',
        mergeRatio: 0.5,
      });
      expect(cfg.items[2].mergeToCategoryId).toBeUndefined();
      const map = getPriceMergeRuleMap(cfg);
      expect(map.get('bumper_half')).toEqual({ mergeToCategoryId: 'bumper', mergeRatio: 0.5 });
      expect(map.size).toBe(1);
    });

    it('未启用价格换算或目标不在同一配置中时合并规则不生效', () => {
      const disabled = parseShopPriceRuleConfig(
        JSON.stringify({
          enabled: false,
          items: [
            { categoryId: 'a', price: 1, mergeToCategoryId: 'b', mergeRatio: 0.5 },
            { categoryId: 'b', price: 2 },
          ],
        }),
      );
      expect(getPriceMergeRuleMap(disabled).size).toBe(0);
      const missingTarget = parseShopPriceRuleConfig(
        JSON.stringify({ enabled: true, items: [{ categoryId: 'a', price: 1, mergeToCategoryId: 'ghost', mergeRatio: 0.5 }] }),
      );
      expect(getPriceMergeRuleMap(missingTarget).size).toBe(0);
    });
  });

  describe('PaintStandardService 保存校验与半喷部位创建', () => {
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
        },
        paintItemCategory: {
          findMany: jest.fn().mockImplementation(async ({ where }: any) => where.id.in.map((id: string) => ({ id }))),
          findUnique: jest.fn().mockResolvedValue(null),
          findFirst: jest.fn().mockResolvedValue(null),
          create: jest.fn().mockResolvedValue({ id: 'new-half', name: '叶子板半喷', code: 'FENDER_HALF' }),
        },
        paintStandard: {
          findMany: jest.fn().mockResolvedValue([]),
          upsert: jest.fn().mockResolvedValue({}),
          deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
          create: jest.fn().mockResolvedValue({}),
        },
        paintStandardTemplateItem: {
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

    it('保存元价配置时保留合并字段，半喷系数按最终幅数写入标准模板与门店系数', async () => {
      const saved = await service.savePriceConfigAndRecalc('shop-yf', {
        enabled: true,
        basePaintPrice: 165,
        items: [
          { categoryId: 'bumper', price: 173, finalCoefficient: 1 },
          { categoryId: 'bumper_half', price: 86.5, finalCoefficient: 0.5, mergeToCategoryId: 'bumper', mergeRatio: 0.5 },
        ],
        modelRules: [],
      });
      expect(saved.items[1]).toMatchObject({
        categoryId: 'bumper_half',
        mergeToCategoryId: 'bumper',
        mergeRatio: 0.5,
      });
      expect(prisma.paintStandard.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { shopId_categoryId: { shopId: 'shop-yf', categoryId: 'bumper_half' } },
          update: expect.objectContaining({ coefficient: 0.5 }),
        }),
      );
      const savedJson = JSON.parse(prisma.paintShop.update.mock.calls.at(-1)[0].data.priceRuleConfig);
      expect(savedJson.items[1]).toMatchObject({ mergeToCategoryId: 'bumper', mergeRatio: 0.5 });
    });

    it('合并比例越界、目标不在配置中、多级合并会被拒绝', async () => {
      await expect(
        service.savePriceConfigAndRecalc('shop-yf', {
          enabled: true,
          basePaintPrice: 165,
          items: [
            { categoryId: 'bumper', price: 173 },
            { categoryId: 'bumper_half', price: 86.5, mergeToCategoryId: 'bumper', mergeRatio: 1.5 },
          ],
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      await expect(
        service.savePriceConfigAndRecalc('shop-yf', {
          enabled: true,
          basePaintPrice: 165,
          items: [{ categoryId: 'bumper_half', price: 86.5, mergeToCategoryId: 'bumper', mergeRatio: 0.5 }],
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      await expect(
        service.savePriceConfigAndRecalc('shop-yf', {
          enabled: true,
          basePaintPrice: 165,
          items: [
            { categoryId: 'a', price: 100, mergeToCategoryId: 'b', mergeRatio: 0.5 },
            { categoryId: 'b', price: 100, mergeToCategoryId: 'c', mergeRatio: 0.5 },
            { categoryId: 'c', price: 100 },
          ],
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('添加半喷部位优先复用已有全局半喷分类，不重复创建', async () => {
      prisma.paintShop.findUnique.mockResolvedValueOnce({ id: 'shop-yf' });
      prisma.paintItemCategory.findUnique.mockResolvedValueOnce({
        id: 'bumper',
        name: '前后杠',
        code: 'BUMPER',
        sortOrder: 11,
        shopId: null,
      });
      prisma.paintItemCategory.findFirst.mockResolvedValueOnce({
        id: 'bumper_half',
        name: '前后杠半喷',
        code: 'BUMPER_HALF',
      });
      const res = await service.ensureHalfSprayCategory('shop-yf', 'bumper');
      expect(res).toEqual({
        category: { id: 'bumper_half', name: '前后杠半喷', code: 'BUMPER_HALF' },
        created: false,
        mergeRatio: 0.5,
      });
      expect(prisma.paintItemCategory.create).not.toHaveBeenCalled();
    });

    it('不存在半喷分类时自动创建「主部位+半喷」全局分类', async () => {
      prisma.paintShop.findUnique.mockResolvedValueOnce({ id: 'shop-yf' });
      prisma.paintItemCategory.findUnique.mockResolvedValueOnce({
        id: 'fender',
        name: '叶子板',
        code: 'FENDER',
        sortOrder: 4,
        shopId: null,
      });
      prisma.paintItemCategory.findFirst.mockResolvedValue(null);
      prisma.paintItemCategory.create.mockResolvedValueOnce({ id: 'fender_half', name: '叶子板半喷', code: 'FENDER_HALF' });
      const res = await service.ensureHalfSprayCategory('shop-yf', 'fender');
      expect(res.category).toEqual({ id: 'fender_half', name: '叶子板半喷', code: 'FENDER_HALF' });
      expect(res.created).toBe(true);
      expect(prisma.paintItemCategory.create).toHaveBeenCalledWith({
        data: {
          name: '叶子板半喷',
          code: 'FENDER_HALF',
          sortOrder: 5,
          isSpecial: false,
          shopId: null,
        },
      });
    });
  });
});
