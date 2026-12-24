<script setup lang="tsx">
import { onMounted, reactive, ref } from 'vue';
import {
  NButton,
  NCard,
  NDataTable,
  NForm,
  NFormItem,
  NInput,
  NModal,
  NPopconfirm,
  NSelect,
  NSpace,
  useMessage
} from 'naive-ui';
import type { DataTableColumns } from 'naive-ui';
import {
  type OcrStyleRule,
  deleteStyleRule,
  fetchFieldConfig,
  fetchStyleRules,
  saveFieldConfig,
  updateStyleRule,
  upsertStyleRule
} from '@/service/api/paint';
import { useShopOptions } from '@/hooks/business/use-shop-options';
import { buttonIcon } from '@/utils/icon-slot';
import FilterBar from '@/components/paint/FilterBar.vue';
import PageHeader from '@/components/paint/PageHeader.vue';

const message = useMessage();

// 门店走 paint store 共享缓存，全应用只请求一次
const { shopOptions, ensureShops } = useShopOptions();

const filters = reactive<{ shopId: string | null }>({ shopId: null });

// ==================== 字段映射配置（车型/品牌来源） ====================
const CAR_MODEL_SOURCE_OPTIONS = [
  { value: 'carSeries', label: '车系栏（推荐：车型栏印长编码时）' },
  { value: 'carModelThenSeries', label: '车型栏优先，空则用车系栏' },
  { value: 'carModel', label: '车型栏' }
];
const BRAND_SOURCE_OPTIONS = [
  { value: 'auto', label: '自动（OCR品牌归一化，缺失按车型推断）' },
  { value: 'fixed', label: '固定品牌' },
  { value: 'fromCarModel', label: '按车型名推断' },
  { value: 'none', label: '不填' }
];
const fieldCfg = reactive({
  shopId: null as string | null,
  carModelSource: 'carModelThenSeries',
  brandSource: 'auto',
  fixedBrand: ''
});
const fieldCfgSaving = ref(false);

async function loadFieldConfig() {
  if (!fieldCfg.shopId) return;
  const { data: res, error } = await fetchFieldConfig(fieldCfg.shopId);
  if (!error && res) {
    fieldCfg.carModelSource = res.carModelSource;
    fieldCfg.brandSource = res.brandSource;
    fieldCfg.fixedBrand = res.fixedBrand || '';
  }
}

function onFieldShopChange(v: string | null) {
  fieldCfg.shopId = v || null;
  fieldCfg.carModelSource = 'carModelThenSeries';
  fieldCfg.brandSource = 'auto';
  fieldCfg.fixedBrand = '';
  if (v) loadFieldConfig();
}

async function saveFieldCfg() {
  if (!fieldCfg.shopId) {
    message.warning('请选择门店');
    return;
  }
  fieldCfgSaving.value = true;
  try {
    const { error } = await saveFieldConfig({
      shopId: fieldCfg.shopId,
      carModelSource: fieldCfg.carModelSource,
      brandSource: fieldCfg.brandSource,
      fixedBrand: fieldCfg.fixedBrand.trim()
    });
    if (!error) message.success('字段映射已保存，本店下次识别生效');
  } finally {
    fieldCfgSaving.value = false;
  }
}

// ==================== 工单样式规则 ====================
const styleRules = ref<OcrStyleRule[]>([]);
const styleLoading = ref(false);
const showStyleModal = ref(false);
const styleSaving = ref(false);
const editingStyleId = ref<string | null>(null);
const styleForm = reactive({
  shopId: null as string | null,
  titleKeyword: '',
  orderNoPrefix: '',
  carModelSource: 'carModelThenSeries',
  brandSource: 'auto',
  fixedBrand: '',
  remark: ''
});

