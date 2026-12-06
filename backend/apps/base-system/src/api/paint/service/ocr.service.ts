import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '@lib/shared/prisma/prisma.service';
import { MetricsService } from '@lib/shared/metrics/metrics.service';
import { LlmOcrService, OcrMode } from './llm-ocr.service';
import { WorkOrderNoRuleService } from './work-order-no-rule.service';
import { PaintOcrLearningService, normalizePartText } from './paint-ocr-learning.service';

/** 参考部位候选：只在未能精确匹配时给出，由字面/部件词根/历史学习/模型证据推断。
 *  只作为「供人工点选的参考」，绝不直接写成已匹配部位。 */
export interface OcrSuggestion {
  categoryId: string;
  name: string;
  score: number;            // 0-100，仅用于排序，不代表准确率
  reason: string;           // 可解释的推断依据
}

/** exact=系统名/code，alias=门店别名，spoken=口语简称，
 *  learned=人工选过参考部位后记住的原文，learned-fuzzy=历史原文的近似写法，
 *  both-sides=「（内外）」按本店模板自动拆成基础+内侧两项，
 *  replacement-inner=更换件按本店模板自动带上内侧部位 */
export type OcrMatchSource = 'exact' | 'alias' | 'spoken' | 'learned' | 'learned-fuzzy' | 'both-sides' | 'replacement-inner' | 'none';

export interface OcrItem {
  categoryId?: string;      // 匹配到的系统部位ID
  matchedName: string;      // 匹配到的系统部位名
  rawText: string;          // 图片上的原始文字
  quantity: number;
  newPartQuantity: number;
  matched: boolean;         // 是否成功匹配到系统部位
  matchSource?: OcrMatchSource;   // 这次是怎么匹配上的，供前端解释
  suggestions?: OcrSuggestion[];  // 参考部位（top3）：未匹配或「更换件需选内侧/里外」时给出
  replacement?: boolean;          // 原文含更换语义
  newPartAddition?: number;       // 本店该部位每个新件的加成幅数（如 0.1）
}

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
  items?: OcrItem[];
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

/** 部件词根，长词优先：用于「后内杠」→「前后杠」这类跨写法归类 */
const PART_ROOTS = [
  '保险杠', '叶子板', '翼子板', '后围板', '后盖', '机盖', '前盖', '车门', '门板', '尾门',
  'A柱', 'B柱', 'C柱', '侧裙', '后视镜',
  '杠', '盖', '门', '板', '柱', '顶', '裙', '梁', '灯', '镜',
];
const PART_DIRECTIONS = ['前', '后', '左', '右'];

/** 业务习惯提示：只影响「参考部位」的推荐排序，绝不产生硬匹配。
 *  用系统部位名而非 id 匹配 —— 某店模板里没有这个部位时规则自动失效；
 *  同一原文在不同门店可以选不同参考部位，最终以各店人工选定并写入学习表为准。 */
const PART_HINT_RULES: Array<{ match: RegExp, targetNames: string[], reason: string }> = [
  {
    match: /内杠/,
    targetNames: ['保险杠下段'],
    reason: '业务习惯：后内杠多归保险杠下段',
  },
  {
    // 「尾门」含「门」字，纯词根会错误归到门框/门铰链；按常见归法引导到后盖
    match: /尾门|尾盖/,
    targetNames: ['后盖', '尾盖'],
    reason: '业务习惯：尾门多归后盖',
  },
  {
    // 打印版工单写法：「喷漆、后盖（内外）」需要喷内侧，本店无「后盖里外」时引导到内侧变体
    match: /(后盖|尾盖|机盖|车门).*(内外|里外)|(内外|里外).*(后盖|尾盖|机盖|车门)/,
    targetNames: ['尾盖内侧', '机盖尾盖内侧', '机盖里外', '后盖里外', '车门内侧'],
    reason: '业务习惯：内外/里外需喷内侧',
  },
  {
    match: /下护板|下饰板/,
    targetNames: ['保险杠下段', '前后杠下饰板', '保险杠饰板'],
    reason: '业务习惯：杠下护板多归下段',
  },
];

/** 更换/新件语义要留在 rawText 里：既用于区分学习映射，也用于标新件与推荐内侧部位 */
const PART_REPLACEMENT_RE = /^(更换|换新|拆换|换)/;
const PART_NEW_RE = /(新件|换新|新杠|新保险杠|全新|^新)/;
/** 动作后允许紧跟冒号（打印工单写法「喷漆：后盖」），一并无视 */
const PART_SUBJECT_RE = /^(喷漆|喷|维修|修复|更换|换新|拆换|换|做漆|钣金|拆装|补漆|整备)\s*[:：]?\s*/;
/** 拆句时只剥掉无语义的工艺词，「更换/新」要留给后续判断 */
const PART_NOISE_RE = /^(喷漆|喷|维修|修复|做漆|钣金|拆装|补漆|整备)\s*[:：]?\s*/;

