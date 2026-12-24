<script setup lang="tsx">
import { computed, ref } from 'vue';
import { NAvatar, NButton, NInput, NSelect, NTooltip } from 'naive-ui';
import { enableStatusOptions, enableStatusRecord } from '@/constants/business';
import { deleteUser, fetchGetUserList } from '@/service/api';
import { useTable, useTableOperate } from '@/hooks/common/table';
import { buttonIcon } from '@/utils/icon-slot';
import { translateOptions } from '@/utils/common';
import { canAssignUsers, isSuperAdmin as checkIsSuperAdmin } from '@/utils/permission';
import { $t } from '@/locales';
import EmptyState from '@/components/common/EmptyState.vue';
import DataTableCard from '@/components/paint/DataTableCard.vue';
import FilterBar from '@/components/paint/FilterBar.vue';
import PageHeader from '@/components/paint/PageHeader.vue';
import RowActions from '@/components/paint/RowActions.vue';
import StatusPill from '@/components/paint/StatusPill.vue';
import TagMark from '@/components/paint/TagMark.vue';
import UserOperateDrawer from './modules/user-operate-drawer.vue';
import UserShopBindDrawer from './modules/user-shop-bind-drawer.vue';
import UserRoleAssignDrawer from './modules/user-role-assign-drawer.vue';

// 权限点异步加载完成后需立即刷新：computed 保证响应式
const isSuperAdmin = computed(() => checkIsSuperAdmin());
// 分配角色：后端 authorization/assign-user-roles、user-roles 需 authorization:assign-users
const allowAssignRole = computed(() => canAssignUsers());
// 绑定门店：后端 paint/user-shop/user/:userId 系列仅超管可用
const allowBindShop = computed(() => isSuperAdmin.value);

/** 格式化在岗期时间显示（YYYY-MM-DD） */
function formatTenureDate(value: string | null) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(0, 10);
}

// 用户-门店绑定抽屉
const bindDrawerVisible = ref(false);
const bindUserId = ref<string | null>(null);

function handleBindShop(userId: string) {
  if (!allowBindShop.value) {
    window.$message?.warning('仅超级管理员可管理用户门店绑定');
    return;
  }
  bindUserId.value = userId;
  bindDrawerVisible.value = true;
}

// 用户-角色分配抽屉
const roleDrawerVisible = ref(false);
const roleUserId = ref<string | null>(null);
const roleUserName = ref('');

function handleAssignRole(userId: string, userName?: string) {
  if (!allowAssignRole.value) {
    window.$message?.warning('无权限分配角色');
    return;
  }
  roleUserId.value = userId;
  roleUserName.value = userName || '';
  roleDrawerVisible.value = true;
}

const { columns, data, getData, getDataByPage, loading, mobilePagination, searchParams, resetSearchParams } = useTable({
  apiFn: fetchGetUserList,
  showTotal: true,
  apiParams: {
    current: 1,
    size: 10,
    status: null,
    username: null,
    realName: null,
    phoneNumber: null,
    email: null
  },
  columns: () => [
    {
      key: 'username',
      title: '用户',
      minWidth: 190,
      render: (row: any) => (
        <div class="usr-cell">
          {row.avatar ? (
            <NAvatar size={30} round src={row.avatar} />
          ) : (
            <span class="usr-avatar-fallback">{(row.username || '?').slice(0, 1).toUpperCase()}</span>
          )}
          <div class="usr-cell__main">
            <span class="usr-strong">{row.username}</span>
            <span class="usr-cell__sub">{row.realName || '未填写姓名'}</span>
          </div>
        </div>
      )
    },
    {
      key: 'domain',
      title: '域',
      width: 90,
      render: (row: any) => <span class="usr-muted">{row.domain || '—'}</span>
    },
    {
      key: 'roles',
      title: '角色',
      minWidth: 140,
      render: (row: any) => {
        const roles: string[] = row.roles ?? [];
        if (!roles.length) return <span class="usr-muted">未分配</span>;
        return (
          <div class="usr-marks">
            {roles.map(role => (
              <TagMark label={role} tone="blue" />
            ))}
          </div>
        );
      }
    },
    {
      key: 'shops',
      title: '绑定门店',
      minWidth: 200,
      render: (row: any) => {
        const shops: any[] = row.shops ?? [];
        if (!shops.length) return <span class="usr-muted">未绑定</span>;
        const tip = shops
          .map((shop: any) => {
            const start = formatTenureDate(shop.startAt);
            const end = formatTenureDate(shop.endAt);
            return `${shop.shopName}：${start ?? ''} ~ ${end ?? $t('page.manage.user.onDuty')}`;
          })
          .join('\n');
        return (
          <NTooltip>
            {{
              trigger: () => (
                <span class="usr-shops" title={shops.map((s: any) => s.shopName).join(' · ')}>
                  {shops.map((shop: any, i: number) => (
                    <TagMark key={i} label={shop.shopName} tone={shop.endAt ? 'neutral' : 'green'} />
                  ))}
                </span>
              ),
              default: () => tip
            }}
          </NTooltip>
        );
      }
    },
    {
      key: 'phoneNumber',
      title: '手机号',
      width: 130,
      render: (row: any) => <span class="usr-num">{row.phoneNumber || '—'}</span>
    },
    {
      key: 'email',
      title: '邮箱',
      minWidth: 190,
      ellipsis: { tooltip: true },
      render: (row: any) => <span class="usr-muted">{row.email || '—'}</span>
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
      width: 150,
      fixed: 'right' as const,
      render: (row: any) => (
        <div class="usr-actions">
          <NButton size="small" quaternary class="cc-link-btn" onClick={() => edit(row.id)}>
            {{
              icon: buttonIcon('mdi:pencil'),
              default: () => $t('common.edit')
            }}
          </NButton>
          <RowActions items={rowActionItems()} onSelect={key => onRowAction(key, row)} />
        </div>
      )
    }
  ]
});

