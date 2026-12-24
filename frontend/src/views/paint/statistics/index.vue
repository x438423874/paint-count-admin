<script setup lang="ts">
import { computed, h, nextTick, onMounted, ref } from 'vue';
import { NButton, NDataTable, NDatePicker, NDropdown, NPopover, NSelect } from 'naive-ui';
import {
  exportStatisticsCsv,
  exportStatisticsExcel,
  exportStatisticsPdf,
  fetchLatestSettlementMonth,
  fetchStatisticsDashboard,
  fetchWorkOrderPage
} from '@/service/api';
import type { PaintWorkOrder } from '@/service/api/paint';
import { useEcharts } from '@/hooks/common/echarts';
import type { ECOption } from '@/hooks/common/echarts';
import { useShopOptions } from '@/hooks/business/use-shop-options';
import { canExportStatistics } from '@/utils/permission';
import { getChartPalette } from '@/utils/chart';
import { formatPaintCount } from '@/utils/paint-count';
import EmptyState from '@/components/common/EmptyState.vue';
import DataTableCard from '@/components/paint/DataTableCard.vue';
import OrderStatusPill from '@/components/paint/OrderStatusPill.vue';
import PageHeader from '@/components/paint/PageHeader.vue';
import SegmentedBar from '@/components/paint/SegmentedBar.vue';
import StatusTabs from '@/components/paint/StatusTabs.vue';

const { shops, ensureShops } = useShopOptions();
const selectedShopId = ref<string | null>(null);
const selectedSettlementMonth = ref<string | null>(null);

const monthlyData = ref<any[]>([]);
const shopComparison = ref<any[]>([]);
const yearOverview = ref<any[]>([]);
const categoryBreakdown = ref<any[]>([]);
const overview = ref<any>(null);
const orderRecords = ref<PaintWorkOrder[]>([]);
const orderTotal = ref(0);
const loading = ref(false);
const updatedAt = ref('');

const allowExport = computed(() => canExportStatistics());

const shopOptions = computed(() => shops.value.map(s => ({ label: s.name, value: s.id })));
const shopLabel = computed(() => {
  if (!selectedShopId.value) return '全部门店';
  return shops.value.find(s => s.id === selectedShopId.value)?.name || '全部门店';
});

function fmtInt(v: any) {
  return Number(v || 0).toLocaleString('zh-CN');
}

onMounted(async () => {
  await ensureShops();
  const { data: latestMonth } = await fetchLatestSettlementMonth();
  selectedSettlementMonth.value =
    latestMonth || `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}`;
  await loadAllData();
});

function onMonthChange(val: string | undefined) {
  selectedSettlementMonth.value = val || null;
  loadAllData();
}

async function loadAllData() {
  loading.value = true;
  try {
    const params: { settlementMonth?: string; shopId?: string; year?: number } = {};
    if (selectedSettlementMonth.value) {
      params.settlementMonth = selectedSettlementMonth.value;
      params.year = Number.parseInt(selectedSettlementMonth.value.split('-')[0], 10);
    }
    if (selectedShopId.value) params.shopId = selectedShopId.value;

    // 单次请求拿齐全部统计（monthly / comparison / overview / category / yearOverview）
    const [{ data, error }, pageRes] = await Promise.all([
      fetchStatisticsDashboard(params),
      fetchWorkOrderPage({
        current: 1,
        size: 200,
        settlementMonth: selectedSettlementMonth.value || undefined,
        shopId: selectedShopId.value || undefined
      }).catch(() => ({ data: null as any, error: null as any }))
    ]);

    monthlyData.value = !error && data ? data.monthly || [] : [];
    shopComparison.value = !error && data ? data.comparison || [] : [];
    yearOverview.value = !error && data ? data.yearOverview || [] : [];
    categoryBreakdown.value = !error && data ? data.category || [] : [];
    overview.value = !error && data ? data.overview || null : null;

    const pageData: any = !pageRes?.error ? pageRes?.data : null;
    orderRecords.value = pageData?.records || [];
    orderTotal.value = Number(pageData?.total || 0);

    updatedAt.value = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });

    // 更新图表
    await nextTick();
    updateDailyChart();
    updateStatusChart();
  } finally {
    loading.value = false;
  }
}

// ==================== 汇总指标 ====================

