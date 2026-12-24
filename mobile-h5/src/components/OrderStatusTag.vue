<script setup lang="ts">
import { computed } from 'vue'
import { orderStatusLabel, orderStatusTone } from '@/constants/order-status'

/**
 * 工单状态标签（清漆胶囊）
 *
 * 统一消费 constants/order-status 的映射：
 * - 默认：自绘胶囊 `.pill.{tone}`（高度 24px、圆角 999、12px/600、前置 6px 圆点），仅展示不可点
 * - variant="text"：纯文字 + tone 色（车辆历史等紧凑场景）
 * - variant="tag"：保留 vant Tag 兜底（兼容历史用法）
 */
const props = withDefaults(defineProps<{
  status?: string
  /** pill=清漆胶囊（默认）；text=纯文字着色；tag=vant 标签 */
  variant?: 'pill' | 'text' | 'tag'
  /** 使用短文案（待审/已审/已结） */
  short?: boolean
  /** vant tag 尺寸，仅 variant=tag 生效 */
  size?: 'medium' | 'large'
  /** vant tag 圆角，仅 variant=tag 生效 */
  round?: boolean
}>(), {
  variant: 'pill',
  short: false,
  size: 'medium',
  round: false,
})

const label = computed(() => orderStatusLabel(props.status, props.short))
const tone = computed(() => orderStatusTone(props.status))
const tagType = computed(() => {
  const map: Record<string, string> = { orange: 'warning', blue: 'primary', green: 'success', red: 'danger', gray: 'default' }
  return map[tone.value] || 'default'
})
</script>

<template>
  <span v-if="variant === 'pill'" class="pill" :class="tone">
    <i class="dot" />{{ label }}
  </span>
  <span v-else-if="variant === 'text'" class="status-text" :class="`tone-${tone}`">
    {{ label }}
  </span>
  <van-tag v-else :type="tagType as any" :size="size" :round="round">
    {{ label }}
  </van-tag>
</template>

<style lang="less" scoped>
.status-text {
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;

  &.tone-gray {
    color: var(--tag-neutral-text);
  }

  &.tone-orange {
    color: var(--signal-pending-text);
  }

  &.tone-blue {
    color: var(--signal-action-press);
  }

  &.tone-green {
    color: var(--signal-done-text);
  }

  &.tone-red {
    color: var(--signal-danger-text);
  }
}
</style>
