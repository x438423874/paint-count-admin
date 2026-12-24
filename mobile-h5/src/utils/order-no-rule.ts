import type { OrderNoRule } from '@/api/paint'

/** pattern 解析后的 token */
interface PatternToken {
  type: 'literal' | 'class'
  char?: string // literal 时
  classType?: 'letter' | 'digit' | 'alphanumeric' // class 时
  raw: string
  position: number // 0-based 逻辑位置
}

/**
 * 解析 pattern 字符串为 token 数组
 * pattern 格式如 "XA[0-9][0-9][0-9][A-Z][A-Z]" 或 "[A-Z][A-Z]\\-[0-9][0-9][0-9][0-9]"
 */
function parsePattern(pattern: string): PatternToken[] {
  const tokens: PatternToken[] = []
  let position = 0
  let i = 0

  while (i < pattern.length) {
    if (pattern[i] === '[') {
      // 字符类：扫描到 ']' 结束
      const j = pattern.indexOf(']', i)
      if (j === -1)
        break // 不应发生
      const raw = pattern.substring(i, j + 1)
      // 判断 classType
      const hasLetter = /[A-Z]/.test(raw)
      const hasDigit = /\d/.test(raw)
      let classType: 'letter' | 'digit' | 'alphanumeric'
      if (hasLetter && hasDigit)
        classType = 'alphanumeric'
      else if (hasLetter)
        classType = 'letter'
      else classType = 'digit'

      tokens.push({ type: 'class', classType, raw, position })
      position++
      i = j + 1
    }
    else if (pattern[i] === '\\' && i + 1 < pattern.length) {
      // 转义字面量（如 \\- 表示 '-'）
      tokens.push({ type: 'literal', char: pattern[i + 1], raw: pattern.substring(i, i + 2), position })
      position++
      i += 2
    }
    else {
      // 普通字面量字符
      tokens.push({ type: 'literal', char: pattern[i], raw: pattern[i], position })
      position++
      i++
    }
  }

  return tokens
}

/** 描述字符类型 */
function describeCharType(char: string): string {
  if (/\d/.test(char))
    return '数字'
  if (/[a-z]/.test(char))
    return '小写字母'
  if (/[A-Z]/.test(char))
    return '字母'
  if (/[\u4E00-\u9FFF]/.test(char))
    return '中文'
  return '特殊字符'
}

/** 描述期望类型的中文 */
function describeExpectedType(classType: 'letter' | 'digit' | 'alphanumeric'): string {
  switch (classType) {
    case 'letter': return '字母'
    case 'digit': return '数字'
    case 'alphanumeric': return '字母或数字'
  }
}

/**
 * 分析工单号与规则的逐位差异，返回具体错误消息数组
 * @param orderNo 已 trim 且 toUpperCase 的工单号
 * @param rules 工单号规则列表
 * @returns 错误消息数组，最多 5 条
 */
export function analyzeOrderNoErrors(orderNo: string, rules: OrderNoRule[]): string[] {
  if (!orderNo || rules.length === 0)
    return []

  const upper = orderNo.trim().toUpperCase()
  const errors: string[] = []

  // 优先选择长度匹配的规则
  let rule = rules.find(r => r.length === upper.length)
  if (!rule)
    rule = rules[0]

  const tokens = parsePattern(rule.pattern)

  // 长度校验
  if (upper.length < rule.length) {
    errors.push(`工单号长度不足，应为${rule.length}位，当前仅${upper.length}位`)
  }
  else if (upper.length > rule.length) {
    errors.push(`工单号长度超出，应为${rule.length}位，当前有${upper.length}位`)
  }

  // 逐位校验（最多校验到 tokens 覆盖的范围）
  const checkCount = Math.min(upper.length, tokens.length)
  let positionErrors = 0

  for (let i = 0; i < checkCount; i++) {
    const token = tokens[i]
    const char = upper[i]

    if (token.type === 'literal') {
      if (char !== token.char!.toUpperCase()) {
        const charDesc = describeCharType(char)
        errors.push(`第${i + 1}位应为${token.char}，但输入了${charDesc === '特殊字符' || charDesc === '中文' ? charDesc : charDesc + char}`)
        positionErrors++
      }
    }
    else {
      // class 类型
      const classType = token.classType!
      let matches = false
      switch (classType) {
        case 'letter':
          matches = /[A-Z]/.test(char)
          break
        case 'digit':
          matches = /\d/.test(char)
          break
        case 'alphanumeric':
          matches = /[A-Z0-9]/.test(char)
          break
      }
      if (!matches) {
        const expected = describeExpectedType(classType)
        const charDesc = describeCharType(char)
        errors.push(`第${i + 1}位应为${expected}，但输入了${charDesc}${char}`)
        positionErrors++
      }
    }

    // 最多报告 5 个位置错误
    if (positionErrors >= 5)
      break
  }

  return errors
}

