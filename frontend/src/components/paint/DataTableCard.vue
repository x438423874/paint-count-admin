<script setup lang="ts">
defineOptions({
  name: 'DataTableCard'
});
</script>

<template>
  <div class="cc-table-card">
    <slot name="batch" />
    <slot />
  </div>
</template>
