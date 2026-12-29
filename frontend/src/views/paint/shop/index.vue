<script setup lang="tsx">
import { computed, onMounted, ref } from 'vue';
import { NButton, NDataTable, NInput, NModal, NPagination, NSelect } from 'naive-ui';
import {
  applyTemplateToShop,
  deletePaintShop,
  fetchLatestSettlementMonth,
  fetchPaintShopPage,
  fetchStandardTemplateList,
  fetchStatisticsDashboard
} from '@/service/api';
import { usePaintStore } from '@/store/modules/paint';
import { buttonIcon } from '@/utils/icon-slot';
import { canEdit, canManageShop, hasRole } from '@/utils/permission';
import EmptyState from '@/components/common/EmptyState.vue';
import DataTableCard from '@/components/paint/DataTableCard.vue';
import FilterBar from '@/components/paint/FilterBar.vue';
import PageHeader from '@/components/paint/PageHeader.vue';
import RowActions from '@/components/paint/RowActions.vue';
import StatusPill from '@/components/paint/StatusPill.vue';
import StatusTabs from '@/components/paint/StatusTabs.vue';
import TagMark from '@/components/paint/TagMark.vue';
import OrderNoRulesModal from '../components/order-no-rules-modal.vue';
import ExcelTemplateBindModal from '../components/excel-template-bind-modal.vue';
import ShopOperateDrawer from './modules/shop-operate-drawer.vue';
import PriceRuleModal from './modules/price-rule-modal.vue';

// 权限控制：门店的创建/编辑/删除仅超管可操作（后端写接口同样以 isSuperAdmin 兜底）
const allowManageShop = computed(() => canManageShop());
// Excel配置/工单号规则：后端无独立权限点（仅校验在岗/门店数据范围），前端沿用可录单权限控制入口
const allowEditShop = computed(() => canEdit());
// 门店元价设置：超管和管理员可配置（后端同样校验 ROLE_SUPER / R_SUPER / ROLE_ADMIN）
const allowPriceRule = computed(() => hasRole('ROLE_SUPER', 'R_SUPER', 'ROLE_ADMIN'));

function isPriceRuleShop(row: any): boolean {
  try {
    return Boolean(row?.priceRuleConfig && JSON.parse(row.priceRuleConfig)?.enabled);
  } catch {
    return false;
  }
}

// ==================== 数据加载（门店数量少，拉全量后本地筛选 + 分页） ====================

interface ShopRow {
  id: string;
  name: string;
  code: string;
  brand: string;
  address?: string | null;
  phone?: string | null;
  status: string;
  standardTemplateId?: string | null;
  standardTemplate?: { id: string; name: string } | null;
  excelTemplateId?: string | null;
  excelTemplate?: { id: string; name: string } | null;
  createdAt?: string;
  updatedAt?: string | null;
}

const allShops = ref<ShopRow[]>([]);
const loading = ref(false);
const templates = ref<{ id: string; name: string; version: string }[]>([]);
/** 本月经营概览：shopId -> { orders, vehicles }（来自统计面板，单次请求） */
const monthStats = ref<Record<string, { orders: number; vehicles: number }>>({});
const monthLabel = ref('');

async function loadTemplates() {
  const { data, error } = await fetchStandardTemplateList();
  if (!error && data) {
    templates.value = data.map((t: any) => ({ id: t.id, name: t.name, version: t.version || '' }));
  }
}

async function loadMonthStats() {
  try {
    const { data: latest } = await fetchLatestSettlementMonth();
    const month = latest || `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}`;
    monthLabel.value = month;
    const { data, error } = await fetchStatisticsDashboard({ settlementMonth: month });
    if (!error && data) {
      const map: Record<string, { orders: number; vehicles: number }> = {};
      (data.comparison || []).forEach((c: any) => {
        map[c.shopId] = { orders: Number(c.totalOrders || 0), vehicles: Number(c.totalVehicles || 0) };
      });
      monthStats.value = map;
    }
  } catch {
    // 本月概览失败不影响门店列表
  }
}

