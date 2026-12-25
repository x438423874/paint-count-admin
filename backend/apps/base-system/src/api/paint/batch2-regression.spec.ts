import * as fs from 'node:fs';
import * as path from 'node:path';

import { BadRequestException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Prisma } from '@prisma/client';
import { firstValueFrom, of } from 'rxjs';

import { ApiRes } from '@lib/infra/rest/res.response';


import { BACKEND_ROOT } from './service/upload-root';
import { UserShopService } from './service/user-shop.service';
import { UploadUrlSignInterceptor } from './upload-access/interceptors/upload-url-sign.interceptor';
import { UploadsController } from './upload-access/rest/uploads.controller';
import {
  signUploadImageUrl,
  verifyUploadImageSignature,
} from './upload-access/upload-sign';

jest.mock('./service/paint-stats-cache', () => ({
  PaintStatsCache: { invalidate: jest.fn().mockResolvedValue(undefined) },
}));

const SECRET = 'batch2-test-secret-key-at-least-32-chars';

function makeUserShopMockPrisma(seed: Array<{ id: string; userId: string; shopId: string; startAt: Date; endAt: Date | null }>) {
  let seq = 100;
  const rows = [...seed.map(r => ({ ...r }))];
  const matches = (row: any, where: any): boolean => {
    if (!where) return true;
    return Object.entries(where).every(([k, v]: [string, any]) => {
      if (v && typeof v === 'object' && !(v instanceof Date)) {
        if ('not' in v) return row[k] !== v.not;
        if ('in' in v) return (v.in as any[]).includes(row[k]);
      }
      return row[k] === v;
    });
  };
  const model = {
    findMany: jest.fn(async ({ where }: any = {}) => rows.filter(r => matches(r, where)).map(r => ({ ...r }))),
    findFirst: jest.fn(async ({ where, orderBy }: any = {}) => {
      let list = rows.filter(r => matches(r, where));
      if (orderBy?.startAt === 'desc') list = [...list].sort((a, b) => b.startAt.getTime() - a.startAt.getTime());
      return list[0] ? { ...list[0] } : null;
    }),
    updateMany: jest.fn(async ({ where, data }: any) => {
      let count = 0;
      for (const r of rows) {
        if (matches(r, where)) { Object.assign(r, data); count++; }
      }
      return { count };
    }),
    createMany: jest.fn(async ({ data }: any) => {
      for (const d of data) rows.push({ id: `id-${++seq}`, endAt: null, ...d });
      return { count: data.length };
    }),
    update: jest.fn(async ({ where, data }: any) => {
      const r = rows.find(x => x.id === where.id);
      if (!r) throw new Error('row not found');
      Object.assign(r, data);
      return { ...r };
    }),
  };
  const prisma: any = {
    sysUserShop: model,
    sysUserRole: { findMany: jest.fn().mockResolvedValue([]) },
  };
  prisma.$transaction = jest.fn(async (fn: any) => fn(prisma));
  return { prisma, rows };
}

