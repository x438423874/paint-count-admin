<script setup lang="ts">
/**
 * 清漆 · 范围条（门店 / 月份）
 * 结构：白底、1px 边框、圆角 14、高 48px；左「门店」、中分隔线、右「月份」。
 * 单门店账号（canSwitchShop=false）显示为静态文本，无下拉箭头。
 */
withDefaults(defineProps<{
  shopName: string
  month?: string
  canSwitchShop?: boolean
  showMonth?: boolean
}>(), {
  month: '',
  canSwitchShop: true,
  showMonth: true,
})

const emit = defineEmits<{
  (e: 'shop'): void
  (e: 'month'): void
}>()
</script>

<template>
  <div class="ctx-bar">
    <button
      v-if="canSwitchShop"
      type="button"
      class="ctx-btn"
      aria-label="切换门店"
      @click="emit('shop')"
    >
      <van-icon name="shop-o" size="16" class="ctx-ico" />
      <span>{{ shopName }}</span>
      <van-icon name="arrow-down" size="12" class="ctx-chev" />
    </button>
    <div v-else class="ctx-btn static">
      <van-icon name="shop-o" size="16" class="ctx-ico" />
      <span>{{ shopName }}</span>
    </div>
    <template v-if="showMonth">
      <div class="ctx-div" />
      <button
        type="button"
        class="ctx-btn"
        aria-label="切换月份"
        @click="emit('month')"
      >
        <van-icon name="calendar-o" size="16" class="ctx-ico" />
        <span>{{ month }}</span>
        <van-icon name="arrow-down" size="12" class="ctx-chev" />
      </button>
    </template>
  </div>
</template>

<style lang="less" scoped>
.ctx-bar {
  display: flex;
  align-items: center;
  height: 48px;
  margin-top: 14px;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: 14px;
  overflow: hidden;
}

.ctx-btn {
  flex: 1;
  min-width: 0;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 0 8px;
  border: 0;
  background: transparent;
  color: var(--text-primary);
  font-family: inherit;
  font-size: 13.5px;
  font-weight: 600;
  line-height: 1;
  cursor: pointer;

  &:active {
    background: var(--color-surface-alt);
  }

  span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &.static {
    cursor: default;

    &:active {
      background: transparent;
    }
  }
}

.ctx-ico {
  color: var(--text-secondary);
  flex: none;
}

.ctx-chev {
  color: var(--text-tertiary);
  flex: none;
}

.ctx-div {
  width: 1px;
  height: 20px;
  background: var(--color-border);
  flex: none;
}
</style>
