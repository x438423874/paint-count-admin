import { ref } from 'vue';
import { getMyPerms } from '@/service/api/paint';
import { useAuthStore } from '@/store/modules/auth';

/** 权限点缓存（响应式，会话级）：来自 GET /paint/user-shop/my-perms， 与后端 PermGuard 共用同一注册表口径；加载失败/未就绪时回退角色码判断 */
const permsCache = ref<string[] | null>(null);
/** 并发请求去重：登录后与路由初始化可能同时触发拉取 */
let pendingFetch: Promise<void> | null = null;
/** 请求序号：退出/切换账号后忽略上一账号仍在途的响应 */
let fetchSeq = 0;

/** 退出登录/切换账号后调用：清除权限点缓存，避免新账号沿用上一账号的按钮显隐 */
export function resetPermsCache(): void {
  fetchSeq += 1;
  permsCache.value = null;
  pendingFetch = null;
}

/** 拉取当前用户权限点集合（登录/刷新后用户信息就绪时调用） */
export async function fetchMyPerms(): Promise<void> {
  // 已有权限数据时跳过（登录与刷新初始化可能各调一次），减少无效请求
  if (Array.isArray(permsCache.value)) return;
  if (pendingFetch) {
    await pendingFetch;
    return;
  }

  const seq = fetchSeq + 1;
  fetchSeq = seq;
  pendingFetch = (async () => {
    try {
      const res: any = await getMyPerms();
      const list = res?.data ?? res;
      if (seq === fetchSeq) permsCache.value = Array.isArray(list) ? list : [];
    } catch {
      // 拉取失败保持 null，后续可重试，can* 回退角色码
      if (seq === fetchSeq) permsCache.value = null;
    } finally {
      if (seq === fetchSeq) pendingFetch = null;
    }
  })();
  await pendingFetch;
}

/** 确保权限点已加载（缓存未就绪时等待一次拉取） */
export async function ensureMyPerms(): Promise<void> {
  if (permsCache.value === null) await fetchMyPerms();
}

/** 是否拥有指定权限点 */
export function hasPerm(perm: string): boolean {
  return permsCache.value?.includes(perm) ?? false;
}

/** 是否拥有任意一个指定权限点 */
function hasAnyPerm(perms: string[]): boolean {
  if (!permsCache.value) return false;
  return perms.some(perm => permsCache.value!.includes(perm));
}

/** 权限点是否已就绪（未就绪时 can* 函数回退角色码判断） */
function permReady(): boolean {
  return permsCache.value !== null;
}

/** 权限点集合是否已成功加载 */
export function isPermsReady(): boolean {
  return permReady();
}

/**
 * Web 后台权限判断工具
 *
 * 角色体系：
 *
 * - ROLE_SUPER / R_SUPER 超级管理员（全部权限）
 * - ROLE_SHOP_ADMIN 门店管理员（本门店全部权限，含审核/删除）
 * - ROLE_SHOP_STAFF 门店员工（不能审核/删除/批量OCR）
 * - ROLE_FINANCE 财务（仅查看，不应使用H5）
 * - ROLE_VIEWER 只读用户（不能审核/删除/批量OCR/编辑）
 * - ROLE_ADMIN / ROLE_USER 兼容旧角色
 *
 * 权限点优先；权限点未就绪（请求失败）时才回退角色码，保证弱网下仍可用。 所有权限点与后端 @UsePermissions({ resource, action }) 一一对应：`${resource}:${action}`。
 */

/** 判断当前用户是否拥有指定角色之一 */
export function hasRole(...roleCodes: string[]): boolean {
  const authStore = useAuthStore();
  const roles = authStore.userInfo.roles || [];
  return roleCodes.some(code => roles.includes(code));
}

/** 是否为超级管理员 */
export function isSuperAdmin(): boolean {
  return hasRole('ROLE_SUPER', 'R_SUPER');
}

/** 是否为财务（看所有门店，只读） */
export function isFinance(): boolean {
  return hasRole('ROLE_FINANCE');
}

// ==================== 工单（paint:work-order:*） ====================

/** 是否可新建工单（手动录入 / OCR 识别，paint:work-order:create） */
export function canCreateWorkOrder(): boolean {
  if (permReady()) return hasPerm('paint:work-order:create');
  return !hasRole('ROLE_VIEWER', 'ROLE_FINANCE');
}

