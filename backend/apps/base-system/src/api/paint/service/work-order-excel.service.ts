import { Injectable, BadRequestException } from '@nestjs/common';
import ExcelJS from 'exceljs';
import * as XLSX from 'xlsx';

import { MetricsService } from '@lib/shared/metrics/metrics.service';
import { PrismaService } from '@lib/shared/prisma/prisma.service';

import { SealService } from '../seal/seal.service';

import { ALIAS_TO_STANDARD_NAME } from './excel-category-aliases';
import {
  type ExcelTemplateColumn,
  type ExcelTemplateConfigV2,
  type ExcelTemplateLayout,
  parseTemplateConfig,
} from './excel-template.types';
import { isValidMonthString } from './paint-calculation';
import { getPriceMergeRuleMap, parseShopPriceRuleConfig } from './price-rule-config';
import { WorkOrderService } from './work-order.service';

/** 默认列映射（作为后备） */
const DEFAULT_COLUMN_MAP: { col: string; categoryName: string }[] = [
  { col: 'G', categoryName: '车门' },
  { col: 'H', categoryName: '车门里外' },
  { col: 'I', categoryName: '车门半喷' },
  { col: 'J', categoryName: '叶子板' },
  { col: 'K', categoryName: '前头盖' },
  { col: 'L', categoryName: '前头盖里外' },
  { col: 'M', categoryName: '后盖' },
  { col: 'N', categoryName: '后盖里外' },
  { col: 'O', categoryName: '车顶' },
  { col: 'P', categoryName: '前后杠' },
  { col: 'Q', categoryName: '前后杠半喷' },
  { col: 'R', categoryName: '下裙' },
  { col: 'S', categoryName: '尾翼' },
  { col: 'T', categoryName: '门踏板' },
  { col: 'U', categoryName: '倒车镜' },
  { col: 'V', categoryName: '挡泥板' },
  { col: 'W', categoryName: '倒车雷达/套' },
  { col: 'X', categoryName: '龙门架' },
  { col: 'Y', categoryName: '中网' },
  { col: 'Z', categoryName: '后围板' },
  { col: 'AA', categoryName: '前护杠' },
  { col: 'AB', categoryName: '前后杠下饰板' },
  { col: 'AC', categoryName: '抛光（单独项）' },
  { col: 'AD', categoryName: '全车外表' },
  { col: 'AE', categoryName: '全车内外' },
  { col: 'AF', categoryName: '全车改色' },
];

/** 模板配置结构 */
export interface ExcelTemplateConfig {
  /** 数据起始行（0-based），默认3 */
  dataStartRow?: number;
  /** 表头行（0-based），默认2 */
  headerRow?: number;
  /** 系数行（0-based），默认3 */
  coefficientRow?: number;
  /** 基本字段列映射 */
  fields: {
    date: string;       // 日期列
    carModel: string;   // 车型列
    plateNumber: string; // 车牌列
    orderNo: string;    // 工单号列
    paintCount: string; // 副数列
    remark: string;     // 备注列
  };
  /** 喷漆项目列映射 */
  items: { col: string; categoryName: string }[];
  /** 自动识别时建议的部位别名映射（原始表头名 -> 系统部位ID列表） */
  suggestedAliasMap?: Record<string, string[]>;
  /** 是否为幅数汇总表（只有 单号/车牌/副数 等基本列，没有明细部位列，如「盛通别克油漆幅数」） */
  summaryMode?: boolean;
}

@Injectable()
export class WorkOrderExcelService {
  constructor(
    private prisma: PrismaService,
    private workOrderService: WorkOrderService,
    private metricsService: MetricsService,
    private sealService: SealService,
  ) {}

  /** 获取门店的模板配置，无或不完整则返回与默认合并后的配置 */
  private async getTemplateConfig(shopId: string): Promise<ExcelTemplateConfig> {
    const shop = await this.prisma.paintShop.findUnique({ where: { id: shopId } });
    const defaultConfig = this.getDefaultConfig();
    if (shop?.excelTemplateConfig) {
      try {
        const parsed = JSON.parse(shop.excelTemplateConfig);
        // 与默认配置合并，确保 fields / items 永远存在，避免残缺配置导致崩溃
        return {
          ...defaultConfig,
          ...parsed,
          fields: { ...defaultConfig.fields, ...(parsed?.fields || {}) },
          items: Array.isArray(parsed?.items) && parsed.items.length > 0 ? parsed.items : defaultConfig.items,
        };
      } catch { /* 解析失败使用默认 */ }
    }
    return defaultConfig;
  }

  /**
   * 当门店存储的模板配置不完整（缺少部位列 items）时，
   * 尝试按当前 Excel 文件自动识别表头；识别失败则回退默认模板。
   */
  private async resolveConfigForImport(buffer: Buffer, shopId: string, rawConfig: string | null): Promise<ExcelTemplateConfig> {
    const hasValidItems = (() => {
      if (!rawConfig) return false;
      try {
        const parsed = JSON.parse(rawConfig);
        return Array.isArray(parsed?.items) && parsed.items.length > 0;
      } catch {
        return false;
      }
    })();

    if (hasValidItems) {
      return this.getTemplateConfig(shopId);
    }

    // 残缺配置：优先用当前文件自动识别，失败回退默认
    try {
      return await this.detectTemplateConfig(buffer);
    } catch {
      return this.getDefaultConfig();
    }
  }

  private getDefaultConfig(): ExcelTemplateConfig {
    return {
      dataStartRow: 3,
      headerRow: 2,
      coefficientRow: 3,
      fields: {
        date: 'B',
        carModel: 'C',
        plateNumber: 'D',
        orderNo: 'E',
        paintCount: 'F',
        remark: 'AG',
      },
      items: DEFAULT_COLUMN_MAP,
    };
  }

