<script setup lang="ts">
defineOptions({
  name: 'TagMark'
});

type MarkTone = 'neutral' | 'blue' | 'orange' | 'red' | 'green';

interface Props {
  label: string;
  tone?: MarkTone;
  /** 可选前置图标（如 i-photo） */
  icon?: string;
}

withDefaults(defineProps<Props>(), {
  tone: 'neutral',
  icon: ''
});
</script>

<template>
  <span class="cc-mark" :class="tone === 'neutral' ? '' : `cc-mark--${tone}`">
    <SvgIcon v-if="icon" :icon="icon" class="text-12px" />
    {{ label }}
  </span>
</template>