async function loadShops() {
  loading.value = true;
  try {
    const { data, error } = await fetchPaintShopPage({ current: 1, size: 200 });
    if (!error && data) {
      allShops.value = (data.records || []) as unknown as ShopRow[];
      // 门店模板/元价设置可能变更，失效全局共享门店缓存，避免工单管理等页读到旧的 standardTemplateId
      usePaintStore().invalidateShops();
    } else {
      allShops.value = [];
    }
  } catch {
    allShops.value = [];
  } finally {
    loading.value = false;
  }
}

function refreshAll() {
  loadShops();
  loadTemplates();
  loadMonthStats();
}

onMounted(() => {
  refreshAll();
});

// ==================== 筛选与分页 ====================

type TabKey = 'ALL' | 'LINKED' | 'UNLINKED';
const activeTab = ref<TabKey>('ALL');
const keyword = ref('');
const brandFilter = ref<string | null>(null);
const templateFilter = ref<string | null>(null);
const current = ref(1);
const size = ref(10);

function hasTemplate(row: ShopRow) {
  return Boolean(row.standardTemplateId || row.standardTemplate?.id || row.standardTemplate?.name);
}

const linkedCount = computed(() => allShops.value.filter(hasTemplate).length);
const unlinkedCount = computed(() => allShops.value.length - linkedCount.value);

const brandOptions = computed(() => {
  const brands = Array.from(new Set(allShops.value.map(s => s.brand).filter(Boolean)));
  return [{ label: '全部品牌', value: '' }, ...brands.map(b => ({ label: b, value: b }))];
});

const templateOptions = computed(() => [
  { label: '全部模板', value: '' },
  { label: '已关联模板', value: '__LINKED__' },
  { label: '未关联模板', value: '__UNLINKED__' },
  ...templates.value.map(t => ({ label: t.version ? `${t.name} (v${t.version})` : t.name, value: t.id }))
]);

/** 门店编码 / 名称 / 品牌筛选后的全量结果（页签计数基于此，不受页签与模板筛选影响） */
const scopedShops = computed(() => {
  const kw = keyword.value.trim().toLowerCase();
  return allShops.value.filter(row => {
    if (kw && !`${row.name || ''} ${row.code || ''}`.toLowerCase().includes(kw)) return false;
    if (brandFilter.value && row.brand !== brandFilter.value) return false;
    return true;
  });
});

const filteredShops = computed(() =>
  scopedShops.value.filter(row => {
    if (activeTab.value === 'LINKED' && !hasTemplate(row)) return false;
    if (activeTab.value === 'UNLINKED' && hasTemplate(row)) return false;
    const tf = templateFilter.value;
    if (tf) {
      if (tf === '__LINKED__') return hasTemplate(row);
      if (tf === '__UNLINKED__') return !hasTemplate(row);
      return row.standardTemplateId === tf || row.standardTemplate?.id === tf;
    }
    return true;
  })
);

const pagedShops = computed(() => {
  const start = (current.value - 1) * size.value;
  return filteredShops.value.slice(start, start + size.value);
});

const filteredTabItems = computed(() => {
  const scoped = scopedShops.value;
  return [
    { key: 'ALL', label: '全部', count: scoped.length },
    { key: 'LINKED', label: '已关联模板', count: scoped.filter(hasTemplate).length },
    { key: 'UNLINKED', label: '未关联', count: scoped.filter(s => !hasTemplate(s)).length }
  ];
});

const hasActiveFilter = computed(
  () =>
    Boolean(keyword.value) || Boolean(brandFilter.value) || Boolean(templateFilter.value) || activeTab.value !== 'ALL'
);

function onFilterChange() {
  current.value = 1;
}

function onTabChange(key: string) {
  activeTab.value = key as TabKey;
  current.value = 1;
}

