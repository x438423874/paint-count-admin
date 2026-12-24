import { ref } from 'vue'
import { useUserStore } from '@/stores'
import { getMyPerms } from '@/api/paint'

/**
 * 权限点缓存（响应式，会话级）：来自 GET /paint/user-shop/my-perms，
 * 与后端 PermGuard 共用同一注册表口径；加载失败时回退角色码判断。
 * 使用 ref 保证权限点异步加载完成后，页面入口/按钮显隐能立即刷新。
 */
const permsCache = ref<string[] | null>(null)
/** 并发请求去重：登录后 info 与路由守卫可能同时触发拉取 */
let pendingFetch: Promise<void> | null = null
/** 请求序号：退出/切换账号后忽略上一账号仍在途的响应 */
let fetchSeq = 0

/** 退出/切换账号后调用：清除权限点缓存，避免新账号沿用上一账号的权限点 */
export function resetPermsCache(): void {
  fetchSeq += 1
  permsCache.value = null
  pendingFetch = null
}

/** 拉取当前用户权限点集合（登录成功后 / 应用启动时调用） */
export async function fetchMyPerms(): Promise<void> {
  // 已有权限数据时跳过（登录后 info 与预取可能各调一次），减少无效请求
  if (Array.isArray(permsCache.value))
    return
  if (pendingFetch)
    return pendingFetch

  const seq = ++fetchSeq
  pendingFetch = (async () => {
    try {
      const res = await getMyPerms()
      const list = (res as any)?.data ?? res
      if (seq === fetchSeq)
        permsCache.value = Array.isArray(list) ? list : []
    }
    catch {
      // 拉取失败保持 null，后续 ensureMyPerms 可重试，can* 回退角色码
      if (seq === fetchSeq)
        permsCache.value = null
    }
    finally {
      if (seq === fetchSeq)
        pendingFetch = null
    }
  })()
  return pendingFetch
}

/** 是否拥有指定权限点 */
export function hasPerm(perm: string): boolean {
  return !!permsCache.value && permsCache.value.includes(perm)
}

/** 是否拥有任意一个指定权限点 */
function hasAnyPerm(perms: string[]): boolean {
  if (!permsCache.value)
    return false
  return perms.some(perm => permsCache.value!.includes(perm))
}

/** 确保权限点已加载（路由守卫用：缓存未就绪时等待一次拉取；失败保持 null，由调用方宽松放行） */
export async function ensureMyPerms(): Promise<void> {
  if (permsCache.value === null)
    await fetchMyPerms()
}

/** 权限点未就绪时是否放行（宽松降级，后端 Casbin 兜底） */
function permReady(): boolean {
  return permsCache.value !== null
}

/** 权限点集合是否已成功加载（路由守卫用：false 时宽松放行页面，API 层兜底） */
export function isPermsReady(): boolean {
  return permReady()
}

/**
 * H5 端权限判断工具
 *
 * 角色体系：
 *  - ROLE_SUPER / R_SUPER     超级管理员（全部权限）
 *  - ROLE_SHOP_ADMIN          门店管理员（本门店全部权限，含审核/删除）
 *  - ROLE_SHOP_STAFF          门店员工（不能审核/删除/批量OCR）
 *  - ROLE_FINANCE             财务（仅查看，不应使用H5）
 *  - ROLE_VIEWER              只读用户（不能审核/删除/批量OCR/编辑）
 *  - ROLE_ADMIN / ROLE_USER   兼容旧角色
 *
 * 权限点优先；权限点未就绪（请求失败）时才回退角色码，保证弱网下仍可用。
 */

/** 判断当前用户是否拥有指定角色之一 */
export function hasRole(...roleCodes: string[]): boolean {
  const userStore = useUserStore()
  const roles = userStore.userInfo.roles || []
  return roleCodes.some(code => roles.includes(code))
}

/** 是否为超级管理员 */
export function isSuperAdmin(): boolean {
  return hasRole('ROLE_SUPER', 'R_SUPER')
}

/** 是否为财务（看所有门店，只读） */
export function isFinance(): boolean {
  return hasRole('ROLE_FINANCE')
}

/** 是否可新建工单（手动录入 / OCR 识别，权限点 paint:work-order:create） */
export function canCreateWorkOrder(): boolean {
  if (permReady())
    return hasPerm('paint:work-order:create')
  return !hasRole('ROLE_VIEWER', 'ROLE_FINANCE')
}

/** 是否可编辑已有工单（编辑/返工/OCR 修正，权限点 paint:work-order:update） */
export function canUpdateWorkOrder(): boolean {
  if (permReady())
    return hasPerm('paint:work-order:update')
  return !hasRole('ROLE_VIEWER', 'ROLE_FINANCE')
}

/** 是否可编辑工单（兼容旧调用，等同新建权；编辑已有工单请用 canUpdateWorkOrder） */
export function canEdit(): boolean {
  return canCreateWorkOrder()
}

/** 是否可进入建单页（手动录入需 create；拍照上传需 upload 且具备直接建单或 OCR 建单之一） */
export function canAccessCreatePage(): boolean {
  if (permReady()) {
    return canCreateWorkOrder()
      || (canPending('upload') && (canPending('create-order') || canOcr()))
  }
  return canEdit()
}

