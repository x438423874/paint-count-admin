<script setup lang="ts">
defineOptions({
  name: 'FilterBar'
});
</script>

<template>
  <div class="cc-filter">
    <slot />
    <div v-if="$slots.summary" class="cc-filter__summary">
      <slot name="summary" />
    </div>
  </div>
</template>
