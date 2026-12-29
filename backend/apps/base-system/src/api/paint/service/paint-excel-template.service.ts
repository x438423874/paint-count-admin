import { Injectable, BadRequestException } from '@nestjs/common';
import * as XLSX from 'xlsx';

import { PrismaService } from '@lib/shared/prisma/prisma.service';

import { ALIAS_TO_STANDARD_NAME } from './excel-category-aliases';
import {
  EXCEL_COLUMN_KEYS,
  type ExcelColumnKey,
  type ExcelTemplateColumn,
  type ExcelTemplateConfigV2,
  type ExcelTemplateLayout,
  normalizeTemplateConfig,
  parseTemplateConfig,
} from './excel-template.types';
import type { ExcelTemplateConfig } from './work-order-excel.service';

export interface ExcelTemplateDetectResult {
  config: ExcelTemplateConfigV2;
  meta: {
    sheetName: string;
    headerRow: number;
    headerRows: 1 | 2;
    mergeHeader: boolean;
    mergeCount: number;
    totalRow: boolean;
    dataStartRow: number;
  };
}

export interface SaveExcelTemplateDto {
  name: string;
  description?: string;
  config: unknown;
  sourceType?: string;
  sampleName?: string;
  isActive?: boolean;
}

/** 表头文案 → 基础列类型（非部位列） */
export function matchBasicColumnKey(label: string): ExcelColumnKey | null {
  const v = String(label ?? '').trim();
  if (!v) return null;
  const n = v.toLowerCase().replace(/\s+/g, '');
  if (v === '序号' || n === 'no' || n === 'no.') return 'seq';
  if (n === 'sa' || v.includes('服务顾问')) return 'sa';
  if (v.includes('合计部位') || v.includes('部位合计') || v.includes('部位数') || v.includes('总部位')) return 'partCount';
  if (
    v.includes('合计幅数') ||
    v.includes('合计副数') ||
    v.includes('总幅数') ||
    v.includes('总副数') ||
    v.includes('总幅') ||
    v.includes('总副')
  ) {
    return 'paintCount';
  }
  if (v.includes('幅数') || v.includes('副数')) return 'paintCount';
  if (v.includes('日期') || v.includes('进场') || v.includes('接车')) return 'date';
  if (v.includes('车型') || v.includes('车系')) return 'carModel';
  if (v.includes('车牌') || v.includes('牌照') || v.includes('车号')) return 'plateNumber';
  if (v.includes('工单') || v.includes('单号') || v.includes('维修单')) return 'orderNo';
  if (v.includes('备注') || v.includes('说明')) return 'remark';
  return null;
}

@Injectable()
export class PaintExcelTemplateService {
  constructor(private prisma: PrismaService) {}

  // ==================== 模板 CRUD ====================

