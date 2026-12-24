<script setup lang="ts">
import { computed } from 'vue';

defineOptions({
  name: 'EmptyState'
});

const props = withDefaults(
  defineProps<{
    /** 空状态标题；不传时回退到 description（兼容旧用法） */
    title?: string;
    /** 空状态说明：原因 + 下一步 */
    description?: string
    /** 图标（iconify 名称） */
    icon?: string
    /** 操作按钮文案；为空则不显示按钮 */
    actionText?: string
    /** 是否显示默认操作按钮（点击触发 action 事件） */
    showAction?: boolean
  }>(),
  {
    title: '',
    description: '',
    icon: 'mdi:inbox-outline',
    actionText: '',
    showAction: false
  }
);

const emit = defineEmits<{
  (e: 'action'): void
}>();

const heading = computed(() => props.title || props.description || '暂无数据');
const detail = computed(() => (props.title && props.description ? props.description : ''));
</script>

<template>
  <div class="cc-empty">
    <div class="cc-empty__icon">
      <SvgIcon :icon="icon" class="text-24px" />
    </div>
    <div class="cc-empty__title">{{ heading }}</div>
    <div v-if="detail" class="cc-empty__desc">{{ detail }}</div>
    <div v-if="(showAction && actionText) || $slots.action" class="cc-empty__action">
      <NButton v-if="showAction && actionText" type="primary" size="small" @click="emit('action')">
        {{ actionText }}
      </NButton>
      <slot name="action" />
    </div>
  </div>
</template>

<style scoped>
.cc-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 44px 20px;
  text-align: center;
}

.cc-empty__icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 46px;
  height: 46px;
  margin-bottom: 12px;
  border-radius: 12px;
  background: var(--w-tag-bg);
  color: var(--w-ink4);
}

.cc-empty__title {
  color: var(--w-ink);
  font-size: 14px;
  font-weight: 600;
  line-height: 1.4;
}

.cc-empty__desc {
  max-width: 360px;
  margin-top: 4px;
  color: var(--w-ink3);
  font-size: 12.5px;
  line-height: 1.6;
}

.cc-empty__action {
  margin-top: 14px;
}
</style>
