<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import { NButton, NForm, NFormItem, NImage, NInput, NModal, NPagination, NSelect, NUpload, useMessage } from 'naive-ui';
import { getPendingImageStatusLabel, getPendingImageStatusTone } from '@/constants/paint';
import type { PaintPendingImage, PendingImageStatus, PendingImageStatusCounts } from '@/service/api';
import type { PaintOrderStatus } from '@/service/api/paint';
import {
  autoMatchPendingImage,
  correctPendingImageOcr,
  createOrderFromPending,
  deletePendingImage,
  fetchPendingImageCandidates,
  fetchPendingImagePage,
  fetchPendingImageStatusCounts,
  fetchWorkOrderPage,
  manualMatchPendingImage,
  retryOcrPendingImage,
  uploadPendingImage
} from '@/service/api';
import { useShopOptions } from '@/hooks/business/use-shop-options';
import { compressDualImage } from '@/utils/image-compress';
import { canBatchOcr, canPending } from '@/utils/permission';
import { recentMonthOptions } from '@/utils/month-options';
import { resolveUploadUrl } from '@/utils/upload-url';
import EmptyState from '@/components/common/EmptyState.vue';
import FilterBar from '@/components/paint/FilterBar.vue';
import OrderStatusPill from '@/components/paint/OrderStatusPill.vue';
import PageHeader from '@/components/paint/PageHeader.vue';
import RowActions from '@/components/paint/RowActions.vue';
import StatusPill from '@/components/paint/StatusPill.vue';
import StatusTabs from '@/components/paint/StatusTabs.vue';
import TagMark from '@/components/paint/TagMark.vue';
import BatchOcrModal from '../work-order/modules/batch-ocr-modal.vue';

const router = useRouter();
const message = useMessage();

// 图片池各操作逐项对齐后端权限点 paint:pending-image:{upload|match|assign|create-order|correct|retry|delete}
const allowUpload = computed(() => canPending('upload'));
const allowMatch = computed(() => canPending('match'));
const allowAssign = computed(() => canPending('assign'));
const allowCreateOrder = computed(() => canPending('create-order'));
const allowCorrect = computed(() => canPending('correct'));
const allowRetry = computed(() => canPending('retry'));
const allowDelete = computed(() => canPending('delete'));
// 批量 OCR 入口：BatchOcrModal 内部再按 batch-ocr / batch-create 分别校验
const allowBatchOcr = computed(() => canBatchOcr());

// 图片URL拼接：通过Vite代理访问，避免跨域（与工单页保持一致）
function getImageUrl(url: string) {
  if (!url || url.startsWith('http') || url.startsWith('blob:')) return url;
  return resolveUploadUrl(url);
}

function formatDateTime(value?: string | null) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

// ==================== 筛选 ====================
const { shops, shopOptions, ensureShops } = useShopOptions();
const selectedShopId = ref<string | null>(null);
const selectedMonth = ref<string | null>(null);
const keyword = ref('');
const searchInput = ref('');

const shopName = computed(() => shops.value.find(s => s.id === selectedShopId.value)?.name || '未选择门店');
const monthOptions = computed(() => recentMonthOptions());

type TabKey = 'ALL' | 'PENDING' | 'NEEDS_REVIEW' | 'MATCHED' | 'FAILED';
const activeTab = ref<TabKey>('ALL');

/** OCR 生命周期：PENDING/PROCESSING 表示识别中，用户可离开页面 */
function ocrState(item: PaintPendingImage): 'processing' | 'done' | 'failed' {
  const s = item.ocrStatus;
  if (s === 'PENDING' || s === 'PROCESSING') return 'processing';
  if (s === 'FAILED') return 'failed';
  return 'done';
}

const records = ref<PaintPendingImage[]>([]);

// 轮询：存在“识别中”记录时每 3s 原地刷新状态，全部完成自动停止
let pollTimer: ReturnType<typeof setInterval> | null = null;
const hasRecognizing = computed(() => records.value.some(item => ocrState(item) === 'processing'));

function startPollingIfNeeded() {
  if (hasRecognizing.value && !pollTimer) {
    pollTimer = setInterval(() => loadList(), 3000);
  } else if (!hasRecognizing.value && pollTimer) {
    stopPolling();
  }
}
function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

// ==================== 列表 ====================
const total = ref(0);
const current = ref(1);
const size = ref(15);
const loading = ref(false);
const counts = reactive<PendingImageStatusCounts>({
  PENDING: 0,
  MATCHED: 0,
  NEEDS_REVIEW: 0,
  MANUAL: 0,
  FAILED: 0,
  total: 0
});

