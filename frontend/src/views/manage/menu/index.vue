<script setup lang="tsx">
import { ref } from 'vue';
import type { Ref } from 'vue';
import { NButton } from 'naive-ui';
import { useBoolean } from '@sa/hooks';
import { enableStatusRecord, menuTypeRecord } from '@/constants/business';
import { deleteRoute, fetchGetMenuList } from '@/service/api';
import { useTable, useTableOperate } from '@/hooks/common/table';
import { buttonIcon } from '@/utils/icon-slot';
import { $t } from '@/locales';
import EmptyState from '@/components/common/EmptyState.vue';
import SvgIcon from '@/components/custom/svg-icon.vue';
import DataTableCard from '@/components/paint/DataTableCard.vue';
import PageHeader from '@/components/paint/PageHeader.vue';
import RowActions from '@/components/paint/RowActions.vue';
import StatusPill from '@/components/paint/StatusPill.vue';
import TagMark from '@/components/paint/TagMark.vue';
import MenuOperateModal, { type OperateType } from './modules/menu-operate-modal.vue';

const { bool: visible, setTrue: openModal } = useBoolean();

const wrapperRef = ref<HTMLElement | null>(null);

const menuTone: Record<Api.SystemManage.MenuType, 'neutral' | 'blue' | 'orange'> = {
  directory: 'neutral',
  menu: 'blue',
  button: 'orange'
};

const { columns, data, loading, getData, getDataByPage } = useTable({
  apiFn: fetchGetMenuList as unknown as NaiveUI.TableApiFn<Api.SystemManage.Menu>,
  columns: () => [
    {
      key: 'menuName',
      title: '菜单名称',
      minWidth: 200,
      render: (row: any) => {
        const { i18nKey, menuName, id, pid } = row;
        const label = i18nKey ? $t(i18nKey) : menuName;
        const tip = `#${id}${pid ? ` · 父级 #${pid}` : ''}`;
        return (
          <div class="mn-cell" title={`${label} ${tip}`}>
            <span class="mn-strong">{label}</span>
            <span class="mn-cell__sub">{tip}</span>
          </div>
        );
      }
    },
    {
      key: 'menuType',
      title: '类型',
      width: 90,
      align: 'center' as const,
      render: (row: any) => (
        <TagMark
          label={$t(menuTypeRecord[row.menuType as Api.SystemManage.MenuType])}
          tone={menuTone[row.menuType as Api.SystemManage.MenuType]}
        />
      )
    },
    {
      key: 'icon',
      title: '图标',
      width: 64,
      align: 'center' as const,
      render: (row: any) => {
        const icon = row.iconType === 1 ? row.icon : undefined;
        const localIcon = row.iconType === 2 ? row.icon : undefined;
        return (
          <div class="mn-icon">
            <SvgIcon icon={icon} localIcon={localIcon} class="text-16px" />
          </div>
        );
      }
    },
    {
      key: 'permission',
      title: '权限标识',
      minWidth: 190,
      render: (row: any) =>
        row.permission ? <span class="mn-mono">{row.permission}</span> : <span class="mn-muted">—</span>
    },
    {
      key: 'routeName',
      title: '路由名称',
      minWidth: 130,
      render: (row: any) => row.routeName || <span class="mn-muted">—</span>
    },
    {
      key: 'routePath',
      title: '路由路径',
      minWidth: 150,
      ellipsis: { tooltip: true },
      render: (row: any) =>
        row.routePath ? <span class="mn-mono">{row.routePath}</span> : <span class="mn-muted">—</span>
    },
    {
      key: 'status',
      title: '状态',
      width: 84,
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
      key: 'hideInMenu',
      title: '菜单可见',
      width: 96,
      align: 'center' as const,
      render: (row: any) => (
        <TagMark label={row.hideInMenu ? '隐藏' : '显示'} tone={row.hideInMenu ? 'neutral' : 'green'} />
      )
    },
    {
      key: 'order',
      title: '排序',
      width: 70,
      align: 'right' as const,
      render: (row: any) => <span class="cc-num-right">{row.order ?? '—'}</span>
    },
    {
      key: 'operate',
      title: '操作',
      align: 'right' as const,
      width: 240,
      fixed: 'right' as const,
      render: (row: any) => (
        <div class="mn-actions">
          {(row.menuType === 'directory' || row.menuType === 'menu') && (
            <NButton size="small" quaternary class="cc-link-btn" onClick={() => handleAddChildMenu(row)}>
              {{
                icon: buttonIcon('mdi:plus'),
                default: () => (row.menuType === 'menu' ? '添加按钮' : $t('page.manage.menu.addChildMenu'))
              }}
            </NButton>
          )}
          <NButton size="small" quaternary class="cc-link-btn" onClick={() => handleEdit(row)}>
            {{
              icon: buttonIcon('mdi:pencil'),
              default: () => $t('common.edit')
            }}
          </NButton>
          <RowActions items={[{ key: 'delete', label: '删除菜单', danger: true }]} onSelect={() => handleDelete(row)} />
        </div>
      )
    }
  ]
});

