<script setup lang="ts">
import { useUserStore } from '@/stores'
import { canAccessCreatePage, canAccessVehicle, isSuperAdmin } from '@/utils/permission'
import { changePassword, getUserProfile, updateUserProfile } from '@/api/user'
import AppSheet from '@/components/AppSheet.vue'

const router = useRouter()
const userStore = useUserStore()
const userInfo = computed(() => userStore.userInfo)

// 权限点异步加载完成后需自动刷新入口显隐
const allowCreate = computed(() => canAccessCreatePage())
const allowVehicle = computed(() => canAccessVehicle())
// 管理中心仅超级管理员可见
const allowSuperManage = computed(() => isSuperAdmin())

const appVersion = ref('1.0.0')

const displayName = computed(() => {
  const u = userInfo.value as any
  return u?.nickname || u?.username || '未登录'
})
const avatarChar = computed(() => (displayName.value || '未').slice(0, 1).toUpperCase())
// 角色码 → 中文名（未知角色码原样显示，避免映射漏项时显示成空）
const ROLE_LABELS: Record<string, string> = {
  ROLE_SUPER: '超级管理员',
  R_SUPER: '超级管理员',
  ROLE_ADMIN: '管理员',
  ROLE_SHOP_ADMIN: '门店管理员',
  ROLE_SHOP_STAFF: '门店员工',
  ROLE_FINANCE: '财务',
  ROLE_VIEWER: '只读用户',
  ROLE_USER: '用户',
}
const roleText = computed(() => {
  const roles = userInfo.value?.roles || []
  if (!roles.length)
    return '普通用户'
  return [...new Set(roles.map(r => ROLE_LABELS[r] || r))].join('、')
})

// ==================== 个人资料 ====================
const profile = ref<{ realName?: string, phoneNumber?: string, email?: string } | null>(null)
const profileLoading = ref(false)

async function loadProfile() {
  profileLoading.value = true
  try {
    const res: any = await getUserProfile()
    profile.value = { realName: res?.realName || '', phoneNumber: res?.phoneNumber || '', email: res?.email || '' }
  }
  catch {
    profile.value = null
  }
  finally {
    profileLoading.value = false
  }
}

// ==================== 编辑资料 ====================
const editPopup = reactive({ show: false, submitting: false })
const editForm = reactive({ realName: '', phoneNumber: '', email: '' })

function openEditProfile() {
  editForm.realName = profile.value?.realName || ''
  editForm.phoneNumber = profile.value?.phoneNumber || ''
  editForm.email = profile.value?.email || ''
  editPopup.show = true
}

async function submitProfile() {
  if (editForm.phoneNumber && !/^1[3-9]\d{9}$/.test(editForm.phoneNumber)) {
    showNotify({ type: 'warning', message: '手机号格式不正确' })
    return
  }
  editPopup.submitting = true
  try {
    const res: any = await updateUserProfile({
      realName: editForm.realName.trim(),
      phoneNumber: editForm.phoneNumber || undefined,
      email: editForm.email || undefined,
    })
    profile.value = { realName: res?.realName || '', phoneNumber: res?.phoneNumber || '', email: res?.email || '' }
    editPopup.show = false
    showNotify({ type: 'success', message: '资料已更新' })
  }
  catch (e: any) {
    showNotify({ type: 'danger', message: e?.message || '保存失败' })
  }
  finally {
    editPopup.submitting = false
  }
}

// ==================== 修改密码 ====================
const pwdPopup = reactive({ show: false, submitting: false })
const pwdForm = reactive({ oldPassword: '', newPassword: '', confirmPassword: '' })

function openChangePassword() {
  pwdForm.oldPassword = ''
  pwdForm.newPassword = ''
  pwdForm.confirmPassword = ''
  pwdPopup.show = true
}

