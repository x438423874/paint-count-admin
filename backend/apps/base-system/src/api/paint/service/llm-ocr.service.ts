import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'crypto';
import { Jimp } from 'jimp';

export interface LlmOcrItem {
  matchedName: string;   // 匹配到的系统部位名（匹配不到时为空字符串）
  rawText: string;        // 图片上的原始文字（行级原文，拆分由后端完成）
  quantity: number;       // 数量
  newPartQuantity: number; // 新件数量
}

export interface LlmOcrResult {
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
  /** 喷漆清单逐行原文（模型只负责抄写，拆分/匹配由后端词典完成） */
  paintLines: string[];
  /** 维修项目区域其他行原文（用于「更换XX」跨行关联新件/内侧） */
  repairLines: string[];
  /** 页面表头标题原文（用于工单样式匹配） */
  sheetTitle: string;
  items: LlmOcrItem[];
}

export interface CategoryContext {
  name: string;
  alias?: string | null;
  code: string;
}

export type OcrMode = 'basic' | 'items' | 'all';

@Injectable()
export class LlmOcrService {
  private readonly logger = new Logger(LlmOcrService.name);
  private readonly apiUrl: string;
  private readonly apiKey: string;
  private readonly model: string;
  /** M4 等推理模型强制开启思考，不接受 thinking:disabled；需改用 reasoning_effort */
  private readonly alwaysReason: boolean;
  private readonly reasoningEffort: string;
  private readonly timeoutMs: number;
  private readonly cacheTtlMs: number;
  private readonly downgradeOnFail: boolean;
  private readonly maxPixelWidth: number;
  /** 主模型抄写失败/漏抄时的兜底模型（默认 M4 推理模型，仅空结果时才调用，控制成本） */
  private readonly fallbackModel: string;
  /** 内容寻址缓存：key=sha256(buffer)+mode，value=识别结果与过期时间。
   *  说明：LLM 原始输出(含 matchedName)仅依赖图片内容与 mode；门店类别匹配在 OcrService 按当前 shop 重新进行，
   *  故以 buffer+mode 作为缓存键是语义安全的——重复上传/重试可零成本复用结果。单实例有效，多实例建议换 Redis。 */
  private readonly cache = new Map<string, { value: LlmOcrResult; expires: number }>();

  constructor(private readonly configService: ConfigService) {
    this.apiUrl = this.configService.get<string>('LLM_OCR_API_URL') || 'https://api.minimaxi.com/v1/chat/completions';
    // 安全红线：API Key 仅允许从环境变量注入，禁止在源码中硬编码回退值。
    // 缺失时快速失败，避免静默使用泄露的密钥或让 OCR 在不可预期状态下运行。
    const apiKey = this.configService.get<string>('LLM_OCR_API_KEY');
    if (!apiKey) {
      throw new Error(
        '[LlmOcrService] 未配置 LLM_OCR_API_KEY 环境变量，OCR 功能不可用。请将密钥放入 .env（该文件不得提交进版本库）。',
      );
    }
    this.apiKey = apiKey;
    this.model = this.configService.get<string>('LLM_OCR_MODEL') || 'MiniMax-M3';
    // M4 官方 API 恒开启推理：传 thinking:disabled 会 400，且 max_completion_tokens 需含推理 token
    this.alwaysReason = /M4/i.test(this.model);
    this.reasoningEffort = this.configService.get<string>('LLM_OCR_REASONING_EFFORT') || 'low';
    // M4-low 实测 21~33s、medium 约 60s；默认超时按模型给足余量，也可由 .env 覆盖
    this.timeoutMs = Number(this.configService.get<string>('LLM_OCR_TIMEOUT_MS'))
      || (this.alwaysReason ? 180000 : 60000);
    this.cacheTtlMs = Number(this.configService.get<string>('LLM_OCR_CACHE_TTL_MS')) || 24 * 60 * 60 * 1000;
    this.downgradeOnFail = this.configService.get<string>('LLM_OCR_DOWNGRADE_ON_FAIL') === 'true';
    // 发送前降采样长边（视觉 token 按图片分辨率计费，缩小长边可显著降低成本）。
    // 0/未配置 = 原样发送。建议 1280~1600 之间取值，需用真实工单照片验证识别质量后再启用。
    this.maxPixelWidth = Number(this.configService.get<string>('LLM_OCR_MAX_WIDTH')) || 0;
    this.fallbackModel = this.configService.get<string>('LLM_OCR_FALLBACK_MODEL') || 'MiniMax-M4';
    this.logger.log(`OCR配置: apiUrl=${this.apiUrl}, model=${this.model}, ${this.alwaysReason ? `推理=${this.reasoningEffort}` : '推理=关闭'}, fallback=${this.fallbackModel}, timeout=${this.timeoutMs}ms, cacheTtl=${this.cacheTtlMs}ms, downgradeOnFail=${this.downgradeOnFail}, maxPixelWidth=${this.maxPixelWidth || '关闭'}`);
  }

