import { Injectable, Logger } from '@nestjs/common';

import { MetricsService } from '@lib/shared/metrics/metrics.service';
import { PrismaService } from '@lib/shared/prisma/prisma.service';

import { LlmOcrService } from './llm-ocr.service';
import { clampText, normalizePlateNumber, sanitizePhoneNumber } from './paint-calculation';
import { PaintOcrLearningService } from './paint-ocr-learning.service';
import { WorkOrderNoRuleService } from './work-order-no-rule.service';

export interface OcrResult {
  plateNumber: string;
  orderNo: string;
  customerName: string;
  phone: string;
  carModel: string;
  carSeries: string;
  vin: string;
  brand: string;
  date: string;
  rawText: string;
  orderNoValid?: boolean;
  orderNoCandidates?: string[];
  vinCorrected?: boolean;      // VIN 是否被自动修正（O→0、I→1、Q→0 等）
  vinOriginal?: string;        // VIN 修正前的原始值
  sheetTitle?: string;         // 表头标题原文（样式匹配用）
  matchedStyle?: string;       // 命中的工单样式规则备注
}

/** 门店OCR品牌/车型映射配置 */
export interface OcrShopConfig {
  /** 车型来源：carModel=用车型字段(默认); carSeries=用车系当车型; carModelThenSeries=车型优先,空则用系列 */
  carModelSource?: 'carModel' | 'carSeries' | 'carModelThenSeries';
  /** 品牌来源：auto=用OCR品牌(默认); fixed=固定品牌; fromCarModel=按车型名反推; none=不填 */
  brandSource?: 'auto' | 'fixed' | 'fromCarModel' | 'none';
  /** brandSource=fixed 时的固定品牌，如宏现图片无品牌→"比亚迪" */
  fixedBrand?: string;
}

/** 品牌归一化表：圆标/车系值/简写误当品牌 → 标准品牌 */
const BRAND_NORMALIZE: Record<string, string> = {
  BYD: '比亚迪',
  BYD比亚迪: '比亚迪',
  bk: '别克',
  别克KE: '别克',
  别克别克: '别克',
  科鲁兹: '雪佛兰',
  科沃兹: '雪佛兰',
  迈锐宝XL: '雪佛兰',
  海鸥: '比亚迪',
};

/** 已知品牌白名单：不在此列的品牌视为识别噪声，回退按车型推断 */
const KNOWN_BRANDS = new Set([
  '比亚迪', '别克', '雪佛兰', '现代', '大众', '丰田', '本田', '日产', '奥迪', '奔驰', '宝马',
  '保时捷', '奇瑞', '荣威', '凯迪拉克', '五菱', '长安', '吉利', '长城', '腾势', '仰望', '方程豹',
  '路特斯', 'Smart', 'smart', '小鹏', '理想', '蔚来', '问界', '极氪', '埃安', '红旗',
  '广汽传祺', '广汽', '起亚', '马自达', '福特',
]);

/** 品牌归一化：圆标 BYD、车系值误当品牌（海鸥/宋PLUS DM-i）等 → 标准品牌或按车型推断 */
function normalizeBrand(brand: string, carModel: string): string {
  const raw = (brand || '').trim();
  if (!raw) return inferBrandText(carModel);
  if (BRAND_NORMALIZE[raw]) return BRAND_NORMALIZE[raw];
  if (KNOWN_BRANDS.has(raw)) return raw;
  return inferBrandText(carModel) || raw;
}

