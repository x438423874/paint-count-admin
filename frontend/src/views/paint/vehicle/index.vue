<script setup lang="tsx">
import { computed, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { NButton, NInput } from 'naive-ui';
import { deletePaintVehicle, fetchPaintVehiclePage } from '@/service/api';
import { useTable, useTableOperate } from '@/hooks/common/table';
import { buttonIcon } from '@/utils/icon-slot';
import { canManageVehicle, canVehicleDelete, canVehicleUpdate } from '@/utils/permission';
import { formatPaintCount } from '@/utils/paint-count';
import EmptyState from '@/components/common/EmptyState.vue';
import DataTableCard from '@/components/paint/DataTableCard.vue';
import FilterBar from '@/components/paint/FilterBar.vue';
import PageHeader from '@/components/paint/PageHeader.vue';
import RowActions from '@/components/paint/RowActions.vue';
import VehicleOperateDrawer from './modules/vehicle-operate-drawer.vue';
import VehicleHistoryDrawer from './modules/vehicle-history-drawer.vue';

// 权限点异步加载完成后按钮显隐需立即刷新，统一使用 computed
const allowCreate = computed(() => canManageVehicle());
const allowUpdate = computed(() => canVehicleUpdate());
const allowDelete = computed(() => canVehicleDelete());
const route = useRoute();

const { columns, data, getData, getDataByPage, loading, mobilePagination, searchParams, resetSearchParams } = useTable({
  apiFn: fetchPaintVehiclePage,
  showTotal: true,
  apiParams: {
    current: 1,
    size: 10,
    plateNumber: undefined as string | undefined,
    customerName: undefined as string | undefined,
    phone: undefined as string | undefined,
    vin: undefined as string | undefined
  },
  columns: () => [
    {
      key: 'plateNumber',
      title: '车牌 / 车型',
      minWidth: 200,
      render: (row: any) => (
        <div class="vc-cell">
          <span class="vc-plate">{row.plateNumber}</span>
          <span class="vc-cell__sub">{[row.carModel, row.brand].filter(Boolean).join(' · ') || '—'}</span>
        </div>
      )
    },
    {
      key: 'customerName',
      title: '客户',
      minWidth: 150,
      render: (row: any) => (
        <div class="vc-cell">
          <span class="vc-cell__main">{row.customerName || '—'}</span>
          <span class="vc-cell__sub">{row.phone || '—'}</span>
        </div>
      )
    },
    {
      key: 'totalOrderCount',
      title: '累计工单',
      width: 100,
      align: 'right' as const,
      render: (row: any) => <span class="cc-num-right">{Number(row.totalOrderCount || 0)}</span>
    },
    {
      key: 'totalPaintCount',
      title: '累计幅数',
      width: 100,
      align: 'right' as const,
      render: (row: any) => <span class="cc-num-right">{formatPaintCount(row.totalPaintCount || 0)}</span>
    },
    {
      key: 'lastOrderAt',
      title: '最近进店',
      width: 130,
      render: (row: any) => (
        <div class="vc-cell">
          <span class="vc-cell__main">{row.lastOrderAt ? String(row.lastOrderAt).slice(0, 10) : '—'}</span>
          <span class="vc-cell__sub">{row.lastShopName || '—'}</span>
        </div>
      )
    },
    {
      key: 'operate',
      title: '操作',
      width: 180,
      align: 'right' as const,
      fixed: 'right' as const,
      render: (row: any) => (
        <div class="vc-actions">
          <NButton size="small" quaternary class="cc-link-btn" onClick={() => openHistory(row)}>
            {{
              icon: buttonIcon('mdi:history'),
              default: () => '历史'
            }}
          </NButton>
          {allowUpdate.value && (
            <NButton size="small" quaternary class="cc-link-btn" onClick={() => edit(row.id)}>
              {{
                icon: buttonIcon('mdi:pencil'),
                default: () => '编辑'
              }}
            </NButton>
          )}
          {allowDelete.value && (
            <RowActions
              items={[{ key: 'delete', label: '删除车辆', danger: true }]}
              onSelect={() => handleDelete(row)}
            />
          )}
        </div>
      )
    }
  ]
});

const { drawerVisible, operateType, editingData, handleAdd, handleEdit, onDeleted } = useTableOperate(
  data as any,
  getData
);

function edit(id: string) {
  if (!allowUpdate.value) {
    window.$message?.warning('无权限编辑车辆');
    return;
  }
  handleEdit(id);
}

function handleCreate() {
  if (!allowCreate.value) {
    window.$message?.warning('无权限新增车辆');
    return;
  }
  handleAdd();
}

// 历史工单抽屉
const historyVisible = ref(false);
const historyVehicle = ref<any>(null);

function openHistory(row: any) {
  historyVehicle.value = row;
  historyVisible.value = true;
}

async function handleDelete(row: any) {
  if (!allowDelete.value) {
    window.$message?.warning('无权限删除车辆');
    return;
  }
  window.$dialog?.warning({
    title: '删除车辆',
    content: `确认删除车辆「${row.plateNumber}」？删除车辆不会删除关联工单，仅解除关联。`,
    positiveText: '删除',
    negativeText: '取消',
    onPositiveClick: async () => {
      const { error } = await deletePaintVehicle(row.id);
      if (error) return;
      window.$message?.success('删除成功');
      await onDeleted();
    }
  });
}

function onReset() {
  resetSearchParams();
  getData();
}

// 支持 URL query 预填搜索条件（从工单列表页点击车牌号跳转时）
onMounted(() => {
  const queryPlate = route.query.plateNumber as string;
  if (queryPlate) {
    searchParams.plateNumber = queryPlate;
    getData();
  }
});
</script>

<template>
  <div class="vc-page">
    <PageHeader icon="mdi:car" title="车辆管理">
      <template #sub>
        共
        <b class="vc-strong">{{ mobilePagination.itemCount }}</b>
        台车辆 · 按车牌 / 客户 / 电话 / 车架号检索，进店记录由工单自动沉淀
      </template>
      <template #actions>
        <NButton :loading="loading" @click="getData">
          <template #icon><SvgIcon icon="mdi:refresh" /></template>
          刷新
        </NButton>
        <NButton v-if="allowCreate" type="primary" @click="handleCreate">
          <template #icon><SvgIcon icon="mdi:plus" /></template>
          新增车辆
        </NButton>
      </template>
    </PageHeader>

    <FilterBar>
      <NInput
        v-model:value="searchParams.plateNumber"
        placeholder="车牌号"
        clearable
        class="vc-input"
        @clear="getData"
        @keyup.enter="getData"
      />
      <NInput
        v-model:value="searchParams.customerName"
        placeholder="客户名称"
        clearable
        class="vc-input"
        @clear="getData"
        @keyup.enter="getData"
      />
      <NInput
        v-model:value="searchParams.phone"
        placeholder="联系电话"
        clearable
        class="vc-input"
        @clear="getData"
        @keyup.enter="getData"
      />
      <NInput
        v-model:value="searchParams.vin"
        placeholder="车架号 VIN"
        clearable
        class="vc-input"
        @clear="getData"
        @keyup.enter="getData"
      />
      <NButton type="primary" class="cc-btn-soft" @click="getData">
        <template #icon><SvgIcon icon="mdi:magnify" /></template>
        查询
      </NButton>
      <NButton quaternary class="vc-reset" @click="onReset">
        <template #icon><SvgIcon icon="mdi:restore" /></template>
        重置
      </NButton>
      <template #summary>
        共
        <b class="vc-strong">{{ mobilePagination.itemCount }}</b>
        台
      </template>
    </FilterBar>

    <DataTableCard>
      <NDataTable
        :columns="columns"
        :data="data"
        :loading="loading"
        :bordered="false"
        :single-line="false"
        remote
        :row-key="(row: any) => row.id"
        :pagination="mobilePagination"
        :scroll-x="1000"
        class="vc-table"
      >
        <template #empty>
          <EmptyState
            title="暂无车辆档案"
            description="新建工单时填写车牌会自动沉淀车辆档案，也可以点击右上角「新增车辆」手动添加"
            icon="mdi:car-outline"
          />
        </template>
      </NDataTable>
    </DataTableCard>

    <VehicleOperateDrawer
      v-model:visible="drawerVisible"
      :operate-type="operateType"
      :row-data="editingData"
      @submitted="getDataByPage"
    />

    <VehicleHistoryDrawer v-model:visible="historyVisible" :vehicle="historyVehicle" />
  </div>
</template>

<style scoped>
.vc-page {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 500px;
}

.vc-strong {
  color: var(--w-ink);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.vc-input {
  width: 150px;
}

.vc-reset {
  color: var(--w-ink3);
}

.vc-table :deep(.vc-cell) {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.vc-table :deep(.vc-plate) {
  color: var(--w-ink);
  font-size: 14px;
  font-weight: 800;
  letter-spacing: 0.2px;
}

.vc-table :deep(.vc-cell__main) {
  overflow: hidden;
  color: var(--w-ink);
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.vc-table :deep(.vc-cell__sub) {
  overflow: hidden;
  color: var(--w-ink4);
  font-size: 11.5px;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.vc-table :deep(.vc-actions) {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 2px;
}
</style>
