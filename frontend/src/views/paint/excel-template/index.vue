<script setup lang="tsx">
import { computed, ref } from 'vue';
import { NButton, NDataTable, NInput, NPopconfirm, NTag } from 'naive-ui';
import { deleteExcelTemplate, fetchExcelTemplateList } from '@/service/api';
import type { PaintExcelTemplate } from '@/service/api';
import { buttonIcon } from '@/utils/icon-slot';
import { canManageShop } from '@/utils/permission';
import EmptyState from '@/components/common/EmptyState.vue';
import DataTableCard from '@/components/paint/DataTableCard.vue';
import FilterBar from '@/components/paint/FilterBar.vue';
import PageHeader from '@/components/paint/PageHeader.vue';
import TagMark from '@/components/paint/TagMark.vue';
import TemplateOperateDrawer from './modules/template-operate-drawer.vue';

const loading = ref(false);
const data = ref<PaintExcelTemplate[]>([]);
const keyword = ref('');

async function getData() {
  loading.value = true;
  try {
    const { data: resData, error } = await fetchExcelTemplateList();
    if (!error && resData) {
      data.value = resData as unknown as PaintExcelTemplate[];
    }
  } finally {
    loading.value = false;
  }
}
getData();

const filteredData = computed(() => {
  const kw = keyword.value.trim().toLowerCase();
  if (!kw) return data.value;
  return data.value.filter(t => `${t.name || ''} ${t.description || ''}`.toLowerCase().includes(kw));
});

const drawerVisible = ref(false);
const operateType = ref<NaiveUI.TableOperateType>('add');
const editingData = ref<PaintExcelTemplate | null>(null);

function handleAdd() {
  operateType.value = 'add';
  editingData.value = null;
  drawerVisible.value = true;
}

function handleEdit(row: PaintExcelTemplate) {
  operateType.value = 'edit';
  editingData.value = row;
  drawerVisible.value = true;
}

async function handleDelete(id: string) {
  const { error } = await deleteExcelTemplate(id);
  if (error) return;
  window.$message?.success('删除成功');
  await getData();
}

const columns = [
  {
    key: 'name',
    title: '模板名称',
    minWidth: 200,
    render: (row: PaintExcelTemplate) => (
      <div class="et-cell">
        <span class="et-cell__main">{row.name}</span>
        <span class="et-cell__sub">{row.description || '—'}</span>
      </div>
    )
  },
  {
    key: 'columns',
    title: '列配置',
    width: 150,
    render: (row: PaintExcelTemplate) => {
      const total = row.columnCount ?? row.config?.columns?.length ?? 0;
      const items = row.itemColumnCount ?? row.config?.columns?.filter(c => c.key === 'item').length ?? 0;
      return (
        <div class="et-cell">
          <span class="et-cell__main">{total} 列</span>
          <span class="et-cell__sub">部位列 {items} 个</span>
        </div>
      );
    }
  },
  {
    key: 'layout',
    title: '版式',
    width: 170,
    render: (row: PaintExcelTemplate) => {
      const layout = row.config?.layout || {};
      const tags: string[] = [];
      if (layout.headerRows === 2) tags.push('含系数行');
      if (layout.titleTemplate) tags.push('有标题');
      if (layout.totalRow) tags.push('有合计');
      if (layout.remarkUnmatched) tags.push('未匹配备注');
      return tags.length ? tags.join(' · ') : '—';
    }
  },
  {
    key: 'shops',
    title: '绑定门店',
    minWidth: 200,
    render: (row: PaintExcelTemplate) => {
      const shops = row.shops || [];
      if (shops.length === 0) return <TagMark label="未绑定门店" tone="orange" />;
      const names = shops.map(s => s.name);
      const text = names.length > 3 ? `${names.slice(0, 3).join('、')} 等 ${names.length} 家` : names.join('、');
      return (
        <div class="et-cell">
          <NTag type="success" size="small" bordered={false}>
            {shops.length} 家门店
          </NTag>
          <span class="et-cell__sub" title={names.join('、')}>
            {text}
          </span>
        </div>
      );
    }
  },
  {
    key: 'isActive',
    title: '状态',
    width: 84,
    align: 'center' as const,
    render: (row: PaintExcelTemplate) =>
      row.isActive ? (
        <NTag type="success" size="small">
          启用
        </NTag>
      ) : (
        <NTag type="error" size="small">
          停用
        </NTag>
      )
  },
  {
    key: 'operate',
    title: '操作',
    align: 'right' as const,
    width: 180,
    fixed: 'right' as const,
    render: (row: PaintExcelTemplate) => (
      <div class="et-actions">
        {canManageShop() && (
          <NButton type="primary" ghost size="small" onClick={() => handleEdit(row)}>
            {{
              icon: buttonIcon('mdi:pencil'),
              default: () => '编辑'
            }}
          </NButton>
        )}
        {canManageShop() && (
          <NPopconfirm onPositiveClick={() => handleDelete(row.id)}>
            {{
              default: () => '确认删除此模板？已绑定门店将自动解绑。',
              trigger: () => (
                <NButton type="error" ghost size="small">
                  {{
                    icon: buttonIcon('mdi:trash-can'),
                    default: () => '删除'
                  }}
                </NButton>
              )
            }}
          </NPopconfirm>
        )}
      </div>
    )
  }
];
</script>

<template>
  <div class="pg-page">
    <PageHeader icon="mdi:file-table-outline" title="Excel 模板">
      <template #sub>
        统一管理各门店导出/导入所用的 Excel
        台账模板：可上传门店现用样表自动识别，也可手动配置列与版式；每个门店设置一个默认模板，系数行自动取门店绑定的标准模板
      </template>
      <template #actions>
        <NButton :loading="loading" @click="getData">
          <template #icon><SvgIcon icon="mdi:refresh" /></template>
          刷新
        </NButton>
        <NButton v-if="canManageShop()" type="primary" @click="handleAdd">
          <template #icon><SvgIcon icon="mdi:plus" /></template>
          新增模板
        </NButton>
      </template>
    </PageHeader>

    <FilterBar>
      <NInput v-model:value="keyword" placeholder="搜索模板名称 / 描述" clearable class="et-search">
        <template #prefix><SvgIcon icon="mdi:magnify" class="text-16px" /></template>
      </NInput>
      <template #summary>
        共
        <b class="et-strong">{{ filteredData.length }}</b>
        个模板
      </template>
    </FilterBar>

    <DataTableCard>
      <NDataTable
        :columns="columns"
        :data="filteredData"
        :loading="loading"
        :bordered="false"
        :single-line="false"
        :pagination="false"
        :row-key="(row: PaintExcelTemplate) => row.id"
        :scroll-x="1080"
      >
        <template #empty>
          <EmptyState
            title="暂无 Excel 模板"
            description="新增模板并上传样表识别，或直接手动配置列与版式后绑定到门店"
            icon="mdi:file-table-outline"
          />
        </template>
      </NDataTable>
    </DataTableCard>

    <TemplateOperateDrawer
      v-model:visible="drawerVisible"
      :operate-type="operateType"
      :row-data="editingData"
      @submitted="getData"
    />
  </div>
</template>

<style scoped>
.pg-page {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 500px;
}

.et-search {
  width: 260px;
}

.et-strong {
  color: var(--w-ink);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.et-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.et-cell__main {
  color: var(--w-ink);
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.et-cell__sub {
  color: var(--w-ink3);
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.et-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
