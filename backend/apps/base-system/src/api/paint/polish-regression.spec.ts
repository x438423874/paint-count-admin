import * as fs from 'fs';
import * as path from 'path';

import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';

import { UPLOAD_DIR } from './service/upload-root';
import { UserShopService } from './service/user-shop.service';
import { WorkOrderMergeService } from './service/work-order-merge.service';
import { WorkOrderService } from './service/work-order.service';
import { UploadResignController } from './upload-access/rest/upload-resign.controller';
import { verifyUploadImageSignature } from './upload-access/upload-sign';

jest.mock('./service/paint-stats-cache', () => ({
  PaintStatsCache: { invalidate: jest.fn().mockResolvedValue(undefined) },
}));

describe('收尾优化回归：并发乐观锁 / 合并日志迁移 / 图片签名续签', () => {
  describe('WorkOrderService.update 乐观锁', () => {
    const baseUpdatedAt = new Date('2026-12-24T12:00:00.000Z');
    const laterUpdatedAt = new Date('2026-12-24T12:05:00.000Z');

    function buildService(dbUpdatedAt: Date) {
      const tx: any = {
        $queryRaw: jest.fn().mockResolvedValue([{ updated_at: dbUpdatedAt }]),
        paintWorkOrder: {
          update: jest.fn().mockResolvedValue({ id: 'w1', settlementMonth: '2026-12', orderDate: new Date('2026-12-01') }),
        },
      };
      const prisma: any = {
        paintWorkOrder: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'w1', shopId: 'shop1', status: 'PENDING', settlementMonth: '2026-12',
            totalPaintCount: 1, vehicleId: null, orderDate: new Date('2026-12-01'), updatedAt: baseUpdatedAt,
          }),
        },
        $transaction: jest.fn(async (fn: any) => fn(tx)),
      };
      const seal = { assertNotSealed: jest.fn().mockResolvedValue(undefined) } as any;
      const image = {} as any;
      const metrics = { recordWorkOrderUpdate: jest.fn() } as any;
      const logger = { error: jest.fn(), warn: jest.fn(), info: jest.fn() } as any;
      const vehicle = { refreshStats: jest.fn(), upsertByPlateWithTx: jest.fn().mockResolvedValue(null) } as any;
      const svc = new WorkOrderService(prisma, image, metrics, logger, seal, vehicle);
      return { svc, tx };
    }

    it('未传 updatedAt 时不校验版本，保持兼容', async () => {
      const { svc, tx } = buildService(laterUpdatedAt);
      const res = await svc.update({ id: 'w1', carModel: '汉兰达' } as any);
      expect(res.id).toBe('w1');
      expect(tx.$queryRaw).not.toHaveBeenCalled();
      expect(tx.paintWorkOrder.update).toHaveBeenCalledTimes(1);
    });

    it('传入匹配 updatedAt 时正常更新', async () => {
      const { svc, tx } = buildService(baseUpdatedAt);
      const res = await svc.update({ id: 'w1', carModel: '汉兰达', updatedAt: baseUpdatedAt.toISOString() } as any);
      expect(res.id).toBe('w1');
      expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
      expect(tx.paintWorkOrder.update).toHaveBeenCalledTimes(1);
    });

    it('传入过期 updatedAt（已被他人改过）抛 409 ConflictException 且不执行写入', async () => {
      const { svc, tx } = buildService(laterUpdatedAt);
      await expect(
        svc.update({ id: 'w1', carModel: '凯美瑞', updatedAt: baseUpdatedAt.toISOString() } as any),
      ).rejects.toThrow(ConflictException);
      await expect(
        svc.update({ id: 'w1', carModel: '凯美瑞', updatedAt: baseUpdatedAt.toISOString() } as any),
      ).rejects.toThrow('工单已被他人修改');
      expect(tx.paintWorkOrder.update).not.toHaveBeenCalled();
    });
  });

  describe('WorkOrderMergeService 合并迁移源单日志', () => {
    it('合并事务内将源单 paintWorkOrderLog.orderId 指向目标单', async () => {
      const target: any = {
        id: 't1', shopId: 's1', settlementMonth: '2026-12', status: 'PENDING', mergeGroupId: null,
        plateNumber: '', vehicleId: null, carModel: '', vin: '', brand: '', customerName: '', phone: '',
        contactPerson: '', description: '', remark: '', orderNo: 'NO1',
        items: [{ categoryId: 'cat1', quantity: 1, newPartQuantity: 0, paintCount: 1, specialPaintId: null, specialPaintMultiplier: null, remarks: null }],
      };
      const src: any = { ...target, id: 'src1', orderNo: 'NO1', items: [] };
      const tx: any = {
        paintWorkOrder: {
          findUnique: jest.fn(async ({ where: { id } }: any) => ({ ...(id === 't1' ? target : src) })),
          update: jest.fn(async ({ data }: any) => ({ ...target, ...data })),
          deleteMany: jest.fn(async () => ({ count: 1 })),
        },
        paintWorkOrderItem: { deleteMany: jest.fn(), createMany: jest.fn() },
        paintWorkOrderImage: { updateMany: jest.fn() },
        paintWorkOrderLog: { updateMany: jest.fn().mockResolvedValue({ count: 3 }) },
      };
      const prisma: any = {
        paintWorkOrder: { findUnique: jest.fn().mockResolvedValue(target), findMany: jest.fn().mockResolvedValue([src]) },
        $transaction: jest.fn(async (fn: any) => fn(tx)),
      };
      const vehicle = { findExactByPlate: jest.fn(), refreshStats: jest.fn().mockResolvedValue(undefined) } as any;
      const svc = new WorkOrderMergeService(prisma, vehicle);
      await svc.mergeOrders('t1', ['src1']);
      expect(tx.paintWorkOrderLog.updateMany).toHaveBeenCalledWith({
        where: { orderId: { in: ['src1'] } },
        data: { orderId: 't1' },
      });
    });
  });

  describe('UserShopService 图片任期过滤与门店缓存', () => {
    it('YYYY-MM 目录按任期月份放行（含离岗当月），任期外拒绝', async () => {
      const svc = new UserShopService({} as any);
      jest.spyOn(svc, 'getOrderAccessScope').mockResolvedValue({
        kind: 'tenure',
        tenures: [{ shopId: 's1', startAt: new Date(2026, 2, 1), endAt: new Date(2026, 4, 20) }],
      });
      const items = [
        { shopId: 's1', month: '2026-05', relativeUrl: '/a' },
        { shopId: 's1', month: '2026-06', relativeUrl: '/b' },
        { shopId: 's1', month: '2026-02', relativeUrl: '/c' },
        { shopId: 's2', month: '2026-04', relativeUrl: '/d' },
      ];
      await expect(svc.filterAccessibleShopImages('u1', items)).resolves.toEqual([true, false, false, false]);
    });

    it('「未结算」目录按关联工单归属月份判定，反查合并为一次查询', async () => {
      const prisma = {
        paintWorkOrderImage: {
          findMany: jest.fn().mockResolvedValue([
            { url: '/u1', order: { shopId: 's1', settlementMonth: '2026-04', createdAt: new Date(2026, 3, 2) } },
            { url: '/u2', order: { shopId: 's1', settlementMonth: '2026-07', createdAt: new Date(2026, 3, 2) } },
          ]),
        },
      };
      const svc = new UserShopService(prisma as any);
      jest.spyOn(svc, 'getOrderAccessScope').mockResolvedValue({
        kind: 'tenure',
        tenures: [{ shopId: 's1', startAt: new Date(2026, 2, 1), endAt: new Date(2026, 4, 20) }],
      });
      const flags = await svc.filterAccessibleShopImages('u1', [
        { shopId: 's1', month: '未结算', relativeUrl: '/u1' },
        { shopId: 's1', month: '未结算', relativeUrl: '/u2' },
        { shopId: 's1', month: '未结算', relativeUrl: '/missing' },
      ]);
      // /u1 结算月 2026-04 在任期内；/u2 优先按结算月 2026-07 超出任期；/missing 已离岗无在岗兜底
      expect(flags).toEqual([true, false, false]);
      expect(prisma.paintWorkOrderImage.findMany).toHaveBeenCalledTimes(1);

      // 当前在岗（endAt=null）时，查不到工单记录的未结算图片仍可放行
      jest.spyOn(svc, 'getOrderAccessScope').mockResolvedValue({
        kind: 'tenure',
        tenures: [{ shopId: 's1', startAt: new Date(2026, 2, 1), endAt: null }],
      });
      await expect(
        svc.filterAccessibleShopImages('u1', [{ shopId: 's1', month: '未结算', relativeUrl: '/missing' }]),
      ).resolves.toEqual([true]);
    });

    it('resolveShopIdByCode 命中 5 分钟缓存时不重复查库', async () => {
      const prisma = { paintShop: { findUnique: jest.fn().mockResolvedValue({ id: 'shop-9' }) } };
      const svc = new UserShopService(prisma as any);
      await expect(svc.resolveShopIdByCode('ST')).resolves.toBe('shop-9');
      await expect(svc.resolveShopIdByCode('ST')).resolves.toBe('shop-9');
      expect(prisma.paintShop.findUnique).toHaveBeenCalledTimes(1);
    });
  });

  describe('UploadResignController 图片签名续签', () => {
    const secret = 'test-resign-secret-0123456789';
    // 复用 uploads/paint 下任一已存在目录，只写唯一临时文件并在测后 unlink（不新建/删除目录）
    let relDir = '';
    let shopCode = '';
    let monthDir = '';
    const paintRoot = path.join(UPLOAD_DIR, 'paint');
    outer: for (const sc of fs.readdirSync(paintRoot)) {
      const scDir = path.join(paintRoot, sc);
      if (!fs.statSync(scDir).isDirectory()) continue;
      for (const m of fs.readdirSync(scDir)) {
        const mDir = path.join(scDir, m);
        if (fs.statSync(mDir).isDirectory()) {
          relDir = mDir;
          shopCode = sc;
          monthDir = m;
          break outer;
        }
      }
    }
    if (!relDir) throw new Error('uploads/paint 下无可用目录用于临时测试文件');
    const fileName = `TMP_RS_${process.pid}.jpg`;
    const relFile = path.join(relDir, fileName);
    const relUrl = `/uploads/paint/${shopCode}/${monthDir}/${fileName}`;

    // 额外在「未结算」中文目录建一个临时文件，验证 URL 编码中文目录续签与任期判定
    const unassignedDir = path.join(paintRoot, shopCode, '未结算');
    const unassignedFile = path.join(unassignedDir, fileName);
    const unassignedRelUrl = `/uploads/paint/${shopCode}/未结算/${fileName}`;

    beforeAll(() => {
      fs.writeFileSync(relFile, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
      if (fs.existsSync(unassignedDir)) fs.writeFileSync(unassignedFile, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    });

    afterAll(() => {
      if (fs.existsSync(relFile)) fs.unlinkSync(relFile);
      if (fs.existsSync(unassignedFile)) fs.unlinkSync(unassignedFile);
    });

    function buildCtrl(accessible: boolean | boolean[] = true) {
      const flags = Array.isArray(accessible) ? accessible : null;
      const prisma = {};
      const userShop = {
        resolveShopIdByCode: jest.fn(async (code: string) => (code === shopCode ? 'shop-db-1' : null)),
        filterAccessibleShopImages: jest.fn(async (_uid: string, items: unknown[]) =>
          items.map((_, i) => (flags ? (flags[i] ?? false) : accessible)),
        ),
      };
      return {
        ctrl: new UploadResignController(prisma as any, userShop as any, { jwtSecret: secret }),
        userShop,
      };
    }

    it('已登录且有门店权限：返回有效新签名 URL（完整 URL 与相对路径均可）', async () => {
      const { ctrl } = buildCtrl(true);
      const res: any = await ctrl.resign({ path: `https://cdn.example.com${relUrl}?expires=1&sig=bad` }, { user: { uid: 'u1' } } as any);
      const newUrl: string = res.data.url;
      expect(newUrl).toContain(relUrl + '?');
      const u = new URL(newUrl, 'http://localhost');
      expect(verifyUploadImageSignature(secret, shopCode, monthDir, fileName, u.searchParams.get('expires')!, u.searchParams.get('sig')!)).toBe(true);
    });

    it('越权或不在任期内的图片拒绝续签（403）', async () => {
      const { ctrl } = buildCtrl(false);
      await expect(ctrl.resign({ path: relUrl }, { user: { uid: 'u2' } } as any)).rejects.toThrow(ForbiddenException);
      await expect(ctrl.resign({ path: relUrl }, { user: { uid: 'u2' } } as any)).rejects.toThrow('不在您的在岗任期内');
    });

    it('路径穿越或非图片上传路径被拒绝（含编码 %2E%2E）', async () => {
      const { ctrl } = buildCtrl(true);
      await expect(ctrl.resign({ path: '/uploads/paint/../../etc/passwd' }, { user: { uid: 'u1' } } as any)).rejects.toThrow(NotFoundException);
      await expect(ctrl.resign({ path: `/uploads/paint/${shopCode}/2026-12/%2E%2E%2Fsecret.jpg` }, { user: { uid: 'u1' } } as any)).rejects.toThrow(NotFoundException);
      await expect(ctrl.resign({ path: '/uploads/other/shop/2026-12/a.jpg' }, { user: { uid: 'u1' } } as any)).rejects.toThrow(NotFoundException);
    });

    it('磁盘文件不存在时返回 404（防止前端无限重签循环）', async () => {
      const { ctrl } = buildCtrl(true);
      await expect(ctrl.resign({ path: `/uploads/paint/${shopCode}/${monthDir}/not-exist-${process.pid}.jpg` }, { user: { uid: 'u1' } } as any)).rejects.toThrow(NotFoundException);
    });

    it('「未结算」中文目录被浏览器编码为百分号路径时仍能正确解码目录名（不依赖磁盘目录是否存在）', async () => {
      const { ctrl, userShop } = buildCtrl(false);
      const encodedSrc = `/uploads/paint/${shopCode}/${encodeURIComponent('未结算')}/${fileName}`;
      const res: any = await ctrl.resign({ paths: [encodedSrc] }, { user: { uid: 'u1' } } as any);
      // 权限拒绝但路径已成功解析：results 回传权限错误而非路径格式错误
      expect(res.data.results[0].error).toContain('不在您的在岗任期内');
      const filteredItems = userShop.filterAccessibleShopImages.mock.calls[0][1] as Array<{ month: string; relativeUrl: string }>;
      expect(filteredItems[0].month).toBe('未结算');
      expect(filteredItems[0].relativeUrl).toBe(unassignedRelUrl);
    });

    it('批量续签：一次权限检查与同店一次门店解析，按输入顺序逐条返回且不拖垮整批', async () => {
      const { ctrl, userShop } = buildCtrl([true, false, true]);
      const missingPath = `/uploads/paint/${shopCode}/${monthDir}/missing-${process.pid}.jpg`;
      const badPath = '/uploads/paint/../../etc/passwd';
      const res: any = await ctrl.resign(
        { paths: [relUrl, unassignedRelUrl, missingPath, badPath] },
        { user: { uid: 'u1' } } as any,
      );
      const results = res.data.results as Array<{ path: string; url?: string; error?: string }>;
      expect(results).toHaveLength(4);
      expect(results.map(r => r.path)).toEqual([relUrl, unassignedRelUrl, missingPath, badPath]);
      expect(results[0].url).toContain(relUrl + '?expires=');
      expect(results[1].error).toContain('不在您的在岗任期内'); // 无权限且未做多余磁盘 stat
      expect(results[2].error).toBe('图片不存在或已被删除');
      expect(results[3].error).toBeTruthy();
      // 注意：前 4 条里 filterAccessibleShopImages 只被调用 1 次；missingPath 与 relUrl 属同一门店，resolveShopIdByCode 只查 1 次
      expect(userShop.filterAccessibleShopImages).toHaveBeenCalledTimes(1);
      expect(userShop.resolveShopIdByCode).toHaveBeenCalledTimes(1);
    });

    it('批量参数上限与空参数校验', async () => {
      const { ctrl } = buildCtrl(true);
      await expect(ctrl.resign({} as any, { user: { uid: 'u1' } } as any)).rejects.toThrow(BadRequestException);
      await expect(
        ctrl.resign({ paths: Array.from({ length: 51 }, () => relUrl) }, { user: { uid: 'u1' } } as any),
      ).rejects.toThrow(BadRequestException);
    });
  });
});
