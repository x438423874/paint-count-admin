<script setup lang="ts">
import { showConfirmDialog, showNotify } from 'vant'
import AppEmpty from '@/components/AppEmpty.vue'
import AppSheet from '@/components/AppSheet.vue'
import { useShopOptions } from '@/composables/useShopOptions'
import { useUserStore } from '@/stores'
import {
  assignUserRoles,
  bindUserShops,
  createUser,
  deleteUser,
  fetchRoles,
  fetchUserRoleIds,
  fetchUsers,
  updateUser,
} from '@/api/admin'
import type { AdminRole, AdminUser } from '@/api/admin'

const userStore = useUserStore()
const { shops, ensureShops } = useShopOptions({ includeAll: false })

const users = ref<AdminUser[]>([])
const roles = ref<AdminRole[]>([])
const loading = ref(false)
const keyword = ref('')
const roleFilter = ref('')

const enabledRoles = computed(() => roles.value.filter(r => r.status !== 'DISABLED'))

const filtered = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  return users.value.filter((u) => {
    if (kw && !(
      u.username.toLowerCase().includes(kw)
      || (u.realName || '').toLowerCase().includes(kw)
      || (u.phoneNumber || '').includes(kw)
    )) {
      return false
    }
    if (roleFilter.value) {
      const r = roles.value.find(x => x.code === roleFilter.value)
      const rName = r?.name || roleFilter.value
      return (u.roles || []).includes(rName)
    }
    return true
  })
})

async function loadUsers() {
  loading.value = true
  try {
    const res = await fetchUsers()
    users.value = res?.records || []
  }
  catch (e: any) {
    showNotify({ type: 'danger', message: e?.message || '用户列表加载失败' })
  }
  finally {
    loading.value = false
  }
}

async function loadAll() {
  await Promise.allSettled([
    loadUsers(),
    fetchRoles().then((r) => {
      roles.value = r?.records || []
    }),
    ensureShops(),
  ])
}

// ==================== 角色/门店多选通用选择状态 ====================
function toggleInArr(arr: string[], val: string): string[] {
  return arr.includes(val) ? arr.filter(x => x !== val) : [...arr, val]
}

// ==================== 新建 / 编辑资料 ====================
const editShow = ref(false)
const editSaving = ref(false)
const editForm = reactive({
  id: '',
  username: '',
  password: '',
  realName: '',
  phoneNumber: '',
  email: '',
  roleIds: [] as string[],
  shopIds: [] as string[],
})

function openCreate() {
  editForm.id = ''
  editForm.username = ''
  editForm.password = ''
  editForm.realName = ''
  editForm.phoneNumber = ''
  editForm.email = ''
  editForm.roleIds = []
  editForm.shopIds = []
  editShow.value = true
}

function openEdit(u: AdminUser) {
  editForm.id = u.id
  editForm.username = u.username
  editForm.password = ''
  editForm.realName = u.realName || ''
  editForm.phoneNumber = u.phoneNumber || ''
  editForm.email = u.email || ''
  editForm.roleIds = []
  editForm.shopIds = []
  editShow.value = true
}

async function findUserIdByUsername(username: string): Promise<string> {
  const res = await fetchUsers({ current: 1, size: 20, username })
  const exact = (res?.records || []).find(r => r.username === username)
  return exact?.id || ''
}

