<script setup lang="ts">
/**
 * 清漆 · 底部弹层（4.12）
 * 遮罩 rgba(11,21,38,.44)，弹层白底、顶部圆角 24、最大高度 84%、
 * 底部 padding-bottom: calc(10px + env(safe-area-inset-bottom))。
 * 结构：抓手 → 标题 17/700 + 关闭按钮（44×44）→ 内容区（可滚动）→ 底部按钮行。
 */
withDefaults(defineProps<{
  title?: string
  closeOnClickOverlay?: boolean
}>(), {
  title: '',
  closeOnClickOverlay: true,
})

const show = defineModel<boolean>('show', { default: false })

const emit = defineEmits<{
  (e: 'close'): void
}>()

function onUpdate(val: boolean) {
  show.value = val
  if (!val)
    emit('close')
}
</script>

<template>
  <van-popup
    :show="show"
    position="bottom"
    :close-on-click-overlay="closeOnClickOverlay"
    class="cc-sheet-popup"
    :style="{ borderTopLeftRadius: '24px', borderTopRightRadius: '24px' }"
    @update:show="onUpdate"
  >
    <div class="cc-sheet">
      <div class="cc-sheet-grab" />
      <div class="cc-sheet-head">
        <h3>{{ title }}</h3>
        <button type="button" class="cc-sheet-close" aria-label="关闭" @click="show = false">
          <van-icon name="cross" size="18" />
        </button>
      </div>
      <div class="cc-sheet-body">
        <slot />
      </div>
      <div v-if="$slots.footer" class="cc-sheet-foot">
        <slot name="footer" />
      </div>
    </div>
  </van-popup>
</template>

<style lang="less">
.cc-sheet-popup {
  max-height: 84%;
  overflow: hidden;
}

.cc-sheet {
  display: flex;
  flex-direction: column;
  max-height: 84vh;
  padding-bottom: calc(10px + env(safe-area-inset-bottom));
  background: var(--color-surface);
}

.cc-sheet-grab {
  flex: none;
  width: 36px;
  height: 4px;
  margin: 8px auto 6px;
  border-radius: 2px;
  background: var(--color-border-strong);
}

.cc-sheet-head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 2px 8px 6px 16px;

  h3 {
    margin: 0;
    font-size: 17px;
    font-weight: 700;
    color: var(--text-primary);
  }
}

.cc-sheet-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  padding: 0;
  border: 0;
  border-radius: 12px;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
}

.cc-sheet-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 0 16px 10px;
  scrollbar-width: none;

  &::-webkit-scrollbar {
    display: none;
  }
}

.cc-sheet-foot {
  flex: none;
  display: flex;
  gap: 10px;
  padding: 10px 16px 0;

  .cc-btn {
    flex: 1;
    height: 48px;
    font-size: 15px;
  }

  .cc-btn.sec {
    flex: 0 0 100px;
  }
}
</style>
