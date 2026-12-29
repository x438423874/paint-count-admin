<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { NButton, NDrawer, NDrawerContent, NImage } from 'naive-ui';
import { fetchShopPriceConfig } from '@/service/api';
import { formatPaintCount } from '@/utils/paint-count';
import { formatMoney } from '@/utils/price-amount';
import { resolveUploadUrl } from '@/utils/upload-url';
import { canAbnormal, canAudit, canUpdateWorkOrder, isSuperAdmin } from '@/utils/permission';
import OrderStatusPill from '@/components/paint/OrderStatusPill.vue';
import TagMark from '@/components/paint/TagMark.vue';
import RowActions from '@/components/paint/RowActions.vue';
import EmptyState from '@/components/common/EmptyState.vue';

defineOptions({ name: 'WorkOrderDetailModal' });

const props = defineProps<{
  show: boolean;
  order: any;
}>();

const emit = defineEmits<{
  (e: 'update:show', val: boolean): void;
  (e: 'edit', id: string): void;
  (e: 'audit', order: any): void;
  (e: 'abnormal', order: any): void;
}>();

const allowEdit = computed(() => canUpdateWorkOrder());
const allowAudit = computed(() => canAudit());
const allowAbnormal = computed(() => canAbnormal());

function getImageUrl(url: string) {
  if (!url || url.startsWith('http') || url.startsWith('blob:')) return url;
  return resolveUploadUrl(url);
}

function formatDate(d: string | Date | null | undefined) {
  if (!d) return '-';
  const dt = typeof d === 'string' ? new Date(d) : d;
  if (Number.isNaN(dt.getTime())) return String(d).slice(0, 10);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const day = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

const order = computed(() => props.order || {});
const items = computed<any[]>(() => order.value.items || []);
const images = computed<any[]>(() => order.value.images || []);
const sealed = computed(() => !!order.value._isSealed);
const isUnaudited = computed(() => order.value.status === 'DRAFT' || order.value.status === 'PENDING');
const isAudited = computed(() => order.value.status === 'AUDITED');
const isAbnormal = computed(() => order.value.status === 'ABNORMAL');

const itemTotal = computed(() => items.value.reduce((sum, item) => sum + Number(item.paintCount || 0), 0));

const shopAmountEnabled = ref(false);
const canShowAmount = computed(() => isSuperAdmin() && shopAmountEnabled.value);
const amountTotal = computed(() => {
  if (order.value.totalAmount !== null && order.value.totalAmount !== undefined) return Number(order.value.totalAmount);
  const vals = items.value.map(i => i.amount).filter(v => v !== null && v !== undefined);
  if (!vals.length) return null;
  return Math.round(vals.reduce((s, v) => s + Math.round(Number(v) * 100), 0)) / 100;
});

watch(
  () => [props.show, props.order?.shopId] as const,
  async ([show, shopId]) => {
    shopAmountEnabled.value = false;
    if (!show || !shopId || !isSuperAdmin()) return;
    const { data, error } = await fetchShopPriceConfig(shopId);
    if (!error && data) shopAmountEnabled.value = Boolean(data.enabled && data.showAmount !== false);
  },
  { immediate: true }
);

const marks = computed(() => {
  const list: { label: string; tone: 'neutral' | 'blue' | 'orange' | 'red' | 'green'; icon?: string }[] = [];
  if (images.value.length) list.push({ label: `${images.value.length} 张照片`, tone: 'neutral', icon: 'mdi:image-outline' });
  if (order.value._duplicateCount) list.push({ label: `重复 ${order.value._duplicateCount}`, tone: 'orange' });
  if (order.value._hasOtherMonthSettlement) list.push({ label: '跨月另结', tone: 'blue' });
  if (order.value.isRework) list.push({ label: '返工', tone: 'red' });
  if (order.value.isAdjustment) list.push({ label: '调整单', tone: 'orange' });
  if (sealed.value) list.push({ label: '已封单', tone: 'orange' });
  return list;
});

const moreActions = computed(() => {
  const list: { key: string; label: string; dividerBefore?: boolean; disabled?: boolean }[] = [];
  if (allowEdit.value && isUnaudited.value && !sealed.value) list.push({ key: 'edit', label: '编辑工单' });
  list.push({ key: 'copyOrderNo', label: '复制工单号', disabled: !order.value.orderNo });
  if (order.value.plateNumber) list.push({ key: 'copyPlate', label: '复制车牌' });
  return list;
});

async function copyText(text?: string) {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    window.$message?.success('已复制到剪贴板');
  } catch {
    window.$message?.warning('当前环境不支持自动复制，请手动选择文本');
  }
}