async function submitPassword() {
  if (!pwdForm.oldPassword) {
    showNotify({ type: 'warning', message: '请输入旧密码' })
    return
  }
  if (pwdForm.newPassword.length < 6) {
    showNotify({ type: 'warning', message: '新密码至少 6 位' })
    return
  }
  if (pwdForm.newPassword !== pwdForm.confirmPassword) {
    showNotify({ type: 'warning', message: '两次输入的新密码不一致' })
    return
  }
  pwdPopup.submitting = true
  try {
    await changePassword(pwdForm.oldPassword, pwdForm.newPassword)
    pwdPopup.show = false
    showNotify({ type: 'success', message: '密码已修改，请重新登录' })
    await userStore.logout()
    router.replace({ name: 'Login' })
  }
  catch (e: any) {
    showNotify({ type: 'danger', message: e?.message || '修改失败' })
  }
  finally {
    pwdPopup.submitting = false
  }
}

onMounted(() => {
  loadProfile()
})

// 退出登录：底部弹层二次确认（危险色文字）
const showLogoutSheet = ref(false)
const logoutLoading = ref(false)

function handleLogout() {
  showLogoutSheet.value = true
}

async function confirmLogout() {
  if (logoutLoading.value)
    return
  logoutLoading.value = true
  try {
    await userStore.logout()
    showLogoutSheet.value = false
    router.replace({ name: 'Login' })
  }
  finally {
    logoutLoading.value = false
  }
}

function clearCache() {
  sessionStorage.clear()
  showNotify({ type: 'success', message: '缓存已清除' })
}
</script>