function resetFilters() {
  keyword.value = '';
  brandFilter.value = null;
  templateFilter.value = null;
  activeTab.value = 'ALL';
  current.value = 1;
}

function templateVersion(row: ShopRow) {
  const id = row.standardTemplateId || row.standardTemplate?.id;
  const tpl = templates.value.find(t => t.id === id);
  return tpl?.version ? `标准模板 v${tpl.version}` : '标准模板';
}

function monthValue(row: ShopRow, key: 'orders' | 'vehicles') {
  const stat = monthStats.value[row.id];
  return stat ? String(stat[key]) : '—';
}

// ==================== 列定义 ====================

const columns = computed(() => [
  {
    key: 'name',
    title: '门店',
    minWidth: 210,
    render: (row: ShopRow) => (
      <div class="sp-cell">
        <span class="sp-cell__main">{row.name}</span>
        <span class="sp-cell__sub">{[row.code, row.address].filter(Boolean).join(' · ') || '—'}</span>
      </div>
    )
  },
  {
    key: 'brand',
    title: '品牌',
    width: 110,
    render: (row: ShopRow) => row.brand || '—'
  },
  {
    key: 'template',
    title: '关联模板',
    minWidth: 190,
    render: (row: ShopRow) => {
      if (!hasTemplate(row) && isPriceRuleShop(row)) return <TagMark label="元价配置（无需模板）" tone="green" />;
      if (!hasTemplate(row)) return <TagMark label="未关联模板" tone="orange" />;
      return (
        <div class="sp-cell">
          <span class="sp-cell__main">{row.standardTemplate?.name || '已关联模板'}</span>
          <span class="sp-cell__sub">{templateVersion(row)}</span>
        </div>
      );
    }
  },
  {
    key: 'excelTemplate',
    title: 'Excel 模板',
    minWidth: 160,
    render: (row: ShopRow) => {
      if (!row.excelTemplateId && !row.excelTemplate?.name) return <TagMark label="未绑定" />;
      return (
        <div class="sp-cell">
          <span class="sp-cell__main">{row.excelTemplate?.name || '已绑定模板'}</span>
          <span class="sp-cell__sub">导出/导入按该模板</span>
        </div>
      );
    }
  },
  {
    key: 'vehicles',
    title: '本月车辆',
    width: 96,
    align: 'right' as const,
    render: (row: ShopRow) => <span class="cc-num-right">{monthValue(row, 'vehicles')}</span>
  },
  {
    key: 'orders',
    title: '本月工单',
    width: 96,
    align: 'right' as const,
    render: (row: ShopRow) => <span class="cc-num-right">{monthValue(row, 'orders')}</span>
  },
  {
    key: 'status',
    title: '状态',
    width: 88,
    render: (row: ShopRow) => (
      <StatusPill
        label={row.status === 'ENABLED' ? '启用' : '停用'}
        tone={row.status === 'ENABLED' ? 'green' : 'gray'}
      />
    )
  },
  {
    key: 'operate',
    title: '操作',
    width: 300,
    align: 'right' as const,
    fixed: 'right' as const,
    render: (row: ShopRow) => (
      <div class="sp-actions">
        {allowManageShop.value && !hasTemplate(row) && !isPriceRuleShop(row) && (
          <NButton size="small" type="primary" class="cc-row-main" onClick={() => openTemplateModal(row)}>
            {{
              icon: buttonIcon('mdi:link-variant'),
              default: () => '关联模板'
            }}
          </NButton>
        )}
        {allowManageShop.value && (
          <NButton size="small" quaternary class="cc-link-btn" onClick={() => openEdit(row)}>
            {{
              icon: buttonIcon('mdi:pencil'),
              default: () => '编辑'
            }}
          </NButton>
        )}
        {allowPriceRule.value && (
          <NButton size="small" type="primary" quaternary class="cc-link-btn" onClick={() => openPriceRuleModal(row)}>
            {{
              icon: buttonIcon('mdi:cash-multiple'),
              default: () => '元价设置'
            }}
          </NButton>
        )}
        {buildActionItems(row).length > 0 && (
          <RowActions items={buildActionItems(row)} onSelect={(key: string) => handleActionSelect(key, row)} />
        )}
      </div>
    )
  }
]);