const styleColumns: DataTableColumns<OcrStyleRule> = [
  { title: '门店', key: 'shopName', width: 140, ellipsis: { tooltip: true } },
  { title: '表头关键词', key: 'titleKeyword', minWidth: 160, ellipsis: { tooltip: true } },
  { title: '单号前缀', key: 'orderNoPrefix', width: 110 },
  {
    title: '车型来源',
    key: 'carModelSource',
    width: 150,
    render: row => {
      const opt = CAR_MODEL_SOURCE_OPTIONS.find(o => o.value === row.carModelSource);
      return opt?.label || row.carModelSource;
    }
  },
  {
    title: '品牌来源',
    key: 'brandSource',
    width: 150,
    render: row => {
      if (row.brandSource === 'fixed') return `固定：${row.fixedBrand}`;
      const opt = BRAND_SOURCE_OPTIONS.find(o => o.value === row.brandSource);
      return opt?.label || row.brandSource;
    }
  },
  { title: '命中', key: 'hitCount', width: 60 },
  {
    title: '操作',
    key: 'actions',
    width: 180,
    render: row => (
      <NSpace size="small" wrap={false}>
        <NButton size="small" onClick={() => openStyleEdit(row)}>
          {{
            icon: buttonIcon('mdi:pencil'),
            default: () => '编辑'
          }}
        </NButton>
        <NPopconfirm onPositiveClick={() => handleDeleteStyle(row)}>
          {{
            trigger: () => (
              <NButton size="small" type="error" ghost>
                {{
                  icon: buttonIcon('mdi:trash-can'),
                  default: () => '删除'
                }}
              </NButton>
            ),
            default: () => `删除后「${row.titleKeyword}」样式不再生效，确定删除？`
          }}
        </NPopconfirm>
      </NSpace>
    )
  }
];

async function loadStyleRules() {
  styleLoading.value = true;
  try {
    const { data: res, error } = await fetchStyleRules(filters.shopId || undefined);
    if (!error && res) styleRules.value = res as unknown as OcrStyleRule[];
  } finally {
    styleLoading.value = false;
  }
}

function handleShopFilterChange(shopId: string | null) {
  filters.shopId = shopId;
  loadStyleRules();
}

function openStyleCreate() {
  editingStyleId.value = null;
  styleForm.shopId = filters.shopId || null;
  styleForm.titleKeyword = '';
  styleForm.orderNoPrefix = '';
  styleForm.carModelSource = 'carModelThenSeries';
  styleForm.brandSource = 'auto';
  styleForm.fixedBrand = '';
  styleForm.remark = '';
  showStyleModal.value = true;
}

function openStyleEdit(row: OcrStyleRule) {
  editingStyleId.value = row.id;
  styleForm.shopId = row.shopId;
  styleForm.titleKeyword = row.titleKeyword;
  styleForm.orderNoPrefix = row.orderNoPrefix;
  styleForm.carModelSource = row.carModelSource;
  styleForm.brandSource = row.brandSource;
  styleForm.fixedBrand = row.fixedBrand;
  styleForm.remark = row.remark;
  showStyleModal.value = true;
}

async function submitStyle() {
  if (!styleForm.shopId) {
    message.warning('请选择门店');
    return;
  }
  if (!styleForm.titleKeyword.trim()) {
    message.warning('请填写表头关键词');
    return;
  }
  styleSaving.value = true;
  try {
    const { error } = editingStyleId.value
      ? await updateStyleRule(editingStyleId.value, {
          titleKeyword: styleForm.titleKeyword.trim(),
          orderNoPrefix: styleForm.orderNoPrefix.trim(),
          carModelSource: styleForm.carModelSource,
          brandSource: styleForm.brandSource,
          fixedBrand: styleForm.fixedBrand.trim(),
          remark: styleForm.remark.trim()
        })
      : await upsertStyleRule({
          shopId: styleForm.shopId,
          titleKeyword: styleForm.titleKeyword.trim(),
          orderNoPrefix: styleForm.orderNoPrefix.trim(),
          carModelSource: styleForm.carModelSource,
          brandSource: styleForm.brandSource,
          fixedBrand: styleForm.fixedBrand.trim(),
          remark: styleForm.remark.trim()
        });
    if (!error) {
      message.success('样式规则已保存');
      showStyleModal.value = false;
      loadStyleRules();
    }
  } finally {
    styleSaving.value = false;
  }
}

async function handleDeleteStyle(row: OcrStyleRule) {
  const { error } = await deleteStyleRule(row.id);
  if (!error) {
    message.success('已删除');
    loadStyleRules();
  }
}

onMounted(() => {
  ensureShops();
  loadStyleRules();
});
</script>