<template>
  <div class="profile-page">
    <div class="page-head">
      <h1 class="cc-h1">
        我的
      </h1>
    </div>

    <!-- 个人卡 -->
    <div class="cc-card profile-card">
      <div class="pc-avatar">
        {{ avatarChar }}
      </div>
      <div class="pc-main">
        <div class="pc-name">
          {{ displayName }}
        </div>
        <div class="pc-role">
          {{ roleText }}
        </div>
        <div v-if="profile && (profile.realName || profile.phoneNumber)" class="pc-meta">
          <span v-if="profile.realName">{{ profile.realName }}</span>
          <span v-if="profile.phoneNumber">{{ profile.phoneNumber }}</span>
        </div>
      </div>
    </div>

    <!-- 功能列表 -->
    <div class="sec-label">
      常用功能
    </div>
    <div class="cc-list-card">
      <button type="button" class="cc-list-row" @click="router.push({ name: 'WorkOrder' })">
        <span class="cc-list-ico"><van-icon name="orders-o" size="18" /></span>
        <span>我的工单</span>
        <van-icon name="arrow" class="arrow" size="14" />
      </button>
      <button v-if="allowCreate" type="button" class="cc-list-row" @click="router.push({ name: 'WorkOrderCreate' })">
        <span class="cc-list-ico"><van-icon name="photograph" size="18" /></span>
        <span>拍照建单</span>
        <van-icon name="arrow" class="arrow" size="14" />
      </button>
      <button type="button" class="cc-list-row" @click="router.push({ name: 'Statistics' })">
        <span class="cc-list-ico"><van-icon name="chart-trending-o" size="18" /></span>
        <span>数据统计</span>
        <van-icon name="arrow" class="arrow" size="14" />
      </button>
      <button v-if="allowVehicle" type="button" class="cc-list-row" @click="router.push({ name: 'Vehicle' })">
        <span class="cc-list-ico"><van-icon name="logistics" size="18" /></span>
        <span>车辆管理</span>
        <van-icon name="arrow" class="arrow" size="14" />
      </button>
      <button type="button" class="cc-list-row" @click="router.push('/work-order-log')">
        <span class="cc-list-ico"><van-icon name="records-o" size="18" /></span>
        <span>操作日志</span>
        <van-icon name="arrow" class="arrow" size="14" />
      </button>
    </div>

    <!-- 管理中心（仅超级管理员可见） -->
    <template v-if="allowSuperManage">
      <div class="sec-label">
        管理中心<span class="super-tag">超管专属</span>
      </div>
      <div class="cc-list-card manage-card">
        <button type="button" class="cc-list-row" @click="router.push('/manage/reconcile')">
          <span class="cc-list-ico"><van-icon name="balance-o" size="18" /></span>
          <span>月度对账与封单</span>
          <span class="val">对账 · 封解封</span>
          <van-icon name="arrow" class="arrow" size="14" />
        </button>
        <button type="button" class="cc-list-row" @click="router.push('/manage/basic')">
          <span class="cc-list-ico"><van-icon name="apps-o" size="18" /></span>
          <span>部位与标准模板</span>
          <span class="val">部位 · 车漆 · 模板</span>
          <van-icon name="arrow" class="arrow" size="14" />
        </button>
        <button type="button" class="cc-list-row" @click="router.push('/manage/shops')">
          <span class="cc-list-ico"><van-icon name="shop-o" size="18" /></span>
          <span>门店基础设置</span>
          <span class="val">资料 · 模板 · 单号规则</span>
          <van-icon name="arrow" class="arrow" size="14" />
        </button>
        <button type="button" class="cc-list-row" @click="router.push('/manage/price-rule')">
          <span class="cc-list-ico"><van-icon name="bill-o" size="18" /></span>
          <span>门店元价设置</span>
          <span class="val">默认金额 · 元价</span>
          <van-icon name="arrow" class="arrow" size="14" />
        </button>
        <button type="button" class="cc-list-row" @click="router.push('/manage/users')">
          <span class="cc-list-ico"><van-icon name="friends-o" size="18" /></span>
          <span>员工账号权限</span>
          <span class="val">账号 · 角色 · 门店</span>
          <van-icon name="arrow" class="arrow" size="14" />
        </button>
      </div>
    </template>

    <!-- 设置 -->
    <div class="sec-label">
      账号与设置
    </div>
    <div class="cc-list-card">
      <button type="button" class="cc-list-row" @click="openEditProfile">
        <span class="cc-list-ico"><van-icon name="user-o" size="18" /></span>
        <span>编辑资料</span>
        <van-icon name="arrow" class="arrow" size="14" />
      </button>
      <button type="button" class="cc-list-row" @click="openChangePassword">
        <span class="cc-list-ico"><van-icon name="shield-o" size="18" /></span>
        <span>修改密码</span>
        <van-icon name="arrow" class="arrow" size="14" />
      </button>
      <button type="button" class="cc-list-row" @click="clearCache">
        <span class="cc-list-ico"><van-icon name="delete-o" size="18" /></span>
        <span>清除缓存</span>
        <van-icon name="arrow" class="arrow" size="14" />
      </button>
      <div class="cc-list-row static">
        <span class="cc-list-ico"><van-icon name="info-o" size="18" /></span>
        <span>关于系统</span>
        <span class="val">v{{ appVersion }}</span>
      </div>
    </div>

    <!-- 退出登录 -->
    <div class="cc-list-card logout-card">
      <button type="button" class="cc-list-row logout" @click="handleLogout">
        退出登录
      </button>
    </div>

    <!-- 退出登录确认 -->
    <AppSheet v-model:show="showLogoutSheet" title="退出登录">
      <p class="logout-msg">
        退出后需要重新登录，未保存的编辑内容将丢失。
      </p>
      <template #footer>
        <button type="button" class="cc-btn sec" @click="showLogoutSheet = false">
          取消
        </button>
        <button type="button" class="cc-btn danger-fill" :disabled="logoutLoading" @click="confirmLogout">
          {{ logoutLoading ? '退出中…' : '退出登录' }}
        </button>
      </template>
    </AppSheet>

    <!-- 编辑资料 -->
    <AppSheet v-model:show="editPopup.show" title="编辑资料">
      <div class="sheet-form">
        <label class="ef">
          <span class="ef-label">姓名</span>
          <input v-model="editForm.realName" class="ef-input" maxlength="30" placeholder="请输入姓名">
        </label>
        <label class="ef">
          <span class="ef-label">手机号</span>
          <input v-model="editForm.phoneNumber" class="ef-input" type="tel" maxlength="11" placeholder="请输入手机号">
        </label>
        <label class="ef">
          <span class="ef-label">邮箱</span>
          <input v-model="editForm.email" class="ef-input" type="email" placeholder="请输入邮箱">
        </label>
      </div>
      <template #footer>
        <button type="button" class="cc-btn sec" @click="editPopup.show = false">
          取消
        </button>
        <button type="button" class="cc-btn" :disabled="editPopup.submitting" @click="submitProfile">
          {{ editPopup.submitting ? '保存中…' : '保存' }}
        </button>
      </template>
    </AppSheet>

    <!-- 修改密码 -->
    <AppSheet v-model:show="pwdPopup.show" title="修改密码">
      <div class="sheet-form">
        <label class="ef">
          <span class="ef-label">旧密码</span>
          <input v-model="pwdForm.oldPassword" class="ef-input" type="password" placeholder="请输入旧密码">
        </label>
        <label class="ef">
          <span class="ef-label">新密码</span>
          <input v-model="pwdForm.newPassword" class="ef-input" type="password" placeholder="至少 6 位">
        </label>
        <label class="ef">
          <span class="ef-label">确认新密码</span>
          <input v-model="pwdForm.confirmPassword" class="ef-input" type="password" placeholder="再次输入新密码">
        </label>
      </div>
      <template #footer>
        <button type="button" class="cc-btn sec" @click="pwdPopup.show = false">
          取消
        </button>
        <button type="button" class="cc-btn" :disabled="pwdPopup.submitting" @click="submitPassword">
          {{ pwdPopup.submitting ? '提交中…' : '确认修改' }}
        </button>
      </template>
    </AppSheet>
  </div>
