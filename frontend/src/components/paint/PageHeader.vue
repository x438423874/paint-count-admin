<script setup lang="ts">
defineOptions({
  name: 'PageHeader'
});

interface Props {
  /** 页面标题（H1 20/800） */
  title: string;
  /** 页面标识图标（Iconify 名称） */
  icon?: string;
}

defineProps<Props>();
</script>

<template>
  <div class="cc-page">
    <div class="cc-page__main">
      <div class="cc-page__heading">
        <span v-if="icon" class="cc-page__icon"><SvgIcon :icon="icon" /></span>
        <h1 class="cc-page__title">{{ title }}</h1>
      </div>
      <div v-if="$slots.sub || $slots.default" class="cc-page__sub">
        <slot name="sub"><slot /></slot>
      </div>
    </div>
    <div v-if="$slots.actions" class="cc-page__actions">
      <slot name="actions" />
    </div>
  </div>
</template>