  async recognize(imageBuffer: Buffer, _categories?: CategoryContext[], mode: OcrMode = 'all'): Promise<LlmOcrResult> {
    const cacheKey = this.buildCacheKey(imageBuffer, mode);
    const cached = this.getFromCache(cacheKey);
    if (cached) {
      this.logger.log(`OCR命中内容缓存(免外部调用): mode=${mode}`);
      return cached;
    }

    try {
      // 分阶段识别（成本从低到高）：
      // ① 主模型（M3，便宜快速）抄写 → ② 主模型重试一次（偶发偷懒）
      // → ③ 兜底模型（M4 推理，贵但强）→ ④ 方向检测+旋转（横放/倒放）
      // 任一阶段抄到喷漆行即返回；避免对同一输入反复空转
      let result: LlmOcrResult | null = null;
      let lastError: unknown = null;

      // ① 主模型抄写（单次，解析失败不重试同输入）
      try {
        result = await this.callLlm(imageBuffer, _categories, mode);
      } catch (e) {
        lastError = e;
        this.logger.warn(`OCR主模型抄写失败: ${e instanceof Error ? e.message : e}，进入兜底流程`);
      }

      // ② 主模型成功但没抄到喷漆行（偶发偷懒）→ 主模型重试一次
      if (result && mode !== 'basic' && result.paintLines.length === 0) {
        this.logger.warn(`OCR(${mode})未抄写到喷漆行，主模型重试一次`);
        try {
          const retry = await this.callLlm(imageBuffer, _categories, mode);
          if (retry.paintLines.length > 0) result = retry;
        } catch (e) {
          this.logger.warn(`OCR主模型重试仍失败: ${e instanceof Error ? e.message : e}`);
        }
      }

      // ③ 兜底模型（M4 推理）：主模型两次都没抄到喷漆行时才调用
      if (mode !== 'basic' && (!result || result.paintLines.length === 0)) {
        this.logger.warn(`OCR(${mode})主模型未抄到喷漆行，改用兜底模型 ${this.fallbackModel}`);
        try {
          const fallback = await this.callLlm(imageBuffer, _categories, mode, this.fallbackModel);
          if (fallback.paintLines.length > 0 || !result) {
            this.logger.log(`兜底模型识别成功（喷漆行 ${fallback.paintLines.length} 条）`);
            result = fallback;
          }
        } catch (e) {
          this.logger.warn(`OCR兜底模型识别失败: ${e instanceof Error ? e.message : e}`);
        }
      }

      // ④ 仍无喷漆行：疑似图片横放/倒放（EXIF 缺失时无法自动纠正），检测方向并旋转后重试
      if (mode !== 'basic' && (!result || result.paintLines.length === 0)) {
        const rotation = await this.detectTextRotation(imageBuffer);
        if (rotation) {
          this.logger.warn(`OCR检测到图片需顺时针旋转${rotation}°才正，旋转后重试`);
          const rotated = await this.rotateImage(imageBuffer, rotation);
          try {
            const rotatedResult = await this.callLlm(rotated, _categories, mode, this.fallbackModel);
            if (rotatedResult.paintLines.length > 0 || !result) {
              this.logger.log(`旋转${rotation}°后识别成功（喷漆行 ${rotatedResult.paintLines.length} 条）`);
              result = rotatedResult;
            }
          } catch (e) {
            this.logger.warn(`旋转后识别失败: ${e instanceof Error ? e.message : e}`);
          }
        }
      }

      if (!result) {
        throw lastError ?? new Error('大模型OCR识别失败');
      }
      this.setCache(cacheKey, result);
      return result;
    } catch (e) {
      // 降级：all 模式整体失败时，退化为仅基础资料，至少保留车牌/工单号等关键字段，避免整单创建失败
      if (this.downgradeOnFail && mode === 'all') {
        this.logger.warn(`OCR(all)失败，降级为 basic 模式: ${e instanceof Error ? e.message : e}`);
        const basic = await this.callWithRetry(() => this.callLlm(imageBuffer, _categories, 'basic'));
        const basicKey = this.buildCacheKey(imageBuffer, 'basic');
        this.setCache(basicKey, basic);
        return basic;
      }
      throw e;
    }
  }

