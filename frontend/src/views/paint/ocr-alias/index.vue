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
  NTag,
  useMessage
} from 'naive-ui';
import type { DataTableColumns, SelectOption } from 'naive-ui';
import {
  type OcrAliasItem,
  type OcrStyleRule,
  deleteOcrAlias,
  deleteStyleRule,
  fetchFieldConfig,
  fetchOcrAliasPage,
  fetchShopCategoriesWithStandard,
  fetchStyleRules,
  saveFieldConfig,
  updateOcrAlias,
  updateStyleRule,
  upsertOcrAlias,
  upsertStyleRule
} from '@/service/api/paint';
import { useShopOptions } from '@/hooks/business/use-shop-options';

const message = useMessage();

// 门店走 paint store 共享缓存，全应用只请求一次
const { shopOptions, ensureShops } = useShopOptions();

// ==================== 列表 ====================
const loading = ref(false);
const rows = ref<OcrAliasItem[]>([]);
const filters = reactive<{ shopId: string | null; keyword: string }>({ shopId: null, keyword: '' });
const pagination = reactive({ page: 1, pageSize: 20, itemCount: 0 });

async function loadData() {
  loading.value = true;
  try {
    const { data: res, error } = await fetchOcrAliasPage({
      shopId: filters.shopId || undefined,
      keyword: filters.keyword.trim() || undefined,
      current: pagination.page,
      size: pagination.pageSize
    });
    if (!error && res) {
      rows.value = res.records;
      pagination.itemCount = res.total;
    }
  } finally {
    loading.value = false;
  }
}

function handleSearch() {
  pagination.page = 1;
  loadData();
}

function handlePageChange(p: number) {
  pagination.page = p;
  loadData();
}

// ==================== 部位选项（按门店加载） ====================
const categoryOptions = ref<SelectOption[]>([]);
async function loadCategories(shopId: string) {
  categoryOptions.value = [];
  if (!shopId) return;
  const { data: res, error } = await fetchShopCategoriesWithStandard(shopId);
  if (!error && res) {
    // 接口实际返回 { categoryId, category: { name }, coefficient, alias }（与 H5 同源）
    const list = res as unknown as Array<{
      categoryId: string;
      category?: { name?: string };
      alias?: string | null;
      coefficient?: string | number;
    }>;
    categoryOptions.value = list.map(c => {
      const name = c.category?.name || c.alias || c.categoryId;
      const coef = c.coefficient;
      return {
        value: c.categoryId,
        label: coef !== undefined && coef !== null ? `${name} (${Number(coef).toFixed(1)}幅)` : name
      };
    });
  }
}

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
const fieldCfgLoading = ref(false);
const fieldCfgSaving = ref(false);

