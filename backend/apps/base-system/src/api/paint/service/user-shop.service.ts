import { Injectable, ForbiddenException, BadRequestException } from '@nestjs/common';

import { CacheConstant } from '@lib/constants/cache.constant';
import { PrismaService } from '@lib/shared/prisma/prisma.service';
import { RedisUtility } from '@lib/shared/redis/redis.util';

import {
  OrderAccessScope,
  OrderTenure,
  tenureCoversMonth,
  tenureCoversOrder,
} from './paint-calculation';
import { PaintStatsCache } from './paint-stats-cache';

/**
 * 用户-门店绑定服务
 * 实现"用户只能访问绑定门店的数据"的数据权限隔离
 *
 * 在岗期规则（门店负责人/员工只能看自己在岗时的数据）：
 *  - 绑定行带有 start_at（在岗开始）/ end_at（离岗时间，空 = 在岗中）
 *  - 工单归属口径：结算月份 settlementMonth 优先（工单日期可能录错），未结算按录入时间 createdAt 年月兜底
 *  - 列表/统计：工单归属月份必须落在任期内
 *  - 离岗（end_at 有值）后：保留只读查看任期数据，不能录单/改配置
 *
 * 角色绕过规则：
 *  - ROLE_SUPER（超级管理员）：不限制，可访问所有门店
 *  - ROLE_FINANCE（财务）：不限制，可查看所有门店数据（只读由按钮权限控制）
 *  - 其他角色：只能访问绑定门店任期内的工作单数据
 */
@Injectable()
export class UserShopService {
  /** 拥有全门店访问权限的角色代码 */
  private static readonly BYPASS_ROLE_CODES = ['ROLE_SUPER', 'R_SUPER', 'ROLE_FINANCE'];
  /** 权限点集合进程内缓存（TTL 30s，与 AuthZGuard 口径一致，避免每个列表请求重复查 3 张表） */
  private static readonly PERM_CACHE_TTL_MS = 30_000;
  private static permCache = new Map<string, { perms: string[]; expires: number }>();

  /** 门店编码 → shopId 共享缓存（门店极少变更，5 分钟过期；供图片读取/续签两个控制器复用） */
  private readonly shopCodeCache = new Map<string, { shopId: string | null; at: number }>();

  constructor(private readonly prisma: PrismaService) {}

  /**
   * 按门店编码解析 shopId（带 5 分钟缓存；门店不存在也缓存 null 防穿透）
   */
  async resolveShopIdByCode(code: string): Promise<string | null> {
    const now = Date.now();
    const hit = this.shopCodeCache.get(code);
    if (hit && now - hit.at < 5 * 60_000) {
      return hit.shopId;
    }
    const shop = await this.prisma.paintShop.findUnique({
      where: { code },
      select: { id: true },
    });
    if (this.shopCodeCache.size >= 500) {
      for (const [key, entry] of this.shopCodeCache) {
        if (now - entry.at >= 5 * 60_000) this.shopCodeCache.delete(key);
      }
    }
    this.shopCodeCache.set(code, { shopId: shop?.id || null, at: now });
    return shop?.id || null;
  }

  /**
   * 获取用户绑定的门店任期列表（含离岗留痕行）
   */
  async getBoundShopRows(
    userId: string,
  ): Promise<{ shopId: string; startAt: Date; endAt: Date | null }[]> {
    const rows = await this.prisma.sysUserShop.findMany({
      where: { userId },
      select: { shopId: true, startAt: true, endAt: true },
    });
    return rows.map((r: any) => ({ shopId: r.shopId, startAt: r.startAt, endAt: r.endAt ?? null }));
  }

  /**
   * 获取用户绑定的门店ID列表（不含绕过判断，仅返回绑定关系，含离岗留痕）
   */
  async getBoundShopIds(userId: string): Promise<string[]> {
    const rows = await this.getBoundShopRows(userId);
    return [...new Set(rows.map(r => r.shopId))];
  }