  /**
   * 从Excel文件自动识别列映射
   * 扫描表头行，匹配系统中的项目类别名称及其别名
   */
  async detectTemplateConfig(buffer: Buffer) {
    const workbook = XLSX.read(buffer, { type: 'buffer' });
    const ws = workbook.Sheets[workbook.SheetNames[0]];
    const range = XLSX.utils.decode_range(ws['!ref'] || 'A1');

    const categories = await this.prisma.paintItemCategory.findMany();
    const categoryNames = new Set(categories.map(c => c.name));
    const categoryNameToId = new Map(categories.map(c => [c.name, c.id]));

    // 明细模板：含最多项目类别名（含别名）的行作为表头行
    let headerRow = -1;
    let maxMatches = 0;
    let detectedItems: { col: string; categoryName: string }[] = [];
    let detectedSuggestedAliasMap: Record<string, string[]> = {};
    let detectedFields: ExcelTemplateConfig['fields'] = {
      date: 'B', carModel: 'C', plateNumber: 'D', orderNo: 'E', paintCount: 'F', remark: 'AG',
    };
    // 幅数汇总表：累计识别基本字段（单号/车牌/副数），用于「盛通别克油漆幅数」这类无部位明细的台账
    const summaryFields: Partial<ExcelTemplateConfig['fields']> = {};
    let summaryHeaderRow = -1;

    for (let r = 0; r <= Math.min(10, range.e.r); r++) {
      const matches: { col: string; categoryName: string }[] = [];
      const suggestedAliasMap: Record<string, string[]> = {};

      for (let c = 0; c <= range.e.c; c++) {
        const cell = ws[XLSX.utils.encode_cell({ r, c })];
        if (!cell?.v) continue;
        const val = String(cell.v).trim();

        // 优先精确匹配系统部位名，其次匹配别名
        let matchedName = '';
        if (categoryNames.has(val)) {
          matchedName = val;
        } else if (ALIAS_TO_STANDARD_NAME[val]) {
          matchedName = ALIAS_TO_STANDARD_NAME[val];
          const matchedId = categoryNameToId.get(matchedName);
          if (matchedId) {
            suggestedAliasMap[val] = [matchedId];
          }
        }

        if (matchedName) {
          matches.push({ col: XLSX.utils.encode_col(c), categoryName: val });
        }
      }

      if (matches.length > maxMatches) {
        maxMatches = matches.length;
        headerRow = r;
        detectedItems = matches;
        detectedSuggestedAliasMap = suggestedAliasMap;

        // 同时识别基本字段列
        for (let c = 0; c <= range.e.c; c++) {
          const cell = ws[XLSX.utils.encode_cell({ r, c })];
          if (!cell?.v) continue;
          const val = String(cell.v).trim();
          const col = XLSX.utils.encode_col(c);
          if (val === '日期' || val === '接车日期') detectedFields.date = col;
          else if (val === '车型') detectedFields.carModel = col;
          else if (val === '车牌' || val === '车牌号') detectedFields.plateNumber = col;
          else if (val === '工单号' || val === '维修单号') detectedFields.orderNo = col;
          else if (val === '副数' || val === '幅数') detectedFields.paintCount = col;
          else if (val === '备注' || val === '说明') detectedFields.remark = col;
        }
      }
    }

    // 明细模板（含喷漆部位列）
    if (headerRow !== -1 && maxMatches > 0) {
      const config: ExcelTemplateConfig = {
        dataStartRow: headerRow + 1,
        headerRow,
        coefficientRow: headerRow + 1,
        fields: detectedFields,
        items: detectedItems,
        suggestedAliasMap: detectedSuggestedAliasMap,
      };
      return config;
    }

    // 幅数汇总表：扫描表头区域，识别 单号/车牌/副数 等基本列（不要求部位列），如「盛通别克油漆幅数」
    for (let r = 0; r <= Math.min(12, range.e.r); r++) {
      const rowBasic: Partial<ExcelTemplateConfig['fields']> = {};
      for (let c = 0; c <= range.e.c; c++) {
        const cell = ws[XLSX.utils.encode_cell({ r, c })];
        if (!cell?.v) continue;
        const key = this.matchBasicField(String(cell.v).trim());
        if (key) rowBasic[key] = XLSX.utils.encode_col(c);
      }
      Object.assign(summaryFields, rowBasic);
      const basicCount = [rowBasic.orderNo, rowBasic.plateNumber, rowBasic.paintCount].filter(Boolean).length;
      if (summaryHeaderRow === -1 && basicCount >= 2) summaryHeaderRow = r;
    }

    const hasSummaryKey = Boolean(summaryFields.orderNo || summaryFields.plateNumber || summaryFields.paintCount);
    if (summaryHeaderRow !== -1 && hasSummaryKey) {
      const sf: ExcelTemplateConfig['fields'] = {
        date: summaryFields.date || '',
        carModel: summaryFields.carModel || '',
        plateNumber: summaryFields.plateNumber || '',
        orderNo: summaryFields.orderNo || '',
        paintCount: summaryFields.paintCount || '',
        remark: summaryFields.remark || '',
      };
      return {
        dataStartRow: summaryHeaderRow + 1,
        headerRow: summaryHeaderRow,
        coefficientRow: summaryHeaderRow + 1,
        fields: sf,
        items: [],
        summaryMode: true,
      };
    }

    throw new BadRequestException('无法识别Excel表头：请检查是否包含项目类别名称（如 左前门），或 工单号/车牌/副数 等基本列');
  }

  /** 基本字段列名关键字匹配（单号/车牌/副数/日期/车型/备注），用于幅数汇总表识别 */
  private matchBasicField(val: string): keyof ExcelTemplateConfig['fields'] | null {
    const n = val.toLowerCase();
    if (n.includes('工单') || n.includes('单号') || n.includes('维修单') || n.includes('订单号')) return 'orderNo';
    if (n.includes('车牌') || n.includes('牌照') || n.includes('车号')) return 'plateNumber';
    if (n.includes('日期') || n.includes('进场') || n.includes('到店') || n.includes('接车') || n.includes('开工')) return 'date';
    if (n.includes('车型') || n.includes('车系') || n.includes('车辆')) return 'carModel';
    if (n.includes('副数') || n.includes('幅数') || n.includes('总幅') || n.includes('面积') || n.includes('油漆') || n.includes('涂料') || n.includes('喷漆')) return 'paintCount';
    if (n.includes('备注') || n.includes('说明')) return 'remark';
    return null;
  }

  /**
   * 根据模板列名自动补齐内置别名映射（用户未手动配置的列）
   */
  private async buildAliasMapWithDefaults(
    aliasMap: Record<string, string[]>,
    items: { categoryName: string }[],
  ): Promise<Record<string, string[]>> {
    const categories = await this.prisma.paintItemCategory.findMany();
    const categoryNameToId = new Map(categories.map(c => [c.name, c.id]));

    // 仅保留与当前模板列名匹配的映射，丢弃已删除/重命名列的残留条目
    const validNames = new Set(items.map(i => i.categoryName));
    const result: Record<string, string[]> = {};
    for (const [key, value] of Object.entries(aliasMap)) {
      if (!validNames.has(key)) continue;
      if (Array.isArray(value) && value.length > 0) result[key] = value;
    }

    for (const item of items) {
      const name = item.categoryName;
      if (result[name]?.length > 0) continue; // 用户已手动配置

      const standardName = ALIAS_TO_STANDARD_NAME[name];
      if (!standardName) continue;

      const categoryId = categoryNameToId.get(standardName);
      if (categoryId) {
        result[name] = [categoryId];
      }
    }

    return result;
  }

  /**
   * 保存门店模板配置
   */
  async saveTemplateConfig(shopId: string, config: ExcelTemplateConfig) {
    // 保存模板配置时，同步把内置别名映射也写入 categoryAliasMap
    const autoAliasMap = await this.buildAliasMapWithDefaults({}, config.items || []);
    return this.prisma.paintShop.update({
      where: { id: shopId },
      data: {
        excelTemplateConfig: JSON.stringify(config),
        categoryAliasMap: JSON.stringify(autoAliasMap),
      },
    });
  }

  /**
   * 统一保存门店 Excel 模板配置和部位别名映射
   */
  async saveTemplateAndAliasMap(
    shopId: string,
    config: ExcelTemplateConfig,
    aliasMap: Record<string, string[]>,
  ) {
    const finalAliasMap = await this.buildAliasMapWithDefaults(aliasMap || {}, config.items || []);
    return this.prisma.paintShop.update({
      where: { id: shopId },
      data: {
        excelTemplateConfig: JSON.stringify(config),
        categoryAliasMap: JSON.stringify(finalAliasMap),
      },
    });
  }

