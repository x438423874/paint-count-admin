<script setup lang="ts">
import { $t } from '@/locales';

defineOptions({
  name: 'GlobalLogo'
});

interface Props {
  /** Whether to show the title */
  showTitle?: boolean;
}

withDefaults(defineProps<Props>(), {
  showTitle: true
});
</script>

<template>
  <RouterLink to="/" class="w-full flex-center nowrap-hidden px-16px" aria-label="漆账本首页">
    <SystemLogo class="shrink-0 text-28px text-primary" />
    <div v-show="showTitle" class="min-w-0 pl-8px leading-tight">
      <div class="truncate text-15px text-primary font-800">{{ $t('system.title') }}</div>
      <div class="truncate text-9px tracking-[0.14em] text-[var(--w-ink4)] font-600">PAINTLEDGER</div>
    </div>
  </RouterLink>
</template>

<style scoped></style>
