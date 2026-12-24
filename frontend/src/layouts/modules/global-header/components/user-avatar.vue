<script setup lang="ts">
import { computed } from 'vue';
import type { VNode } from 'vue';
import { useAuthStore } from '@/store/modules/auth';
import { useThemeStore } from '@/store/modules/theme';
import { useRouterPush } from '@/hooks/common/router';
import { useSvgIcon } from '@/hooks/common/icon';
import { $t } from '@/locales';

defineOptions({
  name: 'UserAvatar'
});

const authStore = useAuthStore();
const themeStore = useThemeStore();
const { toLogin } = useRouterPush();
const { SvgIconVNode } = useSvgIcon();

function loginOrRegister() {
  toLogin();
}

type DropdownKey = 'theme' | 'logout';

type DropdownOption =
  | {
      key: DropdownKey;
      label: string;
      icon?: () => VNode;
    }
  | {
      type: 'divider';
      key: string;
    };

const options = computed(() => {
  const opts: DropdownOption[] = [
    {
      label: themeStore.darkMode ? '切换浅色主题' : '切换暗色主题',
      key: 'theme',
      icon: SvgIconVNode({ icon: themeStore.darkMode ? 'mdi:white-balance-sunny' : 'mdi:weather-night', fontSize: 18 })
    },
    {
      type: 'divider',
      key: 'divider'
    },
    {
      label: $t('common.logout'),
      key: 'logout',
      icon: SvgIconVNode({ icon: 'ph:sign-out', fontSize: 18 })
    }
  ];

  return opts;
});

function logout() {
  window.$dialog?.info({
    title: $t('common.tip'),
    content: $t('common.logoutConfirm'),
    positiveText: $t('common.confirm'),
    negativeText: $t('common.cancel'),
    onPositiveClick: () => {
      authStore.resetStore();
      toLogin();
    }
  });
}

function handleDropdown(key: DropdownKey) {
  if (key === 'logout') {
    logout();
  } else if (key === 'theme') {
    themeStore.toggleThemeScheme();
  }
}
</script>

<template>
  <NButton v-if="!authStore.isLogin" quaternary @click="loginOrRegister">
    {{ $t('page.login.common.loginOrRegister') }}
  </NButton>
  <NDropdown
    v-else
    placement="bottom-end"
    trigger="click"
    :options="options"
    class="cc-dropdown"
    @select="handleDropdown"
  >
    <button class="avatar-btn" type="button" aria-label="账号菜单">
      <SvgIcon icon="ph:user-circle" class="text-20px" />
      <span class="avatar-name">{{ authStore.userInfo.userName }}</span>
    </button>
  </NDropdown>
</template>

<style scoped>
.avatar-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 34px;
  padding: 0 8px;
  border: none;
  border-radius: 9px;
  background: transparent;
  color: var(--w-ink2);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 0.14s ease-out;
}

.avatar-btn:hover {
  background: var(--w-line);
}

.avatar-btn:focus-visible {
  outline: none;
  box-shadow: 0 0 0 3px rgba(21, 94, 239, 0.12);
}

.avatar-name {
  max-width: 120px;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
</style>
