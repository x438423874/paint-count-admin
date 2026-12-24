<script setup lang="ts">
defineOptions({
  name: 'BatchBar'
});

interface Props {
  /** 已选数量；为 0 时不渲染 */
  count: number;
}

defineProps<Props>();
</script>

<template>
  <Transition name="cc-batch-fade">
    <div v-if="count > 0" class="cc-batch" role="status" aria-live="polite">
      <span class="cc-batch__count">已选 <b>{{ count }}</b> 条</span>
      <div class="cc-batch__actions">
        <slot />
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.cc-batch-fade-enter-active,
.cc-batch-fade-leave-active {
  transition: opacity 0.12s ease-out;
}

.cc-batch-fade-enter-from,
.cc-batch-fade-leave-to {
  opacity: 0;
}

@media (prefers-reduced-motion: reduce) {
  .cc-batch-fade-enter-active,
  .cc-batch-fade-leave-active {
    transition: none;
  }
}
</style>