  /**
   * 导入Excel台账数据
   */
  async importExcel(buffer: Buffer, shopId: string, settlementMonth?: string) {
    if (settlementMonth && !isValidMonthString(settlementMonth)) {
      throw new BadRequestException('结算月份格式应为合法的 yyyy-MM');
    }
    // 已封单月份在解析导入前直接拦截（create 内部也会逐行二次校验）
    if (settlementMonth) await this.sealService.assertNotSealed(shopId, settlementMonth);
    const workbook = XLSX.read(buffer, { type: 'buffer' });
    const sheetName = workbook.SheetNames[0];
    const ws = workbook.Sheets[sheetName];

    const shop = await this.prisma.paintShop.findUnique({
      where: { id: shopId },
      include: { standardTemplate: { include: { items: true } }, excelTemplate: true },
    });
    if (!shop) throw new BadRequestException('门店不存在');

    let config: ExcelTemplateConfig;
    let aliasMap: Record<string, string[]>;
    const boundConfig = this.parseBoundTemplate(shop);
    if (boundConfig) {
      const mapped = this.templateToLegacyConfig(boundConfig);
      config = mapped.config;
      aliasMap = mapped.aliasMap;
    } else {
      // 门店配置若不完整（缺部位列），按当前文件自动识别表头，再回退默认模板
      config = await this.resolveConfigForImport(buffer, shopId, shop.excelTemplateConfig);
      aliasMap = await this.getCategoryAliasMap(shopId);
    }

    const categories = await this.prisma.paintItemCategory.findMany();
    const categoryMap = new Map(categories.map(c => [c.id, c]));
    const categoryNameMap = new Map(categories.map(c => [c.name, c]));

    const range = XLSX.utils.decode_range(ws['!ref'] || 'A1');
    const results = { success: 0, failed: 0, errors: [] as string[], mode: 'quantity' as 'quantity' | 'paintCount' };

    // 扫描整表所有部位列，判断数值语义：
    // 只要出现任意非整数（小数）数值，整表即视为「部位幅数」模式；
    // 全部为整数才视为「数量」模式。
    let isPaintCountMode = false;
    for (let r = config.dataStartRow ?? 3; r <= range.e.r; r++) {
      for (const mapping of config.items) {
        const cell = ws[XLSX.utils.encode_cell({ r, c: XLSX.utils.decode_col(mapping.col) })];
        if (!cell?.v) continue;
        const num = Number(cell.v);
        if (Number.isFinite(num) && !Number.isInteger(num)) {
          isPaintCountMode = true;
          break;
        }
      }
      if (isPaintCountMode) break;
    }
    results.mode = isPaintCountMode ? 'paintCount' : 'quantity';

    for (let r = config.dataStartRow ?? 3; r <= range.e.r; r++) {
      try {
        const dateCell = ws[`${config.fields.date}${r + 1}`];
        const carModelCell = ws[`${config.fields.carModel}${r + 1}`];
        const plateNumberCell = ws[`${config.fields.plateNumber}${r + 1}`];
        const orderNoCell = ws[`${config.fields.orderNo}${r + 1}`];
        const remarkCell = ws[`${config.fields.remark}${r + 1}`];

        if (!orderNoCell?.v && !plateNumberCell?.v && !dateCell?.v) continue;

        const orderNo = orderNoCell ? String(orderNoCell.v).trim() : '';
        const plateNumber = plateNumberCell ? String(plateNumberCell.v).trim() : '';
        const carModel = carModelCell ? String(carModelCell.v).trim() : '';
        const remark = remarkCell ? String(remarkCell.v).trim() : '';

        // 日期无数据时留空（null），不再默认填充当天
        let orderDate: string | undefined;
        if (dateCell?.v) {
          const dateStr = String(dateCell.v).trim();
          // 兼容 26.11.5 / 2026/11/5 / 2026-11-5 三种写法
          const match = dateStr.match(/^(\d{2,4})[./-](\d{1,2})[./-](\d{1,2})$/);
          if (match) {
            let year = parseInt(match[1]);
            if (year < 100) year += 2000;
            orderDate = `${year}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`;
          } else if (typeof dateCell.v === 'number') {
            const d = XLSX.SSF.parse_date_code(dateCell.v);
            if (d) orderDate = `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`;
          }
        }

        const aggMap = new Map<string, { quantity: number; paintCount: number }>();
        const unmappedNames: string[] = [];
        for (const mapping of config.items) {
          const colIndex = XLSX.utils.decode_col(mapping.col);
          const cell = ws[XLSX.utils.encode_cell({ r, c: colIndex })];
          if (!cell || !cell.v) continue;

          const raw = Number(cell.v);
          if (!Number.isFinite(raw)) continue;

          const applyTo = (categoryId: string) => {
            const entry = aggMap.get(categoryId) || { quantity: 0, paintCount: 0 };
            if (isPaintCountMode) {
              // 幅数模式：直接累加数值作为该部位幅数，不再乘以系数
              entry.paintCount += raw;
            } else {
              // 数量模式：数值代表数量（取整），幅数由模板系数计算
              entry.quantity += Math.round(raw) || 1;
            }
            aggMap.set(categoryId, entry);
          };

          const mappedCategoryIds = aliasMap[mapping.categoryName];
          if (mappedCategoryIds && mappedCategoryIds.length > 0) {
            for (const categoryId of mappedCategoryIds) {
              if (!categoryMap.has(categoryId)) continue;
              applyTo(categoryId);
            }
            continue;
          }

          // 优先按模板列名精确匹配系统部位
          let category = categoryNameMap.get(mapping.categoryName);

          // 未精确匹配时，尝试内置别名映射
          if (!category && ALIAS_TO_STANDARD_NAME[mapping.categoryName]) {
            const standardName = ALIAS_TO_STANDARD_NAME[mapping.categoryName];
            category = categoryNameMap.get(standardName);
          }

          if (category) {
            applyTo(category.id);
          } else {
            unmappedNames.push(mapping.categoryName);
          }
        }

        const items = Array.from(aggMap.entries()).map(([categoryId, agg]) =>
          isPaintCountMode
            ? {
                categoryId,
                quantity: 1,
                newPartQuantity: 0,
                overridePaintCount: Number(agg.paintCount.toFixed(2)),
              }
            : { categoryId, quantity: agg.quantity, newPartQuantity: 0 },
        );

        // 幅数汇总表（无明细部位列）：直接用「副数/幅数」列作为该工单总幅数
        let importTotalPaintCount: number | undefined;
        if (!config.items || config.items.length === 0) {
          const paintCol = config.fields.paintCount;
          if (paintCol) {
            const paintCell = ws[`${paintCol}${r + 1}`];
            if (paintCell?.v !== undefined && paintCell.v !== null && paintCell.v !== '') {
              const num = Number(paintCell.v);
              if (Number.isFinite(num)) importTotalPaintCount = num;
            }
          }
        }

        const extraRemark = unmappedNames.length > 0 ? `未识别部位：${unmappedNames.join('、')}` : '';
        const finalRemark = remark && extraRemark ? `${remark}；${extraRemark}` : remark || extraRemark;

        if (orderNo) {
          // 查重口径：orderNo + shopId + settlementMonth（同一结算月内不允许重复，跨结算月可重复）
          const existing = await this.prisma.paintWorkOrder.findFirst({
            where: { orderNo, shopId, settlementMonth: settlementMonth || null },
          });
          if (existing) {
            results.errors.push(`行${r + 1}: 工单号${orderNo}在${settlementMonth || '未结算'}已存在，跳过`);
            results.failed++;
            continue;
          }
        }

        await this.workOrderService.create({
          shopId,
          orderDate,
          settlementMonth: settlementMonth || undefined,
          orderNo: orderNo || undefined,
          plateNumber: plateNumber || undefined,
          carModel: carModel || undefined,
          remark: remark || undefined,
          items,
          importTotalPaintCount: importTotalPaintCount || undefined,
        });

        results.success++;
      } catch (err) {
        results.failed++;
        results.errors.push(`行${r + 1}: ${err.message}`);
      }
    }

    this.metricsService.recordExcelImport(shopId, results.success > 0);
    return results;
  }

  /** 解析门店部位别名映射（兼容旧版单字符串格式） */
  private async getCategoryAliasMap(shopId: string): Promise<Record<string, string[]>> {
    const shop = await this.prisma.paintShop.findUnique({
      where: { id: shopId },
      select: { categoryAliasMap: true },
    });
    if (!shop?.categoryAliasMap) return {};
    try {
      const parsed = JSON.parse(shop.categoryAliasMap);
      const normalized: Record<string, string[]> = {};
      for (const [key, value] of Object.entries(parsed)) {
        if (Array.isArray(value)) normalized[key] = value.filter((v): v is string => typeof v === 'string');
        else if (typeof value === 'string' && value) normalized[key] = [value];
      }
      return normalized;
    } catch {
      return {};
    }
  }