  async list(keyword?: string) {
    await this.migrateLegacyShopConfigs();
    const where: any = {};
    const kw = (keyword || '').trim();
    if (kw) {
      where.OR = [{ name: { contains: kw } }, { description: { contains: kw } }];
    }
    const rows = await this.prisma.paintExcelTemplate.findMany({
      where,
      orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }],
      include: { shops: { select: { id: true, name: true, code: true } } },
    });
    return rows.map(row => this.decorate(row));
  }

  async detail(id: string) {
    const row = await this.prisma.paintExcelTemplate.findUnique({
      where: { id },
      include: { shops: { select: { id: true, name: true, code: true } } },
    });
    if (!row) throw new BadRequestException('模板不存在');
    return this.decorate(row);
  }

  async create(dto: SaveExcelTemplateDto) {
    const name = String(dto?.name ?? '').trim();
    if (!name) throw new BadRequestException('请填写模板名称');
    if (name.length > 100) throw new BadRequestException('模板名称不能超过 100 字');
    const { config, error } = normalizeTemplateConfig(dto.config);
    if (error || !config) throw new BadRequestException(error || '模板配置不合法');

    const created = await this.prisma.paintExcelTemplate.create({
      data: {
        name,
        description: dto.description?.trim() || null,
        config: JSON.stringify(config),
        sourceType: dto.sourceType === 'sample' ? 'sample' : 'config',
        sampleName: dto.sampleName?.trim() || null,
        isActive: dto.isActive !== false,
      },
    });
    return this.detail(created.id);
  }

  async update(id: string, dto: Partial<SaveExcelTemplateDto>) {
    const existing = await this.prisma.paintExcelTemplate.findUnique({ where: { id } });
    if (!existing) throw new BadRequestException('模板不存在');

    const data: any = {};
    if (dto.name !== undefined) {
      const name = String(dto.name).trim();
      if (!name) throw new BadRequestException('请填写模板名称');
      if (name.length > 100) throw new BadRequestException('模板名称不能超过 100 字');
      data.name = name;
    }
    if (dto.description !== undefined) data.description = dto.description?.trim() || null;
    if (dto.isActive !== undefined) data.isActive = Boolean(dto.isActive);
    if (dto.sourceType !== undefined) data.sourceType = dto.sourceType === 'sample' ? 'sample' : 'config';
    if (dto.sampleName !== undefined) data.sampleName = dto.sampleName?.trim() || null;
    if (dto.config !== undefined) {
      const { config, error } = normalizeTemplateConfig(dto.config);
      if (error || !config) throw new BadRequestException(error || '模板配置不合法');
      data.config = JSON.stringify(config);
    }

    await this.prisma.paintExcelTemplate.update({ where: { id }, data });
    return this.detail(id);
  }

  async remove(id: string) {
    const existing = await this.prisma.paintExcelTemplate.findUnique({ where: { id } });
    if (!existing) throw new BadRequestException('模板不存在');
    await this.prisma.paintExcelTemplate.delete({ where: { id } });
    return { id };
  }

  /** 绑定门店：所选门店的默认模板设为该模板；原先绑定该模板但本次取消选择的门店解绑 */
  async bindShops(id: string, shopIds: string[]) {
    const existing = await this.prisma.paintExcelTemplate.findUnique({ where: { id } });
    if (!existing) throw new BadRequestException('模板不存在');

    const ids = Array.from(new Set((shopIds || []).filter((s): s is string => typeof s === 'string' && !!s)));
    if (ids.length > 0) {
      const found = await this.prisma.paintShop.findMany({ where: { id: { in: ids } }, select: { id: true } });
      if (found.length !== ids.length) throw new BadRequestException('部分门店不存在，请刷新后重试');
    }

    const ops: any[] = [];
    if (ids.length === 0) {
      ops.push(
        this.prisma.paintShop.updateMany({
          where: { excelTemplateId: id },
          data: { excelTemplateId: null },
        }),
      );
    } else {
      ops.push(
        this.prisma.paintShop.updateMany({
          where: { excelTemplateId: id, id: { notIn: ids } },
          data: { excelTemplateId: null },
        }),
      );
      ops.push(
        this.prisma.paintShop.updateMany({
          where: { id: { in: ids } },
          data: { excelTemplateId: id },
        }),
      );
    }
    await this.prisma.$transaction(ops);
    return this.detail(id);
  }

  /** 门店维度设置默认模板：templateId 为 null 表示解绑（回退旧版门店 Excel 配置） */
  async setShopTemplate(shopId: string, templateId: string | null) {
    const shop = await this.prisma.paintShop.findUnique({ where: { id: shopId }, select: { id: true } });
    if (!shop) throw new BadRequestException('门店不存在');
    if (templateId) {
      const tpl = await this.prisma.paintExcelTemplate.findUnique({ where: { id: templateId }, select: { id: true } });
      if (!tpl) throw new BadRequestException('模板不存在');
    }
    await this.prisma.paintShop.update({
      where: { id: shopId },
      data: { excelTemplateId: templateId || null },
    });
    return { shopId, excelTemplateId: templateId || null };
  }

  // ==================== 样表自动识别 ====================

  async detectFromSample(buffer: Buffer): Promise<ExcelTemplateDetectResult> {
    if (!buffer?.length) throw new BadRequestException('请选择 Excel 文件');
    let workbook: XLSX.WorkBook;
    try {
      // cellStyles/cellNF 用于读取列宽（!cols）与单元格数字格式（日期格式探测）
      workbook = XLSX.read(buffer, { type: 'buffer', cellStyles: true, cellNF: true });
    } catch {
      throw new BadRequestException('Excel 文件解析失败，请确认是有效的 .xlsx/.xls 文件');
    }
    const sheetName = workbook.SheetNames[0];
    const ws = workbook.Sheets[sheetName];
    if (!ws) throw new BadRequestException('Excel 中没有可读取的工作表');
    const range = XLSX.utils.decode_range(ws['!ref'] || 'A1');
    const cellAt = (r: number, c: number) => ws[XLSX.utils.encode_cell({ r, c })];
    const textAt = (r: number, c: number) => {
      const v = cellAt(r, c)?.v;
      return v === undefined || v === null ? '' : String(v).trim();
    };

    const categories = await this.prisma.paintItemCategory.findMany();
    const categoryByName = new Map(categories.map(c => [c.name, c]));
    const resolveCategoryId = (label: string): string | null => {
      if (categoryByName.has(label)) return categoryByName.get(label)!.id;
      const standard = ALIAS_TO_STANDARD_NAME[label];
      if (standard && categoryByName.has(standard)) return categoryByName.get(standard)!.id;
      return null;
    };

    // 1) 扫描表头行：基础字段 + 部位列名匹配得分最高的一行
    const maxScanRow = Math.min(range.e.r, range.s.r + 12);
    let headerRow = -1;
    let bestScore = 0;
    for (let r = range.s.r; r <= maxScanRow; r++) {
      let score = 0;
      for (let c = range.s.c; c <= range.e.c; c++) {
        const label = textAt(r, c);
        if (!label) continue;
        if (matchBasicColumnKey(label)) score += 1;
        else if (resolveCategoryId(label)) score += 2;
      }
      if (score > bestScore) {
        bestScore = score;
        headerRow = r;
      }
    }
    if (headerRow < 0 || bestScore < 2) {
      throw new BadRequestException('无法识别表头：请确认表格首行附近包含 日期/车牌/工单号 或部位名称等列');
    }

    // 2) 表头行之后是否还有系数行（首列空 + 存在数值单元格）
    const nextRow = headerRow + 1;
    let headerRows: 1 | 2 = 1;
    if (nextRow <= range.e.r) {
      const firstVal = cellAt(nextRow, range.s.c)?.v;
      let numericCount = 0;
      for (let c = range.s.c; c <= range.e.c; c++) {
        if (typeof cellAt(nextRow, c)?.v === 'number') numericCount++;
      }
      if ((firstVal === undefined || firstVal === null || firstVal === '') && numericCount >= 1) {
        headerRows = 2;
      }
    }

    // 3) 列定义
    const colWidths: any[] = (ws as any)['!cols'] || [];
    const columns: ExcelTemplateColumn[] = [];
    for (let c = range.s.c; c <= range.e.c; c++) {
      const label = textAt(headerRow, c);
      if (!label) continue;
      const key = matchBasicColumnKey(label) ?? 'item';
      const col: ExcelTemplateColumn = { key, label };
      if (key === 'item') {
        const catId = resolveCategoryId(label);
        col.categoryIds = catId ? [catId] : [];
      }
      const wch = Number(colWidths[c]?.wch ?? (colWidths[c]?.wpx ? colWidths[c].wpx / 7 : 0));
      if (wch > 0) col.width = Math.min(60, Math.max(3, Math.round(wch)));
      columns.push(col);
    }
    if (columns.length === 0) throw new BadRequestException('未能识别到有效列，请检查表格内容');

    // 4) 合并单元格：表头与系数行纵向合并
    const merges: XLSX.Range[] = ws['!merges'] || [];
    const mergeHeader =
      headerRows === 2 &&
      merges.some(m => m.s.r === headerRow && m.e.r >= headerRow + 1 && m.s.c === m.e.c);

    // 5) 标题 / 副标题
    let titleTemplate: string | undefined;
    let subtitle = false;
    if (headerRow > range.s.r) {
      const firstRowText = textAt(range.s.r, range.s.c);
      if (firstRowText) titleTemplate = firstRowText;
      for (let r = range.s.r + 1; r < headerRow; r++) {
        for (let c = range.s.c; c <= range.e.c; c++) {
          if (/总件数|总单数|件数[:：]/.test(textAt(r, c))) subtitle = true;
        }
      }
    }

    // 6) 合计行 & 数据起始行
    let lastContentRow = headerRow;
    for (let r = range.e.r; r > headerRow; r--) {
      let hasValue = false;
      for (let c = range.s.c; c <= range.e.c; c++) {
        const v = cellAt(r, c)?.v;
        if (v !== undefined && v !== null && v !== '') {
          hasValue = true;
          break;
        }
      }
      if (hasValue) {
        lastContentRow = r;
        break;
      }
    }
    let totalRow = false;
    let totalLabel: string | undefined;
    if (lastContentRow > headerRow + headerRows) {
      for (let c = range.s.c; c <= range.e.c; c++) {
        const label = textAt(lastContentRow, c);
        if (label && /合计|总计/.test(label)) {
          totalRow = true;
          totalLabel = label;
          break;
        }
      }
    }

    // 7) 日期格式探测：优先读取单元格数字格式（z），其次按文本样式匹配
    let dateFormat: ExcelTemplateLayout['dateFormat'] = 'yyyy/m/d';
    const dateColIndex = columns.findIndex(col => col.key === 'date');
    if (dateColIndex >= 0) {
      const dataStartRow = headerRow + headerRows;
      for (let r = dataStartRow; r <= Math.min(dataStartRow + 8, range.e.r); r++) {
        const cell: any = cellAt(r, range.s.c + dateColIndex);
        const v = cell?.v;
        const z = String(cell?.z || '');
        if (/yy\.mm\.dd|yy\.m\.d/i.test(z) && !/yyyy/i.test(z)) {
          dateFormat = 'yy.m.d';
          break;
        }
        if (typeof v === 'string' && /^\d{2}\.\d{1,2}\.\d{1,2}$/.test(v.trim())) {
          dateFormat = 'yy.m.d';
          break;
        }
      }
    }

    // 8) sheet 名称模板
    let sheetNameTemplate = 'Sheet1';
    if (/^\d{1,2}月$/.test(sheetName)) sheetNameTemplate = '{month}月';
    else if (/^\d{4}年\d{1,2}月$/.test(sheetName)) sheetNameTemplate = '{year}年{month}月';
    else if (!/^sheet\d*$/i.test(sheetName)) sheetNameTemplate = sheetName;

    const layout: ExcelTemplateLayout = {
      sheetNameTemplate,
      titleTemplate,
      subtitle,
      headerRows,
      mergeHeader,
      totalRow,
      totalLabel: totalRow ? totalLabel || '合计' : undefined,
      dateFormat,
    };
    const config: ExcelTemplateConfigV2 = { version: 2, columns, layout };

    return {
      config,
      meta: {
        sheetName,
        headerRow,
        headerRows,
        mergeHeader,
        mergeCount: merges.length,
        totalRow,
        dataStartRow: headerRow + headerRows,
      },
    };
  }

  // ==================== 旧版门店配置迁移 ====================

  /** 把门店旧的 excelTemplateConfig（列映射 JSON）转换为 v2 模板并自动绑定（幂等） */
  async migrateLegacyShopConfigs() {
    const shops = await this.prisma.paintShop.findMany({
      where: { excelTemplateId: null, excelTemplateConfig: { not: null } },
      select: { id: true, name: true, excelTemplateConfig: true, categoryAliasMap: true },
    });
    for (const shop of shops) {
      try {
        const raw = shop.excelTemplateConfig;
        if (!raw) continue;
        const legacy = JSON.parse(raw) as ExcelTemplateConfig;
        if (!legacy || (!legacy.fields && !legacy.items)) continue;
        let aliasMap: Record<string, string[]> = {};
        if (shop.categoryAliasMap) {
          try {
            const parsed = JSON.parse(shop.categoryAliasMap);
            if (parsed && typeof parsed === 'object') {
              for (const [k, v] of Object.entries(parsed)) {
                if (Array.isArray(v)) aliasMap[k] = v.filter((x): x is string => typeof x === 'string');
                else if (typeof v === 'string' && v) aliasMap[k] = [v];
              }
            }
          } catch {
            aliasMap = {};
          }
        }
        const config = this.convertLegacyConfig(legacy, aliasMap);
        const created = await this.prisma.paintExcelTemplate.create({
          data: {
            name: `${shop.name}·台账模板`,
            description: '由门店原有 Excel 配置自动迁移，可在此统一维护列与映射',
            config: JSON.stringify(config),
            sourceType: 'config',
            isActive: true,
          },
        });
        await this.prisma.paintShop.update({
          where: { id: shop.id },
          data: { excelTemplateId: created.id },
        });
      } catch {
        // 单个门店配置损坏时跳过，不影响其它门店
      }
    }
  }

  /** 旧版 ExcelTemplateConfig → v2 模板配置（保持旧版台账导出结构） */
  convertLegacyConfig(legacy: ExcelTemplateConfig, aliasMap: Record<string, string[]> = {}): ExcelTemplateConfigV2 {
    const isSummary = Boolean(legacy.summaryMode) || !Array.isArray(legacy.items) || legacy.items.length === 0;
    const baseColumns: ExcelTemplateColumn[] = [
      { key: 'seq', label: '序号' },
      { key: 'date', label: '日期' },
      { key: 'carModel', label: '车型' },
      { key: 'plateNumber', label: '车牌' },
      { key: 'orderNo', label: '工单号' },
      isSummary ? { key: 'paintCount', label: '总幅数' } : { key: 'paintCount', label: '副数' }
    ];
    const itemColumns: ExcelTemplateColumn[] = isSummary
      ? []
      : (legacy.items || []).map(item => ({
          key: 'item' as const,
          label: item.categoryName,
          categoryIds: Array.isArray(aliasMap[item.categoryName]) ? aliasMap[item.categoryName] : [],
        }));
    const remarkColumn: ExcelTemplateColumn = isSummary
      ? { key: 'remark', label: '备注' }
      : { key: 'remark', label: '备注', coeffLabel: '其他/说明' };

    const columns: ExcelTemplateColumn[] = [...baseColumns, ...itemColumns, remarkColumn];
    const layout: ExcelTemplateLayout = {
      sheetNameTemplate: 'Sheet1',
      titleTemplate: isSummary ? '{shop}·喷漆车辆汇总台账' : '{shop}·喷漆维修车辆台账',
      subtitle: true,
      headerRows: isSummary ? 1 : 2,
      mergeHeader: false,
      totalRow: true,
      totalLabel: '合计',
      dateFormat: 'yy.m.d',
      ...(isSummary ? {} : { remarkUnmatched: true }),
    };
    return { version: 2, columns, layout };
  }

  private decorate(row: any) {
    const config = parseTemplateConfig(row.config);
    return {
      ...row,
      config,
      columnCount: config?.columns.length ?? 0,
      itemColumnCount: config?.columns.filter(c => c.key === 'item').length ?? 0,
      shops: row.shops ?? [],
    };
  }

  /** 列 key 是否合法（供 DTO/前端提示复用） */
  static isValidColumnKey(key: string) {
    return EXCEL_COLUMN_KEYS.includes(key as ExcelColumnKey);
  }
}