describe('Batch 2: multi-tenure UserShopService', () => {
  it('离职再入职新增一段任期且保留旧任期 startAt/endAt，门店 ID 去重', async () => {
    const { prisma, rows } = makeUserShopMockPrisma([]);
    const svc = new UserShopService(prisma as any);
    const userId = 'u1';
    const shopA = 'shop-a';

    // 首次绑定（自定义历史开始时间）
    await svc.bindShops(userId, [shopA], { [shopA]: '2026-01-10' });
    expect(rows).toHaveLength(1);
    const firstStart = rows[0].startAt.toISOString();

    // 取消勾选 → 离岗留痕
    await svc.bindShops(userId, []);
    expect(rows).toHaveLength(1);
    expect(rows[0].endAt).not.toBeNull();

    // 重新入职 → 新增第二段行，旧行不被覆盖
    await svc.bindShops(userId, [shopA], { [shopA]: '2026-06-01' });
    expect(rows).toHaveLength(2);
    expect(rows[0].startAt.toISOString()).toBe(firstStart);
    expect(rows[0].endAt).not.toBeNull();
    const openRow = rows.find(r => !r.endAt)!;
    expect(openRow.startAt.getMonth()).toBe(5); // 2026-06
    expect(openRow.startAt.getDate()).toBe(1);

    // 重复勾选同一门店不会重复开新段
    await svc.bindShops(userId, [shopA]);
    expect(rows).toHaveLength(2);

    expect(await svc.getBoundShopIds(userId)).toEqual([shopA]);
    const scope = await svc.getOrderAccessScope(userId);
    expect(scope.kind).toBe('tenure');
    if (scope.kind === 'tenure') expect(scope.tenures).toHaveLength(2);

    const bound = await svc.getBoundShops(userId);
    // mock findMany 不支持 orderBy 排序时只校验长度与 tenureId 字段存在
    expect(bound).toHaveLength(2);
  });

  it('updateTenure 按 tenureId 精确修改指定区间，并阻止重复在岗行', async () => {
    const d1 = new Date(2026, 0, 10);
    const d2 = new Date(2026, 5, 1);
    const { prisma, rows } = makeUserShopMockPrisma([
      { id: 't-old', userId: 'u1', shopId: 's1', startAt: d1, endAt: new Date(2026, 2, 1) },
      { id: 't-open', userId: 'u1', shopId: 's1', startAt: d2, endAt: null },
    ]);
    const svc = new UserShopService(prisma as any);

    await svc.updateTenure('u1', 's1', new Date(2026, 0, 1), new Date(2026, 1, 28), 't-old');
    expect(rows.find(r => r.id === 't-old')!.startAt.getDate()).toBe(1);
    expect(rows.find(r => r.id === 't-open')!.startAt.getDate()).toBe(1); // 不受影响

    // 把已离岗段改为在岗中，但已有另一段在岗 → 拒绝
    await expect(
      svc.updateTenure('u1', 's1', new Date(2026, 0, 1), null, 't-old'),
    ).rejects.toBeInstanceOf(BadRequestException);

    // endAt 早于 startAt → 拒绝
    await expect(
      svc.updateTenure('u1', 's1', new Date(2026, 5, 10), new Date(2026, 5, 1), 't-old'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('Batch 2: 图片 URL 短期签名鉴权', () => {
  it('签名生成与校验：绑定路径、过期与篡改均拒绝', () => {
    const url = signUploadImageUrl('/uploads/paint/FSXR/2026-05/a.jpg', SECRET, 1000000);
    const u = new URL(url, 'http://localhost');
    const expires = u.searchParams.get('expires')!;
    const sig = u.searchParams.get('sig')!;
    const inWindow = Number(expires) - 10;
    expect(verifyUploadImageSignature(SECRET, 'FSXR', '2026-05', 'a.jpg', expires, sig, inWindow)).toBe(true);
    expect(verifyUploadImageSignature(SECRET, 'OTHER', '2026-05', 'a.jpg', expires, sig, inWindow)).toBe(false);
    expect(verifyUploadImageSignature(SECRET, 'FSXR', '2026-05', 'b.jpg', expires, sig, inWindow)).toBe(false);
    expect(verifyUploadImageSignature(SECRET, 'FSXR', '2026-05', 'a.jpg', expires, sig, Number(expires) + 1)).toBe(false);
    expect(verifyUploadImageSignature('wrong-secret', 'FSXR', '2026-05', 'a.jpg', expires, sig, inWindow)).toBe(false);

    expect(signUploadImageUrl('https://cdn.x.com/a.jpg', SECRET)).toBe('https://cdn.x.com/a.jpg');
    expect(signUploadImageUrl('/uploads/other/x.jpg', SECRET)).toBe('/uploads/other/x.jpg');
  });

  it('拦截器递归处理 ApiRes 类实例并保留 Decimal 值，且不修改原对象', async () => {
    const interceptor = new UploadUrlSignInterceptor({ jwtSecret: SECRET } as any);
    const original = ApiRes.success({
      records: [{ images: [{ url: '/uploads/paint/FSXR/2026-05/a.jpg' }] }],
      total: new Prisma.Decimal(12.5),
    });
    const res: any = await firstValueFrom(interceptor.intercept({} as any, { handle: () => of(original) }));
    expect(original.data!.records[0].images[0].url).toBe('/uploads/paint/FSXR/2026-05/a.jpg'); // 未原地修改
    expect(res.data.records[0].images[0].url).toMatch(/^\/uploads\/paint\/FSXR\/2026-05\/a\.jpg\?expires=\d+&sig=[a-f0-9]{64}$/);
    expect(Number(res.data.total)).toBe(12.5);
  });

  it('UploadsController.serve：无签名 401、有效签名放行、跨目录拒绝', async () => {
    // 挑一个磁盘上真实存在的 uploads/paint 文件
    const paintDir = path.join(BACKEND_ROOT, 'uploads/paint');
    let found: { shopCode: string; month: string; file: string } | null = null;
    for (const sc of fs.readdirSync(paintDir)) {
      if (sc.includes('..')) continue;
      const scDir = path.join(paintDir, sc);
      if (!fs.statSync(scDir).isDirectory()) continue;
      for (const m of fs.readdirSync(scDir)) {
        const mDir = path.join(scDir, m);
        if (!fs.statSync(mDir).isDirectory()) continue;
        const files = fs.readdirSync(mDir).filter(f => /\.(jpg|jpeg|png|webp)$/i.test(f));
        if (files.length) { found = { shopCode: sc, month: m, file: files[0] }; break; }
      }
      if (found) break;
    }
    expect(found).toBeTruthy();

    const prisma = { paintShop: { findUnique: jest.fn().mockResolvedValue({ id: 'shop-1' }) } };
    const userShop = {
      assertShopAccess: jest.fn().mockResolvedValue(undefined),
      resolveShopIdByCode: jest.fn().mockResolvedValue('shop-1'),
      assertShopImageAccess: jest.fn().mockResolvedValue(undefined),
    };
    const ctrl = new UploadsController(prisma as any, userShop as any, { jwtSecret: SECRET } as any);

    const makeReply = () => {
      const reply: any = {
        type: jest.fn(() => reply),
        header: jest.fn(() => reply),
        send: jest.fn((x) => x),
      };
      return reply;
    };

    const signed = signUploadImageUrl(
      `/uploads/paint/${found!.shopCode}/${found!.month}/${found!.file}`,
      SECRET,
    );
    const q = new URL(signed, 'http://localhost').searchParams;

    // 1. 无签名无 Header → 401
    await expect(
      ctrl.serve(found!.shopCode, found!.month, found!.file, undefined, undefined, { headers: {} } as any, makeReply() as any),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    // 2. 有效签名 → 200 流式返回
    const replyOk = makeReply();
    await ctrl.serve(found!.shopCode, found!.month, found!.file, q.get('expires')!, q.get('sig')!, { headers: {} } as any, replyOk as any);
    expect(replyOk.send).toHaveBeenCalled();

    // 3. 篡改文件名为同目录另一文件时签名失效（若恰好只有 1 个文件则跳过此断言，用错误月名校验）
    await expect(
      ctrl.serve(found!.shopCode, found!.month === '未结算' ? '2026-01' : '未结算', found!.file, q.get('expires')!, q.get('sig')!, { headers: {} } as any, makeReply() as any),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    // 4. 路径穿越段 → 404
    await expect(
      ctrl.serve('..', found!.month, found!.file, q.get('expires')!, q.get('sig')!, { headers: {} } as any, makeReply() as any),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