const totalStats = computed(() => {
  const totalOrders = monthlyData.value.reduce((s, d) => s + Number(d.totalOrders || 0), 0);
  const totalPaintCount = monthlyData.value.reduce((s, d) => s + Number(d.totalPaintCount || 0), 0);
  const totalVehicles = monthlyData.value.reduce((s, d) => s + Number(d.totalVehicles || 0), 0);
  const pendingOrders = monthlyData.value.reduce((s, d) => s + Number(d.pendingOrders || 0), 0);
  const pendingPaintCount = monthlyData.value.reduce((s, d) => s + Number(d.pendingPaintCount || 0), 0);
  const pendingVehicles = monthlyData.value.reduce((s, d) => s + Number(d.pendingVehicles || 0), 0);
  const auditedOrders = monthlyData.value.reduce((s, d) => s + Number(d.auditedOrders || 0), 0);
  const auditedPaintCount = monthlyData.value.reduce((s, d) => s + Number(d.auditedPaintCount || 0), 0);
  const auditedVehicles = monthlyData.value.reduce((s, d) => s + Number(d.auditedVehicles || 0), 0);
  const reworkOrders = monthlyData.value.reduce((s, d) => s + Number(d.reworkOrders || 0), 0);
  const reworkPaintCount = monthlyData.value.reduce((s, d) => s + Number(d.reworkPaintCount || 0), 0);
  const reworkVehicles = monthlyData.value.reduce((s, d) => s + Number(d.reworkVehicles || 0), 0);
  const local = {
    totalOrders,
    totalPaintCount,
    totalVehicles,
    shopCount: monthlyData.value.length,
    avgPaintPerVehicle: totalVehicles > 0 ? Number((totalPaintCount / totalVehicles).toFixed(2)) : 0,
    avgPaintPerOrder: totalOrders > 0 ? Number((totalPaintCount / totalOrders).toFixed(2)) : 0,
    pendingOrders,
    pendingPaintCount,
    pendingVehicles,
    auditedOrders,
    auditedPaintCount,
    auditedVehicles,
    reworkOrders,
    reworkPaintCount,
    reworkVehicles
  };
  // 服务端 overview 已提供派生指标（审核率、结算率、已结算、异常等），避免前端再算一遍
  return overview.value ? { ...local, ...overview.value } : local;
});

const metrics = computed(() => [
  { label: '门店', value: fmtInt(totalStats.value.shopCount), unit: '家' },
  { label: '车辆', value: fmtInt(totalStats.value.totalVehicles), unit: '台' },
  { label: '工单', value: fmtInt(totalStats.value.totalOrders), unit: '单' },
  { label: '台均', value: formatPaintCount(totalStats.value.avgPaintPerVehicle), unit: '幅/台' },
  { label: '单均', value: formatPaintCount(totalStats.value.avgPaintPerOrder), unit: '幅/单' }
]);

/** 审核率：分母为总工单数（auditRate = auditedOrders / totalOrders，含已结算与异常） */
const auditRatePercent = computed(() => {
  const total = Number(totalStats.value.totalOrders || 0);
  if (!total) return 0;
  const rate = totalStats.value.auditRate ?? Number(totalStats.value.auditedOrders || 0) / total;
  return Math.round(Number(rate) * 100);
});

/** 结算率：分母为总工单数（settlementRate = settledOrders / totalOrders） */
const settleRatePercent = computed(() => {
  const total = Number(totalStats.value.totalOrders || 0);
  if (!total) return 0;
  const rate = totalStats.value.settlementRate ?? Number(totalStats.value.settledOrders || 0) / total;
  return Math.round(Number(rate) * 100);
});

/** 状态构成（互斥四段，按幅数）：已结算 / 已审核未结算 / 待审核 / 异常 */
const statusSegments = computed(() => {
  const palette = getChartPalette();
  const s = totalStats.value;
  const settledPaint = Math.max(0, Number(s.settledPaintCount || 0));
  const abnormalPaint = Math.max(0, Number(s.abnormalPaintCount || 0));
  const auditedPaint = Math.max(0, Number(s.auditedPaintCount || 0));
  const auditedUnsettledPaint = Math.max(0, auditedPaint - settledPaint - abnormalPaint);
  const pendingPaint = Math.max(0, Number(s.pendingPaintCount || 0));

  const settledOrders = Math.max(0, Number(s.settledOrders || 0));
  const abnormalOrders = Math.max(0, Number(s.abnormalOrders || 0));
  const auditedOrders = Math.max(0, Number(s.auditedOrders || 0));
  const auditedUnsettledOrders = Math.max(0, auditedOrders - settledOrders - abnormalOrders);
  const pendingOrders = Math.max(0, Number(s.pendingOrders || 0));

  return [
    { key: 'settled', label: '已结算', value: settledPaint, orders: settledOrders, color: palette.success },
    {
      key: 'audited',
      label: '已审核未结算',
      value: auditedUnsettledPaint,
      orders: auditedUnsettledOrders,
      color: palette.primary
    },
    { key: 'pending', label: '待审核', value: pendingPaint, orders: pendingOrders, color: palette.warning },
    { key: 'abnormal', label: '异常', value: abnormalPaint, orders: abnormalOrders, color: palette.error }
  ];
});