  // ==================== 新版 Excel 模板（v2）渲染 ====================

  /** 解析门店当前绑定的启用模板配置，无则返回 null（走旧版门店配置） */
  private parseBoundTemplate(shop: any): ExcelTemplateConfigV2 | null {
    if (!shop?.excelTemplate || shop.excelTemplate.isActive === false) return null;
    return parseTemplateConfig(shop.excelTemplate.config);
  }

  private renderTemplateText(
    tpl: string | undefined,
    ctx: { shopName: string; settlementMonth?: string; orderCount?: number },
  ): string {
    if (!tpl) return '';
    // 未指定结算月（如下载空白导入模板）时，{year}/{month} 回退到当前年月，避免出现空月份
    const now = new Date();
    const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const [year = '', monthRaw = ''] = (ctx.settlementMonth || currentMonth).split('-');
    const month = monthRaw ? String(Number(monthRaw)) : '';
    return tpl
      .replace(/\{shop\}/g, ctx.shopName || '')
      .replace(/\{settlementMonth\}/g, ctx.settlementMonth || '')
      .replace(/\{year\}/g, year)
      .replace(/\{month\}/g, month)
      .replace(/\{count\}/g, ctx.orderCount === undefined ? '' : String(ctx.orderCount));
  }

  private sanitizeSheetName(name: string): string {
    const cleaned = (name || '').replace(/[\[\]:*?/\\]/g, ' ').trim();
    return (cleaned || 'Sheet1').slice(0, 31);
  }

  /** 写入 Excel 纯日期（本地年月日 00:00 UTC 序列化，避免时区偏移导致显示少一天） */
  private toExcelLocalDate(date: Date | string): Date {
    const d = new Date(date);
    return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  }

  private formatTemplateDate(date: Date | string | null | undefined, fmt: 'yy.m.d' | 'yyyy/m/d'): string {
    if (!date) return '';
    const d = new Date(date);
    if (Number.isNaN(d.getTime())) return '';
    const y = d.getFullYear();
    const m = d.getMonth() + 1;
    const day = d.getDate();
    if (fmt === 'yy.m.d') return `${String(y).slice(2)}.${m}.${day}`;
    return `${y}/${m}/${day}`;
  }

  private matchItemToColumn(cat: { id: string; name: string }, col: ExcelTemplateColumn): boolean {
    if (col.categoryIds && col.categoryIds.length > 0) return col.categoryIds.includes(cat.id);
    if (cat.name === col.label) return true;
    const standard = ALIAS_TO_STANDARD_NAME[col.label];
    return standard ? cat.name === standard : false;
  }

  /** 旧版模板配置（无 v2 列定义）按别名映射/名称匹配列索引；未匹配返回 -1 */
  private findLegacyColumnIndex(
    cat: { id: string; name: string },
    config: ExcelTemplateConfig,
    aliasMap: Record<string, string[]>,
  ): number {
    for (let i = 0; i < config.items.length; i++) {
      if (aliasMap[config.items[i].categoryName]?.includes(cat.id)) return i;
    }
    return config.items.findIndex(m => m.categoryName === cat.name);
  }

  private readonly TEMPLATE_DEFAULT_WIDTHS: Record<string, number> = {
    seq: 5,
    date: 11,
    carModel: 10,
    plateNumber: 12,
    orderNo: 26,
    sa: 8,
    item: 8,
    partCount: 10,
    paintCount: 10,
    remark: 16,
  };

  /**
   * 读取门店系数来源：标准模板为基线，门店系数表 PaintStandard 覆盖（权威源）
   * 价格换算门店不绑定标准模板，系数直接来自 PaintStandard，因此导出系数行也必须兼容此口径
   */
  private async loadCoefficientSources(shopId: string, standardTemplateId?: string | null) {
    const [shopStandards, templateItems] = await Promise.all([
      this.prisma.paintStandard.findMany({ where: { shopId }, include: { category: true } }),
      standardTemplateId
        ? this.prisma.paintStandardTemplateItem.findMany({
            where: { templateId: standardTemplateId },
            include: { category: true },
          })
        : Promise.resolve([]),
    ]);

    const coeffByCatId = new Map<string, number>();
    const coeffByName = new Map<string, number>();
    const templateByCatId = new Map<string, { coefficient: number; newPartAddition: number }>();
    for (const t of templateItems) {
      coeffByCatId.set(t.categoryId, Number(t.coefficient));
      coeffByName.set(t.category.name, Number(t.coefficient));
      templateByCatId.set(t.categoryId, {
        coefficient: Number(t.coefficient),
        newPartAddition: Number(t.newPartAddition),
      });
    }
    for (const s of shopStandards) {
      coeffByCatId.set(s.categoryId, Number(s.coefficient));
      coeffByName.set(s.category.name, Number(s.coefficient));
      templateByCatId.set(s.categoryId, {
        coefficient: Number(s.coefficient),
        newPartAddition: Number(s.newPartAddition || 0),
      });
    }
    return { coeffByCatId, coeffByName, templateByCatId };
  }

