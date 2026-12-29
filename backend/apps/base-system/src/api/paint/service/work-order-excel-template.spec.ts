import { Test, TestingModule } from '@nestjs/testing';
import * as ExcelJS from 'exceljs';

import { MetricsService } from '@lib/shared/metrics/metrics.service';
import { PrismaService } from '@lib/shared/prisma/prisma.service';

import { SealService } from '../seal/seal.service';

import { WorkOrderExcelService } from './work-order-excel.service';
import { WorkOrderService } from './work-order.service';

/**
 * WorkOrderExcelService 按门店绑定模板（v2）导出的单元测试
 */
describe('WorkOrderExcelService · 模板导出', () => {
  let service: WorkOrderExcelService;
  let prisma: {
    paintShop: { findUnique: jest.Mock };
    paintItemCategory: { findMany: jest.Mock };
    paintStandard: { findMany: jest.Mock };
    paintStandardTemplateItem: { findMany: jest.Mock };
    paintWorkOrder: { count: jest.Mock; findMany: jest.Mock; findFirst: jest.Mock };
  };

  const templateConfig = {
    version: 2,
    columns: [
      { key: 'seq', label: '序号', width: 5 },
      { key: 'date', label: '日期', width: 10 },
      { key: 'plateNumber', label: '车牌', width: 10 },
      { key: 'orderNo', label: '工单号', width: 20 },
      { key: 'item', label: '车门', categoryIds: ['cat-door'], width: 8 },
      { key: 'item', label: '叶子板', categoryIds: ['cat-fender'], width: 8 },
      { key: 'item', label: '前后杠', categoryIds: ['cat-bumper'], width: 8 },
      { key: 'partCount', label: '合计部位', width: 10 },
      { key: 'paintCount', label: '合计幅数', width: 10 },
    ],
    layout: {
      sheetNameTemplate: '{month}月',
      titleTemplate: '{shop}·幅数统计表',
      subtitle: true,
      headerRows: 2,
      mergeHeader: true,
      totalRow: true,
      totalLabel: '合计',
      dateFormat: 'yy.m.d',
      remarkUnmatched: false,
    },
  };

  beforeEach(async () => {
    prisma = {
      paintShop: { findUnique: jest.fn() },
      paintItemCategory: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'cat-door', name: '车门' },
          { id: 'cat-fender', name: '叶子板' },
          { id: 'cat-bumper', name: '前后杠' },
          { id: 'cat-roof', name: '车顶' },
        ]),
      },
      paintStandard: { findMany: jest.fn().mockResolvedValue([]) },
      paintStandardTemplateItem: {
        findMany: jest.fn().mockResolvedValue([
          { categoryId: 'cat-door', category: { name: '车门' }, coefficient: 1, newPartAddition: 0 },
          { categoryId: 'cat-fender', category: { name: '叶子板' }, coefficient: 1, newPartAddition: 0 },
          { categoryId: 'cat-bumper', category: { name: '前后杠' }, coefficient: 1.2, newPartAddition: 0 },
        ]),
      },
      paintWorkOrder: { count: jest.fn(), findMany: jest.fn(), findFirst: jest.fn() },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        WorkOrderExcelService,
        { provide: PrismaService, useValue: prisma },
        { provide: WorkOrderService, useValue: { create: jest.fn() } },
        { provide: SealService, useValue: { assertNotSealed: jest.fn() } },
        { provide: MetricsService, useValue: { recordExcelImport: jest.fn() } },
      ],
    }).compile();

    service = module.get(WorkOrderExcelService);
  });

  function mockShopWithTemplate() {
    prisma.paintShop.findUnique.mockResolvedValue({
      id: 'shop-1',
      name: '广州元丰',
      standardTemplateId: 'std-1',
      excelTemplate: { id: 'tpl-1', name: '幅数统计表', isActive: true, config: JSON.stringify(templateConfig) },
    });
  }

  function mockOrders() {
    const orders = [
      {
        id: 'o1',
        orderNo: 'ORD001',
        orderDate: new Date(2026, 11, 1),
        carModel: '汉兰达',
        plateNumber: '粤A12345',
        remark: '',
        items: [
          { categoryId: 'cat-door', paintCount: 1, quantity: 1 },
          { categoryId: 'cat-roof', paintCount: 1, quantity: 1 },
        ],
      },
      {
        id: 'o2',
        orderNo: 'ORD002',
        orderDate: new Date(2026, 11, 2),
        carModel: '凯美瑞',
        plateNumber: '粤B67890',
        remark: '加急',
        items: [{ categoryId: 'cat-bumper', paintCount: 1.2, quantity: 1 }],
      },
    ];
    prisma.paintWorkOrder.count.mockResolvedValue(orders.length);
    prisma.paintWorkOrder.findMany.mockResolvedValueOnce(orders).mockResolvedValueOnce([]);
  }

  it('应按绑定模板输出标题/副标题/表头/系数行/数据/合计与公式', async () => {
    mockShopWithTemplate();
    mockOrders();

    const buffer = await service.exportExcel('shop-1', '2026-12', 'detail');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as any);
    const ws = wb.worksheets[0];

    // sheet 名与标题
    expect(ws.name).toBe('12月');
    expect(ws.getCell('A1').value).toBe('广州元丰·幅数统计表');
    expect(ws.getCell('A2').value).toBe('总件数：2');
    // 表头与系数行（系数跟随标准模板）
    expect(ws.getRow(3).values).toEqual([
      undefined,
      '序号',
      '日期',
      '车牌',
      '工单号',
      '车门',
      '叶子板',
      '前后杠',
      '合计部位',
      '合计幅数',
    ]);
    expect(ws.getCell('E4').value).toBe(1);
    expect(ws.getCell('F4').value).toBe(1);
    expect(ws.getCell('G4').value).toBe(1.2);
    // 数据行：未匹配部位（车顶）不计入任何部位列，但合计幅数仍包含
    expect(ws.getCell('A5').value).toBe(1);
    expect(ws.getCell('B5').value).toBe('26.12.1');
    expect(ws.getCell('C5').value).toBe('粤A12345');
    expect(ws.getCell('E5').value).toBe(1);
    expect(ws.getCell('F5').value).toBe('');
    expect(ws.getCell('H5').value).toBe(2);
    // 未匹配部位（车顶）无可落列时以常量补足，公式重算与缓存值一致
    expect((ws.getCell('I5').value as ExcelJS.CellFormulaValue).formula).toBe('SUM(E5:G5)+1');
    expect((ws.getCell('I5').value as ExcelJS.CellFormulaValue).result).toBe(2);
    // 第二行
    expect(ws.getCell('G6').value).toBe(1.2);
    expect(ws.getCell('I6').value).toEqual({ formula: 'SUM(E6:G6)', result: 1.2 });
    // 合计行
    const totalRow = ws.getRow(7);
    expect(totalRow.getCell(1).value).toBe('合计');
    expect(totalRow.getCell(5).value).toEqual({ formula: 'SUM(E5:E6)', result: 1 });
    expect(totalRow.getCell(7).value).toEqual({ formula: 'SUM(G5:G6)', result: 1.2 });
    // 合计部位列：各工单部位数量之和（1+1 + 1 = 3）
    expect(totalRow.getCell(8).value).toEqual({ formula: 'SUM(H5:H6)', result: 3 });
    expect(totalRow.getCell(9).value).toEqual({ formula: 'SUM(I5:I6)', result: 3.2 });
  });

  it('remarkUnmatched 时备注列输出未匹配幅数并写入批注', async () => {
    mockShopWithTemplate();
    const cfg = {
      ...templateConfig,
      columns: [
        ...templateConfig.columns.slice(0, 8),
        { key: 'remark', label: '备注', width: 12 },
        { key: 'paintCount', label: '合计幅数', width: 10 },
      ],
      layout: { ...templateConfig.layout, remarkUnmatched: true },
    };
    prisma.paintShop.findUnique.mockResolvedValue({
      id: 'shop-1',
      name: '广州元丰',
      standardTemplateId: 'std-1',
      excelTemplate: { id: 'tpl-1', name: 't', isActive: true, config: JSON.stringify(cfg) },
    });
    mockOrders();

    const buffer = await service.exportExcel('shop-1', '2026-12', 'detail');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as any);
    const ws = wb.worksheets[0];

    // 第一行有未匹配部位 车顶 1 幅 → 备注列 1；合计幅数公式包含备注列
    expect(ws.getCell('I5').value).toBe(1);
    expect(ws.getCell('J5').value).toEqual({ formula: 'SUM(E5:G5,I5)', result: 2 });
    expect(ws.getCell('I5').note).toContain('车顶1.0幅');
    // 第二行备注列写入原始备注
    expect(ws.getCell('I6').note).toContain('备注：加急');
  });

  it('绑定模板时应按模板列映射导入（含标题/副标题/系数行偏移）', async () => {
    mockShopWithTemplate();
    const create = jest.fn().mockResolvedValue({ id: 'o-new' });
    // 复用同一 service 内的 workOrderService mock
    (service as any).workOrderService = { create };
    prisma.paintWorkOrder.findFirst.mockResolvedValue(null);

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('12月');
    ws.addRow(['广州元丰·幅数统计表']);
    ws.addRow(['总件数：1']);
    ws.addRow(['序号', '日期', '车牌', '工单号', '车门', '叶子板', '前后杠', '合计部位', '合计幅数']);
    ws.addRow(['', '', '', '', 1, 1, 1.2, '', '']);
    ws.addRow([1, '26.12.5', '粤A88888', 'IMP001', 2, '', 1, 3, 3.2]);
    const buffer = (await wb.xlsx.writeBuffer()) as unknown as Buffer;

    const result = await service.importExcel(buffer, 'shop-1', '2026-12');

    expect(result.success).toBe(1);
    expect(result.mode).toBe('quantity');
    expect(create).toHaveBeenCalledTimes(1);
    const payload = create.mock.calls[0][0];
    expect(payload).toMatchObject({
      shopId: 'shop-1',
      orderDate: '2026-12-05',
      orderNo: 'IMP001',
      plateNumber: '粤A88888',
    });
    expect(payload.items).toEqual(
      expect.arrayContaining([
        { categoryId: 'cat-door', quantity: 2, newPartQuantity: 0 },
        { categoryId: 'cat-bumper', quantity: 1, newPartQuantity: 0 },
      ]),
    );
  });

  it('下载空白导入模板时只输出表头结构', async () => {
    mockShopWithTemplate();
    prisma.paintWorkOrder.count.mockResolvedValue(0);
    prisma.paintWorkOrder.findMany.mockResolvedValue([]);

    const buffer = await service.downloadTemplate('shop-1');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as any);
    const ws = wb.worksheets[0];

    expect(ws.getCell('A1').value).toBe('广州元丰·幅数统计表');
    expect(ws.getRow(3).getCell(1).value).toBe('序号');
    expect(ws.rowCount).toBe(4);
  });
});