function inferBrandText(carModel: string): string {
  const m = (carModel || '').trim();
  if (!m) return '';
  // 具体多字车型词优先于「汉/宋/元」等单字词，避免「汉兰达」被「汉」误判为比亚迪
  const map: Array<[string[], string]> = [
    [['凯美瑞', '汉兰达', '卡罗拉', '亚洲龙', '荣放', 'rav4', '威兰达', '雷凌', '花冠', '皇冠', '普拉多', '兰德酷路泽', '丰田'], '丰田'],
    [['雅阁', 'crv', '飞度', '思域', '冠道', '皓影', '凌派', '缤智', 'xr-v', 'ur-v', '奥德赛', '艾力绅', '本田'], '本田'],
    [['轩逸', '天籁', '奇骏', '逍客', '骐达', '蓝鸟', '楼兰', '途乐', '日产'], '日产'],
    [['朗逸', '帕萨特', '迈腾', '速腾', '宝来', '途观', '探岳', '高尔夫', '凌渡', '桑塔纳', '途昂', '大众'], '大众'],
    [['哈弗', '坦克', '欧拉', '魏派', '长城炮', 'h6', 'h2', 'm6'], '长城'],
    [['博越', '星越', '缤越', '帝豪', '领克', '星瑞', '博瑞', '远景', '银河'], '吉利'],
    [['univ', '逸动', 'cs35', 'cs55', 'cs75', 'cs95', '深蓝', '启源'], '长安'],
    [['宏光', '五菱', '宝骏'], '五菱'],
    [['埃安', 'aion'], '埃安'],
    [['传祺', 'gs4', 'gs8', '影豹', 'm8'], '广汽传祺'],
    [['宋', '汉', '唐', '元', '秦', '海豹', '海豚', '驱逐舰', '护卫舰', '腾势', '仰望', '方程豹', 'f0', 'f3', 'e6', '王朝', '海鸥', '比亚迪'], '比亚迪'],
    [['理想'], '理想'],
    [['蔚来'], '蔚来'],
    [['小鹏'], '小鹏'],
    [['问界', '赛力斯'], '问界'],
    [['极氪'], '极氪'],
    [['宝马'], '宝马'],
    [['奔驰', '梅赛德斯'], '奔驰'],
    [['奥迪'], '奥迪'],
    [['现代'], '现代'],
    [['起亚'], '起亚'],
    [['马自达'], '马自达'],
    [['别克'], '别克'],
    [['雪佛兰'], '雪佛兰'],
    [['福特'], '福特'],
  ];
  const lower = m.toLowerCase();
  for (const [keys, brand] of map) {
    if (keys.some(k => lower.includes(k))) return brand;
  }
  return '';
}

@Injectable()
export class OcrService {
  private readonly logger = new Logger(OcrService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly llmOcr: LlmOcrService,
    private readonly metricsService: MetricsService,
    private readonly noRuleService: WorkOrderNoRuleService,
    private readonly ocrLearning: PaintOcrLearningService,
  ) {}

  async recognizeWithTemplate(buffer: Buffer, shopId?: string): Promise<OcrResult> {
    try {
      this.logger.log('使用大模型识别工单图片（仅基础信息）...');

      const llmResult = await this.llmOcr.recognize(buffer);

      let result: OcrResult = {
        plateNumber: llmResult.plateNumber,
        orderNo: llmResult.orderNo,
        customerName: llmResult.customerName,
        phone: llmResult.phone,
        carModel: llmResult.carModel,
        carSeries: llmResult.carSeries,
        vin: llmResult.vin,
        brand: llmResult.brand,
        date: llmResult.date,
        rawText: llmResult.rawText,
        sheetTitle: llmResult.sheetTitle,
      };

      // 保留日期格式标准化
      if (result.date) {
        result.date = this.normalizeDateFormat(result.date);
      }

      // 保留占位符清洗
      result = this.sanitizeResult(result);

      // VIN 车架号自动修正：VIN 规范不含 I/O/Q，OCR 常混淆 O↔0、I↔1、Q↔0
      if (result.vin) {
        result = this.applyVinCorrection(result);
      }

      // 保留工单号规则校验
      if (shopId) {
        result = await this.applyOrderNoCorrection(shopId, result);
      }

      // 品牌通用兜底：未识别到品牌时按车型推断（不依赖门店参数；随后的门店映射可按配置覆盖或清空）
      if (!result.brand && result.carModel) {
        result.brand = inferBrandText(result.carModel);
      }

      // 按门店OCR配置映射品牌/车型（解决不同门店图片"车系/车型/品牌"语义不一致）
      if (shopId) {
        result = await this.applyOcrShopMapping(shopId, result);
      }

      this.metricsService.recordOcrRecognition(shopId || 'unknown', true);
      this.logger.log(`大模型OCR完成: orderNo="${result.orderNo}", plateNumber="${result.plateNumber}"`);

      return result;
    } catch (e) {
      this.logger.error(`大模型OCR失败: ${e instanceof Error ? e.message : e}`);
      this.metricsService.recordOcrRecognition(shopId || 'unknown', false);
      throw e;
    }
  }

  // 兼容方法
  async recognize(buffer: Buffer, shopId?: string): Promise<OcrResult> {
    return this.recognizeWithTemplate(buffer, shopId);
  }

