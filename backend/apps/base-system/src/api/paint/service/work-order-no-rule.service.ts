import { Injectable } from '@nestjs/common';
import { PrismaService } from '@lib/shared/prisma/prisma.service';

export interface OrderNoRule {
  pattern: string;
  length: number;
  description?: string;
}

/** 通用 OCR 易混淆字符替换表 */
export const DEFAULT_OCR_SUBSTITUTIONS: Record<string, string[]> = {
  '0': ['O'],
  'O': ['0'],
  'o': ['0'],
  '1': ['I', 'l'],
  'I': ['1', 'l'],
  'i': ['1', 'l'],
  'l': ['1', 'I'],
  '2': ['Z'],
  'Z': ['2', 'B'],
  'z': ['2'],
  '5': ['S'],
  'S': ['5'],
  's': ['5'],
  '8': ['B'],
  'B': ['8', 'Z'],
  'b': ['8'],
  '6': ['G'],
  'G': ['6'],
  'g': ['6'],
};

@Injectable()
export class WorkOrderNoRuleService {
  constructor(private readonly prisma: PrismaService) {}

  /** 获取门店工单号规则 */
  async getRules(shopId: string): Promise<OrderNoRule[]> {
    const shop = await this.prisma.paintShop.findUnique({
      where: { id: shopId },
      select: { orderNoRules: true },
    });
    if (!shop?.orderNoRules) return [];
    try {
      const parsed = JSON.parse(shop.orderNoRules);
      return Array.isArray(parsed) ? parsed.filter(this.isValidRule) : [];
    } catch {
      return [];
    }
  }

  /** 保存门店工单号规则 */
  async saveRules(shopId: string, rules: OrderNoRule[]) {
    return this.prisma.paintShop.update({
      where: { id: shopId },
      data: { orderNoRules: JSON.stringify(rules) },
    });
  }

  /** 基于已结算工单分析并生成规则 */
  async analyzeAndSaveRules(shopId: string): Promise<OrderNoRule[]> {
    const orders = await this.prisma.paintWorkOrder.findMany({
      where: { shopId, status: 'SETTLED' },
      select: { orderNo: true },
    });

    const orderNos = orders
      .map(o => o.orderNo?.trim().toUpperCase())
      .filter((o): o is string => !!o && o.length >= 4);

    const rules = this.generateRules(orderNos);
    await this.saveRules(shopId, rules);
    return rules;
  }

  /** 校验工单号是否符合规则 */
  validate(orderNo: string, rules: OrderNoRule[]): { valid: boolean; matchedRule?: OrderNoRule } {
    if (!orderNo) return { valid: false };
    const upper = orderNo.trim().toUpperCase();
    for (const rule of rules) {
      const regex = new RegExp(`^${rule.pattern}$`);
      if (regex.test(upper)) return { valid: true, matchedRule: rule };
    }
    return { valid: false };
  }

  /**
   * 对 OCR 识别出的工单号进行纠正
   * @returns 原始值、是否有效、候选列表（按匹配规则优先）
   */
  correct(orderNo: string, rules: OrderNoRule[], substitutions = DEFAULT_OCR_SUBSTITUTIONS) {
    if (!orderNo) {
      return { original: '', valid: false, candidates: [] as string[] };
    }

    const original = orderNo.trim().toUpperCase();
    const { valid, matchedRule } = this.validate(original, rules);
    if (valid) {
      return { original, valid: true, matchedRule, candidates: [] as string[] };
    }

    // 优先：长字面前缀吸附对齐（O→0、Z→2、B→8 这类单点误读必中）
    const candidates = this.snapCandidates(original, rules);
    if (candidates.length > 0) {
      return { original, valid: false, candidates };
    }

    const fallback = this.generateCandidates(original, rules, substitutions);
    return { original, valid: false, candidates: fallback };
  }

  /** 把正则 pattern 解析为逐位标记：字面量位 / 字符类位 */
  private parsePatternTokens(pattern: string): Array<{ literal?: string; cls?: string }> {
    const tokens: Array<{ literal?: string; cls?: string }> = [];
    let i = 0;
    while (i < pattern.length) {
      if (pattern[i] === '[') {
        const end = pattern.indexOf(']', i);
        if (end < 0) return [];
        tokens.push({ cls: pattern.slice(i, end + 1) });
        i = end + 1;
      } else if (pattern[i] === '\\') {
        tokens.push({ literal: pattern[i + 1] });
        i += 2;
      } else {
        tokens.push({ literal: pattern[i] });
        i += 1;
      }
    }
    return tokens;
  }