async function loadFieldConfig() {
  if (!fieldCfg.shopId) return;
  fieldCfgLoading.value = true;
  try {
    const { data: res, error } = await fetchFieldConfig(fieldCfg.shopId);
    if (!error && res) {
      fieldCfg.carModelSource = res.carModelSource;
      fieldCfg.brandSource = res.brandSource;
      fieldCfg.fixedBrand = res.fixedBrand || '';
    }
  } finally {
    fieldCfgLoading.value = false;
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
    width: 140,
    render: row => (
      <NSpace size="small">
        <NButton size="small" onClick={() => openStyleEdit(row)}>
          编辑
        </NButton>
        <NPopconfirm onPositiveClick={() => handleDeleteStyle(row)}>
          {{
            trigger: () => (
              <NButton size="small" type="error" ghost>
                删除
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

// ==================== 新增 / 编辑 ====================
const showModal = ref(false);
const submitting = ref(false);
const editingId = ref<string | null>(null);
const formModel = reactive<{ shopId: string | null; rawText: string; categoryId: string | null }>({
  shopId: null,
  rawText: '',
  categoryId: null
});

function openCreate() {
  editingId.value = null;
  formModel.shopId = filters.shopId || null;
  formModel.rawText = '';
  formModel.categoryId = null;
  categoryOptions.value = [];
  if (formModel.shopId) loadCategories(formModel.shopId);
  showModal.value = true;
}

function openEdit(row: OcrAliasItem) {
  editingId.value = row.id;
  formModel.shopId = row.shopId;
  formModel.rawText = row.rawText;
  formModel.categoryId = row.categoryId;
  loadCategories(row.shopId);
  showModal.value = true;
}

async function submitForm() {
  if (!formModel.shopId) {
    message.warning('请选择门店');
    return;
  }
  if (!formModel.rawText.trim()) {
    message.warning('请填写门店称呼（图上原文）');
    return;
  }
  if (!formModel.categoryId) {
    message.warning('请选择系统部位');
    return;
  }
  submitting.value = true;
  try {
    const { error } = editingId.value
      ? await updateOcrAlias(editingId.value, {
          rawText: formModel.rawText.trim(),
          categoryId: formModel.categoryId
        })
      : await upsertOcrAlias({
          shopId: formModel.shopId,
          rawText: formModel.rawText.trim(),
          categoryId: formModel.categoryId
        });
    if (!error) {
      message.success(editingId.value ? '已更新' : '已保存，该店下次识别直接生效');
      showModal.value = false;
      loadData();
    }
  } finally {
    submitting.value = false;
  }
}

async function handleDelete(row: OcrAliasItem) {
  const { error } = await deleteOcrAlias(row.id);
  if (!error) {
    message.success('已删除');
    loadData();
  }
}

function handleShopFilterChange(shopId: string | null) {
  filters.shopId = shopId;
  handleSearch();
}

// ==================== 表格 ====================
const columns: DataTableColumns<OcrAliasItem> = [
  { title: '门店', key: 'shopName', width: 150, ellipsis: { tooltip: true } },
  {
    title: '门店称呼（图上原文）',
    key: 'rawText',
    minWidth: 140,
    render: row => <span style="font-weight: 600">{row.rawText}</span>
  },
  {
    title: '系统部位',
    key: 'categoryName',
    minWidth: 120,
    render: row => (
      <NTag type="info" size="small" bordered={false}>
        {row.categoryName}
      </NTag>
    )
  },
  {
    title: '命中 / 确认',
    key: 'hitCount',
    width: 100,
    render: row => (
      <span>
        {row.hitCount} / {row.confirmCount}
      </span>
    )
  },
  {
    title: '更新时间',
    key: 'updatedAt',
    width: 160,
    render: row => new Date(row.updatedAt).toLocaleString('zh-CN', { hour12: false })
  },
  {
    title: '操作',
    key: 'actions',
    width: 140,
    render: row => (
      <NSpace size="small">
        <NButton size="small" onClick={() => openEdit(row)}>
          编辑
        </NButton>
        <NPopconfirm onPositiveClick={() => handleDelete(row)}>
          {{
            trigger: () => (
              <NButton size="small" type="error" ghost>
                删除
              </NButton>
            ),
            default: () => `删除后「${row.rawText}」在该店恢复默认匹配，确定删除？`
          }}
        </NPopconfirm>
      </NSpace>
    )
  }
];

onMounted(() => {
  ensureShops();
  loadData();
  loadStyleRules();
});
</script>

<template>
  <div class="flex-col gap-16px">
    <NCard :bordered="false" class="card-wrapper">
      <NSpace vertical size="small">
        <span>
          各店对同一部位的称呼不同（如讯锐的「龙门架」即系统里的「大梁」）。在这里把「门店称呼 → 系统部位」登记好后，
          该店 OCR 识别、图片池匹配都会直接按此命中；工单逐项确认时的人工选部位也会自动记到这里。
        </span>
        <NSpace align="center">
          <NSelect
            v-model:value="filters.shopId"
            :options="shopOptions"
            placeholder="全部门店"
            clearable
            style="width: 180px"
            @update:value="handleShopFilterChange"
          />
          <NInput
            v-model:value="filters.keyword"
            placeholder="搜索门店称呼"
            clearable
            style="width: 200px"
            @keyup.enter="handleSearch"
          />
          <NButton type="primary" @click="handleSearch">查询</NButton>
          <NButton type="primary" ghost @click="openCreate">新增映射</NButton>
        </NSpace>
      </NSpace>
    </NCard>

    <NCard :bordered="false" class="card-wrapper">
      <NDataTable
        :columns="columns"
        :data="rows"
        :loading="loading"
        :pagination="{
          page: pagination.page,
          pageSize: pagination.pageSize,
          itemCount: pagination.itemCount,
          showSizePicker: false,
          onChange: handlePageChange
        }"
        :row-key="(row: OcrAliasItem) => row.id"
        :scroll-x="820"
      />
    </NCard>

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

    <NModal v-model:show="showModal" preset="card" :title="editingId ? '编辑映射' : '新增映射'" style="width: 460px">
      <NForm label-placement="left" label-width="110">
        <NFormItem label="门店" required>
          <NSelect
            v-model:value="formModel.shopId"
            :options="shopOptions"
            placeholder="请选择门店"
            :disabled="!!editingId"
            @update:value="(v: string | null) => { formModel.categoryId = null; if (v) loadCategories(v); }"
          />
        </NFormItem>
        <NFormItem label="门店称呼" required>
          <NInput v-model:value="formModel.rawText" placeholder="如：龙门架 / 后内杠 / 尾门" :maxlength="100" />
        </NFormItem>
        <NFormItem label="系统部位" required>
          <NSelect
            v-model:value="formModel.categoryId"
            :options="categoryOptions"
            :loading="false"
            filterable
            placeholder="请先选门店，再选择对应部位"
          />
        </NFormItem>
      </NForm>
      <NSpace justify="end">
        <NButton @click="showModal = false">取消</NButton>
        <NButton type="primary" :loading="submitting" @click="submitForm">保存</NButton>
      </NSpace>
    </NModal>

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
