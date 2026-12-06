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
  deleteOcrAlias,
  fetchOcrAliasPage,
  fetchShopCategoriesWithStandard,
  updateOcrAlias,
  upsertOcrAlias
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
  </div>
</template>

<style scoped></style>