// ==================== 图表 ====================

/** 每日幅数（跨门店汇总） */
const dailySeries = computed(() => {
  const map = new Map<string, number>();
  monthlyData.value.forEach(shop => {
    (shop.dailyStats || []).forEach((d: any) => {
      map.set(d.date, (map.get(d.date) || 0) + Number(d.paintCount || 0));
    });
  });
  return [...map.entries()]
    .map(([date, paintCount]) => ({ date, paintCount: Number(paintCount.toFixed(2)) }))
    .sort((a, b) => a.date.localeCompare(b.date));
});

const peakStat = computed(() => {
  const list = dailySeries.value;
  if (!list.length) return { date: '', value: 0 };
  const peak = list.reduce<{ date: string; paintCount: number }>(
    (max, cur) => (cur.paintCount > max.paintCount ? cur : max),
    list[0]
  );
  return { date: peak.date, value: peak.paintCount };
});

const peakIndex = ref(-1);

const { domRef: dailyChartRef, updateOptions: updateDailyChartOptions } = useEcharts((): ECOption => {
  const palette = getChartPalette();
  return {
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      valueFormatter: (val: any) => `${Number(val).toFixed(1)} 幅`
    },
    grid: { left: 8, right: 16, top: 28, bottom: 8, containLabel: true },
    xAxis: {
      type: 'category',
      data: [] as string[],
      axisLine: { lineStyle: { color: palette.splitLine } },
      axisTick: { show: false },
      axisLabel: { color: palette.axis, fontSize: 11 }
    },
    yAxis: {
      type: 'value',
      name: '幅数',
      nameTextStyle: { color: palette.axis, fontSize: 11 },
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { color: palette.axis, fontSize: 11 },
      splitLine: { lineStyle: { color: palette.splitLine } }
    },
    series: [
      {
        name: '幅数',
        type: 'bar',
        barMaxWidth: 22,
        itemStyle: { color: palette.primary, borderRadius: [4, 4, 0, 0] },
        label: {
          show: true,
          position: 'top',
          color: palette.text,
          fontSize: 11,
          fontWeight: 700,
          formatter: (p: any) => (p.dataIndex === (p.seriesIndex === 0 ? peakIndex.value : -1) ? `${p.value}` : '')
        },
        data: [] as number[]
      }
    ]
  };
});

function updateDailyChart() {
  const list = dailySeries.value;
  if (!list.length) return;
  const peak = peakStat.value;
  peakIndex.value = list.findIndex(d => d.date === peak.date);
  updateDailyChartOptions(opts => {
    const xAxis = (Array.isArray(opts.xAxis) ? opts.xAxis[0] : opts.xAxis)!;
    (xAxis as { data: string[] }).data = list.map(d => d.date.slice(5));
    const series = opts.series as unknown as { data: number[] }[];
    series[0].data = list.map(d => d.paintCount);
    return opts;
  });
}

const { domRef: statusChartRef, updateOptions: updateStatusChartOptions } = useEcharts((): ECOption => {
  const palette = getChartPalette();
  return {
    tooltip: { trigger: 'item', formatter: '{b}：{c} 幅（{d}%）' },
    legend: {
      bottom: 0,
      icon: 'circle',
      itemWidth: 8,
      itemHeight: 8,
      itemGap: 14,
      textStyle: { color: palette.axis, fontSize: 11 }
    },
    series: [
      {
        type: 'pie',
        radius: ['56%', '78%'],
        center: ['50%', '46%'],
        avoidLabelOverlap: true,
        itemStyle: { borderColor: palette.border, borderWidth: 2 },
        label: { show: false },
        emphasis: { scale: true, scaleSize: 4 },
        data: [] as { name: string; value: number; itemStyle: { color: string } }[]
      }
    ]
  };
});