/** OCR 易混淆字符映射（大写输入 → 可能被误读成的字符） */
const CONFUSABLE_MAP: Record<string, string[]> = {
  0: ['O', 'Q', 'D'],
  O: ['0'],
  Q: ['0'],
  D: ['0'],
  1: ['I', 'L'],
  I: ['1', 'L'],
  L: ['1', 'I'],
  2: ['Z'],
  Z: ['2'],
  5: ['S'],
  S: ['5'],
  8: ['B'],
  B: ['8'],
  6: ['G'],
  G: ['6'],
}

/**
 * 将输入串按规则模板逐位对齐，仅修正可确定的 OCR 误读：
 * - 字面位：输入是期望字符的易混淆字符（O/0、I/1 等）直接吸附为字面字符；非混淆差异按「盲吸附」计入，最多容忍 2 位
 * - 字符类位：输入不符合字符类时，只尝试易混淆映射中能落入该类字符的替换（O→0、S→5 等），无法确定则放弃该规则
 * 相比枚举组合替换，不受易混淆字符数量与位置限制，21 位长工单号也能稳定命中。
 */
function alignOrderNoToRule(upper: string, rule: OrderNoRule): string | null {
  const tokens = parsePattern(rule.pattern)
  if (tokens.length !== upper.length)
    return null
  const chars = upper.split('')
  let changes = 0
  let blindSnaps = 0
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    const ch = chars[i]
    if (token.type === 'literal') {
      const expected = (token.char || '').toUpperCase()
      if (ch === expected)
        continue
      const confusable = CONFUSABLE_MAP[ch]?.includes(expected)
      if (!confusable) {
        blindSnaps++
        if (blindSnaps > 2)
          return null
      }
      chars[i] = expected
      changes++
    }
    else {
      if (new RegExp(`^${token.raw}$`).test(ch))
        continue
      const replacement = (CONFUSABLE_MAP[ch] || []).find(c => new RegExp(`^${token.raw}$`).test(c))
      if (!replacement)
        return null
      chars[i] = replacement
      changes++
    }
  }
  if (changes === 0 || changes > 5)
    return null
  const candidate = chars.join('')
  return new RegExp(`^${rule.pattern}$`).test(candidate) ? candidate : null
}

/** 按易混淆字符（O/0、I/1、B/8 等）与规则模板生成工单号候选值，按修正位数升序返回最多 5 个 */
export function generateOrderNoCandidates(orderNo: string, rules: OrderNoRule[]): string[] {
  const upper = orderNo.trim().toUpperCase()
  if (!upper || rules.length === 0)
    return []
  const scored: { value: string, changes: number }[] = []
  const seen = new Set<string>()
  for (const rule of rules) {
    const candidate = alignOrderNoToRule(upper, rule)
    if (!candidate || seen.has(candidate))
      continue
    seen.add(candidate)
    const changes = candidate.split('').filter((c, i) => c !== upper[i]).length
    scored.push({ value: candidate, changes })
  }
  return scored.sort((a, b) => a.changes - b.changes).slice(0, 5).map(item => item.value)
}

export interface OrderNoValidationResult {
  valid: boolean
  message: string
  candidates: string[]
}

/** 实时校验工单号并生成候选修正值；无规则或空值视为合法（由后端自动生成/校验） */
export function validateOrderNo(orderNo: string, rules: OrderNoRule[]): OrderNoValidationResult {
  if (!orderNo || !orderNo.trim() || rules.length === 0) {
    return { valid: true, message: '', candidates: [] }
  }
  const upper = orderNo.trim().toUpperCase()
  for (const rule of rules) {
    try {
      const regex = new RegExp(`^${rule.pattern}$`)
      if (regex.test(upper))
        return { valid: true, message: '', candidates: [] }
    }
    catch {
      continue
    }
  }
  const candidates = generateOrderNoCandidates(upper, rules)
  const errors = analyzeOrderNoErrors(upper, rules)
  const message = errors.length > 0
    ? errors.join('；')
    : `工单号不符合门店规则（长度应为 ${rules.map(r => r.length).join('/')}）`
  return { valid: false, message, candidates }
}
