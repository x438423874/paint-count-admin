<script setup lang="ts">
import { computed, h } from 'vue';
import SvgIcon from '@/components/custom/svg-icon.vue';

defineOptions({
  name: 'RowActions'
});

interface ActionItem {
  key: string;
  label: string;
  /** 危险项：红色、沉底 */
  danger?: boolean;
  disabled?: boolean;
  /** 在该项上方加分隔线 */
  dividerBefore?: boolean;
}

interface Props {
  items: ActionItem[];
}

const props = defineProps<Props>();

const emit = defineEmits<{
  (e: 'select', key: string): void;
}>();

const ACTION_ICONS: Record<string, string> = {
  edit: 'mdi:pencil',
  delete: 'mdi:trash-can',
  remove: 'mdi:trash-can',
  detail: 'mdi:eye',
  view: 'mdi:eye',
  audit: 'mdi:check',
  approve: 'mdi:check',
  settle: 'mdi:cash',
  abnormal: 'mdi:alert-circle-outline',
  seal: 'mdi:lock',
  unseal: 'mdi:lock-open-variant',
  assign: 'mdi:account-arrow-right',
  history: 'mdi:history',
  export: 'mdi:download',
  import: 'mdi:upload',
  bind: 'mdi:link-variant',
  unbind: 'mdi:link-off',
  role: 'mdi:shield-account',
  shop: 'mdi:store',
  reset: 'mdi:restore',
  retry: 'mdi:refresh'
};

function actionIcon(item: ActionItem) {
  const key = item.key.toLowerCase();
  const hit = Object.keys(ACTION_ICONS).find(name => key.includes(name));
  if (hit) return ACTION_ICONS[hit];
  const label = item.label.toLowerCase();
  if (label.includes('编辑')) return 'mdi:pencil';
  if (label.includes('删除')) return 'mdi:trash-can';
  if (label.includes('详情') || label.includes('查看')) return 'mdi:eye';
  if (label.includes('审核') || label.includes('通过')) return 'mdi:check';
  if (label.includes('结算')) return 'mdi:cash';
  if (label.includes('异常')) return 'mdi:alert-circle-outline';
  if (label.includes('封单')) return 'mdi:lock';
  if (label.includes('解封')) return 'mdi:lock-open-variant';
  if (label.includes('历史')) return 'mdi:history';
  if (label.includes('导出')) return 'mdi:download';
  if (label.includes('导入')) return 'mdi:upload';
  return 'mdi:chevron-right';
}

const options = computed(() => {
  const list: Record<string, any>[] = [];

  props.items.forEach(item => {
    if (item.dividerBefore) {
      list.push({ type: 'divider', key: `${item.key}-divider` });
    }
    list.push({
      key: item.key,
      label: item.label,
      disabled: item.disabled,
      icon: () => h(SvgIcon, { icon: actionIcon(item), class: 'text-15px' }),
      props: item.danger ? { class: 'is-danger' } : undefined
    });
  });

  return list;
});

function handleSelect(key: string) {
  emit('select', key);
}
</script>

<template>
  <NDropdown
    v-if="items.length"
    placement="bottom-end"
    trigger="click"
    :options="options"
    class="cc-dropdown"
    @select="handleSelect"
  >
    <NButton class="cc-icon-btn" quaternary circle aria-label="更多操作" title="更多操作" @click.stop>
      <SvgIcon icon="mdi:dots-horizontal" class="text-16px" />
    </NButton>
  </NDropdown>
</template>
