import { BadRequestException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import * as XLSX from 'xlsx';

import { PrismaService } from '@lib/shared/prisma/prisma.service';

import { PaintExcelTemplateService } from './paint-excel-template.service';

/**
 * PaintExcelTemplateService 单元测试
 * 覆盖：样表自动识别、旧版门店配置迁移、模板 CRUD 校验与门店绑定。
 */
describe('PaintExcelTemplateService', () => {
  let service: PaintExcelTemplateService;
  let prisma: {
    paintExcelTemplate: {
      findMany: jest.Mock;
      findUnique: jest.Mock;
      create: jest.Mock;
      update: jest.Mock;
      delete: jest.Mock;
    };
    paintShop: {
      findMany: jest.Mock;
      findUnique: jest.Mock;
      update: jest.Mock;
      updateMany: jest.Mock;
    };
    paintItemCategory: { findMany: jest.Mock };
    $transaction: jest.Mock;
  };

  beforeEach(async () => {
    prisma = {
      paintExcelTemplate: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
      },
      paintShop: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn(),
      },
      paintItemCategory: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'cat-door', name: '车门', code: 'DOOR' },
          { id: 'cat-fender', name: '叶子板', code: 'FENDER' },
          { id: 'cat-bumper', name: '前后杠', code: 'BUMPER' },
        ]),
      },
      $transaction: jest.fn().mockImplementation(async (ops: any[]) => Promise.all(ops)),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [PaintExcelTemplateService, { provide: PrismaService, useValue: prisma }],
    }).compile();

    service = module.get(PaintExcelTemplateService);
  });

  /** 构建类似「广州元丰·幅数统计表」的样表：标题 + 副标题 + 表头 + 系数行 + 数据 + 合计 */
  function buildSampleBuffer(opts?: { sheetName?: string; withTotal?: boolean; withCoeff?: boolean }): Buffer {
    const wb = XLSX.utils.book_new();
    const rows: any[][] = [
      ['广州元丰·喷漆幅数统计表', '', '', '', '', '', '', '', '', ''],
      ['总件数：2', '', '', '', '', '', '', '', '', ''],
      ['序号', '日期', '车牌', '工单号', 'SA', '车门', '叶子板', '前后杠', '合计部位', '合计幅数'],
    ];
    if (opts?.withCoeff !== false) {
      rows.push(['', '', '', '', '', 1, 0.8, 1.2, '', '']);
    }
    rows.push([1, '26.12.1', '粤A123', 'ORD001', '', 1, 1, '', 2, 1.8]);
    rows.push([2, '26.12.2', '粤B456', 'ORD002', '', '', '', 1, 1, 1.2]);
    if (opts?.withTotal !== false) {
      rows.push(['合计', '', '', '', '', 1, 1, 1, 3, 3]);
    }
    const ws = XLSX.utils.aoa_to_sheet(rows);
    ws['!merges'] = [
      { s: { r: 0, c: 0 }, e: { r: 0, c: 9 } },
      { s: { r: 1, c: 0 }, e: { r: 1, c: 9 } },
    ];
    ws['!cols'] = new Array(10).fill({ wch: 12 });
    XLSX.utils.book_append_sheet(wb, ws, opts?.sheetName ?? '12月');
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  }

  describe('detectFromSample', () => {
    it('应识别标题/副标题/两行表头/列/合计行/日期格式/sheet 名', async () => {
      const result = await service.detectFromSample(buildSampleBuffer());

      expect(result.config.version).toBe(2);
      expect(result.config.columns.map(c => c.key)).toEqual([
        'seq',
        'date',
        'plateNumber',
        'orderNo',
        'sa',
        'item',
        'item',
        'item',
        'partCount',
        'paintCount',
      ]);
      // 部位列绑定到系统部位
      const items = result.config.columns.filter(c => c.key === 'item');
      expect(items[0].categoryIds).toEqual(['cat-door']);
      expect(items[1].categoryIds).toEqual(['cat-fender']);
      expect(items[2].categoryIds).toEqual(['cat-bumper']);
      // 版式
      expect(result.config.layout!.titleTemplate).toBe('广州元丰·喷漆幅数统计表');
      expect(result.config.layout!.subtitle).toBe(true);
      expect(result.config.layout!.headerRows).toBe(2);
      expect(result.config.layout!.totalRow).toBe(true);
      expect(result.config.layout!.totalLabel).toBe('合计');
      expect(result.config.layout!.dateFormat).toBe('yy.m.d');
      expect(result.config.layout!.sheetNameTemplate).toBe('{month}月');
      // meta
      expect(result.meta.sheetName).toBe('12月');
      expect(result.meta.headerRow).toBe(2);
      expect(result.meta.dataStartRow).toBe(4);
      expect(result.meta.totalRow).toBe(true);
      // 列宽读取
      expect(result.config.columns[0].width).toBe(12);
    });

    it('无系数行时应识别为单行表头', async () => {
      const result = await service.detectFromSample(buildSampleBuffer({ withCoeff: false, withTotal: false }));
      expect(result.config.layout!.headerRows).toBe(1);
      expect(result.config.layout!.totalRow).toBe(false);
      expect(result.meta.dataStartRow).toBe(3);
    });

    it('空文件或无效内容应抛出异常', async () => {
      await expect(service.detectFromSample(Buffer.alloc(0))).rejects.toThrow(BadRequestException);
      await expect(service.detectFromSample(Buffer.from('not an excel'))).rejects.toThrow(BadRequestException);
    });

    it('无任何可识别表头时应抛出异常', async () => {
      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.aoa_to_sheet([
        ['随便', '写点', '东西'],
        [1, 2, 3],
      ]);
      XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
      const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
      await expect(service.detectFromSample(buffer)).rejects.toThrow(BadRequestException);
    });
  });

  describe('convertLegacyConfig', () => {
    it('明细配置应转换为含部位列与系数行的 v2 模板', () => {
      const config = service.convertLegacyConfig(
        {
          dataStartRow: 4,
          headerRow: 2,
          coefficientRow: 3,
          fields: { date: 'B', carModel: 'C', plateNumber: 'D', orderNo: 'E', paintCount: 'F', remark: 'J' },
          items: [
            { col: 'G', categoryName: '车门' },
            { col: 'H', categoryName: '叶子板' },
          ],
          summaryMode: false,
        },
        { 车门: ['cat-door'], 叶子板: ['cat-fender'] },
      );

      expect(config.columns.map(c => c.key)).toEqual([
        'seq',
        'date',
        'carModel',
        'plateNumber',
        'orderNo',
        'paintCount',
        'item',
        'item',
        'remark',
      ]);
      const items = config.columns.filter(c => c.key === 'item');
      expect(items.map(c => c.categoryIds)).toEqual([['cat-door'], ['cat-fender']]);
      expect(config.layout!.headerRows).toBe(2);
      expect(config.layout!.titleTemplate).toContain('{shop}');
      expect(config.layout!.remarkUnmatched).toBe(true);
    });

    it('汇总模式配置不应生成部位列', () => {
      const config = service.convertLegacyConfig({
        dataStartRow: 4,
        headerRow: 2,
        fields: { date: 'B', carModel: 'C', plateNumber: 'D', orderNo: 'E', paintCount: 'F', remark: 'G' },
        items: [],
        summaryMode: true,
      });
      expect(config.columns.some(c => c.key === 'item')).toBe(false);
      expect(config.layout!.headerRows).toBe(1);
      expect(config.layout!.titleTemplate).toContain('汇总');
    });
  });

  describe('migrateLegacyShopConfigs', () => {
    it('应把旧版门店配置转成模板并绑定门店', async () => {
      prisma.paintShop.findMany.mockResolvedValue([
        {
          id: 'shop-1',
          name: '广州元丰',
          excelTemplateConfig: JSON.stringify({
            dataStartRow: 4,
            headerRow: 2,
            fields: { date: 'B', carModel: 'C', plateNumber: 'D', orderNo: 'E', paintCount: 'F', remark: 'I' },
            items: [{ col: 'G', categoryName: '车门' }],
          }),
          categoryAliasMap: JSON.stringify({ 车门: ['cat-door'] }),
        },
      ]);
      prisma.paintExcelTemplate.create.mockResolvedValue({ id: 'tpl-1' });
      prisma.paintShop.update.mockResolvedValue({});

      await service.migrateLegacyShopConfigs();

      expect(prisma.paintExcelTemplate.create).toHaveBeenCalledTimes(1);
      const data = prisma.paintExcelTemplate.create.mock.calls[0][0].data;
      expect(data.name).toBe('广州元丰·台账模板');
      const parsed = JSON.parse(data.config);
      expect(parsed.version).toBe(2);
      expect(parsed.columns.find((c: any) => c.key === 'item').categoryIds).toEqual(['cat-door']);
      expect(prisma.paintShop.update).toHaveBeenCalledWith({
        where: { id: 'shop-1' },
        data: { excelTemplateId: 'tpl-1' },
      });
    });

    it('旧配置损坏时应跳过而不抛出异常', async () => {
      prisma.paintShop.findMany.mockResolvedValue([
        { id: 'shop-1', name: '坏数据门店', excelTemplateConfig: '{bad json', categoryAliasMap: null },
      ]);
      await expect(service.migrateLegacyShopConfigs()).resolves.toBeUndefined();
      expect(prisma.paintExcelTemplate.create).not.toHaveBeenCalled();
    });
  });

  describe('CRUD 与绑定', () => {
    it('名称为空或配置不合法时应拒绝创建', async () => {
      await expect(service.create({ name: '  ', config: { version: 2, columns: [] } })).rejects.toThrow(
        BadRequestException,
      );
      await expect(
        service.create({
          name: '测试',
          config: { version: 2, columns: [{ key: 'bad-key', label: 'x' }] },
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('创建时应规范化配置并返回装饰字段', async () => {
      prisma.paintExcelTemplate.create.mockResolvedValue({ id: 'tpl-1' });
      prisma.paintExcelTemplate.findUnique.mockResolvedValue({
        id: 'tpl-1',
        name: '标准模板',
        config: JSON.stringify({
          version: 2,
          columns: [
            { key: 'seq', label: '序号' },
            { key: 'item', label: '车门', categoryIds: ['cat-door'] },
          ],
          layout: {},
        }),
        shops: [],
      });

      const created = await service.create({
        name: '标准模板',
        config: {
          version: 2,
          columns: [
            { key: 'seq', label: ' 序号 ', width: 5 },
            { key: 'item', label: '车门', categoryIds: ['cat-door'] },
          ],
        },
      });
      expect(created.columnCount).toBe(2);
      expect(created.itemColumnCount).toBe(1);
    });

    it('bindShops 应把门店设为该模板并解绑本次取消的门店', async () => {
      prisma.paintExcelTemplate.findUnique.mockResolvedValue({ id: 'tpl-1' });
      prisma.paintShop.findMany.mockResolvedValue([{ id: 'shop-1' }, { id: 'shop-2' }]);
      prisma.paintShop.updateMany.mockResolvedValue({ count: 1 });

      await service.bindShops('tpl-1', ['shop-1', 'shop-2', 'shop-1']);

      // 去重后只校验两个门店
      expect(prisma.paintShop.findMany).toHaveBeenCalledWith({
        where: { id: { in: ['shop-1', 'shop-2'] } },
        select: { id: true },
      });
      expect(prisma.paintShop.updateMany).toHaveBeenCalledTimes(2);
      expect(prisma.paintShop.updateMany).toHaveBeenNthCalledWith(1, {
        where: { excelTemplateId: 'tpl-1', id: { notIn: ['shop-1', 'shop-2'] } },
        data: { excelTemplateId: null },
      });
      expect(prisma.paintShop.updateMany).toHaveBeenNthCalledWith(2, {
        where: { id: { in: ['shop-1', 'shop-2'] } },
        data: { excelTemplateId: 'tpl-1' },
      });
    });

    it('bindShops 传空数组应解绑该模板下全部门店', async () => {
      prisma.paintExcelTemplate.findUnique.mockResolvedValue({ id: 'tpl-1' });
      prisma.paintShop.updateMany.mockResolvedValue({ count: 2 });

      await service.bindShops('tpl-1', []);

      expect(prisma.paintShop.findMany).not.toHaveBeenCalled();
      expect(prisma.paintShop.updateMany).toHaveBeenCalledWith({
        where: { excelTemplateId: 'tpl-1' },
        data: { excelTemplateId: null },
      });
    });

    it('setShopTemplate 应设置或解绑门店默认模板', async () => {
      prisma.paintShop.findUnique.mockResolvedValue({ id: 'shop-1' });
      prisma.paintExcelTemplate.findUnique.mockResolvedValue({ id: 'tpl-1' });
      prisma.paintShop.update.mockResolvedValue({});

      await expect(service.setShopTemplate('shop-1', 'tpl-1')).resolves.toEqual({
        shopId: 'shop-1',
        excelTemplateId: 'tpl-1',
      });
      expect(prisma.paintShop.update).toHaveBeenCalledWith({
        where: { id: 'shop-1' },
        data: { excelTemplateId: 'tpl-1' },
      });

      await expect(service.setShopTemplate('shop-1', null)).resolves.toEqual({
        shopId: 'shop-1',
        excelTemplateId: null,
      });
      expect(prisma.paintShop.update).toHaveBeenLastCalledWith({
        where: { id: 'shop-1' },
        data: { excelTemplateId: null },
      });
    });

    it('setShopTemplate 门店或模板不存在时应拒绝', async () => {
      prisma.paintShop.findUnique.mockResolvedValue(null);
      await expect(service.setShopTemplate('shop-x', 'tpl-1')).rejects.toThrow(BadRequestException);

      prisma.paintShop.findUnique.mockResolvedValue({ id: 'shop-1' });
      prisma.paintExcelTemplate.findUnique.mockResolvedValue(null);
      await expect(service.setShopTemplate('shop-1', 'tpl-x')).rejects.toThrow(BadRequestException);
    });

    it('门店不存在时应拒绝绑定', async () => {
      prisma.paintExcelTemplate.findUnique.mockResolvedValue({ id: 'tpl-1' });
      prisma.paintShop.findMany.mockResolvedValue([{ id: 'shop-1' }]);
      await expect(service.bindShops('tpl-1', ['shop-1', 'shop-x'])).rejects.toThrow(BadRequestException);
    });
  });
});
