import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable, from } from 'rxjs';
import { map, switchMap } from 'rxjs/operators';

import { UserShopService } from '../../service/user-shop.service';

/**
 * 产值金额可见性拦截器：
 * 金额仅超级管理员可见。非超管（含管理员 ROLE_ADMIN、门店负责人、员工等）一律剔除
 * 工单/汇总上的 totalAmount 与明细上的 amount / unitPrice，防止前端隐藏后被抓包读取。
 */
@Injectable()
export class AmountVisibilityInterceptor implements NestInterceptor {
  constructor(private readonly userShopService: UserShopService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const req = context.switchToHttp().getRequest();
    const userId = req?.user?.uid || req?.user?.sub;
    if (!userId) return next.handle();

    return from(this.userShopService.isSuperAdmin(userId)).pipe(
      switchMap(isSuper =>
        next.handle().pipe(
          map(res => {
            if (isSuper || !res || typeof res !== 'object') return res;
            sanitizeAmounts(res);
            return res;
          }),
        ),
      ),
    );
  }
}

function sanitizeAmounts(node: any, depth = 0): void {
  if (!node || depth > 12 || typeof node !== 'object') return;
  if (node instanceof Date || Buffer.isBuffer(node)) return;

  if (Array.isArray(node)) {
    for (const item of node) sanitizeAmounts(item, depth + 1);
    return;
  }

  if ('totalAmount' in node) {
    delete node.totalAmount;
  }
  if ('paintCount' in node && 'categoryId' in node) {
    delete node.amount;
    delete node.unitPrice;
  }

  for (const key of Object.keys(node)) {
    const val = node[key];
    if (val && typeof val === 'object') {
      sanitizeAmounts(val, depth + 1);
    }
  }
}