</template>

<route lang="json5">
{
  name: 'Profile'
}
</route>

<style lang="less" scoped>
.profile-page {
  min-height: 100vh;
  background: var(--color-bg);
  padding: 0 16px calc(100px + env(safe-area-inset-bottom));
}

.page-head {
  padding: calc(14px + env(safe-area-inset-top)) 0 6px;
}

.profile-card {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 8px;
  padding: 16px 14px;
  border-radius: 18px;
}

.pc-avatar {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 52px;
  height: 52px;
  border-radius: 50%;
  background: var(--signal-action-bg);
  color: var(--signal-action-press);
  font-size: 20px;
  font-weight: 700;
}

.pc-main {
  flex: 1;
  min-width: 0;
}

.pc-name {
  font-size: 17px;
  font-weight: 700;
  color: var(--text-primary);
  line-height: 1.3;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pc-role {
  margin-top: 3px;
  font-size: 12px;
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pc-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 10px;
  margin-top: 5px;
  font-size: 12px;
  color: var(--text-secondary);
}

.sec-label {
  margin: 20px 0 0 4px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-secondary);
}

.super-tag {
  display: inline-block;
  margin-left: 8px;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--signal-action-bg);
  color: var(--signal-action-press);
  font-size: 10.5px;
  font-weight: 600;
}

.manage-card {
  .val {
    margin-left: auto;
    font-size: 11px;
    color: var(--text-tertiary);
  }

  .arrow {
    margin-left: 0;
  }
}

.logout-card {
  margin-top: 20px;
}

.cc-list-row.static {
  cursor: default;

  &:active {
    background: transparent;
  }
}

.logout-msg {
  margin: 4px 0 0;
  font-size: 13px;
  line-height: 1.6;
  color: var(--text-regular);
}

.sheet-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding-top: 4px;
}

.ef {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.ef-label {
  font-size: 12px;
  color: var(--text-secondary);
}

.ef-input {
  width: 100%;
  height: 48px;
  padding: 0 12px;
  border: 1px solid var(--color-border);
  border-radius: 12px;
  background: var(--color-surface);
  color: var(--text-primary);
  font-family: inherit;
  font-size: 14px;
  font-weight: 500;
  outline: none;
  box-sizing: border-box;

  &::placeholder {
    color: var(--text-tertiary);
    font-weight: 400;
  }

  &:focus {
    border-color: var(--signal-action);
    box-shadow: 0 0 0 3px rgba(21, 94, 239, 0.12);
  }
}

.danger-fill {
  background: var(--signal-danger);
  color: var(--text-invert);

  &:active {
    background: var(--signal-danger-press);
  }
}
</style>