  /**
   * 获取工单数据访问范围（含在岗期）
   * - 超管/财务：{ kind: 'all' } 不限制
   * - 普通用户：按绑定门店的任期过滤；未绑定任何门店 → { kind: 'none' }
   */
  async getOrderAccessScope(userId: string): Promise<OrderAccessScope> {
    if (await this.isBypassUser(userId)) {
      return { kind: 'all' };
    }
    const rows = await this.getBoundShopRows(userId);
    if (rows.length === 0) return { kind: 'none' };
    const tenures: OrderTenure[] = rows.map(r => ({
      shopId: r.shopId,
      startAt: r.startAt,
      endAt: r.endAt,
    }));
    return { kind: 'tenure', tenures };
  }

  /**
   * 是否可查看客户明文信息（权限点 paint:work-order:view-customer，门店管理员/超管默认有）
   */
  async canViewCustomerInfo(userId: string): Promise<boolean> {
    const perms = await this.getMyPerms(userId);
    return perms.includes('paint:work-order:view-customer');
  }

  /**
   * 获取当前用户拥有的权限点集合（前端按钮显隐用）
   * 来源：sys_menu.permission 权限标识串（芋道式），与 AuthZGuard 同一数据源；
   * 标识格式 `${resource}:${action}`（如 paint:work-order:audit）
   */
  async getMyPerms(userId: string): Promise<string[]> {
    const now = Date.now();
    const cached = UserShopService.permCache.get(userId);
    if (cached && cached.expires > now) {
      return cached.perms;
    }
    const perms = await this.queryMyPerms(userId);
    if (UserShopService.permCache.size >= 500) {
      for (const [key, entry] of UserShopService.permCache) {
        if (entry.expires <= now) UserShopService.permCache.delete(key);
      }
    }
    UserShopService.permCache.set(userId, {
      perms,
      expires: now + UserShopService.PERM_CACHE_TTL_MS,
    });
    return perms;
  }

  private async queryMyPerms(userId: string): Promise<string[]> {
    // 芋道式：权限点 = 用户角色绑定的菜单行上的 permission 标识串（sys_menu）
    const roleIds = await this.prisma.sysUserRole
      .findMany({ where: { userId }, select: { roleId: true } })
      .then((rows) => rows.map((r) => r.roleId));
    if (roleIds.length === 0) return [];

    const roleMenus = await this.prisma.sysRoleMenu.findMany({
      where: { roleId: { in: roleIds } },
      select: { menuId: true },
    });
    const menuIds = [...new Set(roleMenus.map((rm) => rm.menuId))];
    if (menuIds.length === 0) return [];

    const menus = await this.prisma.sysMenu.findMany({
      where: { id: { in: menuIds }, permission: { not: null } },
      select: { permission: true },
    });
    return [...new Set(menus.map((m) => m.permission!).filter(Boolean))];
  }

  /**
   * 获取当前用户的数据可见范围摘要（H5 提示用）
   * - all：超管/财务不限制
   * - none：未绑定任何门店
   * - tenure：按绑定门店的在岗期可见（含离岗留痕门店）
   */
  async getMyScope(
    userId: string,
  ): Promise<{
    kind: 'all' | 'none' | 'tenure';
    shops: { shopId: string; shopName: string; startAt: Date; endAt: Date | null }[];
  }> {
    if (await this.isBypassUser(userId)) {
      return { kind: 'all', shops: [] };
    }
    const rows = await this.prisma.sysUserShop.findMany({
      where: { userId },
      select: {
        startAt: true,
        endAt: true,
        shop: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: 'asc' },
    });
    if (rows.length === 0) return { kind: 'none', shops: [] };
    return {
      kind: 'tenure',
      shops: rows.map((r: any) => ({
        shopId: r.shop.id,
        shopName: r.shop.name,
        startAt: r.startAt,
        endAt: r.endAt,
      })),
    };
  }

  /**
   * 获取用户可访问的门店ID列表（门店级，不含时间维度，用于门店列表/车辆/配置类接口）
   * - 超管/财务：返回 null 表示不限制
   * - 其他用户：返回绑定的门店ID列表（可能为空数组）
   */
  async getAccessibleShopIds(userId: string): Promise<string[] | null> {
    if (await this.isBypassUser(userId)) {
      return null; // null = 不限制
    }
    return this.getBoundShopIds(userId);
  }

  /**
   * 判断用户是否为绕过权限的角色（超管/财务）
   */
  async isBypassUser(userId: string): Promise<boolean> {
    const roleCodes = await this.getUserRoleCodes(userId);
    return UserShopService.BYPASS_ROLE_CODES.some((c) => roleCodes.includes(c));
  }

