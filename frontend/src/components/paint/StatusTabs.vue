<script setup lang="ts">
defineOptions({
  name: 'StatusTabs'
});

interface StatusTabItem {
  key: string;
  label: string;
  count?: number;
}

interface Props {
  items: StatusTabItem[];
  modelValue: string;
}

const props = defineProps<Props>();

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void;
}>();

function select(key: string) {
  if (key !== props.modelValue) {
    emit('update:modelValue', key);
  }
}
</script>

<template>
  <div class="cc-tabs" role="tablist" aria-label="状态筛选">
    <button
      v-for="item in items"
      :key="item.key"
      type="button"
      role="tab"
      class="cc-tab"
      :class="{ 'is-active': item.key === modelValue }"
      :aria-selected="item.key === modelValue"
      @click="select(item.key)"
    >
      <span>{{ item.label }}</span>
      <span v-if="item.count !== undefined" class="cc-tab__count" :class="{ 'is-zero': item.count === 0 }">
        {{ item.count }}
      </span>
    </button>
  </div>
</template>
