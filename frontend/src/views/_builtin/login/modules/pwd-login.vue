<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { useAuthStore } from '@/store/modules/auth';
import { useFormRules, useNaiveForm } from '@/hooks/common/form';
import { $t } from '@/locales';

defineOptions({
  name: 'PwdLogin'
});

const authStore = useAuthStore();
const { formRef, validate } = useNaiveForm();

interface FormModel {
  identifier: string;
  password: string;
}

const model: FormModel = reactive({
  identifier: '',
  password: ''
});

/** 只记住账号，不保存密码（旧版曾存加密密码，进入时清理） */
const rememberAccount = ref(false);
const ACCOUNT_KEY = 'paint-admin-login-account';
const LEGACY_CREDENTIAL_KEY = 'paint-admin-login-credential';

const errorMsg = ref('');
const submitting = ref(false);

function loadAccount() {
  try {
    localStorage.removeItem(LEGACY_CREDENTIAL_KEY);
    const account = localStorage.getItem(ACCOUNT_KEY);
    if (account) {
      model.identifier = account;
      rememberAccount.value = true;
    }
  } catch {
    // 本地存储不可用时忽略
  }
}

onMounted(loadAccount);

function saveAccount() {
  try {
    if (rememberAccount.value) {
      localStorage.setItem(ACCOUNT_KEY, model.identifier.trim());
    } else {
      localStorage.removeItem(ACCOUNT_KEY);
    }
  } catch {
    // 本地存储不可用时忽略
  }
}

const rules = computed<Record<keyof FormModel, App.Global.FormRule[]>>(() => {
  const { formRules } = useFormRules();

  return {
    identifier: formRules.userName,
    password: formRules.pwd
  };
});

async function handleSubmit() {
  if (submitting.value) return;

  errorMsg.value = '';

  try {
    await validate();
  } catch {
    return;
  }

  submitting.value = true;

  try {
    const ok = await authStore.login(model.identifier.trim(), model.password);

    if (ok) {
      saveAccount();
    } else {
      errorMsg.value = '账号或密码不正确';
    }
  } catch {
    errorMsg.value = '登录失败，请稍后重试';
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <NForm
    ref="formRef"
    :model="model"
    :rules="rules"
    label-placement="top"
    :show-require-mark="false"
    @keyup.enter="handleSubmit"
  >
    <NFormItem path="identifier" label="账号">
      <NInput
        v-model:value="model.identifier"
        size="large"
        placeholder="请输入账号"
        :input-props="{ autocomplete: 'username' }"
        @update:value="errorMsg = ''"
      />
    </NFormItem>
    <NFormItem path="password" label="密码">
      <NInput
        v-model:value="model.password"
        type="password"
        size="large"
        show-password-on="click"
        :placeholder="$t('page.login.common.passwordPlaceholder')"
        :input-props="{ autocomplete: 'current-password' }"
        @update:value="errorMsg = ''"
      />
    </NFormItem>

    <div class="login-row">
      <NCheckbox v-model:checked="rememberAccount">{{ $t('page.login.pwdLogin.rememberMe') }}</NCheckbox>
    </div>

    <div v-if="errorMsg" class="login-error" role="alert">
      <SvgIcon icon="mdi:alert-circle-outline" class="text-15px" />
      <span>{{ errorMsg }}</span>
    </div>

    <NButton
      type="primary"
      size="large"
      block
      class="login-submit"
      :loading="submitting || authStore.loginLoading"
      :disabled="submitting || authStore.loginLoading"
      @click="handleSubmit"
    >
      {{ submitting || authStore.loginLoading ? '正在登录…' : '登录' }}
    </NButton>
  </NForm>
</template>

<style scoped>
.login-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: -4px 0 14px;
}

.login-error {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 12px;
  padding: 8px 10px;
  border: 1px solid var(--w-red);
  border-radius: 9px;
  background: var(--w-red-50);
  color: var(--w-red-t);
  font-size: 12.5px;
  font-weight: 600;
}

.login-submit {
  height: 42px;
  font-size: 14px;
  font-weight: 700;
}
</style>