const tabItems = computed(() => [
  { key: 'ALL', label: '全部', count: counts.total },
  { key: 'PENDING', label: '待匹配', count: counts.PENDING },
  { key: 'NEEDS_REVIEW', label: '待确认', count: counts.NEEDS_REVIEW },
  { key: 'MATCHED', label: '已归类', count: counts.MATCHED + counts.MANUAL },
  { key: 'FAILED', label: '失败', count: counts.FAILED }
]);

const activeTabLabel = computed(() => tabItems.value.find(t => t.key === activeTab.value)?.label || '全部');

async function loadShops() {
  try {
    const list = await ensureShops();
    if (list.length > 0 && !selectedShopId.value) {
      selectedShopId.value = list[0].id;
    }
  } catch {
    // 门店加载失败不阻断页面（列表内已有空态提示）
  }
}

async function loadCounts() {
  try {
    const { data, error } = await fetchPendingImageStatusCounts(
      selectedShopId.value || undefined,
      selectedMonth.value || undefined
    );
    if (!error && data) Object.assign(counts, data);
  } catch {
    // ignore
  }
}

async function loadList(reset = false) {
  if (!selectedShopId.value) {
    message.warning('请先选择门店');
    return;
  }
  if (reset) current.value = 1;
  loading.value = true;
  try {
    const { data }: any = await fetchPendingImagePage({
      current: current.value,
      size: size.value,
      shopId: selectedShopId.value || undefined,
      settlementMonth: selectedMonth.value || undefined,
      status: activeTab.value === 'ALL' ? undefined : (activeTab.value as PendingImageStatus),
      keyword: keyword.value || undefined
    });
    records.value = data?.records || [];
    total.value = data?.total || 0;
    loadCounts();
  } catch {
    records.value = [];
  } finally {
    loading.value = false;
    startPollingIfNeeded();
  }
}

function onFilterChange() {
  loadList(true);
}

function onTabChange(key: string) {
  activeTab.value = key as TabKey;
  loadList(true);
}

function applyKeyword() {
  keyword.value = searchInput.value.trim();
  loadList(true);
}

function resetFilters() {
  searchInput.value = '';
  keyword.value = '';
  selectedMonth.value = null;
  activeTab.value = 'ALL';
  loadList(true);
}

const hasActiveFilter = computed(
  () =>
    Boolean(searchInput.value) ||
    Boolean(selectedMonth.value) ||
    activeTab.value !== 'ALL' ||
    Boolean(selectedShopId.value)
);

// ==================== 上传 ====================
const uploading = ref(false);
const uploadProgress = reactive({ done: 0, total: 0 });
// 上传来源：POOL=匹配(图片池直接上传) / CREATE=新建(OCR 后自动建单)，对齐 h5 上传模式
const uploadSource = ref<'POOL' | 'CREATE'>('POOL');

async function handleUploadFile({ file, onFinish, onError }: any) {
  if (!allowUpload.value) {
    message.warning('无权限上传图片');
    onError();
    return;
  }
  const ori = file.file as File;
  if (!selectedShopId.value) {
    message.warning('请先选择门店');
    onError();
    return;
  }
  try {
    const { hd, thumbnail } = await compressDualImage(ori);
    const fd = new FormData();
    fd.append('file', hd, ori.name);
    fd.append('thumbnail', thumbnail);
    fd.append('shopId', selectedShopId.value);
    if (selectedMonth.value) fd.append('settlementMonth', selectedMonth.value);
    await uploadPendingImage(fd, uploadSource.value);
    onFinish();
    uploadProgress.done += 1;
    if (uploadProgress.done >= uploadProgress.total) {
      uploading.value = false;
      message.success(`上传完成 ${uploadProgress.done} 张，正在后台识别…`);
      loadList();
    }
  } catch (e: any) {
    onError();
    message.error(`上传失败: ${e?.message || e}`);
  }
}

function onUploadChange({ fileList }: any) {
  if (fileList.length > 0 && !uploading.value) {
    uploading.value = true;
    uploadProgress.done = 0;
    uploadProgress.total = fileList.length;
  }
}

// ==================== 批量 OCR ====================
const batchOcrVisible = ref(false);

function openBatchOcr() {
  if (!allowBatchOcr.value) {
    message.warning('无权限使用批量 OCR');
    return;
  }
  if (!selectedShopId.value) {
    message.warning('请先选择门店');
    return;
  }
  batchOcrVisible.value = true;
}