/** 明确不属于喷漆范围的硬件词：更换这类部件不需要记喷漆幅数（避免「后盖开关/天线/摄像头」混入） */
const NON_PAINT_SUBJECT_RE = /(开关|天线|摄像头|雷达|玻璃|线束|传感器|喇叭|卡扣|螺丝)$/;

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
  '路特斯', 'Smart', 'smart', '杆牌', '小鹏', '理想', '蔚来', '问界', '极氪', '埃安', '红旗',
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
  const map: Array<[string[], string]> = [
    [['宋', '汉', '唐', '元', '秦', '海豹', '海豚', '驱逐舰', '护卫舰', '腾势', '仰望', '方程豹', 'f0', 'f3', 'e6', '王朝', '海鸥'], '比亚迪'],
    [['凯美瑞', '汉兰达', '卡罗拉', '亚洲龙', '荣放', 'rav4', '威兰达', '雷凌', '丰田'], '丰田'],
    [['雅阁', 'crv', '飞度', '思域', '冠道', '本田', '皓影'], '本田'],
    [['轩逸', '天籁', '奇骏', '逍客', '日产', '骐达'], '日产'],
    [['朗逸', '帕萨特', '迈腾', '速腾', '宝来', '大众', '途观', '探岳'], '大众'],
    [['哈弗', 'h6', '魏', '坦克', '欧拉', '长城'], '长城'],
    [['博越', '星越', '缤越', '帝豪', '吉利', '领克', '银河'], '吉利'],
    [['cs', 'univ', '逸动', '长安', '深蓝', '启源'], '长安'],
    [['宏光', '五菱'], '五菱'],
    [['埃安', 'aion', '传祺', 'gs', '广汽'], '广汽'],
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

/** 取用于字典匹配的部位主体：「更换新保险杠」→「保险杠」，但 rawText 保留原文；尾部数字（抄写的手写幅数）剥掉 */
function partSubject(text: string): string {
  return text
    .replace(PART_SUBJECT_RE, '')
    .replace(/^(新件|全新的|全新|新)/, '')
    .replace(/[0-9.．]+$/, '')
    .trim();
}

/** 数量 = 同一部位喷几个，必须是正整数；模型把手写幅数(1.5/0.7)或印刷工时(2/0.01)误填时回退 1 */
function sanitizeCount(v: unknown): number {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 ? n : 1;
}

/** 随主件更换的外观配件：这类配件换了，通常主件（杠/盖）也是新的 */
const ACCESSORY_PART_RE = /(包角|饰板|反光板|雾灯|大灯|格栅|标)$/;

/** 跨行更换关联：喷漆部位是否出现在维修项目的「更换」清单里。
 *  - 相等 / 喷漆部位更具体（更换后杠 → 喷漆后杠下护板）→ 视为同一部件；
 *  - 更换部位更具体时区分对待：「更换后杠左右包角」（外观配件）→ 主件后杠随新；
 *    「更换后杠下段」（独立面板）≠ 整条后杠换新，不误标（否则幅数虚高 0.1）。 */
function matchesReplacedName(subject: string, replacedNames: Set<string>): boolean {
  const norm = normalizePartText(subject);
  if (!norm || replacedNames.size === 0)
    return false;
  for (const r of replacedNames) {
    if (norm === r || norm.includes(r))
      return true;
    if (r.includes(norm) && ACCESSORY_PART_RE.test(r))
      return true;
  }
  return false;
}

/** 新件数 = 非负整数 */
function sanitizeCount0(v: unknown): number {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

/** 打印版工单项目名形如「喷漆_后保险杠皮（下）_全喷」。
 *  维修/拆装项不是喷漆部位，混入会让幅数虚高（v5 结论），需过滤；
 *  「更换」不过滤 —— 更换新件要标新件、更换机盖要选内侧，属于业务规则。 */
const NON_PAINT_ACTIONS = ['维修', '拆装', '检查', '精洗', '清洁', '钣金', '修复'];
/** 动作词判定：结构化写法首段是否为动作（模型常省略「喷漆」前缀直接给「后保险杠皮_全喷」） */
const ACTION_WORD_RE = /^(喷漆|喷|维修|修复|更换|换新|拆换|换|做漆|钣金|拆装|补漆|整备|检查|清洁|精洗)/;
interface ProjectPart { action: string, subject: string, degree: string, nonPaint: boolean }

function parseProjectText(raw: string): ProjectPart {
  const text = (raw || '').trim();
  const segs = text.split(/[_＿]/).map(s => s.trim()).filter(Boolean);
  if (segs.length < 2) {
    // 无下划线的普通写法也要认动作前缀：「修复左后叶/维修后杠」是钣金维修，不是喷漆部位；
    // 「更换/换新」不能过滤——更换新件要标 +0.1、更换机盖要选内侧变体
    const m = text.match(/^(喷漆|喷|维修|修复|更换|换新|拆换|换|做漆|钣金|拆装|补漆|整备|检查|清洁|精洗)\s*[:：]?\s*/);
    const action = m ? m[1] : '';
    const isPaint = /喷漆|喷|做漆|补漆/.test(action);
    const isReplace = /更换|换新|拆换|^换/.test(action);
    const nonPaint = !!action && !isPaint && !isReplace
      && NON_PAINT_ACTIONS.some(a => action.includes(a));
    return {
      action,
      subject: m ? text.slice(m[0].length).trim() : text,
      degree: '',
      nonPaint,
    };
  }
  const first = segs[0];
  const firstIsAction = ACTION_WORD_RE.test(first) || NON_PAINT_ACTIONS.some(a => first.includes(a));
  if (!firstIsAction) {
    // 模型省略动作前缀的结构化写法（「后保险杠皮_全喷」「尾门_全喷」）：首段就是部位名
    return { action: '', subject: first, degree: segs.slice(1).join(''), nonPaint: false };
  }
  const actionWord = first.match(ACTION_WORD_RE)?.[0] || first;
  // 「更换后盖_后杠，后盖开关」：首段=动作词+第一个部位，把部位拆回清单，避免丢失
  const rest0 = first.slice(actionWord.length).trim();
  const subject = rest0 ? `${rest0}，${segs[1] || ''}` : (segs[1] || '');
  const isPaint = /喷漆|喷|做漆|补漆/.test(actionWord);
  const nonPaint = !isPaint && NON_PAINT_ACTIONS.some(a => actionWord.includes(a));
  return { action: actionWord, subject, degree: segs.slice(2).join(''), nonPaint };
}

/** 「后保险杠皮（下）」→「后保险杠皮下段」；「后盖（内外）」→「后盖内外」保留内外语义，其余说明去掉；
 *  手写幅数可能被抄进部位名（「后围板0.3」），首尾数字一并剥掉 */
function normalizeSubject(subject: string): string {
  return subject
    .replace(/[（(]下[）)]/g, '下段')
    .replace(/[（(](内外|里外|内侧|半喷|全喷)[）)]/g, '$1')
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/\s+/g, '')
    .replace(/^[0-9.．]+/, '')
    .replace(/[0-9.．]+$/, '')
    .trim();
}

/** 更换件的变体部位：全部按名称在本店模板里找，不含任何硬编码 id */
const PART_VARIANT_WORDS = ['内侧', '里外', '内外'];
const PART_BASE_ALIASES: Record<string, string[]> = {
  机盖: ['机盖', '前盖', '引擎盖'],
  后盖: ['后盖', '尾盖', '尾门'],
  尾盖: ['后盖', '尾盖', '尾门'],
  尾门: ['后盖', '尾盖'],
  车门: ['车门', '门'],
  叶子板: ['叶子板', '翼子板'],
};

/** 找本店模板里基础部位对应的内侧/里外变体：精确拼接（尾盖内侧）> 前缀开头 > 包含 */
function findInnerVariant(
  baseAliases: string[],
  scopedCategories: Array<{ id: string, name: string }>,
): { id: string, name: string } | undefined {
  const candidates = scopedCategories.filter(c =>
    PART_VARIANT_WORDS.some(w => c.name.includes(w))
    && baseAliases.some(a => c.name.includes(a)));
  return candidates.find(c =>
    baseAliases.some(a => c.name === `${a}内侧` || c.name === `${a}里外` || c.name === `${a}内外`))
    || candidates.find(c => baseAliases.some(a => c.name.startsWith(a)))
    || candidates[0];
}

/** 更换件通常要喷内侧/里外：列出本店模板里对应基础部位的变体，基础部位本身作为保底候选 */
function replacementSuggestions(
  subject: string,
  pool: Array<{ id: string, name: string }>,
  frequencies: Record<string, number>,
  baseId?: string,
): OcrSuggestion[] {
  const bases = [subject, ...(PART_BASE_ALIASES[subject] || [])].filter(Boolean);
  const variants = pool.filter(c =>
    PART_VARIANT_WORDS.some(word => c.name.includes(word))
    && bases.some(base => c.name.includes(base)));
  if (variants.length === 0) return [];

  const list: OcrSuggestion[] = variants.map((c, i) => ({
    categoryId: c.id,
    name: c.name,
    score: Math.max(80, 92 - i * 3),
    reason: `更换件通常选内侧/里外 · 本店常用 ${frequencies[c.id] || 0} 次`,
  }));
  const base = pool.find(c => c.id === baseId);
  if (base && !list.some(s => s.categoryId === base.id)) {
    list.push({
      categoryId: base.id,
      name: base.name,
      score: 70,
      reason: '仅喷外表面时选基础部位',
    });
  }
  return list.sort((a, b) => b.score - a.score).slice(0, 3);
}

/** 最长公共子序列长度：比简单字符重合更抗语序/插入字 */
function lcsLength(a: string, b: string): number {
  if (!a || !b) return 0;
  const dp = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    let prev = 0;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = a[i - 1] === b[j - 1] ? prev + 1 : Math.max(dp[j], dp[j - 1]);
      prev = tmp;
    }
  }
  return dp[b.length];
}

