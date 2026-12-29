import { ExecutionContext, CallHandler } from '@nestjs/common';
import { firstValueFrom, of } from 'rxjs';

import { UserShopService } from '../../service/user-shop.service';

import { AmountVisibilityInterceptor } from './amount-visibility.interceptor';

describe('AmountVisibilityInterceptor 产值金额可见性', () => {
  function buildContext(uid = 'u-1'): ExecutionContext {
    return {
      switchToHttp: () => ({
        getRequest: () => ({ user: { uid } }),
      }),
    } as unknown as ExecutionContext;
  }

  function buildPayload() {
    return {
      records: [
        {
          id: 'o-1',
          totalPaintCount: 2.2,
          totalAmount: 376,
          items: [
            { categoryId: 'front_hood', quantity: 2, paintCount: 2.2, unitPrice: 188, amount: 376 },
          ],
        },
      ],
      total: 1,
      totalPaintCount: 2.2,
      totalAmount: 376,
    };
  }

  it('超级管理员保留全部金额字段', async () => {
    const userShopService = { isSuperAdmin: jest.fn().mockResolvedValue(true) } as unknown as UserShopService;
    const interceptor = new AmountVisibilityInterceptor(userShopService);
    const next: CallHandler = { handle: () => of(buildPayload()) };

    const res = await firstValueFrom(interceptor.intercept(buildContext(), next));
    expect(res.totalAmount).toBe(376);
    expect(res.records[0].totalAmount).toBe(376);
    expect(res.records[0].items[0]).toMatchObject({ unitPrice: 188, amount: 376 });
  });

  it('非超管（含管理员 ROLE_ADMIN）剔除 totalAmount、amount、unitPrice，保留幅数', async () => {
    const userShopService = { isSuperAdmin: jest.fn().mockResolvedValue(false) } as unknown as UserShopService;
    const interceptor = new AmountVisibilityInterceptor(userShopService);
    const next: CallHandler = { handle: () => of(buildPayload()) };

    const res = await firstValueFrom(interceptor.intercept(buildContext(), next));
    expect('totalAmount' in res).toBe(false);
    expect('totalAmount' in res.records[0]).toBe(false);
    expect('amount' in res.records[0].items[0]).toBe(false);
    expect('unitPrice' in res.records[0].items[0]).toBe(false);
    expect(res.totalPaintCount).toBe(2.2);
    expect(res.records[0].totalPaintCount).toBe(2.2);
    expect(res.records[0].items[0].paintCount).toBe(2.2);
  });

  it('详情对象直接返回时同样剔除金额', async () => {
    const userShopService = { isSuperAdmin: jest.fn().mockResolvedValue(false) } as unknown as UserShopService;
    const interceptor = new AmountVisibilityInterceptor(userShopService);
    const detail = {
      id: 'o-1',
      totalAmount: 180,
      totalPaintCount: 1.09,
      items: [{ categoryId: 'front_hood', paintCount: 1.09, unitPrice: 180, amount: 180 }],
    };
    const next: CallHandler = { handle: () => of(detail) };

    const res = await firstValueFrom(interceptor.intercept(buildContext(), next));
    expect('totalAmount' in res).toBe(false);
    expect('amount' in res.items[0]).toBe(false);
    expect('unitPrice' in res.items[0]).toBe(false);
    expect(res.totalPaintCount).toBe(1.09);
  });
});
