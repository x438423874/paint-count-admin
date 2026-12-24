<script setup lang="ts">
import { rootRouteList } from '@/config/routes'
import { canAccessCreatePage } from '@/utils/permission'

/**
 * 清漆 · 底栏（4.1）
 * 5 槽：首页 / 工单 / 中央建单 / 统计 / 我的
 * - 内容高 54px，padding: 0 4px calc(10px + env(safe-area-inset-bottom))
 * - 未选中 --text-secondary 12px/600；选中 --signal-action + 700
 * - 中央建单键按建单页访问权（create 或图片池上传权）显隐；无权限时 4 项等分
 */
const route = useRoute()
const router = useRouter()
const allowCreate = computed(() => canAccessCreatePage())

const tabs = [
  { name: 'Home', label: '首页', icon: 'home-o' },
  { name: 'WorkOrder', label: '工单', icon: 'orders-o' },
  { name: 'Statistics', label: '统计', icon: 'chart-trending-o' },
  { name: 'Profile', label: '我的', icon: 'user-o' },
] as const

type TabName = (typeof tabs)[number]['name']

const show = computed(() => rootRouteList.includes(route.name as string))

function go(name: TabName) {
  if (route.name !== name)
    router.replace({ name })
}

function goCreate() {
  router.push({ name: 'WorkOrderCreate' })
}
</script>

<template>
  <nav v-if="show" class="cc-tabbar" aria-label="主导航">
    <template v-for="(t, idx) in tabs" :key="t.name">
      <button
        type="button"
        class="cc-tab"
        :class="{ on: route.name === t.name }"
        :aria-current="route.name === t.name ? 'page' : undefined"
        @click="go(t.name)"
      >
        <van-icon :name="t.icon" size="23" />
        <span>{{ t.label }}</span>
      </button>
      <button
        v-if="idx === 1 && allowCreate"
        type="button"
        class="cc-tab-create"
        aria-label="拍照建单"
        @click="goCreate"
      >
        <span class="cc-create-btn">
          <van-icon name="photograph" size="23" />
        </span>
        <span>建单</span>
      </button>
    </template>
  </nav>
</template>

<style lang="less" scoped>
.cc-tabbar {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 50;
  display: flex;
  align-items: flex-end;
  min-height: 64px;
  padding: 0 4px calc(10px + env(safe-area-inset-bottom));
  background: var(--color-surface);
  border-top: 1px solid var(--color-border);
  box-shadow: var(--shadow-bar);
}

.cc-tab {
  flex: 1;
  height: 48px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  line-height: 1.1;
  cursor: pointer;

  &.on {
    color: var(--signal-action);
    font-weight: 700;
  }
}

.cc-tab-create {
  position: relative;
  flex: 1;
  height: 56px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-end;
  gap: 2px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--signal-action-press);
  font-family: inherit;
  font-size: 12px;
  font-weight: 700;
  line-height: 1.1;
  cursor: pointer;
}

.cc-create-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 46px;
  height: 46px;
  margin-top: -30px;
  border: 3px solid var(--color-surface);
  border-radius: 15px;
  background: var(--signal-action);
  color: var(--text-invert);
  box-shadow: 0 6px 14px rgba(21, 94, 239, 0.3);

  &:active {
    transform: scale(0.97);
  }
}
</style>