  /**
   * 判断用户是否拥有指定角色之一
   */
  async hasAnyRole(userId: string, roleCodes: string[]): Promise<boolean> {
    const codes = await this.getUserRoleCodes(userId);
    return roleCodes.some((c) => codes.includes(c));
  }

  /**
   * 断言用户可执行管理类操作（审核/反审核/删除/合并/结算/作废/批量OCR等）
   * 与前端 canAudit/canDelete/canMerge/canSettle/canBatchOcr 的角色约定一致：
   * 仅超管（ROLE_SUPER/R_SUPER）与门店管理员（ROLE_SHOP_ADMIN）
   */
  async assertCanManage(userId: string): Promise<void> {
    const ok = await this.hasAnyRole(userId, ['ROLE_SUPER', 'R_SUPER', 'ROLE_SHOP_ADMIN']);
    if (!ok) {
      throw new ForbiddenException('仅门店管理员及以上角色可执行此操作');
    }
  }

  /**
   * 断言用户可录单/编辑工单
   * 与前端 canEdit 约定一致：只读用户（ROLE_VIEWER）与财务（ROLE_FINANCE）不可编辑
   */
  async assertCanEdit(userId: string): Promise<void> {
    const forbidden = await this.hasAnyRole(userId, ['ROLE_VIEWER', 'ROLE_FINANCE']);
    if (forbidden) {
      throw new ForbiddenException('当前角色为只读，无法编辑工单');
    }
  }

  /**
   * 判断用户是否为超级管理员
   */
  async isSuperAdmin(userId: string): Promise<boolean> {
    const roleCodes = await this.getUserRoleCodes(userId);
    return roleCodes.some(code => code === 'ROLE_SUPER' || code === 'R_SUPER');
  }

  /**
   * 获取用户的角色代码列表（优先从 Redis 缓存读取，回退到数据库）
   */
  async getUserRoleCodes(userId: string): Promise<string[]> {
    // 优先从登录态缓存读取
    try {
      const cached = await RedisUtility.instance.smembers(
        `${CacheConstant.AUTH_TOKEN_PREFIX}${userId}`,
      );
      if (cached && cached.length > 0) {
        return cached;
      }
    } catch {
      // Redis 不可用时回退到数据库
    }

    // 回退：从数据库查询（SysUserRole 无关联字段，需两步查询）
    const userRoles = await this.prisma.sysUserRole.findMany({
      where: { userId },
      select: { roleId: true },
    });
    if (userRoles.length === 0) return [];
    const roleIds = userRoles.map((r: any) => r.roleId);
    const roles = await this.prisma.sysRole.findMany({
      where: { id: { in: roleIds } },
      select: { code: true },
    });
    return roles.map((r: any) => r.code);
  }

  /**
   * 在岗期日期统一截断到本地当天 00:00（日期精度，不含时分秒）
   */
  private startOfDay(d: Date): Date {
    return new Date(d.getFullYear(), d.getMonth(), d.getDate());
  }

