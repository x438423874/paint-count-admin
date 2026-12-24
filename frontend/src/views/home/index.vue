<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import type { PaintWorkOrder, ShopComparison } from '@/service/api';
import {
  fetchPendingImageStatusCounts,
  fetchSealOverview,
  fetchStatisticsDashboard,
  fetchWorkOrderPage
} from '@/service/api';
import { useAuthStore } from '@/store/modules/auth';
import { useShopOptions } from '@/hooks/business/use-shop-options';
import { getChartPalette } from '@/utils/chart';
import { canBatchOcr, canCreateWorkOrder, canImportWorkOrder, canReconcile } from '@/utils/permission';
import PageHeader from '@/components/paint/PageHeader.vue';
import SegmentedBar from '@/components/paint/SegmentedBar.vue';
import OrderStatusPill from '@/components/paint/OrderStatusPill.vue';
import EmptyState from '@/components/common/EmptyState.vue';

defineOptions({ name: 'Home' });

const router = useRouter();
const authStore = useAuthStore();
const { shopOptions, ensureShops } = useShopOptions();
const palette = getChartPalette();

const loading = ref(false);
const currentMonth = ref('');
const shopId = ref<string | null>(null);
const updatedAt = ref('');

function initMonth() {
  const now = new Date();
  currentMonth.value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

function prevMonth() {
  const [y, m] = currentMonth.value.split('-').map(Number);
  const d = new Date(y, m - 2, 1);
  currentMonth.value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function nextMonth() {
  const [y, m] = currentMonth.value.split('-').map(Number);
  const d = new Date(y, m, 1);
  currentMonth.value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

const greeting = computed(() => {
  const hour = new Date().getHours();
  if (hour < 6) return '夜深了';
  if (hour < 9) return '早上好';
  if (hour < 12) return '上午好';
  if (hour < 14) return '中午好';
  if (hour < 18) return '下午好';
  return '晚上好';
});

const userName = computed(() => authStore.userInfo.userName || '管理员');
const shopName = computed(() => {
  if (!shopId.value) return '全部门店';
  return shopOptions.value.find(item => item.value === shopId.value)?.label || '当前门店';
});

// ---------- 数据 ----------
const overview = ref<Record<string, any>>({});
const monthlyStats = ref<any[]>([]);
const shopComparison = ref<ShopComparison[]>([]);
const sealMap = ref<Record<string, { isSealed: boolean; sealedAt?: string | null }>>({});
const pendingImageCount = ref(0);
const recentOrders = ref<PaintWorkOrder[]>([]);
const loaded = ref(false);

function fmt(value: unknown, digits = 2) {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) return '0';
  return String(Number(n.toFixed(digits)));
}

const totalOrders = computed(() => Number(overview.value.totalOrders || 0));
const totalPaintCount = computed(() => Number(overview.value.totalPaintCount || 0));

/** 互斥状态构成：auditedOrders 含已结算与异常，展示时拆成「已审核未结算 / 已结算 / 异常」 */
const statusSegments = computed(() => {
  const o = overview.value;
  const settledOrders = Number(o.settledOrders || 0);
  const settledPaint = Number(o.settledPaintCount || 0);
  const abnormalOrders = Number(o.abnormalOrders || 0);
  const abnormalPaint = Number(o.abnormalPaintCount || 0);
  const pendingOrders = Number(o.pendingOrders || 0);
  const pendingPaint = Number(o.pendingPaintCount || 0);
  const auditedOrders = Number(o.auditedOrders || 0);
  const auditedPaint = Number(o.auditedPaintCount || 0);

  return [
    {
      key: 'settled',
      label: '已结算',
      orders: settledOrders,
      value: Math.max(settledPaint, 0),
      color: palette.success
    },
    {
      key: 'audited',
      label: '已审核未结算',
      orders: Math.max(auditedOrders - settledOrders - abnormalOrders, 0),
      value: Math.max(auditedPaint - settledPaint - abnormalPaint, 0),
      color: palette.info
    },
    {
      key: 'pending',
      label: '待审核',
      orders: pendingOrders,
      value: Math.max(pendingPaint, 0),
      color: palette.warning
    },
    {
      key: 'abnormal',
      label: '异常',
      orders: abnormalOrders,
      value: Math.max(abnormalPaint, 0),
      color: palette.error
    }
  ];
});

const auditRate = computed(() => Math.round(Number(overview.value.auditRate || 0) * 100));
const settlementRate = computed(() => Math.round(Number(overview.value.settlementRate || 0) * 100));
const auditedOrders = computed(() => Number(overview.value.auditedOrders || 0));
const settledOrders = computed(() => Number(overview.value.settledOrders || 0));

const unsealedShops = computed(() => {
  const list = shopComparison.value.filter(item => Number(item.totalOrders) > 0 || Number(item.totalPaintCount) !== 0);
  const withSeal = list.filter(item => sealMap.value[item.shopId]?.isSealed);
  return Math.max(list.length - withSeal.length, 0);
});

const todos = computed(() => [
  {
    key: 'pending',
    tone: 'orange',
    icon: 'mdi:clipboard-text-clock-outline',
    label: '待审核工单',
    value: fmt(overview.value.pendingOrders, 0),
    unit: '单',
    sub: `${fmt(overview.value.pendingPaintCount)} 幅待审核`,
    to: { path: '/paint/work-order', query: { status: 'PENDING' } }
  },
  {
    key: 'abnormal',
    tone: 'red',
    icon: 'mdi:alert-octagon-outline',
    label: '异常工单',
    value: fmt(overview.value.abnormalOrders, 0),
    unit: '单',
    sub: `${fmt(overview.value.abnormalPaintCount)} 幅待处理`,
    to: { path: '/paint/work-order', query: { status: 'ABNORMAL' } }
  },
  {
    key: 'image',
    tone: 'blue',
    icon: 'mdi:image-multiple-outline',
    label: '待确认图片',
    value: fmt(pendingImageCount.value, 0),
    unit: '张',
    sub: '图片池待确认归类',
    to: { path: '/paint/pending-image', query: { status: 'NEEDS_REVIEW' } }
  },
  {
    key: 'seal',
    tone: 'green',
    icon: 'mdi:lock-open-check-outline',
    label: '未封单门店',
    value: fmt(unsealedShops.value, 0),
    unit: '家',
    sub: `本月已封单 ${Math.max((shopComparison.value.filter(i => Number(i.totalOrders) > 0).length || 0) - unsealedShops.value, 0)} 家`,
    to: { path: '/paint/seal', query: { month: currentMonth.value } }
  }
]);

/** 每日幅数（跨门店汇总） */
const dailyBars = computed(() => {
  const map = new Map<string, number>();
  const list = shopId.value ? monthlyStats.value.filter(item => item.shopId === shopId.value) : monthlyStats.value;
  list.forEach(shop => {
    (shop.dailyStats || []).forEach((day: any) => {
      const key = String(day.date || '').slice(5);
      map.set(key, (map.get(key) || 0) + Number(day.paintCount || 0));
    });
  });
  const arr = Array.from(map.entries())
    .map(([date, value]) => ({ date, value: Number(value.toFixed(2)) }))
    .sort((a, b) => a.date.localeCompare(b.date));
  const max = arr.reduce((m, item) => Math.max(m, item.value), 0);
  const peak = arr.find(item => item.value === max && max > 0);
  return { arr, max, peak };
});

const shopBars = computed(() => {
  const list = [...shopComparison.value].sort((a, b) => Number(b.totalPaintCount) - Number(a.totalPaintCount));
  const max = list.reduce((m, item) => Math.max(m, Number(item.totalPaintCount)), 0);
  return list.map(item => ({
    ...item,
    percent: max > 0 ? Math.max((Number(item.totalPaintCount) / max) * 100, 2) : 0,
    sealed: Boolean(sealMap.value[item.shopId]?.isSealed)
  }));
});

const recentRows = computed(() =>
  recentOrders.value.map(order => ({
    id: order.id,
    plateNumber: order.plateNumber || '未填写车牌',
    orderNo: order.orderNo || '-',
    sub: [order.shop?.name, order.orderDate ? String(order.orderDate).slice(0, 10) : ''].filter(Boolean).join(' · '),
    totalPaintCount: order.totalPaintCount,
    status: order.status
  }))
);

async function loadData() {
  if (!currentMonth.value) return;
  loading.value = true;
  try {
    const [dashboardRes, sealRes, imageRes, orderRes] = await Promise.all([
      fetchStatisticsDashboard({
        settlementMonth: currentMonth.value,
        shopId: shopId.value || undefined,
        year: +currentMonth.value.split('-')[0]
      }),
      fetchSealOverview({
        shopId: shopId.value || undefined,
        month: currentMonth.value,
        current: 1,
        size: 100
      }).catch(() => ({ data: null }) as any),
      fetchPendingImageStatusCounts(shopId.value || undefined, currentMonth.value).catch(() => ({ data: null }) as any),
      fetchWorkOrderPage({
        current: 1,
        size: 4,
        shopId: shopId.value || undefined,
        settlementMonth: currentMonth.value
      }).catch(() => ({ data: null }) as any)
    ]);

    const dashboard: any = dashboardRes?.data || {};
    overview.value = dashboard.overview || {};
    monthlyStats.value = dashboard.monthly || [];
    shopComparison.value = dashboard.comparison || [];

    const sealList: any[] = (sealRes as any)?.data?.list || [];
    const map: Record<string, { isSealed: boolean; sealedAt?: string | null }> = {};
    sealList.forEach(item => {
      map[item.shopId] = { isSealed: Boolean(item.isSealed), sealedAt: item.sealedAt || null };
    });
    sealMap.value = map;

    const counts: any = (imageRes as any)?.data || {};
    pendingImageCount.value = Number(counts.NEEDS_REVIEW || 0) + Number(counts.PENDING || 0);

    recentOrders.value = ((orderRes as any)?.data?.records || []) as PaintWorkOrder[];

    const now = new Date();
    updatedAt.value = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    loaded.value = true;
  } catch {
    // 单个接口失败不阻塞工作台其他区块
  } finally {
    loading.value = false;
  }
}

function goTodo(to: any) {
  router.push(to);
}

// 工作台快捷入口按对应后端权限点显隐
const allowCreate = computed(() => canCreateWorkOrder());

function goCreate() {
  if (!allowCreate.value) {
    window.$message?.warning('无权限新建工单');
    return;
  }
  router.push({ path: '/paint/work-order', query: { action: 'create' } });
}

function goQuick(key: string) {
  if (key === 'create') {
    goCreate();
  } else if (key === 'ocr') {
    if (!canBatchOcr()) {
      window.$message?.warning('无权限使用批量 OCR');
      return;
    }
    router.push({ path: '/paint/work-order', query: { action: 'batch-ocr' } });
  } else if (key === 'reconcile') {
    if (!canReconcile()) {
      window.$message?.warning('无权限对账');
      return;
    }
    router.push({ path: '/paint/work-order_reconcile' });
  } else {
    if (!canImportWorkOrder()) {
      window.$message?.warning('无权限导入工单');
      return;
    }
    router.push({ path: '/paint/work-order', query: { action: 'import' } });
  }
}

function viewOrder(id: string) {
  router.push({ path: '/paint/work-order', query: { id } });
}

const quickActions = computed(() => {
  const all = [
    { key: 'create', label: '快速录入', desc: '上传照片自动识别建单', icon: 'mdi:plus-circle-outline' },
    { key: 'ocr', label: '批量 OCR', desc: '一次识别多张图片', icon: 'mdi:text-recognition' },
    { key: 'reconcile', label: '工单对账', desc: '与 Excel 台账核对', icon: 'mdi:scale-balance' },
    { key: 'import', label: '导入工单', desc: 'Excel 批量导入', icon: 'mdi:file-upload-outline' }
  ];
  return all.filter(item => {
    if (item.key === 'create') return allowCreate.value;
    if (item.key === 'ocr') return canBatchOcr();
    if (item.key === 'reconcile') return canReconcile();
    return canImportWorkOrder();
  });
});

watch(currentMonth, () => loadData());
watch(shopId, () => loadData());

onMounted(async () => {
  initMonth();
  ensureShops();
  await loadData();
});
</script>

<template>
  <div class="workbench">
    <PageHeader icon="mdi:view-dashboard" :title="`${greeting}，${userName}`">
      <template #sub>
        {{ shopName }} ·
        <b>{{ currentMonth }}</b>
        <template v-if="loaded">
          · 共
          <b>{{ fmt(totalOrders, 0) }}</b>
          单 /
          <b>{{ fmt(totalPaintCount) }}</b>
          幅
          <template v-if="updatedAt">· 数据更新于 {{ updatedAt }}</template>
        </template>
      </template>
      <template #actions>
        <NSelect
          v-model:value="shopId"
          :options="shopOptions"
          placeholder="全部门店"
          clearable
          class="wb-shop-select"
          :consistent-menu-width="false"
        />
        <div class="wb-month">
          <button type="button" class="wb-month__btn" aria-label="上个月" title="上个月" @click="prevMonth">
            <SvgIcon icon="mdi:chevron-left" class="text-18px" />
          </button>
          <span class="cc-num wb-month__label">{{ currentMonth }}</span>
          <button type="button" class="wb-month__btn" aria-label="下个月" title="下个月" @click="nextMonth">
            <SvgIcon icon="mdi:chevron-right" class="text-18px" />
          </button>
        </div>
        <NButton v-if="allowCreate" type="primary" @click="goCreate">
          <template #icon><SvgIcon icon="mdi:plus" /></template>
          新建工单
        </NButton>
      </template>
    </PageHeader>

    <!-- 待办卡 -->
    <div class="wb-todos">
      <button
        v-for="item in todos"
        :key="item.key"
        type="button"
        class="wb-todo"
        :class="`wb-todo--${item.tone}`"
        @click="goTodo(item.to)"
      >
        <span class="wb-todo__icon"><SvgIcon :icon="item.icon" class="text-22px" /></span>
        <span class="wb-todo__body">
          <span class="wb-todo__label">{{ item.label }}</span>
          <span class="cc-num wb-todo__value">
            {{ item.value }}
            <small>{{ item.unit }}</small>
          </span>
          <span class="wb-todo__sub">{{ item.sub }}</span>
        </span>
        <SvgIcon icon="mdi:arrow-right" class="wb-todo__arrow text-16px" />
      </button>
    </div>

    <!-- 结算进度 + 快捷操作 -->
    <div class="wb-grid wb-grid--main">
      <section class="cc-panel wb-progress">
        <div class="cc-panel__head">
          <span class="cc-panel__title">本月结算进度</span>
          <span class="cc-panel__extra">{{ shopName }} · {{ currentMonth }}</span>
        </div>
        <div class="wb-progress__body">
          <div class="wb-progress__hero">
            <div class="cc-num wb-progress__total">
              {{ fmt(totalPaintCount) }}
              <small>幅</small>
            </div>
            <div class="wb-progress__caption">本月总喷漆幅数</div>
            <div class="wb-progress__rates">
              <span class="wb-rate">
                审核率
                <b class="cc-num">{{ auditRate }}%</b>
                <em>{{ auditedOrders }} / {{ totalOrders }}</em>
              </span>
              <span class="wb-rate">
                结算率
                <b class="cc-num">{{ settlementRate }}%</b>
                <em>{{ settledOrders }} / {{ totalOrders }}</em>
              </span>
            </div>
          </div>
          <div class="wb-progress__chart">
            <SegmentedBar :segments="statusSegments" />
            <p class="wb-progress__hint">
              四段互斥（已结算 / 已审核未结算 / 待审核 / 异常）；返工单展示但不计入总幅数与分段。
            </p>
          </div>
        </div>
      </section>

      <section v-if="quickActions.length" class="cc-panel">
        <div class="cc-panel__head">
          <span class="cc-panel__title">快捷操作</span>
        </div>
        <div class="wb-quick">
          <button
            v-for="item in quickActions"
            :key="item.key"
            type="button"
            class="wb-quick__item"
            @click="goQuick(item.key)"
          >
            <span class="wb-quick__icon"><SvgIcon :icon="item.icon" class="text-20px" /></span>
            <span class="wb-quick__text">
              <span class="wb-quick__label">{{ item.label }}</span>
              <span class="wb-quick__desc">{{ item.desc }}</span>
            </span>
          </button>
        </div>
      </section>
    </div>

    <!-- 门店对比 + 每日幅数 -->
    <div class="wb-grid wb-grid--two">
      <section class="cc-panel">
        <div class="cc-panel__head">
          <span class="cc-panel__title">门店对比</span>
          <span class="cc-panel__extra">{{ shopBars.length }} 家门店</span>
        </div>
        <EmptyState
          v-if="!shopBars.length"
          title="本月暂无门店数据"
          description="切换月份或新建工单后，这里会显示各门店幅数对比"
        />
        <div v-else class="wb-shops">
          <div v-for="item in shopBars" :key="item.shopId" class="wb-shop">
            <div class="wb-shop__head">
              <span class="wb-shop__name" :title="item.shopName">{{ item.shopName }}</span>
              <span class="cc-mark" :class="item.sealed ? 'cc-mark--green' : 'cc-mark--orange'">
                {{ item.sealed ? '已封单' : '未封单' }}
              </span>
            </div>
            <div class="wb-shop__bar">
              <div class="wb-shop__fill" :style="{ width: `${item.percent}%` }" />
            </div>
            <div class="wb-shop__meta">
              <span>{{ fmt(item.totalOrders, 0) }} 单</span>
              <b class="cc-num">{{ fmt(item.totalPaintCount) }} 幅</b>
            </div>
          </div>
        </div>
      </section>

      <section class="cc-panel">
        <div class="cc-panel__head">
          <span class="cc-panel__title">每日幅数</span>
          <span class="cc-panel__extra">
            <template v-if="dailyBars.peak">
              峰值 {{ dailyBars.peak.date }} · {{ fmt(dailyBars.peak.value) }} 幅
            </template>
            <template v-else>暂无数据</template>
          </span>
        </div>
        <EmptyState
          v-if="!dailyBars.arr.length"
          title="本月暂无每日幅数"
          description="工单按工单日期汇总到每日，创建工单后自动出现"
        />
        <div v-else class="wb-daily">
          <div class="wb-daily__bars">
            <div
              v-for="item in dailyBars.arr"
              :key="item.date"
              class="wb-daily__col"
              :title="`${item.date} · ${fmt(item.value)} 幅`"
            >
              <span v-if="dailyBars.peak && item.date === dailyBars.peak.date" class="cc-num wb-daily__peak">
                {{ fmt(item.value) }}
              </span>
              <div
                class="wb-daily__bar"
                :class="{ 'is-peak': dailyBars.peak && item.date === dailyBars.peak.date }"
                :style="{
                  height: dailyBars.max > 0 ? `${Math.max((item.value / dailyBars.max) * 100, 2)}%` : '2%'
                }"
              />
            </div>
          </div>
          <div class="wb-daily__axis">
            <span>{{ dailyBars.arr[0]?.date }}</span>
            <span>{{ dailyBars.arr[Math.floor(dailyBars.arr.length / 2)]?.date }}</span>
            <span>{{ dailyBars.arr[dailyBars.arr.length - 1]?.date }}</span>
          </div>
        </div>
      </section>
    </div>

    <!-- 最近工单 -->
    <section class="cc-panel wb-recent">
      <div class="cc-panel__head">
        <span class="cc-panel__title">最近工单</span>
        <NButton text type="primary" class="cc-link-btn" @click="router.push('/paint/work-order')">
          查看全部
          <template #icon><SvgIcon icon="mdi:arrow-right" /></template>
        </NButton>
      </div>
      <EmptyState
        v-if="!recentRows.length"
        title="本月暂无工单"
        description="点击右上角「新建工单」录入第一张，或在工单管理批量导入"
      />
      <div v-else class="wb-recent__list">
        <button v-for="row in recentRows" :key="row.id" type="button" class="wb-recent__row" @click="viewOrder(row.id)">
          <span class="cc-plate wb-recent__plate">{{ row.plateNumber }}</span>
          <span class="wb-recent__main">
            <span class="cc-num wb-recent__no">{{ row.orderNo }}</span>
            <span class="wb-recent__sub">{{ row.sub }}</span>
          </span>
          <span class="cc-num wb-recent__paint" :class="{ 'is-negative': Number(row.totalPaintCount) < 0 }">
            {{ fmt(row.totalPaintCount) }} 幅
          </span>
          <OrderStatusPill :status="row.status" />
        </button>
      </div>
    </section>

    <div v-if="loading" class="wb-loading">
      <NSpin size="small" />
      <span>正在刷新数据…</span>
    </div>
  </div>
</template>

<style scoped>
.workbench {
  position: relative;
  max-width: 1440px;
  margin: 0 auto;
}

.wb-shop-select {
  width: 150px;
}

.wb-month {
  display: inline-flex;
  align-items: center;
  height: 34px;
  padding: 0 2px;
  border: 1px solid var(--w-line2);
  border-radius: 9px;
  background: var(--w-surf);
}

.wb-month__btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: var(--w-ink3);
  cursor: pointer;
}

