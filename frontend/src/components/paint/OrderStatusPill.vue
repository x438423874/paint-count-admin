<script setup lang="ts">
import { computed } from 'vue';
import { getPaintOrderStatusLabel, getPaintOrderStatusTone } from '@/constants/paint';

defineOptions({
  name: 'OrderStatusPill'
});

interface Props {
  status?: string | null;
}

const props = defineProps<Props>();

const label = computed(() => getPaintOrderStatusLabel(props.status));
const tone = computed(() => getPaintOrderStatusTone(props.status));
</script>

<template>
  <span class="cc-pill" :class="`cc-pill--${tone}`">{{ label }}</span>
</template>