  private async applyOrderNoCorrection(shopId: string, result: OcrResult): Promise<OcrResult> {
    if (!shopId || !result.orderNo) return result;
    const rules = await this.noRuleService.getRules(shopId);
    if (rules.length === 0) return result;
    const corrected = this.noRuleService.correct(result.orderNo, rules);
    result.orderNoValid = corrected.valid;
    result.orderNoCandidates = corrected.candidates;
    if (!corrected.valid && corrected.candidates.length > 0) {
      result.orderNo = corrected.candidates[0];
    }
    return result;
  }

  /** VIN 车架号自动修正：VIN 规范不含 I/O/Q，OCR 常混淆 O→0、I→1、Q→0 */
  private applyVinCorrection(result: OcrResult): OcrResult {
    if (!result.vin) return result;
    const original = result.vin.trim().toUpperCase();
    // VIN 标准字符集：A-Z（不含 I/O/Q）+ 0-9
    const vinCharRegex = /^[A-HJ-NPR-Z0-9]{17}$/;
    if (vinCharRegex.test(original)) {
      // 已经符合 VIN 规范，无需修正
      result.vinCorrected = false;
      return result;
    }
    // 执行常见 OCR 混淆替换：O→0、I→1、Q→0
    let corrected = original;
    corrected = corrected.replace(/O/g, '0');
    corrected = corrected.replace(/I/g, '1');
    corrected = corrected.replace(/Q/g, '0');
    if (vinCharRegex.test(corrected)) {
      result.vinOriginal = original;
      result.vin = corrected;
      result.vinCorrected = true;
      this.logger.log(`VIN自动修正: "${original}" → "${corrected}"`);
    } else {
      // 修正后仍不符合，标记但不修改
      result.vinCorrected = false;
    }
    return result;
  }

  /**
   * 按门店 OCR 配置映射品牌/车型来源。
   * 不同门店工单图片上"车系/车型/品牌"字段语义不一致：
   *  - 宏现：无品牌栏、车系是具体型号（无用）
   *  - 有些门店：车系栏才是系统"车型"（如"宋PLUS DM-i"写在车系栏）
   * 通过 PaintShop.ocrConfig 指定来源，无配置时使用智能默认。
   */
  private async applyOcrShopMapping(shopId: string, result: OcrResult): Promise<OcrResult> {
    let config: OcrShopConfig = {};
    // 工单样式规则优先：按表头关键词/工单号前缀命中本店样式 → 用该样式的字段映射
    try {
      const rule = await this.ocrLearning.matchStyleRule(shopId, result.orderNo, result.sheetTitle || '');
      if (rule) {
        config = {
          carModelSource: rule.carModelSource as OcrShopConfig['carModelSource'],
          brandSource: rule.brandSource as OcrShopConfig['brandSource'],
          fixedBrand: rule.fixedBrand,
        };
        result.matchedStyle = rule.remark || rule.titleKeyword;
        this.logger.log(`OCR命中工单样式规则: ${rule.titleKeyword}（车型来源=${rule.carModelSource}，品牌来源=${rule.brandSource}）`);
        void this.ocrLearning.incrementStyleRuleHit(rule.id);
      }
    } catch {
      // 样式匹配失败不影响主流程
    }

    // 未命中样式：回退门店默认配置
    if (Object.keys(config).length === 0) {
      const shop = await this.prisma.paintShop.findUnique({
        where: { id: shopId },
        select: { ocrConfig: true },
      });
      if (shop?.ocrConfig) {
        try {
          config = JSON.parse(shop.ocrConfig) as OcrShopConfig;
        } catch {
          config = {};
        }
      }
    }

    const carModelSource = config.carModelSource || 'carModelThenSeries'; // 默认：车型优先，空则用车系兜底
    const brandSource = config.brandSource || 'auto';

    // 1) 车型映射
    const llmCarModel = (result.carModel || '').trim();
    const llmCarSeries = (result.carSeries || '').trim();
    if (carModelSource === 'carSeries') {
      result.carModel = llmCarSeries;
    } else if (carModelSource === 'carModel') {
      result.carModel = llmCarModel;
    } else {
      // carModelThenSeries（默认）：车型为空时用系列兜底
      result.carModel = llmCarModel || llmCarSeries;
    }

    // 2) 品牌映射：归一化圆标/车系值误当品牌（BYD→比亚迪、海鸥→按车型推断）
    const llmBrand = normalizeBrand((result.brand || '').trim(), result.carModel);
    if (brandSource === 'none') {
      result.brand = '';
    } else if (brandSource === 'fixed') {
      result.brand = (config.fixedBrand || '').trim();
    } else if (brandSource === 'fromCarModel') {
      result.brand = llmBrand || inferBrandText(result.carModel);
    } else {
      // auto（默认）：优先归一化后的OCR品牌，仍缺失则按车型反推
      result.brand = llmBrand || inferBrandText(result.carModel);
    }

    return result;
  }