// ==================== 操作 ====================
async function onAutoMatch(item: PaintPendingImage) {
  if (!allowMatch.value) {
    message.warning('无权限匹配工单');
    return;
  }
  try {
    const { data: res }: any = await autoMatchPendingImage(item.id);
    if (res?.status === 'MATCHED' || res?.status === 'MANUAL') {
      message.success(`已归类到工单 ${item.order?.orderNo || ''}`);
    } else if (res?.status === 'NEEDS_REVIEW') {
      message.info('命中多个候选，请人工确认');
    } else {
      message.info(res?.remark || '暂无匹配');
    }
    loadList();
  } catch (e: any) {
    message.error(e?.message || '操作失败');
  }
}

async function onRetryOcr(item: PaintPendingImage) {
  if (!allowRetry.value) {
    message.warning('无权限重新识别');
    return;
  }
  try {
    await retryOcrPendingImage(item.id);
    message.success('已提交重试，正在后台识别…');
    loadList();
  } catch (e: any) {
    message.error(e?.message || '操作失败');
  }
}

async function onCreateOrder(item: PaintPendingImage) {
  if (!allowCreateOrder.value) {
    message.warning('无权限补建工单');
    return;
  }
  try {
    await createOrderFromPending(item.id, selectedMonth.value || undefined);
    message.success('已补建工单并归类');
    loadList();
  } catch (e: any) {
    message.error(e?.message || '操作失败');
  }
}

async function onDelete(item: PaintPendingImage) {
  if (!allowDelete.value) {
    message.warning('无权限删除图片');
    return;
  }
  try {
    await deletePendingImage(item.id);
    message.success('已删除');
    loadList();
  } catch (e: any) {
    message.error(e?.message || '操作失败');
  }
}

function goOrder(item: PaintPendingImage) {
  if (item.matchedOrderId) {
    router.push({ name: 'paint_work-order', query: { id: item.matchedOrderId } });
    return;
  }
  if (item.order?.orderNo) {
    router.push({ name: 'paint_work-order', query: { orderNo: item.order.orderNo } });
    return;
  }
  message.info('该图片尚未关联工单');
}

function hasRecognized(item: PaintPendingImage) {
  return Boolean(item.ocrOrderNo || item.ocrPlateNumber);
}

/** 卡片主操作：随状态变化（待匹配→匹配工单 / 手动匹配；待确认→确认归类；已归类→查看工单；失败→重试识别） */
const MAIN_ACTION_ICONS: Record<string, string> = {
  auto: 'mdi:link-variant',
  assign: 'mdi:link-variant',
  view: 'mdi:eye',
  retry: 'mdi:refresh'
};

function mainAction(item: PaintPendingImage): { key: string; label: string } | null {
  if (ocrState(item) === 'processing') return null;
  const isMatched = item.status === 'MATCHED' || item.status === 'MANUAL';
  if (isMatched) return { key: 'view', label: '查看工单' };
  if (item.status === 'PENDING') {
    if (hasRecognized(item)) {
      return allowMatch.value ? { key: 'auto', label: '匹配工单' } : null;
    }
    return allowAssign.value ? { key: 'assign', label: '手动匹配' } : null;
  }
  if (item.status === 'NEEDS_REVIEW') return allowAssign.value ? { key: 'assign', label: '确认归类' } : null;
  if (item.status === 'FAILED') return allowRetry.value ? { key: 'retry', label: '重试识别' } : null;
  return null;
}

function runMainAction(item: PaintPendingImage) {
  const action = mainAction(item);
  if (!action) return;
  if (action.key === 'auto') onAutoMatch(item);
  else if (action.key === 'assign') openMatchModal(item);
  else if (action.key === 'view') goOrder(item);
  else if (action.key === 'retry') onRetryOcr(item);
}

function cardActionItems(item: PaintPendingImage) {
  const items: { key: string; label: string; danger?: boolean; dividerBefore?: boolean }[] = [];
  if (canCorrect(item)) items.push({ key: 'correct', label: '修正 OCR' });
  if (allowRetry.value && ocrState(item) !== 'processing') items.push({ key: 'retry', label: '重新识别' });
  if (ocrState(item) !== 'processing' && item.status !== 'MATCHED' && item.status !== 'MANUAL') {
    if (allowAssign.value) items.push({ key: 'assign', label: '手动指派工单' });
    if (allowCreateOrder.value) items.push({ key: 'create', label: '补建工单' });
  }
  if (allowDelete.value) {
    items.push({ key: 'delete', label: '删除图片', danger: true, dividerBefore: items.length > 0 });
  }
  return items;
}

