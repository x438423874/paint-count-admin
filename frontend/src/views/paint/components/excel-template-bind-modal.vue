<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { fetchExcelTemplateList, setShopExcelTemplate } from '@/service/api';
import type { PaintExcelTemplate } from '@/service/api';

defineOptions({
  name: 'ExcelTemplateBindModal'
});

interface Props {
  shopId: string;
  shopName: string;
  currentTemplateId?: string | null;
}

const props = defineProps<Props>();

interface Emits {
  (e: 'submitted'): void;
}

const emit = defineEmits<Emits>();

const show = defineModel<boolean>('show', {
  default: false
});

const loading = ref(false);
const submitting = ref(false);
const templates = ref<PaintExcelTemplate[]>([]);
const selected = ref<string | null>(null);

const options = computed(() =>
  templates.value.map(t => ({
    label: t.isActive === false ? `${t.name}（停用）` : t.name,
    value: t.id
  }))
);

async function loadTemplates() {
  loading.value = true;
  try {
    const { data, error } = await fetchExcelTemplateList();
    if (!error && data) {
      templates.value = data as unknown as PaintExcelTemplate[];
    }
  } finally {
    loading.value = false;
  }
}

watch(show, async val => {
  if (val) {
    selected.value = props.currentTemplateId || null;
    await loadTemplates();
  }
});

async function handleSubmit() {
  if (!props.shopId) return;
  submitting.value = true;
  try {
    const { error } = await setShopExcelTemplate(props.shopId, selected.value || null);
    if (error) return;
    window.$message?.success(selected.value ? 'Excel 模板绑定成功' : '已解绑 Excel 模板');
    show.value = false;
    emit('submitted');
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <NModal
    v-model:show="show"
    preset="card"
    title="绑定 Excel 模板"
    class="cc-modal"
    style="width: 480px; max-width: 94vw"
  >
    <div class="et-bind">
      <div class="et-bind__row">
        <span class="et-bind__label">门店</span>
        <span class="et-bind__value">{{ shopName }}</span>
      </div>
      <div class="et-bind__row">
        <span class="et-bind__label">默认模板</span>
        <NSelect
          v-model:value="selected"
          :options="options"
          :loading="loading"
          clearable
          filterable
          placeholder="不绑定（使用门店原有 Excel 配置）"
          class="et-bind__select"
        />
      </div>
      <div class="et-bind__hint">
        绑定后，该门店导出明细台账、下载导入模板、导入工单均按所选模板执行；系数行取门店关联的标准模板。清空即解绑，回退到门店原有
        Excel 配置。
      </div>
    </div>
    <template #footer>
      <div class="et-bind__foot">
        <NButton @click="show = false">取消</NButton>
        <NButton type="primary" :loading="submitting" @click="handleSubmit">保存</NButton>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.et-bind {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.et-bind__row {
  display: flex;
  align-items: center;
  gap: 12px;
}

.et-bind__label {
  width: 72px;
  color: var(--w-ink3);
  font-size: 13px;
  flex-shrink: 0;
}

.et-bind__value {
  color: var(--w-ink);
  font-weight: 600;
}

.et-bind__select {
  flex: 1;
}

.et-bind__hint {
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--neutral-100, #f5f5f5);
  color: var(--w-ink3);
  font-size: 12px;
  line-height: 1.6;
}

.et-bind__foot {
  display: flex;
  justify-content: flex-end;
  gap: 12px;
}
</style>
