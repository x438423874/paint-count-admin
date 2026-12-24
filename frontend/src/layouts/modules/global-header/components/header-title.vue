<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import { useRouteStore } from '@/store/modules/route';
import { $t } from '@/locales';

defineOptions({
  name: 'GlobalHeaderTitle'
});

const route = useRoute();
const routeStore = useRouteStore();

/** 面包屑只在多级页面出现（列表页不显示，避免与侧栏 + 标签三层重复） */
const showBreadcrumb = computed(() => routeStore.breadcrumbs.length > 1);

/** 单级页面显示当前页标题 */
const pageTitle = computed(() => {
  const list = routeStore.breadcrumbs;
  if (list.length) return list[list.length - 1].label;
  const title = route.meta.title;
  return title ? $t(title as App.I18n.I18nKey) : '';
});
</script>

<template>
  <div class="header-title">
    <GlobalBreadcrumb v-if="showBreadcrumb" />
    <span v-else class="header-title__text">{{ pageTitle }}</span>
  </div>
</template>

<style scoped>
.header-title {
  display: flex;
  align-items: center;
  min-width: 0;
  height: 100%;
}

.header-title__text {
  overflow: hidden;
  color: var(--w-ink);
  font-size: 15px;
  font-weight: 700;
  white-space: nowrap;
  text-overflow: ellipsis;
}
</style>