function handleCardAction(item: PaintPendingImage, key: string) {
  if (key === 'correct') openCorrectModal(item);
  else if (key === 'retry') onRetryOcr(item);
  else if (key === 'assign') openMatchModal(item);
  else if (key === 'create') onCreateOrder(item);
  else if (key === 'delete') {
    if (!window.$dialog) {
      onDelete(item);
      return;
    }
    window.$dialog.warning({
      title: '删除这张图片？',
      content: '未归类的图片会同时删除原文件，删除后无法恢复。',
      positiveText: '删除',
      negativeText: '取消',
      onPositiveClick: () => onDelete(item)
    });
  }
}

// 看原图
const preview = reactive({ show: false, url: '' });
function openPreview(item: PaintPendingImage) {
  preview.url = getImageUrl(item.url);
  preview.show = true;
}

// ==================== 人工指派弹窗 ====================
const matchModal = reactive({
  show: false,
  pendingId: '',
  candidates: [] as any[],
  searchKeyword: '',
  searching: false
});
const searchResults = ref<any[]>([]);

function openMatchModal(item: PaintPendingImage) {
  if (!allowAssign.value) {
    message.warning('无权限指派工单');
    return;
  }
  matchModal.pendingId = item.id;
  matchModal.searchKeyword = '';
  searchResults.value = [];
  matchModal.show = true;
  loadCandidates(item.id);
}

async function loadCandidates(id: string) {
  try {
    const { data }: any = await fetchPendingImageCandidates(id);
    matchModal.candidates = data || [];
  } catch {
    matchModal.candidates = [];
  }
}

async function searchOrders() {
  if (!matchModal.searchKeyword.trim() || !selectedShopId.value) return;
  matchModal.searching = true;
  try {
    const { data: res }: any = await fetchWorkOrderPage({
      shopId: selectedShopId.value || undefined,
      settlementMonth: selectedMonth.value || undefined,
      current: 1,
      size: 20,
      // 复用 plateNumber/customerName 字段做关键词搜索
      plateNumber: matchModal.searchKeyword.trim()
    } as any);
    searchResults.value = res?.records || [];
    // 同时搜工单号
    const { data: res2 }: any = await fetchWorkOrderPage({
      shopId: selectedShopId.value || undefined,
      settlementMonth: selectedMonth.value || undefined,
      current: 1,
      size: 20,
      customerName: matchModal.searchKeyword.trim()
    } as any);
    const merged = [...(res?.records || []), ...(res2?.records || [])];
    const seen = new Set<string>();
    searchResults.value = merged.filter((o: any) => {
      if (seen.has(o.id)) return false;
      seen.add(o.id);
      return true;
    });
  } catch {
    searchResults.value = [];
  } finally {
    matchModal.searching = false;
  }
}

async function confirmMatch(orderId: string) {
  if (!allowAssign.value) {
    message.warning('无权限指派工单');
    return;
  }
  try {
    await manualMatchPendingImage(matchModal.pendingId, orderId);
    message.success('已归类');
    matchModal.show = false;
    loadList();
  } catch (e: any) {
    message.error(e?.response?.data?.message || e?.message || '操作失败');
  }
}

// ==================== 修正识别结果 ====================
// 待匹配(PENDING)/待确认(NEEDS_REVIEW)/失败(FAILED) 均可修正后重新匹配
function canCorrect(item: PaintPendingImage) {
  return allowCorrect.value && ocrState(item) !== 'processing' && item.status !== 'MATCHED' && item.status !== 'MANUAL';
}

const correctModal = reactive({
  show: false,
  submitting: false,
  pendingId: '',
  previewUrl: ''
});
const correctForm = reactive<Record<string, string>>({
  orderNo: '',
  plateNumber: '',
  vin: '',
  carModel: '',
  brand: '',
  customerName: '',
  phone: '',
  date: ''
});
const correctMonth = ref<string | null>(null);

const correctFields: { key: string; label: string; placeholder: string }[] = [
  { key: 'orderNo', label: '工单号', placeholder: '用于匹配工单的关键字段' },
  { key: 'plateNumber', label: '车牌号', placeholder: '工单号缺失时按车牌匹配' },
  { key: 'vin', label: '车架号', placeholder: 'VIN' },
  { key: 'carModel', label: '车型', placeholder: '如 别克君威' },
  { key: 'brand', label: '品牌', placeholder: '如 别克' },
  { key: 'customerName', label: '客户名称', placeholder: '客户姓名' },
  { key: 'phone', label: '电话', placeholder: '联系电话' },
  { key: 'date', label: '工单日期', placeholder: 'YYYY-MM-DD' }
];

