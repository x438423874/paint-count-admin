<script setup lang="ts">
import { onMounted } from 'vue'
import { useUserStore } from '@/stores'
import { LOGIN_CREDENTIAL_KEY } from '@/utils/auth'

const router = useRouter()
const userStore = useUserStore()
const loading = ref(false)
// 内联错误（替代只有 toast 的提示，见 4.11）
const errorMsg = ref('')

const form = reactive({
  identifier: '',
  password: '',
})

// 记住账号：只保存账号（不保存密码），下次进入自动回填
const rememberAccount = ref(false)

function loadCredential() {
  try {
    const raw = localStorage.getItem(LOGIN_CREDENTIAL_KEY)
    if (raw) {
      const cred = JSON.parse(raw)
      if (cred.identifier) {
        form.identifier = cred.identifier
        rememberAccount.value = true
      }
      // 兼容旧版本：清除历史遗留的本地密码
      if (cred.password) {
        localStorage.setItem(LOGIN_CREDENTIAL_KEY, JSON.stringify({ identifier: cred.identifier || '' }))
      }
    }
  }
  catch { /* ignore */ }
}

function saveCredential() {
  if (rememberAccount.value) {
    localStorage.setItem(LOGIN_CREDENTIAL_KEY, JSON.stringify({ identifier: form.identifier }))
  }
  else {
    localStorage.removeItem(LOGIN_CREDENTIAL_KEY)
  }
}

onMounted(loadCredential)

async function handleLogin() {
  if (loading.value)
    return
  errorMsg.value = ''
  if (!form.identifier.trim()) {
    errorMsg.value = '请输入用户名'
    return
  }
  if (form.identifier.trim().length < 4) {
    errorMsg.value = '用户名不能少于4位'
    return
  }
  if (!form.password.trim()) {
    errorMsg.value = '请输入密码'
    return
  }
  if (form.password.trim().length < 6) {
    errorMsg.value = '密码不能少于6位'
    return
  }

  loading.value = true
  try {
    await userStore.login(form)
    saveCredential()
    const { redirect } = router.currentRoute.value.query as any
    if (redirect) {
      router.push(redirect)
    }
    else {
      router.push({ name: 'Home' })
    }
  }
  catch (error: any) {
    // 优先取后端返回的业务文案；axios HTTP 错误的 error.message 是英文默认值，放最后
    errorMsg.value = error?.response?.data?.message || error?.response?.data?.error?.message || error?.message || '登录失败，请检查账号密码'
  }
  finally {
    loading.value = false
  }
}
</script>

<template>
  <div class="login-page">
    <!-- 品牌区：去渐变 / 毛玻璃，蓝底白标 + 应用名 -->
    <div class="login-brand">
      <div class="brand-logo">
        <van-icon name="brush-o" size="28" />
      </div>
      <h1 class="brand-title">
        漆账本
      </h1>
      <p class="brand-sub">
        PAINTLEDGER · 移动端工作台
      </p>
    </div>

    <!-- 登录表单 -->
    <div class="login-form">
      <label class="lf-field" :class="{ error: !!errorMsg && !form.identifier }">
        <span class="lf-label">用户名</span>
        <div class="lf-input-wrap">
          <van-icon name="manager-o" size="17" class="lf-ico" />
          <input
            v-model="form.identifier"
            class="lf-input"
            type="text"
            autocomplete="username"
            placeholder="请输入用户名"
            @input="errorMsg = ''"
            @keyup.enter="handleLogin"
          >
        </div>
      </label>

      <label class="lf-field">
        <span class="lf-label">密码</span>
        <div class="lf-input-wrap">
          <van-icon name="lock" size="17" class="lf-ico" />
          <input
            v-model="form.password"
            class="lf-input"
            type="password"
            autocomplete="current-password"
            placeholder="请输入密码"
            @input="errorMsg = ''"
            @keyup.enter="handleLogin"
          >
        </div>
      </label>

      <p v-if="errorMsg" class="login-error" role="alert">
        {{ errorMsg }}
      </p>

      <div class="remember-row">
        <van-checkbox v-model="rememberAccount" icon-size="18px" checked-color="var(--signal-action)">
          记住账号
        </van-checkbox>
      </div>

      <button
        type="button"
        class="cc-btn login-btn block"
        :class="{ disabled: loading }"
        :disabled="loading"
        @click="handleLogin"
      >
        {{ loading ? '登录中…' : '登录' }}
      </button>

      <p class="login-hint">
        忘记密码请联系门店管理员重置
      </p>
    </div>
  </div>
</template>

<route lang="json5">
{
  name: 'Login',
  meta: {
    hideNavBar: true
  }
}
</route>

<style lang="less" scoped>
.login-page {
  min-height: 100vh;
  background: var(--color-bg);
  padding: 0 20px calc(24px + env(safe-area-inset-bottom));
  box-sizing: border-box;
}

.login-brand {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: calc(72px + env(safe-area-inset-top)) 0 0;
}

.brand-logo {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 56px;
  height: 56px;
  border-radius: 16px;
  background: var(--signal-action);
  color: var(--text-invert);
  box-shadow: 0 8px 18px rgba(21, 94, 239, 0.24);
}

.brand-title {
  margin: 16px 0 0;
  font-size: 22px;
  font-weight: 700;
  letter-spacing: 0.5px;
  color: var(--text-primary);
}

.brand-sub {
  margin: 6px 0 0;
  font-size: 13px;
  color: var(--text-secondary);
}

.login-form {
  margin-top: 40px;
}

.lf-field {
  display: block;
  margin-bottom: 14px;
}

.lf-label {
  display: block;
  margin-bottom: 6px;
  font-size: 12px;
  font-weight: 500;
  color: var(--text-secondary);
}

.lf-input-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 52px;
  padding: 0 13px;
  border: 1px solid var(--color-border);
  border-radius: 13px;
  background: var(--color-surface);
  transition: border-color 0.12s ease;

  &:focus-within {
    border-color: var(--signal-action);
    box-shadow: 0 0 0 3px rgba(21, 94, 239, 0.1);
  }
}

.lf-ico {
  flex: none;
  color: var(--text-tertiary);
}

.lf-input {
  flex: 1;
  min-width: 0;
  height: 100%;
  border: 0;
  outline: 0;
  background: transparent;
  font-family: inherit;
  font-size: 15px;
  font-weight: 500;
  color: var(--text-primary);

  &::placeholder {
    color: var(--text-tertiary);
    font-weight: 400;
  }
}

.login-error {
  margin: -4px 0 0;
  padding: 9px 11px;
  border-radius: 10px;
  background: var(--signal-danger-bg);
  color: var(--signal-danger-text);
  font-size: 12.5px;
  line-height: 1.45;
}

.remember-row {
  display: flex;
  align-items: center;
  min-height: 44px;
  padding: 6px 2px 0;
  font-size: 13.5px;
  color: var(--text-regular);

  :deep(.van-checkbox) {
    min-height: 44px;
  }
}

.login-btn {
  margin-top: 14px;
  height: 52px;
  font-size: 16px;
  font-weight: 600;
  letter-spacing: 2px;
}

.login-hint {
  margin: 18px 0 0;
  font-size: 12px;
  color: var(--text-secondary);
  text-align: center;
}
</style>
