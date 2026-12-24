<script setup lang="ts">
import { computed, h, reactive, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { NButton, NDataTable, NInput, NPopconfirm, NSelect, NUpload, useDialog, useMessage } from 'naive-ui';
import {
  type PaintOrderStatus,
  type ReconcileItem,
  type ReconcileResult,
  fetchWorkOrderById,
  getSealStatus,
  reconcileWorkOrderExcel,
  sealSettlementMonth,
  settleWorkOrder,
  unsealSettlementMonth
} from '@/service/api/paint';
import { useShopOptions } from '@/hooks/business/use-shop-options';
import { canReadSeal, canReconcile, canSeal, canSettle, canUnseal } from '@/utils/permission';
import { recentMonthOptions } from '@/utils/month-options';
import { formatPaintCount } from '@/utils/paint-count';
import EmptyState from '@/components/common/EmptyState.vue';
import DataTableCard from '@/components/paint/DataTableCard.vue';
import OrderStatusPill from '@/components/paint/OrderStatusPill.vue';
import PageHeader from '@/components/paint/PageHeader.vue';
import StatusTabs from '@/components/paint/StatusTabs.vue';
import TagMark from '@/components/paint/TagMark.vue';
import WorkOrderDetailModal from '../work-order/modules/work-order-detail-modal.vue';

const router = useRouter();
const message = useMessage();
const dialog = useDialog();
// 对账、结算、封单、解封、封单查看为独立权限点，逐项对齐后端
const allowReconcile = computed(() => canReconcile());
const allowSettle = computed(() => canSettle());
const allowSeal = computed(() => canSeal());
const allowUnseal = computed(() => canUnseal());
const allowReadSeal = computed(() => canReadSeal());

// ==================== 门店 / 月份 / 文件 ====================

const { shops, shopOptions, ensureShops } = useShopOptions();

async function loadShops() {
  try {
    await ensureShops();
  } catch {
    // 门店加载失败不阻断页面
  }
}

const monthOptions = computed(() => recentMonthOptions());

const form = reactive({
  shopId: '',
  settlementMonth: ''
});

const shopName = computed(() => shops.value.find(s => s.id === form.shopId)?.name || '未选择门店');
const fileList = ref<any[]>([]);

// ==================== 封单状态 ====================

const isSealed = ref(false);
const sealedAt = ref<string | null>(null);
const sealLoading = ref(false);
const sealStats = ref<{ orderCount: number; totalPaintCount: number; reworkCount: number } | null>(null);

async function checkSealStatus() {
  if (!form.shopId || !form.settlementMonth || !allowReadSeal.value) {
    isSealed.value = false;
    sealedAt.value = null;
    sealStats.value = null;
    return;
  }
  try {
    const { data } = await getSealStatus(form.shopId, form.settlementMonth);
    isSealed.value = data?.isSealed || false;
    sealedAt.value = data?.sealedAt || null;
    sealStats.value = data?.stats || null;
  } catch {
    isSealed.value = false;
    sealedAt.value = null;
    sealStats.value = null;
  }
}

function formatTimeText(value: string | Date | null | undefined) {
  if (!value) return '';
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

const sealedAtText = computed(() => formatTimeText(sealedAt.value));

async function handleSeal() {
  if (!allowSeal.value) {
    message.warning('无权限封单');
    return;
  }
  if (!form.shopId || !form.settlementMonth) return;
  sealLoading.value = true;
  try {
    await sealSettlementMonth(form.shopId, form.settlementMonth);
    isSealed.value = true;
    message.success('封单成功，该月工单已锁定');
    await checkSealStatus();
  } catch (e: any) {
    message.error(e?.message || '封单失败');
  } finally {
    sealLoading.value = false;
  }
}

function confirmSeal() {
  if (!allowSeal.value) {
    message.warning('无权限封单');
    return;
  }
  if (!form.shopId || !form.settlementMonth) return;
  const stats = sealStats.value;
  const statsText = stats
    ? `该月共 ${stats.orderCount} 条工单（${formatPaintCount(stats.totalPaintCount)} 幅）${stats.reworkCount > 0 ? `，另有返工 ${stats.reworkCount} 条` : ''}。`
    : '';
  dialog.warning({
    title: '确认封单',
    content: `确定封单 ${shopName.value} ${form.settlementMonth} 月份？封单后该月工单将不允许修改、删除和审核操作。${statsText}`,
    positiveText: '确认封单',
    negativeText: '取消',
    onPositiveClick: handleSeal
  });
}

async function handleUnseal() {
  if (!allowUnseal.value) {
    message.warning('无权限解封');
    return;
  }
  if (!form.shopId || !form.settlementMonth) return;
  sealLoading.value = true;
  try {
    await unsealSettlementMonth(form.shopId, form.settlementMonth);
    isSealed.value = false;
    sealedAt.value = null;
    message.success('解封成功');
  } catch (e: any) {
    message.error(e?.message || '解封失败');
  } finally {
    sealLoading.value = false;
  }
}

// ==================== 对账 ====================

type FilterType = 'all' | ReconcileItem['type'];
const filterType = ref<FilterType>('all');
const loading = ref(false);
const result = ref<ReconcileResult | null>(null);
const reconciledAt = ref<Date | null>(null);
const searchKeyword = ref('');
const statusFilter = ref('');

const statusOptions = [
  { label: '全部状态', value: '' },
  { label: '已审核', value: 'AUDITED' },
  { label: '已结算', value: 'SETTLED' },
  { label: '异常', value: 'ABNORMAL' },
  { label: '已完成', value: 'COMPLETED' }
];

async function handleReconcile() {
  if (!allowReconcile.value) {
    message.warning('无权限对账');
    return;
  }
  if (!form.shopId) {
    message.warning('请选择门店');
    return;
  }
  if (!form.settlementMonth) {
    message.warning('请选择结算月份');
    return;
  }
  if (!fileList.value.length || !fileList.value[0].file) {
    message.warning('请上传 Excel 对账表');
    return;
  }

  loading.value = true;
  searchKeyword.value = '';
  statusFilter.value = '';
  filterType.value = 'all';
  try {
    const file = fileList.value[0].file;
    const res = await reconcileWorkOrderExcel(file, form.shopId, form.settlementMonth);
    result.value = res.data;
    reconciledAt.value = new Date();
    message.success('对账完成');
  } catch (e: any) {
    message.error(e?.message || '对账失败');
  } finally {
    loading.value = false;
  }
}

function handleReset() {
  result.value = null;
  reconciledAt.value = null;
  fileList.value = [];
  searchKeyword.value = '';
  statusFilter.value = '';
  filterType.value = 'all';
}

/** 重新对账：已有文件直接重跑，否则清空结果等待重新上传 */
function handleReconcileAgain() {
  if (!allowReconcile.value) {
    message.warning('无权限对账');
    return;
  }
  if (fileList.value.length && fileList.value[0].file) {
    handleReconcile();
  } else {
    handleReset();
    message.info('请重新选择 Excel 对账表后开始对账');
  }
}

function goToDetailPage(orderNo: string) {
  router.push({ name: 'paint_work-order', query: { orderNo } });
}

const showDetail = ref(false);
const currentOrder = ref<any>(null);

async function viewOrderDetail(id: string) {
  const { data, error } = await fetchWorkOrderById(id);
  if (!error && data) {
    currentOrder.value = data;
    showDetail.value = true;
  }
}

function getStatusLabel(status?: string) {
  const map: Record<string, string> = {
    DRAFT: '草稿',
    PENDING: '待审核',
    AUDITED: '已审核',
    SETTLED: '已结算',
    ABNORMAL: '异常',
    COMPLETED: '已完成',
    VOID: '作废'
  };
  return map[status || ''] || status || '-';
}

const settleLoading = ref(false);

async function openSettle(row: ReconcileItem) {
  if (!allowSettle.value) {
    message.warning('无权限结算工单');
    return;
  }
  if (!row.id) {
    message.warning('Excel 独有行无法在系统内结算');
    return;
  }
  if (isSealed.value) {
    message.warning('已封单月份不允许结算');
    return;
  }
  if (row.status === 'SETTLED' || row.status === 'COMPLETED') {
    message.warning('该工单已结算，无需重复结算');
    return;
  }
  if (row.status !== 'AUDITED' && row.status !== 'ABNORMAL') {
    message.warning('只有已审核或异常工单才能结算');
    return;
  }
  settleLoading.value = true;
  try {
    await settleWorkOrder(row.id);
    message.success('结算成功');
    await refreshReconcileItem(row.id);
  } catch {
    message.error('结算失败');
  } finally {
    settleLoading.value = false;
  }
}

async function refreshReconcileItem(orderId: string) {
  try {
    const res = await fetchWorkOrderById(orderId);
    const order = res.data;
    if (!order || !result.value) return;
    const item = result.value.items.find(i => i.id === orderId);
    if (item) {
      item.status = order.status;
      item.systemPaintCount = order.totalPaintCount;
      item.systemRemark = order.remark || '';
    }
  } catch {
    // ignore
  }
}

// ==================== 流程条与汇总 ====================

const fileParsed = computed(() => Boolean(fileList.value.length && fileList.value[0].file));
const reconcileTimeText = computed(() => (reconciledAt.value ? formatTimeText(reconciledAt.value) : '未对账'));

const steps = computed(() => [
  {
    key: 'scope',
    title: '门店与月份',
    value: form.shopId && form.settlementMonth ? `${shopName.value} · ${form.settlementMonth}` : '待选择',
    done: Boolean(form.shopId && form.settlementMonth)
  },
  {
    key: 'file',
    title: '对账文件',
    value: fileParsed.value ? `已解析 · ${fileList.value[0]?.name || 'Excel'}` : '待上传',
    done: fileParsed.value
  },
  {
    key: 'time',
    title: '对账时间',
    value: result.value ? reconcileTimeText.value : '未对账',
    done: Boolean(result.value)
  },
  {
    key: 'seal',
    title: '封单状态',
    value: isSealed.value ? `已封单 ${sealedAtText.value}` : '未封单',
    done: isSealed.value
  }
]);

const batchNo = computed(() => {
  const month = form.settlementMonth;
  if (!month) return '—';
  const day = reconciledAt.value ? reconciledAt.value.getDate() : new Date().getDate();
  return `#${month.replace('-', '')}-${String(day).padStart(2, '0')}`;
});

const diffOrderCount = computed(() => {
  const s = result.value?.summary;
  if (!s) return 0;
  return Number(s.diffCount || 0) + Number(s.missingInSystemCount || 0) + Number(s.extraInSystemCount || 0);
});

function diffSubText(diff: number) {
  if (Math.abs(diff) < 0.001) return '账实一致';
  return diff > 0 ? 'Excel 多于系统' : 'Excel 少于系统';
}

function signedNum(v: number) {
  const num = Number(v || 0);
  const abs = Math.abs(num);
  const text = Number.isInteger(abs) ? String(abs) : String(Number(abs.toFixed(2)));
  const sign = num > 0 ? '+' : num < 0 ? '-' : '';
  return `${sign}${text}`;
}

const diffValueText = computed(() => {
  const diff = Number(result.value?.summary.diff || 0);
  return `${signedNum(diff)} 幅`;
});

const summaryCells = computed(() => {
  const s = result.value?.summary;
  if (!s) return [];
  const diff = Number(s.diff || 0);
  return [
    { key: 'excel', label: 'Excel 总幅数', value: formatPaintCount(s.excelTotal), sub: `${s.excelCount || 0} 行` },
    { key: 'system', label: '系统总幅数', value: formatPaintCount(s.systemTotal), sub: `${s.systemCount || 0} 单` },
    {
      key: 'diff',
      label: '差额（Excel − 系统）',
      value: signedNum(diff),
      sub: diffSubText(diff),
      tone: Math.abs(diff) < 0.001 ? 'ok' : 'danger'
    },
    { key: 'matched', label: '一致', value: String(s.matchedCount || 0), sub: '幅数完全一致', tone: 'ok' },
    {
      key: 'diffCount',
      label: '金额不一致',
      value: String(s.diffCount || 0),
      sub: '幅数存在差额',
      tone: s.diffCount > 0 ? 'danger' : ''
    },
    {
      key: 'missing',
      label: 'Excel 有系统无',
      value: String(s.missingInSystemCount || 0),
      sub: '需补建工单',
      tone: s.missingInSystemCount > 0 ? 'warn' : ''
    },
    {
      key: 'extra',
      label: '系统有 Excel 无',
      value: String(s.extraInSystemCount || 0),
      sub: '需核对 Excel',
      tone: s.extraInSystemCount > 0 ? 'warn' : ''
    }
  ];
});

// ==================== 结果页签与明细 ====================

const tabItems = computed(() => {
  const s = result.value?.summary;
  if (!s) return [];
  const items: { key: string; label: string; count: number }[] = [
    { key: 'all', label: '全部', count: result.value?.items.length || 0 },
    { key: 'diff', label: '金额不一致', count: s.diffCount || 0 },
    { key: 'missing_in_system', label: 'Excel 有系统无', count: s.missingInSystemCount || 0 },
    { key: 'extra_in_system', label: '系统有 Excel 无', count: s.extraInSystemCount || 0 },
    { key: 'duplicate', label: '重复', count: s.duplicateCount || 0 },
    { key: 'matched', label: '一致', count: s.matchedCount || 0 }
  ];
  if (Number(s.voidedCount || 0) > 0) {
    items.push({ key: 'voided', label: '已作废', count: s.voidedCount || 0 });
  }
  return items;
});

const filteredItems = computed(() => {
  if (!result.value) return [];
  let items = result.value.items;
  if (filterType.value !== 'all') {
    items = items.filter(i => i.type === filterType.value);
  }
  if (searchKeyword.value) {
    const keyword = searchKeyword.value.toLowerCase();
    items = items.filter(
      i => i.orderNo.toLowerCase().includes(keyword) || i.plateNumber.toLowerCase().includes(keyword)
    );
  }
  if (statusFilter.value) {
    items = items.filter(i => i.status === statusFilter.value);
  }
  return items;
});

function getTypeLabel(type: string) {
  const map: Record<string, string> = {
    matched: '一致',
    diff: '金额不一致',
    missing_in_system: 'Excel 有系统无',
    extra_in_system: '系统有 Excel 无',
    duplicate: '重复工单号',
    voided: '已作废'
  };
  return map[type] || type;
}

function getTypeTone(type: string): 'neutral' | 'blue' | 'orange' | 'red' | 'green' {
  const map: Record<string, 'neutral' | 'blue' | 'orange' | 'red' | 'green'> = {
    matched: 'green',
    diff: 'red',
    missing_in_system: 'orange',
    extra_in_system: 'orange',
    duplicate: 'orange',
    voided: 'neutral'
  };
  return map[type] || 'neutral';
}

const numText = (v?: number) => (v === undefined || v === null ? '—' : formatPaintCount(v));

const columns = [
  {
    key: 'order',
    title: '车牌 / 工单号',
    minWidth: 210,
    render: (row: ReconcileItem) =>
      h('div', { class: 'rc-cell' }, [
        h('span', { class: 'rc-cell__main' }, row.plateNumber || '未填写车牌'),
        h('span', { class: 'rc-cell__sub' }, row.orderNo || '—')
      ])
  },
  {
    key: 'shop',
    title: '门店',
    width: 130,
    ellipsis: { tooltip: true },
    render: () => shopName.value
  },
  {
    key: 'systemPaintCount',
    title: '系统幅数',
    width: 100,
    align: 'right' as const,
    render: (row: ReconcileItem) =>
      h(
        'span',
        { class: row.systemPaintCount === undefined ? 'rc-dash' : 'cc-num-right' },
        numText(row.systemPaintCount)
      )
  },
  {
    key: 'excelPaintCount',
    title: 'Excel 幅数',
    width: 100,
    align: 'right' as const,
    render: (row: ReconcileItem) =>
      h('span', { class: row.excelPaintCount === undefined ? 'rc-dash' : 'cc-num-right' }, numText(row.excelPaintCount))
  },
  {
    key: 'diff',
    title: '差额',
    width: 92,
    align: 'right' as const,
    render: (row: ReconcileItem) => {
      if (row.diff === undefined) return h('span', { class: 'rc-dash' }, '—');
      let cls = 'cc-num-right';
      if (Math.abs(row.diff) >= 0.001) cls = row.diff > 0 ? 'cc-num-right is-positive' : 'cc-num-right is-negative';
      return h('span', { class: cls }, signedNum(row.diff));
    }
  },
  {
    key: 'type',
    title: '对账结果',
    width: 150,
    render: (row: ReconcileItem) =>
      h('div', { class: 'rc-result-cell' }, [
        h(TagMark, { label: getTypeLabel(row.type), tone: getTypeTone(row.type) }),
        row.status && row.type !== 'voided' ? h(OrderStatusPill, { status: row.status as PaintOrderStatus }) : null
      ])
  },
  {
    key: 'remark',
    title: '备注',
    minWidth: 150,
    ellipsis: { tooltip: true },
    render: (row: ReconcileItem) => {
      if (row.type === 'voided' && row.voidReason) return `作废原因：${row.voidReason}`;
      if (row.isRework) return row.reworkRemark || '返工单，不计入对账';
      return row.remark || row.systemRemark || '—';
    }
  },
  {
    key: 'actions',
    title: '操作',
    width: 150,
    align: 'right' as const,
    fixed: 'right' as const,
    render: (row: ReconcileItem) => {
      if (row.type === 'voided') {
        return h('span', { class: 'rc-muted' }, '不计入对账');
      }
      if (row.type === 'missing_in_system') {
        return h(
          NButton,
          {
            size: 'small',
            type: 'primary',
            class: 'cc-row-main',
            disabled: isSealed.value,
            onClick: () => goToDetailPage(row.orderNo)
          },
          { default: () => '去创建' }
        );
      }
      const isSettled = row.status === 'SETTLED' || row.status === 'COMPLETED';
      const canSettleNow =
        allowSettle.value &&
        !isSettled &&
        !isSealed.value &&
        (row.status === 'AUDITED' || row.status === 'ABNORMAL') &&
        Boolean(row.id);
      const children = [];
      if (canSettleNow) {
        children.push(
          h(
            NButton,
            {
              size: 'small',
              type: 'primary',
              class: 'cc-row-main',
              loading: settleLoading.value,
              onClick: () => openSettle(row)
            },
            { default: () => '结算' }
          )
        );
      }
      if (row.id) {
        children.push(
          h(
            NButton,
            {
              size: 'small',
              quaternary: true,
              class: 'cc-link-btn',
              onClick: () => viewOrderDetail(row.id!)
            },
            { default: () => '查看' }
          )
        );
      }
      if (!children.length) return h('span', { class: 'rc-dash' }, '—');
      return h('div', { class: 'rc-actions' }, children);
    }
  }
];

function exportResult(onlyDiff = false) {
  if (!result.value) return;
  const headers = ['类型', '工单号', '车牌号', 'Excel幅数', '系统幅数', '差额', '系统状态', '备注'];
  const summaryRow = [
    '汇总',
    '',
    '',
    result.value.summary.excelTotal,
    result.value.summary.systemTotal,
    result.value.summary.diff,
    '',
    ''
  ];
  const source = onlyDiff
    ? result.value.items.filter(i => i.type !== 'matched' && i.type !== 'voided')
    : result.value.items;
  const rows = source.map(item => [
    getTypeLabel(item.type),
    item.orderNo,
    item.plateNumber,
    item.excelPaintCount !== undefined ? item.excelPaintCount : '',
    item.systemPaintCount !== undefined ? item.systemPaintCount : '',
    item.diff !== undefined ? item.diff : '',
    item.status ? getStatusLabel(item.status) : '',
    item.remark || item.systemRemark || ''
  ]);

  const csvContent = [headers, ...(onlyDiff ? [] : [summaryRow]), ...rows]
    .map(row => row.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(','))
    .join('\n');

  const blob = new Blob([`\uFEFF${csvContent}`], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = onlyDiff
    ? `工单对账差异_${form.settlementMonth}_${shopName.value}.csv`
    : `工单对账_${form.settlementMonth}_${shopName.value}.csv`;
  a.click();
  URL.revokeObjectURL(url);
  message.success(onlyDiff ? '差异明细导出成功' : '对账结果导出成功');
}

// 门店或月份变化时自动检查封单状态
watch([() => form.shopId, () => form.settlementMonth], () => {
  checkSealStatus();
});

loadShops();
</script>

<template>
  <div class="rc-page">
    <PageHeader icon="mdi:file-compare" title="工单对账">
      <template #sub>
        {{ shopName }} · {{ form.settlementMonth || '未选择月份' }}
        <template v-if="result">
          · 差异
          <b class="rc-strong">{{ diffOrderCount }}</b>
          单，差额
          <b class="rc-strong" :class="{ 'is-danger': Math.abs(result.summary.diff) >= 0.001 }">
            {{ diffValueText }}
          </b>
          · {{ isSealed ? '已封单' : '未封单' }}
        </template>
        <template v-else>· 上传 Excel 对账表开始对账</template>
      </template>
      <template #actions>
        <NButton :disabled="!allowReconcile || (!result && !fileParsed)" @click="handleReconcileAgain">
          <template #icon><SvgIcon icon="mdi:refresh" /></template>
          重新对账
        </NButton>
        <NButton :disabled="!result" @click="exportResult(false)">
          <template #icon><SvgIcon icon="mdi:tray-arrow-down" /></template>
          导出结果
        </NButton>
        <NPopconfirm
          v-if="allowUnseal && isSealed && form.shopId && form.settlementMonth"
          @positive-click="handleUnseal"
        >
          <template #trigger>
            <NButton class="cc-btn-danger" :loading="sealLoading">
              <template #icon><SvgIcon icon="mdi:lock-open-variant-outline" /></template>
              解封
            </NButton>
          </template>
          确定解封 {{ form.settlementMonth }} 月份？解封后该月工单可被修改。
        </NPopconfirm>
        <NButton
          v-else-if="allowSeal && form.shopId && form.settlementMonth"
          class="cc-btn-danger"
          :loading="sealLoading"
          @click="confirmSeal"
        >
          <template #icon><SvgIcon icon="mdi:lock-outline" /></template>
          封单
        </NButton>
      </template>
    </PageHeader>

    <!-- 对账配置 -->
    <div class="rc-config">
      <div class="rc-field">
        <span class="rc-field__label">门店</span>
        <NSelect
          v-model:value="form.shopId"
          :options="shopOptions"
          placeholder="请选择门店"
          clearable
          filterable
          class="rc-field__select"
        />
      </div>
      <div class="rc-field">
        <span class="rc-field__label">结算月份</span>
        <NSelect
          v-model:value="form.settlementMonth"
          :options="monthOptions"
          placeholder="请选择月份"
          clearable
          class="rc-field__month"
        />
      </div>
      <div class="rc-field">
        <span class="rc-field__label">对账表</span>
        <NUpload
          v-model:file-list="fileList"
          :max="1"
          accept=".xlsx,.xls"
          :show-file-list="false"
          :disabled="!allowReconcile"
          class="rc-upload"
        >
          <NButton :disabled="!allowReconcile">
            <template #icon><SvgIcon icon="mdi:file-excel-outline" /></template>
            选择 Excel 文件
          </NButton>
        </NUpload>
        <span class="rc-file" :class="{ 'is-empty': !fileParsed }" :title="fileList[0]?.name">
          {{ fileParsed ? fileList[0]?.name : '未选择文件' }}
        </span>
      </div>
      <NButton type="primary" :loading="loading" :disabled="loading || !allowReconcile" @click="handleReconcile">
        <template #icon><SvgIcon icon="mdi:scale-balance" /></template>
        开始对账
      </NButton>
    </div>

    <!-- 流程条四步 -->
    <div class="rc-steps">
      <div v-for="(step, idx) in steps" :key="step.key" class="rc-step" :class="{ 'is-done': step.done }">
        <span class="rc-step__index">{{ idx + 1 }}</span>
        <div class="rc-step__body">
          <div class="rc-step__title">{{ step.title }}</div>
          <div class="rc-step__value" :title="step.value">{{ step.value }}</div>
        </div>
        <span v-if="idx < steps.length - 1" class="rc-step__line" aria-hidden="true" />
      </div>
    </div>

    <template v-if="result">
      <!-- 差异汇总 7 格 -->
      <div class="rc-summary">
        <div
          v-for="cell in summaryCells"
          :key="cell.key"
          class="rc-sum-cell"
          :class="cell.tone ? `is-${cell.tone}` : ''"
        >
          <div class="rc-sum-cell__label">{{ cell.label }}</div>
          <div class="cc-num rc-sum-cell__value">{{ cell.value }}</div>
          <div class="rc-sum-cell__sub">{{ cell.sub }}</div>
        </div>
      </div>
      <div v-if="result.summary.reworkExcludedCount > 0 || result.summary.voidedCount > 0" class="rc-note">
        <SvgIcon icon="mdi:information-outline" class="text-14px" />
        <span>
          <template v-if="result.summary.reworkExcludedCount > 0">
            已排除返工 {{ result.summary.reworkExcludedCount }} 条（{{
              formatPaintCount(result.summary.reworkExcludedPaintCount)
            }}
            幅）
          </template>
          <template v-if="result.summary.reworkExcludedCount > 0 && result.summary.voidedCount > 0">·</template>
          <template v-if="result.summary.voidedCount > 0">
            已作废 {{ result.summary.voidedCount }} 条（不计入对账）
          </template>
        </span>
      </div>

      <!-- 结果明细 -->
      <div class="rc-result">
        <div class="rc-result__head">
          <StatusTabs v-model="filterType" :items="tabItems" />
          <div class="rc-result__filters">
            <NInput v-model:value="searchKeyword" placeholder="搜索工单号或车牌号" clearable class="rc-search">
              <template #prefix><SvgIcon icon="mdi:magnify" class="text-16px" /></template>
            </NInput>
            <NSelect v-model:value="statusFilter" :options="statusOptions" placeholder="状态筛选" class="rc-status" />
          </div>
        </div>

        <DataTableCard>
          <NDataTable
            :columns="columns"
            :data="filteredItems"
            :loading="loading"
            :bordered="false"
            :single-line="false"
            size="small"
            :scroll-x="1080"
            :row-class-name="(row: ReconcileItem) => `rc-row-${row.type}`"
            class="rc-table"
          >
            <template #empty>
              <EmptyState
                v-if="filterType === 'duplicate' && result.summary.duplicateCount === 0"
                title="没有重复行"
                description="Excel 中每张工单只出现一次"
                icon="mdi:check-decagram-outline"
              />
              <EmptyState
                v-else
                title="暂无对账明细"
                description="调整搜索或状态筛选条件后重试"
                icon="mdi:scale-balance"
              />
            </template>
          </NDataTable>
        </DataTableCard>

        <div class="rc-result__foot">
          <div class="rc-result__meta">
            <span>
              批次
              <b class="cc-num">{{ batchNo }}</b>
            </span>
            <span>生成时间 {{ reconcileTimeText }}</span>
            <span>
              差异构成：金额不一致 {{ result.summary.diffCount }} · Excel 有系统无
              {{ result.summary.missingInSystemCount }} · 系统有 Excel 无 {{ result.summary.extraInSystemCount }}
            </span>
          </div>
          <NButton size="small" class="cc-btn-soft" @click="exportResult(true)">
            <template #icon><SvgIcon icon="mdi:tray-arrow-down" /></template>
            导出差异明细
          </NButton>
        </div>
      </div>
    </template>

    <div v-else class="rc-empty">
      <EmptyState
        title="还没有对账结果"
        :description="
          isSealed
            ? '该门店该月份已封单，可直接重新对账核对账实差异'
            : '选择门店与结算月份，上传 Excel 对账表后点击「开始对账」'
        "
        icon="mdi:scale-balance"
      />
    </div>

    <WorkOrderDetailModal v-model:show="showDetail" :order="currentOrder" />
  </div>
</template>

<style scoped>
.rc-page {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-height: 500px;
}

.rc-strong {
  color: var(--w-ink);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.rc-strong.is-danger {
  color: var(--w-red);
}

/* 配置栏 */
.rc-config {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 14px;
  padding: 12px 14px;
  border: 1px solid var(--w-line);
  border-radius: 14px;
  background: var(--w-surf);
}

.rc-field {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.rc-field__label {
  flex-shrink: 0;
  color: var(--w-ink3);
  font-size: 12.5px;
  font-weight: 600;
}

.rc-field__select {
  width: 168px;
}

.rc-field__month {
  width: 132px;
}

.rc-file {
  max-width: 170px;
  overflow: hidden;
  color: var(--w-ink2);
  font-size: 12.5px;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.rc-file.is-empty {
  color: var(--w-ink4);
}

/* 流程条 */
.rc-steps {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
  padding: 12px 16px;
  border: 1px solid var(--w-line);
  border-radius: 14px;
  background: var(--w-surf);
}

.rc-step {
  position: relative;
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.rc-step__index {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 999px;
  background: var(--w-tag-bg);
  color: var(--w-ink3);
  font-family: var(--w-font-num);
  font-size: 12px;
  font-weight: 700;
}

.rc-step.is-done .rc-step__index {
  background: var(--w-blue);
  color: var(--w-on-blue);
}

.rc-step__body {
  min-width: 0;
  padding-right: 14px;
}

.rc-step__title {
  color: var(--w-ink3);
  font-size: 11.5px;
  font-weight: 600;
}

.rc-step__value {
  overflow: hidden;
  color: var(--w-ink);
  font-size: 12.5px;
  font-weight: 600;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.rc-step__line {
  position: absolute;
  top: 50%;
  right: 4px;
  width: 6px;
  height: 1px;
  background: var(--w-line2);
}

/* 汇总 7 格 */
.rc-summary {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 8px;
}

.rc-sum-cell {
  min-width: 0;
  padding: 10px 12px;
  border: 1px solid var(--w-line);
  border-radius: 12px;
  background: var(--w-surf);
}

.rc-sum-cell__label {
  overflow: hidden;
  color: var(--w-ink3);
  font-size: 11.5px;
  font-weight: 600;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.rc-sum-cell__value {
  margin-top: 2px;
  color: var(--w-ink);
  font-family: var(--w-font-num);
  font-size: 22px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  line-height: 1.25;
}

.rc-sum-cell__sub {
  margin-top: 1px;
  overflow: hidden;
  color: var(--w-ink4);
  font-size: 11px;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.rc-sum-cell.is-danger .rc-sum-cell__value {
  color: var(--w-red);
}

.rc-sum-cell.is-ok .rc-sum-cell__value {
  color: var(--w-green-t);
}

.rc-sum-cell.is-warn .rc-sum-cell__value {
  color: var(--w-orange-t);
}

.rc-note {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 12px;
  border-radius: 10px;
  background: var(--w-table-head);
  color: var(--w-ink3);
  font-size: 12.5px;
}

/* 结果 */
.rc-result__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 14px;
  margin-bottom: 10px;
}

.rc-result__filters {
  display: flex;
  align-items: center;
  gap: 8px;
}

.rc-search {
  width: 220px;
}

.rc-status {
  width: 132px;
}

.rc-result__foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
  margin-top: 10px;
  color: var(--w-ink3);
  font-size: 12px;
}

.rc-result__meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 16px;
}

.rc-result__meta b {
  color: var(--w-ink);
  font-weight: 700;
}

.rc-empty {
  padding: 34px 16px;
  border: 1px dashed var(--w-line2);
  border-radius: 14px;
  background: var(--w-surf);
}

/* 表格（render 函数单元格与行样式） */
.rc-table :deep(.rc-cell) {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.rc-table :deep(.rc-cell__main) {
  overflow: hidden;
  color: var(--w-ink);
  font-size: 13px;
  font-weight: 700;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.rc-table :deep(.rc-cell__sub) {
  overflow: hidden;
  color: var(--w-ink4);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.rc-table :deep(.rc-result-cell) {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}

.rc-table :deep(.rc-actions) {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
}

.rc-table :deep(.rc-dash) {
  color: var(--w-ink4);
}

.rc-table :deep(.rc-muted) {
  color: var(--w-ink4);
  font-size: 12px;
}

.rc-table :deep(.cc-num-right.is-positive) {
  color: var(--w-blue);
}

.rc-table :deep(tr.rc-row-diff > td:first-child),
.rc-table :deep(tr.rc-row-missing_in_system > td:first-child),
.rc-table :deep(tr.rc-row-extra_in_system > td:first-child),
.rc-table :deep(tr.rc-row-duplicate > td:first-child) {
  box-shadow: inset 3px 0 0 var(--w-line2);
}

.rc-table :deep(tr.rc-row-diff > td:first-child) {
  box-shadow: inset 3px 0 0 var(--w-red);
}

.rc-table :deep(tr.rc-row-diff > td) {
  background: var(--w-red-50);
}

.rc-table :deep(tr.rc-row-missing_in_system > td:first-child),
.rc-table :deep(tr.rc-row-extra_in_system > td:first-child),
.rc-table :deep(tr.rc-row-duplicate > td:first-child) {
  box-shadow: inset 3px 0 0 var(--w-orange);
}

.rc-table :deep(tr.rc-row-missing_in_system > td),
.rc-table :deep(tr.rc-row-extra_in_system > td),
.rc-table :deep(tr.rc-row-duplicate > td) {
  background: var(--w-orange-50);
}

.rc-table :deep(tr.rc-row-voided > td) {
  color: var(--w-ink4);
}

@media (max-width: 1280px) {
  .rc-summary {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
}

@media (max-width: 1024px) {
  .rc-steps {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