function openCorrectModal(item: PaintPendingImage) {
  if (!allowCorrect.value) {
    message.warning('无权限修正识别结果');
    return;
  }
  correctModal.pendingId = item.id;
  correctModal.previewUrl = getImageUrl(item.url);
  correctForm.orderNo = item.ocrOrderNo || '';
  correctForm.plateNumber = item.ocrPlateNumber || '';
  correctForm.vin = item.ocrVin || '';
  correctForm.carModel = item.ocrCarModel || '';
  correctForm.brand = item.ocrBrand || '';
  correctForm.customerName = item.ocrCustomerName || '';
  correctForm.phone = item.ocrPhone || '';
  correctForm.date = item.ocrDate || '';
  correctMonth.value = item.settlementMonth || null;
  correctModal.show = true;
}

async function submitCorrect(rematch: boolean) {
  if (!allowCorrect.value) {
    message.warning('无权限修正识别结果');
    return;
  }
  if (!correctModal.pendingId) return;
  correctModal.submitting = true;
  try {
    const { data }: any = await correctPendingImageOcr(
      correctModal.pendingId,
      {
        orderNo: correctForm.orderNo,
        plateNumber: correctForm.plateNumber,
        vin: correctForm.vin,
        carModel: correctForm.carModel,
        brand: correctForm.brand,
        customerName: correctForm.customerName,
        phone: correctForm.phone,
        date: correctForm.date,
        settlementMonth: correctMonth.value || ''
      },
      rematch
    );
    const res = data?.match;
    if (!rematch) {
      message.success('识别结果已保存');
    } else if (res?.status === 'MATCHED' || res?.status === 'MANUAL') {
      message.success('已修正并归类到工单');
    } else if (res?.status === 'NEEDS_REVIEW') {
      message.info('已修正，命中多个候选，请人工指派');
    } else {
      message.info(res?.remark || '已修正，仍未匹配到工单');
    }
    correctModal.show = false;
    loadList();
  } catch (e: any) {
    message.error(e?.message || '操作失败');
  } finally {
    correctModal.submitting = false;
  }
}

// ==================== 生命周期 ====================
onMounted(async () => {
  await loadShops();
  if (selectedShopId.value) loadList(true);
});

onUnmounted(() => stopPolling());
</script>