/** 是否可编辑已有工单（编辑/返工，paint:work-order:update） */
export function canUpdateWorkOrder(): boolean {
  if (permReady()) return hasPerm('paint:work-order:update');
  return !hasRole('ROLE_VIEWER', 'ROLE_FINANCE');
}

/** 是否可编辑工单（兼容旧调用，等同新建权；编辑已有工单请用 canUpdateWorkOrder） */
export function canEdit(): boolean {
  return canCreateWorkOrder();
}

/** 是否可快速录入（paint:work-order:quick-create） */
export function canQuickCreate(): boolean {
  if (permReady()) return hasPerm('paint:work-order:quick-create');
  return !hasRole('ROLE_VIEWER', 'ROLE_FINANCE');
}

/** 是否可批量创建工单（paint:work-order:batch-create） */
export function canBatchCreate(): boolean {
  if (permReady()) return hasPerm('paint:work-order:batch-create');
  return hasRole('ROLE_SUPER', 'R_SUPER', 'ROLE_SHOP_ADMIN');
}

/** 是否可导入工单（paint:work-order:import） */
export function canImportWorkOrder(): boolean {
  if (permReady()) return hasPerm('paint:work-order:import');
  return isSuperAdmin();
}

/** 是否可审核工单（权限点优先，角色码回退） */
export function canAudit(): boolean {
  if (permReady()) return hasPerm('paint:work-order:audit');
  return hasRole('ROLE_SUPER', 'R_SUPER', 'ROLE_SHOP_ADMIN');
}

/** 是否可取消审核（paint:work-order:unaudit） */
export function canUnaudit(): boolean {
  if (permReady()) return hasPerm('paint:work-order:unaudit');
  return hasRole('ROLE_SUPER', 'R_SUPER', 'ROLE_SHOP_ADMIN');
}

/** 是否可删除工单（权限点优先，角色码回退） */
export function canDelete(): boolean {
  if (permReady()) return hasPerm('paint:work-order:delete');
  return hasRole('ROLE_SUPER', 'R_SUPER', 'ROLE_SHOP_ADMIN');
}

/** 是否可标记/取消异常（权限点优先）：门店管理员默认未授权，仅超管回退 */
export function canAbnormal(): boolean {
  if (permReady()) return hasPerm('paint:work-order:abnormal');
  return isSuperAdmin();
}

/** 是否可作废工单（paint:work-order:void） */
export function canVoidWorkOrder(): boolean {
  if (permReady()) return hasPerm('paint:work-order:void');
  return isSuperAdmin();
}

/** 是否可恢复作废工单（paint:work-order:unvoid） */
export function canUnvoidWorkOrder(): boolean {
  if (permReady()) return hasPerm('paint:work-order:unvoid');
  return isSuperAdmin();
}

/** 是否可导出工单 Excel（权限点优先，角色码回退） */
export function canExportWorkOrder(): boolean {
  if (permReady()) return hasPerm('paint:work-order:export');
  return hasRole('ROLE_SUPER', 'R_SUPER', 'ROLE_SHOP_ADMIN');
}

/** 是否可合并工单（权限点优先，角色码回退） */
export function canMerge(): boolean {
  if (permReady()) return hasPerm('paint:work-order:merge');
  return hasRole('ROLE_SUPER', 'R_SUPER', 'ROLE_SHOP_ADMIN');
}

/** 是否可结算（paint:work-order:settle）：结算口径仅超级管理员回退 */
export function canSettle(): boolean {
  if (permReady()) return hasPerm('paint:work-order:settle');
  return isSuperAdmin();
}

/** 是否可取消结算（paint:work-order:unsettle） */
export function canUnsettle(): boolean {
  if (permReady()) return hasPerm('paint:work-order:unsettle');
  return isSuperAdmin();
}

/** 是否可批量结算（paint:work-order:batch-settle） */
export function canBatchSettle(): boolean {
  if (permReady()) return hasPerm('paint:work-order:batch-settle');
  return isSuperAdmin();
}

/** 是否可批量取消结算（paint:work-order:batch-unsettle） */
export function canBatchUnsettle(): boolean {
  if (permReady()) return hasPerm('paint:work-order:batch-unsettle');
  return isSuperAdmin();
}

/** 是否可对账（paint:work-order:reconcile） */
export function canReconcile(): boolean {
  if (permReady()) return hasPerm('paint:work-order:reconcile');
  return isSuperAdmin();
}

/** 是否可维护工单明细项目（paint:work-order:items） */
export function canManageWorkOrderItems(): boolean {
  if (permReady()) return hasPerm('paint:work-order:items');
  return !hasRole('ROLE_VIEWER', 'ROLE_FINANCE');
}

