<script setup lang="tsx">
import { computed, ref } from 'vue';
import { NButton, NInput, NSelect } from 'naive-ui';
import { useBoolean } from '@sa/hooks';
import { enableStatusOptions, enableStatusRecord } from '@/constants/business';
import { deleteRole, fetchGetRoleList } from '@/service/api';
import { useTable, useTableOperate } from '@/hooks/common/table';
import { buttonIcon } from '@/utils/icon-slot';
import { translateOptions } from '@/utils/common';
import { canAssignRoutes } from '@/utils/permission';
import { $t } from '@/locales';
import EmptyState from '@/components/common/EmptyState.vue';
import DataTableCard from '@/components/paint/DataTableCard.vue';
import FilterBar from '@/components/paint/FilterBar.vue';
import PageHeader from '@/components/paint/PageHeader.vue';
import RowActions from '@/components/paint/RowActions.vue';
import StatusPill from '@/components/paint/StatusPill.vue';
import RoleOperateDrawer from './modules/role-operate-drawer.vue';
import RolePermissionModal from './modules/role-permission-modal.vue';

const { bool: permissionVisible, setTrue: openPermissionModal } = useBoolean();
// 角色权限配置保存走 /authorization/assign-routes，需 authorization:assign-routes
const allowAssignRoutes = computed(() => canAssignRoutes());

const { columns, data, loading, getData, getDataByPage, mobilePagination, searchParams, resetSearchParams } = useTable({
  apiFn: fetchGetRoleList,
  apiParams: {
    current: 1,
    size: 10,
    status: null,
    name: null,
    code: null
  },
  columns: () => [
    {
      key: 'name',
      title: '角色名称',
      minWidth: 160,
      render: (row: any) => <span class="rl-strong">{row.name}</span>
    },
    {
      key: 'code',
      title: '角色编码',
      minWidth: 160,
      render: (row: any) => <span class="rl-mono">{row.code}</span>
    },
    {
      key: 'description',
      title: '描述',
      minWidth: 200,
      ellipsis: { tooltip: true },
      render: (row: any) => <span class="rl-muted">{row.description || '—'}</span>
    },
    {
      key: 'status',
      title: '状态',
      width: 90,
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
      width: 230,
      fixed: 'right' as const,
      render: (row: any) => (
        <div class="rl-actions">
          {allowAssignRoutes.value && (
            <NButton
              size="small"
              quaternary
              class="cc-link-btn"
              onClick={() => handleRoleAction(row.id, row.code, openPermissionModal)}
            >
              {{
                icon: buttonIcon('mdi:shield-account'),
                default: () => '权限配置'
              }}
            </NButton>
          )}
          <NButton size="small" quaternary class="cc-link-btn" onClick={() => edit(row.id)}>
            {{
              icon: buttonIcon('mdi:pencil'),
              default: () => $t('common.edit')
            }}
          </NButton>
          <RowActions items={[{ key: 'delete', label: '删除角色', danger: true }]} onSelect={() => handleDelete(row)} />
        </div>
      )
    }
  ]
});

const { drawerVisible, operateType, editingData, handleAdd, handleEdit, onDeleted } = useTableOperate(data, getData);

const roleId = ref<string>('-1');
const roleCode = ref<string>('-1');

async function handleDelete(row: any) {
  window.$dialog?.warning({
    title: '删除角色',
    content: `确认删除角色「${row.name}」？删除后已分配该角色的用户将失去对应权限。`,
    positiveText: '删除',
    negativeText: '取消',
    onPositiveClick: async () => {
      const { error } = await deleteRole(row.id);
      if (error) return;
      window.$message?.success('删除成功');
      await onDeleted();
    }
  });
}

function edit(id: string) {
  handleEdit(id);
}

function handleRoleAction(id: string, code: string, action: () => void): void {
  if (!allowAssignRoutes.value) {
    window.$message?.warning('无权限配置角色权限');
    return;
  }
  roleId.value = id;
  roleCode.value = code;
  action();
}

function onReset() {
  resetSearchParams();
  getData();
}
</script>

<template>
  <div class="rl-page">
    <PageHeader icon="mdi:shield-account" title="角色管理">
      <template #sub>
        共
        <b>{{ mobilePagination.itemCount }}</b>
        个角色 · 角色决定菜单与接口权限，权限调整后相关用户需重新登录生效
      </template>
      <template #actions>
        <NButton :loading="loading" @click="getData">
          <template #icon><SvgIcon icon="mdi:refresh" /></template>
          刷新
        </NButton>
        <NButton type="primary" @click="handleAdd">
          <template #icon><SvgIcon icon="mdi:plus" /></template>
          新增角色
        </NButton>
      </template>
    </PageHeader>

    <FilterBar>
      <NInput
        v-model:value="searchParams.name"
        placeholder="角色名称"
        clearable
        class="rl-input"
        @clear="getData"
        @keyup.enter="getDataByPage()"
      />
      <NInput
        v-model:value="searchParams.code"
        placeholder="角色编码"
        clearable
        class="rl-input"
        @clear="getData"
        @keyup.enter="getDataByPage()"
      />
      <NSelect
        v-model:value="searchParams.status"
        :options="translateOptions(enableStatusOptions)"
        placeholder="状态"
        clearable
        class="rl-select"
        @update:value="getDataByPage()"
      />
      <NButton type="primary" class="cc-btn-soft" @click="getDataByPage()">
        <template #icon><SvgIcon icon="mdi:magnify" /></template>
        查询
      </NButton>
      <NButton quaternary class="rl-reset" @click="onReset">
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
        :scroll-x="900"
        class="rl-table"
      >
        <template #empty>
          <EmptyState
            title="暂无角色"
            description="调整筛选条件或清空关键词后重试；也可以点击右上角「新增角色」创建第一个角色"
            icon="mdi:shield-account-outline"
          />
        </template>
      </NDataTable>
    </DataTableCard>

    <RoleOperateDrawer
      v-model:visible="drawerVisible"
      :operate-type="operateType"
      :row-data="editingData"
      @submitted="getDataByPage"
    />
    <RolePermissionModal v-model:visible="permissionVisible" :role-id="roleId" :role-code="roleCode" />
  </div>
</template>

<style scoped>
.rl-page {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 500px;
}

.rl-input {
  width: 150px;
}

.rl-select {
  width: 120px;
}

.rl-reset {
  color: var(--w-ink3);
}

.rl-table :deep(.rl-strong) {
  color: var(--w-ink);
  font-weight: 600;
}

.rl-table :deep(.rl-mono) {
  color: var(--w-ink2);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12.5px;
}

.rl-table :deep(.rl-muted) {
  color: var(--w-ink3);
}

.rl-table :deep(.rl-actions) {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 2px;
}
</style>