  /**
   * 按门店绑定的 Excel 模板（v2）生成台账工作簿
   * @param templateOnly true 时只输出标题/表头/系数行（用于下载空白导入模板）
   */
  private async exportByTemplate(
    shop: any,
    tpl: ExcelTemplateConfigV2,
    settlementMonth?: string,
    templateOnly = false,
  ) {
    const layout: ExcelTemplateLayout = tpl.layout || {};
    const plainStyle = Boolean(layout.plainStyle);
    const quantityBased = Boolean(layout.quantityBased);
    const columns = tpl.columns;
    const colCount = columns.length;
    const headerRows: 1 | 2 = layout.headerRows === 1 ? 1 : 2;
    const mergeHeader = Boolean(layout.mergeHeader) && headerRows === 2;
    const hasTitle = Boolean(layout.titleTemplate && layout.titleTemplate.trim());
    const hasSubtitle = Boolean(layout.subtitle);
    const headerRowNum = 1 + (hasTitle ? 1 : 0) + (hasSubtitle ? 1 : 0);
    const coeffRowNum = headerRows === 2 ? headerRowNum + 1 : 0;
    const firstDataRow = headerRowNum + headerRows;

    const where: any = { shopId: shop.id };
    if (settlementMonth) where.settlementMonth = settlementMonth;
    const totalOrders = templateOnly ? 0 : await this.prisma.paintWorkOrder.count({ where });

    const categories = await this.prisma.paintItemCategory.findMany();
    const categoryMap = new Map(categories.map(c => [c.id, c]));
    // 导出合并统计规则（半喷等部位按比例并入主部位列；未启用价格换算/未配置时为空，行为不变）
    const mergeRuleMap = getPriceMergeRuleMap(parseShopPriceRuleConfig(shop.priceRuleConfig));
    const { coeffByCatId, coeffByName, templateByCatId } = await this.loadCoefficientSources(
      shop.id,
      shop.standardTemplateId,
    );

    const workbook = new ExcelJS.Workbook();
    workbook.creator = '喷漆幅数统计系统';
    const sheetName = this.sanitizeSheetName(
      this.renderTemplateText(layout.sheetNameTemplate || 'Sheet1', {
        shopName: shop.name,
        settlementMonth,
        orderCount: totalOrders,
      }),
    );
    const ws = workbook.addWorksheet(sheetName);

    // 标题 / 副标题
    if (hasTitle) {
      const titleRow = ws.addRow([
        this.renderTemplateText(layout.titleTemplate, {
          shopName: shop.name,
          settlementMonth,
          orderCount: totalOrders,
        }),
      ]);
      ws.mergeCells(1, 1, 1, colCount);
      titleRow.getCell(1).font = { size: 14, bold: true };
      titleRow.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' };
    }
    if (hasSubtitle) {
      const subRowNum = hasTitle ? 2 : 1;
      const subRow = ws.addRow([`总件数：${totalOrders}`, ...new Array(Math.max(0, colCount - 1)).fill('')]);
      ws.mergeCells(subRowNum, 1, subRowNum, colCount);
      subRow.getCell(1).alignment = { horizontal: 'left', vertical: 'middle' };
    }

    // 表头
    const headerRow = ws.addRow(columns.map(c => c.label));
    headerRow.eachCell((cell, colNumber) => {
      cell.font = plainStyle ? { size: 10 } : { bold: true };
      cell.alignment = plainStyle
        ? { horizontal: columns[colNumber - 1]?.key !== 'item' ? 'center' : undefined, vertical: 'middle', wrapText: true }
        : { horizontal: 'center', vertical: 'middle', wrapText: true };
    });
    if (plainStyle) ws.getRow(headerRowNum).height = 34;

    // 系数行（跟随门店绑定的标准模板）
    let coeffRowValues: any[] = [];
    if (headerRows === 2) {
      const coeffValues = columns.map(col => {
        if (col.key === 'item') {
          if (col.coeffValue !== undefined) return col.coeffValue;
          let coeff: number | undefined;
          const firstCatId = col.categoryIds?.[0];
          if (firstCatId) coeff = coeffByCatId.get(firstCatId);
          if (coeff === undefined) {
            coeff = coeffByName.get(col.label);
            if (coeff === undefined && ALIAS_TO_STANDARD_NAME[col.label]) {
              coeff = coeffByName.get(ALIAS_TO_STANDARD_NAME[col.label]);
            }
          }
          return coeff === undefined ? '' : coeff;
        }
        return col.coeffLabel || '';
      });
      coeffRowValues = coeffValues;
      const coeffRow = ws.addRow(coeffValues);
      if (plainStyle) {
        ws.getRow(coeffRowNum).height = 16.8;
        coeffRow.eachCell((cell, colNumber) => {
          cell.font = { size: 10 };
          cell.alignment = {
            horizontal: columns[colNumber - 1]?.key !== 'item' ? 'center' : undefined,
            vertical: 'middle',
            wrapText: true,
          };
        });
      }
      if (mergeHeader) {
        columns.forEach((col, idx) => {
          if (col.key !== 'item' && !col.coeffLabel) {
            ws.mergeCells(headerRowNum, idx + 1, coeffRowNum, idx + 1);
          }
        });
      }
    }

    const itemCols = columns.map((col, idx) => ({ col, idx })).filter(x => x.col.key === 'item');
    const paintCountIdx = columns.findIndex(c => c.key === 'paintCount');
    const partCountIdx = columns.findIndex(c => c.key === 'partCount');
    const remarkIdx = columns.findIndex(c => c.key === 'remark');
    const remarkUnmatched = Boolean(layout.remarkUnmatched);
    const useQuantity = quantityBased && headerRows === 2;
    const dateFmt = layout.dateFormat === 'yy.m.d' ? 'yy.m.d' : 'yyyy/m/d';

    const itemTotals: number[] = new Array(itemCols.length).fill(0);
    let grandTotal = 0;
    let partGrandTotal = 0;
    let index = 0;
    const BATCH_SIZE = 500;
    let skip = 0;
    if (!templateOnly) {
      do {
        const batch = await this.prisma.paintWorkOrder.findMany({
          where,
          include: { items: true },
          orderBy: [{ orderDate: 'asc' }, { id: 'asc' }],
          skip,
          take: BATCH_SIZE,
        });
        if (batch.length === 0) break;

        for (const order of batch) {
          const itemSums: number[] = new Array(itemCols.length).fill(0);
          let orderTotal = 0;
          let partTotal = 0;
          let unmatchedTotal = 0;
          const unmatchedItems: string[] = [];
          const modifiedItems: string[] = [];

          for (const item of order.items || []) {
            const cat = categoryMap.get(item.categoryId);
            if (!cat) continue;
            const qty = Number(item.paintCount) || 0;
            const quantity = Number(item.quantity) || 0;
            orderTotal += qty;

            // 半喷等合并统计部位：不单独成列，数量按比例并入主部位列；合计部位按折算数量累计，不进未匹配备注
            const mergeRule = mergeRuleMap.get(item.categoryId);
            const mergeTargetCat = mergeRule ? categoryMap.get(mergeRule.mergeToCategoryId) : undefined;
            if (mergeRule && mergeTargetCat) {
              const mergedValue = useQuantity ? quantity * mergeRule.mergeRatio : qty;
              let targetMatched = false;
              itemCols.forEach((x, i) => {
                if (this.matchItemToColumn(mergeTargetCat, x.col)) {
                  itemSums[i] += mergedValue;
                  targetMatched = true;
                }
              });
              if (targetMatched) {
                partTotal += quantity * mergeRule.mergeRatio;
                continue;
              }
            }

            partTotal += quantity;

            if (remarkUnmatched) {
              const tplItem = templateByCatId.get(item.categoryId);
              if (tplItem) {
                const newPartQty = Number(item.newPartQuantity) || 0;
                const oldPartQty = quantity - newPartQty;
                let standard =
                  tplItem.coefficient * oldPartQty + (tplItem.coefficient + tplItem.newPartAddition) * newPartQty;
                if (item.specialPaintMultiplier) standard *= Number(item.specialPaintMultiplier);
                if (Math.abs(qty - standard) > 0.01) {
                  modifiedItems.push(`${cat.name} ${standard.toFixed(1)}→${qty.toFixed(1)}幅`);
                }
              }
            }

            let matchedAny = false;
            itemCols.forEach((x, i) => {
              if (this.matchItemToColumn(cat, x.col)) {
                itemSums[i] += useQuantity ? quantity : qty;
                matchedAny = true;
              }
            });
            if (!matchedAny) {
              unmatchedTotal += qty;
              if (remarkUnmatched) unmatchedItems.push(`${cat.name}${qty.toFixed(1)}幅`);
            }
          }

          const rowValues: any[] = columns.map(col => {
            switch (col.key) {
              case 'seq':
                return index + 1;
              case 'date':
                return dateFmt === 'yyyy/m/d' && order.orderDate
                  ? this.toExcelLocalDate(order.orderDate)
                  : this.formatTemplateDate(order.orderDate, dateFmt);
              case 'carModel':
                return order.carModel || '';
              case 'plateNumber':
                return order.plateNumber || '';
              case 'orderNo':
                return order.orderNo || '';
              case 'sa':
                return '';
              case 'partCount':
                return !useQuantity && partTotal > 0 ? partTotal : '';
              case 'remark':
                return remarkUnmatched
                  ? unmatchedTotal > 0
                    ? Number(unmatchedTotal.toFixed(2))
                    : ''
                  : order.remark || '';
              default:
                return '';
            }
          });

          itemCols.forEach((x, i) => {
            rowValues[x.idx] = itemSums[i] > 0 ? Number(itemSums[i].toFixed(2)) : '';
            itemTotals[i] += itemSums[i];
          });

          if (useQuantity && itemCols.length > 0) {
            const rowNum = firstDataRow + index;
            const contiguous = itemCols.every((x, i) => i === 0 || x.idx === itemCols[i - 1].idx + 1);
            const rangeRef = contiguous
              ? `${ws.getColumn(itemCols[0].idx + 1).letter}${rowNum}:${ws.getColumn(itemCols[itemCols.length - 1].idx + 1).letter}${rowNum}`
              : '';
            const coeffRangeRef = contiguous
              ? `${ws.getColumn(itemCols[0].idx + 1).letter}$${coeffRowNum}:${ws.getColumn(itemCols[itemCols.length - 1].idx + 1).letter}$${coeffRowNum}`
              : '';
            const partSum = itemSums.reduce((a, v) => a + v, 0);
            const weightedSum = itemSums.reduce(
              (a, v, i) => a + v * Number(coeffRowValues[itemCols[i].idx] || 0),
              0,
            );
            if (partCountIdx >= 0) {
              rowValues[partCountIdx] = rangeRef
                ? { formula: `SUM(${rangeRef})`, result: Number(partSum.toFixed(2)) }
                : Number(partSum.toFixed(2));
            }
            if (paintCountIdx >= 0) {
              rowValues[paintCountIdx] = rangeRef
                ? { formula: `SUMPRODUCT(${rangeRef},${coeffRangeRef})`, result: Number(weightedSum.toFixed(2)) }
                : Number(weightedSum.toFixed(2));
            }
          } else if (paintCountIdx >= 0) {
            const rowNum = firstDataRow + index;
            if (itemCols.length > 0) {
              const refs: string[] = [];
              const contiguous = itemCols.every((x, i) => i === 0 || x.idx === itemCols[i - 1].idx + 1);
              if (contiguous) {
                const startLetter = ws.getColumn(itemCols[0].idx + 1).letter;
                const endLetter = ws.getColumn(itemCols[itemCols.length - 1].idx + 1).letter;
                refs.push(`${startLetter}${rowNum}:${endLetter}${rowNum}`);
              } else {
                itemCols.forEach(x => refs.push(`${ws.getColumn(x.idx + 1).letter}${rowNum}`));
              }
              const coveredByRemark = remarkUnmatched && remarkIdx >= 0;
              if (coveredByRemark) {
                refs.push(`${ws.getColumn(remarkIdx + 1).letter}${rowNum}`);
              }
              // 未匹配部位没有可落列时，用常量补足，保证公式重算结果与缓存值一致
              let formula = `SUM(${refs.join(',')})`;
              if (!coveredByRemark && unmatchedTotal > 0) {
                formula += `+${Number(unmatchedTotal.toFixed(2))}`;
              }
              rowValues[paintCountIdx] = { formula, result: orderTotal };
            } else {
              rowValues[paintCountIdx] = Number(orderTotal.toFixed(2));
            }
          }
          grandTotal += orderTotal;
          partGrandTotal += partTotal;

          const row = ws.addRow(rowValues);
          if (!plainStyle) row.alignment = { vertical: 'middle' };
          if (plainStyle) {
            row.height = 16.8;
            row.eachCell(cell => {
              cell.font = { size: 10 };
            });
          }

          if (remarkIdx >= 0 && remarkUnmatched) {
            const noteParts = [...unmatchedItems, ...modifiedItems];
            if (order.remark) noteParts.push(`备注：${order.remark}`);
            if (noteParts.length > 0) row.getCell(remarkIdx + 1).note = noteParts.join('；');
          }
          index++;
        }
        skip += batch.length;
        batch.length = 0;
      } while (index < totalOrders);
    }

    // 合计行
    if (layout.totalRow && !templateOnly && totalOrders > 0) {
      const totalRowValues: any[] = new Array(colCount).fill('');
      totalRowValues[0] = layout.totalLabel || '合计';
      const lastDataRow = firstDataRow + totalOrders - 1;
      const buildSum = (colIdx: number, result: number) => {
        const letter = ws.getColumn(colIdx + 1).letter;
        return { formula: `SUM(${letter}${firstDataRow}:${letter}${lastDataRow})`, result: Number(result.toFixed(2)) };
      };
      itemCols.forEach((x, i) => {
        totalRowValues[x.idx] = buildSum(x.idx, itemTotals[i]);
      });
      if (partCountIdx >= 0) totalRowValues[partCountIdx] = buildSum(partCountIdx, partGrandTotal);
      if (paintCountIdx >= 0) totalRowValues[paintCountIdx] = buildSum(paintCountIdx, grandTotal);
      if (remarkIdx >= 0 && remarkUnmatched) {
        const remarkTotal = grandTotal - itemTotals.reduce((a, b) => a + b, 0);
        totalRowValues[remarkIdx] = buildSum(remarkIdx, remarkTotal);
      }
      const totalRow = ws.addRow(totalRowValues);
      totalRow.alignment = { vertical: 'middle' };
      totalRow.eachCell(cell => {
        cell.font = plainStyle ? { size: 10 } : { bold: true };
      });
    }

    // 列宽 / 数字格式
    columns.forEach((col, idx) => {
      const column = ws.getColumn(idx + 1);
      column.width = col.width || this.TEMPLATE_DEFAULT_WIDTHS[col.key] || 10;
      if (plainStyle) {
        if (col.key === 'date' && dateFmt === 'yyyy/m/d') column.numFmt = 'yyyy/m/d;@';
      } else if (col.key === 'item' || col.key === 'paintCount' || (col.key === 'remark' && remarkUnmatched)) {
        column.numFmt = '0.0';
      } else if (col.key === 'partCount') {
        column.numFmt = '0.##';
      } else if (col.key === 'date' && dateFmt === 'yyyy/m/d') {
        column.numFmt = 'yyyy/m/d;@';
      }
    });

    // 边框
    for (let r = 1; r <= ws.rowCount; r++) {
      for (let c = 1; c <= colCount; c++) {
        ws.getCell(r, c).border = {
          top: { style: 'thin', color: { argb: 'FF000000' } },
          bottom: { style: 'thin', color: { argb: 'FF000000' } },
          left: { style: 'thin', color: { argb: 'FF000000' } },
          right: { style: 'thin', color: { argb: 'FF000000' } },
        };
      }
    }

    const buffer = await workbook.xlsx.writeBuffer();
    return buffer as unknown as Buffer;
  }