// ==================== 新增 / 编辑（沿用现有抽屉） ====================

const drawerVisible = ref(false);
const operateType = ref<NaiveUI.TableOperateType>('add');
const editingData = ref<any>(null);

function handleAdd() {
  if (!allowManageShop.value) {
    window.$message?.warning('无权限新增门店');
    return;
  }
  operateType.value = 'add';
  editingData.value = null;
  drawerVisible.value = true;
}

function openEdit(row: ShopRow) {
  if (!allowManageShop.value) {
    window.$message?.warning('无权限编辑门店');
    return;
  }
  operateType.value = 'edit';
  editingData.value = row;
  drawerVisible.value = true;
}

function onSubmitted() {
  loadShops();
}

// ==================== 关联模板弹窗 ====================

const templateModal = ref({
  show: false,
  shopId: '',
  shopName: '',
  templateId: null as string | null,
  submitting: false
});

function openTemplateModal(row: ShopRow) {
  if (!allowManageShop.value) {
    window.$message?.warning('无权限关联模板');
    return;
  }
  templateModal.value = {
    show: true,
    shopId: row.id,
    shopName: row.name,
    templateId: templates.value.length === 1 ? templates.value[0].id : null,
    submitting: false
  };
}

async function confirmAssociateTemplate() {
  if (!allowManageShop.value) {
    window.$message?.warning('无权限关联模板');
    return;
  }
  if (!templateModal.value.templateId) {
    window.$message?.warning('请先选择标准模板');
    return;
  }
  templateModal.value.submitting = true;
  try {
    const { error } = await applyTemplateToShop(templateModal.value.templateId, templateModal.value.shopId);
    if (error) return;
    window.$message?.success('模板关联成功');
    templateModal.value.show = false;
    await loadShops();
  } finally {
    templateModal.value.submitting = false;
  }
}

// ==================== 弹窗（工单号规则 / Excel 配置） ====================

const orderNoRulesVisible = ref(false);
const orderNoRulesShopId = ref('');
const orderNoRulesShopName = ref('');

function openOrderNoRulesEditor(row: ShopRow) {
  if (!allowEditShop.value) {
    window.$message?.warning('无权限配置工单号规则');
    return;
  }
  orderNoRulesShopId.value = row.id;
  orderNoRulesShopName.value = row.name;
  orderNoRulesVisible.value = true;
}

const excelTplModal = ref({
  show: false,
  shopId: '',
  shopName: '',
  currentTemplateId: null as string | null
});

function openExcelTemplateModal(row: ShopRow) {
  if (!allowManageShop.value) {
    window.$message?.warning('无权限绑定 Excel 模板');
    return;
  }
  excelTplModal.value = {
    show: true,
    shopId: row.id,
    shopName: row.name,
    currentTemplateId: row.excelTemplateId || row.excelTemplate?.id || null
  };
}

// ==================== 行操作 ====================

const priceRuleVisible = ref(false);
const priceRuleShopId = ref('');
const priceRuleShopName = ref('');

function openPriceRuleModal(row: ShopRow) {
  if (!allowPriceRule.value) {
    window.$message?.warning('仅超级管理员或管理员可配置门店元价');
    return;
  }
  priceRuleShopId.value = row.id;
  priceRuleShopName.value = row.name;
  priceRuleVisible.value = true;
}

function buildActionItems(_row: ShopRow) {
  const items: { key: string; label: string; danger?: boolean; dividerBefore?: boolean }[] = [];
  if (allowEditShop.value) {
    items.push({ key: 'orderNo', label: '工单号规则' });
  }
  if (allowManageShop.value) {
    items.push({ key: 'excelTpl', label: 'Excel 模板', dividerBefore: items.length > 0 });
    items.push({ key: 'delete', label: '删除门店', danger: true, dividerBefore: items.length > 0 });
  }
  return items;
}

