import * as fs from 'fs';
import * as path from 'path';

import { ConflictException, NotFoundException } from '@nestjs/common';

import { UPLOAD_DIR } from './service/upload-root';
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

    beforeAll(() => {
      fs.writeFileSync(relFile, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    });

    afterAll(() => {
      if (fs.existsSync(relFile)) fs.unlinkSync(relFile);
    });

    function buildCtrl(assertShopAccess: jest.Mock) {
      const prisma = { paintShop: { findUnique: jest.fn().mockResolvedValue({ id: 'shop-db-1' }) } };
      const userShop = { assertShopAccess };
      return new UploadResignController(prisma as any, userShop as any, { jwtSecret: secret });
    }

    it('已登录且有门店权限：返回有效新签名 URL（完整 URL 与相对路径均可）', async () => {
      const ctrl = buildCtrl(jest.fn().mockResolvedValue(undefined));
      const res: any = await ctrl.resign({ path: `https://cdn.example.com${relUrl}?expires=1&sig=bad` }, { user: { uid: 'u1' } } as any);
      const newUrl: string = res.data.url;
      expect(newUrl).toContain(relUrl + '?');
      const u = new URL(newUrl, 'http://localhost');
      expect(verifyUploadImageSignature(secret, shopCode, monthDir, fileName, u.searchParams.get('expires')!, u.searchParams.get('sig')!)).toBe(true);
    });

    it('越权访问其他门店图片时拒绝续签', async () => {
      const ctrl = buildCtrl(jest.fn().mockRejectedValue(new Error('无门店权限')));
      await expect(ctrl.resign({ path: relUrl }, { user: { uid: 'u2' } } as any)).rejects.toThrow('无门店权限');
    });

    it('路径穿越或非图片上传路径被拒绝', async () => {
      const ctrl = buildCtrl(jest.fn().mockResolvedValue(undefined));
      await expect(ctrl.resign({ path: '/uploads/paint/../../etc/passwd' }, { user: { uid: 'u1' } } as any)).rejects.toThrow(NotFoundException);
      await expect(ctrl.resign({ path: '/uploads/other/shop/2026-12/a.jpg' }, { user: { uid: 'u1' } } as any)).rejects.toThrow(NotFoundException);
    });

    it('磁盘文件不存在时返回 404（防止前端无限重签循环）', async () => {
      const ctrl = buildCtrl(jest.fn().mockResolvedValue(undefined));
      await expect(ctrl.resign({ path: `/uploads/paint/${shopCode}/${monthDir}/not-exist-${process.pid}.jpg` }, { user: { uid: 'u1' } } as any)).rejects.toThrow(NotFoundException);
    });
  });
});
