<script setup lang="ts">
import { computed } from 'vue';

defineOptions({
  name: 'SegmentedBar'
});

interface Segment {
  key: string;
  label: string;
  /** 幅数（决定段宽与图例幅数） */
  value: number;
  /** 单数（可选，仅图例展示） */
  orders?: number;
  /** 段颜色（语义色令牌值） */
  color: string;
}

interface Props {
  segments: Segment[];
  showLegend?: boolean;
  /** 数值格式化（默认保留两位小数去尾零） */
  formatter?: (value: number) => string;
}

const props = withDefaults(defineProps<Props>(), {
  showLegend: true
});

function defaultFormat(value: number) {
  const num = Number(value || 0);
  return String(Number(num.toFixed(2)));
}

const fmt = computed(() => props.formatter || defaultFormat);

const total = computed(() => props.segments.reduce((sum, item) => sum + Math.max(Number(item.value) || 0, 0), 0));

const parts = computed(() =>
  props.segments.map(item => {
    const value = Math.max(Number(item.value) || 0, 0);
    return {
      ...item,
      percent: total.value > 0 ? Math.round((value / total.value) * 100) : 0,
      width: total.value > 0 ? `${(value / total.value) * 100}%` : '0%'
    };
  })
);
</script>

<template>
  <div class="cc-seg-wrap">
    <div class="cc-seg" role="img" :aria-label="`幅数构成：${parts.map(p => `${p.label} ${p.percent}%`).join('，')}`">
      <div
        v-for="part in parts"
        v-show="part.value > 0"
        :key="part.key"
        class="cc-seg__part"
        :style="{ width: part.width, background: part.color }"
        :title="`${part.label} ${fmt(part.value)} 幅 · ${part.percent}%`"
      />
    </div>
    <div v-if="showLegend" class="cc-seg-legend">
      <span v-for="part in parts" :key="part.key" class="cc-seg-legend__item">
        <i class="cc-seg-legend__dot" :style="{ background: part.color }" />
        {{ part.label }}
        <template v-if="part.orders !== undefined"><b>{{ part.orders }}</b> 单</template>
        <b>{{ fmt(part.value) }}</b> 幅
        <b>{{ part.percent }}%</b>
      </span>
    </div>
  </div>
</template>