.wb-month__btn:hover {
  background: var(--w-line);
  color: var(--w-ink);
}

.wb-month__label {
  min-width: 70px;
  text-align: center;
  color: var(--w-ink);
  font-size: 13px;
  font-weight: 700;
}

/* 待办卡 */
.wb-todos {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  margin-bottom: 14px;
}

.wb-todo {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 14px;
  border: 1px solid var(--w-line);
  border-radius: 14px;
  background: var(--w-surf);
  text-align: left;
  cursor: pointer;
  transition:
    border-color 0.14s ease-out,
    transform 0.14s ease-out,
    box-shadow 0.14s ease-out;
}

.wb-todo:hover {
  border-color: var(--w-blue);
  box-shadow: 0 4px 14px rgba(11, 21, 38, 0.07);
  transform: translateY(-1px);
}

.wb-todo:focus-visible {
  outline: none;
  box-shadow: 0 0 0 3px rgba(21, 94, 239, 0.12);
  border-color: var(--w-blue);
}

.wb-todo__icon {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  width: 42px;
  height: 42px;
  border-radius: 12px;
}

.wb-todo__body {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}

.wb-todo__label {
  color: var(--w-ink3);
  font-size: 12px;
  font-weight: 600;
}

.wb-todo__value {
  margin-top: 2px;
  color: var(--w-ink);
  font-size: 24px;
  font-weight: 800;
  line-height: 1.15;
}