/** 是否可使用一键OCR批量填充（权限点优先，角色码回退） */
export function canBatchOcr(): boolean {
  if (permReady()) return hasPerm('paint:work-order:batch-ocr');
  return hasRole('ROLE_SUPER', 'R_SUPER', 'ROLE_SHOP_ADMIN');
}

/** OCR 入口显隐口径（与 H5 一致，复用批量 OCR 权限点）：无权限时不渲染 OCR 入口、不发 OCR 请求 */
export function canOcr(): boolean {
  return canBatchOcr();
}

// ==================== 图片池（paint:pending-image:*） ====================

export type PendingImageAction = 'upload' | 'match' | 'assign' | 'create-order' | 'correct' | 'retry' | 'delete';

/** 图片池各操作权限（权限点优先；未就绪时回退到工单编辑权，与旧行为一致） */
export function canPending(action: PendingImageAction): boolean {
  if (permReady()) return hasPerm(`paint:pending-image:${action}`);
  return canEdit();
}

/** 是否可进入图片池（任一图片池操作权限；未就绪回退工单编辑权） */
export function canAccessPendingImage(): boolean {
  if (permReady()) {
    return hasAnyPerm([
      'paint:pending-image:upload',
      'paint:pending-image:match',
      'paint:pending-image:assign',
      'paint:pending-image:create-order',
      'paint:pending-image:correct',
      'paint:pending-image:retry',
      'paint:pending-image:delete'
    ]);
  }
  return canEdit();
}

// ==================== 车辆档案（paint:vehicle:*） ====================

/** 是否可新增车辆（权限点优先，未就绪时仅超管） */
export function canManageVehicle(): boolean {
  if (permReady()) return hasPerm('paint:vehicle:create');
  return isSuperAdmin();
}

/** 车辆档案编辑（权限点优先，未就绪时仅超管） */
export function canVehicleUpdate(): boolean {
  if (permReady()) return hasPerm('paint:vehicle:update');
  return isSuperAdmin();
}

/** 车辆档案删除（权限点优先，未就绪时仅超管） */
export function canVehicleDelete(): boolean {
  if (permReady()) return hasPerm('paint:vehicle:delete');
  return isSuperAdmin();
}

/** 是否可进入车辆管理（任一车辆写权限；读接口登录即可，入口按写权限显隐） */
export function canAccessVehicle(): boolean {
  if (permReady()) {
    return hasAnyPerm(['paint:vehicle:create', 'paint:vehicle:update', 'paint:vehicle:delete']);
  }
  return isSuperAdmin();
}

// ==================== 封单（paint:seal:*） ====================

/** 是否可执行封单（paint:seal:seal） */
export function canSeal(): boolean {
  if (permReady()) return hasPerm('paint:seal:seal');
  return isSuperAdmin();
}

/** 是否可执行解封（paint:seal:unseal） */
export function canUnseal(): boolean {
  if (permReady()) return hasPerm('paint:seal:unseal');
  return isSuperAdmin();
}

/** 是否可查看封单数据（paint:seal:read） */
export function canReadSeal(): boolean {
  if (permReady()) return hasPerm('paint:seal:read');
  return !hasRole('ROLE_VIEWER');
}

/** 是否可执行封单/解封（兼容旧调用，等同封单权；解封请用 canUnseal） */
export function canSealOperate(): boolean {
  return canSeal();
}

// ==================== 统计（paint:statistics:*） ====================

/** 是否可导出统计数据（权限点优先，角色码回退） */
export function canExportStatistics(): boolean {
  if (permReady()) return hasPerm('paint:statistics:export');
  return hasRole('ROLE_SUPER', 'R_SUPER', 'ROLE_FINANCE');
}

// ==================== 授权管理（authorization:*） ====================

/** 是否可分配用户角色（authorization:assign-users） */
export function canAssignUsers(): boolean {
  if (permReady()) return hasPerm('authorization:assign-users');
  return isSuperAdmin();
}

/** 是否可分配角色路由（authorization:assign-routes） */
export function canAssignRoutes(): boolean {
  if (permReady()) return hasPerm('authorization:assign-routes');
  return isSuperAdmin();
}

// ==================== 门店 ====================

/** 是否可管理门店（创建/编辑/删除门店，仅超管） */
export function canManageShop(): boolean {
  return isSuperAdmin();
}
