<script setup lang="ts">
/**
 * 清漆 · 空态（4.13）
 * 48px 浅灰圆角图标块 + 14px/600 结论 + 12px 下一步说明；不使用插画。
 */
withDefaults(defineProps<{
  description?: string
  /** 下一步说明（可选） */
  hint?: string
  /** 线性图标名（默认 notes-o） */
  icon?: string
  /** 兼容旧参数（van-empty 图片类型），已忽略 */
  image?: string
}>(), {
  description: '暂无数据',
  hint: '',
  icon: 'notes-o',
  image: 'default',
})
</script>

<template>
  <div class="cc-empty">
    <span class="e-ico">
      <van-icon :name="icon" size="24" />
    </span>
    <b>{{ description }}</b>
    <span v-if="hint">{{ hint }}</span>
  </div>
</template>
