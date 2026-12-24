<script setup lang="tsx">
import { ref } from 'vue';
import { NButton, NPopconfirm, NTag } from 'naive-ui';
import { deletePaintCategory, fetchPaintCategoryList } from '@/service/api';
import { buttonIcon } from '@/utils/icon-slot';
import EmptyState from '@/components/common/EmptyState.vue';
import DataTableCard from '@/components/paint/DataTableCard.vue';
import PageHeader from '@/components/paint/PageHeader.vue';
import CategoryOperateDrawer from './modules/category-operate-drawer.vue';

const loading = ref(false);
const data = ref<any[]>([]);

async function getData() {
  loading.value = true;
  try {
    const { data: resData, error } = await fetchPaintCategoryList();
    if (!error && resData) {
      data.value = (resData as any[]).sort((a: any, b: any) => a.sortOrder - b.sortOrder);
    }
  } finally {
    loading.value = false;
  }
}
getData();

const drawerVisible = ref(false);
const operateType = ref<'add' | 'edit'>('add');
const editingData = ref<any>(null);

function handleAdd() {
  operateType.value = 'add';
  editingData.value = null;
  drawerVisible.value = true;
}

function handleEdit(row: any) {
  operateType.value = 'edit';
  editingData.value = { ...row };
  drawerVisible.value = true;
}

async function handleDelete(id: string) {
  const { error } = await deletePaintCategory(id);
  if (error) return;
  window.$message?.success('删除成功');
  await getData();
}

const columns = [
  {
    key: 'name',
    title: '部位名称',
    minWidth: 160
  },
  {
    key: 'code',
    title: '编码',
    width: 140,
    align: 'center' as const,
    ellipsis: { tooltip: true },
    render: (row: any) => <span class="pg-code">{row.code}</span>
  },
  {
    key: 'sortOrder',
    title: '排序',
    width: 80,
    align: 'center' as const
  },
  {
    key: 'isSpecial',
    title: '类型',
    width: 80,
    align: 'center' as const,
    render: (row: any) =>
      row.isSpecial ? (
        <NTag type="warning" size="small">
          特殊
        </NTag>
      ) : (
        <NTag type="info" size="small">
          普通
        </NTag>
      )
  },
  {
    key: 'operate',
    title: '操作',
    align: 'center' as const,
    width: 160,
    render: (row: any) => (
      <div class="flex-center gap-8px">
        <NButton type="primary" ghost size="small" onClick={() => handleEdit(row)}>
          {{
            icon: buttonIcon('mdi:pencil'),
            default: () => '编辑'
          }}
        </NButton>
        <NPopconfirm onPositiveClick={() => handleDelete(row.id)}>
          {{
            default: () => '确认删除此部位？如果被模板或工单引用则无法删除。',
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
      </div>
    )
  }
];
</script>

<template>
  <div class="pg-page">
    <PageHeader icon="mdi:shape" title="部位管理">
      <template #sub>
        管理喷漆部位的基础数据（前杠、后杠、机盖等）；标准模板中可多选组合，相同系数的部位会自动合并显示
      </template>
      <template #actions>
        <NButton :loading="loading" @click="getData">
          <template #icon><SvgIcon icon="mdi:refresh" /></template>
          刷新
        </NButton>
        <NButton type="primary" @click="handleAdd">
          <template #icon><SvgIcon icon="mdi:plus" /></template>
          新增部位
        </NButton>
      </template>
    </PageHeader>

    <DataTableCard>
      <NDataTable
        :columns="columns"
        :data="data"
        :loading="loading"
        :bordered="false"
        :single-line="false"
        :pagination="false"
        :row-key="(row: any) => row.id"
        :scroll-x="760"
      >
        <template #empty>
          <EmptyState
            title="暂无部位数据"
            description="新增喷漆部位后，可在标准模板中组合使用"
            icon="mdi:format-list-bulleted"
          />
        </template>
      </NDataTable>
    </DataTableCard>

    <CategoryOperateDrawer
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

.pg-code {
  display: block;
  overflow: hidden;
  color: var(--w-ink2);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  white-space: nowrap;
  text-overflow: ellipsis;
}
</style>
