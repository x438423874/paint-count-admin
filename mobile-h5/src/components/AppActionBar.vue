<script setup lang="ts">
/**
 * 清漆 · 底部操作条（4.7）
 * 固定底部、白底、上边线、padding: 10px 14px calc(10px + env(safe-area-inset-bottom))。
 * 左侧「合计」两行：上行 12px --text-secondary，下行 DIN 22/700 + 「幅」11px（不换行）。
 * 右侧插槽放次按钮 / 主按钮。
 */
withDefaults(defineProps<{
  total?: number | string
  label?: string
  unit?: string
  /** 是否展示左侧合计 */
  showTotal?: boolean
  /** 是否固定底部（false 时随文档流） */
  fixed?: boolean
}>(), {
  total: '0',
  label: '合计',
  unit: '幅',
  showTotal: true,
  fixed: true,
})
</script>

<template>
  <div class="app-action-bar" :class="{ fixed }">
    <div v-if="showTotal" class="ab-total">
      <span>{{ label }}</span>
      <b>{{ total }}<small>{{ unit }}</small></b>
    </div>
    <div class="ab-actions">
      <slot />
    </div>
  </div>
</template>

<style lang="less" scoped>
.app-action-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px calc(10px + env(safe-area-inset-bottom));
  background: var(--color-surface);
  border-top: 1px solid var(--color-border);
  box-shadow: var(--shadow-bar);
  z-index: 20;

  &.fixed {
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
  }
}

.ab-total {
  flex: none;
  line-height: 1.15;

  > span {
    display: block;
    font-size: 12px;
    color: var(--text-secondary);
  }

  b {
    font-family: var(--font-number);
    font-size: 22px;
    font-weight: 700;
    letter-spacing: -0.4px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    color: var(--text-primary);
  }

  small {
    margin-left: 2px;
    font-family: var(--font-sans);
    font-size: 11px;
    font-weight: 500;
    color: var(--text-secondary);
  }
}

.ab-actions {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;

  :deep(.cc-btn) {
    height: 48px;
    padding: 0 16px;
    font-size: 15px;
  }

  :deep(.cc-btn.grow) {
    flex: 1;
    min-width: 0;
    padding: 0 10px;
  }

  :deep(.cc-icon-btn) {
    flex: none;
    width: 44px;
    min-width: 44px;
    padding: 0;
  }
}
</style>