  /** 把 v2 模板配置映射为旧版导入解析结构（复用旧版逐行解析逻辑） */
  private templateToLegacyConfig(config: ExcelTemplateConfigV2) {
    const layout = config.layout || {};
    const hasTitle = Boolean(layout.titleTemplate && layout.titleTemplate.trim());
    const hasSubtitle = Boolean(layout.subtitle);
    const headerRows = layout.headerRows === 1 ? 1 : 2;
    const dataStartRow = (hasTitle ? 1 : 0) + (hasSubtitle ? 1 : 0) + headerRows;
    const fields: ExcelTemplateConfig['fields'] = {
      date: '',
      carModel: '',
      plateNumber: '',
      orderNo: '',
      paintCount: '',
      remark: '',
    };
    const items: { col: string; categoryName: string }[] = [];
    const aliasMap: Record<string, string[]> = {};

    config.columns.forEach((col, idx) => {
      const letter = XLSX.utils.encode_col(idx);
      switch (col.key) {
        case 'date':
          if (!fields.date) fields.date = letter;
          break;
        case 'carModel':
          if (!fields.carModel) fields.carModel = letter;
          break;
        case 'plateNumber':
          if (!fields.plateNumber) fields.plateNumber = letter;
          break;
        case 'orderNo':
          if (!fields.orderNo) fields.orderNo = letter;
          break;
        case 'paintCount':
          if (!fields.paintCount) fields.paintCount = letter;
          break;
        case 'remark':
          if (!fields.remark) fields.remark = letter;
          break;
        case 'item':
          items.push({ col: letter, categoryName: col.label });
          if (col.categoryIds && col.categoryIds.length > 0) aliasMap[col.label] = col.categoryIds;
          break;
        default:
          break;
      }
    });

    const legacy: ExcelTemplateConfig = {
      dataStartRow,
      headerRow: dataStartRow - headerRows,
      coefficientRow: headerRows === 2 ? dataStartRow - 1 : undefined,
      fields,
      items,
      summaryMode: items.length === 0,
    };
    return { config: legacy, aliasMap };
  }