async function onSaveEdit() {
  const username = editForm.username.trim()
  const pwd = editForm.password.trim()
  if (!username || username.length < 4) {
    showNotify({ type: 'warning', message: '用户名长度不能少于 4 个字符' })
    return
  }
  if (!editForm.id && pwd.length < 6) {
    showNotify({ type: 'warning', message: '登录密码长度不能少于 6 个字符' })
    return
  }
  if (editForm.id && pwd && pwd.length < 6) {
    showNotify({ type: 'warning', message: '新密码长度不能少于 6 个字符（不改密码请留空）' })
    return
  }
  editSaving.value = true
  try {
    if (!editForm.id) {
      await createUser({
        username,
        password: pwd,
        realName: editForm.realName.trim() || undefined,
        phoneNumber: editForm.phoneNumber.trim() || undefined,
        email: editForm.email.trim() || undefined,
      })
      const newId = await findUserIdByUsername(username).catch(() => '')
      if (newId && (editForm.roleIds.length || editForm.shopIds.length)) {
        try {
          if (editForm.roleIds.length)
            await assignUserRoles(newId, editForm.roleIds)
          if (editForm.shopIds.length)
            await bindUserShops(newId, editForm.shopIds)
          showNotify({ type: 'success', message: '账号已创建并分配好权限' })
        }
        catch {
          showNotify({ type: 'warning', message: `账号已创建，但权限分配未完成，请在列表点「权限分配」补充` })
        }
      }
      else {
        showNotify({ type: 'success', message: '账号已创建' })
      }
    }
    else {
      await updateUser({
        id: editForm.id,
        username,
        realName: editForm.realName.trim() || null,
        phoneNumber: editForm.phoneNumber.trim() || null,
        email: editForm.email.trim() || null,
        password: pwd || undefined,
      })
      showNotify({ type: 'success', message: pwd ? '资料与新密码已保存' : '资料已保存' })
    }
    editShow.value = false
    await loadUsers()
  }
  catch (e: any) {
    showNotify({ type: 'danger', message: e?.message || '保存失败' })
  }
  finally {
    editSaving.value = false
  }
}

function onDelete(u: AdminUser) {
  const myUid = String(userStore.userInfo?.uid ?? '')
  if (String(u.id) === myUid) {
    showNotify({ type: 'warning', message: '不能删除当前登录的本人账号' })
    return
  }
  showConfirmDialog({
    title: '删除员工账号？',
    message: `确定删除账号「${u.username}${u.realName ? `（${u.realName}）` : ''}」？删除后不可登录，已有业务记录关联时系统会阻止删除。`,
    confirmButtonText: '确认删除',
    confirmButtonColor: '#dc2626',
  }).then(async () => {
    try {
      await deleteUser(u.id)
      showNotify({ type: 'success', message: '已删除账号' })
      await loadUsers()
    }
    catch (e: any) {
      showNotify({ type: 'danger', message: e?.message || '删除失败' })
    }
  }).catch(() => {})
}

// ==================== 权限分配（角色 + 门店） ====================
const permShow = ref(false)
const permLoading = ref(false)
const permSaving = ref(false)
const permUser = ref<AdminUser | null>(null)
const permRoleIds = ref<string[]>([])
const permShopIds = ref<string[]>([])

async function openPerm(u: AdminUser) {
  permUser.value = u
  permRoleIds.value = []
  permShopIds.value = (u.shops || []).map(s => s.shopId)
  permShow.value = true
  permLoading.value = true
  try {
    const ids = await fetchUserRoleIds(u.id)
    permRoleIds.value = (ids || []).map(x => String(x))
  }
  catch (e: any) {
    showNotify({ type: 'danger', message: e?.message || '角色加载失败' })
  }
  finally {
    permLoading.value = false
  }
}

async function savePerm() {
  if (!permUser.value)
    return
  permSaving.value = true
  try {
    await Promise.all([
      assignUserRoles(permUser.value.id, permRoleIds.value),
      bindUserShops(permUser.value.id, permShopIds.value),
    ])
    showNotify({ type: 'success', message: '权限已保存（用户重新进入或刷新后生效）' })
    permShow.value = false
    await loadUsers()
  }
  catch (e: any) {
    showNotify({ type: 'danger', message: e?.message || '权限保存失败' })
  }
  finally {
    permSaving.value = false
  }
}

onMounted(loadAll)
</script>

