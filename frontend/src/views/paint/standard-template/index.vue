<script setup lang="tsx">
import { ref } from 'vue';
import { NButton, NPopconfirm, NTag } from 'naive-ui';
import { deleteStandardTemplate, fetchStandardTemplateById, fetchStandardTemplateList } from '@/service/api';
import { buttonIcon } from '@/utils/icon-slot';
import EmptyState from '@/components/common/EmptyState.vue';
import DataTableCard from '@/components/paint/DataTableCard.vue';
import PageHeader from '@/components/paint/PageHeader.vue';
import TemplateOperateDrawer from './modules/template-operate-drawer.vue';

const loading = ref(false);
const data = ref<any[]>([]);

async function getData() {
  loading.value = true;
  try {
    const { data: resData, error } = await fetchStandardTemplateList();
    if (!error && resData) {
      data.value = resData;
    }
  } finally {
    loading.value = false;
  }
}
getData();

const drawerVisible = ref(false);
const operateType = ref<NaiveUI.TableOperateType>('add');
const editingData = ref<any>(null);

function handleAdd() {
  operateType.value = 'add';
  editingData.value = null;
  drawerVisible.value = true;
}

async function handleEdit(row: any) {
  operateType.value = 'edit';
  // 列表数据不含 items，需要请求详情
  const { data: detail, error } = await fetchStandardTemplateById(row.id);
  editingData.value = error ? row : detail;
  drawerVisible.value = true;
}

async function handleDelete(id: string) {
  const { error } = await deleteStandardTemplate(id);
  if (error) return;
  window.$message?.success('删除成功');
  await getData();
}

const columns = [
  {
    key: 'name',
    title: '标准名称',
    minWidth: 180
  },
  {
    key: 'version',
    title: '版本号',
    width: 100,
    align: 'center' as const,
    render: (row: any) => row.version || '-'
  },
  {
    key: 'description',
    title: '描述',
    minWidth: 200,
    ellipsis: { tooltip: true },
    render: (row: any) => row.description || '-'
  },
  {
    key: 'itemCount',
    title: '项目数',
    width: 90,
    align: 'center' as const,
    render: (row: any) => row._count?.items ?? row.items?.length ?? 0
  },
  {
    key: 'syncMode',
    title: '维护方式',
    width: 120,
    align: 'center' as const,
    render: (row: any) =>
      row.lockedByPriceRule ? (
        <span title={`挂钩门店：${(row.priceRuleShopNames || []).join('、')}（请到门店管理-元价设置修改）`}>
          <NTag type="warning" size="small">元价同步锁定</NTag>
        </span>
      ) : (
        <NTag size="small">手工维护</NTag>
      )
  },
  {
    key: 'shopCount',
    title: '关联门店',
    width: 100,
    align: 'center' as const,
    render: (row: any) => {
      const count = row._count?.shops ?? 0;
      return count > 0 ? (
        <NTag type="success" size="small">
          {count} 家门店
        </NTag>
      ) : (
        <NTag size="small">未关联</NTag>
      );
    }
  },
  {
    key: 'isActive',
    title: '状态',
    width: 80,
    align: 'center' as const,
    render: (row: any) =>
      row.isActive ? (
        <NTag type="success" size="small">
          启用
        </NTag>
      ) : (
        <NTag type="error" size="small">
          禁用
        </NTag>
      )
  },
  {
    key: 'operate',
    title: '操作',
    align: 'center' as const,
    width: 150,
    render: (row: any) => (
      <div class="flex-center gap-8px">
        <NButton type="primary" ghost size="small" onClick={() => handleEdit(row)}>
          {{
            icon: buttonIcon(row.lockedByPriceRule ? 'mdi:eye' : 'mdi:pencil'),
            default: () => (row.lockedByPriceRule ? '查看' : '编辑')
          }}
        </NButton>
        {!row.lockedByPriceRule && (
          <NPopconfirm onPositiveClick={() => handleDelete(row.id)}>
            {{
              default: () => '确认删除此标准模板？',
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
    <PageHeader icon="mdi:clipboard-text" title="标准模板">
      <template #sub>
        标准模板是独立管理的幅数标准实体，可命名、带版本号；每个项目可设置系数、新件加幅与特殊车漆倍数，应用到门店后覆盖该店原有幅数标准
      </template>
      <template #actions>
        <NButton :loading="loading" @click="getData">
          <template #icon><SvgIcon icon="mdi:refresh" /></template>
          刷新
        </NButton>
        <NButton type="primary" @click="handleAdd">
          <template #icon><SvgIcon icon="mdi:plus" /></template>
          新增标准模板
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
        :scroll-x="1020"
      >
        <template #empty>
          <EmptyState
            title="暂无标准模板"
            description="新建标准模板并配置部位系数后，可关联到门店使用"
            icon="mdi:file-document-outline"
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
</style>