  /**
   * 导出Excel台账（按门店专属模板格式）
   * @param mode detail=明细（含各部位列），summary=汇总（只含总幅数）
   */
  async exportExcel(shopId: string, settlementMonth?: string, mode: 'detail' | 'summary' = 'detail') {
    const isSummary = mode === 'summary';
    const shop = await this.prisma.paintShop.findUnique({ where: { id: shopId }, include: { excelTemplate: true } });
    if (!shop) throw new BadRequestException('门店不存在');

    // 明细台账：门店绑定启用模板时按模板版式导出
    if (!isSummary) {
      const boundConfig = this.parseBoundTemplate(shop);
      if (boundConfig) {
        return this.exportByTemplate(shop, boundConfig, settlementMonth);
      }
    }

    const config = await this.getTemplateConfig(shopId);
    const aliasMap = await this.getCategoryAliasMap(shopId);
    const categories = await this.prisma.paintItemCategory.findMany();
    const categoryMap = new Map(categories.map(c => [c.id, c]));
    // 导出合并统计规则（半喷等部位按比例并入主部位列；未启用价格换算/未配置时为空，行为不变）
    const mergeRuleMap = getPriceMergeRuleMap(parseShopPriceRuleConfig(shop.priceRuleConfig));

    const where: any = { shopId };
    if (settlementMonth) where.settlementMonth = settlementMonth;

    // 预估总条数：用于合计行公式与副标题，避免一次性把全部工单及 items 载入内存导致 OOM
    const totalOrders = await this.prisma.paintWorkOrder.count({ where });

    const workbook = new ExcelJS.Workbook();
    workbook.creator = '喷漆幅数统计系统';
    const ws = workbook.addWorksheet('Sheet1');

    // 表头
    const headers = ['序号', '日期', '车型', '车牌', '工单号', isSummary ? '总幅数' : '副数'];
    const itemHeaders = isSummary ? [] : config.items.map(m => m.categoryName);
    const allHeaders = [...headers, ...itemHeaders, '备注'];
    const totalColCount = allHeaders.length;
    const remarkColNumber = totalColCount; // ExcelJS 列号从 1 开始

    // 系数行（标准模板为基线 + 门店系数表覆盖；兼容价格换算门店与名称别名）
    const coeffRowValues = ['', '', '', '', '', ''];
    const { coeffByCatId, coeffByName, templateByCatId } = await this.loadCoefficientSources(
      shop.id,
      shop.standardTemplateId,
    );
    if (!isSummary) {
      for (const mapping of config.items) {
        const mappedCatIds = aliasMap[mapping.categoryName];
        const mappedCatId = Array.isArray(mappedCatIds) && mappedCatIds.length > 0 ? mappedCatIds[0] : undefined;
        let coeff = mappedCatId ? coeffByCatId.get(mappedCatId) : undefined;
        if (coeff === undefined) {
          const mappedCat = mappedCatId ? categoryMap.get(mappedCatId) : null;
          coeff = mappedCat ? coeffByName.get(mappedCat.name) : undefined;
        }
        if (coeff === undefined) {
          const stdName = ALIAS_TO_STANDARD_NAME[mapping.categoryName];
          coeff = coeffByName.get(stdName || mapping.categoryName);
        }
        coeffRowValues.push(coeff === undefined ? '' : coeff.toString());
      }
    }
    coeffRowValues.push('其他/说明');

    // 标题行
    const titleText = isSummary ? `${shop.name}·喷漆车辆汇总台账` : `${shop.name}·喷漆维修车辆台账`;
    const titleRow = ws.addRow([titleText]);
    ws.mergeCells(1, 1, 1, totalColCount);
    titleRow.getCell(1).font = { size: 14, bold: true };
    titleRow.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' };

    // 副标题行（未匹配部位的明细已写入每行单元格批注，这里仅显示总数）
    const subTitleText = `总件数：${totalOrders}`;
    const subTitleRow = ws.addRow([subTitleText, ...new Array(totalColCount - 1).fill('')]);
    ws.mergeCells(2, 1, 2, totalColCount);
    subTitleRow.getCell(1).alignment = { horizontal: 'left', vertical: 'middle' };

    // 表头行
    const headerRow = ws.addRow(allHeaders);
    headerRow.eachCell(cell => {
      cell.font = { bold: true };
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
    });

    // 系数行（汇总模式下不显示）
    if (!isSummary) {
      ws.addRow(coeffRowValues);
    }

    // 数据行起始/结束行号（ExcelJS 1-based）
    const firstDataRow = isSummary ? 4 : 5;
    const lastDataRow = firstDataRow + totalOrders - 1;

    let index = 0;
    // 公式缓存值累计器：写公式时必须同时写 result（缓存值），
    // 否则微信预览等不重算公式的查看器会把这些单元格显示为空白
    let grandFormulaTotal = 0;
    const itemTotals: number[] = new Array(config.items.length).fill(0);
    // 分批游标拉取工单，逐行写出：避免一次性把所有工单及 items 载入内存导致 OOM。
    // 每批仅保留 BATCH_SIZE 条工单在内存，写出后即释放。
    const BATCH_SIZE = 500;
    let skip = 0;
    do {
      const batch = await this.prisma.paintWorkOrder.findMany({
        where,
        include: { items: true },
        // 导出按工单日期（orderDate）升序排列，日期相同按 id 稳定排序
        orderBy: [{ orderDate: 'asc' }, { id: 'asc' }],
        skip,
        take: BATCH_SIZE,
      });
      if (batch.length === 0) break;

      for (const order of batch) {
        const itemValues: (string | number)[] = new Array(config.items.length).fill('');
        const unmatchedItems: string[] = [];
        const modifiedItems: string[] = [];
        let orderTotal = 0;
        let unmatchedTotal = 0;

        for (const item of order.items) {
          const cat = categoryMap.get(item.categoryId);
          if (!cat) continue;

          const qty = Number(item.paintCount);
          orderTotal += qty;

          // 半喷等合并统计部位：明细导出并入主部位列（列值为幅数），不参与手改检测与未匹配备注
          const mergeRule = mergeRuleMap.get(item.categoryId);
          const mergeTargetCat = mergeRule ? categoryMap.get(mergeRule.mergeToCategoryId) : undefined;
          if (mergeTargetCat && !isSummary) {
            const targetColIndex = this.findLegacyColumnIndex(mergeTargetCat, config, aliasMap);
            if (targetColIndex >= 0) {
              const prevQty = Number(itemValues[targetColIndex]) || 0;
              itemValues[targetColIndex] = prevQty + qty;
              continue;
            }
          }

          // 检测手动修改过幅数的部位：用标准模板公式反推应得幅数，与实存 paintCount 比对
          const tpl = templateByCatId.get(item.categoryId);
          if (tpl) {
            const quantity = Number(item.quantity) || 1;
            const newPartQty = Number(item.newPartQuantity) || 0;
            const oldPartQty = quantity - newPartQty;
            let standard = tpl.coefficient * oldPartQty + (tpl.coefficient + tpl.newPartAddition) * newPartQty;
            if (item.specialPaintMultiplier) standard *= Number(item.specialPaintMultiplier);
            if (Math.abs(qty - standard) > 0.01) {
              modifiedItems.push(`${cat.name} ${standard.toFixed(1)}→${qty.toFixed(1)}幅`);
            }
          }

          // 汇总模式不需要填部位列
          if (isSummary) continue;

          // 优先按门店别名映射匹配模板列，未命中时按名称精确匹配
          const colIndex = this.findLegacyColumnIndex(cat, config, aliasMap);

          if (colIndex >= 0) {
            // 同一合并列可能对应多个工单项（如下裙/包角/尾翼），须累加而非覆盖
            const prevQty = Number(itemValues[colIndex]) || 0;
            itemValues[colIndex] = prevQty + qty;
          } else {
            unmatchedItems.push(`${cat.name}${qty.toFixed(1)}幅`);
            unmatchedTotal += qty;
          }
        }

        const remark = unmatchedTotal > 0 ? unmatchedTotal : '';

        const rowValues = [
          index + 1,
          order.orderDate ? this.formatDate(order.orderDate) : '',
          order.carModel || '',
          order.plateNumber || '',
          order.orderNo || '',
          isSummary ? orderTotal : '',
          ...itemValues,
          remark,
        ];

        // 副数公式缓存值 = 工单总幅数。orderTotal 已包含未匹配部位幅数（AG 备注列写入的正是这部分），
        // 公式 SUM(部位列..备注列) 重算结果与之一致；此前再叠加 unmatchedTotal 导致备注幅数被重复计算
        // （微信等不重算公式的查看器显示的缓存合计比实际多出备注幅数）。
        const rowFormulaValue = orderTotal;
        grandFormulaTotal += rowFormulaValue;
        for (let i = 0; i < config.items.length; i++) {
          itemTotals[i] += Number(itemValues[i]) || 0;
        }

        const row = ws.addRow(rowValues);
        row.alignment = { vertical: 'middle' };

        if (!isSummary) {
          // 每个工单幅数合计使用 SUM 公式（横向汇总部位列到备注列），result 为缓存值供不重算公式的查看器显示
          const firstItemCol = ws.getColumn(7).letter;
          const remarkCol = ws.getColumn(remarkColNumber).letter;
          const currentRow = firstDataRow + index;
          row.getCell(6).value = {
            formula: `SUM(${firstItemCol}${currentRow}:${remarkCol}${currentRow})`,
            result: rowFormulaValue,
          };
        }

        // 备注列批注：未匹配项目明细 + 手动修改过的部位 + 原始备注
        const noteParts = [...unmatchedItems, ...modifiedItems];
        if (order.remark) {
          noteParts.push(`备注：${order.remark}`);
        }
        if (noteParts.length > 0) {
          row.getCell(remarkColNumber).note = noteParts.join('；');
        }

        index++;
      }

      skip += batch.length;
      batch.length = 0; // 释放批次引用，便于 GC
    } while (index < totalOrders);

    // 合计行
    const totalRow = ws.addRow(['合计', '', '', '', '', '', ...new Array(itemHeaders.length).fill(''), '']);
    totalRow.alignment = { vertical: 'middle' };
    totalRow.eachCell(cell => {
      cell.font = { bold: true };
    });

    // 总幅数合计：纵向汇总每个工单的总幅数（result 为缓存值，微信预览可直接显示）
    const totalCol = ws.getColumn(6).letter;
    totalRow.getCell(6).value = {
      formula: `SUM(${totalCol}${firstDataRow}:${totalCol}${lastDataRow})`,
      result: grandFormulaTotal,
    };

    // 各部位列合计（明细模式）
    if (!isSummary) {
      for (let i = 0; i < config.items.length; i++) {
        const itemCol = ws.getColumn(7 + i).letter;
        totalRow.getCell(7 + i).value = {
          formula: `SUM(${itemCol}${firstDataRow}:${itemCol}${lastDataRow})`,
          result: itemTotals[i] ?? 0,
        };
      }
    }

    // 备注列合计（未匹配部位总幅数，明细模式）
    if (!isSummary) {
      const remarkCol = ws.getColumn(remarkColNumber).letter;
      // 未匹配幅数合计 = 总幅数合计 - 各部位列合计
      const remarkTotal = grandFormulaTotal - itemTotals.reduce((a, b) => a + b, 0);
      totalRow.getCell(remarkColNumber).value = {
        formula: `SUM(${remarkCol}${firstDataRow}:${remarkCol}${lastDataRow})`,
        result: remarkTotal,
      };
    }

    // 列宽
    ws.getColumn(1).width = 5;
    ws.getColumn(2).width = 10;
    ws.getColumn(3).width = 8;
    ws.getColumn(4).width = 12;
    ws.getColumn(5).width = 28;
    ws.getColumn(6).width = 10;
    ws.getColumn(6).numFmt = '0.0';
    for (let i = 0; i < itemHeaders.length; i++) {
      ws.getColumn(7 + i).width = 8;
      ws.getColumn(7 + i).numFmt = '0.0';
    }
    ws.getColumn(remarkColNumber).width = 15;
    ws.getColumn(remarkColNumber).numFmt = '0.0';

    // 表格区域加边框线
    for (let r = 1; r <= ws.rowCount; r++) {
      for (let c = 1; c <= totalColCount; c++) {
        ws.getCell(r, c).border = {
          top: { style: 'thin', color: { argb: 'FF000000' } },
          bottom: { style: 'thin', color: { argb: 'FF000000' } },
          left: { style: 'thin', color: { argb: 'FF000000' } },
          right: { style: 'thin', color: { argb: 'FF000000' } },
        };
      }
    }

    const buffer = await workbook.xlsx.writeBuffer();
    return buffer as unknown as Buffer;
  }

