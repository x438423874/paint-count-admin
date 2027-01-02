import { createHash } from 'crypto';

import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Jimp } from 'jimp';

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
  /** 页面表头标题原文（用于工单样式匹配） */
  sheetTitle: string;
}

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
  /** 推理模型（M4 兜底）单独的超时：推理耗时远高于 M3，沿用 60s 会把正常请求误杀 */
  private readonly reasoningTimeoutMs: number;
  private readonly cacheTtlMs: number;
  private readonly maxPixelWidth: number;
  /** 主模型识别为空时的兜底模型（默认 M4 推理模型，仅空结果时才调用，控制成本） */
  private readonly fallbackModel: string;
  /** 内容寻址缓存：key=sha256(buffer)+模型，value=识别结果与过期时间。
   *  说明：LLM 原始输出仅依赖图片内容；门店字段映射在 OcrService 按当前 shop 重新进行，
   *  故以 buffer 作为缓存键是语义安全的——重复上传/重试可零成本复用结果。单实例有效，多实例建议换 Redis。 */
  private readonly cache = new Map<string, { value: LlmOcrResult; expires: number }>();
  /** 是否在识别前自动检测文字方向并转正（默认开启；LLM_OCR_AUTO_ROTATE=false 可关闭） */
  private readonly autoRotate: boolean;
  /** 图片方向检测缓存：key=sha256(buffer)，value=顺时针需旋转角度（0/90/180/270） */
  private readonly rotationCache = new Map<string, 0 | 90 | 180 | 270>();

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
    this.reasoningTimeoutMs = Number(this.configService.get<string>('LLM_OCR_REASONING_TIMEOUT_MS')) || 180000;
    this.cacheTtlMs = Number(this.configService.get<string>('LLM_OCR_CACHE_TTL_MS')) || 24 * 60 * 60 * 1000;
    // 发送前降采样长边（视觉 token 按图片分辨率计费，缩小长边可显著降低成本）。
    // 0/未配置 = 原样发送。建议 1280~1600 之间取值，需用真实工单照片验证识别质量后再启用。
    this.maxPixelWidth = Number(this.configService.get<string>('LLM_OCR_MAX_WIDTH')) || 0;
    this.fallbackModel = this.configService.get<string>('LLM_OCR_FALLBACK_MODEL') || 'MiniMax-M4';
    this.autoRotate = (this.configService.get<string>('LLM_OCR_AUTO_ROTATE') || 'true').toLowerCase() !== 'false';
    this.logger.log(`OCR配置: apiUrl=${this.apiUrl}, model=${this.model}, ${this.alwaysReason ? `推理=${this.reasoningEffort}` : '推理=关闭'}, fallback=${this.fallbackModel}, timeout=${this.timeoutMs}ms, reasoningTimeout=${this.reasoningTimeoutMs}ms, cacheTtl=${this.cacheTtlMs}ms, maxPixelWidth=${this.maxPixelWidth || '关闭'}, autoRotate=${this.autoRotate ? '开启' : '关闭'}`);
  }

  async recognize(imageBuffer: Buffer): Promise<LlmOcrResult> {
    const cacheKey = this.buildCacheKey(imageBuffer);
    const cached = this.getFromCache(cacheKey);
    if (cached) {
      this.logger.log('OCR命中内容缓存(免外部调用)');
      return cached;
    }

    // ⓪ 自动方向校正：倒放/横放的图片直接识别容易漏字错字（如车牌少一位、字段错行），
    //    先检测文字方向，需要旋转时把副本转正后再识别（不改动落盘原图）
    let recognitionBuffer = imageBuffer;
    let rotatedUpfront = false;
    if (this.autoRotate) {
      const rotation = await this.detectRotationCached(imageBuffer);
      if (rotation === 90 || rotation === 180 || rotation === 270) {
        try {
          recognitionBuffer = await this.rotateImage(imageBuffer, rotation);
          rotatedUpfront = true;
          this.logger.warn(`OCR检测到图片需顺时针旋转${rotation}°，已自动转正后识别`);
        } catch (e) {
          this.logger.warn(`OCR自动转正失败，使用原图识别: ${e instanceof Error ? e.message : e}`);
        }
      }
    }

    // 分阶段识别（成本从低到高）：
    // ① 主模型（M3，便宜快速）→ ② 主模型重试一次（偶发偷懒）
    // → ③ 兜底模型（M4 推理，贵但强）→ ④ 方向检测+旋转（横放/倒放）
    // 任一阶段识别到基础信息即返回；避免对同一输入反复空转
    let result: LlmOcrResult | null = null;
    let lastError: unknown = null;

    // ① 主模型识别（单次，解析失败不重试同输入）
    try {
      result = await this.callLlm(recognitionBuffer);
    } catch (e) {
      lastError = e;
      this.logger.warn(`OCR主模型识别失败: ${e instanceof Error ? e.message : e}，进入兜底流程`);
    }

    // ② 主模型成功但未识别到任何基础信息（偶发偷懒）→ 主模型重试一次
    if (result && !this.hasBasicInfo(result)) {
      this.logger.warn('OCR未识别到基础信息，主模型重试一次');
      try {
        const retry = await this.callLlm(recognitionBuffer);
        if (this.hasBasicInfo(retry)) result = retry;
      } catch (e) {
        this.logger.warn(`OCR主模型重试仍失败: ${e instanceof Error ? e.message : e}`);
      }
    }

    // ③ 兜底模型（M4 推理）：主模型两次都没识别到基础信息时才调用
    if (!this.hasBasicInfo(result)) {
      this.logger.warn(`OCR主模型未识别到基础信息，改用兜底模型 ${this.fallbackModel}`);
      try {
        const fallback = await this.callLlm(recognitionBuffer, this.fallbackModel);
        if (this.hasBasicInfo(fallback) || !result) {
          this.logger.log('兜底模型识别成功');
          result = fallback;
        }
      } catch (e) {
        this.logger.warn(`OCR兜底模型识别失败: ${e instanceof Error ? e.message : e}`);
      }
    }

    // ④ 仍无基础信息：前置方向检测未命中或失败时再兜底检测一次，旋转后重试
    if (!this.hasBasicInfo(result) && !rotatedUpfront) {
      const rotation = await this.detectTextRotation(recognitionBuffer);
      if (rotation === 90 || rotation === 180 || rotation === 270) {
        this.logger.warn(`OCR检测到图片需顺时针旋转${rotation}°才正，旋转后重试`);
        const rotated = await this.rotateImage(recognitionBuffer, rotation);
        try {
          const rotatedResult = await this.callLlm(rotated, this.fallbackModel);
          if (this.hasBasicInfo(rotatedResult) || !result) {
            this.logger.log(`旋转${rotation}°后识别成功`);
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
  }

  /** 是否识别到任意基础信息 */
  private hasBasicInfo(result: LlmOcrResult | null): boolean {
    if (!result) return false;
    return Boolean(
      result.plateNumber
      || result.orderNo
      || result.vin
      || result.customerName
      || result.carModel
      || result.date,
    );
  }

  /** 单次调用大模型（无缓存、无重试），仅在 recognize 内被调用。
   *  modelOverride：兜底阶段用更强的模型（M4 推理）重试同一张图。 */
  private async callLlm(imageBuffer: Buffer, modelOverride?: string): Promise<LlmOcrResult> {
    const model = modelOverride || this.model;
    const useReasoning = /M4/i.test(model);
    const payloadBuffer = await this.downscaleForLlm(imageBuffer);
    const base64 = `data:image/jpeg;base64,${payloadBuffer.toString('base64')}`;

    // 仅识别基础信息（车牌/工单号/客户/电话/车型/车系/VIN/品牌/日期/表头）
    const prompt = `识别工单图片,返回JSON:\n{"sheetTitle":"","plateNumber":"","orderNo":"","customerName":"","phone":"","carModel":"","carSeries":"","vin":"","brand":"","date":""}\n规则:只返回JSON|未识别字段返空串|勿编造|日期YYYY-MM-DD|车牌含省份简称(旧车牌可能仅6位字母数字)|carModel为车型(如宋PLUS DM-i/凯美瑞),carSeries为车系或具体型号|sheetTitle=页面顶部表头标题原文(公司名+单据名),无表头时返回空串`;
    const maxTokens = 500;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), useReasoning ? this.reasoningTimeoutMs : this.timeoutMs);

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
          // 推理模型的额度同时覆盖 reasoning + 最终 JSON，沿用 M3 的 500 会被截断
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
        this.logger.log(`OCR用量(${model}): prompt=${usage.prompt_tokens} completion=${usage.completion_tokens} total=${usage.total_tokens}`);
      }
      const content = data.choices?.[0]?.message?.content || '';

      // 去除思考过程标签（MiniMax M3 等推理模型可能输出思考内容）
      const cleanedContent = content.replace(/<think>[\s\S]*?<\/think>/g, '').trim();

      // 解析JSON（处理可能被markdown包裹的情况）
      const parsed = this.parseJsonObject(cleanedContent);
      const toText = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim());

      return {
        plateNumber: toText(parsed.plateNumber),
        orderNo: toText(parsed.orderNo),
        customerName: toText(parsed.customerName),
        phone: toText(parsed.phone),
        carModel: toText(parsed.carModel),
        carSeries: toText(parsed.carSeries),
        vin: toText(parsed.vin),
        brand: toText(parsed.brand),
        date: toText(parsed.date),
        rawText: '',  // 不再保存模型原始输出，节省输出 token
        sheetTitle: toText(parsed.sheetTitle),
      };
    } catch (e) {
      clearTimeout(timeout);
      this.logger.error(`大模型OCR失败: ${e instanceof Error ? e.message : e}`);
      throw new Error(`大模型OCR识别失败: ${e instanceof Error ? e.message : e}`);
    }
  }

  private buildCacheKey(buffer: Buffer): string {
    // 缓存按图片 + 模型隔离：切换模型后不会复用另一个模型的识别结果；
    // v6：仅识别基础信息（已移除部位识别），旧缓存一律失效
    return `${createHash('sha256').update(buffer).digest('hex')}:${this.model}:v6`;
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

  /** 判断图片文字方向：顺时针旋转多少度才正（0/90/180/270）；失败返回 null */
  private async detectTextRotation(buffer: Buffer): Promise<0 | 90 | 180 | 270 | null> {
    try {
      const payload = await this.downscaleForOrientation(buffer);
      const base64 = `data:image/jpeg;base64,${payload.toString('base64')}`;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15000);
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
        .trim();
      const parsed = this.parseJsonObject(content);
      const rotation = Number(parsed.rotation);
      if (rotation === 0 || rotation === 90 || rotation === 180 || rotation === 270) return rotation;
      return null;
    } catch {
      return null;
    }
  }

  /** 带缓存的方向检测：同一张图多次识别/重试不重复调用模型；检测失败不缓存，留给后续兜底 */
  private async detectRotationCached(buffer: Buffer): Promise<0 | 90 | 180 | 270 | null> {
    const key = createHash('sha256').update(buffer).digest('hex');
    const hit = this.rotationCache.get(key);
    if (hit !== undefined) return hit;
    const rotation = await this.detectTextRotation(buffer);
    if (rotation !== null) {
      if (this.rotationCache.size > 2000) {
        const firstKey = this.rotationCache.keys().next().value;
        if (firstKey) this.rotationCache.delete(firstKey);
      }
      this.rotationCache.set(key, rotation);
    }
    return rotation;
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

  /** 解析模型返回的 JSON 对象：兼容 markdown 代码块包裹、前后附带说明文字的情况 */
  private parseJsonObject(content: string): Record<string, any> {
    const cleaned = (content || '').replace(/```json\n?/gi, '').replace(/```\n?/g, '').trim();
    try {
      const direct = JSON.parse(cleaned);
      if (direct && typeof direct === 'object' && !Array.isArray(direct)) return direct;
    } catch {
      // 尝试从文本中提取首个 JSON 对象
    }
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      const extracted = cleaned.slice(start, end + 1);
      const obj = JSON.parse(extracted);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) return obj;
    }
    throw new Error('OCR 返回结果不是有效的 JSON 对象');
  }
}