  private isValidCalendarDate(y: number, m: number, d: number): boolean {
    if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
  }

  private normalizeDateFormat(dateStr: string): string {
    const trimmed = dateStr.trim();
    if (!trimmed) return '';
    const build = (ys: string, ms: string, ds: string): string | null => {
      const y = Number(ys);
      const m = Number(ms);
      const d = Number(ds);
      return this.isValidCalendarDate(y, m, d)
        ? `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
        : null;
    };
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      const [y, m, d] = trimmed.split('-');
      return build(y, m, d) ?? '';
    }
    const match = trimmed.match(/(\d{4})[.\/年\-](\d{1,2})[.\/月\-](\d{1,2})/);
    if (match) {
      return build(match[1], match[2], match[3]) ?? '';
    }
    if (/^\d{8}$/.test(trimmed)) {
      return build(trimmed.slice(0, 4), trimmed.slice(4, 6), trimmed.slice(6, 8)) ?? '';
    }
    // 无年份「12月23日」：月份晚于当前月视为上一年（跨年补录 12 月单场景），否则当年
    const shortMatch = trimmed.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]?/);
    if (shortMatch) {
      const now = new Date();
      const mNum = Number(shortMatch[1]);
      const year = mNum > now.getMonth() + 1 ? now.getFullYear() - 1 : now.getFullYear();
      return build(String(year), shortMatch[1], shortMatch[2]) ?? '';
    }
    // 无法识别为合法日期时返回空串，避免把「2026-13-45」等脏值写入 Date 字段报 500
    return '';
  }

  private sanitizeResult(result: OcrResult): OcrResult {
    const fields: Array<keyof Pick<OcrResult, 'plateNumber' | 'orderNo' | 'customerName' | 'phone' | 'carModel' | 'vin' | 'date'>> = [
      'plateNumber', 'orderNo', 'customerName', 'phone', 'carModel', 'vin', 'date'
    ];
    for (const field of fields) {
      const value = result[field];
      if (value && this.isPlaceholderValue(value)) {
        (result as any)[field] = '';
      }
    }

    // 字段级清洗：全角转半角工具
    const halfWidth = (v: string) => v.replace(/[\uFF01-\uFF5E]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0)).replace(/\u3000/g, ' ');

    if (result.plateNumber) {
      result.plateNumber = normalizePlateNumber(halfWidth(result.plateNumber));
    }
    if (result.orderNo) {
      // 去空白字符、常见「No. / 单号：」前缀（保留合法连字符），再交给门店规则校验
      const cleaned = halfWidth(result.orderNo).replace(/\s+/g, '');
      result.orderNo = cleaned.replace(/^(No\.?|单号)[:：]?/i, '').trim();
    }
    if (result.phone) {
      result.phone = sanitizePhoneNumber(result.phone);
    }
    if (result.customerName) {
      result.customerName = halfWidth(result.customerName).replace(/^(客户名称|客户姓名|客户|车主姓名|车主|送修人)\s*[:：]\s*/, '').trim();
    }
    if (result.carModel) {
      result.carModel = halfWidth(result.carModel).replace(/^(车型名称|车型型号|车型)\s*[:：]\s*/, '').trim();
    }
    if (result.brand) {
      result.brand = halfWidth(result.brand).trim();
    }
    if (result.vin) {
      result.vin = halfWidth(result.vin).replace(/[\s-]/g, '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    }

    // 按数据库列宽截断，避免 OCR 脏值超出 VarChar 长度导致后续写库失败
    result.plateNumber = clampText(result.plateNumber, 50);
    result.orderNo = clampText(result.orderNo, 100);
    result.customerName = clampText(result.customerName, 50);
    result.phone = clampText(result.phone, 20);
    result.carModel = clampText(result.carModel, 100);
    result.vin = clampText(result.vin, 30);
    result.brand = clampText(result.brand, 50);
    return result;
  }

  private isPlaceholderValue(value: string): boolean {
    const trimmed = value.trim();
    if (!trimmed) return true;
    if (/^[?？\-_—–·*×÷/\\|·…，。、；：！""''【】《》（）(){}\[\]<>@#￥%&^~`+=]+$/u.test(trimmed)) return true;
    if (['无', '无/', '/', '—', '——', '……', '···', '。。。'].includes(trimmed)) return true;
    return false;
  }
}