async function handleDelete(row: ShopRow) {
  if (!allowManageShop.value) {
    window.$message?.warning('无权限删除门店');
    return;
  }
  const { error } = await deletePaintShop(row.id);
  if (error) return;
  window.$message?.success('删除成功');
  await loadShops();
}

function handleActionSelect(key: string, row: ShopRow) {
  if (key === 'priceRule') {
    openPriceRuleModal(row);
  } else if (key === 'excelTpl') {
    openExcelTemplateModal(row);
  } else if (key === 'orderNo') {
    openOrderNoRulesEditor(row);
  } else if (key === 'delete') {
    window.$dialog?.warning({
      title: '删除门店',
      content: `确认删除门店「${row.name}」？该操作不可恢复。`,
      positiveText: '删除',
      negativeText: '取消',
      onPositiveClick: () => handleDelete(row)
    });
  }
}

// ==================== 导出 ====================

function handleExport() {
  const rows = filteredShops.value;
  if (!rows.length) {
    window.$message?.warning('当前没有可导出的门店');
    return;
  }
  const headers = ['门店名称', '门店编码', '品牌', '地址', '电话', '关联模板', 'Excel 模板', '状态'];
  const body = rows.map(row => [
    row.name || '',
    row.code || '',
    row.brand || '',
    row.address || '',
    row.phone || '',
    hasTemplate(row) ? row.standardTemplate?.name || '已关联' : '未关联',
    row.excelTemplate?.name || (row.excelTemplateId ? '已绑定' : '未绑定'),
    row.status === 'ENABLED' ? '启用' : '停用'
  ]);
  const csv = [headers, ...body].map(r => r.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(',')).join('\n');
  const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `门店列表_${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
  window.$message?.success('门店列表导出成功');
}

// ==================== 底部只读辅助 ====================

const recentChanges = computed(() =>
  [...allShops.value]
    .sort((a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')))
    .slice(0, 3)
    .map(row => ({
      name: row.name,
      time: String(row.updatedAt || row.createdAt || '')
        .slice(0, 16)
        .replace('T', ' '),
      linked: hasTemplate(row)
    }))
);

const templateRules = [
  '门店需关联标准模板后，新建工单才能按模板计算幅数；未关联门店的工单幅数默认为 0。',
  '模板调整只影响之后新建或编辑的工单，已保存工单的幅数快照不回溯。',
  '未关联模板的门店可在操作列直接点「关联模板」一键绑定，无需进入编辑页。',
  'Excel 台账模板在「Excel 模板」菜单统一维护，可在行操作「Excel 模板」绑定为该店默认导出/导入模板。'
];
</script>

<template>
  <div class="sp-page">
    <PageHeader icon="mdi:store" title="门店管理">
      <template #sub>
        共
        <b class="sp-strong">{{ allShops.length }}</b>
        家门店 ·
        <b class="sp-strong">{{ linkedCount }}</b>
        家已关联模板 ·
        <b class="sp-strong">{{ unlinkedCount }}</b>
        家未关联
      </template>
      <template #actions>
        <NButton @click="handleExport">
          <template #icon><SvgIcon icon="mdi:tray-arrow-down" /></template>
          导出
        </NButton>
        <NButton v-if="allowManageShop" type="primary" @click="handleAdd">
          <template #icon><SvgIcon icon="mdi:plus" /></template>
          新增门店
        </NButton>
      </template>
    </PageHeader>

    <!-- 筛选栏 -->
    <FilterBar>
      <NInput
        v-model:value="keyword"
        placeholder="搜索门店名称 / 编码"
        clearable
        class="sp-search"
        @update:value="onFilterChange"
      >
        <template #prefix><SvgIcon icon="mdi:magnify" class="text-16px" /></template>
      </NInput>
      <NSelect
        v-model:value="brandFilter"
        :options="brandOptions"
        placeholder="全部品牌"
        class="sp-brand"
        @update:value="onFilterChange"
      />
      <NSelect
        v-model:value="templateFilter"
        :options="templateOptions"
        placeholder="全部模板"
        class="sp-template"
        @update:value="onFilterChange"
      />
      <NButton v-if="hasActiveFilter" quaternary class="sp-reset" @click="resetFilters">
        <template #icon><SvgIcon icon="mdi:filter-remove-outline" /></template>
        重置
      </NButton>
      <template #summary>
        共
        <b class="sp-strong">{{ filteredShops.length }}</b>
        家
      </template>
    </FilterBar>

    <!-- 页签 -->
    <StatusTabs :model-value="activeTab" :items="filteredTabItems" @update:model-value="onTabChange" />

    <!-- 表格 -->
    <DataTableCard>
      <NDataTable
        :columns="columns"
        :data="pagedShops"
        :loading="loading"
        :bordered="false"
        :single-line="false"
        :pagination="false"
        :row-key="(row: ShopRow) => row.id"
        :scroll-x="1180"
        class="sp-table"
      >
        <template #empty>
          <EmptyState
            :title="hasActiveFilter ? '没有符合条件的门店' : '还没有门店'"
            :description="hasActiveFilter ? '调整搜索或筛选条件后重试' : '新增门店并关联标准模板后，即可开始录入工单'"
            icon="mdi:store-outline"
          >
            <template #action>
              <NButton v-if="allowManageShop && !hasActiveFilter" type="primary" @click="handleAdd">
                <template #icon><SvgIcon icon="mdi:plus" /></template>
                新增门店
              </NButton>
            </template>
          </EmptyState>
        </template>
      </NDataTable>
    </DataTableCard>

    <div class="sp-pager">
      <span class="sp-pager__text">共 {{ filteredShops.length }} 家 · 每页 {{ size }} 条</span>
      <NPagination v-model:page="current" :item-count="filteredShops.length" :page-size="size" :page-slot="7" />
    </div>

    <!-- 底部只读辅助 -->
    <div class="sp-aux">
      <section class="sp-aux__card">
        <div class="sp-aux__title">
          <SvgIcon icon="mdi:information-outline" class="text-16px" />
          模板关联规则
        </div>
        <ol class="sp-aux__list">
          <li v-for="(rule, idx) in templateRules" :key="idx">{{ rule }}</li>
        </ol>
      </section>
      <section class="sp-aux__card">
        <div class="sp-aux__title">
          <SvgIcon icon="mdi:history" class="text-16px" />
          最近变更
        </div>
        <div v-if="recentChanges.length" class="sp-aux__changes">
          <div v-for="item in recentChanges" :key="item.name" class="sp-aux__change">
            <span class="sp-aux__change-name">{{ item.name }}</span>
            <span class="sp-aux__change-meta">{{ item.linked ? '已关联模板' : '未关联模板' }}</span>
            <span class="sp-aux__change-time">{{ item.time || '—' }}</span>
          </div>
        </div>
        <div v-else class="sp-aux__empty">暂无变更记录</div>
      </section>
    </div>

    <!-- 关联模板弹窗 -->
    <NModal
      v-model:show="templateModal.show"
      preset="card"
      title="关联标准模板"
      class="cc-modal"
      style="width: 460px; max-width: 94vw"
    >
      <div class="sp-modal">
        <div class="sp-modal__row">
          <span class="sp-modal__label">门店</span>
          <span class="sp-modal__value">{{ templateModal.shopName }}</span>
        </div>
        <div class="sp-modal__row">
          <span class="sp-modal__label">标准模板</span>
          <NSelect
            v-model:value="templateModal.templateId"
            :options="
              templates.map(t => ({
                label: t.version ? `${t.name} (v${t.version})` : t.name,
                value: t.id
              }))
            "
            placeholder="请选择标准模板"
            class="sp-modal__select"
          />
        </div>
        <div class="sp-modal__hint">
          关联后，该门店新建工单将按所选模板的部位系数计算幅数；已保存工单的幅数快照不回溯。
        </div>
      </div>
      <template #footer>
        <div class="sp-modal__foot">
          <NButton @click="templateModal.show = false">取消</NButton>
          <NButton type="primary" :loading="templateModal.submitting" @click="confirmAssociateTemplate">
            确认关联
          </NButton>
        </div>
      </template>
    </NModal>

    <ShopOperateDrawer
      v-model:visible="drawerVisible"
      :operate-type="operateType"
      :row-data="editingData"
      @submitted="onSubmitted"
    />

    <OrderNoRulesModal
      v-model:show="orderNoRulesVisible"
      :shop-id="orderNoRulesShopId"
      :shop-name="orderNoRulesShopName"
    />

    <ExcelTemplateBindModal
      v-model:show="excelTplModal.show"
      :shop-id="excelTplModal.shopId"
      :shop-name="excelTplModal.shopName"
      :current-template-id="excelTplModal.currentTemplateId"
      @submitted="loadShops"
    />

    <PriceRuleModal
      v-model:show="priceRuleVisible"
      :shop-id="priceRuleShopId"
      :shop-name="priceRuleShopName"
      @submitted="loadShops"
    />
  </div>
</template>

<style scoped>
.sp-page {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 500px;
}

.sp-strong {
  color: var(--w-ink);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.sp-search {
  width: 240px;
}

.sp-brand {
  width: 150px;
}

.sp-template {
  width: 170px;
}

.sp-reset {
  color: var(--w-ink3);
}

/* 表格单元格（render 函数） */
.sp-table :deep(.sp-cell) {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.sp-table :deep(.sp-cell__main) {
  overflow: hidden;
  color: var(--w-ink);
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.sp-table :deep(.sp-cell__sub) {
  overflow: hidden;
  color: var(--w-ink4);
  font-size: 11.5px;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.sp-table :deep(.sp-actions) {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
}

.sp-pager {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.sp-pager__text {
  color: var(--w-ink3);
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
}

/* 底部只读辅助 */
.sp-aux {
  display: grid;
  grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr);
  gap: 12px;
}

.sp-aux__card {
  padding: 12px 14px;
  border: 1px solid var(--w-line);
  border-radius: 14px;
  background: var(--w-surf);
}

.sp-aux__title {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 8px;
  color: var(--w-ink);
  font-size: 13px;
  font-weight: 700;
}

.sp-aux__list {
  margin: 0;
  padding-left: 16px;
  color: var(--w-ink3);
  font-size: 12.5px;
  line-height: 1.8;
}

.sp-aux__changes {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.sp-aux__change {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
}

.sp-aux__change-name {
  overflow: hidden;
  color: var(--w-ink);
  font-weight: 600;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.sp-aux__change-meta {
  flex-shrink: 0;
  color: var(--w-ink3);
}

.sp-aux__change-time {
  flex-shrink: 0;
  margin-left: auto;
  color: var(--w-ink4);
  font-variant-numeric: tabular-nums;
}

.sp-aux__empty {
  color: var(--w-ink4);
  font-size: 12.5px;
}

/* 关联模板弹窗 */
.sp-modal {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.sp-modal__row {
  display: flex;
  align-items: center;
  gap: 10px;
}

.sp-modal__label {
  flex-shrink: 0;
  width: 64px;
  color: var(--w-ink3);
  font-size: 12.5px;
  font-weight: 600;
}

.sp-modal__value {
  color: var(--w-ink);
  font-size: 13px;
  font-weight: 600;
}

.sp-modal__select {
  flex: 1;
}

.sp-modal__hint {
  color: var(--w-ink4);
  font-size: 12px;
  line-height: 1.6;
}

.sp-modal__foot {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

@media (max-width: 1024px) {
  .sp-aux {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