function handleMore(key: string) {
  if (key === 'edit') {
    emit('edit', order.value.id);
  } else if (key === 'copyOrderNo') {
    void copyText(order.value.orderNo);
  } else if (key === 'copyPlate') {
    void copyText(order.value.plateNumber);
  }
}

function close() {
  emit('update:show', false);
}

function handleAudit() {
  if (!allowAudit.value) {
    window.$message?.warning('无权限审核工单');
    return;
  }
  emit('audit', order.value);
}

function handleAbnormal() {
  if (!allowAbnormal.value) {
    window.$message?.warning('无权限标记异常');
    return;
  }
  emit('abnormal', order.value);
}

function handleEdit() {
  if (!allowEdit.value) {
    window.$message?.warning('无权限编辑工单');
    return;
  }
  emit('edit', order.value.id);
}

/** 底部是否存在可用操作按钮（用于决定是否显示「关闭」） */
const hasFooterAction = computed(() => {
  if (sealed.value) return false;
  return (
    (allowAbnormal.value && (isAudited.value || isAbnormal.value)) ||
    (allowEdit.value && isUnaudited.value) ||
    (allowAudit.value && isUnaudited.value)
  );
});
</script>

<template>
  <NDrawer
    :show="show"
    :width="720"
    placement="right"
    class="cc-drawer wo-detail-drawer"
    @update:show="(v: boolean) => emit('update:show', v)"
  >
    <NDrawerContent :native-scrollbar="false" closable body-content-style="padding: 0;">
      <template #header>
        <div class="detail-head">
          <span class="detail-head__title">工单详情</span>
          <OrderStatusPill v-if="order.status" :status="order.status" />
          <div class="cc-marks">
            <TagMark v-for="mark in marks.slice(0, 3)" :key="mark.label" :label="mark.label" :tone="mark.tone" :icon="mark.icon" />
          </div>
          <div class="detail-head__more">
            <RowActions :items="moreActions" @select="handleMore" />
          </div>
        </div>
      </template>

      <div v-if="order.id" class="detail-body">
        <!-- hero strip -->
        <div class="detail-hero">
          <div class="detail-hero__main">
            <div class="detail-hero__plate cc-plate">
              {{ order.plateNumber || '未填写车牌' }}
            </div>
            <div class="detail-hero__no cc-num">{{ order.orderNo || '未填写工单号' }}</div>
            <div class="detail-hero__meta">
              <span>{{ order.carModel || '未填写车型' }}</span>
              <i />
              <span>{{ order.brand || '未填写品牌' }}</span>
              <i />
              <span>{{ formatDate(order.orderDate) }}</span>
              <i />
              <span>{{ order.shop?.name || '未关联门店' }}</span>
            </div>
          </div>
          <div class="detail-hero__total">
            <div class="detail-hero__num cc-num" :class="{ 'is-negative': Number(order.totalPaintCount) < 0 }">
              {{ formatPaintCount(Number(order.totalPaintCount)) }}<small>幅</small>
            </div>
            <div class="detail-hero__label">总幅数</div>
            <div
              v-if="canShowAmount"
              class="cc-num"
              style="margin-top: 4px; font-size: 13px; font-weight: 600; color: var(--w-blue, #2563eb)"
            >
              产值 {{ formatMoney(amountTotal) }}
            </div>
          </div>
        </div>

        <!-- 现场照片 -->
        <section class="detail-section">
          <div class="detail-section__title">
            现场照片 <span>{{ images.length }}</span>
          </div>
          <div v-if="images.length" class="detail-photos">
            <NImage
              v-for="img in images"
              :key="img.id"
              :src="getImageUrl(img.url)"
              :width="96"
              :height="96"
              object-fit="cover"
              :preview-src="getImageUrl(img.url)"
              lazy
              class="detail-photo"
            />
          </div>
          <div v-else class="detail-empty-line">该工单暂无现场照片</div>
        </section>

        <!-- 喷漆项目 -->
        <section class="detail-section">
          <div class="detail-section__title">
            喷漆项目 <span>{{ items.length }}</span>
          </div>
          <div class="detail-table">
            <table>
              <thead>
                <tr>
                  <th>部位</th>
                  <th class="is-num">数量</th>
                  <th class="is-num">新件</th>
                  <th>特殊车漆</th>
                  <th class="is-num">幅数</th>
                  <th v-if="canShowAmount" class="is-num">金额</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="item in items" :key="item.id || item.categoryId">
                  <td class="detail-table__name">{{ item.category?.name || item.categoryId || '—' }}</td>
                  <td class="is-num cc-num">{{ item.quantity ?? 0 }}</td>
                  <td class="is-num cc-num">{{ item.newPartQuantity ?? 0 }}</td>
                  <td>
                    <span v-if="item.specialPaint" class="cc-mark cc-mark--blue">
                      {{ item.specialPaint.name }} ×{{ item.specialPaint.multiplier }}
                    </span>
                    <span v-else class="detail-dash">—</span>
                  </td>
                  <td class="is-num cc-num detail-table__paint">
                    {{ formatPaintCount(Number(item.paintCount || 0)) }}
                  </td>
                  <td v-if="canShowAmount" class="is-num cc-num">
                    {{ item.amount !== null && item.amount !== undefined ? formatMoney(item.amount) : '—' }}
                  </td>
                </tr>
                <tr v-if="!items.length">
                  <td :colspan="canShowAmount ? 6 : 5" class="detail-table__empty">该工单没有喷漆项目明细</td>
                </tr>
              </tbody>
              <tfoot v-if="items.length">
                <tr>
                  <td :colspan="canShowAmount ? 5 : 4">合计</td>
                  <td class="is-num cc-num">{{ formatPaintCount(itemTotal) }}</td>
                  <td v-if="canShowAmount" class="is-num cc-num">{{ formatMoney(amountTotal) }}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </section>

        <!-- 基本信息 -->
        <section class="detail-section">
          <div class="detail-section__title">基本信息</div>
          <div class="detail-info">
            <div class="detail-info__item">
              <span>工单号</span>
              <b class="cc-num">{{ order.orderNo || '—' }}</b>
            </div>
            <div class="detail-info__item">
              <span>工单日期</span>
              <b>{{ formatDate(order.orderDate) }}</b>
            </div>
            <div class="detail-info__item">
              <span>结算月份</span>
              <b class="cc-num">{{ order.settlementMonth || '—' }}</b>
            </div>
            <div class="detail-info__item">
              <span>门店</span>
              <b>{{ order.shop?.name || '—' }}</b>
            </div>
            <div class="detail-info__item">
              <span>车型</span>
              <b>{{ order.carModel || '—' }}</b>
            </div>
            <div class="detail-info__item">
              <span>客户电话</span>
              <b class="cc-num">{{ order.phone || order.customerName || '—' }}</b>
            </div>
          </div>
          <p v-if="order.isRework && order.reworkRemark" class="detail-note">
            返工原因：{{ order.reworkRemark }}
          </p>
          <p v-if="order.abnormalRemark" class="detail-note is-danger">异常原因：{{ order.abnormalRemark }}</p>
        </section>
      </div>
      <div v-else class="detail-body">
        <EmptyState title="未获取到工单数据" description="工单可能已被删除，请关闭后刷新列表" />
      </div>

      <template #footer>
        <div class="detail-foot">
          <div class="detail-foot__total">
            <span>合计幅数</span>
            <b class="cc-num">{{ formatPaintCount(Number(order.totalPaintCount || 0)) }}</b>
          </div>
          <div class="detail-foot__actions">
            <NButton v-if="allowAbnormal && isAudited && !sealed" class="cc-btn-danger" @click="handleAbnormal">
              标记异常
            </NButton>
            <NButton v-if="allowAbnormal && isAbnormal && !sealed" @click="handleAbnormal">处理异常</NButton>
            <NButton v-if="allowEdit && isUnaudited && !sealed" @click="handleEdit">编辑</NButton>
            <NButton
              v-if="allowAudit && isUnaudited && !sealed"
              type="primary"
              @click="handleAudit"
            >
              审核通过
            </NButton>
            <NButton v-if="!hasFooterAction" @click="close">关闭</NButton>
          </div>
        </div>
      </template>
    </NDrawerContent>
  </NDrawer>