function updateStatusChart() {
  const palette = getChartPalette();
  const data = statusSegments.value
    .map(seg => ({
      name: seg.label,
      value: Number(seg.value.toFixed(2)),
      itemStyle: { color: seg.color }
    }))
    .filter(d => d.value > 0);
  updateStatusChartOptions(opts => {
    const series = opts.series as unknown as { data: unknown[] }[];
    series[0].data = data.length ? data : [{ name: '暂无数据', value: 0, itemStyle: { color: palette.splitLine } }];
    return opts;
  });
}

// ==================== 明细页签 ====================

type DetailTab = 'shop' | 'category' | 'customer' | 'order';
const detailTab = ref<DetailTab>('shop');
const detailTabs = [
  { key: 'shop', label: '按门店' },
  { key: 'category', label: '按部位' },
  { key: 'customer', label: '按客户' },
  { key: 'order', label: '按工单' }
];

const shopRows = computed(() =>
  [...shopComparison.value]
    .sort((a, b) => Number(b.totalPaintCount || 0) - Number(a.totalPaintCount || 0))
    .slice(0, 5)
    .map(row => ({
      shopId: row.shopId || '',
      shopName: row.shopName || '—',
      shopCode: row.shopCode || '',
      totalOrders: Number(row.totalOrders || 0),
      totalVehicles: Number(row.totalVehicles || 0),
      totalPaintCount: Number(row.totalPaintCount || 0),
      avgPaintPerVehicle: Number(row.avgPaintPerVehicle || 0),
      pendingOrders: Number(row.pendingOrders || 0)
    }))
);

const categoryTotalPaint = computed(() =>
  categoryBreakdown.value.reduce((s, d) => s + Number(d.totalPaintCount || 0), 0)
);

const categoryRows = computed(() =>
  [...categoryBreakdown.value]
    .sort((a, b) => Number(b.totalPaintCount || 0) - Number(a.totalPaintCount || 0))
    .slice(0, 5)
    .map(row => ({
      categoryName: row.categoryName || '—',
      totalCount: Number(row.totalCount || 0),
      totalPaintCount: Number(row.totalPaintCount || 0),
      ratio: categoryTotalPaint.value > 0 ? Number(row.totalPaintCount || 0) / categoryTotalPaint.value : 0
    }))
);

interface CustomerRow {
  customerName: string;
  orders: number;
  vehicles: number;
  paintCount: number;
}

/** 按客户聚合：与统计口径一致——跳过返工 / 作废；调整单只计幅数不计单数 / 车辆 */
const customerRows = computed<CustomerRow[]>(() => {
  const map = new Map<string, { orders: number; plates: Set<string>; paintCount: number }>();
  orderRecords.value.forEach(o => {
    if (o.status === 'VOID' || o.isRework) return;
    const key = (o.customerName || '').trim() || '未填写客户';
    const entry = map.get(key) || { orders: 0, plates: new Set<string>(), paintCount: 0 };
    const paint = Number(o.totalPaintCount || 0);
    entry.paintCount += paint;
    if (!o.isAdjustment) {
      entry.orders += 1;
      if (o.plateNumber) entry.plates.add(o.plateNumber);
    }
    map.set(key, entry);
  });
  return [...map.entries()]
    .map(([customerName, v]) => ({
      customerName,
      orders: v.orders,
      vehicles: v.plates.size,
      paintCount: Number(v.paintCount.toFixed(2))
    }))
    .sort((a, b) => b.paintCount - a.paintCount)
    .slice(0, 5);
});

const orderRows = computed(() =>
  [...orderRecords.value].sort((a, b) => String(b.orderDate || '').localeCompare(String(a.orderDate || ''))).slice(0, 5)
);

const numCell = (val: number, negativeRed = false) =>
  h('span', { class: negativeRed && val < 0 ? 'cc-num-right is-negative' : 'cc-num-right' }, formatPaintCount(val));

