import ExcelJS from 'exceljs';

import { WorkOrderExcelService } from './work-order-excel.service';

describe('WorkOrderExcelService 价格换算门店系数行兼容', () => {
  function buildService(overrides: Record<string, any> = {}) {
    const prisma: any = {
      paintShop: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'shop-yf',
          name: '广州元丰',
          standardTemplateId: null,
          excelTemplateId: null,
          excelTemplate: null,
          excelTemplateConfig: JSON.stringify({
            items: [
              { col: 'G', categoryName: '前头盖' },
              { col: 'H', categoryName: '车门' },
              { col: 'I', categoryName: '全车外表' },
            ],
          }),
          categoryAliasMap: JSON.stringify({ 前头盖: ['cat-hood'] }),
        }),
      },
      paintStandard: {
        findMany: jest.fn().mockResolvedValue([
          { categoryId: 'cat-hood', coefficient: 1.1, newPartAddition: 0, category: { id: 'cat-hood', name: '机盖' } },
          { categoryId: 'cat-door', coefficient: 1, newPartAddition: 0, category: { id: 'cat-door', name: '车门' } },
          { categoryId: 'cat-full', coefficient: 13, newPartAddition: 0, category: { id: 'cat-full', name: '全车外表' } },
        ]),
      },
      paintStandardTemplateItem: { findMany: jest.fn().mockResolvedValue([]) },
      paintItemCategory: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'cat-hood', name: '机盖' },
          { id: 'cat-door', name: '车门' },
          { id: 'cat-full', name: '全车外表' },
        ]),
      },
      paintWorkOrder: { count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockResolvedValue([]) },
      paintSettlementMonth: { findMany: jest.fn().mockResolvedValue([]) },
      ...overrides,
    };
    const service = new WorkOrderExcelService(prisma, {} as any, {} as any, {} as any);
    return { service, prisma };
  }

  it('未绑定标准模板的价格门店：导出系数行按 PaintStandard 与别名映射填充', async () => {
    const { service } = buildService();
    const buf = await service.exportExcel('shop-yf', '2026-12');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as any);
    const rows = wb.worksheets[0].getRow(4).values as any[];
    expect(Number(rows[7])).toBe(1.1); // G 列「前头盖」→ 别名映射到「机盖」
    expect(Number(rows[8])).toBe(1); // H 列「车门」
    expect(Number(rows[9])).toBe(13); // I 列「全车外表」
  });

  it('绑定标准模板的老门店：门店系数覆盖模板系数，且仍保留模板基线', async () => {
    const { service, prisma } = buildService();
    prisma.paintShop.findUnique.mockResolvedValue({
      id: 'shop-yf',
      name: '老店',
      standardTemplateId: 'tpl-old',
      excelTemplateId: null,
      excelTemplate: null,
      excelTemplateConfig: JSON.stringify({
        items: [
          { col: 'G', categoryName: '前头盖' },
          { col: 'H', categoryName: '车门' },
          { col: 'I', categoryName: '全车外表' },
        ],
      }),
      categoryAliasMap: JSON.stringify({ 前头盖: ['cat-hood'] }),
    });
    prisma.paintStandardTemplateItem.findMany.mockResolvedValue([
      { categoryId: 'cat-hood', coefficient: 1.4, newPartAddition: 0, category: { id: 'cat-hood', name: '机盖' } },
      { categoryId: 'cat-door', coefficient: 1.2, newPartAddition: 0, category: { id: 'cat-door', name: '车门' } },
      { categoryId: 'cat-full', coefficient: 15, newPartAddition: 0, category: { id: 'cat-full', name: '全车外表' } },
    ]);
    prisma.paintStandard.findMany.mockResolvedValue([
      { categoryId: 'cat-hood', coefficient: 1.1, newPartAddition: 0, category: { id: 'cat-hood', name: '机盖' } },
    ]);
    const buf = await service.exportExcel('shop-yf', '2026-12');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as any);
    const rows = wb.worksheets[0].getRow(4).values as any[];
    expect(Number(rows[7])).toBe(1.1); // 门店系数覆盖模板
    expect(Number(rows[8])).toBe(1.2); // 模板基线保留
    expect(Number(rows[9])).toBe(15);
  });

  it('下载空白导入模板时系数行同样兼容价格换算门店', async () => {
    const { service } = buildService();
    const buf = await service.downloadTemplate('shop-yf');
    const XLSX = await import('xlsx');
    const wb = XLSX.read(buf, { type: 'buffer' });
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 }) as any[][];
    expect(Number(rows[2][6])).toBe(1.1);
    expect(Number(rows[2][7])).toBe(1);
    expect(Number(rows[2][8])).toBe(13);
  });
});