</template>

<style scoped>
.detail-head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.detail-head__title {
  color: var(--w-ink);
  font-size: 16px;
  font-weight: 700;
}

.detail-head__more {
  margin-left: auto;
}

.detail-body {
  padding: 16px 20px 20px;
}

.detail-hero {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 14px 16px;
  border: 1px solid var(--w-line);
  border-radius: 14px;
  background: var(--w-table-head);
}

.detail-hero__main {
  min-width: 0;
}

.detail-hero__plate {
  color: var(--w-ink);
  font-size: 18px;
  font-weight: 700;
}

.detail-hero__no {
  margin-top: 2px;
  color: var(--w-ink2);
  font-size: 13px;
  font-weight: 600;
}

.detail-hero__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: 8px;
  color: var(--w-ink3);
  font-size: 12px;
}

.detail-hero__meta i {
  width: 1px;
  height: 10px;
  background: var(--w-line2);
}

.detail-hero__total {
  flex-shrink: 0;
  text-align: right;
}

.detail-hero__num {
  color: var(--w-ink);
  font-size: 28px;
  font-weight: 700;
  line-height: 1.1;
}

.detail-hero__num.is-negative {
  color: var(--w-red);
}

.detail-hero__num small {
  margin-left: 3px;
  color: var(--w-ink3);
  font-size: 12px;
  font-weight: 600;
}