  /**
   * 下载导入模板（按门店专属配置）
   */
  async downloadTemplate(shopId: string) {
    const shop = await this.prisma.paintShop.findUnique({ where: { id: shopId }, include: { excelTemplate: true } });
    if (!shop) throw new BadRequestException('门店不存在');

    const boundConfig = this.parseBoundTemplate(shop);
    if (boundConfig) {
      return this.exportByTemplate(shop, boundConfig, undefined, true);
    }

    const config = await this.getTemplateConfig(shopId);
    const wb = XLSX.utils.book_new();
    const headers = ['序号', '日期', '车型', '车牌', '工单号', '副数'];
    const itemHeaders = config.items.map(m => m.categoryName);
    const allHeaders = [...headers, ...itemHeaders, '备注'];

    const coeffRow = ['', '', '', '', '', ''];
    const { coeffByCatId, coeffByName } = await this.loadCoefficientSources(shop.id, shop.standardTemplateId);
    const aliasMap = await this.getCategoryAliasMap(shopId);
    for (const mapping of config.items) {
      const mappedCatIds = aliasMap[mapping.categoryName];
      const mappedCatId = Array.isArray(mappedCatIds) && mappedCatIds.length > 0 ? mappedCatIds[0] : undefined;
      let coeff = mappedCatId ? coeffByCatId.get(mappedCatId) : undefined;
      if (coeff === undefined) {
        const stdName = ALIAS_TO_STANDARD_NAME[mapping.categoryName];
        coeff = coeffByName.get(stdName || mapping.categoryName);
      }
      coeffRow.push(coeff === undefined ? '' : coeff.toString());
    }
    coeffRow.push('其他/说明');

    const titleRow = [`${shop.name}·喷漆维修车辆台账（导入模板）`];
    const wsData = [titleRow, allHeaders, coeffRow];
    const ws = XLSX.utils.aoa_to_sheet(wsData);

    ws['!cols'] = [
      { wch: 5 }, { wch: 10 }, { wch: 8 }, { wch: 12 }, { wch: 28 }, { wch: 6 },
      ...new Array(config.items.length).fill(null).map(() => ({ wch: 8 })),
      { wch: 15 },
    ];
    ws['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: allHeaders.length - 1 } }];

    XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  }

  private formatDate(date: Date): string {
    if (!date) return '';
    const d = new Date(date);
    return `${String(d.getFullYear()).slice(2)}.${d.getMonth() + 1}.${d.getDate()}`;
  }
}
