<script setup lang="tsx">
import { NButton, NInput } from 'naive-ui';
import dayjs from 'dayjs';
import { fetchGetLoginLogList } from '@/service/api';
import { useTable } from '@/hooks/common/table';
import EmptyState from '@/components/common/EmptyState.vue';
import DataTableCard from '@/components/paint/DataTableCard.vue';
import FilterBar from '@/components/paint/FilterBar.vue';
import PageHeader from '@/components/paint/PageHeader.vue';
import TagMark from '@/components/paint/TagMark.vue';

const { columns, data, getData, getDataByPage, loading, mobilePagination, searchParams, resetSearchParams } = useTable({
  apiFn: fetchGetLoginLogList,
  showTotal: true,
  apiParams: {
    current: 1,
    size: 20,
    username: null,
    domain: null,
    address: null,
    type: null
  },
  columns: () => [
    {
      key: 'username',
      title: '用户名',
      minWidth: 120,
      render: (row: any) => <span class="lg-strong">{row.username}</span>
    },
    {
      key: 'domain',
      title: '域',
      width: 90,
      render: (row: any) => <span class="lg-muted">{row.domain || '—'}</span>
    },
    {
      key: 'loginTime',
      title: '登录时间',
      minWidth: 160,
      render: (row: any) => <span class="lg-num">{dayjs(row.loginTime).format('YYYY-MM-DD HH:mm:ss')}</span>
    },
    {
      key: 'ip',
      title: 'IP / 端口',
      minWidth: 150,
      render: (row: any) => (
        <span class="lg-mono">
          {row.ip}
          {row.port ? `:${row.port}` : ''}
        </span>
      )
    },
    {
      key: 'address',
      title: '登录地点',
      minWidth: 110,
      render: (row: any) => row.address || '—'
    },
    {
      key: 'userAgent',
      title: '浏览器标识',
      minWidth: 200,
      ellipsis: { tooltip: true },
      render: (row: any) => <span class="lg-muted">{row.userAgent || '—'}</span>
    },
    {
      key: 'type',
      title: '登录方式',
      width: 100,
      align: 'center' as const,
      fixed: 'right' as const,
      render: (row: any) => (row.type ? <TagMark label={row.type} tone="blue" /> : <span class="lg-muted">—</span>)
    }
  ]
});

function onReset() {
  resetSearchParams();
  getData();
}
</script>

<template>
  <div class="lg-page">
    <PageHeader icon="mdi:login" title="登录日志">
      <template #sub>
        共
        <b>{{ mobilePagination.itemCount }}</b>
        条 · 记录后台登录时间、IP 与登录方式，用于安全审计与异常登录排查
      </template>
      <template #actions>
        <NButton :loading="loading" @click="getData">
          <template #icon><SvgIcon icon="mdi:refresh" /></template>
          刷新
        </NButton>
      </template>
    </PageHeader>

    <FilterBar>
      <NInput
        v-model:value="searchParams.username"
        placeholder="用户名"
        clearable
        class="lg-input"
        @clear="getData"
        @keyup.enter="getDataByPage()"
      />
      <NInput
        v-model:value="searchParams.domain"
        placeholder="域"
        clearable
        class="lg-input"
        @clear="getData"
        @keyup.enter="getDataByPage()"
      />
      <NInput
        v-model:value="searchParams.address"
        placeholder="登录地点"
        clearable
        class="lg-input"
        @clear="getData"
        @keyup.enter="getDataByPage()"
      />
      <NInput
        v-model:value="searchParams.type"
        placeholder="登录方式"
        clearable
        class="lg-input"
        @clear="getData"
        @keyup.enter="getDataByPage()"
      />
      <NButton type="primary" class="cc-btn-soft" @click="getDataByPage()">
        <template #icon><SvgIcon icon="mdi:magnify" /></template>
        查询
      </NButton>
      <NButton quaternary class="lg-reset" @click="onReset">
        <template #icon><SvgIcon icon="mdi:restore" /></template>
        重置
      </NButton>
      <template #summary>
        共
        <b>{{ mobilePagination.itemCount }}</b>
        条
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
        :scroll-x="980"
        class="lg-table"
      >
        <template #empty>
          <EmptyState
            title="暂无登录日志"
            description="调整筛选条件或清空关键词后重试；新产生的登录记录会实时写入"
            icon="mdi:login-variant"
          />
        </template>
      </NDataTable>
    </DataTableCard>
  </div>
</template>

<style scoped>
.lg-page {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 500px;
}

.lg-input {
  width: 150px;
}

.lg-reset {
  color: var(--w-ink3);
}

.lg-table :deep(.lg-strong) {
  color: var(--w-ink);
  font-weight: 600;
}

.lg-table :deep(.lg-muted) {
  color: var(--w-ink3);
}

.lg-table :deep(.lg-mono) {
  color: var(--w-ink2);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12.5px;
}

.lg-table :deep(.lg-num) {
  color: var(--w-ink2);
  font-variant-numeric: tabular-nums;
}
</style>