<template>
  <div class="pi-page">
    <PageHeader icon="mdi:image-multiple" title="图片池">
      <template #sub>
        {{ shopName }} · {{ selectedMonth || '全部月份' }} · 共
        <b class="pi-strong">{{ counts.total }}</b>
        张 · 待匹配 {{ counts.PENDING }} / 待确认 {{ counts.NEEDS_REVIEW }} / 失败 {{ counts.FAILED }}
      </template>
      <template #actions>
        <NButton :disabled="!allowBatchOcr || !selectedShopId" @click="openBatchOcr">
          <template #icon><SvgIcon icon="mdi:text-recognition" /></template>
          批量 OCR
        </NButton>
        <NSelect
          v-if="allowUpload"
          v-model:value="uploadSource"
          :options="[
            { label: '匹配建池', value: 'POOL' },
            { label: '新建工单', value: 'CREATE' }
          ]"
          class="pi-source"
        />
        <NUpload
          v-if="allowUpload"
          :show-file-list="false"
          multiple
          accept="image/jpeg,image/png,image/gif,image/webp"
          :custom-request="handleUploadFile"
          @change="onUploadChange"
        >
          <NButton type="primary" :loading="uploading">
            <template #icon><SvgIcon icon="mdi:image-plus-outline" /></template>
            {{ uploading ? `上传中 ${uploadProgress.done}/${uploadProgress.total}` : '上传图片' }}
          </NButton>
        </NUpload>
      </template>
    </PageHeader>

    <!-- 筛选栏 -->
    <FilterBar>
      <NInput
        v-model:value="searchInput"
        placeholder="搜索工单号 / 车牌"
        clearable
        class="pi-search"
        @keyup.enter="applyKeyword"
        @clear="applyKeyword"
      >
        <template #prefix><SvgIcon icon="mdi:magnify" class="text-16px" /></template>
      </NInput>
      <NSelect
        v-model:value="selectedShopId"
        :options="shopOptions"
        placeholder="选择门店"
        class="pi-shop"
        @update:value="onFilterChange"
      />
      <NSelect
        v-model:value="selectedMonth"
        :options="monthOptions"
        placeholder="全部月份"
        clearable
        class="pi-month"
        @update:value="onFilterChange"
      />
      <NButton v-if="hasActiveFilter" quaternary class="pi-reset" @click="resetFilters">
        <template #icon><SvgIcon icon="mdi:filter-remove-outline" /></template>
        重置
      </NButton>
      <template #summary>
        共
        <b class="pi-strong">{{ total }}</b>
        张 · 当前：{{ activeTabLabel }}
      </template>
    </FilterBar>

    <!-- 状态页签 -->
    <StatusTabs :model-value="activeTab" :items="tabItems" @update:model-value="onTabChange" />

    <!-- 卡片列表 -->
    <div v-if="!loading && records.length === 0" class="pi-empty">
      <EmptyState
        :title="!selectedShopId ? '请先选择门店' : '暂无图片'"
        :description="
          !selectedShopId
            ? '选择门店后查看该门店图片池中的工单图片'
            : hasActiveFilter
              ? '切换上方状态页签或调整筛选条件后重试'
              : '上传现场照片到图片池，系统会自动识别并匹配工单'
        "
        icon="mdi:image-multiple-outline"
      />
    </div>
    <div v-else class="pi-grid" :class="{ 'is-loading': loading }">
      <article v-for="item in records" :key="item.id" class="pi-card">
        <!-- 封面 -->
        <div class="pi-cover">
          <NImage
            :src="getImageUrl(item.thumbnailUrl || item.url)"
            :preview-src="getImageUrl(item.url)"
            object-fit="cover"
            class="pi-cover__img"
            show-toolbar
          />
          <div class="pi-cover__status">
            <StatusPill v-if="ocrState(item) === 'processing'" label="识别中" tone="blue" />
            <StatusPill
              v-else
              :label="getPendingImageStatusLabel(item.status)"
              :tone="getPendingImageStatusTone(item.status)"
            />
          </div>
          <div v-if="item.source" class="pi-cover__source">
            <TagMark :label="item.source === 'CREATE' ? '新建' : '匹配'" tone="neutral" />
          </div>
        </div>

        <!-- 信息 -->
        <div class="pi-card__body">
          <div class="pi-card__plate-row">
            <span class="pi-plate" :class="{ 'is-empty': !item.ocrPlateNumber }">
              {{ item.ocrPlateNumber || '未识别到车牌' }}
            </span>
            <span class="pi-card__month">{{ item.settlementMonth || '未指定月份' }}</span>
          </div>
          <div class="pi-meta">
            <span class="pi-meta__item">
              工单号
              <b>{{ item.ocrOrderNo || '—' }}</b>
            </span>
            <span class="pi-meta__item">{{ item.ocrCarModel || '未识别车型' }}</span>
          </div>
          <div class="pi-meta">
            <span class="pi-meta__item">{{ formatDateTime(item.createdAt) || '—' }}</span>
            <span class="pi-meta__item">{{ item.source === 'CREATE' ? '新建工单' : '匹配建池' }}</span>
          </div>
          <div v-if="item.matchRemark" class="pi-remark" :title="item.matchRemark">
            {{ item.matchRemark }}
          </div>
          <div v-if="item.matchedOrderId && item.order" class="pi-matched">
            <SvgIcon icon="mdi:link-variant" class="text-13px" />
            <span class="pi-matched__text">
              已归类：{{ item.order.orderNo || item.order.plateNumber || item.order.id }}
            </span>
          </div>
        </div>

        <!-- 操作 -->
        <div class="pi-card__foot">
          <template v-if="ocrState(item) === 'processing'">
            <span class="pi-processing">
              <SvgIcon icon="mdi:loading" class="pi-spin text-14px" />
              识别中，请稍候…
            </span>
          </template>
          <NButton
            v-else-if="mainAction(item)"
            size="small"
            type="primary"
            class="cc-row-main"
            @click="runMainAction(item)"
          >
            <template #icon>
              <SvgIcon :icon="MAIN_ACTION_ICONS[mainAction(item)?.key || ''] || 'mdi:chevron-right'" />
            </template>
            {{ mainAction(item)?.label }}
          </NButton>
          <span v-else class="pi-processing">暂无可用操作</span>
          <div class="pi-card__tools">
            <NButton
              size="small"
              quaternary
              class="cc-icon-btn"
              aria-label="看原图"
              title="看原图"
              @click="openPreview(item)"
            >
              <SvgIcon icon="mdi:image-outline" class="text-16px" />
            </NButton>
            <RowActions :items="cardActionItems(item)" @select="key => handleCardAction(item, key)" />
          </div>
        </div>
      </article>

      <div v-if="loading" class="pi-loading">
        <SvgIcon icon="mdi:loading" class="pi-spin text-22px" />
        <span>加载中…</span>
      </div>
    </div>

    <!-- 分页 -->
    <div v-if="records.length > 0" class="pi-pager">
      <NPagination
        v-model:page="current"
        :item-count="total"
        :page-size="size"
        show-quick-jumper
        @update:page="loadList()"
      />
    </div>

    <!-- 原图预览 -->
    <NModal
      v-model:show="preview.show"
      :mask-style="{ background: 'rgba(11,21,38,.78)' }"
      :card-style="{ background: 'transparent', boxShadow: 'none', padding: 0, width: 'auto' }"
      :show-icon="false"
      :bordered="false"
      preset="card"
      style="max-width: 88vw"
    >
      <img :src="preview.url" class="pi-lightbox__img" alt="原图预览" />
    </NModal>

    <!-- 修正识别结果弹窗 -->
    <NModal
      v-model:show="correctModal.show"
      preset="card"
      title="修正识别结果"
      class="cc-modal"
      style="width: 780px; max-width: 95vw"
    >
      <div class="pi-correct">
        <div class="pi-correct__left">
          <NImage :src="correctModal.previewUrl" object-fit="contain" height="240" width="100%" />
          <div class="pi-correct__hint">结算月份用于限定匹配范围，留空则在该门店全部月份中匹配。</div>
          <NSelect v-model:value="correctMonth" :options="monthOptions" placeholder="结算月份（不限）" clearable />
        </div>
        <div class="pi-correct__right">
          <NForm label-placement="top" size="small" :show-require-mark="false">
            <div class="pi-correct__fields">
              <NFormItem v-for="f in correctFields" :key="f.key" :label="f.label">
                <NInput v-model:value="correctForm[f.key]" :placeholder="f.placeholder" clearable />
              </NFormItem>
            </div>
          </NForm>
        </div>
      </div>
      <template #footer>
        <div class="pi-modal__foot">
          <NButton @click="correctModal.show = false">取消</NButton>
          <NButton :loading="correctModal.submitting" @click="submitCorrect(false)">仅保存</NButton>
          <NButton type="primary" :loading="correctModal.submitting" @click="submitCorrect(true)">
            保存并重新匹配
          </NButton>
        </div>
      </template>
    </NModal>

    <!-- 人工指派弹窗 -->
    <NModal
      v-model:show="matchModal.show"
      preset="card"
      title="人工指派到工单"
      class="cc-modal"
      style="width: 720px; max-width: 95vw"
    >
      <div class="pi-match">
        <div class="pi-match__label">候选工单（按 OCR 识别的工单号 / 车牌匹配）</div>
        <div v-if="matchModal.candidates.length" class="pi-match__list">
          <div v-for="o in matchModal.candidates" :key="o.id" class="pi-match__row">
            <div class="pi-match__info">
              <OrderStatusPill :status="o.status as PaintOrderStatus" />
              <span class="pi-match__order">{{ o.orderNo || '（无工单号）' }}</span>
              <span class="pi-match__plate">{{ o.plateNumber || '—' }}</span>
              <span class="pi-match__sub">{{ o.carModel || '' }} {{ o.settlementMonth || '' }}</span>
            </div>
            <NButton size="small" type="primary" class="cc-row-main" @click="confirmMatch(o.id)">归类到此</NButton>
          </div>
        </div>
        <EmptyState v-else title="无候选工单" description="可在下方手动搜索工单后指派" icon="mdi:file-search-outline" />

        <div class="pi-match__label">手动搜索工单</div>
        <div class="pi-match__search">
          <NInput
            v-model:value="matchModal.searchKeyword"
            placeholder="工单号 / 车牌 / 客户名"
            class="pi-match__input"
            @keyup.enter="searchOrders"
          >
            <template #prefix><SvgIcon icon="mdi:magnify" class="text-16px" /></template>
          </NInput>
          <NButton :loading="matchModal.searching" @click="searchOrders">
            <template #icon><SvgIcon icon="mdi:magnify" /></template>
            搜索
          </NButton>
        </div>
        <div v-if="searchResults.length" class="pi-match__list">
          <div v-for="o in searchResults" :key="o.id" class="pi-match__row">
            <div class="pi-match__info">
              <OrderStatusPill :status="o.status as PaintOrderStatus" />
              <span class="pi-match__order">{{ o.orderNo || '（无工单号）' }}</span>
              <span class="pi-match__plate">{{ o.plateNumber || '—' }}</span>
              <span class="pi-match__sub">{{ o.carModel || '' }} {{ o.settlementMonth || '' }}</span>
            </div>
            <NButton size="small" type="primary" class="cc-row-main" @click="confirmMatch(o.id)">归类到此</NButton>
          </div>
        </div>
      </div>
    </NModal>

    <BatchOcrModal
      v-model:show="batchOcrVisible"
      :shop-id="selectedShopId || ''"
      :shop-name="shops.find(s => s.id === selectedShopId)?.name"
      @success="loadList()"
    />
  </div>