.wb-todo__value small {
  margin-left: 3px;
  color: var(--w-ink3);
  font-size: 12px;
  font-weight: 600;
}

.wb-todo__sub {
  margin-top: 2px;
  overflow: hidden;
  color: var(--w-ink4);
  font-size: 11.5px;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.wb-todo__arrow {
  flex-shrink: 0;
  color: var(--w-ink4);
}

.wb-todo--orange .wb-todo__icon {
  background: var(--w-orange-50);
  color: var(--w-orange-t);
}

.wb-todo--red .wb-todo__icon {
  background: var(--w-red-50);
  color: var(--w-red-t);
}

.wb-todo--blue .wb-todo__icon {
  background: var(--w-blue-50);
  color: var(--w-blue-d);
}

.wb-todo--green .wb-todo__icon {
  background: var(--w-green-50);
  color: var(--w-green-t);
}

/* 布局 */
.wb-grid {
  display: grid;
  gap: 14px;
  margin-bottom: 14px;
}

.wb-grid--main {
  grid-template-columns: minmax(0, 1.55fr) minmax(0, 1fr);
}

.wb-grid--two {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

/* 结算进度 */
.wb-progress__body {
  display: flex;
  align-items: center;
  gap: 24px;
}

.wb-progress__hero {
  flex-shrink: 0;
  min-width: 200px;
  padding-right: 24px;
  border-right: 1px solid var(--w-line);
}

.wb-progress__total {
  color: var(--w-ink);
  font-size: 44px;
  font-weight: 700;
  line-height: 1.05;
}

.wb-progress__total small {
  margin-left: 4px;
  color: var(--w-ink3);
  font-size: 14px;
  font-weight: 600;
}

.wb-progress__caption {
  margin-top: 4px;
  color: var(--w-ink3);
  font-size: 12px;
}

.wb-progress__rates {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: 10px;
}

.wb-rate {
  color: var(--w-ink3);
  font-size: 12px;
}

.wb-rate b {
  margin-left: 4px;
  color: var(--w-ink);
  font-size: 13px;
}

.wb-rate em {
  margin-left: 4px;
  color: var(--w-ink4);
  font-size: 11.5px;
  font-style: normal;
}

.wb-progress__chart {
  flex: 1;
  min-width: 0;
}

.wb-progress__hint {
  margin: 12px 0 0;
  color: var(--w-ink4);
  font-size: 11.5px;
  line-height: 1.5;
}

/* 快捷操作 */
.wb-quick {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.wb-quick__item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px;
  border: 1px solid var(--w-line);
  border-radius: 10px;
  background: var(--w-surf);
  text-align: left;
  cursor: pointer;
  transition:
    border-color 0.14s ease-out,
    background-color 0.14s ease-out;
}

.wb-quick__item:hover {
  border-color: var(--w-blue);
  background: var(--w-blue-50);
}

.wb-quick__item:focus-visible {
  outline: none;
  box-shadow: 0 0 0 3px rgba(21, 94, 239, 0.12);
  border-color: var(--w-blue);
}

.wb-quick__icon {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border-radius: 9px;
  background: var(--w-blue-50);
  color: var(--w-blue-d);
}

.wb-quick__text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.wb-quick__label {
  color: var(--w-ink);
  font-size: 13px;
  font-weight: 600;
}

.wb-quick__desc {
  margin-top: 1px;
  overflow: hidden;
  color: var(--w-ink4);
  font-size: 11.5px;
  white-space: nowrap;
  text-overflow: ellipsis;
}

/* 门店对比 */
.wb-shops {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.wb-shop__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 5px;
}

.wb-shop__name {
  overflow: hidden;
  color: var(--w-ink);
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.wb-shop__bar {
  height: 8px;
  overflow: hidden;
  border-radius: 999px;
  background: var(--w-line);
}

.wb-shop__fill {
  height: 100%;
  border-radius: 999px;
  background: var(--w-blue);
}

.wb-shop__meta {
  display: flex;
  justify-content: space-between;
  margin-top: 4px;
  color: var(--w-ink3);
  font-size: 11.5px;
}

.wb-shop__meta b {
  color: var(--w-ink);
  font-weight: 700;
}

/* 每日幅数 */
.wb-daily__bars {
  display: flex;
  align-items: flex-end;
  gap: 4px;
  height: 150px;
  padding-top: 22px;
}

.wb-daily__col {
  position: relative;
  display: flex;
  flex: 1;
  flex-direction: column;
  justify-content: flex-end;
  align-items: center;
  height: 100%;
  min-width: 0;
}

.wb-daily__peak {
  position: absolute;
  top: -20px;
  left: 50%;
  padding: 2px 6px;
  border-radius: 6px;
  background: var(--w-blue);
  color: var(--w-on-blue);
  font-size: 11px;
  font-weight: 700;
  white-space: nowrap;
  transform: translateX(-50%);
}

.wb-daily__bar {
  width: 100%;
  max-width: 16px;
  border-radius: 4px 4px 0 0;
  background: var(--w-blue);
  opacity: 0.42;
}

.wb-daily__bar.is-peak {
  background: var(--w-blue);
  opacity: 1;
}

.wb-daily__axis {
  display: flex;
  justify-content: space-between;
  margin-top: 6px;
  color: var(--w-ink4);
  font-size: 11px;
}

/* 最近工单 */
.wb-recent__list {
  display: flex;
  flex-direction: column;
}

.wb-recent__row {
  display: flex;
  align-items: center;
  gap: 14px;
  width: 100%;
  padding: 11px 4px;
  border: none;
  border-bottom: 1px solid var(--w-line);
  background: transparent;
  text-align: left;
  cursor: pointer;
}

.wb-recent__row:last-child {
  border-bottom: none;
}

.wb-recent__row:hover {
  background: color-mix(in srgb, var(--w-blue) 5%, transparent);
}

.wb-recent__row:focus-visible {
  outline: none;
  box-shadow: 0 0 0 3px rgba(21, 94, 239, 0.12);
  border-radius: 8px;
}

.wb-recent__plate {
  flex-shrink: 0;
  width: 104px;
  font-size: 14px;
}

.wb-recent__main {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}

.wb-recent__no {
  color: var(--w-ink2);
  font-size: 13px;
  font-weight: 600;
}

.wb-recent__sub {
  margin-top: 2px;
  overflow: hidden;
  color: var(--w-ink3);
  font-size: 11.5px;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.wb-recent__paint {
  flex-shrink: 0;
  width: 86px;
  color: var(--w-ink);
  font-size: 14px;
  font-weight: 700;
  text-align: right;
}

.wb-recent__paint.is-negative {
  color: var(--w-red);
}

.wb-loading {
  position: fixed;
  right: 24px;
  bottom: 24px;
  z-index: 20;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border: 1px solid var(--w-line);
  border-radius: 999px;
  background: var(--w-surf);
  color: var(--w-ink3);
  font-size: 12px;
  box-shadow: 0 6px 16px rgba(11, 21, 38, 0.08);
}

@media (max-width: 1180px) {
  .wb-todos {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .wb-grid--main,
  .wb-grid--two {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 720px) {
  .wb-todos {
    grid-template-columns: minmax(0, 1fr);
  }

  .wb-progress__body {
    flex-direction: column;
    align-items: stretch;
  }

  .wb-progress__hero {
    padding-right: 0;
    padding-bottom: 14px;
    border-right: none;
    border-bottom: 1px solid var(--w-line);
  }
}
</style>