const detailColumns = computed(() => {
  switch (detailTab.value) {
    case 'shop':
      return [
        {
          key: 'shopName',
          title: '门店',
          minWidth: 160,
          render: (row: any) =>
            h('div', { class: 'st-cell' }, [
              h('span', { class: 'st-cell__main' }, row.shopName),
              row.shopCode ? h('span', { class: 'st-cell__sub' }, row.shopCode) : null
            ])
        },
        {
          key: 'totalOrders',
          title: '工单数',
          width: 90,
          align: 'right' as const,
          render: (r: any) => numCell(r.totalOrders)
        },
        {
          key: 'totalVehicles',
          title: '车辆数',
          width: 90,
          align: 'right' as const,
          render: (r: any) => numCell(r.totalVehicles)
        },
        {
          key: 'totalPaintCount',
          title: '幅数',
          width: 110,
          align: 'right' as const,
          render: (r: any) => numCell(r.totalPaintCount, true)
        },
        {
          key: 'avgPaintPerVehicle',
          title: '台均',
          width: 100,
          align: 'right' as const,
          render: (r: any) => h('span', { class: 'cc-num-right' }, formatPaintCount(r.avgPaintPerVehicle))
        },
        {
          key: 'pendingOrders',
          title: '待审核',
          width: 90,
          align: 'right' as const,
          render: (r: any) => numCell(r.pendingOrders)
        }
      ];
    case 'category':
      return [
        { key: 'categoryName', title: '部位', minWidth: 180, ellipsis: { tooltip: true } },
        {
          key: 'totalCount',
          title: '次数',
          width: 100,
          align: 'right' as const,
          render: (r: any) => numCell(r.totalCount)
        },
        {
          key: 'totalPaintCount',
          title: '幅数',
          width: 120,
          align: 'right' as const,
          render: (r: any) => numCell(r.totalPaintCount, true)
        },
        {
          key: 'ratio',
          title: '占比',
          width: 110,
          align: 'right' as const,
          render: (r: any) => h('span', { class: 'cc-num-right' }, `${Math.round(r.ratio * 100)}%`)
        }
      ];
    case 'customer':
      return [
        { key: 'customerName', title: '客户', minWidth: 180, ellipsis: { tooltip: true } },
        { key: 'orders', title: '工单数', width: 100, align: 'right' as const, render: (r: any) => numCell(r.orders) },
        {
          key: 'vehicles',
          title: '车辆数',
          width: 100,
          align: 'right' as const,
          render: (r: any) => numCell(r.vehicles)
        },
        {
          key: 'paintCount',
          title: '幅数',
          width: 120,
          align: 'right' as const,
          render: (r: any) => numCell(r.paintCount, true)
        }
      ];
    default:
      return [
        {
          key: 'order',
          title: '工单',
          minWidth: 200,
          render: (row: PaintWorkOrder) =>
            h('div', { class: 'st-cell' }, [
              h('span', { class: 'st-cell__main' }, row.plateNumber || '未填写车牌'),
              h('span', { class: 'st-cell__sub' }, row.orderNo || '—')
            ])
        },
        {
          key: 'shopName',
          title: '门店',
          minWidth: 140,
          ellipsis: { tooltip: true },
          render: (r: any) => r.shopName || '—'
        },
        { key: 'orderDate', title: '日期', width: 110, render: (r: any) => String(r.orderDate || '').slice(0, 10) },
        {
          key: 'totalPaintCount',
          title: '幅数',
          width: 100,
          align: 'right' as const,
          render: (r: any) => numCell(Number(r.totalPaintCount || 0), true)
        },
        {
          key: 'status',
          title: '状态',
          width: 100,
          render: (row: PaintWorkOrder) => h(OrderStatusPill, { status: row.status })
        }
      ];
  }
});

const detailData = computed(() => {
  switch (detailTab.value) {
    case 'shop':
      return shopRows.value;
    case 'category':
      return categoryRows.value;
    case 'customer':
      return customerRows.value;
    default:
      return orderRows.value;
  }
});

/** 明细页脚合计（与工单列表 / 统计口径一致） */
const detailSummary = computed(() => {
  const s = totalStats.value;
  if (detailTab.value === 'shop') {
    return `共 ${fmtInt(s.shopCount)} 家门店（按幅数前 5）· 合计 ${fmtInt(s.totalOrders)} 单 / ${formatPaintCount(s.totalPaintCount)} 幅`;
  }
  if (detailTab.value === 'category') {
    return `共 ${fmtInt(categoryBreakdown.value.length)} 个部位（按幅数前 5）· 部位合计 ${formatPaintCount(categoryTotalPaint.value)} 幅`;
  }
  if (detailTab.value === 'customer') {
    const truncated = orderTotal.value > orderRecords.value.length;
    return `按客户幅数前 5 · 全月合计 ${fmtInt(s.totalOrders)} 单 / ${formatPaintCount(s.totalPaintCount)} 幅${truncated ? ` · 客户聚合基于最近 ${orderRecords.value.length} 单` : ''}`;
  }
  return `最近 5 单 · 全月合计 ${fmtInt(s.totalOrders)} 单 / ${formatPaintCount(s.totalPaintCount)} 幅`;
});