</template>

<style scoped>
.pi-page {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 500px;
}

.pi-strong {
  color: var(--w-ink);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.pi-source {
  width: 108px;
}

.pi-search {
  width: 240px;
}

.pi-shop {
  width: 160px;
}

.pi-month {
  width: 132px;
}

.pi-reset {
  color: var(--w-ink3);
}

/* 卡片网格：桌面 5 列 */
.pi-grid {
  position: relative;
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 12px;
}

.pi-grid.is-loading {
  opacity: 0.55;
  pointer-events: none;
}

.pi-card {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--w-line);
  border-radius: 14px;
  background: var(--w-surf);
  transition: border-color 0.14s ease-out;
}

.pi-card:hover {
  border-color: var(--w-line2);
}

.pi-cover {
  position: relative;
  overflow: hidden;
  background: var(--w-table-head);
}

.pi-cover__img {
  display: block;
  width: 100%;
}

.pi-cover__img :deep(img) {
  display: block;
  width: 100%;
  height: 148px;
  object-fit: cover;
}

.pi-cover__status {
  position: absolute;
  top: 8px;
  left: 8px;
}

.pi-cover__source {
  position: absolute;
  top: 8px;
  right: 8px;
}

.pi-card__body {
  flex: 1;
  padding: 10px 12px 8px;
}