  /** 长字面前缀吸附：识别串与规则模板逐位对齐（长度必须一致），
   *  字面位不一致的（O 被读成 0、Z 被读成 2 等）直接吸附为规则字符，至多容忍 3 位。 */
  private snapCandidates(orderNo: string, rules: OrderNoRule[]): string[] {
    const upper = orderNo.trim().toUpperCase();
    const results = new Set<string>();
    for (const rule of rules) {
      const tokens = this.parsePatternTokens(rule.pattern);
      if (tokens.length !== upper.length) continue;
      let mismatch = 0;
      let broken = false;
      const chars = upper.split('');
      for (let i = 0; i < tokens.length; i++) {
        const t = tokens[i];
        if (t.literal !== undefined) {
          if (chars[i] !== t.literal) {
            chars[i] = t.literal;
            mismatch++;
          }
        } else if (t.cls && !new RegExp(`^${t.cls}$`).test(chars[i])) {
          broken = true;
          break;
        }
      }
      if (broken || mismatch === 0 || mismatch > 3) continue;
      const candidate = chars.join('');
      if (this.validate(candidate, rules).valid) {
        results.add(candidate);
      }
    }
    return Array.from(results);
  }

  private generateCandidates(orderNo: string, rules: OrderNoRule[], substitutions: Record<string, string[]>): string[] {
    const results = new Set<string>();

    // 只处理存在易混淆字符的位置
    const ambiguousPositions: number[] = [];
    for (let i = 0; i < orderNo.length; i++) {
      if (substitutions[orderNo[i]]?.length) ambiguousPositions.push(i);
    }

    // 如果歧义位置太多，只处理前 8 个，避免组合爆炸
    const positions = ambiguousPositions.slice(0, 8);
    if (positions.length === 0) return [];

    // 生成所有替换组合（最多 2^5 = 32 种）
    const total = 1 << positions.length;
    for (let mask = 1; mask < total; mask++) {
      const chars = orderNo.split('');
      for (let i = 0; i < positions.length; i++) {
        if ((mask >> i) & 1) {
          const pos = positions[i];
          const subs = substitutions[chars[pos]];
          chars[pos] = subs[0]; // 取第一个候选
        }
      }
      const candidate = chars.join('');
      if (this.validate(candidate, rules).valid) {
        results.add(candidate);
      }
    }

    return Array.from(results).slice(0, 10);
  }

  private generateRules(orderNos: string[]): OrderNoRule[] {
    if (orderNos.length === 0) return [];

    // 按长度分组
    const lengthMap = new Map<number, string[]>();
    for (const no of orderNos) {
      const list = lengthMap.get(no.length) || [];
      list.push(no);
      lengthMap.set(no.length, list);
    }

    // 保留所有出现过的长度（避免遗漏少见的工单号格式）
    // 过滤掉极端长度，防止错误数据干扰
    const sorted = Array.from(lengthMap.entries())
      .filter(([length]) => length >= 4 && length <= 50)
      .sort((a, b) => b[1].length - a[1].length);

    return sorted.map(([length, samples]) => {
      const pattern = this.buildPattern(samples);
      return {
        pattern,
        length,
        description: `基于 ${samples.length} 条已结算工单生成`,
      };
    });
  }

  private buildPattern(samples: string[]): string {
    if (samples.length === 0) return '';
    const length = samples[0].length;
    const charsAtPos: string[][] = Array.from({ length }, () => []);

    for (const sample of samples) {
      for (let i = 0; i < length; i++) {
        charsAtPos[i].push(sample[i]);
      }
    }

    return charsAtPos
      .map(chars => {
        const unique = Array.from(new Set(chars));
        if (unique.length === 1) return this.escapeRegex(unique[0]);
        const hasLetter = unique.some(c => /[A-Z]/.test(c));
        const hasDigit = unique.some(c => /[0-9]/.test(c));
        if (hasLetter && hasDigit) return '[A-Z0-9]';
        if (hasLetter) return '[A-Z]';
        return '[0-9]';
      })
      .join('');
  }

  private escapeRegex(char: string): string {
    return /[.*+?^${}()|[\]\\]/.test(char) ? `\\${char}` : char;
  }

  private isValidRule(rule: any): rule is OrderNoRule {
    return rule && typeof rule.pattern === 'string' && typeof rule.length === 'number';
  }
}