.detail-hero__label {
  margin-top: 2px;
  color: var(--w-ink3);
  font-size: 11.5px;
}

.detail-section {
  margin-top: 18px;
}

.detail-section__title {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 10px;
  color: var(--w-ink);
  font-size: 14px;
  font-weight: 700;
}

.detail-section__title span {
  color: var(--w-ink4);
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.detail-photos {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.detail-photo {
  overflow: hidden;
  border-radius: 10px;
  border: 1px solid var(--w-line);
}

.detail-empty-line {
  padding: 14px;
  border: 1px dashed var(--w-line2);
  border-radius: 10px;
  color: var(--w-ink4);
  font-size: 12.5px;
  text-align: center;
}

.detail-table {
  overflow: hidden;
  border: 1px solid var(--w-line);
  border-radius: 12px;
}

.detail-table table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}

.detail-table th {
  height: 36px;
  padding: 0 12px;
  background: var(--w-table-head);
  color: var(--w-ink3);
  font-size: 12px;
  font-weight: 600;
  text-align: left;
  white-space: nowrap;
}

.detail-table td {
  padding: 10px 12px;
  border-top: 1px solid var(--w-line);
  color: var(--w-ink2);
}

.detail-table .is-num {
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.detail-table__name {
  color: var(--w-ink);
  font-weight: 600;
}

.detail-table__paint {
  color: var(--w-ink);
  font-weight: 700;
}

.detail-table__empty {
  padding: 22px 12px;
  color: var(--w-ink4);
  text-align: center;
}

.detail-table tfoot td {
  background: var(--w-table-head);
  color: var(--w-ink);
  font-weight: 700;
}

.detail-dash {
  color: var(--w-ink4);
}

.detail-info {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px 20px;
  padding: 14px 16px;
  border: 1px solid var(--w-line);
  border-radius: 12px;
}

.detail-info__item {
  display: flex;
  align-items: baseline;
  gap: 10px;
  min-width: 0;
  font-size: 13px;
}

.detail-info__item span {
  flex-shrink: 0;
  width: 60px;
  color: var(--w-ink3);
  font-size: 12px;
}

.detail-info__item b {
  overflow: hidden;
  color: var(--w-ink);
  font-weight: 600;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.detail-note {
  margin: 10px 0 0;
  padding: 8px 10px;
  border-radius: 9px;
  background: var(--w-orange-50);
  color: var(--w-orange-t);
  font-size: 12.5px;
  line-height: 1.5;
}

.detail-note.is-danger {
  background: var(--w-red-50);
  color: var(--w-red-t);
}

.detail-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.detail-foot__total {
  display: flex;
  align-items: baseline;
  gap: 8px;
  color: var(--w-ink3);
  font-size: 12.5px;
}

.detail-foot__total b {
  color: var(--w-ink);
  font-size: 20px;
  font-weight: 700;
}

.detail-foot__actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
</style>