.pi-card__plate-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}

.pi-plate {
  overflow: hidden;
  color: var(--w-ink);
  font-size: 15px;
  font-weight: 800;
  letter-spacing: 0.2px;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.pi-plate.is-empty {
  color: var(--w-ink4);
  font-size: 13px;
  font-weight: 600;
}

.pi-card__month {
  flex-shrink: 0;
  color: var(--w-ink4);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
}

.pi-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 4px;
  color: var(--w-ink3);
  font-size: 11.5px;
  line-height: 1.5;
}

.pi-meta__item {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.pi-meta__item b {
  color: var(--w-ink2);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.pi-remark {
  overflow: hidden;
  margin-top: 5px;
  color: var(--w-ink4);
  font-size: 11.5px;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.pi-matched {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-top: 5px;
  color: var(--w-blue-d);
  font-size: 11.5px;
  font-weight: 600;
}

.pi-matched__text {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.pi-card__foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-height: 44px;
  padding: 8px 10px 8px 12px;
  border-top: 1px solid var(--w-line);
}

.pi-card__tools {
  display: flex;
  align-items: center;
  gap: 2px;
}

.pi-processing {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--w-ink4);
  font-size: 12px;
}

.pi-spin {
  animation: pi-spin 1s linear infinite;
}

@keyframes pi-spin {
  to {
    transform: rotate(360deg);
  }
}

.pi-loading {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  color: var(--w-ink3);
  font-size: 12.5px;
}

.pi-empty {
  padding: 40px 16px;
  border: 1px dashed var(--w-line2);
  border-radius: 14px;
  background: var(--w-surf);
}

.pi-pager {
  display: flex;
  justify-content: flex-end;
  padding: 4px 0 8px;
}

/* 原图预览 */
.pi-lightbox__img {
  display: block;
  max-width: 84vw;
  max-height: 82vh;
  margin: 0 auto;
  border-radius: 10px;
  object-fit: contain;
}

/* 修正弹窗 */
.pi-correct {
  display: grid;
  grid-template-columns: 280px minmax(0, 1fr);
  gap: 16px;
}

.pi-correct__hint {
  margin: 8px 0 6px;
  color: var(--w-ink4);
  font-size: 12px;
  line-height: 1.6;
}

.pi-correct__fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0 12px;
}

.pi-modal__foot {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

/* 指派弹窗 */
.pi-match {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.pi-match__label {
  color: var(--w-ink3);
  font-size: 12.5px;
  font-weight: 600;
}

.pi-match__list {
  max-height: 240px;
  overflow: auto;
  border: 1px solid var(--w-line);
  border-radius: 10px;
}

.pi-match__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--w-line);
}

.pi-match__row:last-child {
  border-bottom: none;
}

.pi-match__row:hover {
  background: var(--w-table-head);
}

.pi-match__info {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.pi-match__order {
  color: var(--w-ink);
  font-size: 13px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.pi-match__plate {
  color: var(--w-ink2);
  font-size: 12.5px;
  font-weight: 600;
}

.pi-match__sub {
  color: var(--w-ink4);
  font-size: 11.5px;
}

.pi-match__search {
  display: flex;
  gap: 8px;
}

.pi-match__input {
  flex: 1;
}

@media (max-width: 1440px) {
  .pi-grid {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
}

@media (max-width: 1180px) {
  .pi-grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

@media (max-width: 900px) {
  .pi-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .pi-correct {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (prefers-reduced-motion: reduce) {
  .pi-spin {
    animation: none;
  }
}
</style>
