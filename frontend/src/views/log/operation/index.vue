<script setup lang="tsx">
import { h } from 'vue';
import { NButton, NInput } from 'naive-ui';
import dayjs from 'dayjs';
import { fetchGetOperationLogList } from '@/service/api';
import { useTable } from '@/hooks/common/table';
import { buttonIcon } from '@/utils/icon-slot';
import EmptyState from '@/components/common/EmptyState.vue';
import DataTableCard from '@/components/paint/DataTableCard.vue';
import FilterBar from '@/components/paint/FilterBar.vue';
import PageHeader from '@/components/paint/PageHeader.vue';
import TagMark from '@/components/paint/TagMark.vue';

const methodTone: Record<string, 'blue' | 'orange' | 'red' | 'neutral'> = {
  POST: 'blue',
  PUT: 'orange',
  PATCH: 'orange',
  DELETE: 'red'
};

const { columns, data, getData, getDataByPage, loading, mobilePagination, searchParams, resetSearchParams } = useTable({
  apiFn: fetchGetOperationLogList,
  showTotal: true,
  apiParams: {
    current: 1,
    size: 20,
    username: null,
    domain: null,
    moduleName: null,
    method: null
  },
  columns: () => [
    {
      key: 'username',
      title: '操作人',
      width: 96,
      render: (row: any) => <span class="ol-strong">{row.username || '—'}</span>
    },
    {
      key: 'description',
      title: '操作',
      minWidth: 260,
      render: (row: any) => (
        <div class="ol-cell">
          <span class="ol-cell__main" title={row.description || ''}>
            {row.description || '—'}
          </span>
          <span class="ol-cell__sub" title={row.url || ''}>
            {[row.moduleName, row.url].filter(Boolean).join(' · ') || '—'}
          </span>
        </div>
      )
    },
    {
      key: 'method',
      title: '方法',
      width: 80,
      align: 'center' as const,
      render: (row: any) => <TagMark label={row.method || '—'} tone={methodTone[row.method] || 'neutral'} />
    },
    {
      key: 'ip',
      title: 'IP',
      width: 120,
      render: (row: any) => <span class="ol-mono">{row.ip || '—'}</span>
    },
    {
      key: 'duration',
      title: '耗时(ms)',
      width: 92,
      align: 'right' as const,
      render: (row: any) => <span class="cc-num-right">{row.duration ?? '—'}</span>
    },
    {
      key: 'startTime',
      title: '操作时间',
      width: 160,
      render: (row: any) => <span class="ol-num">{dayjs(row.startTime).format('YYYY-MM-DD HH:mm:ss')}</span>
    },
    {
      key: 'operate',
      title: '操作',
      align: 'right' as const,
      width: 90,
      render: (row: any) => (
        <NButton size="small" quaternary class="cc-link-btn" onClick={() => openDetail(row)}>
          {{
            icon: buttonIcon('mdi:eye'),
            default: () => '详情'
          }}
        </NButton>
      )
    }
  ]
});

function openDetail(row: any) {
  const payload = {
    module: row.moduleName,
    method: row.method,
    url: row.url,
    params: row.params ?? null,
    body: row.body ?? null
  };
  window.$dialog?.info({
    title: '请求详情',
    content: () =>
      h(
        'pre',
        {
          style:
            'margin:0;max-height:56vh;overflow:auto;font-size:12px;line-height:1.55;white-space:pre-wrap;word-break:break-all'
        },
        JSON.stringify(payload, null, 2)
      ),
    positiveText: '关闭'
  });
}

function onReset() {
  resetSearchParams();
  getData();
}
</script>

<template>
  <div class="ol-page">
    <PageHeader icon="mdi:note-text" title="操作日志">
      <template #sub>
        共
        <b>{{ mobilePagination.itemCount }}</b>
        条 · 记录写操作（POST / PUT / DELETE）的请求参数与耗时，用于操作追溯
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
        placeholder="操作人"
        clearable
        class="ol-input"
        @clear="getData"
        @keyup.enter="getDataByPage()"
      />
      <NInput
        v-model:value="searchParams.domain"
        placeholder="域"
        clearable
        class="ol-input"
        @clear="getData"
        @keyup.enter="getDataByPage()"
      />
      <NInput
        v-model:value="searchParams.moduleName"
        placeholder="模块"
        clearable
        class="ol-input"
        @clear="getData"
        @keyup.enter="getDataByPage()"
      />
      <NInput
        v-model:value="searchParams.method"
        placeholder="请求方法 POST / PUT / DELETE"
        clearable
        class="ol-input ol-input--wide"
        @clear="getData"
        @keyup.enter="getDataByPage()"
      />
      <NButton type="primary" class="cc-btn-soft" @click="getDataByPage()">
        <template #icon><SvgIcon icon="mdi:magnify" /></template>
        查询
      </NButton>
      <NButton quaternary class="ol-reset" @click="onReset">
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
        :scroll-x="900"
        class="ol-table"
      >
        <template #empty>
          <EmptyState
            title="暂无操作日志"
            description="调整筛选条件或清空关键词后重试；只记录写操作，查询类请求不会出现在这里"
            icon="mdi:history"
          />
        </template>
      </NDataTable>
    </DataTableCard>
  </div>
</template>

<style scoped>
.ol-page {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 500px;
}

.ol-input {
  width: 140px;
}

.ol-input--wide {
  width: 210px;
}

.ol-reset {
  color: var(--w-ink3);
}

.ol-table :deep(.ol-strong) {
  color: var(--w-ink);
  font-weight: 600;
}

.ol-table :deep(.ol-muted) {
  color: var(--w-ink3);
}

.ol-table :deep(.ol-mono) {
  color: var(--w-ink2);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12.5px;
}

.ol-table :deep(.ol-num) {
  color: var(--w-ink2);
  font-variant-numeric: tabular-nums;
}

.ol-table :deep(.ol-cell) {
  display: flex;
  flex-direction: column;
  min-width: 0;
  line-height: 1.35;
}

.ol-table :deep(.ol-cell__main) {
  overflow: hidden;
  color: var(--w-ink);
  font-weight: 500;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.ol-table :deep(.ol-cell__sub) {
  overflow: hidden;
  color: var(--w-ink4);
  font-size: 11.5px;
  white-space: nowrap;
  text-overflow: ellipsis;
}
</style>
