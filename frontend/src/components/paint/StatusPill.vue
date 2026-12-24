<script setup lang="ts">
import type { PaintStatusTone } from '@/constants/paint';

defineOptions({
  name: 'StatusPill'
});

interface Props {
  label: string;
  tone?: PaintStatusTone;
}

withDefaults(defineProps<Props>(), {
  tone: 'gray'
});
</script>

<template>
  <span class="cc-pill" :class="`cc-pill--${tone}`">{{ label }}</span>
</template>
