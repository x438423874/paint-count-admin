import { CallHandler, ExecutionContext, Inject, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';

import { ISecurityConfig, SecurityConfig } from '@lib/config';

import { signUploadImageUrl } from '../upload-sign';

/**
 * 自动为 API JSON 响应中的上传图片相对路径追加短期 HMAC 签名（expires + sig），
 * 前端 `<img>` 无需再把长期登录 JWT 拼到 `?access_token=` 上。
 * 采用不可变拷贝，避免污染缓存或共享对象。
 */
@Injectable()
export class UploadUrlSignInterceptor implements NestInterceptor {
  constructor(
    @Inject(SecurityConfig.KEY)
    private readonly securityConfig: ISecurityConfig,
  ) {}

  intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const secret = this.securityConfig?.jwtSecret;
    if (!secret) return next.handle();
    return next.handle().pipe(map((data) => this.signValue(data, secret, 0)));
  }

  private signValue(value: unknown, secret: string, depth: number): unknown {
    if (typeof value === 'string') {
      return signUploadImageUrl(value, secret);
    }
    if (depth >= 12 || !value || typeof value !== 'object') return value;
    if (value instanceof Date || Buffer.isBuffer(value)) return value;
    if (typeof (value as { toJSON?: unknown }).toJSON === 'function') {
      // Prisma Decimal 等自带 toJSON 的标量值对象原样保留
      return value;
    }
    if (Array.isArray(value)) {
      return value.map((item) => this.signValue(item, secret, depth + 1));
    }
    // 普通对象与 ApiRes 等 DTO 类实例统一浅拷贝并递归（自有可枚举属性即序列化内容）
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      out[key] = this.signValue(val, secret, depth + 1);
    }
    return out;
  }
}