const { onDeleted } = useTableOperate(data as any, getData);

const operateType = ref<OperateType>('add');

function handleAdd() {
  operateType.value = 'add';
  openModal();
}

async function handleDelete(row: any) {
  window.$dialog?.warning({
    title: '删除菜单',
    content: `确认删除菜单「${row.menuName}」？删除后其子菜单与对应权限点也会一并失效。`,
    positiveText: '删除',
    negativeText: '取消',
    onPositiveClick: async () => {
      const { error } = await deleteRoute(row.id);
      if (error) return;
      window.$message?.success('删除成功');
      await onDeleted();
    }
  });
}

/** the edit menu data or the parent menu data when adding a child menu */
const editingData: Ref<Api.SystemManage.Menu | null> = ref(null);

function handleEdit(item: Api.SystemManage.Menu) {
  operateType.value = 'edit';
  editingData.value = { ...item };

  openModal();
}

function handleAddChildMenu(item: Api.SystemManage.Menu) {
  operateType.value = 'addChild';

  editingData.value = { ...item };

  openModal();
}

const allPages = ref<string[]>([]);
</script>

<template>
  <div ref="wrapperRef" class="mn-page">
    <PageHeader icon="mdi:menu" title="菜单管理">
      <template #sub>
        共
        <b>{{ data.length }}</b>
        项 · 菜单 / 目录 / 按钮三级结构，改动会影响侧边菜单、路由与权限点，请谨慎操作
      </template>
      <template #actions>
        <NButton :loading="loading" @click="getData">
          <template #icon><SvgIcon icon="mdi:refresh" /></template>
          刷新
        </NButton>
        <NButton type="primary" @click="handleAdd">
          <template #icon><SvgIcon icon="mdi:plus" /></template>
          新增菜单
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
        :row-key="(row: any) => row.id"
        :scroll-x="1360"
        class="mn-table"
      >
        <template #empty>
          <EmptyState
            title="暂无菜单数据"
            description="菜单数据由后台初始化脚本写入；若为空请检查后端菜单表或点击右上角「刷新」重试"
            icon="mdi:menu"
          />
        </template>
      </NDataTable>
    </DataTableCard>

    <MenuOperateModal
      v-model:visible="visible"
      :operate-type="operateType"
      :row-data="editingData"
      :all-pages="allPages"
      @submitted="getDataByPage"
    />
  </div>
</template>

<style scoped>
.mn-page {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 500px;
}

.mn-table :deep(.mn-cell) {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  line-height: 1.35;
}

.mn-table :deep(.mn-strong) {
  overflow: hidden;
  color: var(--w-ink);
  font-weight: 600;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.mn-table :deep(.mn-cell__sub) {
  flex-shrink: 0;
  color: var(--w-ink4);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
}

.mn-table :deep(.mn-mono) {
  color: var(--w-ink2);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12.5px;
}

.mn-table :deep(.mn-muted) {
  color: var(--w-ink3);
}

.mn-table :deep(.mn-icon) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--w-ink2);
}

.mn-table :deep(.mn-actions) {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 2px;
}
</style>