/** Dice 式相似度 0~1：完全相同=1，越不像越接近 0 */
function partSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  return (2 * lcsLength(a, b)) / (a.length + b.length);
}

function partRoot(text: string): string {
  return PART_ROOTS.find(root => text.includes(root)) || '';
}

interface InferContext {
  text: string;
  categories: Array<{ id: string, name: string }>;
  frequencies: Record<string, number>;
  learnedAliases: Record<string, string>;
}

/** 给一个词典外写法推断参考部位：四路证据加权，结果可解释、可人工否决。
 *  证据：①字面相似 ②部件词根+方位 ③本店历史学过的相近写法 ④本店常用频次（+业务习惯提示）。
 *  刻意不采信模型的 matchedName：实测它会把「后内杠」硬猜成「前后杠」，属于 v5 结论里的归一化幻觉。 */
export function inferPartSuggestions(ctx: InferContext): OcrSuggestion[] {
  const text = normalizePartText(ctx.text);
  if (!text) return [];
  const root = partRoot(text);
  const dirs = new Set(PART_DIRECTIONS.filter(d => text.includes(d)));

  // 历史里最相近的原文 → 它当初被人工指定的部位，用来「举一反三」
  const learnedRank: Record<string, { key: string, sim: number }> = {};
  for (const [key, categoryId] of Object.entries(ctx.learnedAliases)) {
    const sim = partSimilarity(text, normalizePartText(key));
    if (sim >= 0.5 && (!learnedRank[categoryId] || learnedRank[categoryId].sim < sim)) {
      learnedRank[categoryId] = { key, sim };
    }
  }
  const hint = PART_HINT_RULES.find(rule => rule.match.test(text));
  // 本店已有相近历史时，让本店的真实选择主导排序，通用习惯提示退居其次
  const hasLearnedEvidence = Object.keys(learnedRank).length > 0;

  const scored = ctx.categories.map((cat) => {
    const name = normalizePartText(cat.name);
    const reasons: string[] = [];
    let score = partSimilarity(text, name) * 0.6;

    const catRoot = partRoot(name);
    if (root && catRoot === root) {
      score += 0.3;
      reasons.push(`同属「${root}」类`);
    }
    else if (root && catRoot && (name.includes(root) || text.includes(catRoot))) {
      score += 0.12;
      reasons.push(`含「${root}」`);
    }

    if (dirs.size > 0 && PART_DIRECTIONS.some(d => dirs.has(d) && name.includes(d))) {
      score += 0.08;
      reasons.push('方位一致');
    }

    const learned = learnedRank[cat.id];
    if (learned) {
      score += 0.25 * learned.sim;
      reasons.push(`历史相近「${learned.key}」`);
    }

    const cnt = ctx.frequencies[cat.id] || 0;
    if (cnt > 0) {
      score += Math.min(0.12, Math.log10(cnt + 1) / 25);
      reasons.push(`本店常用 ${cnt} 次`);
    }

    // 业务习惯只是「常见归法」的引导：按 targetNames 顺序给微小递减，保证首选稳定；
    // 模板里有该部位时才排前，用户仍可点其他参考部位，选完按本店记住
    if (hint && !hasLearnedEvidence) {
      const idx = hint.targetNames.indexOf(cat.name);
      if (idx >= 0) {
        score = Math.max(score, 0.9 - idx * 0.02);
        reasons.unshift(hint.reason);
      }
    }

    return {
      categoryId: cat.id,
      name: cat.name,
      score: Math.min(99, Math.round(score * 100)),
      reason: reasons.slice(0, 2).join(' · ') || '字面相近',
    };
  });

  return scored
    .filter(s => s.score >= 25)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);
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

  async recognizeWithTemplate(buffer: Buffer, shopId?: string, mode: OcrMode = 'all'): Promise<OcrResult> {
    try {
      this.logger.log(`使用大模型识别工单图片（mode=${mode}）...`);

      const wantBasic = mode === 'basic' || mode === 'all';
      const wantItems = mode === 'items' || mode === 'all';

      // 部位匹配由后端词典（系统名/别名/口语/学习表）完成，不再需要给模型传门店部位列表
      const llmResult = await this.llmOcr.recognize(buffer, undefined, mode);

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
        items: [],
      };

      // 保留日期格式标准化
      if (result.date) {
        result.date = this.normalizeDateFormat(result.date);
      }

      // 保留占位符清洗
      result = this.sanitizeResult(result);

      // VIN 车架号自动修正：VIN 规范不含 I/O/Q，OCR 常混淆 O↔0、I↔1、Q↔0
      if (result.vin && wantBasic) {
        result = this.applyVinCorrection(result);
      }

      // 保留工单号规则校验
      if (shopId && wantBasic) {
        result = await this.applyOrderNoCorrection(shopId, result);
      }

      // 按门店OCR配置映射品牌/车型（解决不同门店图片"车系/车型/品牌"语义不一致）
      if (shopId && wantBasic) {
        result = await this.applyOcrShopMapping(shopId, result);
      }

      // 将大模型返回的 items 匹配到系统 categoryId（仅 items 模式或 all 模式）
      if (wantItems && llmResult.items && llmResult.items.length > 0 && shopId) {
        result.items = await this.matchItemsToCategories(shopId, llmResult.items, llmResult.repairLines);
      } else if (wantItems && llmResult.items && llmResult.items.length > 0) {
        // 没有 shopId 时无法匹配 categoryId
        result.items = llmResult.items.map(item => ({
          matchedName: item.matchedName,
          rawText: item.rawText,
          quantity: item.quantity,
          newPartQuantity: item.newPartQuantity,
          matched: false,
        }));
      }

      this.metricsService.recordOcrRecognition(shopId || 'unknown', true);
      this.logger.log(`大模型OCR完成: orderNo="${result.orderNo}", plateNumber="${result.plateNumber}", items=${result.items?.length || 0}个`);

      return result;
    } catch (e) {
      this.logger.error(`大模型OCR失败: ${e instanceof Error ? e.message : e}`);
      this.metricsService.recordOcrRecognition(shopId || 'unknown', false);
      throw e;
    }
  }

  // 兼容方法
  async recognize(buffer: Buffer, shopId?: string, mode?: OcrMode): Promise<OcrResult> {
    return this.recognizeWithTemplate(buffer, shopId, mode);
  }

  /** 将大模型返回的行级原文（喷漆行）匹配到系统 categoryId；
   *  repairLines：维修行仅用于「更换XX」跨行关联，不生成候选。 */
  private async matchItemsToCategories(shopId: string, llmItems: Array<{
    rawText?: string, matchedName?: string,
    quantity?: number, newPartQuantity?: number,
  }>, repairLines: string[] = []): Promise<OcrItem[]> {
    const categories = await this.prisma.paintItemCategory.findMany({
      where: {
        OR: [
          { shopId: null },
          { shopId },
        ],
      },
    });

    // L5：人工选过参考部位的「图上原文 → 部位」优先于模板别名，避免反复改同一模糊写法
    const learnedAliases = await this.ocrLearning.getConfirmedAliases(shopId);

    // 先确定本店模板里真正可选的部位：各店模板不同，匹配、拆分、推荐都必须按店收敛
    const shop = await this.prisma.paintShop.findUnique({
      where: { id: shopId },
      select: { standardTemplateId: true },
    });
    const templateCategoryIds = new Set<string>();
    const templateAliases: Array<{ categoryId: string, alias: string }> = [];
    // 新件加成按门店模板读取（讯锐：前后杠/车门 0.1；宏现：无），绝不写死全局 0.1
    const newPartAdditionById: Record<string, number> = {};
    if (shop?.standardTemplateId) {
      const templateItems = await this.prisma.paintStandardTemplateItem.findMany({
        where: { templateId: shop.standardTemplateId },
        select: { categoryId: true, alias: true, newPartAddition: true },
      });
      for (const item of templateItems) {
        templateCategoryIds.add(item.categoryId);
        if (item.alias) templateAliases.push({ categoryId: item.categoryId, alias: item.alias });
        const addition = Number(item.newPartAddition) || 0;
        if (addition > 0) newPartAdditionById[item.categoryId] = addition;
      }
    }
    const scopedCategories = templateCategoryIds.size > 0
      ? categories.filter(c => templateCategoryIds.has(c.id))
      : categories;

    type NameHit = { id: string, source: OcrMatchSource };
    const nameToId: Record<string, NameHit> = {};
    for (const cat of scopedCategories) {
      nameToId[cat.name] = { id: cat.id, source: 'exact' };
      // 也用 code 映射
      nameToId[cat.code] = { id: cat.id, source: 'exact' };
    }
    for (const { categoryId, alias } of templateAliases) {
      nameToId[alias] = { id: categoryId, source: 'alias' };
    }

    // 口语简称 → 系统部位：按系统名反查 id，避免硬编码 id；店里没有「前后杠」就不生效
    // 项目既定规则：方位（前/后/左/右）在本店模板中忽略，故「后杠/前杠」都归「前后杠」；
    // 盛通等店工单常带左右方位（左后杠/右前杠），一并覆盖
    const bumperId = nameToId['前后杠']?.id;
    if (bumperId) {
      for (const spoken of ['后杠', '前杠', '后保险杠', '前保险杠', '后杠皮', '前杠皮', '保险杠', '新保险杠', '新杠',
        '左后杠', '右后杠', '左前杠', '右前杠', '左后杠皮', '右前杠皮', '左前杠皮', '右前杠皮',
        '左后保险杠', '右后保险杠', '左前保险杠', '右前保险杠']) {
        nameToId[spoken] = { id: bumperId, source: 'spoken' };
      }
    }

    // 「后内杠/内杠」按业务习惯归保险杠下段（手写幅数 0.3 与模板一致）
    const lowerSegId = nameToId['保险杠下段']?.id;
    if (lowerSegId) {
      for (const spoken of ['后内杠', '内杠', '后内杠皮']) {
        nameToId[spoken] = { id: lowerSegId, source: 'spoken' };
      }
    }

    // 工单常把叶子板写成「左后叶/右后叶/左后叶子」：方位在本店模板中不区分，按名称反查 id
    const fenderId = scopedCategories.find(c => c.name === '叶子板' || c.name === '翼子板')?.id;
    if (fenderId) {
      for (const spoken of [
        '左后叶', '右后叶', '左前叶', '右前叶',
        '左后叶子', '右后叶子', '左前叶子', '右前叶子',
        '左后翼子板', '右后翼子板', '左前翼子板', '右前翼子板',
        '后叶', '前叶', '叶子', '翼子板',
      ]) {
        nameToId[spoken] = { id: fenderId, source: 'spoken' };
      }
    }

    // 工单常把包角写成「左后包角/后包角」：方位在本店模板中不区分
    const cornerId = scopedCategories.find(c => c.name === '包角')?.id;
    if (cornerId) {
      for (const spoken of ['左后包角', '右后包角', '左前包角', '右前包角', '后包角', '前包角']) {
        nameToId[spoken] = { id: cornerId, source: 'spoken' };
      }
    }

    // 打印版工单的结构化写法 → 本店部位（按名称反查 id，本店没这个部位就自动失效）
    const structuralMap: Record<string, NameHit> = {};
    const lowerId = scopedCategories.find(c => c.name === '保险杠下段')?.id;
    if (lowerId) {
      for (const alias of [
        '后保险杠皮下段', '保险杠皮下段', '后保险杠下', '后杠下段', '保险杠下',
        '后杠下护板', '后保险杠下护板', '保险杠下护板', '后杠下饰板', '保险杠下饰板',
      ]) {
        structuralMap[alias] = { id: lowerId, source: 'alias' };
      }
    }
    const fullBumperId = scopedCategories.find(c => c.name === '前后杠')?.id;
    if (fullBumperId) {
      for (const alias of ['后保险杠皮', '保险杠皮', '后杠皮', '后保险杠', '前保险杠皮']) {
        structuralMap[alias] = { id: fullBumperId, source: 'spoken' };
      }
    }

    // 拆分词典：本店系统名 + code + 门店别名 + 本店已学习原文，长词优先避免「后盖」抢先切走「后盖里外」
    const dict = [...new Set([
      ...Object.keys(nameToId),
      ...Object.keys(learnedAliases),
    ])].sort((a, b) => b.length - a.length);

    // 参考候选只从本店模板内取，保证前端一定点得到这个部位
    const suggestionPool = scopedCategories.map(c => ({ id: c.id, name: c.name }));

    // 结构化项目名先解析（动作_部位_程度），过滤维修/拆装项；其余走原来的整行拆分
    const pieces: Array<{
      rawText: string, subject: string, item: (typeof llmItems)[number],
      quantityOverride?: number, newPartOverride?: number,
    }> = [];
    for (const item of llmItems) {
      // 行级原文清洗：去掉行首序号（"8 喷漆_…"）与行尾手写幅数（"… 1.5 1.3 0.3"/"前杠1-3"），
      // 幅数由模板系数计算，数字混进部位名会破坏词典匹配
      const raw = (item.rawText || item.matchedName || '')
        .replace(/^[\s\d.．、]+/, '')
        .replace(/(?:\s*[0-9.．-]+)+\s*$/, '')
        .trim();
      const project = parseProjectText(raw);
      if (project.nonPaint) continue;
      if (project.action) {
        const parts = project.subject.split(/[,，、;；/／]+/).map(s => s.trim()).filter(Boolean);
        if (parts.length > 1) {
          // 防御：模型偶尔仍把一整行「喷漆后盖，后杠，后内杠，后围板」塞进一条 item，
          // 拆开时给每段补回动作前缀，避免丢失「更换/新件」语义
          for (const part of parts) {
            for (const piece of this.splitItemText(part, dict)) {
              pieces.push({
                rawText: `${project.action}${piece}`,
                subject: normalizeSubject(piece),
                item,
              });
            }
          }
          continue;
        }
        pieces.push({ rawText: raw, subject: normalizeSubject(project.subject), item });
        continue;
      }
      // 无动作前缀：模型省略「喷漆」的结构化写法（后保险杠皮_全喷）直接用解析出的部位名；
      // 普通写法（后盖，后杠 / 后盖（内外））继续整句拆分
      if (raw.includes('_') && project.subject && project.subject !== raw) {
        for (const piece of this.splitItemText(project.subject, dict)) {
          pieces.push({ rawText: raw, subject: normalizeSubject(piece), item });
        }
        continue;
      }
      const split = this.splitItemText(raw, dict);
      for (const piece of split) {
        pieces.push({ rawText: piece, subject: partSubject(piece) || piece, item });
      }
    }

    // 跨行「更换」关联：维修项目的「更换XX」行（仅作关联参考，不生成候选）登记为更换清单，
    // 喷漆清单里的同一部件按更换件处理（新件加成 + 内侧部位）
    const replacedNames = new Set<string>();
    for (const line of repairLines) {
      const raw = String(line || '');
      const project = parseProjectText(raw);
      if (!/更换|换新|拆换/.test(project.action))
        continue;
      const subjectText = normalizeSubject(project.subject);
      for (const part of subjectText.split(/[,，、;；/＿]+/).map(s => s.trim()).filter(Boolean)) {
        const norm = normalizePartText(part);
        if (norm.length >= 2)
          replacedNames.add(norm);
      }
    }

    // 硬件类部件（开关/天线/玻璃…）不记喷漆幅数，直接剔除
    for (let i = pieces.length - 1; i >= 0; i--) {
      if (NON_PAINT_SUBJECT_RE.test(pieces[i].subject))
        pieces.splice(i, 1);
    }

    // 换行拼接修复：工单表格会把部位名断行，模型输出「…后」+「杠下护板」两个残片。
    // 若相邻两片各自都未命中词典、拼接后命中，则合并为一片（合并后继续尝试向右拼）。
    const dictHit = (s: string) =>
      !!(nameToId[s] || structuralMap[s] || this.resolveLearned(s, learnedAliases));
    for (let i = 0; i < pieces.length - 1;) {
      const cur = pieces[i];
      const nxt = pieces[i + 1];
      if (cur.subject && nxt.subject && !dictHit(cur.subject) && !dictHit(nxt.subject)) {
        const joined = `${cur.subject}${nxt.subject}`;
        if (dictHit(joined)) {
          pieces.splice(i, 2, {
            rawText: `${cur.rawText}${nxt.rawText}`,
            subject: joined,
            item: nxt.item,
            // 手写幅数通常随续行标注：续行有非默认数量时优先用续行的
            quantityOverride: (Number(nxt.item.quantity) || 1) !== 1
              ? (Number(nxt.item.quantity) || 1)
              : (Number(cur.item.quantity) || 1),
            newPartOverride: Math.max(Number(cur.item.newPartQuantity) || 0, Number(nxt.item.newPartQuantity) || 0),
          });
          continue;
        }
      }
      i++;
    }

    const needsInfer = pieces.some(p =>
      // 更换件要按本店频次排变体候选，也要查频次
      /更换|换新|拆换/.test(p.rawText)
      || (!this.resolveLearned(p.rawText, learnedAliases)
        && !nameToId[p.subject] && !structuralMap[p.subject]));
    const frequencies = needsInfer ? await this.ocrLearning.getFrequencies(shopId) : {};

    const result: OcrItem[] = [];
    for (const piece of pieces) {
      const { rawText, item } = piece;
      let { subject } = piece;
      // 更换语义：原文自带「更换」，或维修项目其他行更换了同一部件（跨行关联）
      const crossReplaced = matchesReplacedName(subject, replacedNames);
      const replacement = /更换|换新|拆换/.test(rawText) || crossReplaced;
      // 更换即换新件：本店模板配了新件加成的部位（讯锐前后杠/车门 0.1）自动生效
      const isNewPart = PART_NEW_RE.test(rawText) || replacement;

      // 「后盖（内外）/机盖里外」→ 内外两面都喷，按本店模板表达：
      // ① 本店有合并部位（如「机盖里外」）→ 单项直接命中；
      // ② 否则拆成 基础部位 + 内侧部位 两项（后盖 + 尾盖内侧），幅数各按模板、数量各记 1；
      // ③ 都没有 → 剥掉内外后缀按基础部位匹配（原文保留在 rawText 供人工核对）。
      // 入参 subject 可能保留全角括号（无动作前缀路径），先归一化再判断
      const bothSidesSrc = subject.replace(/[（(](内外|里外)[）)]$/, '$1');
      const suffixBoth = bothSidesSrc.match(/(内外|里外)$/);
      if (suffixBoth) {
        const base = suffixBoth
          ? bothSidesSrc.slice(0, bothSidesSrc.length - suffixBoth[1].length)
          : bothSidesSrc;
        const baseAliases = [...new Set([base, ...(PART_BASE_ALIASES[base] || [])])];
        const combinedId = baseAliases
          .map(a => nameToId[`${a}里外`]?.id || nameToId[`${a}内外`]?.id)
          .find(Boolean);
        // 基础名可能是口语（尾门→后盖），词典未直接命中时按别名兜底
        const baseHit = nameToId[base] || structuralMap[base]
          || baseAliases.map(a => (nameToId[a] || structuralMap[a])
            ? { id: (nameToId[a] || structuralMap[a]).id, source: (nameToId[a] || structuralMap[a]).source }
            : null).find(Boolean)
          || this.resolveLearned(base, learnedAliases);
        // 内侧变体：机盖尾盖内侧也含「尾盖」这类子串，必须精确拼接（尾盖内侧）优先于前缀、再优于包含
        const innerCat = baseHit ? findInnerVariant(baseAliases, scopedCategories) : undefined;

        if (combinedId) {
          const cat = categories.find(c => c.id === combinedId);
          result.push({
            categoryId: combinedId,
            matchedName: cat?.name || subject,
            rawText,
            quantity: sanitizeCount(piece.quantityOverride ?? Number(item.quantity)),
            newPartQuantity: sanitizeCount0(piece.newPartOverride ?? Number(item.newPartQuantity)),
            matched: true,
            matchSource: 'exact',
            replacement,
          });
          continue;
        }
        if (innerCat && baseHit) {
          for (const part of [{ hit: baseHit, cat: categories.find(c => c.id === baseHit.id) }, { hit: { id: innerCat.id, source: 'both-sides' as const }, cat: innerCat }]) {
            const addition = newPartAdditionById[part.hit.id] || 0;
            result.push({
              categoryId: part.hit.id,
              matchedName: part.cat?.name || part.hit.id,
              rawText,
              // 内外合计才是整行幅数（如 后盖1.1+尾盖内侧0.4=1.5），拆分后各记 1
              quantity: 1,
              newPartQuantity: (addition > 0 && isNewPart) ? 1 : 0,
              matched: true,
              matchSource: part.hit.source,
              replacement,
              newPartAddition: addition || undefined,
            });
          }
          continue;
        }
        // 本店既无合并部位也无内侧变体：按基础部位匹配
        subject = base;
      }

      const learned = this.resolveLearned(rawText, learnedAliases);
      // 优先级：人工精确改判 > 系统名/别名/口语简称 > 历史近似写法
      // 模糊命中绝不能覆盖字典里的确定性匹配（例：学过「后内杠」不能抢走「后杠」）
      const hit = (learned?.exact ? learned : null)
        || nameToId[subject]
        || structuralMap[subject]
        || learned;
      let categoryId = hit?.id || '';

      // 更换车门/机盖/尾盖类部件：新件两面都喷，按本店模板表达——
      // ① 有合并部位（机盖里外）→ 单项；② 否则 基础部位 + 内侧部位 自动成对（尾盖内侧/车门内侧…）；
      // ③ 都没有（前后杠）→ 基础部位直接命中，走新件加成。
      // 基础名可能是口语（尾门→后盖），经别名兜底解析；内侧名称各店不同，按模板查找。
      if (replacement && !learned?.exact) {
        const baseAliases = [...new Set([subject, ...(PART_BASE_ALIASES[subject] || [])])];
        const baseId = categoryId
          || baseAliases.map(a => nameToId[a]?.id || structuralMap[a]?.id).find(Boolean)
          || '';
        if (baseId) {
          const combinedId = baseAliases
            .map(a => nameToId[`${a}里外`]?.id || nameToId[`${a}内外`]?.id)
            .find(Boolean);
          const baseAddition = newPartAdditionById[baseId] || 0;
          const newPartCount = baseAddition > 0
            ? Math.max(1, sanitizeCount0(piece.newPartOverride ?? Number(item.newPartQuantity)))
            : sanitizeCount0(piece.newPartOverride ?? Number(item.newPartQuantity));
          if (combinedId) {
            const cat = categories.find(c => c.id === combinedId);
            result.push({
              categoryId: combinedId,
              matchedName: cat?.name || subject,
              rawText,
              quantity: sanitizeCount(piece.quantityOverride ?? Number(item.quantity)),
              newPartQuantity: newPartCount,
              matched: true,
              matchSource: 'replacement-inner',
              replacement,
              newPartAddition: (newPartAdditionById[combinedId] || 0) || undefined,
            });
            continue;
          }
          const innerCat = findInnerVariant(baseAliases, scopedCategories);
          if (innerCat && innerCat.id !== baseId) {
            result.push({
              categoryId: baseId,
              matchedName: categories.find(c => c.id === baseId)?.name || subject,
              rawText,
              quantity: sanitizeCount(piece.quantityOverride ?? Number(item.quantity)),
              newPartQuantity: newPartCount,
              matched: true,
              matchSource: hit?.source || 'none',
              replacement,
              newPartAddition: baseAddition || undefined,
            });
            result.push({
              categoryId: innerCat.id,
              matchedName: innerCat.name,
              rawText,
              quantity: 1,
              newPartQuantity: 0,
              matched: true,
              matchSource: 'replacement-inner',
              replacement,
            });
            continue;
          }
          // 无内外表达：按基础部位正常输出（下方通用逻辑，含新件加成）
          if (!categoryId)
            categoryId = baseId;
        }
      }

      // 其余更换件：本店模板存在内侧/里外变体但无法确定归属时，给出参考部位人工点选；
      // 变体名称各店不同，选完按店记住，下次同原文直接命中
      const variants = replacement && !learned?.exact
        ? replacementSuggestions(subject, suggestionPool, frequencies, (nameToId[subject] || structuralMap[subject])?.id)
        : [];
      if (variants.length > 0) categoryId = '';

      const cat = categoryId ? categories.find(c => c.id === categoryId) : undefined;
      // 新件加成只认本店模板配置：讯锐「前后杠/车门」0.1、宏现无加成，绝不写死
      const addition = categoryId ? (newPartAdditionById[categoryId] || 0) : 0;
      const output: OcrItem = {
        categoryId: categoryId || undefined,
        // 拆行后模型的 matchedName 只对整句里的某一个部位有效，不能复制到其他片段
        matchedName: cat?.name || subject,
        rawText,
        quantity: sanitizeCount(piece.quantityOverride ?? Number(item.quantity)),
        newPartQuantity: (addition > 0 && isNewPart)
          ? Math.max(1, sanitizeCount0(piece.newPartOverride ?? Number(item.newPartQuantity)))
          : sanitizeCount0(piece.newPartOverride ?? Number(item.newPartQuantity)),
        matched: !!categoryId,
        matchSource: categoryId ? (hit?.source || 'none') : 'none',
        replacement,
        newPartAddition: addition || undefined,
      };

      if (variants.length > 0) {
        output.suggestions = variants;
      }
      else if (!categoryId) {
        output.suggestions = inferPartSuggestions({
          text: subject,
          categories: suggestionPool,
          frequencies,
          learnedAliases,
        });
      }
      result.push(output);
    }

    // 模型会重复输出同一部位（实测同一张图给 5 项，其中「后杠」「后围板」各重复一次），
    // 按「归一化原文 + 部位」去重，避免候选清单里出现两行一模一样的待确认项；
    // 另：更换件与普通喷漆指同一部位时（「更换前杠」+「喷漆前杠」），保留更换件
    // （带新件加成/内侧部位）、去掉普通项；两个都不是更换件（「左后叶」+「右后叶」）
    // → 都保留，由工作台按部位合并数量。
    const seen = new Set<string>();
    const catHasReplacement = new Map<string, boolean>();
    for (const item of result) {
      if (!item.categoryId)
        continue
      catHasReplacement.set(item.categoryId, (catHasReplacement.get(item.categoryId) || false) || !!item.replacement)
    }
    const catCount = new Map<string, number>();
    for (const item of result) {
      if (!item.categoryId)
        continue
      catCount.set(item.categoryId, (catCount.get(item.categoryId) || 0) + 1)
    }
    return result.filter((item) => {
      const key = `${normalizePartText(item.rawText)}|${item.categoryId || ''}`;
      if (seen.has(key)) return false;
      seen.add(key);
      if (item.categoryId
        && catHasReplacement.get(item.categoryId)
        && !item.replacement
        && (catCount.get(item.categoryId) || 0) > 1) {
        return false;
      }
      return true;
    });
  }

  /** 历史学习命中：精确 → 归一化精确 → 学过原文作为子串（长词优先）→ 极近似的错字写法。
   *  exact=false 表示只是「像」，不能压过系统名/别名/口语简称等确定性命中。 */
  private resolveLearned(
    text: string,
    aliases: Record<string, string>,
  ): { id: string, source: OcrMatchSource, exact: boolean } | null {
    const norm = normalizePartText(text);
    if (aliases[text]) return { id: aliases[text], source: 'learned', exact: true };
    if (aliases[norm]) return { id: aliases[norm], source: 'learned', exact: true };

    const keys = Object.keys(aliases).sort((a, b) => b.length - a.length);
    for (const key of keys) {
      const learnedNorm = normalizePartText(key);
      if (learnedNorm.length >= 2
        && norm.includes(learnedNorm)
        && learnedNorm.length / norm.length >= 0.5) {
        return { id: aliases[key], source: 'learned-fuzzy', exact: false };
      }
    }
    // 只允许「长度相近且几乎同字」的 OCR 错字，阈值过松会吞掉「后杠」这类短简称
    for (const key of keys) {
      const learnedNorm = normalizePartText(key);
      if (learnedNorm.length >= 3
        && Math.abs(learnedNorm.length - norm.length) <= 1
        && partSimilarity(norm, learnedNorm) >= 0.85) {
        return { id: aliases[key], source: 'learned-fuzzy', exact: false };
      }
    }
    return null;
  }

  /** 把模型偶尔合并成一条的整行原文拆成多部位：
   *  ① 优先按标点切（喷漆后盖，后杠，后内杠，后围板 → 4 项）；
   *  ② 无标点时用部位词典扫描命中位置切，避免模型漏写标点；
   *  ③ 切完去掉「喷漆/更换」等动作前缀，保留原文片段供人工核对。 */
  private splitItemText(rawText: string, dict: string[]): string[] {
    const text = rawText.trim();
    if (!text)
      return [];
    const segments = text
      .split(/[,，、;；/／]+/)
      .map(s => s.replace(PART_NOISE_RE, '').trim())
      .filter(Boolean);
    if (segments.length >= 2)
      return segments;

    const hits: { pos: number, name: string }[] = [];
    for (const name of dict) {
      if (!name)
        continue;
      let from = 0;
      let pos = text.indexOf(name, from);
      while (pos >= 0) {
        hits.push({ pos, name });
        from = pos + name.length;
        pos = text.indexOf(name, from);
      }
    }
    if (hits.length >= 2) {
      hits.sort((a, b) => a.pos - b.pos || b.name.length - a.name.length);
      // 贪心取不重叠的最长命中，避免「后盖」和「后盖里外」同时入选
      const picked: { pos: number, name: string }[] = [];
      for (const hit of hits) {
        const last = picked[picked.length - 1];
        if (!last || hit.pos >= last.pos + last.name.length)
          picked.push(hit);
      }
      if (picked.length >= 2) {
        const parts = picked.map(h => h.name);
        // 无标点连写时把「更换/新」还给第一个部位，避免丢失更换语义
        const prefix = text.match(/^(更换|换新|拆换|换|新)/)?.[0] || '';
        if (prefix && parts[0]) parts[0] = prefix + parts[0];
        return parts;
      }
    }
    return [text.replace(PART_NOISE_RE, '').trim() || text];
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
      result.brand = llmBrand || this.inferBrand(result.carModel);
    } else {
      // auto（默认）：优先归一化后的OCR品牌，仍缺失则按车型反推
      result.brand = llmBrand || this.inferBrand(result.carModel);
    }

    return result;
  }

  /** 按车型名反推品牌（覆盖常见国产品牌，用于图片无品牌栏的场景） */
  private inferBrand(carModel: string): string {
    const m = (carModel || '').trim();
    if (!m) return '';
    const map: Array<[string[], string]> = [
      [['宋', '汉', '唐', '元', '秦', '海豹', '海豚', '驱逐舰', '护卫舰', '腾势', '仰望', '方程豹', 'f0', 'f3', 'e6', '王朝', '比亚迪'], '比亚迪'],
      [['凯美瑞', '汉兰达', '卡罗拉', '亚洲龙', '荣放', 'rav4', '威兰达', '雷凌', '丰田'], '丰田'],
      [['雅阁', 'crv', '飞度', '思域', '冠道', '本田', '皓影'], '本田'],
      [['轩逸', '天籁', '奇骏', '逍客', '日产', '骐达'], '日产'],
      [['朗逸', '帕萨特', '迈腾', '速腾', '宝来', '大众', '途观', '探岳'], '大众'],
      [['哈弗', 'h6', '魏', '坦克', '欧拉', '长城'], '长城'],
      [['博越', '星越', '缤越', '帝豪', '吉利', '领克', '银河'], '吉利'],
      [['cs', 'univ', '逸动', '长安', '深蓝', '启源'], '长安'],
      [['宏光', '五菱'], '五菱'],
      [['昂科威', '微蓝', '英朗', '威朗', '君威', '君越', '昂科拉', 'gl8', '别克'], '别克'],
      [['科鲁泽', '迈锐宝', '探界者', '科沃兹', '赛欧', '雪佛兰'], '雪佛兰'],
      [['埃安', 'aion', '传祺', 'gs', '广汽'], '广汽'],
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

  private normalizeDateFormat(dateStr: string): string {
    const trimmed = dateStr.trim();
    if (!trimmed) return '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
    const match = trimmed.match(/(\d{4})[.\/年-](\d{1,2})[.\/月-](\d{1,2})/);
    if (match) {
      const [, y, m, d] = match;
      return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
    }
    if (/^\d{8}$/.test(trimmed)) {
      return `${trimmed.slice(0, 4)}-${trimmed.slice(4, 6)}-${trimmed.slice(6, 8)}`;
    }
    return trimmed;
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
