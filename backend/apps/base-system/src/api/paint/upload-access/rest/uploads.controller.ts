import { createReadStream, promises as fsPromises } from 'node:fs';
import path from 'node:path';

import {
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  Query,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { FastifyReply, FastifyRequest } from 'fastify';

import { ISecurityConfig, SecurityConfig } from '@lib/config';
import { CacheConstant } from '@lib/constants/cache.constant';
import { Public } from '@lib/infra/decorators/public.decorator';
import { PrismaService } from '@lib/shared/prisma/prisma.service';
import { RedisUtility } from '@lib/shared/redis/redis.util';

import { BACKEND_ROOT, UPLOAD_DIR } from '../../service/upload-root';
import { UserShopService } from '../../service/user-shop.service';
import { verifyUploadImageSignature } from '../upload-sign';

const MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

/**
 * 上传文件受控访问。
 *
 * 鉴权方式（二选一）：
 *  1. 短期 HMAC 签名 URL（推荐，供 <img> 标签使用）：?expires=...&sig=...
 *     由 UploadUrlSignInterceptor 在 API 响应中自动生成，签名绑定具体图片路径且 30 分钟过期，
 *     不再把长期登录 JWT 拼进 URL / 浏览器历史 / 访问日志。
 *  2. Authorization: Bearer <JWT>（API 调用方手动携带请求头）：额外执行 assertShopAccess 门店数据权限校验。
 *
 * 数据权限：路径形如 /uploads/paint/{门店编码}/{结算月份}/{文件}，按门店编码反查门店。
 */
@ApiTags('Paint - Uploads')
@Controller('uploads')
export class UploadsController {
  private readonly jwtService: JwtService;

  constructor(
    private readonly prisma: PrismaService,
    private readonly userShopService: UserShopService,
    @Inject(SecurityConfig.KEY)
    private readonly securityConfig: ISecurityConfig,
  ) {
    this.jwtService = new JwtService({ secret: securityConfig.jwtSecret });
  }

  @Public()
  @SkipThrottle()
  @Get('paint/:shopCode/:month/:file')
  @ApiOperation({ summary: '受控访问上传的工单图片（短期签名 URL 或 Bearer Token + 门店数据权限）' })
  async serve(
    @Param('shopCode') shopCode: string,
    @Param('month') month: string,
    @Param('file') file: string,
    @Query('expires') expires: string | undefined,
    @Query('sig') sig: string | undefined,
    @Req() request: FastifyRequest,
    @Res() reply: FastifyReply,
  ) {
    // 存储结构固定为 uploads/paint/{门店编码}/{结算月份|未结算}/{文件}，段内禁止路径穿越字符
    for (const seg of [shopCode, month, file]) {
      if (!seg || seg === '.' || seg.includes('..') || /[/\\]/.test(seg)) {
        throw new NotFoundException('图片路径不合法');
      }
    }
    const relative = `uploads/paint/${shopCode}/${month}/${file}`;
    const absolute = path.resolve(BACKEND_ROOT, relative);
    if (!absolute.startsWith(path.resolve(UPLOAD_DIR) + path.sep)) {
      throw new NotFoundException('图片路径不合法');
    }

    // 先鉴权再判断文件是否存在，避免未授权探测文件存在性
    const signedOk = verifyUploadImageSignature(
      this.securityConfig.jwtSecret,
      shopCode,
      month,
      file,
      expires,
      sig,
    );
    const shopId = await this.resolveShopId(shopCode);
    if (!signedOk) {
      const bearerUid = await this.verifyBearerToken(request.headers.authorization);
      if (!bearerUid) {
        throw new UnauthorizedException('图片链接签名无效或已过期，请重新加载');
      }
      if (shopId) {
        // Bearer 方式与续签、工单查询保持同一任期口径（校验目录月份或关联工单归属月份是否在任期内）
        await this.userShopService.assertShopImageAccess(
          bearerUid,
          shopId,
          month,
          `/${relative}`,
        );
      }
    }

    // 合并为一次异步 stat（替代原 existsSync + 两次同步 statSync），降低图片并发读取时的事件循环阻塞
    const stat = await fsPromises.stat(absolute).catch(() => null);
    if (!stat || !stat.isFile()) {
      throw new NotFoundException('图片不存在或已被删除');
    }
    if (!shopId) {
      throw new NotFoundException('图片所属门店不存在');
    }

    reply
      .type(MIME[path.extname(absolute).toLowerCase()] || 'application/octet-stream')
      .header('Cache-Control', 'private, max-age=1800')
      .header('Content-Length', stat.size)
      .send(createReadStream(absolute));
  }

  private async verifyBearerToken(authHeader?: string): Promise<string | null> {
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) return null;
    try {
      const payload = await this.jwtService.verifyAsync(token, {
        secret: this.securityConfig.jwtSecret,
      });
      if (!payload?.jti || !payload?.uid) return null;
      try {
        const alive = await RedisUtility.instance.exists(
          `${CacheConstant.ACCESS_SESSION_PREFIX}${payload.jti}`,
        );
        if (!alive) return null;
      } catch {
        // Redis 故障降级：与 JwtStrategy 一致放行
      }
      return payload.uid as string;
    } catch {
      return null;
    }
  }

  private async resolveShopId(shopCode: string): Promise<string | null> {
    return this.userShopService.resolveShopIdByCode(shopCode);
  }
}