<template>
  <div class="flex-col gap-16px">
    <PageHeader icon="mdi:text-recognition" title="OCR 配置">
      <template #sub>
        配置各店工单识别后的字段取值方式（车型/品牌来源）与工单样式规则；OCR 仅识别工单号、车牌号、客户、电话、车型、车架号、品牌、日期等基础信息
      </template>
    </PageHeader>

    <NCard :bordered="false" class="card-wrapper" title="字段映射（车型/品牌取值方式）">
      <NSpace vertical size="small">
        <span>
          不同表样字段位置不同：有的表「车系」栏直接是想要的车系（直取），有的表「车型」栏印长编码需要改取「车系」栏（映射）。
          按店配置后，该店识别自动按此取值。
        </span>
        <NSpace align="center">
          <NSelect
            v-model:value="fieldCfg.shopId"
            :options="shopOptions"
            placeholder="选择门店"
            style="width: 180px"
            @update:value="onFieldShopChange"
          />
          <NSelect
            v-model:value="fieldCfg.carModelSource"
            :options="CAR_MODEL_SOURCE_OPTIONS"
            placeholder="车型字段来源"
            style="width: 280px"
          />
          <NSelect
            v-model:value="fieldCfg.brandSource"
            :options="BRAND_SOURCE_OPTIONS"
            placeholder="品牌字段来源"
            style="width: 260px"
          />
          <NInput
            v-if="fieldCfg.brandSource === 'fixed'"
            v-model:value="fieldCfg.fixedBrand"
            placeholder="固定品牌，如：比亚迪"
            style="width: 160px"
          />
          <NButton type="primary" :loading="fieldCfgSaving" :disabled="!fieldCfg.shopId" @click="saveFieldCfg">
            保存字段映射
          </NButton>
        </NSpace>
      </NSpace>
    </NCard>

    <FilterBar>
      <NSelect
        v-model:value="filters.shopId"
        :options="shopOptions"
        placeholder="全部门店"
        clearable
        style="width: 220px"
        @update:value="handleShopFilterChange"
      />
      <template #summary>按门店筛选工单样式规则</template>
    </FilterBar>

    <NCard :bordered="false" class="card-wrapper">
      <NSpace align="center" justify="space-between">
        <span>工单样式规则（同店多种表样时，按表头关键词/工单号前缀自动分类处理）</span>
        <NButton type="primary" ghost @click="openStyleCreate">新增样式规则</NButton>
      </NSpace>
      <NDataTable
        class="mt-12px"
        :columns="styleColumns"
        :data="styleRules"
        :loading="styleLoading"
        :row-key="(row: OcrStyleRule) => row.id"
        :scroll-x="900"
      />
    </NCard>

    <NModal
      v-model:show="showStyleModal"
      preset="card"
      :title="editingStyleId ? '编辑样式规则' : '新增样式规则'"
      style="width: 520px"
    >
      <NForm label-placement="left" label-width="110">
        <NFormItem label="门店" required>
          <NSelect
            v-model:value="styleForm.shopId"
            :options="shopOptions"
            placeholder="请选择门店"
            :disabled="!!editingStyleId"
          />
        </NFormItem>
        <NFormItem label="表头关键词" required>
          <NInput
            v-model:value="styleForm.titleKeyword"
            placeholder="如表头印的公司名/单据名：迅锐维修工单、派工单"
            :maxlength="100"
          />
        </NFormItem>
        <NFormItem label="工单号前缀">
          <NInput
            v-model:value="styleForm.orderNoPrefix"
            placeholder="如：Z202 / B202 / ARO / BYDEGD061WR（可空）"
            :maxlength="20"
          />
        </NFormItem>
        <NFormItem label="车型来源">
          <NSelect v-model:value="styleForm.carModelSource" :options="CAR_MODEL_SOURCE_OPTIONS" />
        </NFormItem>
        <NFormItem label="品牌来源">
          <NSelect v-model:value="styleForm.brandSource" :options="BRAND_SOURCE_OPTIONS" />
        </NFormItem>
        <NFormItem v-if="styleForm.brandSource === 'fixed'" label="固定品牌">
          <NInput v-model:value="styleForm.fixedBrand" placeholder="如：比亚迪 / 别克" :maxlength="30" />
        </NFormItem>
        <NFormItem label="备注">
          <NInput v-model:value="styleForm.remark" placeholder="样式说明（可选）" :maxlength="200" />
        </NFormItem>
      </NForm>
      <NSpace justify="end">
        <NButton @click="showStyleModal = false">取消</NButton>
        <NButton type="primary" :loading="styleSaving" @click="submitStyle">保存</NButton>
      </NSpace>
    </NModal>
  </div>
</template>

<style scoped></style>