<template>
  <div class="users-page">
    <div class="bar">
      <div class="search-box">
        <van-icon name="search" size="15" />
        <input v-model="keyword" type="search" placeholder="搜索账号 / 姓名 / 手机号">
      </div>
      <button type="button" class="cc-btn xs" @click="openCreate">
        ＋ 新建
      </button>
    </div>

    <div class="cc-chips role-chips">
      <button type="button" class="cc-chip" :class="{ on: roleFilter === '' }" @click="roleFilter = ''">
        全部 ({{ users.length }})
      </button>
      <button
        v-for="r in enabledRoles"
        :key="r.id"
        type="button"
        class="cc-chip"
        :class="{ on: roleFilter === r.code }"
        @click="roleFilter = r.code"
      >
        {{ r.name }}
      </button>
    </div>

    <div v-if="filtered.length === 0" class="cc-card">
      <AppEmpty icon="friends-o" description="没有匹配的员工账号" />
    </div>
    <div v-else class="user-list">
      <div v-for="u in filtered" :key="u.id" class="cc-card u-card">
        <div class="u-top">
          <div class="u-avatar">
            {{ (u.realName || u.username || 'U').slice(0, 1).toUpperCase() }}
          </div>
          <div class="u-info">
            <div class="u-name">
              {{ u.realName || u.username }}
              <span class="u-uid">@{{ u.username }}</span>
            </div>
            <div class="u-sub">
              {{ [u.phoneNumber, u.status && u.status !== 'ENABLED' ? '已停用' : ''].filter(Boolean).join(' · ') || '未填手机号' }}
            </div>
          </div>
        </div>
        <div class="u-tags">
          <span v-for="rn in (u.roles || [])" :key="rn" class="r-tag">{{ rn }}</span>
          <span v-if="!(u.roles || []).length" class="r-tag none">未分配角色</span>
        </div>
        <div class="u-shops">
          <van-icon name="shop-o" size="13" />
          <span class="van-ellipsis">
            <template v-if="(u.shops || []).length">
              {{ (u.shops || []).slice(0, 2).map(s => s.shopName).join('、') }}<template v-if="(u.shops || []).length > 2"> 等 {{ (u.shops || []).length }} 店</template>
            </template>
            <template v-else>未绑定门店（超管/全店角色无需绑定）</template>
          </span>
        </div>
        <div class="u-ops">
          <button type="button" class="cc-btn ghost xs perm-btn" @click="openPerm(u)">
            权限分配（角色·门店）
          </button>
          <button type="button" class="cc-btn sec xs" @click="openEdit(u)">
            编辑/密码
          </button>
          <button
            v-if="String(u.id) !== String(userStore.userInfo?.uid ?? '')"
            type="button"
            class="cc-btn sec xs del-btn"
            aria-label="删除账号"
            @click="onDelete(u)"
          >
            <van-icon name="delete-o" size="15" />
          </button>
        </div>
      </div>
    </div>

    <!-- 新建 / 编辑账号弹层 -->
    <AppSheet v-model:show="editShow" :title="editForm.id ? '编辑账号' : '新建员工账号'">
      <div class="form-body">
        <label class="fld">
          <span class="f-label">登录用户名<i class="req">*</i></span>
          <input
            v-model="editForm.username"
            class="f-in"
            type="text"
            :disabled="!!editForm.id"
            placeholder="≥4 位字母/数字，如 zhangsan"
            autocapitalize="none"
          >
        </label>
        <label class="fld">
          <span class="f-label">{{ editForm.id ? '重置密码（留空则不修改）' : '初始登录密码' }}<i v-if="!editForm.id" class="req">*</i></span>
          <input
            v-model="editForm.password"
            class="f-in"
            type="text"
            :placeholder="editForm.id ? '填写新密码（≥6 位）才会重置' : '≥6 位，建议告知员工后自行修改'"
            autocapitalize="none"
          >
        </label>
        <label class="fld">
          <span class="f-label">真实姓名</span>
          <input v-model="editForm.realName" class="f-in" type="text" placeholder="如：张三">
        </label>
        <label class="fld">
          <span class="f-label">手机号</span>
          <input v-model="editForm.phoneNumber" class="f-in" type="tel" placeholder="11 位手机号">
        </label>
        <label class="fld">
          <span class="f-label">邮箱（选填）</span>
          <input v-model="editForm.email" class="f-in" type="email" placeholder="选填">
        </label>

        <template v-if="!editForm.id">
          <div class="fld">
            <span class="f-label">分配角色（可多选）</span>
            <div class="pick-chips">
              <button
                v-for="r in enabledRoles"
                :key="r.id"
                type="button"
                class="p-chip"
                :class="{ on: editForm.roleIds.includes(String(r.id)) }"
                @click="editForm.roleIds = toggleInArr(editForm.roleIds, String(r.id))"
              >
                {{ r.name }}
              </button>
            </div>
          </div>
          <div class="fld">
            <span class="f-label">绑定门店（选填，决定数据可见范围）</span>
            <div class="shop-check-list">
              <button
                v-for="s in shops"
                :key="s.id"
                type="button"
                class="shop-pill"
                :class="{ on: editForm.shopIds.includes(s.id) }"
                @click="editForm.shopIds = toggleInArr(editForm.shopIds, s.id)"
              >
                <van-icon v-if="editForm.shopIds.includes(s.id)" name="success" size="12" />
                {{ s.name }}
              </button>
            </div>
          </div>
        </template>
      </div>
      <template #footer>
        <button type="button" class="cc-btn sec" @click="editShow = false">
          取消
        </button>
        <button type="button" class="cc-btn" :disabled="editSaving" @click="onSaveEdit">
          {{ editSaving ? '保存中…' : '保存' }}
        </button>
      </template>
    </AppSheet>

    <!-- 权限分配弹层 -->
    <AppSheet v-model:show="permShow" :title="`权限分配 - ${permUser?.realName || permUser?.username || ''}`">
      <div class="perm-body">
        <div v-if="permLoading" class="load-line">
          <van-loading size="18">
            加载权限…
          </van-loading>
        </div>
        <template v-else>
          <div class="perm-sec">
            <div class="sec-t">
              角色权限（多选）
            </div>
            <div class="role-pick-list">
              <button
                v-for="r in enabledRoles"
                :key="r.id"
                type="button"
                class="role-row"
                :class="{ on: permRoleIds.includes(String(r.id)) }"
                @click="permRoleIds = toggleInArr(permRoleIds, String(r.id))"
              >
                <span>
                  <b>{{ r.name }}</b>
                  <small>{{ r.code }}</small>
                </span>
                <van-checkbox :model-value="permRoleIds.includes(String(r.id))" shape="square" @click.stop="permRoleIds = toggleInArr(permRoleIds, String(r.id))" />
              </button>
            </div>
          </div>

          <div class="perm-sec">
            <div class="sec-t">
              数据可见门店（在岗期权限）
            </div>
            <p class="sec-hint">
              已勾选门店默认可查全部任职期；取消勾选会办理离岗，再次勾选视为重新上岗。
            </p>
            <div class="role-pick-list">
              <button
                v-for="s in shops"
                :key="s.id"
                type="button"
                class="role-row"
                :class="{ on: permShopIds.includes(s.id) }"
                @click="permShopIds = toggleInArr(permShopIds, s.id)"
              >
                <span>
                  <b>{{ s.name }}</b>
                  <small>{{ s.code }}</small>
                </span>
                <van-checkbox :model-value="permShopIds.includes(s.id)" shape="square" @click.stop="permShopIds = toggleInArr(permShopIds, s.id)" />
              </button>
            </div>
          </div>
        </template>
      </div>
      <template #footer>
        <button type="button" class="cc-btn sec" @click="permShow = false">
          取消
        </button>
        <button type="button" class="cc-btn" :disabled="permSaving || permLoading" @click="savePerm">
          {{ permSaving ? '保存中…' : '保存权限' }}
        </button>
      </template>
    </AppSheet>
  </div>