function rowActionItems() {
  const items: { key: string; label: string; danger?: boolean }[] = [];
  if (allowBindShop.value) {
    items.push({ key: 'bind', label: '绑定门店' });
  }
  if (allowAssignRole.value) {
    items.push({ key: 'role', label: '分配角色' });
  }
  items.push({ key: 'delete', label: '删除用户', danger: true });
  return items;
}

function onRowAction(key: string, row: any) {
  if (key === 'bind') handleBindShop(row.id);
  if (key === 'role') handleAssignRole(row.id, row.username);
  if (key === 'delete') handleDelete(row);
}

const { drawerVisible, operateType, editingData, handleAdd, handleEdit, onDeleted } = useTableOperate(data, getData);

async function handleDelete(row: any) {
  window.$dialog?.warning({
    title: '删除用户',
    content: `确认删除用户「${row.username}」？删除后该账号将无法登录后台，其历史操作日志仍会保留。`,
    positiveText: '删除',
    negativeText: '取消',
    onPositiveClick: async () => {
      const { error } = await deleteUser(row.id);
      if (error) return;
      window.$message?.success('删除成功');
      await onDeleted();
    }
  });
}

function edit(id: string) {
  handleEdit(id);
}

function onReset() {
  resetSearchParams();
  getData();
}
</script>

<template>
  <div class="usr-page">
    <PageHeader icon="mdi:account" title="用户管理">
      <template #sub>
        共
        <b>{{ mobilePagination.itemCount }}</b>
        个账号
        <template v-if="isSuperAdmin">· 超级管理员可在此分配角色与绑定门店</template>
      </template>
      <template #actions>
        <NButton :loading="loading" @click="getData">
          <template #icon><SvgIcon icon="mdi:refresh" /></template>
          刷新
        </NButton>
        <NButton type="primary" @click="handleAdd">
          <template #icon><SvgIcon icon="mdi:plus" /></template>
          新增用户
        </NButton>
      </template>
    </PageHeader>

    <FilterBar>
      <NInput
        v-model:value="searchParams.username"
        placeholder="用户名"
        clearable
        class="usr-input"
        @clear="getData"
        @keyup.enter="getDataByPage()"
      />
      <NInput
        v-model:value="searchParams.realName"
        placeholder="姓名"
        clearable
        class="usr-input"
        @clear="getData"
        @keyup.enter="getDataByPage()"
      />
      <NInput
        v-model:value="searchParams.phoneNumber"
        placeholder="手机号"
        clearable
        class="usr-input"
        @clear="getData"
        @keyup.enter="getDataByPage()"
      />
      <NInput
        v-model:value="searchParams.email"
        placeholder="邮箱"
        clearable
        class="usr-input"
        @clear="getData"
        @keyup.enter="getDataByPage()"
      />
      <NSelect
        v-model:value="searchParams.status"
        :options="translateOptions(enableStatusOptions)"
        placeholder="状态"
        clearable
        class="usr-select"
        @update:value="getDataByPage()"
      />
      <NButton type="primary" class="cc-btn-soft" @click="getDataByPage()">
        <template #icon><SvgIcon icon="mdi:magnify" /></template>
        查询
      </NButton>
      <NButton quaternary class="usr-reset" @click="onReset">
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
        :scroll-x="1180"
        class="usr-table"
      >
        <template #empty>
          <EmptyState
            title="暂无用户"
            description="调整筛选条件或清空关键词后重试；也可以点击右上角「新增用户」创建账号"
            icon="mdi:account-outline"
          />
        </template>
      </NDataTable>
    </DataTableCard>

    <UserOperateDrawer
      v-model:visible="drawerVisible"
      :operate-type="operateType"
      :row-data="editingData"
      @submitted="getDataByPage"
    />
    <UserShopBindDrawer v-model:visible="bindDrawerVisible" :user-id="bindUserId" />
    <UserRoleAssignDrawer v-model:visible="roleDrawerVisible" :user-id="roleUserId" :user-name="roleUserName" />
  </div>
</template>

<style scoped>
.usr-page {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 500px;
}

.usr-input {
  width: 140px;
}

.usr-select {
  width: 120px;
}

.usr-reset {
  color: var(--w-ink3);
}

.usr-table :deep(.usr-cell) {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.usr-table :deep(.usr-avatar-fallback) {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border-radius: 999px;
  background: var(--w-blue-50);
  color: var(--w-blue);
  font-size: 12.5px;
  font-weight: 700;
}

.usr-table :deep(.usr-cell__main) {
  display: flex;
  flex-direction: column;
  min-width: 0;
  line-height: 1.35;
}

.usr-table :deep(.usr-strong) {
  overflow: hidden;
  color: var(--w-ink);
  font-weight: 600;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.usr-table :deep(.usr-cell__sub) {
  overflow: hidden;
  color: var(--w-ink4);
  font-size: 11.5px;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.usr-table :deep(.usr-marks) {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.usr-table :deep(.usr-shops) {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
}

.usr-table :deep(.usr-muted) {
  color: var(--w-ink3);
}

.usr-table :deep(.usr-num) {
  color: var(--w-ink2);
  font-variant-numeric: tabular-nums;
}

.usr-table :deep(.usr-actions) {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 2px;
}
</style>
