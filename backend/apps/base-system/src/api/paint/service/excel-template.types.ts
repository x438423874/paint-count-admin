/**
 * Excel 表格模板配置（version 2）
 *
 * 模板由「列定义 columns + 版式 layout」组成：
 * - columns 按从左到右顺序描述每一列，支持序号/日期/车型/车牌/工单号/SA/部位/合计部位/合计幅数/备注；
 * - layout 控制标题行、副标题、表头行数（是否带系数行）、表头纵向合并、合计行、sheet 名、日期格式等。
 *
 * 系数跟随门店绑定的「标准模板」（PaintStandardTemplate），模板本身不存系数。
 */

export type ExcelColumnKey =
  | 'seq'
  | 'date'
  | 'carModel'
  | 'plateNumber'
  | 'orderNo'
  | 'sa'
  | 'item'
  | 'partCount'
  | 'paintCount'
  | 'remark';

export interface ExcelTemplateColumn {
  key: ExcelColumnKey;
  /** 列标题（导出表头文案，导入时也按此列名展示） */
  label: string;
  /** item 列：映射的系统部位 ID（多个部位同列时累加） */
  categoryIds?: string[];
  /** 非部位列在系数行的说明文字（如旧版台账备注列的「其他/说明」） */
  coeffLabel?: string;
  /** 部位列在系数行的显示值覆盖（仅影响表格展示，不改变门店标准系数/工单计价） */
  coeffValue?: number;
  /** 列宽（字符） */
  width?: number;
}

export interface ExcelTemplateLayout {
  /** sheet 名称模板，支持 {month} {year} {settlementMonth} {shop}，默认 Sheet1 */
  sheetNameTemplate?: string;
  /** 标题行模板，支持 {month} {year} {settlementMonth} {shop}；为空则不输出标题行 */
  titleTemplate?: string;
  /** 是否输出副标题行（总件数：N） */
  subtitle?: boolean;
  /** 表头行数：1=仅表头；2=表头 + 系数行（默认 2） */
  headerRows?: 1 | 2;
  /** 表头与系数行纵向合并（非部位列），默认 false */
  mergeHeader?: boolean;
  /** 是否输出末尾合计行 */
  totalRow?: boolean;
  /** 合计行首列文案，默认「合计」 */
  totalLabel?: string;
  /** 日期格式，默认 yyyy/m/d */
  dateFormat?: 'yy.m.d' | 'yyyy/m/d';
  /** 备注列输出未匹配部位幅数（旧版台账导出口径） */
  remarkUnmatched?: boolean;
  /** 原样复刻旧版样表样式（常规数字格式、10pt 常规字重、指定行高，不套用默认加粗与 0.0 格式） */
  plainStyle?: boolean;
  /** 旧版幅数统计表口径：部位列填部位数量，合计部位=SUM(部位列)，合计幅数=SUMPRODUCT(部位列,系数行) */
  quantityBased?: boolean;
}

export interface ExcelTemplateConfigV2 {
  version: 2;
  columns: ExcelTemplateColumn[];
  layout?: ExcelTemplateLayout;
}

export const EXCEL_COLUMN_KEY_LABELS: Record<ExcelColumnKey, string> = {
  seq: '序号',
  date: '日期',
  carModel: '车型',
  plateNumber: '车牌',
  orderNo: '工单号',
  sa: 'SA',
  item: '部位列',
  partCount: '合计部位',
  paintCount: '合计幅数',
  remark: '备注',
};

export const EXCEL_COLUMN_KEYS: ExcelColumnKey[] = [
  'seq',
  'date',
  'carModel',
  'plateNumber',
  'orderNo',
  'sa',
  'item',
  'partCount',
  'paintCount',
  'remark',
];

/** 校验并规整模板配置，返回错误信息或规整后的配置 */
export function normalizeTemplateConfig(input: unknown): { config?: ExcelTemplateConfigV2; error?: string } {
  if (!input || typeof input !== 'object') return { error: '模板配置不能为空' };
  const raw = input as Partial<ExcelTemplateConfigV2>;
  if (!Array.isArray(raw.columns) || raw.columns.length === 0) return { error: '模板至少需要配置一列' };
  if (raw.columns.length > 80) return { error: '模板列数不能超过 80 列' };

  const columns: ExcelTemplateColumn[] = [];
  for (let i = 0; i < raw.columns.length; i++) {
    const col = raw.columns[i] as Partial<ExcelTemplateColumn>;
    if (!col || !EXCEL_COLUMN_KEYS.includes(col.key as ExcelColumnKey)) {
      return { error: `第 ${i + 1} 列的类型不合法` };
    }
    const label = String(col.label ?? '').trim();
    if (!label) return { error: `第 ${i + 1} 列缺少列名` };
    const normalized: ExcelTemplateColumn = { key: col.key as ExcelColumnKey, label };
    if (col.key === 'item') {
      normalized.categoryIds = Array.isArray(col.categoryIds)
        ? Array.from(new Set(col.categoryIds.filter((id): id is string => typeof id === 'string' && !!id)))
        : [];
    }
    if (typeof col.coeffLabel === 'string' && col.coeffLabel.trim()) normalized.coeffLabel = col.coeffLabel.trim();
    if (typeof col.coeffValue === 'number' && Number.isFinite(col.coeffValue) && col.coeffValue >= 0) {
      normalized.coeffValue = col.coeffValue;
    }
    if (typeof col.width === 'number' && Number.isFinite(col.width) && col.width > 0) {
      normalized.width = Math.min(60, Math.max(3, Math.round(col.width * 10) / 10));
    }
    columns.push(normalized);
  }

  const rawLayout = (raw.layout || {}) as ExcelTemplateLayout;
  const layout: ExcelTemplateLayout = {};
  if (typeof rawLayout.sheetNameTemplate === 'string' && rawLayout.sheetNameTemplate.trim()) {
    layout.sheetNameTemplate = rawLayout.sheetNameTemplate.trim().slice(0, 60);
  }
  if (typeof rawLayout.titleTemplate === 'string' && rawLayout.titleTemplate.trim()) {
    layout.titleTemplate = rawLayout.titleTemplate.trim().slice(0, 120);
  }
  if (rawLayout.subtitle) layout.subtitle = true;
  if (rawLayout.headerRows === 1 || rawLayout.headerRows === 2) layout.headerRows = rawLayout.headerRows;
  if (rawLayout.mergeHeader) layout.mergeHeader = true;
  if (rawLayout.totalRow) layout.totalRow = true;
  if (typeof rawLayout.totalLabel === 'string' && rawLayout.totalLabel.trim()) {
    layout.totalLabel = rawLayout.totalLabel.trim().slice(0, 20);
  }
  if (rawLayout.dateFormat === 'yy.m.d' || rawLayout.dateFormat === 'yyyy/m/d') layout.dateFormat = rawLayout.dateFormat;
  if (rawLayout.remarkUnmatched) layout.remarkUnmatched = true;
  if (rawLayout.plainStyle) layout.plainStyle = true;
  if (rawLayout.quantityBased) layout.quantityBased = true;

  return { config: { version: 2, columns, layout } };
}

/** 解析数据库中的模板配置 JSON（兼容旧版字段结构，自动转换） */
export function parseTemplateConfig(raw: string | null | undefined): ExcelTemplateConfigV2 | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && parsed.version === 2 && Array.isArray(parsed.columns)) {
      return normalizeTemplateConfig(parsed).config ?? null;
    }
  } catch {
    return null;
  }
  return null;
}