  /**
   * 设置用户绑定的门店（全量覆盖，语义为"当前在岗门店集合"）
   * 多段任期模型：同一门店可存在多段互不覆盖的任期记录
   * - 移除的门店 → 将该门店当前未离岗（end_at IS NULL）的行置为离岗留痕
   * - 曾绑定但已离岗的门店重新勾选 → 新增一段新任期行（保留旧行 startAt/endAt 不被覆盖）
   * - 新增的门店 → 新增在岗记录（开始时间可指定）
   */
  async bindShops(
    userId: string,
    shopIds: string[],
    startAtMap?: Record<string, string | Date>,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx: any) => {
      const existing = await tx.sysUserShop.findMany({
        where: { userId },
        select: { id: true, shopId: true, endAt: true },
      });
      const openShopIds = new Set<string>(
        existing.filter((r: any) => r.endAt == null).map((r: any) => r.shopId as string),
      );
      const targetIds = [...new Set(shopIds)];
      const now = this.startOfDay(new Date());
      const resolveStart = (shopId: string): Date => {
        const custom = startAtMap?.[shopId];
        return custom ? this.startOfDay(new Date(custom)) : now;
      };

      // 1. 取消勾选的门店 → 关闭其当前在岗中的任期行
      const removedIds = [...openShopIds].filter((id) => !targetIds.includes(id));
      if (removedIds.length > 0) {
        await tx.sysUserShop.updateMany({
          where: { userId, shopId: { in: removedIds }, endAt: null },
          data: { endAt: now },
        });
      }

      // 2. 重新上岗（曾有历史行但当前无在岗行）与首次新增 → 一律插入新任期行
      const toCreateIds = targetIds.filter((id) => !openShopIds.has(id));
      if (toCreateIds.length > 0) {
        await tx.sysUserShop.createMany({
          data: toCreateIds.map((shopId: string) => ({
            userId,
            shopId,
            startAt: resolveStart(shopId),
          })),
        });
      }
    });

    // 用户可见门店范围变了，其统计缓存的口径也随之变化，需要全量失效
    PaintStatsCache.invalidate().catch(() => undefined);
  }

  /**
   * 调整指定门店某段任期的在岗期（超管用：回填历史开始时间 / 修正离岗时间）
   * 优先按 tenureId 精确调整对应历史区间；未传 tenureId 时兼容旧调用，取该门店最近一段任期
   */
  async updateTenure(
    userId: string,
    shopId: string,
    startAt: Date,
    endAt: Date | null,
    tenureId?: string,
  ): Promise<void> {
    // 在岗期仅日期精度，统一截断到当天 00:00
    const normalizedStart = this.startOfDay(new Date(startAt));
    const normalizedEnd = endAt ? this.startOfDay(new Date(endAt)) : null;
    if (Number.isNaN(normalizedStart.getTime()) || (normalizedEnd && Number.isNaN(normalizedEnd.getTime()))) {
      throw new BadRequestException('时间格式错误');
    }
    if (normalizedEnd && normalizedEnd < normalizedStart) {
      throw new BadRequestException('离岗时间不能早于在岗开始时间');
    }
    const row = await this.prisma.sysUserShop.findFirst({
      where: tenureId ? { id: tenureId, userId, shopId } : { userId, shopId },
      orderBy: { startAt: 'desc' },
    });
    if (!row) throw new BadRequestException('该用户未绑定该门店任期');

    if (!normalizedEnd) {
      const otherOpen = await this.prisma.sysUserShop.findFirst({
        where: { userId, shopId, endAt: null, id: { not: row.id } },
        select: { id: true },
      });
      if (otherOpen) {
        throw new BadRequestException('该门店已存在一段在岗中的任期，请先将原任期设为离岗');
      }
    }

    await this.prisma.sysUserShop.update({
      where: { id: row.id },
      data: { startAt: normalizedStart, endAt: normalizedEnd },
    });
    PaintStatsCache.invalidate().catch(() => undefined);
  }

  /**
   * 获取用户绑定的门店任期列表（含门店详细信息与多段任期）
   * id 保持为 shopId（兼容现有前端勾选逻辑），tenureId 为任期行主键
   */
  async getBoundShops(userId: string) {
    const rows = await this.prisma.sysUserShop.findMany({
      where: { userId },
      select: {
        id: true,
        startAt: true,
        endAt: true,
        shop: {
          select: {
            id: true,
            name: true,
            code: true,
            brand: true,
            status: true,
          },
        },
      },
      orderBy: [{ startAt: 'desc' }, { createdAt: 'desc' }],
    });
    return rows.map((r: any) => ({
      ...r.shop,
      tenureId: r.id,
      startAt: r.startAt,
      endAt: r.endAt,
    }));
  }

  /**
   * 校验用户是否有权访问指定门店（门店级，读/配置类操作）
   * 无权则抛出 ForbiddenException；超管/财务自动通过
   */
  async assertShopAccess(userId: string, shopId: string): Promise<void> {
    if (await this.isBypassUser(userId)) return;
    const boundIds = await this.getBoundShopIds(userId);
    if (!boundIds.includes(shopId)) {
      throw new ForbiddenException('无权访问该门店数据');
    }
  }

  /**
   * 校验用户在指定门店是否在岗（录单/导入/改配置等写操作要求在岗中）
   * 超管/财务自动通过
   */
  async assertShopOnDuty(userId: string, shopId: string): Promise<void> {
    if (await this.isBypassUser(userId)) return;
    const rows = await this.getBoundShopRows(userId);
    const onDuty = rows.some((r) => r.shopId === shopId && !r.endAt);
    if (!onDuty) {
      throw new ForbiddenException('您已离岗或未绑定该门店，无法执行此操作');
    }
  }

  /**
   * 纯内存判断：给定已预取的访问范围，是否有权查看某工单（与 assertWorkOrderAccess 同口径）
   */
  scopeCoversOrder(
    scope: OrderAccessScope,
    order: { shopId: string; settlementMonth?: string | null; createdAt?: Date | string | null },
  ): boolean {
    if (scope.kind === 'all') return true;
    if (scope.kind === 'none') return false;
    return scope.tenures.some(
      t => t.shopId === order.shopId && tenureCoversOrder(t, order),
    );
  }

  /**
   * 纯内存判断：给定已预取的访问范围，是否有权访问门店某 YYYY-MM 结算月份目录
   */
  scopeCoversShopMonth(scope: OrderAccessScope, shopId: string, month: string): boolean {
    return this.scopeCoversOrder(scope, { shopId, settlementMonth: month });
  }

  /**
   * 批量过滤当前用户有权读取的图片（供续签/读图复用同一次权限范围，避免每张图重复查角色与任期）：
   * - 超管/财务（scope=all）：全部放行
   * - 目录名为 YYYY-MM：任一月任期内即可（含离岗当月只读留痕，口径与工单列表一致）
   * - 非 YYYY-MM（如「未结算」目录）：批量按图片 URL 反查一次关联工单，按工单实际归属月份判定；
   *   查不到工单记录时仅当前在岗人员放行
   * @returns 与 items 下标一一对应的布尔数组
   */
  async filterAccessibleShopImages<T extends { shopId: string; month: string; relativeUrl: string }>(
    userId: string,
    items: T[],
  ): Promise<boolean[]> {
    if (!items.length) return [];
    const scope = await this.getOrderAccessScope(userId);
    const result = new Array<boolean>(items.length).fill(false);
    const pendingUnassigned: Array<{ index: number; item: T }> = [];
    const relUrls = new Set<string>();

    items.forEach((item, index) => {
      if (/^\d{4}-\d{2}$/.test(item.month)) {
        result[index] = this.scopeCoversShopMonth(scope, item.shopId, item.month);
      } else {
        pendingUnassigned.push({ index, item });
        relUrls.add(item.relativeUrl);
      }
    });

    if (pendingUnassigned.length) {
      const images = await this.prisma.paintWorkOrderImage.findMany({
        where: { url: { in: [...relUrls] } },
        select: {
          url: true,
          order: { select: { shopId: true, settlementMonth: true, createdAt: true } },
        },
      });
      const orderByUrl = new Map<string, { shopId: string; settlementMonth: string | null; createdAt: Date }>();
      for (const img of images) {
        if (img.order) orderByUrl.set(img.url, img.order);
      }
      for (const { index, item } of pendingUnassigned) {
        const order = orderByUrl.get(item.relativeUrl);
        if (order) {
          result[index] = order.shopId === item.shopId && this.scopeCoversOrder(scope, order);
        } else {
          // 未关联到工单记录（如极端时序下的孤立文件）：仅超管/财务或当前在岗人员可读
          result[index] =
            scope.kind === 'all' ||
            (scope.kind === 'tenure' && scope.tenures.some(t => t.shopId === item.shopId && !t.endAt));
        }
      }
    }
    return result;
  }

  /**
   * 校验用户是否有权读取指定门店某月份目录下的图片（与工单任期口径一致）
   */
  async assertShopImageAccess(userId: string, shopId: string, month: string, relativeUrl: string): Promise<void> {
    const [allowed] = await this.filterAccessibleShopImages(userId, [{ shopId, month, relativeUrl }]);
    if (!allowed) {
      throw new ForbiddenException('无权访问该门店该月份的图片（不在您的在岗任期内）');
    }
  }

  /**
   * 校验用户是否有权操作指定工单（按工单所属门店 + 归属月份是否在任期内判断）
   * 归属月份：结算月份优先，未结算按录入时间年月
   * 超管/财务自动通过
   */
  async assertWorkOrderAccess(userId: string, orderId: string): Promise<void> {
    const order = await this.prisma.paintWorkOrder.findUnique({
      where: { id: orderId },
      select: { shopId: true, settlementMonth: true, createdAt: true },
    });
    if (!order) return; // 工单不存在时交给业务层抛 NotFoundException
    const scope = await this.getOrderAccessScope(userId);
    if (!this.scopeCoversOrder(scope, order)) {
      if (scope.kind === 'tenure' && !scope.tenures.some(t => t.shopId === order.shopId)) {
        throw new ForbiddenException('无权访问该门店数据');
      }
      throw new ForbiddenException('该工单不在您的在岗期间内，无权操作');
    }
  }

  /**
   * 工单「只读查看」权限（详情页专用，比操作权限宽松）：
   * 同门店同单号的跨月结算关联工单，只要组内任一工单落在查看人在岗期内，
   * 整组允许只读查看——否则跨月结算明细点进去都是「无权查看」，幅数核对无从谈起。
   * @returns true = 在岗期内完全权限；false = 依赖跨月组关联的只读查看（调用方应标记 _viewOnly）
   */
  async assertWorkOrderViewAccess(userId: string, orderId: string): Promise<boolean> {
    if (await this.isBypassUser(userId)) return true;
    const order = await this.prisma.paintWorkOrder.findUnique({
      where: { id: orderId },
      select: { shopId: true, orderNo: true, settlementMonth: true, createdAt: true },
    });
    if (!order) return true; // 工单不存在时交给业务层抛 NotFoundException
    const tenures = (await this.getBoundShopRows(userId)).filter(
      (r) => r.shopId === order.shopId,
    );
    if (tenures.length === 0) {
      throw new ForbiddenException('无权访问该门店数据');
    }
    if (tenures.some((t) => tenureCoversOrder(t, order))) return true;

    // 在岗期外：同门店同单号存在在岗期内的关联工单（跨月结算组）时放行只读查看
    if (order.orderNo) {
      const siblings = await this.prisma.paintWorkOrder.findMany({
        where: { shopId: order.shopId, orderNo: order.orderNo },
        select: { settlementMonth: true, createdAt: true },
      });
      const linkedCovered = siblings.some((sibling) =>
        tenures.some((t) => tenureCoversOrder(t, sibling)),
      );
      if (linkedCovered) return false;
    }
    throw new ForbiddenException('该工单不在您的在岗期间内，无权查看');
  }

  /**
   * 批量校验用户是否有权操作多个工单（一次性查询，避免 N+1）
   * 超管/财务自动通过
   */
  async assertWorkOrdersAccess(userId: string, orderIds: string[]): Promise<void> {
    if (orderIds.length === 0) return;
    if (await this.isBypassUser(userId)) return;
    // 一次性查询所有工单的门店与归属月份
    const orders = await this.prisma.paintWorkOrder.findMany({
      where: { id: { in: orderIds } },
      select: { id: true, shopId: true, settlementMonth: true, createdAt: true },
    });
    if (orders.length === 0) return; // 工单不存在时交给业务层抛 NotFoundException
    const tenures = await this.getBoundShopRows(userId);
    const forbidden = orders.filter((o: any) => {
      const list = tenures.filter((t) => t.shopId === o.shopId);
      if (list.length === 0) return true;
      return !list.some((t) => tenureCoversOrder(t, o));
    });
    if (forbidden.length > 0) {
      throw new ForbiddenException('存在无权操作的工单（门店未绑定或不在您的在岗期间内）');
    }
  }

  /**
   * 校验用户的任一期是否覆盖指定结算月（yyyy-MM，用于导出/对账等整月操作）
   * 超管/财务自动通过
   */
  async assertShopMonthAccess(userId: string, shopId: string, month?: string): Promise<void> {
    if (await this.isBypassUser(userId)) return;
    const tenures = (await this.getBoundShopRows(userId)).filter(
      (r) => r.shopId === shopId,
    );
    if (tenures.length === 0) {
      throw new ForbiddenException('无权访问该门店数据');
    }
    // 未指定结算月（导出全部月份）：仅要求已绑定门店；指定了结算月才做在岗期覆盖校验
    if (!month) return;
    const covered = tenures.some((t) => tenureCoversMonth(t, month));
    if (!covered) {
      throw new ForbiddenException('该结算月份不在您的在岗期间内，无权操作');
    }
  }
}