</template>

<style scoped lang="less">
.users-page {
  padding: 12px 14px calc(28px + env(safe-area-inset-bottom));
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.bar {
  display: flex;
  align-items: center;
  gap: 10px;

  .search-box {
    flex: 1;
    display: flex;
    align-items: center;
    gap: 8px;
    height: 44px;
    padding: 0 12px;
    background: var(--color-surface);
    border: 1px solid var(--color-border);
    border-radius: 12px;
    color: var(--text-tertiary);

    input {
      flex: 1;
      min-width: 0;
      border: 0;
      outline: 0;
      background: transparent;
      font-size: 14px;
      color: var(--text-primary);
    }
  }
}

.u-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.user-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.u-card {
  .u-top {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .u-avatar {
    width: 40px;
    height: 40px;
    border-radius: 12px;
    background: var(--signal-action-bg);
    color: var(--signal-action-press);
    font-size: 16px;
    font-weight: 700;
    display: flex;
    align-items: center;
    justify-content: center;
    flex: none;
  }

  .u-name {
    font-size: 15px;
    font-weight: 700;
    color: var(--text-primary);

    .u-uid {
      margin-left: 6px;
      font-size: 12px;
      font-weight: 400;
      color: var(--text-tertiary);
    }
  }

  .u-sub {
    margin-top: 3px;
    font-size: 12px;
    color: var(--text-secondary);
  }

  .u-tags {
    margin-top: 9px;
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  .r-tag {
    font-size: 11px;
    font-weight: 600;
    padding: 2px 8px;
    border-radius: 6px;
    background: var(--signal-action-bg);
    color: var(--signal-action-press);

    &.none {
      background: var(--signal-pending-bg);
      color: var(--signal-pending-text);
    }
  }

  .u-shops {
    margin-top: 8px;
    display: flex;
    align-items: center;
    gap: 5px;
    font-size: 12px;
    color: var(--text-secondary);

    span {
      min-width: 0;
    }
  }

  .u-ops {
    margin-top: 12px;
    display: flex;
    gap: 8px;

    .perm-btn {
      flex: 1;
    }

    .del-btn {
      width: 44px;
      padding: 0;
      color: var(--signal-danger-text);
    }
  }
}

.pick-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.p-chip {
  height: 34px;
  padding: 0 12px;
  border-radius: 999px;
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  font-size: 12.5px;
  color: var(--text-regular);

  &.on {
    background: var(--signal-action-bg);
    border-color: var(--signal-action);
    color: var(--signal-action-press);
    font-weight: 600;
  }
}

.shop-check-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 200px;
  overflow-y: auto;
}

.shop-pill {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 38px;
  padding: 6px 10px;
  border: 1px solid var(--color-border);
  border-radius: 10px;
  background: var(--color-surface);
  font-size: 12.5px;
  color: var(--text-regular);
  text-align: left;

  &.on {
    background: var(--signal-action-bg);
    border-color: var(--signal-action);
    color: var(--signal-action-press);
  }
}

.perm-body {
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.perm-sec {
  .sec-t {
    font-size: 14px;
    font-weight: 700;
    color: var(--text-primary);
    margin-bottom: 6px;
  }

  .sec-hint {
    margin: 0 0 8px;
    font-size: 11.5px;
    color: var(--text-tertiary);
    line-height: 1.45;
  }
}

.role-pick-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.role-row {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 12px;
  border: 1px solid var(--color-border);
  border-radius: 12px;
  background: var(--color-surface);
  text-align: left;

  &.on {
    background: var(--signal-action-bg);
    border-color: var(--signal-action-border);
  }

  span {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  b {
    font-size: 13.5px;
    color: var(--text-primary);
  }

  small {
    font-size: 11px;
    color: var(--text-tertiary);
  }
}

.load-line {
  display: flex;
  justify-content: center;
  padding: 24px 0;
}
</style>
