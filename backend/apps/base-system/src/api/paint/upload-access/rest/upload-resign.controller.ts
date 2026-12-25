import { promises as fsPromises } from 'node:fs';
import path from 'node:path';

import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Inject,
  NotFoundException,
  Post,
  Request,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsOptional, IsString, MaxLength } from 'class-validator';

import { SecurityConfig } from '@lib/config';
import { AuthenticatedRequest } from '@lib/infra/guard/auth-request.type';
import { ApiRes } from '@lib/infra/rest/res.response';
import { PrismaService } from '@lib/shared/prisma/prisma.service';

import { UPLOAD_DIR } from '../../service/upload-root';
import { UserShopService } from '../../service/user-shop.service';
import { signUploadImageUrl } from '../upload-sign';

/** 单次续签允许的最大图片数量（前端 50ms 窗口聚合按此大小分片） */
export const MAX_RESIGN_BATCH_SIZE = 50;

class ResignImageDto {
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  path?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_RESIGN_BATCH_SIZE)
  @IsString({ each: true })
  @MaxLength(1000, { each: true })
  paths?: string[];
}

interface ParsedImagePath {
  shopCode: string;
  month: string;
  file: string;
  relativeUrl: string;
  absolute: string;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * 解析并校验 `/uploads/paint/{shopCode}/{month}/{file}` 图片路径。
 * 先对整段相对路径做 decodeURIComponent 再 split('/')：既还原中文目录（如「未结算」）供磁盘查找，
 * 又让编码的 `%2F` / `%2E%2E` 解码后落入段数或 `..` 校验而拒绝，无法逃逸 uploads 目录。
 */
function parseImagePath(rawPath: string): ParsedImagePath {
  let pathname = rawPath;
  try {
    pathname = new URL(rawPath, 'http://localhost').pathname;
  } catch {
    throw new NotFoundException('图片路径不合法');
  }
  const marker = '/uploads/paint/';
  const markerIdx = pathname.indexOf(marker);
  if (markerIdx < 0) {
    throw new NotFoundException('仅支持工单上传图片续签');
  }
  const segments = safeDecode(pathname.slice(markerIdx + marker.length)).split('/');
  if (
    segments.length !== 3 ||
    segments.some(seg => !seg || seg === '.' || seg.includes('..') || /[/\\?#]/.test(seg))
  ) {
    throw new NotFoundException('图片路径格式不合法');
  }
  const [shopCode, month, file] = segments;
  const uploadRoot = path.resolve(UPLOAD_DIR);
  const absolute = path.resolve(uploadRoot, 'paint', shopCode, month, file);
  if (!absolute.startsWith(uploadRoot + path.sep)) {
    throw new NotFoundException('图片路径不合法');
  }
  return {
    shopCode,
    month,
    file,
    relativeUrl: `/uploads/paint/${shopCode}/${month}/${file}`,
    absolute,
  };
}

async function isExistingFile(absolute: string): Promise<boolean> {
  try {
    const stat = await fsPromises.stat(absolute);
    return stat.isFile();
  } catch {
    return false;
  }
}

/**
 * 图片签名过期自动续签（支持单路径 path 与批量 paths，批量单次最多 50 个）。
 *
 * 注意：必须挂在带全局前缀 `v1` 的普通路径下（不能放在被 setGlobalPrefix exclude 的 `uploads` 控制器里），
 * 这样前端标准 request 实例会自动携带 `Authorization: Bearer <JWT>` 请求头与 `v1` 前缀。
 * 不走 `@Public()`，由全局 JwtAuthGuard 校验登录态。
 *
 * 权限口径：与工单查询一致——除绑定门店外，图片所在结算月份目录还须落在用户任期任一月区间内
 * （含离岗当月只读留痕）；「未结算」目录按图片关联工单的归属月份判定。超管/财务不限制。
 */
@ApiTags('Paint - Uploads')
@Controller('paint/uploads')
export class UploadResignController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly userShopService: UserShopService,
    @Inject(SecurityConfig.KEY)
    private readonly securityConfig: { jwtSecret: string },
  ) {}

  @Post('resign')
  @ApiOperation({ summary: '为已过期的图片签名 URL 重新签发短期签名（单张 path 或批量 paths，校验门店与任期权限）' })
  async resign(@Body() dto: ResignImageDto, @Request() req: AuthenticatedRequest) {
    const uid = req.user?.uid;
    if (!uid) throw new NotFoundException('未获取到登录用户');

    const hasBatch = Array.isArray(dto.paths) && dto.paths.length > 0;
    const rawList: string[] = hasBatch ? dto.paths! : dto.path ? [dto.path] : [];
    if (rawList.length === 0) {
      throw new BadRequestException('请提供图片路径 path 或 paths');
    }
    if (rawList.length > MAX_RESIGN_BATCH_SIZE) {
      throw new BadRequestException(`单次最多续签 ${MAX_RESIGN_BATCH_SIZE} 张图片`);
    }

    // 单路径模式保持原有异常语义（格式/门店/权限/文件不存在分别抛 404/403/404）
    if (!hasBatch) {
      return this.resignSingle(rawList[0], uid);
    }

    // 批量模式：逐条返回结果（results[i].path === paths[i]，顺序与输入一一对应），不因个别失败拖垮整批
    const parsed = rawList.map(raw => {
      try {
        return { item: parseImagePath(String(raw ?? '').trim()), error: null as string | null };
      } catch (e) {
        return { item: null, error: e instanceof Error ? e.message : '图片路径不合法' };
      }
    });

    const uniqueCodes = [...new Set(parsed.map(p => p.item?.shopCode).filter((c): c is string => !!c))];
    const shopEntries = await Promise.all(
      uniqueCodes.map(async code => [code, await this.userShopService.resolveShopIdByCode(code)] as const),
    );
    const shopIdMap = new Map<string, string | null>(shopEntries);

    const checkable: Array<{ index: number; shopId: string; month: string; relativeUrl: string }> = [];
    parsed.forEach((p, index) => {
      if (!p.item) return;
      const shopId = shopIdMap.get(p.item.shopCode);
      if (!shopId) {
        p.error = '图片所属门店不存在';
        return;
      }
      checkable.push({ index, shopId, month: p.item.month, relativeUrl: p.item.relativeUrl });
    });

    // 权限与磁盘存在性各自合并为一次/一轮异步检查，DB 查询次数不随图片张数线性增长
    const accessFlags = await this.userShopService.filterAccessibleShopImages(
      uid,
      checkable.map(c => ({ shopId: c.shopId, month: c.month, relativeUrl: c.relativeUrl })),
    );
    const existChecks = await Promise.all(
      checkable.map(async (c, i) => ({
        index: c.index,
        allowed: accessFlags[i],
        exists: accessFlags[i] ? await isExistingFile(parsed[c.index].item!.absolute) : false,
      })),
    );

    const allowedExists = new Map<number, { allowed: boolean; exists: boolean }>();
    for (const r of existChecks) allowedExists.set(r.index, { allowed: r.allowed, exists: r.exists });

    const secret = this.securityConfig.jwtSecret;
    const results = parsed.map((p, index) => {
      if (p.error || !p.item) return { path: rawList[index], error: p.error || '图片路径不合法' };
      const st = allowedExists.get(index)!;
      if (!st.allowed) {
        return { path: rawList[index], error: '无权访问该门店该月份的图片（不在您的在岗任期内）' };
      }
      if (!st.exists) {
        return { path: rawList[index], error: '图片不存在或已被删除' };
      }
      return { path: rawList[index], url: signUploadImageUrl(p.item.relativeUrl, secret) };
    });

    return ApiRes.success({ results });
  }

  private async resignSingle(rawPath: string, uid: string) {
    const item = parseImagePath(rawPath);
    const shopId = await this.userShopService.resolveShopIdByCode(item.shopCode);
    if (!shopId) throw new NotFoundException('图片所属门店不存在');

    const [allowed] = await this.userShopService.filterAccessibleShopImages(uid, [
      { shopId, month: item.month, relativeUrl: item.relativeUrl },
    ]);
    if (!allowed) {
      throw new ForbiddenException('无权访问该门店该月份的图片（不在您的在岗任期内）');
    }

    if (!(await isExistingFile(item.absolute))) {
      throw new NotFoundException('图片不存在或已被删除');
    }

    return ApiRes.success({ url: signUploadImageUrl(item.relativeUrl, this.securityConfig.jwtSecret) });
  }
}
