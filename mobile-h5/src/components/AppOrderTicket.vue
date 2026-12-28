<script setup lang="ts">
import { computed } from 'vue'
import OrderStatusTag from '@/components/OrderStatusTag.vue'
import { orderStatusTone } from '@/constants/order-status'

/**
 * 清漆 · 工单票据卡（4.4）
 * - 白底、1px 边框、圆角 16、左侧 4px 状态色条（随 --st 变化）；整卡可点
 * - 第一行：车牌 + 状态胶囊
 * - 第二行：单号 + 车型·日期·门店 + 幅数（DIN）
 * - 第三行：最多 2 个中性标签
 * - 同号重复：整卡浅橙底 + 橙色描边（保留左侧状态色条），底部浅橙提示条「同号重复 N 条 · 去合并 →」
 */
const props = withDefaults(defineProps<{
  order: Record<string, any>
  /** 第二行补充信息（车型 · 日期 · 门店），由页面拼接 */
  meta?: string
  /** 第三行中性标签，最多展示 2 个 */
  tags?: Array<{ text: string }>
  /** 同号重复条数（>1 时展示底部提示条） */
  duplicateCount?: number
  /** 是否有合并工单权限（无权限时不展示「去合并」入口） */
  canMerge?: boolean
  /** 车牌是否可单独点击（跳车辆历史） */
  plateClickable?: boolean
  /** 紧凑变体（车辆历史） */
  compact?: boolean
  /** 是否整卡可点 */
  clickable?: boolean
}>(), {
  meta: '',
  tags: () => [],
  duplicateCount: 0,
  canMerge: true,
  plateClickable: false,
  compact: false,
  clickable: true,
})

const emit = defineEmits<{
  (e: 'click', order: Record<string, any>): void
  (e: 'merge', order: Record<string, any>): void
  (e: 'plate', order: Record<string, any>): void
}>()

const STRIPE: Record<string, string> = {
  gray: 'var(--text-tertiary)',
  orange: 'var(--signal-pending)',
  blue: 'var(--signal-action)',
  green: 'var(--signal-done)',
  red: 'var(--signal-danger)',
}

const stripeColor = computed(() => STRIPE[orderStatusTone(props.order?.status)] || STRIPE.gray)

const paintText = computed(() => {
  const val = props.order?.totalPaintCount
  if (val === undefined || val === null || val === '')
    return '0'
  const num = Number(val)
  if (Number.isNaN(num))
    return '0'
  if (Number.isInteger(num))
    return String(num)
  return num.toFixed(1).replace(/\.0$/, '')
})

const visibleTags = computed(() => (props.tags || []).filter(t => t.text).slice(0, 2))

function onCardClick() {
  if (props.clickable)
    emit('click', props.order)
}
</script>

<template>
  <div
    class="ticket"
    :class="{ compact, clickable, 'is-duplicate': duplicateCount > 1 }"
    :style="{ '--st': stripeColor }"
    role="button"
    tabindex="0"
    @click="onCardClick"
    @keydown.enter="onCardClick"
  >
    <slot name="leading" />
    <div class="tk-top">
      <button
        v-if="plateClickable && order.plateNumber"
        type="button"
        class="plate-hit"
        :aria-label="`查看 ${order.plateNumber} 的历史工单`"
        @click.stop="emit('plate', order)"
      >
        <span class="plate">{{ order.plateNumber }}</span>
      </button>
      <span v-else-if="order.plateNumber" class="plate">{{ order.plateNumber }}</span>
      <span v-else class="plate-none">未识别车牌</span>
      <OrderStatusTag :status="order.status" />
    </div>

    <div class="tk-mid">
      <div class="tk-info">
        <div class="tk-no">
          {{ order.orderNo || '(无工单号)' }}
        </div>
        <div v-if="meta" class="tk-meta">
          {{ meta }}
        </div>
      </div>
      <div class="tk-count">
        <b>{{ paintText }}</b><span>幅</span>
      </div>
    </div>

    <div v-if="visibleTags.length || $slots.tags" class="tk-flags">
      <span v-for="t in visibleTags" :key="t.text" class="cc-tag">{{ t.text }}</span>
      <slot name="tags" />
    </div>

    <div v-if="duplicateCount > 1 && canMerge" class="dup-strip" @click.stop="emit('merge', order)">
      <span>同号重复 {{ duplicateCount }} 条</span>
      <span class="dup-go">去合并 <van-icon name="arrow" size="12" /></span>
    </div>
    <slot name="footer" />
  </div>
</template>

<style lang="less" scoped>
.ticket {
  position: relative;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: 16px;
  padding: 13px 14px 13px 18px;
  overflow: hidden;

  &::before {
    content: '';
    position: absolute;
    left: 0;
    top: 12px;
    bottom: 12px;
    width: 4px;
    border-radius: 0 4px 4px 0;
    background: var(--st, var(--color-border-strong));
  }

  &.clickable {
    cursor: pointer;

    &:active {
      background: var(--color-surface-alt);
    }
  }

  /* 同号重复：浅橙底 + 橙色描边，扫视即可辨认；左侧状态色条保持原状态语义 */
  &.is-duplicate {
    background: color-mix(in srgb, var(--signal-pending-bg) 45%, var(--color-surface));
    border-color: var(--signal-pending);

    &.clickable:active {
      background: color-mix(in srgb, var(--signal-pending-bg) 70%, var(--color-surface));
    }
  }

  &.compact {
    padding: 11px 12px 11px 16px;
  }
}

.tk-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.plate-hit {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  margin: -8px 0;
  padding: 0;
  border: 0;
  background: transparent;
  max-width: 100%;
}

.plate-none {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-secondary);
}

.tk-mid {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 10px;
  margin-top: 9px;
}

.tk-info {
  min-width: 0;
}

.tk-no {
  font-family: 'SF Mono', 'Roboto Mono', ui-monospace, Menlo, Consolas, monospace;
  font-size: 12px;
  font-weight: 500;
  color: var(--text-secondary);
  letter-spacing: 0.1px;
  line-height: 1.3;
}

.tk-meta {
  margin-top: 3px;
  font-size: 12.5px;
  color: var(--text-regular);
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tk-count {
  flex: none;
  text-align: right;
  line-height: 1;

  b {
    font-family: var(--font-number);
    font-size: 26px;
    font-weight: 700;
    letter-spacing: -0.6px;
    font-variant-numeric: tabular-nums;
    color: var(--text-primary);
  }

  span {
    margin-left: 2px;
    font-size: 12px;
    font-weight: 500;
    color: var(--text-secondary);
  }
}

.compact .tk-count b {
  font-size: 20px;
}

.tk-flags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 9px;
}

.dup-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 40px;
  margin-top: 8px;
  padding: 0 11px;
  border-radius: 10px;
  background: var(--signal-pending-bg);
  color: var(--signal-pending-text);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.dup-go {
  display: inline-flex;
  align-items: center;
  gap: 1px;
}
</style>