  /** 单次调用大模型（无缓存、无重试），仅在 recognize 内被调用。
   *  modelOverride：兜底阶段用更强的模型（M4 推理）重试同一张图。 */
  private async callLlm(imageBuffer: Buffer, categories: CategoryContext[] | undefined, mode: OcrMode = 'all', modelOverride?: string): Promise<LlmOcrResult> {
    const model = modelOverride || this.model;
    const useReasoning = /M4/i.test(model);
    const payloadBuffer = await this.downscaleForLlm(imageBuffer);
    const base64 = `data:image/jpeg;base64,${payloadBuffer.toString('base64')}`;

    // 根据模式构建 prompt
    const wantBasic = mode === 'basic' || mode === 'all';
    const wantItems = mode === 'items' || mode === 'all';

    let prompt: string;
    let maxTokens: number;

    if (wantBasic && wantItems) {
      // 全部识别
      prompt = `识别工单图片,返回JSON:\n{"sheetTitle":"","plateNumber":"","orderNo":"","customerName":"","phone":"","carModel":"","carSeries":"","vin":"","brand":"","date":"","paintLines":["喷漆行的原文"],"repairLines":["维修项目区域其他行的原文"]}\n规则:只返回JSON|未识别字段返空串、数组返[]|勿编造|日期YYYY-MM-DD|车牌含省份简称(旧车牌可能仅6位字母数字)|carModel为车型(如宋PLUS DM-i/凯美瑞),carSeries为车系或具体型号|sheetTitle=页面顶部表头标题原文(公司名+单据名,如"佛山市迅锐汽车销售服务有限公司维修工单"/"派工单"),无表头时返回空串|paintLines=喷漆清单每一行的原文,一行一条,原样保留(含"喷漆:"前缀、逗号、括号(内外)、手写数字等),换行断开的部位名先拼回完整行,不要拆分部位、不要翻译,喷漆清单以外的行不要放进来|repairLines=维修项目区域除喷漆行以外的其他行原文(如"更换前杠"/"拆装_后保险杠皮"/"修复左后叶"),同样一行一条原样保留|维修项目区域没有任何喷漆行时paintLines返回[]`;
      maxTokens = 800;
    } else if (wantBasic) {
      // 仅基础资料
      prompt = `识别工单图片,返回JSON:\n{"sheetTitle":"","plateNumber":"","orderNo":"","customerName":"","phone":"","carModel":"","carSeries":"","vin":"","brand":"","date":""}\n规则:只返回JSON|未识别字段返空串|勿编造|日期YYYY-MM-DD|车牌含省份简称(旧车牌可能仅6位字母数字)|carModel为车型(如宋PLUS DM-i/凯美瑞),carSeries为车系或具体型号|sheetTitle=页面顶部表头标题原文(公司名+单据名),无表头时返回空串`;
      maxTokens = 500;
    } else {
      // 仅部位：抄写喷漆清单与维修项目其他行
      prompt = `抄写工单图片"维修项目"表格,返回JSON:\n{"paintLines":["喷漆行的原文"],"repairLines":["维修项目区域其他行的原文"]}\n规则:只返回JSON|数组勿编造,喷漆清单以外不要输出|paintLines=喷漆清单每一行的原文,一行一条,原样保留(含"喷漆:"前缀、逗号、括号(内外)、手写数字等),换行断开的部位名先拼回完整行,不要拆分部位、不要翻译、不要合并不同行|repairLines=维修项目区域除喷漆行以外的其他行原文(如"更换前杠"/"拆装_后保险杠皮"/"修复左后叶"),一行一条原样保留|表格共几行喷漆就输出几条,不得遗漏|没有喷漆行时paintLines返回[]`;
      maxTokens = 600;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await fetch(this.apiUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: [{
            role: 'user',
            content: [
              { type: 'image_url', image_url: { url: base64 } },
              { type: 'text', text: prompt },
            ],
          }],
          temperature: 0.1,
          // 推理模型的额度同时覆盖 reasoning + 最终 JSON，沿用 M3 的 500~800 会被截断
          max_completion_tokens: useReasoning ? Math.max(maxTokens, 6000) : maxTokens,
          ...(useReasoning
            ? { reasoning_effort: this.reasoningEffort }
            : { thinking: { type: 'disabled' } }),
        }),
        signal: controller.signal,
      });

      clearTimeout(timeout);

      if (!response.ok) {
        const errText = await response.text();
        throw new Error(`大模型API错误: ${response.status} ${errText}`);
      }

      const data: any = await response.json();
      const usage = data.usage;
      if (usage) {
        this.logger.log(`OCR用量(${this.model}): prompt=${usage.prompt_tokens} completion=${usage.completion_tokens} total=${usage.total_tokens}`);
      }
      const content = data.choices?.[0]?.message?.content || '';

      // 去除思考过程标签（MiniMax M3 等推理模型可能输出思考内容）
      const cleanedContent = content.replace(/<think>[\s\S]*?<\/think>/g, '').trim();

      // 解析JSON（处理可能被markdown包裹的情况）
      const jsonStr = cleanedContent.replace(/```json\n?/g, '').replace(/```\n?/g, '').trim();
      const parsed = JSON.parse(jsonStr);

      // 喷漆清单逐行（string 或 string[] 都兼容；string 按换行拆）
      const toStringList = (raw: unknown): string[] => {
        if (Array.isArray(raw))
          return raw.map(l => String(l || '').trim()).filter(Boolean);
        if (typeof raw === 'string' && raw.trim())
          return raw.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
        return [];
      };
      let paintLines = toStringList(parsed.paintLines);
      let repairLines = toStringList(parsed.repairLines);

      // 分类纠偏：主模型（M3）偶发把喷漆行错放进 repairLines，按动作词提升回喷漆清单
      const promoted = repairLines.filter(l => /喷漆/.test(l));
      if (promoted.length > 0) {
        paintLines = [...paintLines, ...promoted];
        repairLines = repairLines.filter(l => !/喷漆/.test(l));
      }

      // 模型只负责抄写整行：喷漆行→部位候选；维修行仅用于「更换」跨行关联（新件/内侧）。
      // 兼容旧 items 输出（清单字段缺失但 items 存在时沿用）
      const legacyItems: LlmOcrItem[] = wantItems && Array.isArray(parsed.items)
        ? parsed.items.map((item: any) => ({
            matchedName: item.matchedName || '',
            rawText: item.rawText || '',
            quantity: Number(item.quantity) || 1,
            newPartQuantity: Number(item.newPartQuantity) || 0,
          }))
        : [];
      const items: LlmOcrItem[] = paintLines.length > 0
        ? paintLines.map(line => ({ matchedName: '', rawText: line, quantity: 1, newPartQuantity: 0 }))
        : legacyItems;

      return {
        plateNumber: wantBasic ? (parsed.plateNumber || '') : '',
        orderNo: wantBasic ? (parsed.orderNo || '') : '',
        customerName: wantBasic ? (parsed.customerName || '') : '',
        phone: wantBasic ? (parsed.phone || '') : '',
        carModel: wantBasic ? (parsed.carModel || '') : '',
        carSeries: wantBasic ? (parsed.carSeries || '') : '',
        vin: wantBasic ? (parsed.vin || '') : '',
        brand: wantBasic ? (parsed.brand || '') : '',
        date: wantBasic ? (parsed.date || '') : '',
        rawText: '',  // 不再保存模型原始输出，节省输出 token
        paintLines,
        repairLines,
        sheetTitle: wantBasic ? String(parsed.sheetTitle || '').trim() : '',
        items,
      };
    } catch (e) {
      clearTimeout(timeout);
      this.logger.error(`大模型OCR失败: ${e instanceof Error ? e.message : e}`);
      throw new Error(`大模型OCR识别失败: ${e instanceof Error ? e.message : e}`);
    }
  }

  private buildCacheKey(buffer: Buffer, mode: OcrMode): string {
    // 缓存按图片 + 模式 + 模型隔离：切换模型后不会复用另一个模型的识别结果；
    // v5：主模型 M3 抄写 + M4 兜底（提示词/解析再次调整），旧缓存一律失效
    return `${createHash('sha256').update(buffer).digest('hex')}:${mode}:${this.model}:v5`;
  }

  /** 发送前降采样：仅用于大模型调用的副本，不影响落盘原图（降采样失败时用原图） */
  private async downscaleForLlm(buffer: Buffer): Promise<Buffer> {
    if (!this.maxPixelWidth) return buffer;
    try {
      const image = await Jimp.read(buffer);
      if (image.width <= this.maxPixelWidth) return buffer;
      const before = image.width;
      image.resize({ w: this.maxPixelWidth });
      const out = await image.getBuffer('image/jpeg');
      this.logger.log(`OCR图片降采样: ${before}px → ${this.maxPixelWidth}px（${buffer.length}B → ${out.length}B）`);
      return out;
    } catch (e) {
      this.logger.warn(`OCR图片降采样失败，使用原图: ${e instanceof Error ? e.message : e}`);
      return buffer;
    }
  }

  /** 方向检测用的缩略图（长边压到 720px，省 token） */
  private async downscaleForOrientation(buffer: Buffer): Promise<Buffer> {
    try {
      const image = await Jimp.read(buffer);
      const maxSide = Math.max(image.width, image.height);
      if (maxSide > 720) {
        const scale = 720 / maxSide;
        image.resize({ w: Math.round(image.width * scale), h: Math.round(image.height * scale) });
      }
      return await image.getBuffer('image/jpeg');
    } catch {
      return buffer;
    }
  }

  /** 判断图片文字方向：顺时针旋转多少度才正（0/90/180/270），失败或已正返回 null */
  private async detectTextRotation(buffer: Buffer): Promise<90 | 180 | 270 | null> {
    try {
      const payload = await this.downscaleForOrientation(buffer);
      const base64 = `data:image/jpeg;base64,${payload.toString('base64')}`;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 30000);
      const response = await fetch(this.apiUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: this.model,
          messages: [{
            role: 'user',
            content: [
              { type: 'image_url', image_url: { url: base64 } },
              { type: 'text', text: '判断这张图片里中文文字的方向,返回JSON:\n{"rotation":0}\nrotation=把图片顺时针旋转多少度后文字变成正常可读方向,只能是0/90/180/270|只返回JSON|勿编造' },
            ],
          }],
          temperature: 0,
          max_completion_tokens: this.alwaysReason ? 1000 : 100,
          ...(this.alwaysReason ? { reasoning_effort: 'low' } : { thinking: { type: 'disabled' } }),
        }),
        signal: controller.signal,
      });
      clearTimeout(timeout);
      if (!response.ok) return null;
      const data: any = await response.json();
      const content = (data.choices?.[0]?.message?.content || '')
        .replace(/<think>[\s\S]*?<\/think>/g, '')
        .replace(/```json\n?/g, '')
        .replace(/```\n?/g, '')
        .trim();
      const parsed = JSON.parse(content);
      const rotation = Number(parsed.rotation);
      if (rotation === 90 || rotation === 180 || rotation === 270) return rotation;
      return null;
    } catch {
      return null;
    }
  }

  /** 顺时针旋转图片副本（只影响送识别的副本，不改动落盘原图） */
  private async rotateImage(buffer: Buffer, deg: number): Promise<Buffer> {
    const image = await Jimp.read(buffer);
    image.rotate(deg);
    return image.getBuffer('image/jpeg');
  }

  private getFromCache(key: string): LlmOcrResult | null {
    const hit = this.cache.get(key);
    if (!hit) return null;
    if (Date.now() > hit.expires) {
      this.cache.delete(key);
      return null;
    }
    return hit.value;
  }

  private setCache(key: string, value: LlmOcrResult): void {
    this.cache.set(key, { value, expires: Date.now() + this.cacheTtlMs });
    // 防止单实例内存无限增长
    if (this.cache.size > 2000) {
      const firstKey = this.cache.keys().next().value;
      if (firstKey) this.cache.delete(firstKey);
    }
  }

  /** 指数退避重试：网络错误/5xx 可重试；4xx（含鉴权失败）直接抛出避免无意义重试 */
  private async callWithRetry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
    let lastErr: unknown;
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        return await fn();
      } catch (e) {
        lastErr = e;
        if (!this.isRetryable(e) || attempt === attempts - 1) {
          throw e;
        }
        const delay = Math.min(1000 * 2 ** attempt, 10000);
        this.logger.warn(`OCR第${attempt + 1}次失败，${delay}ms后重试(${attempts - attempt - 1}次剩余): ${e instanceof Error ? e.message : e}`);
        await new Promise(r => setTimeout(r, delay));
      }
    }
    throw lastErr;
  }

  private isRetryable(e: unknown): boolean {
    if (!(e instanceof Error)) return true;
    // 4xx 客户端错误（含 401/403 鉴权、400 请求格式）不可重试
    if (/大模型API错误:\s*4\d\d/.test(e.message)) return false;
    return true;
  }
}
