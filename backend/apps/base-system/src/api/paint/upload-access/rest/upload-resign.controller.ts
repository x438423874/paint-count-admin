import { existsSync, statSync } from 'node:fs';
import path from 'node:path';

import { Body, Controller, Inject, NotFoundException, Post, Request } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

import { SecurityConfig } from '@lib/config';
import { AuthenticatedRequest } from '@lib/infra/guard/auth-request.type';
import { ApiRes } from '@lib/infra/rest/res.response';
import { PrismaService } from '@lib/shared/prisma/prisma.service';

import { BACKEND_ROOT, UPLOAD_DIR } from '../../service/upload-root';
import { UserShopService } from '../../service/user-shop.service';
import { signUploadImageUrl } from '../upload-sign';

class ResignImageDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  path: string;
}

/**
 * 图片签名过期自动续签。
 *
 * 注意：必须挂在带全局前缀 `v1` 的普通路径下（不能放在被 setGlobalPrefix exclude 的 `uploads` 控制器里），
 * 这样前端标准 request 实例会自动携带 `Authorization: Bearer <JWT>` 请求头与 `v1` 前缀。
 * 不走 `@Public()`，由全局 JwtAuthGuard 校验登录态。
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
  @ApiOperation({ summary: '为已过期的图片签名 URL 重新签发短期签名（校验门店访问权限）' })
  async resign(@Body() dto: ResignImageDto, @Request() req: AuthenticatedRequest) {
    const rawPath = String(dto.path || '').trim();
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
    const relPart = pathname.slice(markerIdx + marker.length);
    const segments = relPart.split('/');
    if (
      segments.length !== 3 ||
      segments.some(seg => !seg || seg === '.' || seg.includes('..') || /[/\\?#]/.test(seg))
    ) {
      throw new NotFoundException('图片路径格式不合法');
    }
    const [shopCode, month, file] = segments;
    const relativeUrl = `/uploads/paint/${shopCode}/${month}/${file}`;

    const relativeFs = `uploads/paint/${shopCode}/${month}/${file}`;
    const absolute = path.resolve(BACKEND_ROOT, relativeFs);
    if (!absolute.startsWith(path.resolve(UPLOAD_DIR) + path.sep)) {
      throw new NotFoundException('图片路径不合法');
    }
    if (!existsSync(absolute) || !statSync(absolute).isFile()) {
      throw new NotFoundException('图片不存在或已被删除');
    }

    const shop = await this.prisma.paintShop.findUnique({
      where: { code: shopCode },
      select: { id: true },
    });
    if (!shop) throw new NotFoundException('图片所属门店不存在');

    const uid = req.user?.uid;
    if (!uid) throw new NotFoundException('未获取到登录用户');
    await this.userShopService.assertShopAccess(uid, shop.id);

    return ApiRes.success({ url: signUploadImageUrl(relativeUrl, this.securityConfig.jwtSecret) });
  }
}