const emptyText = computed(() => {
  switch (detailTab.value) {
    case 'shop':
      return '暂无门店统计数据';
    case 'category':
      return '暂无部位统计数据';
    case 'customer':
      return '当月暂无可聚合的工单';
    default:
      return '当月暂无工单';
  }
});

// ==================== 导出 ====================

const exporting = ref(false);
const exportOptions = [
  { label: 'CSV 明细', key: 'csv' },
  { label: 'Excel 汇总（含图表）', key: 'excel' },
  { label: 'PDF 结算单', key: 'pdf' }
];

function triggerDownload(data: any, filename: string, mime: string) {
  const blob = data instanceof Blob ? data : new Blob([data], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

async function handleExport(key: string) {
  if (!allowExport.value) {
    window.$message?.warning('无权限导出统计数据');
    return;
  }
  if (!selectedSettlementMonth.value) {
    window.$message?.warning('请先选择结算月');
    return;
  }
  if (exporting.value) return;
  exporting.value = true;
  const month = selectedSettlementMonth.value;
  const shopId = selectedShopId.value || undefined;
  try {
    if (key === 'csv') {
      const { data, error } = await exportStatisticsCsv(month, shopId);
      if (error || !data) return;
      triggerDownload(data, `幅数统计_${month}.csv`, 'text/csv;charset=utf-8;');
      window.$message?.success('CSV 明细导出成功');
    } else if (key === 'excel') {
      const { data, error } = await exportStatisticsExcel(month, shopId);
      if (error || !data) return;
      triggerDownload(
        data,
        `幅数统计_${month}.xlsx`,
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      window.$message?.success('Excel 汇总导出成功');
    } else {
      const { data, error } = await exportStatisticsPdf(month, shopId);
      if (error || !data) return;
      triggerDownload(data, `幅数统计_${month}.pdf`, 'application/pdf');
      window.$message?.success('PDF 结算单导出成功');
    }
  } finally {
    exporting.value = false;
  }
}
</script>

<template>
  <div class="st-page">
    <PageHeader icon="mdi:chart-bar" title="幅数统计">
      <template #sub>
        {{ shopLabel }} · 结算月 {{ selectedSettlementMonth || '—' }} · 共
        <b class="st-strong">{{ fmtInt(totalStats.totalOrders) }}</b>
        单 /
        <b class="st-strong">{{ formatPaintCount(totalStats.totalPaintCount) }}</b>
        幅
        <template v-if="updatedAt">· 数据更新于 {{ updatedAt }}</template>
      </template>
      <template #actions>
        <NSelect
          v-model:value="selectedShopId"
          :options="shopOptions"
          placeholder="全部门店"
          clearable
          class="st-shop"
          @update:value="loadAllData"
        />
        <NDatePicker
          :formatted-value="selectedSettlementMonth || undefined"
          type="month"
          value-format="yyyy-MM"
          placeholder="结算月"
          clearable
          class="st-month"
          @update:formatted-value="onMonthChange"
        />
        <NButton :loading="loading" @click="loadAllData">
          <template #icon><SvgIcon icon="mdi:refresh" /></template>
          刷新
        </NButton>
        <NDropdown
          v-if="allowExport"
          trigger="click"
          :options="exportOptions"
          :disabled="exporting"
          @select="handleExport"
        >
          <NButton type="primary" :loading="exporting">
            <template #icon><SvgIcon icon="mdi:tray-arrow-down" /></template>
            导出
          </NButton>
        </NDropdown>
      </template>
    </PageHeader>

    <!-- 主面板 -->
    <section class="st-panel">
      <div class="st-panel__main">
        <div class="st-hero">
          <div class="st-hero__label">总喷漆幅数</div>
          <div class="st-hero__num">
            <span class="cc-num">{{ formatPaintCount(totalStats.totalPaintCount) }}</span>
            <small>幅</small>
          </div>
          <div class="st-hero__meta">
            {{ shopLabel }} · {{ selectedSettlementMonth || '—' }} · 含调整单与异常工单，返工单不计
          </div>
        </div>
        <div class="st-metrics">
          <div v-for="m in metrics" :key="m.label" class="st-metric">
            <div class="st-metric__label">{{ m.label }}</div>
            <div class="st-metric__value">
              {{ m.value }}
              <small>{{ m.unit }}</small>
            </div>
          </div>
        </div>
      </div>

      <div class="st-compose">
        <div class="st-compose__head">
          <div>
            <div class="st-compose__title">状态构成</div>
            <div class="st-compose__sub">按幅数互斥分段 · 四段相加等于总幅数</div>
          </div>
          <div class="st-rates">
            <div class="st-rate">
              <span class="st-rate__label">审核率</span>
              <b class="cc-num st-rate__value">{{ auditRatePercent }}%</b>
              <span class="cc-num st-rate__sub">
                {{ fmtInt(totalStats.auditedOrders) }}/{{ fmtInt(totalStats.totalOrders) }}
              </span>
            </div>
            <div class="st-rate">
              <span class="st-rate__label">结算率</span>
              <b class="st-rate__value cc-num">{{ settleRatePercent }}%</b>
              <span class="st-rate__sub cc-num">
                {{ fmtInt(totalStats.settledOrders) }}/{{ fmtInt(totalStats.totalOrders) }}
              </span>
            </div>
          </div>
        </div>
        <SegmentedBar :segments="statusSegments" :formatter="formatPaintCount" />
      </div>
    </section>

    <!-- 图表 2 张 -->
    <div class="st-charts">
      <section class="st-card">
        <div class="st-card__head">
          <span class="st-card__title">每日幅数趋势</span>
          <span class="st-card__extra">
            峰值 {{ peakStat.date ? peakStat.date.slice(5) : '—' }} · {{ formatPaintCount(peakStat.value) }} 幅
          </span>
        </div>
        <div ref="dailyChartRef" class="st-chart"></div>
      </section>
      <section class="st-card">
        <div class="st-card__head">
          <span class="st-card__title">状态构成</span>
          <span class="st-card__extra">已结算 / 已审核未结算 / 待审核 / 异常</span>
        </div>
        <div ref="statusChartRef" class="st-chart"></div>
      </section>
    </div>

    <!-- 明细 -->
    <section class="st-detail">
      <div class="st-detail__head">
        <StatusTabs v-model="detailTab" :items="detailTabs" />
        <span class="st-detail__hint">每张表展示前 5 行，合计取全月口径</span>
      </div>
      <DataTableCard>
        <NDataTable
          :columns="detailColumns"
          :data="detailData"
          :loading="loading"
          size="small"
          :bordered="false"
          :single-line="false"
          :pagination="false"
          :row-key="(row: any) => row.shopId || row.categoryName || row.customerName || row.id || row.orderNo"
          :scroll-x="720"
          class="st-table"
        >
          <template #empty>
            <EmptyState :title="emptyText" description="切换门店或结算月份后重试" icon="mdi:chart-box-outline" />
          </template>
        </NDataTable>
      </DataTableCard>
      <div class="st-detail__foot">
        <span class="st-detail__summary">{{ detailSummary }}</span>
        <span class="st-detail__rule">
          口径：按结算月份归属；调整单只计总幅数；返工单展示但不计；作废单不计。
          <NPopover trigger="click" placement="top">
            <template #trigger>
              <button type="button" class="st-link">查看口径说明</button>
            </template>
            <div class="st-rules">
              <div class="st-rules__title">统计口径说明</div>
              <ol>
                <li>所有指标按结算月份（settlementMonth）归属，不按创建时间。</li>
                <li>工单数、车辆数只统计正常工单；调整单（isAdjustment）只按正负计入总幅数。</li>
                <li>异常工单（ABNORMAL）暂计入总幅数与已审核幅数，并单独标注为「异常」段。</li>
                <li>返工单（isRework）展示但不计入总幅数、工单数、车辆数与日报。</li>
                <li>作废单（VOID）完全不计入任何指标。</li>
                <li>审核率 = 已审核工单 / 总工单；结算率 = 已结算工单 / 总工单，分母均为总工单数。</li>
              </ol>
            </div>
          </NPopover>
        </span>
      </div>
    </section>
  </div>
</template>

<style scoped>
.st-page {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-height: 500px;
}

.st-strong {
  color: var(--w-ink);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.st-shop {
  width: 150px;
}

.st-month {
  width: 136px;
}

/* 主面板 */
.st-panel {
  border: 1px solid var(--w-line);
  border-radius: 14px;
  background: var(--w-surf);
}

.st-panel__main {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 20px 32px;
  padding: 18px 20px;
  border-bottom: 1px solid var(--w-line);
}

.st-hero {
  min-width: 200px;
}

.st-hero__label {
  color: var(--w-ink3);
  font-size: 12.5px;
  font-weight: 600;
}

.st-hero__num {
  display: flex;
  align-items: baseline;
  gap: 4px;
  margin-top: 2px;
  color: var(--w-ink);
  font-family: var(--w-font-num);
  font-size: 44px;
  font-weight: 700;
  line-height: 1.1;
  font-variant-numeric: tabular-nums;
}

.st-hero__num small {
  color: var(--w-ink3);
  font-size: 13px;
  font-weight: 600;
}

.st-hero__meta {
  margin-top: 4px;
  color: var(--w-ink4);
  font-size: 12px;
}

.st-metrics {
  display: flex;
  flex: 1;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 10px;
}

.st-metric {
  min-width: 96px;
  padding: 8px 12px;
  border-radius: 10px;
  background: var(--w-table-head);
}

.st-metric__label {
  color: var(--w-ink3);
  font-size: 11.5px;
  font-weight: 600;
}

.st-metric__value {
  margin-top: 2px;
  color: var(--w-ink);
  font-family: var(--w-font-num);
  font-size: 18px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  line-height: 1.3;
}

.st-metric__value small {
  margin-left: 2px;
  color: var(--w-ink4);
  font-size: 11px;
  font-weight: 500;
}

.st-compose {
  padding: 16px 20px 18px;
}

.st-compose__head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px 20px;
  margin-bottom: 12px;
}

.st-compose__title {
  color: var(--w-ink);
  font-size: 14px;
  font-weight: 700;
}

.st-compose__sub {
  margin-top: 2px;
  color: var(--w-ink4);
  font-size: 11.5px;
}

.st-rates {
  display: flex;
  gap: 20px;
}

.st-rate {
  display: flex;
  align-items: baseline;
  gap: 6px;
}

.st-rate__label {
  color: var(--w-ink3);
  font-size: 12px;
  font-weight: 600;
}

.st-rate__value {
  color: var(--w-ink);
  font-family: var(--w-font-num);
  font-size: 20px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.st-rate__sub {
  color: var(--w-ink4);
  font-family: var(--w-font-num);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

/* 图表 */
.st-charts {
  display: grid;
  grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr);
  gap: 14px;
}

.st-card {
  padding: 14px 16px 12px;
  border: 1px solid var(--w-line);
  border-radius: 14px;
  background: var(--w-surf);
}

.st-card__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}

.st-card__title {
  color: var(--w-ink);
  font-size: 14px;
  font-weight: 700;
}

.st-card__extra {
  color: var(--w-ink4);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.st-chart {
  height: 248px;
  overflow: hidden;
}

/* 明细 */
.st-detail__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 10px;
}

.st-detail__hint {
  color: var(--w-ink4);
  font-size: 12px;
}

.st-detail__foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
  margin-top: 10px;
  color: var(--w-ink3);
  font-size: 12px;
}

.st-detail__summary {
  font-variant-numeric: tabular-nums;
}

.st-detail__rule {
  color: var(--w-ink4);
}

.st-link {
  padding: 0;
  border: none;
  background: transparent;
  color: var(--w-blue);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.st-link:hover {
  color: var(--w-blue-d);
  text-decoration: underline;
}

.st-rules {
  max-width: 340px;
  color: var(--w-ink2);
  font-size: 12.5px;
  line-height: 1.7;
}

.st-rules__title {
  margin-bottom: 4px;
  color: var(--w-ink);
  font-weight: 700;
}

.st-rules ol {
  margin: 0;
  padding-left: 16px;
}

.st-table :deep(.n-data-table-td) {
  height: 46px;
}

/* render 函数单元格（子组件 DOM，需 :deep） */
.st-detail :deep(.st-cell) {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.st-detail :deep(.st-cell__main) {
  overflow: hidden;
  color: var(--w-ink);
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.st-detail :deep(.st-cell__sub) {
  overflow: hidden;
  color: var(--w-ink4);
  font-size: 11.5px;
  white-space: nowrap;
  text-overflow: ellipsis;
}

@media (max-width: 1180px) {
  .st-charts {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
