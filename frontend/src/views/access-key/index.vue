<script setup lang="tsx">
import { NButton, NSelect } from 'naive-ui';
import { enableStatusOptions, enableStatusRecord } from '@/constants/business';
import { deleteAccessKey, fetchGetAccessKeyList } from '@/service/api';
import { useTable, useTableOperate } from '@/hooks/common/table';
import { buttonIcon } from '@/utils/icon-slot';
import { translateOptions } from '@/utils/common';
import { $t } from '@/locales';
import EmptyState from '@/components/common/EmptyState.vue';
import DataTableCard from '@/components/paint/DataTableCard.vue';
import FilterBar from '@/components/paint/FilterBar.vue';
import PageHeader from '@/components/paint/PageHeader.vue';
import RowActions from '@/components/paint/RowActions.vue';
import StatusPill from '@/components/paint/StatusPill.vue';
import AccessKeyOperateDrawer from './modules/access-key-operate-drawer.vue';

const { columns, data, getData, getDataByPage, loading, mobilePagination, searchParams, resetSearchParams } = useTable({
  apiFn: fetchGetAccessKeyList,
  showTotal: true,
  apiParams: {
    current: 1,
    size: 10,
    status: null
  },
  columns: () => [
    {
      key: 'domain',
      title: '域名',
      minWidth: 160,
      render: (row: any) => <span class="ak-strong">{row.domain}</span>
    },
    {
      key: 'AccessKeyID',
      title: 'AccessKey ID',
      minWidth: 220,
      render: (row: any) => <span class="ak-mono">{row.AccessKeyID}</span>
    },
    {
      key: 'description',
      title: '描述',
      minWidth: 200,
      ellipsis: { tooltip: true },
      render: (row: any) => <span class="ak-muted">{row.description || '—'}</span>
    },
    {
      key: 'status',
      title: '状态',
      width: 100,
      align: 'center' as const,
      render: (row: any) => {
        if (row.status === null) return null;
        return (
          <StatusPill
            label={$t(enableStatusRecord[row.status as Api.Common.EnableStatus])}
            tone={row.status === 'ENABLED' ? 'green' : 'gray'}
          />
        );
      }
    },
    {
      key: 'operate',
      title: '操作',
      align: 'right' as const,
      width: 150,
      fixed: 'right' as const,
      render: (row: any) => (
        <div class="ak-actions">
          <NButton size="small" quaternary class="cc-link-btn" onClick={() => edit(row.id)}>
            {{
              icon: buttonIcon('mdi:pencil'),
              default: () => $t('common.edit')
            }}
          </NButton>
          <RowActions items={[{ key: 'delete', label: '删除密钥', danger: true }]} onSelect={() => handleDelete(row)} />
        </div>
      )
    }
  ]
});

const { drawerVisible, operateType, editingData, handleAdd, handleEdit, onDeleted } = useTableOperate(data, getData);

function edit(id: string) {
  handleEdit(id);
}

async function handleDelete(row: any) {
  window.$dialog?.warning({
    title: '删除访问密钥',
    content: `确认删除域名「${row.domain}」的密钥？删除后使用该密钥的开放接口调用将立即失败。`,
    positiveText: '删除',
    negativeText: '取消',
    onPositiveClick: async () => {
      const { error } = await deleteAccessKey(row.id);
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
</script>

<template>
  <div class="ak-page">
    <PageHeader icon="mdi:key" title="访问密钥">
      <template #sub>
        共
        <b>{{ mobilePagination.itemCount }}</b>
        个密钥 · 用于开放接口鉴权，密钥泄露后请立即删除并重新生成
      </template>
      <template #actions>
        <NButton :loading="loading" @click="getData">
          <template #icon><SvgIcon icon="mdi:refresh" /></template>
          刷新
        </NButton>
        <NButton type="primary" @click="handleAdd">
          <template #icon><SvgIcon icon="mdi:plus" /></template>
          新增密钥
        </NButton>
      </template>
    </PageHeader>

    <FilterBar>
      <NSelect
        v-model:value="searchParams.status"
        :options="translateOptions(enableStatusOptions)"
        placeholder="状态"
        clearable
        class="ak-select"
        @update:value="getDataByPage()"
      />
      <NButton type="primary" class="cc-btn-soft" @click="getDataByPage()">
        <template #icon><SvgIcon icon="mdi:magnify" /></template>
        查询
      </NButton>
      <NButton quaternary class="ak-reset" @click="onReset">
        <template #icon><SvgIcon icon="mdi:restore" /></template>
        重置
      </NButton>
      <template #summary>
        共
        <b>{{ mobilePagination.itemCount }}</b>
        个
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
        :scroll-x="880"
        class="ak-table"
      >
        <template #empty>
          <EmptyState
            title="暂无访问密钥"
            description="点击右上角「新增密钥」为开放接口创建第一个访问密钥"
            icon="mdi:key-outline"
          />
        </template>
      </NDataTable>
    </DataTableCard>

    <AccessKeyOperateDrawer
      v-model:visible="drawerVisible"
      :operate-type="operateType"
      :row-data="editingData"
      @submitted="getDataByPage"
    />
  </div>
</template>

<style scoped>
.ak-page {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 500px;
}

.ak-select {
  width: 140px;
}

.ak-reset {
  color: var(--w-ink3);
}

.ak-table :deep(.ak-strong) {
  color: var(--w-ink);
  font-weight: 600;
}

.ak-table :deep(.ak-mono) {
  color: var(--w-ink2);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12.5px;
}

.ak-table :deep(.ak-muted) {
  color: var(--w-ink3);
}

.ak-table :deep(.ak-actions) {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 2px;
}
</style>