/** 是否可审核工单（权限点优先，角色码回退） */
export function canAudit(): boolean {
  if (permReady())
    return hasPerm('paint:work-order:audit')
  return hasRole('ROLE_SUPER', 'R_SUPER', 'ROLE_SHOP_ADMIN')
}

/** 是否可取消审核（权限点优先，角色码回退） */
export function canUnaudit(): boolean {
  if (permReady())
    return hasPerm('paint:work-order:unaudit')
  return hasRole('ROLE_SUPER', 'R_SUPER', 'ROLE_SHOP_ADMIN')
}

/** 是否可删除工单（权限点优先，角色码回退） */
export function canDelete(): boolean {
  if (permReady())
    return hasPerm('paint:work-order:delete')
  return hasRole('ROLE_SUPER', 'R_SUPER', 'ROLE_SHOP_ADMIN')
}

/** 是否可标记/取消异常（权限点优先）：门店管理员默认未授权，仅超管回退 */
export function canAbnormal(): boolean {
  if (permReady())
    return hasPerm('paint:work-order:abnormal')
  return isSuperAdmin()
}

/** 工单 Excel 导出（权限点优先；未就绪时回退超管/门店管理员，与历史行为一致） */
export function canExportWorkOrder(): boolean {
  if (permReady())
    return hasPerm('paint:work-order:export')
  return hasRole('ROLE_SUPER', 'R_SUPER', 'ROLE_SHOP_ADMIN')
}

/** 是否可合并工单（权限点优先，角色码回退） */
export function canMergeWorkOrder(): boolean {
  if (permReady())
    return hasPerm('paint:work-order:merge')
  return hasRole('ROLE_SUPER', 'R_SUPER', 'ROLE_SHOP_ADMIN')
}

/** 车辆档案编辑（权限点优先，未就绪时仅超管） */
export function canVehicleUpdate(): boolean {
  if (permReady())
    return hasPerm('paint:vehicle:update')
  return isSuperAdmin()
}

/** 车辆档案删除（权限点优先，未就绪时仅超管） */
export function canVehicleDelete(): boolean {
  if (permReady())
    return hasPerm('paint:vehicle:delete')
  return isSuperAdmin()
}

/** 是否可进入车辆管理（任一车辆写权限；读接口登录即可，入口按写权限显隐） */
export function canAccessVehicle(): boolean {
  if (permReady())
    return hasAnyPerm(['paint:vehicle:create', 'paint:vehicle:update', 'paint:vehicle:delete'])
  return isSuperAdmin()
}

/**
 * 图片池各操作权限（权限点优先；未就绪时回退到工单编辑权，与旧行为一致）。
 * 后端每个操作有独立权限点：upload/match/assign/create-order/correct/retry/delete
 */
export function canPending(action: 'upload' | 'match' | 'assign' | 'create-order' | 'correct' | 'retry' | 'delete'): boolean {
  if (permReady())
    return hasPerm(`paint:pending-image:${action}`)
  return canEdit()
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
      'paint:pending-image:delete',
    ])
  }
  return canEdit()
}

/** 是否可新增车辆（权限点 paint:vehicle:create；未就绪时仅超管） */
export function canManageVehicle(): boolean {
  if (permReady())
    return hasPerm('paint:vehicle:create')
  return isSuperAdmin()
}

/** 是否可结算（权限点 paint:work-order:settle）：结算口径仅超级管理员回退 */
export function canSettle(): boolean {
  if (permReady())
    return hasPerm('paint:work-order:settle')
  return isSuperAdmin()
}

/** 是否可取消结算（权限点 paint:work-order:unsettle） */
export function canUnsettle(): boolean {
  if (permReady())
    return hasPerm('paint:work-order:unsettle')
  return isSuperAdmin()
}

/** 是否可批量结算（权限点 paint:work-order:batch-settle） */
export function canBatchSettle(): boolean {
  if (permReady())
    return hasPerm('paint:work-order:batch-settle')
  return isSuperAdmin()
}

/** 是否可批量取消结算（权限点 paint:work-order:batch-unsettle） */
export function canBatchUnsettle(): boolean {
  if (permReady())
    return hasPerm('paint:work-order:batch-unsettle')
  return isSuperAdmin()
}

/** 是否可使用一键OCR批量填充（权限点优先，角色码回退） */
export function canBatchOcr(): boolean {
  if (permReady())
    return hasPerm('paint:work-order:batch-ocr')
  return hasRole('ROLE_SUPER', 'R_SUPER', 'ROLE_SHOP_ADMIN')
}

/**
 * 是否可使用 OCR 识别（与 Web 同口径，复用 paint:work-order:batch-ocr）
 * 编辑页「OCR 识别填充」、新建页 OCR 入口、部位工作台「识别部位」页签、批量 OCR 四处统一调用。
 */
export function canOcr(): boolean {
  if (permReady())
    return hasPerm('paint:work-order:batch-ocr')
  return hasRole('ROLE_SUPER', 'R_SUPER', 'ROLE_SHOP_ADMIN')
}
