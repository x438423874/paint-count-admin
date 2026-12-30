import ExcelJS from 'exceljs';

import { WorkOrderExcelService } from './work-order-excel.service';

const TEMPLATE_CONFIG = JSON.stringify({
  version: 2,
  layout: { headerRows: 2, quantityBased: true, dateFormat: 'yyyy/m/d', plainStyle: true },
  columns: [
    { key: 'seq', label: '序号' },
    { key: 'date', label: '日期' },
    { key: 'plateNumber', label: '车牌' },
    { key: 'orderNo', label: '工单号' },
    { key: 'item', label: '前/后杠', categoryIds: ['bumper'] },
    { key: 'item', label: '车门', categoryIds: ['door'] },
    { key: 'partCount', label: '合计部位' },
    { key: 'paintCount', label: '合计幅数' },
  ],
});

const PRICE_CONFIG = JSON.stringify({
  enabled: true,
  basePaintPrice: 165,
  items: [
    { categoryId: 'bumper', price: 173, finalCoefficient: 1 },
    { categoryId: 'bumper_half', price: 86.5, finalCoefficient: 0.5, mergeToCategoryId: 'bumper', mergeRatio: 0.5 },
    { categoryId: 'door', price: 173, finalCoefficient: 1 },
  ],
  modelRules: [],
});

function buildService(priceRuleConfig: string | null) {
  const orders = [
    {
      id: 'o1',
      orderDate: new Date(2026, 11, 1),
      carModel: '凯美瑞',
      plateNumber: '粤A12345',
      orderNo: 'YF001',
      settlementMonth: '2026-12',
      items: [
        { categoryId: 'bumper', quantity: 1, paintCount: 1, newPartQuantity: 0 },
        { categoryId: 'bumper_half', quantity: 1, paintCount: 0.5, newPartQuantity: 0 },
        { categoryId: 'door', quantity: 1, paintCount: 1, newPartQuantity: 0 },
      ],
    },
  ];
  const prisma: any = {
    paintShop: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'shop-yf',
        name: '广州元丰',
        standardTemplateId: 'tpl-yf',
        excelTemplateId: 'tpl-excel',
        priceRuleConfig,
        excelTemplate: { id: 'tpl-excel', name: '广州元丰·幅数统计表', config: TEMPLATE_CONFIG, isActive: true },
      }),
    },
    paintStandard: {
      findMany: jest.fn().mockResolvedValue([
        { categoryId: 'bumper', coefficient: 1, newPartAddition: 0, category: { id: 'bumper', name: '前后杠' } },
        { categoryId: 'bumper_half', coefficient: 0.5, newPartAddition: 0, category: { id: 'bumper_half', name: '前后杠半喷' } },
        { categoryId: 'door', coefficient: 1, newPartAddition: 0, category: { id: 'door', name: '车门' } },
      ]),
    },
    paintStandardTemplateItem: { findMany: jest.fn().mockResolvedValue([]) },
    paintItemCategory: {
      findMany: jest.fn().mockResolvedValue([
        { id: 'bumper', name: '前后杠' },
        { id: 'bumper_half', name: '前后杠半喷' },
        { id: 'door', name: '车门' },
      ]),
    },
    paintWorkOrder: {
      count: jest.fn().mockResolvedValue(orders.length),
      findMany: jest.fn().mockResolvedValue(orders),
    },
  };
  const service = new WorkOrderExcelService(prisma, {} as any, {} as any, {} as any);
  return { service };
}

async function loadDataRow(priceRuleConfig: string | null) {
  const { service } = buildService(priceRuleConfig);
  const buf = await service.exportExcel('shop-yf', '2026-12');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as any);
  const ws = wb.worksheets[0];
  return { ws, dataRow: ws.getRow(3) };
}

describe('WorkOrderExcelService 半喷部位合并统计导出', () => {
  it('半喷数量 × 合并比例并入主部位列，合计部位按折算数量统计，合计幅数不变', async () => {
    const { ws, dataRow } = await loadDataRow(PRICE_CONFIG);
    // 系数行（第 2 行）：前/后杠 1、车门 1
    expect(Number(ws.getRow(2).getCell(5).value)).toBe(1);
    expect(Number(ws.getRow(2).getCell(6).value)).toBe(1);
    // 前/后杠列 = 全喷 1 + 半喷 1×0.5 = 1.5；车门 = 1
    expect(dataRow.getCell(5).value).toBe(1.5);
    expect(dataRow.getCell(6).value).toBe(1);
    // 合计部位 = 1.5 + 1 = 2.5（半喷算 0.5 个）
    expect((dataRow.getCell(7).value as any).result).toBe(2.5);
    // 合计幅数 = 1.5×1 + 1×1 = 2.5（半喷 0.5 幅已并入）
    expect((dataRow.getCell(8).value as any).result).toBe(2.5);
  });

  it('未启用/未配置合并统计的门店：半喷不并入主部位列，导出行为保持原样', async () => {
    const { dataRow } = await loadDataRow(null);
    // 主部位列仍只有全喷 1
    expect(dataRow.getCell(5).value).toBe(1);
    expect(dataRow.getCell(6).value).toBe(1);
    // 数量制模板未配置合并时，半喷没有对应列，不参与合计部位与合计幅数（与原逻辑一致）
    expect((dataRow.getCell(7).value as any).result).toBe(2);
    expect((dataRow.getCell(8).value as any).result).toBe(2);
  });
});
