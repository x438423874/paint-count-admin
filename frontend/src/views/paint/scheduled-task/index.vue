<script setup lang="tsx">
import { onMounted, ref } from 'vue';
import { NButton, NTag } from 'naive-ui';
import { fetchScheduledTasks, toggleScheduledTask } from '@/service/api';
import { buttonIcon } from '@/utils/icon-slot';
import EmptyState from '@/components/common/EmptyState.vue';
import DataTableCard from '@/components/paint/DataTableCard.vue';
import PageHeader from '@/components/paint/PageHeader.vue';

interface TaskInfo {
  name: string;
  description: string;
  cron: string;
  enabled: boolean;
  running: boolean;
  lastRunAt: string | null;
  lastError: string | null;
}

const tasks = ref<TaskInfo[]>([]);
const loading = ref(false);

async function loadTasks() {
  loading.value = true;
  try {
    const { data, error } = await fetchScheduledTasks();
    if (!error && data) {
      tasks.value = data;
    }
  } finally {
    loading.value = false;
  }
}

async function handleToggle(task: TaskInfo) {
  const action = task.enabled ? 'stop' : 'start';
  const { error } = await toggleScheduledTask(task.name, action);
  if (error) return;
  window.$message?.success(action === 'start' ? '任务已启动' : '任务已停止');
  await loadTasks();
}

function formatTime(time: string | null) {
  if (!time) return '-';
  return new Date(time).toLocaleString('zh-CN');
}

const columns = [
  {
    key: 'name',
    title: '任务标识',
    width: 150,
    ellipsis: { tooltip: true }
  },
  {
    key: 'description',
    title: '任务描述',
    minWidth: 180,
    ellipsis: { tooltip: true }
  },
  {
    key: 'cron',
    title: 'Cron 表达式',
    width: 120,
    align: 'center' as const
  },
  {
    key: 'enabled',
    title: '状态',
    width: 80,
    align: 'center' as const,
    render: (row: TaskInfo) => (
      <NTag type={row.enabled ? 'success' : 'default'}>{row.enabled ? '运行中' : '已停止'}</NTag>
    )
  },
  {
    key: 'running',
    title: '执行中',
    width: 72,
    align: 'center' as const,
    render: (row: TaskInfo) => (
      <NTag type={row.running ? 'warning' : 'default'} size="small">
        {row.running ? '是' : '否'}
      </NTag>
    )
  },
  {
    key: 'lastRunAt',
    title: '上次执行时间',
    width: 160,
    render: (row: TaskInfo) => formatTime(row.lastRunAt)
  },
  {
    key: 'lastError',
    title: '最近错误',
    minWidth: 130,
    ellipsis: { tooltip: true },
    render: (row: TaskInfo) =>
      row.lastError ? (
        <NTag type="error" size="small">
          {row.lastError}
        </NTag>
      ) : (
        <span class="pg-muted">-</span>
      )
  },
  {
    key: 'operate',
    title: '操作',
    width: 96,
    align: 'center' as const,
    fixed: 'right' as const,
    render: (row: TaskInfo) => (
      <NButton type={row.enabled ? 'warning' : 'success'} ghost size="small" onClick={() => handleToggle(row)}>
        {{
          icon: buttonIcon(row.enabled ? 'mdi:stop' : 'mdi:play'),
          default: () => (row.enabled ? '停止' : '启动')
        }}
      </NButton>
    )
  }
];

onMounted(() => {
  loadTasks();
});
</script>

<template>
  <div class="pg-page">
    <PageHeader icon="mdi:clock" title="定时任务">
      <template #sub>统一管理系统中的定时任务，支持动态启停；修改后立即生效，无需重启服务</template>
      <template #actions>
        <NButton :loading="loading" @click="loadTasks">
          <template #icon><SvgIcon icon="mdi:refresh" /></template>
          刷新
        </NButton>
      </template>
    </PageHeader>

    <DataTableCard>
      <NDataTable
        :columns="columns"
        :data="tasks"
        :loading="loading"
        :bordered="false"
        :single-line="false"
        :pagination="false"
        :scroll-x="1000"
        :row-key="(row: TaskInfo) => row.name"
      >
        <template #empty>
          <EmptyState
            title="暂无定时任务"
            description="系统未注册任何定时任务，或任务列表加载失败"
            icon="mdi:clock-outline"
          />
        </template>
      </NDataTable>
    </DataTableCard>
  </div>
</template>

<style scoped>
.pg-page {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 500px;
}

.pg-muted {
  color: var(--w-ink4);
}
</style>
