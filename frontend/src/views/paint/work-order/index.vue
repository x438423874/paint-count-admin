<script setup lang="tsx">
import { computed, h, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
  NAlert,
  NButton,
  NCard,
  NDescriptions,
  NDescriptionsItem,
  NDropdown,
  NInput,
  NModal,
  NPopconfirm,
  NPopover,
  NProgress,
  NRadio,
  NRadioGroup,
  NSelect,
  NSpace,
  NTag,
  NText
} from 'naive-ui';
import { PAINT_ORDER_STATUS_LABEL } from '@/constants/paint';
import {
  auditWorkOrder,
  batchAuditWorkOrders,
  batchSettleWorkOrders,
  batchUnsettleWorkOrders,
  deleteWorkOrder,
  downloadWorkOrderTemplate,
  exportWorkOrderExcel,
  fetchPaintCategoryList,
  fetchWorkOrderById,
  fetchWorkOrderPage,
  fetchWorkOrderSettlements,
  fetchWorkOrderStatusCounts,
  findDuplicateOrders,
  importWorkOrderExcel,
  mergeWorkOrders,
  ocrRecognizeImage,
  quickCreateWorkOrder,
  setAbnormal,
  settleWorkOrder,
  unauditWorkOrder,
  unsettleWorkOrder,
  unvoidWorkOrder,
  updateWorkOrder,
  voidWorkOrder
} from '@/service/api';
import { useTable, useTableOperate } from '@/hooks/common/table';
import { useShopOptions } from '@/hooks/business/use-shop-options';
import { buttonIcon } from '@/utils/icon-slot';
import { compressDualImage } from '@/utils/image-compress';
import { formatPaintCount } from '@/utils/paint-count';
import {
  canAbnormal,
  canAudit,
  canBatchOcr,
  canBatchSettle,
  canBatchUnsettle,
  canCreateWorkOrder,
  canDelete,
  canExportWorkOrder,
  canImportWorkOrder,
  canMerge,
  canQuickCreate,
  canSettle,
  canUnaudit,
  canUnsettle,
  canUnvoidWorkOrder,
  canUpdateWorkOrder,
  canVoidWorkOrder,
  isSuperAdmin
} from '@/utils/permission';
import { formatMoney, isShopAmountEnabled } from '@/utils/price-amount';
import { resolveUploadUrl } from '@/utils/upload-url';
import EmptyState from '@/components/common/EmptyState.vue';
import PageHeader from '@/components/paint/PageHeader.vue';
import FilterBar from '@/components/paint/FilterBar.vue';
import StatusTabs from '@/components/paint/StatusTabs.vue';
import DataTableCard from '@/components/paint/DataTableCard.vue';
import BatchBar from '@/components/paint/BatchBar.vue';
import OrderStatusPill from '@/components/paint/OrderStatusPill.vue';
import TagMark from '@/components/paint/TagMark.vue';
import RowActions from '@/components/paint/RowActions.vue';
import WorkOrderDetailModal from './modules/work-order-detail-modal.vue';
import BatchOcrModal from './modules/batch-ocr-modal.vue';
import OcrCorrectModal from './modules/ocr-correct-modal.vue';
import WorkOrderOperateDrawer from './modules/work-order-operate-drawer.vue';

// 权限控制（computed：权限点异步加载完成后按钮显隐立即刷新；逐项对齐后端 @UsePermissions）
const allowCreate = computed(() => canCreateWorkOrder());
const allowUpdate = computed(() => canUpdateWorkOrder());
const allowQuickCreate = computed(() => canQuickCreate());
const allowImport = computed(() => canImportWorkOrder());
const allowAudit = computed(() => canAudit());
const allowUnaudit = computed(() => canUnaudit());
const allowDelete = computed(() => canDelete());
const allowBatchOcr = computed(() => canBatchOcr());
const allowMerge = computed(() => canMerge());
const allowSettle = computed(() => canSettle());
const allowUnsettle = computed(() => canUnsettle());
const allowBatchSettle = computed(() => canBatchSettle());
const allowBatchUnsettle = computed(() => canBatchUnsettle());
const allowAbnormal = computed(() => canAbnormal());
const allowVoid = computed(() => canVoidWorkOrder());
const allowUnvoid = computed(() => canUnvoidWorkOrder());
const allowExport = computed(() => canExportWorkOrder());
// 一键 OCR 填充内部依次调用 OCR 识别(create) 与更新工单(update)，需同时具备两项权限
const allowBatchOcrFill = computed(() => allowCreate.value && allowUpdate.value);

// 门店走 paint store 共享缓存，全应用只请求一次（原为每页各自 fetchPaintShopList）
const { shops, ensureShops } = useShopOptions();
const allowViewAmount = computed(() => isSuperAdmin());

function canShowRowAmount(row: any): boolean {
  if (!allowViewAmount.value) return false;
  const shop = shops.value.find(s => s.id === row.shopId);
  if (shop) return isShopAmountEnabled(shop.priceRuleConfig);
  return row.totalAmount !== null && row.totalAmount !== undefined;
}

const showSummaryAmount = computed(() => {
  if (!allowViewAmount.value) return false;
  if (extra.value?.totalAmount === null || extra.value?.totalAmount === undefined) return false;
  const sid = (searchParams as any).shopId || selectedShopId.value;
  if (sid) {
    const shop = shops.value.find(s => s.id === sid);
    if (shop) return isShopAmountEnabled(shop.priceRuleConfig);
  }
  return true;
});

const showDetail = ref(false);
const currentOrder = ref<any>(null);
const selectedShopId = ref<string | null>(null);

// 跨月结算明细：按 orderNo 缓存各结算月工单摘要，标签点击时懒加载
type SettlementSummary = {
  id: string;
  settlementMonth: string | null;
  totalPaintCount: string;
  status: string;
};
const settlementDetailMap = ref<Record<string, SettlementSummary[]>>({});

async function loadSettlementDetail(row: any) {
  const orderNo = row.orderNo || '';
  if (!orderNo || settlementDetailMap.value[orderNo]) return;
  settlementDetailMap.value[orderNo] = [];
  const { data, error } = await fetchWorkOrderSettlements(orderNo, row.shopId);
  if (!error) {
    settlementDetailMap.value[orderNo] = (data as any) || [];
  }
}

function renderSettlementDetail(row: any) {
  const orderNo = row.orderNo || '';
  const list = settlementDetailMap.value[orderNo];
  if (!list) return '加载中…';
  if (list.length === 0) return '暂无结算记录';
  return h('div', { style: 'min-width: 240px' }, [
    h('div', { style: 'font-weight: 600; margin-bottom: 6px' }, `跨月结算明细（${orderNo}）`),
    ...list.map(item =>
      h(
        'div',
        {
          key: item.id,
          style:
            'display: flex; justify-content: space-between; gap: 12px; padding: 4px 0; border-bottom: 1px solid var(--w-line); font-size: 13px; cursor: pointer',
          onClick: () => {
            viewDetail(item.id);
          }
        },
        [
          h('span', [
            item.settlementMonth || '未结算',
            (item.settlementMonth || '') === (row.settlementMonth || '')
              ? h('span', { style: 'margin-left: 6px; color: var(--w-blue); font-size: 12px' }, '当前')
              : null
          ]),
          h('span', { style: 'color: var(--w-green); font-weight: 600' }, `${Number(item.totalPaintCount || 0)} 幅`),
          h('span', { style: 'color: var(--w-ink4)' }, PAINT_ORDER_STATUS_LABEL[item.status] || item.status)
        ]
      )
    )
  ]);
}

const route = useRoute();
const router = useRouter();

const { columns, data, getData, getDataByPage, loading, mobilePagination, searchParams, resetSearchParams, extra } =
  useTable({
    apiFn: fetchWorkOrderPage,
    showTotal: true,
    apiParams: {
      current: 1,
      size: 10,
      shopId: undefined as string | undefined,
      plateNumber: undefined as string | undefined,
      orderNo: undefined as string | undefined,
      customerName: undefined as string | undefined,
      status: undefined as string | undefined,
      settlementMonth: undefined as string | undefined,
      isRework: undefined as boolean | undefined,
      isAdjustment: undefined as boolean | undefined,
      categoryId: undefined as string | undefined
    },
    columns: () => [
      {
        type: 'selection',
        align: 'center',
        width: 36
      },
      {
        key: 'orderNo',
        title: '工单',
        minWidth: 250,
        render: (row: any) => {
          const meta = [row.carModel, row.orderDate ? String(row.orderDate).slice(0, 10) : '', row.shop?.name]
            .filter(Boolean)
            .join(' · ');
          return (
            <div class="wo-cell">
              <div class="wo-cell__top">
                {row.plateNumber ? (
                  <button
                    type="button"
                    class="cc-plate wo-plate"
                    title={`查看车辆 ${row.plateNumber}`}
                    onClick={(e: MouseEvent) => {
                      e.stopPropagation();
                      router.push({ path: '/paint/vehicle', query: { plateNumber: row.plateNumber } });
                    }}
                  >
                    {row.plateNumber}
                  </button>
                ) : (
                  <span class="wo-plate wo-plate--empty">未填写车牌</span>
                )}
                <span class="cc-num wo-order-no">{row.orderNo || '—'}</span>
              </div>
              <div class="wo-cell__sub" title={meta}>
                {meta || '—'}
              </div>
            </div>
          );
        }
      },
      {
        key: 'settlementMonth',
        title: '结算月份',
        width: 86,
        render: (row: any) =>
          row.settlementMonth ? <span class="cc-num">{row.settlementMonth}</span> : <span class="wo-dash">—</span>
      },
      {
        key: 'totalPaintCount',
        title: '幅数',
        width: 86,
        align: 'right',
        render: (row: any) => {
          const v = Number(row.totalPaintCount || 0);
          return (
            <div style="display: flex; flex-direction: column; align-items: flex-end">
              <span class={v < 0 ? 'cc-num-right is-negative' : 'cc-num-right'}>{formatPaintCount(v)}</span>
              {canShowRowAmount(row) && (
                <span class="cc-num-right" style="font-size: 11px; color: var(--w-ink3, #64748b); margin-top: 2px">
                  {formatMoney(row.totalAmount)}
                </span>
              )}
            </div>
          );
        }
      },
      {
        key: 'status',
        title: '状态',
        width: 100,
        render: (row: any) => <OrderStatusPill status={row.status} />
      },
      {
        key: 'remark',
        title: '标记',
        width: 196,
        render: (row: any) => {
          const {
            _count: count,
            _hasOtherMonthSettlement: hasOtherMonthSettlement,
            _otherMonthPaintCount: otherMonthPaintCount,
            _isSealed: isSealed,
            _isDuplicate: isDuplicate,
            _duplicateCount: duplicateCount
          } = row;
          const marks: any[] = [];
          const photoCount = count?.images ?? row.images?.length ?? 0;
          if (hasOtherMonthSettlement) {
            marks.push(
              <NPopover
                trigger="click"
                placement="top"
                style="max-width: 340px"
                onUpdateShow={(show: boolean) => {
                  if (show) loadSettlementDetail(row);
                }}
              >
                {{
                  trigger: () => (
                    <span class="wo-mark-btn" title="查看跨月结算明细">
                      <TagMark tone="blue" label={`跨月另结 ${Number(otherMonthPaintCount || 0)}`} />
                    </span>
                  ),
                  default: () => renderSettlementDetail(row)
                }}
              </NPopover>
            );
          }
          if (row.isRework) marks.push(<TagMark tone="red" label="返工" />);
          if (row.isAdjustment) marks.push(<TagMark tone="orange" label="调整单" />);
          if (isSealed) marks.push(<TagMark tone="orange" label="已封单" />);
          if (isDuplicate) marks.push(<TagMark tone="orange" label={`重复 ${duplicateCount || 0}`} />);
          if (photoCount > 0) marks.push(<TagMark icon="mdi:image-outline" label={`${photoCount} 张照片`} />);
          const visible = marks.slice(0, 2);
          const rest = marks.length - visible.length;
          return (
            <div class="cc-marks">
              {visible}
              {rest > 0 && <TagMark label={`+${rest}`} />}
            </div>
          );
        }
      },
      {
        key: 'operate',
        title: '操作',
        width: 212,
        align: 'right',
        fixed: 'right',
        render: (row: any) => renderRowActions(row)
      }
    ]
  });

const { drawerVisible, operateType, editingData, handleAdd, handleEdit, checkedRowKeys } = useTableOperate(
  data as any,
  getData
);

function isPriceRuleEnabledShop(shop?: { priceRuleConfig?: string | null }): boolean {
  try {
    return Boolean(shop?.priceRuleConfig && JSON.parse(shop.priceRuleConfig)?.enabled);
  } catch {
    return false;
  }
}

// 当前选中门店是否未关联模板（元价设置门店由专属模板自动同步，缓存滞后时不误报）
const selectedShopHasNoTemplate = computed(() => {
  if (!selectedShopId.value) return false;
  const shop = shops.value.find(s => s.id === selectedShopId.value);
  return !shop?.standardTemplateId && !isPriceRuleEnabledShop(shop);
});

// 默认当月结算月份
function getCurrentMonth() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

// 合并工单相关
const showMergeModal = ref(false);
const mergeTargetId = ref('');
const mergeOrderNo = ref('');
const duplicateOrders = ref<any[]>([]);
const mergeLoading = ref(false);
const mergeSelectedIds = ref<string[]>([]);

function toggleMergeSelect(orderId: string, checked: boolean) {
  if (checked) {
    if (!mergeSelectedIds.value.includes(orderId)) {
      mergeSelectedIds.value.push(orderId);
    }
  } else {
    mergeSelectedIds.value = mergeSelectedIds.value.filter(id => id !== orderId);
  }
}

interface MergeModalParams {
  orderNo: string;
  currentId: string;
  settlementMonth?: string;
  shopId?: string;
}

async function openMergeModal({ orderNo, currentId, settlementMonth, shopId }: MergeModalParams) {
  if (!allowMerge.value) {
    window.$message?.warning('无权限合并工单');
    return;
  }
  mergeTargetId.value = currentId;
  mergeOrderNo.value = orderNo;
  mergeSelectedIds.value = [];
  const { data: duplicates, error } = await findDuplicateOrders(orderNo, currentId, settlementMonth, shopId);
  if (!error && duplicates) {
    duplicateOrders.value = duplicates;
    // 默认全选
    mergeSelectedIds.value = duplicates.map((o: any) => o.id);
  }
  showMergeModal.value = true;
}

async function handleMerge(sourceIds: string[]) {
  if (!allowMerge.value) {
    window.$message?.warning('无权限合并工单');
    return;
  }
  mergeLoading.value = true;
  const { error } = await mergeWorkOrders(mergeTargetId.value, sourceIds);
  mergeLoading.value = false;
  if (error) return;
  window.$message?.success('工单合并成功');
  showMergeModal.value = false;
  mergeSelectedIds.value = [];
  await getData();
}

// 导入导出相关
const fileInputRef = ref<HTMLInputElement | null>(null);
const importLoading = ref(false);
const showImportResult = ref(false);
const importResult = ref<{
  success: number;
  failed: number;
  errors: string[];
  mode?: 'quantity' | 'paintCount';
} | null>(null);

function triggerImport() {
  if (!allowImport.value) {
    window.$message?.warning('无权限导入工单');
    return;
  }
  fileInputRef.value?.click();
}

async function handleImportFile(e: Event) {
  if (!allowImport.value) {
    window.$message?.warning('无权限导入工单');
    return;
  }
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file || !selectedShopId.value) return;
  input.value = '';

  importLoading.value = true;
  const { data: result, error } = await importWorkOrderExcel(file, selectedShopId.value, searchParams.settlementMonth);
  importLoading.value = false;
  if (error) return;
  if (result) {
    importResult.value = result;
    showImportResult.value = true;
    const modeText = result.mode === 'paintCount' ? '部位幅数' : '数量';
    const msg = `导入完成：成功 ${result.success} 条，失败 ${result.failed} 条（按${modeText}导入）`;
    if (result.failed > 0) {
      window.$message?.warning(msg);
    } else {
      window.$message?.success(msg);
    }
    await getDataByPage();
  }
}

async function handleExport(mode: 'detail' | 'summary' = 'detail') {
  if (!allowExport.value) {
    window.$message?.warning('无权限导出工单');
    return;
  }
  if (!selectedShopId.value) return;
  const { data: blob, error } = await exportWorkOrderExcel(selectedShopId.value, searchParams.settlementMonth, mode);
  if (error) return;
  if (blob) {
    const url = window.URL.createObjectURL(blob as any);
    const a = document.createElement('a');
    a.href = url;
    const shopName = shops.value.find(s => s.id === selectedShopId.value)?.name || '喷漆';
    const suffix = mode === 'summary' ? '汇总' : '台账';
    a.download = `${shopName}_${suffix}_${searchParams.settlementMonth || '全部'}.xlsx`;
    a.click();
    window.URL.revokeObjectURL(url);
  }
}

async function handleDownloadTemplate() {
  if (!selectedShopId.value) return;
  const { data: blob, error } = await downloadWorkOrderTemplate(selectedShopId.value);
  if (error) return;
  if (blob) {
    const url = window.URL.createObjectURL(blob as any);
    const a = document.createElement('a');
    a.href = url;
    const shopName = shops.value.find(s => s.id === selectedShopId.value)?.name || '喷漆';
    a.download = `${shopName}_导入模板.xlsx`;
    a.click();
    window.URL.revokeObjectURL(url);
  }
}

// 批量标注相关
// OCR 单条修正相关
const ocrCorrectVisible = ref(false);
const ocrCorrectOrder = ref<any>(null);
const batchOcrVisible = ref(false);

function openOcrCorrect(row: any) {
  if (!allowUpdate.value) {
    window.$message?.warning('无权限修正工单');
    return;
  }
  ocrCorrectOrder.value = row;
  ocrCorrectVisible.value = true;
}

async function onOcrCorrectSaved() {
  await getData();
}

// 快速录入
const showQuickCreate = ref(false);
const quickShopId = ref<string>('');
const quickSettlementMonth = ref<string>(getCurrentMonth());

// 批量 OCR 填充相关
const showBatchOcrFill = ref(false);
const batchOcrLoading = ref(false);
const batchOcrMode = ref<'selected' | 'all'>('selected');
const batchOcrProgress = ref({ current: 0, total: 0, success: 0, failed: 0, skipped: 0 });
const batchOcrResult = ref<{ success: number; failed: number; skipped: number; details: string[] } | null>(null);
const batchOcrCancelled = ref(false);

// 获取待 OCR 处理的工单列表
function isUnauditedStatus(status?: string): boolean {
  return status === 'DRAFT' || status === 'PENDING';
}

function getOcrPendingOrders(): any[] {
  const source =
    batchOcrMode.value === 'selected' ? data.value.filter((o: any) => checkedRowKeys.value.includes(o.id)) : data.value;
  return source.filter((o: any) => isUnauditedStatus(o.status) && o.images?.length > 0);
}

const OCR_FILL_FIELDS: { key: string; label: string; ocrKey?: string }[] = [
  { key: 'plateNumber', label: '车牌号' },
  { key: 'orderNo', label: '工单号' },
  { key: 'customerName', label: '客户名' },
  { key: 'phone', label: '电话' },
  { key: 'carModel', label: '车型' },
  { key: 'vin', label: '车架号' },
  { key: 'brand', label: '品牌' },
  { key: 'orderDate', label: '工单日期', ocrKey: 'date' }
];

/** 组装 OCR 填充数据：仅填充空白字段，已填字段不覆盖 */
function buildOcrUpdateData(order: any, ocrResult: any) {
  const updateData: any = { id: order.id };
  const filledFields: string[] = [];
  for (const field of OCR_FILL_FIELDS) {
    const ocrValue = ocrResult[field.ocrKey ?? field.key];
    if (!order[field.key] && ocrValue) {
      updateData[field.key] = ocrValue;
      filledFields.push(field.label);
    }
  }
  return { updateData, filledFields };
}

type BatchOcrItemStatus = 'success' | 'failed' | 'skipped';

/** 处理单条工单的 OCR 填充：异常转为 failed 结果，不中断整批 */
async function fillOneOrderByOcr(order: any): Promise<{ status: BatchOcrItemStatus; detail: string }> {
  try {
    const imageUrl = getImageUrl(order.images[0].url);
    const resp = await fetch(imageUrl);
    if (!resp.ok) {
      throw new Error('获取图片失败');
    }
    const blob = await resp.blob();

    const formData = new FormData();
    formData.append('file', blob, 'image.jpg');
    formData.append('shopId', order.shopId);

    const { data: ocrResult, error: ocrError } = await ocrRecognizeImage(formData);
    if (ocrError || !ocrResult) {
      throw new Error('OCR识别失败');
    }

    const { updateData, filledFields } = buildOcrUpdateData(order, ocrResult);
    if (filledFields.length === 0) {
      return { status: 'skipped', detail: `${order.orderNo || order.id}: 识别结果无有效数据，跳过` };
    }

    const { error: updateError } = await updateWorkOrder(updateData);
    if (updateError) {
      throw new Error('更新工单失败');
    }
    return { status: 'success', detail: `${order.orderNo || order.id}: 填充 ${filledFields.join('、')}` };
  } catch (e: any) {
    return { status: 'failed', detail: `${order.orderNo || order.id}: 失败 - ${e.message || '未知错误'}` };
  }
}

// 批量 OCR 填充
async function handleBatchOcrFill() {
  if (!allowBatchOcrFill.value) {
    window.$message?.warning('无权限使用 OCR 填充');
    return;
  }
  const pendingOrders = getOcrPendingOrders();
  if (pendingOrders.length === 0) {
    window.$message?.warning('没有符合条件的工单（需要未审核、有图片、有空白字段）');
    return;
  }

  batchOcrLoading.value = true;
  batchOcrCancelled.value = false;
  batchOcrResult.value = null;
  batchOcrProgress.value = { current: 0, total: pendingOrders.length, success: 0, failed: 0, skipped: 0 };
  const details: string[] = [];

  for (const order of pendingOrders) {
    if (batchOcrCancelled.value) {
      details.push(`已取消，剩余 ${pendingOrders.length - batchOcrProgress.value.current} 条未处理`);
      break;
    }
    batchOcrProgress.value.current += 1;
    // OCR 逐条串行：便于中途取消并逐条回显进度
    // eslint-disable-next-line no-await-in-loop
    const result = await fillOneOrderByOcr(order);
    batchOcrProgress.value[result.status] += 1;
    details.push(result.detail);
  }

  batchOcrLoading.value = false;
  batchOcrResult.value = {
    success: batchOcrProgress.value.success,
    failed: batchOcrProgress.value.failed,
    skipped: batchOcrProgress.value.skipped,
    details
  };

  if (batchOcrProgress.value.failed === 0) {
    window.$message?.success(
      `OCR填充完成：成功 ${batchOcrProgress.value.success} 条，跳过 ${batchOcrProgress.value.skipped} 条`
    );
  } else {
    window.$message?.warning(
      `OCR填充完成：成功 ${batchOcrProgress.value.success} 条，失败 ${batchOcrProgress.value.failed} 条，跳过 ${batchOcrProgress.value.skipped} 条`
    );
  }

  // 刷新列表
  await getData();
}

function cancelBatchOcr() {
  batchOcrCancelled.value = true;
}

// 打开批量OCR填充弹窗，重置状态
function openBatchOcrFill() {
  if (!allowBatchOcrFill.value) {
    window.$message?.warning('无权限使用 OCR 填充');
    return;
  }
  batchOcrLoading.value = false;
  batchOcrCancelled.value = false;
  batchOcrResult.value = null;
  batchOcrProgress.value = { current: 0, total: 0, success: 0, failed: 0, skipped: 0 };
  showBatchOcrFill.value = true;
}

// 计算选中工单中可 OCR 处理的数量
const ocrPendingSelectedCount = computed(() => {
  return data.value.filter(
    (o: any) => checkedRowKeys.value.includes(o.id) && isUnauditedStatus(o.status) && o.images?.length > 0
  ).length;
});

const ocrPendingAllCount = computed(() => {
  return data.value.filter((o: any) => isUnauditedStatus(o.status) && o.images?.length > 0).length;
});

// 快速录入门店模板状态
const quickShopHasTemplate = computed(() => {
  if (!quickShopId.value) return null;
  const shop = shops.value.find(s => s.id === quickShopId.value);
  return shop?.standardTemplateId || isPriceRuleEnabledShop(shop) ? shop?.standardTemplate?.name || '已关联' : false;
});

// 批量上传进度
const batchUploading = ref(false);
const batchTotal = ref(0);
const batchDone = ref(0);
const createdOrderIds = ref<string[]>([]);

// 图片URL拼接：通过Vite代理访问，避免跨域
function getImageUrl(url: string) {
  if (!url || url.startsWith('http') || url.startsWith('blob:')) return url;
  return resolveUploadUrl(url);
}

async function loadShops() {
  const list = await ensureShops();
  // 数据权限：若用户仅绑定 1 个门店，自动选中并锁定
  if (list.length === 1) {
    selectedShopId.value = list[0].id;
    searchParams.shopId = list[0].id;
  }
}

const categories = ref<{ id: string; name: string }[]>([]);
async function loadCategories() {
  const { data: list, error } = await fetchPaintCategoryList();
  if (!error && list) {
    categories.value = list;
  }
}

loadShops();
loadCategories();

function edit(id: string) {
  if (!allowUpdate.value) {
    window.$message?.warning('无权限编辑工单');
    return;
  }
  handleEdit(id);
}

function handleCreate() {
  if (!allowCreate.value) {
    window.$message?.warning('无权限新建工单');
    return;
  }
  handleAdd();
}

function orderLabel(row: any) {
  return row?.plateNumber || row?.orderNo || '该工单';
}

function confirmDialog(options: {
  title: string;
  content: string;
  positiveText?: string;
  danger?: boolean;
  onOk: () => void | Promise<void>;
}) {
  window.$dialog?.warning({
    title: options.title,
    content: options.content,
    positiveText: options.positiveText || '确认',
    negativeText: '取消',
    onPositiveClick: () => {
      options.onOk();
    }
  });
}

async function handleDelete(row: any) {
  if (!allowDelete.value) {
    window.$message?.warning('无权限删除工单');
    return;
  }
  const { error } = await deleteWorkOrder(row.id);
  if (error) return;
  window.$message?.success('工单已删除');
  await refreshList();
}

async function handleAudit(row: any) {
  if (!allowAudit.value) {
    window.$message?.warning('无权限审核工单');
    return;
  }
  const { error } = await auditWorkOrder(row.id);
  if (error) return;
  window.$message?.success(`${orderLabel(row)} 已审核通过，进入待结算`);
  await refreshList();
}

async function handleUnaudit(row: any) {
  if (!allowUnaudit.value) {
    window.$message?.warning('无权限取消审核');
    return;
  }
  const { error } = await unauditWorkOrder(row.id);
  if (error) return;
  window.$message?.success(`${orderLabel(row)} 已取消审核，回到待审核`);
  await refreshList();
}

// 结算相关

// 异常标注相关
const showAbnormalModal = ref(false);
const abnormalOrderId = ref('');
const abnormalFlag = ref(true);
const abnormalRemark = ref('');

function handleAbnormal(id: string, currentIsAbnormal: boolean, currentRemark?: string) {
  if (!allowAbnormal.value) {
    window.$message?.warning('无权限标记异常');
    return;
  }
  abnormalOrderId.value = id;
  abnormalFlag.value = !currentIsAbnormal;
  abnormalRemark.value = currentRemark || '';
  showAbnormalModal.value = true;
}

async function confirmAbnormal() {
  if (!allowAbnormal.value) {
    window.$message?.warning('无权限标记异常');
    return;
  }
  const { error } = await setAbnormal(abnormalOrderId.value, abnormalFlag.value, abnormalRemark.value || undefined);
  if (error) return;
  window.$message?.success(abnormalFlag.value ? '已标记异常' : '已取消异常标记，回到已审核');
  showAbnormalModal.value = false;
  await refreshList();
}

// 返工标记相关
const showReworkModal = ref(false);
const reworkOrderId = ref('');
const reworkFlag = ref(true);
const reworkRemarkInput = ref('');

function handleRework(row: any, markAsRework: boolean) {
  if (!allowUpdate.value) {
    window.$message?.warning('无权限修改工单');
    return;
  }
  reworkOrderId.value = row.id;
  reworkFlag.value = markAsRework;
  reworkRemarkInput.value = markAsRework ? '' : row.reworkRemark || '';
  showReworkModal.value = true;
}

async function confirmRework() {
  if (!allowUpdate.value) {
    window.$message?.warning('无权限修改工单');
    return;
  }
  const { error } = await updateWorkOrder({
    id: reworkOrderId.value,
    isRework: reworkFlag.value,
    reworkRemark: reworkRemarkInput.value || undefined
  });
  if (error) return;
  window.$message?.success(reworkFlag.value ? '已标记返工' : '已取消返工');
  showReworkModal.value = false;
  await refreshList();
}

async function handleSettle(row: any) {
  if (!allowSettle.value) {
    window.$message?.warning('无权限结算工单');
    return;
  }
  const { error } = await settleWorkOrder(row.id);
  if (error) return;
  window.$message?.success(`${orderLabel(row)} 已结算，计入本月结算幅数`);
  await refreshList();
}

async function handleUnsettle(row: any) {
  if (!allowUnsettle.value) {
    window.$message?.warning('无权限取消结算');
    return;
  }
  const { error } = await unsettleWorkOrder(row.id);
  if (error) return;
  window.$message?.success(`${orderLabel(row)} 已取消结算，回到已审核`);
  await refreshList();
}

async function handleVoid(row: any) {
  if (!allowVoid.value) {
    window.$message?.warning('无权限作废工单');
    return;
  }
  const { error } = await voidWorkOrder(row.id);
  if (error) return;
  window.$message?.success('已作废，不计入幅数统计与对账');
  await refreshList();
}

async function handleUnvoid(row: any) {
  if (!allowUnvoid.value) {
    window.$message?.warning('无权限恢复工单');
    return;
  }
  const { error } = await unvoidWorkOrder(row.id);
  if (error) return;
  window.$message?.success('已恢复工单');
  await refreshList();
}

// 批量审核相关
const batchAuditLoading = ref(false);

// 选中的工单中可审核的（待审核状态）
const auditableIds = computed(() => {
  return data.value
    .filter((o: any) => checkedRowKeys.value.includes(o.id) && o.status === 'PENDING')
    .map((o: any) => o.id);
});

async function handleBatchAudit() {
  if (!allowAudit.value) {
    window.$message?.warning('无权限审核工单');
    return;
  }
  const ids = auditableIds.value;
  if (ids.length === 0) {
    window.$message?.warning('选中的工单中没有可审核的（需为待审核状态）');
    return;
  }
  batchAuditLoading.value = true;
  const { data: result, error } = await batchAuditWorkOrders(ids);
  batchAuditLoading.value = false;
  if (error) return;
  if (result) {
    if (result.failed === 0) {
      window.$message?.success(`批量审核 ${result.success} 单`);
    } else {
      window.$message?.warning(`审核完成：成功 ${result.success} 条，失败 ${result.failed} 条`);
    }
  }
  checkedRowKeys.value = [];
  await refreshList();
}

// 批量结算相关
const batchSettleLoading = ref(false);
const batchUnsettleLoading = ref(false);

// 选中的工单中可结算的（已审核且非异常）
const settleableIds = computed(() => {
  return data.value
    .filter((o: any) => checkedRowKeys.value.includes(o.id) && o.status === 'AUDITED' && !o.isRework)
    .map((o: any) => o.id);
});

// 选中的工单中可取消结算的（已结算）
const unsettleableIds = computed(() => {
  return data.value
    .filter((o: any) => checkedRowKeys.value.includes(o.id) && o.status === 'SETTLED')
    .map((o: any) => o.id);
});

async function handleBatchSettle() {
  if (!allowBatchSettle.value) {
    window.$message?.warning('无权限批量结算');
    return;
  }
  const ids = settleableIds.value;
  if (ids.length === 0) {
    window.$message?.warning('选中的工单中没有可结算的（需为已审核状态）');
    return;
  }
  batchSettleLoading.value = true;
  const { data: result, error } = await batchSettleWorkOrders(ids);
  batchSettleLoading.value = false;
  if (error) return;
  if (result) {
    if (result.failed === 0) {
      window.$message?.success(`批量结算 ${result.success} 单`);
    } else {
      window.$message?.warning(`结算完成：成功 ${result.success} 条，失败 ${result.failed} 条`);
    }
  }
  checkedRowKeys.value = [];
  await refreshList();
}

async function handleBatchUnsettle() {
  if (!allowBatchUnsettle.value) {
    window.$message?.warning('无权限批量取消结算');
    return;
  }
  const ids = unsettleableIds.value;
  if (ids.length === 0) {
    window.$message?.warning('选中的工单中没有可取消结算的（需为已结算状态）');
    return;
  }
  batchUnsettleLoading.value = true;
  const { data: result, error } = await batchUnsettleWorkOrders(ids);
  batchUnsettleLoading.value = false;
  if (error) return;
  if (result) {
    if (result.failed === 0) {
      window.$message?.success(`批量取消结算 ${result.success} 单`);
    } else {
      window.$message?.warning(`取消结算完成：成功 ${result.success} 条，失败 ${result.failed} 条`);
    }
  }
  checkedRowKeys.value = [];
  await refreshList();
}

async function viewDetail(id: string) {
  const { data: resData, error } = await fetchWorkOrderById(id);
  if (!error && resData) {
    currentOrder.value = resData;
    showDetail.value = true;
  }
}

// 批量快速上传
async function handleBatchQuickUpload({ file }: { file: File }) {
  if (!allowQuickCreate.value) {
    window.$message?.warning('无权限快速录入工单');
    return;
  }
  if (!quickShopId.value) {
    window.$message?.warning('请先选择门店');
    return;
  }

  // 首次上传时初始化进度
  if (!batchUploading.value) {
    batchUploading.value = true;
    batchTotal.value = 0;
    batchDone.value = 0;
  }
  batchTotal.value += 1;

  try {
    const { hd, thumbnail } = await compressDualImage(file);

    const formData = new FormData();
    formData.append('shopId', quickShopId.value);
    if (quickSettlementMonth.value) {
      formData.append('settlementMonth', quickSettlementMonth.value);
    }
    formData.append('file', hd);
    formData.append('thumbnail', thumbnail);

    const { data: resData, error } = await quickCreateWorkOrder(quickShopId.value, formData);
    batchDone.value += 1;

    if (!error && resData) {
      // 记录新创建的工单ID，用于完成后引导编辑
      createdOrderIds.value.push(resData.id);
      if (batchDone.value === batchTotal.value) {
        const count = batchTotal.value;
        window.$message?.success(`${count}个工单创建成功！请确认OCR识别结果`);
        batchUploading.value = false;
        batchTotal.value = 0;
        batchDone.value = 0;
        showQuickCreate.value = false;
        await getDataByPage();
        // 自动打开第一个新工单的编辑界面
        if (createdOrderIds.value.length > 0) {
          edit(createdOrderIds.value[0]);
          createdOrderIds.value = [];
        }
      }
    } else {
      window.$message?.error('创建工单失败');
      if (batchDone.value === batchTotal.value) {
        batchUploading.value = false;
        batchTotal.value = 0;
        batchDone.value = 0;
        await getDataByPage();
      }
    }
  } catch {
    batchDone.value += 1;
    window.$message?.error('图片处理失败');
    if (batchDone.value === batchTotal.value) {
      batchUploading.value = false;
      batchTotal.value = 0;
      batchDone.value = 0;
      await getDataByPage();
    }
  }
}

// ==================== 清漆 · 工位台：页签 / 筛选 / 行内操作 ====================
const STATUS_TABS = [
  { key: '', label: '全部' },
  { key: 'DRAFT', label: '草稿' },
  { key: 'PENDING', label: '待审核' },
  { key: 'AUDITED', label: '已审核' },
  { key: 'SETTLED', label: '已结算' },
  { key: 'ABNORMAL', label: '异常' },
  { key: 'VOID', label: '作废' }
];

const statusTab = ref('');
const statusCounts = ref<Record<string, number>>({});
let countReqId = 0;

const activeStatusLabel = computed(() => STATUS_TABS.find(tab => tab.key === statusTab.value)?.label || '');
const filteredTotal = computed(() => Number(mobilePagination.value.itemCount || 0));

const totalForAll = computed(() => {
  const keys = STATUS_TABS.filter(tab => tab.key).map(tab => tab.key);
  const hasCounts = keys.some(key => statusCounts.value[key] !== undefined);
  if (!hasCounts) return filteredTotal.value;
  return keys.reduce((sum, key) => sum + Number(statusCounts.value[key] || 0), 0);
});

const tabItems = computed(() =>
  STATUS_TABS.map(tab => ({
    ...tab,
    count: tab.key ? Number(statusCounts.value[tab.key] ?? 0) : totalForAll.value
  }))
);

function fmtNum(value: unknown, digits = 2) {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) return '0';
  return String(Number(n.toFixed(digits)));
}

async function loadStatusCounts() {
  countReqId += 1;
  const reqId = countReqId;
  const keys = ['DRAFT', 'PENDING', 'AUDITED', 'SETTLED', 'ABNORMAL', 'VOID'];
  const hasExtraFilter = Boolean(
    searchParams.plateNumber ||
      searchParams.orderNo ||
      searchParams.customerName ||
      searchParams.isRework !== undefined ||
      searchParams.isAdjustment !== undefined ||
      searchParams.categoryId
  );
  try {
    // 仅门店 + 结算月时走后端单次聚合接口；带关键词/类型筛选时接口不支持，退回逐状态查询保证计数准确
    if (!hasExtraFilter) {
      const { data: counts, error } = await fetchWorkOrderStatusCounts({
        shopId: searchParams.shopId,
        settlementMonth: searchParams.settlementMonth
      });
      if (reqId !== countReqId) return;
      if (!error && counts) {
        const map: Record<string, number> = {};
        keys.forEach(key => {
          map[key] = Number((counts as any)[key.toLowerCase()] ?? 0);
        });
        statusCounts.value = map;
        return;
      }
    }
    const base = {
      current: 1,
      size: 1,
      shopId: searchParams.shopId,
      plateNumber: searchParams.plateNumber,
      orderNo: searchParams.orderNo,
      customerName: searchParams.customerName,
      settlementMonth: searchParams.settlementMonth,
      isRework: searchParams.isRework,
      isAdjustment: searchParams.isAdjustment,
      categoryId: searchParams.categoryId
    };
    const results = await Promise.all(keys.map(status => fetchWorkOrderPage({ ...base, status })));
    if (reqId !== countReqId) return;
    const map: Record<string, number> = {};
    keys.forEach((key, index) => {
      map[key] = Number((results[index] as any)?.data?.total ?? 0);
    });
    statusCounts.value = map;
  } catch {
    // 页签计数为增强信息，失败不阻塞列表
  }
}

async function refreshList() {
  await Promise.all([getData(), loadStatusCounts()]);
}

function onTabChange(key: string) {
  statusTab.value = key;
  searchParams.status = key || undefined;
  checkedRowKeys.value = [];
  getDataByPage(1);
}

// 搜索：车牌 / 工单号 / 客户 一个输入框（按内容判断归属字段）
const keyword = ref('');

function applyKeyword() {
  const kw = keyword.value.trim();
  searchParams.plateNumber = undefined;
  searchParams.orderNo = undefined;
  searchParams.customerName = undefined;
  if (kw) {
    if (/[\u4E00-\u9FA5]/.test(kw) && kw.length >= 6) {
      searchParams.plateNumber = kw;
    } else if (/^[A-Za-z0-9][A-Za-z0-9-]{3,}$/.test(kw)) {
      searchParams.orderNo = kw;
    } else {
      searchParams.customerName = kw;
    }
  }
  getDataByPage(1);
  loadStatusCounts();
}

// 更多筛选（弹层）
const moreFiltersVisible = ref(false);
const moreFilters = reactive<{ isRework?: boolean; isAdjustment?: boolean; categoryId?: string }>({
  isRework: undefined,
  isAdjustment: undefined,
  categoryId: undefined
});

const activeMoreCount = computed(
  () =>
    [
      searchParams.isRework !== undefined,
      searchParams.isAdjustment !== undefined,
      Boolean(searchParams.categoryId)
    ].filter(Boolean).length
);

function syncMoreFiltersFromSearch() {
  moreFilters.isRework = searchParams.isRework;
  moreFilters.isAdjustment = searchParams.isAdjustment;
  moreFilters.categoryId = searchParams.categoryId;
}

function resetMoreFilters() {
  moreFilters.isRework = undefined;
  moreFilters.isAdjustment = undefined;
  moreFilters.categoryId = undefined;
  searchParams.isRework = undefined;
  searchParams.isAdjustment = undefined;
  searchParams.categoryId = undefined;
  getDataByPage(1);
  loadStatusCounts();
}

function applyMoreFilters() {
  searchParams.isRework = moreFilters.isRework;
  searchParams.isAdjustment = moreFilters.isAdjustment;
  searchParams.categoryId = moreFilters.categoryId || undefined;
  moreFiltersVisible.value = false;
  getDataByPage(1);
  loadStatusCounts();
}

function resetFilters() {
  resetSearchParams();
  selectedShopId.value = null;
  keyword.value = '';
  statusTab.value = '';
  moreFiltersVisible.value = false;
  syncMoreFiltersFromSearch();
  checkedRowKeys.value = [];
  getDataByPage(1);
  loadStatusCounts();
}

// 页头「⋯」菜单
const moreHeaderOptions = computed(() => {
  const list: { label: string; key: string; disabled?: boolean }[] = [
    { label: '下载导入模板', key: 'template', disabled: !selectedShopId.value }
  ];
  if (allowQuickCreate.value) {
    list.push({ label: '快速录入', key: 'quick' });
  }
  if (allowBatchOcrFill.value) {
    list.push({ label: '一键 OCR 填充', key: 'ocr-fill' });
  }
  if (allowBatchOcr.value) {
    list.push({ label: '批量 OCR 录入', key: 'ocr-batch' });
  }
  return list;
});

function handleMoreHeaderAction(key: string) {
  if (key === 'template') {
    handleDownloadTemplate();
  } else if (key === 'quick') {
    if (!allowQuickCreate.value) {
      window.$message?.warning('无权限快速录入工单');
      return;
    }
    showQuickCreate.value = true;
  } else if (key === 'ocr-fill') {
    openBatchOcrFill();
  } else if (key === 'ocr-batch') {
    if (!allowBatchOcr.value) {
      window.$message?.warning('无权限使用批量 OCR');
      return;
    }
    batchOcrVisible.value = true;
  }
}

type RowActionItem = { key: string; label: string; danger?: boolean; dividerBefore?: boolean };

interface RowActionState {
  sealed: boolean;
  isUnaudited: boolean;
  isAudited: boolean;
  isSettled: boolean;
  isAbnormal: boolean;
  isVoid: boolean;
  canToggleRework: boolean;
}

function getRowActionState(row: any): RowActionState {
  const { _isSealed: isSealed } = row;
  const sealed = Boolean(isSealed);
  return {
    sealed,
    isUnaudited: row.status === 'DRAFT' || row.status === 'PENDING',
    isAudited: row.status === 'AUDITED',
    isSettled: row.status === 'SETTLED',
    isAbnormal: row.status === 'ABNORMAL',
    isVoid: row.status === 'VOID',
    canToggleRework: allowUpdate.value && !sealed && row.status !== 'SETTLED' && row.status !== 'VOID'
  };
}

function appendStateActionItems(items: RowActionItem[], row: any, state: RowActionState) {
  const stateItems: { key: string; label: string }[] = [];
  if (allowUnaudit.value && state.isAudited && !state.sealed) stateItems.push({ key: 'unaudit', label: '取消审核' });
  if (allowUnsettle.value && state.isSettled && !state.sealed) stateItems.push({ key: 'unsettle', label: '取消结算' });
  if (allowAbnormal.value && state.isAbnormal && !state.sealed)
    stateItems.push({ key: 'unabnormal', label: '取消异常' });
  if (allowAbnormal.value && state.isAudited && !state.sealed) stateItems.push({ key: 'abnormal', label: '标记异常' });
  if (state.canToggleRework && !row.isRework) stateItems.push({ key: 'rework', label: '标记返工' });
  if (state.canToggleRework && row.isRework) stateItems.push({ key: 'unrework', label: '取消返工' });
  stateItems.forEach((item, index) => {
    items.push({ ...item, dividerBefore: items.length > 0 && index === 0 });
  });
}

function appendDangerActionItems(items: RowActionItem[], state: RowActionState) {
  const dangerItems: { key: string; label: string; danger: boolean }[] = [];
  if (allowVoid.value && !state.isVoid && !state.sealed) {
    dangerItems.push({ key: 'void', label: '作废工单', danger: true });
  }
  if (allowUnvoid.value && state.isVoid && !state.sealed) {
    dangerItems.push({ key: 'unvoid', label: '恢复工单', danger: false });
  }
  if (allowDelete.value && state.isUnaudited && !state.sealed) {
    dangerItems.push({ key: 'delete', label: '删除工单', danger: true });
  }
  dangerItems.forEach((item, index) => {
    items.push({ ...item, dividerBefore: index === 0 && items.length > 0 });
  });
}

// 行内操作：1 个主操作 + 查看 + ⋯
function rowActionItems(row: any) {
  const state = getRowActionState(row);
  const { _isDuplicate: isDuplicate, _duplicateCount: duplicateCount } = row;
  const items: RowActionItem[] = [];

  if (allowUpdate.value && state.isUnaudited && !state.sealed) items.push({ key: 'edit', label: '编辑工单' });
  if (row.images?.length > 0 && allowUpdate.value && !state.isSettled && !state.sealed && !state.isVoid) {
    items.push({ key: 'ocr', label: '修正 OCR' });
  }
  if (isDuplicate && allowMerge.value && !state.sealed && state.isUnaudited) {
    items.push({ key: 'merge', label: `合并重复（${duplicateCount || 0} 条）` });
  }

  appendStateActionItems(items, row, state);
  appendDangerActionItems(items, state);

  return items;
}

function renderRowActions(row: any) {
  const { _isSealed: isSealed } = row;
  const sealed = Boolean(isSealed);
  const isUnaudited = row.status === 'DRAFT' || row.status === 'PENDING';
  let main: any = null;

  if (!sealed) {
    if (allowAudit.value && isUnaudited) {
      main = (
        <NButton type="primary" size="small" class="cc-row-main" onClick={() => handleAudit(row)}>
          {{
            icon: buttonIcon('mdi:check'),
            default: () => '审核通过'
          }}
        </NButton>
      );
    } else if (allowSettle.value && row.status === 'AUDITED') {
      main = (
        <NButton type="primary" size="small" class="cc-row-main" onClick={() => handleSettle(row)}>
          {{
            icon: buttonIcon('mdi:cash'),
            default: () => '结算'
          }}
        </NButton>
      );
    } else if (allowAbnormal.value && row.status === 'ABNORMAL') {
      main = (
        <NButton
          type="primary"
          size="small"
          class="cc-row-main"
          onClick={() => handleAbnormal(row.id, true, row.abnormalRemark)}
        >
          {{
            icon: buttonIcon('mdi:alert-circle-outline'),
            default: () => '处理异常'
          }}
        </NButton>
      );
    }
  }

  return (
    <div class="wo-actions">
      {main}
      <NButton text class="cc-link-btn" onClick={() => viewDetail(row.id)}>
        {{
          icon: buttonIcon('mdi:eye'),
          default: () => '查看'
        }}
      </NButton>
      <RowActions items={rowActionItems(row)} onSelect={(key: string) => handleRowAction(row, key)} />
    </div>
  );
}

function handleRowAction(row: any, key: string) {
  const label = orderLabel(row);
  switch (key) {
    case 'edit':
      edit(row.id);
      break;
    case 'ocr':
      openOcrCorrect(row);
      break;
    case 'merge':
      openMergeModal({
        orderNo: row.orderNo,
        currentId: row.id,
        settlementMonth: row.settlementMonth,
        shopId: row.shopId
      });
      break;
    case 'unaudit':
      confirmDialog({
        title: '取消审核',
        content: `确认取消 ${label} 的审核？工单将回到待审核状态。`,
        onOk: () => handleUnaudit(row)
      });
      break;
    case 'unsettle':
      confirmDialog({
        title: '取消结算',
        content: `确认取消 ${label} 的结算？工单将回到已审核状态，并移出本月结算幅数。`,
        onOk: () => handleUnsettle(row)
      });
      break;
    case 'unabnormal':
    case 'abnormal':
      handleAbnormal(row.id, row.status === 'ABNORMAL', row.abnormalRemark);
      break;
    case 'rework':
      handleRework(row, true);
      break;
    case 'unrework':
      handleRework(row, false);
      break;
    case 'void':
      confirmDialog({
        title: '作废工单',
        content: `确认作废 ${label}？作废后不计入结算幅数统计与对账。`,
        positiveText: '作废',
        danger: true,
        onOk: () => handleVoid(row)
      });
      break;
    case 'unvoid':
      confirmDialog({
        title: '恢复工单',
        content: `确认恢复 ${label}？`,
        onOk: () => handleUnvoid(row)
      });
      break;
    case 'delete':
      confirmDialog({
        title: '删除工单',
        content: `确认删除 ${label}？删除后无法恢复，仅草稿 / 待审核工单可删除。`,
        positiveText: '删除',
        danger: true,
        onOk: () => handleDelete(row)
      });
      break;
    default:
      break;
  }
}

async function handleDetailAudit(order: any) {
  await handleAudit(order);
  showDetail.value = false;
}

function handleDetailAbnormal(order: any) {
  handleAbnormal(order.id, order.status === 'ABNORMAL', order.abnormalRemark);
}

async function handleSubmitted() {
  checkedRowKeys.value = [];
  await getDataByPage(1);
  await loadStatusCounts();
}

async function handleBatchOcrSuccess() {
  await refreshList();
}

watch(
  () => [
    searchParams.shopId,
    searchParams.settlementMonth,
    searchParams.plateNumber,
    searchParams.orderNo,
    searchParams.customerName,
    searchParams.isRework,
    searchParams.isAdjustment,
    searchParams.categoryId
  ],
  () => {
    loadStatusCounts();
  }
);
onMounted(() => {
  const id = route.query.id as string;
  if (id) {
    viewDetail(id);
  }
  // 对账页「去创建」等入口通过 orderNo 跳转：落到列表后自动按工单号过滤
  const orderNo = route.query.orderNo as string;
  if (orderNo) {
    keyword.value = orderNo;
    searchParams.orderNo = orderNo;
  }
  // 工作台页签 / 待办卡直达：按状态过滤
  const status = route.query.status as string;
  if (status && STATUS_TABS.some(tab => tab.key === status)) {
    statusTab.value = status;
    searchParams.status = status;
  }
  if (orderNo || status) {
    getDataByPage(1);
  }
  loadStatusCounts();
  // 工作台快捷操作直达
  const action = route.query.action as string;
  if (action === 'create' && allowCreate.value) {
    handleCreate();
  } else if (action === 'batch-ocr' && allowBatchOcr.value) {
    batchOcrVisible.value = true;
  } else if (action === 'import' && allowImport.value) {
    window.$message?.info('请先选择门店，再点击页头「导入」选择 Excel 文件');
  }
});
</script>

<template>
  <div class="wo-page">
    <!-- 列表视图 -->
    <template v-if="!drawerVisible">
      <PageHeader icon="mdi:clipboard-list" title="工单管理">
        <template #sub>
          共
          <b>{{ fmtNum(filteredTotal, 0) }}</b>
          单 · 合计
          <b>{{ fmtNum(extra?.totalPaintCount) }}</b>
          幅<template v-if="showSummaryAmount"> · 金额 <b>{{ formatMoney(extra?.totalAmount) }}</b></template> · 重复单置顶 · 工单号升序
          <template v-if="activeStatusLabel">· 当前：{{ activeStatusLabel }}</template>
        </template>
        <template #actions>
          <NButton v-if="allowImport" :disabled="!selectedShopId" @click="triggerImport">
            <template #icon><SvgIcon icon="mdi:file-upload-outline" /></template>
            导入
          </NButton>
          <NDropdown
            v-if="allowExport"
            trigger="click"
            placement="bottom-end"
            class="cc-dropdown"
            :options="[
              { label: '导出明细台账', key: 'detail' },
              { label: '导出汇总（只含总幅数）', key: 'summary' }
            ]"
            :disabled="!selectedShopId"
            @select="(key: string) => handleExport(key as 'detail' | 'summary')"
          >
            <NButton :disabled="!selectedShopId">
              <template #icon><SvgIcon icon="mdi:file-download-outline" /></template>
              导出
            </NButton>
          </NDropdown>
          <NDropdown
            trigger="click"
            placement="bottom-end"
            class="cc-dropdown"
            :options="moreHeaderOptions"
            @select="handleMoreHeaderAction"
          >
            <NButton circle aria-label="更多操作" title="更多操作">
              <template #icon><SvgIcon icon="mdi:dots-horizontal" /></template>
            </NButton>
          </NDropdown>
          <NButton v-if="allowCreate" type="primary" @click="handleCreate">
            <template #icon><SvgIcon icon="mdi:plus" /></template>
            新建工单
          </NButton>
        </template>
      </PageHeader>

      <div v-if="selectedShopHasNoTemplate" class="wo-hint">
        <SvgIcon icon="mdi:alert-circle-outline" class="text-16px" />
        <span>当前门店未关联标准模板，无法正常导入和快速录入。请先到「门店管理」为该门店关联标准模板。</span>
        <NButton text type="primary" class="cc-link-btn" @click="router.push('/paint/shop')">去门店管理</NButton>
      </div>

      <FilterBar>
        <NInput
          v-model:value="keyword"
          placeholder="搜索车牌 / 工单号 / 客户"
          clearable
          class="wo-search"
          @keyup.enter="applyKeyword"
          @clear="applyKeyword"
        >
          <template #prefix><SvgIcon icon="mdi:magnify" class="text-16px" /></template>
        </NInput>
        <NSelect
          v-model:value="selectedShopId"
          placeholder="全部门店"
          :options="shops.map(s => ({ label: s.name, value: s.id }))"
          clearable
          class="wo-shop"
          @update:value="(val: string | null) => { searchParams.shopId = val ?? undefined; getDataByPage(1); }"
        />
        <NDatePicker
          :formatted-value="searchParams.settlementMonth || undefined"
          type="month"
          value-format="yyyy-MM"
          clearable
          class="wo-month"
          placeholder="结算月份"
          @update:formatted-value="(val: string | undefined) => { searchParams.settlementMonth = val || undefined; getDataByPage(1); }"
        />
        <NPopover v-model:show="moreFiltersVisible" trigger="click" placement="bottom-start" :show-arrow="false">
          <template #trigger>
            <NButton :class="{ 'is-active': activeMoreCount > 0 }">
              <template #icon><SvgIcon icon="mdi:filter-variant" /></template>
              更多筛选
              <span v-if="activeMoreCount > 0" class="cc-filter__more-count">{{ activeMoreCount }}</span>
            </NButton>
          </template>
          <div class="wo-more">
            <div class="wo-more__title">更多筛选</div>
            <div class="wo-more__field">
              <span class="wo-more__label">返工</span>
              <NSelect
                :value="searchParams.isRework === undefined ? '' : String(searchParams.isRework)"
                :options="[
                  { label: '全部', value: '' },
                  { label: '是', value: 'true' },
                  { label: '否', value: 'false' }
                ]"
                placeholder="全部"
                @update:value="(val: string) => { moreFilters.isRework = val === '' ? undefined : val === 'true'; }"
              />
            </div>
            <div class="wo-more__field">
              <span class="wo-more__label">调整单</span>
              <NSelect
                :value="moreFilters.isAdjustment === undefined ? '' : String(moreFilters.isAdjustment)"
                :options="[
                  { label: '全部', value: '' },
                  { label: '仅调整单', value: 'true' },
                  { label: '仅普通', value: 'false' }
                ]"
                placeholder="全部"
                @update:value="(val: string) => { moreFilters.isAdjustment = val === '' ? undefined : val === 'true'; }"
              />
            </div>
            <div class="wo-more__field">
              <span class="wo-more__label">部位</span>
              <NSelect
                v-model:value="moreFilters.categoryId"
                :options="categories.map(c => ({ label: c.name, value: c.id }))"
                placeholder="全部部位"
                clearable
                filterable
              />
            </div>
            <div class="wo-more__actions">
              <NButton @click="resetMoreFilters">
                <template #icon><SvgIcon icon="mdi:restore" /></template>
                重置
              </NButton>
              <NButton type="primary" @click="applyMoreFilters">
                <template #icon><SvgIcon icon="mdi:magnify" /></template>
                应用筛选
              </NButton>
            </div>
          </div>
        </NPopover>
        <NButton @click="resetFilters">
          <template #icon><SvgIcon icon="mdi:restore" /></template>
          重置
        </NButton>
        <input ref="fileInputRef" type="file" accept=".xlsx,.xls" style="display: none" @change="handleImportFile" />
        <template #summary>
          共
          <b>{{ fmtNum(filteredTotal, 0) }}</b>
          单 · 合计
          <b>{{ fmtNum(extra?.totalPaintCount) }}</b>
          幅<template v-if="showSummaryAmount"> · 金额 <b>{{ formatMoney(extra?.totalAmount) }}</b></template>
        </template>
      </FilterBar>

      <StatusTabs :items="tabItems" :model-value="statusTab" @update:model-value="onTabChange" />

      <DataTableCard>
        <template #batch>
          <BatchBar :count="checkedRowKeys.length">
            <NPopconfirm v-if="allowAudit && auditableIds.length > 0" @positive-click="handleBatchAudit">
              <template #trigger>
                <NButton class="cc-btn-soft" size="small" :loading="batchAuditLoading">
                  批量审核（{{ auditableIds.length }}）
                </NButton>
              </template>
              确认审核选中的 {{ auditableIds.length }} 条待审核工单？
            </NPopconfirm>
            <NPopconfirm v-if="allowBatchSettle && settleableIds.length > 0" @positive-click="handleBatchSettle">
              <template #trigger>
                <NButton class="cc-btn-soft" size="small" :loading="batchSettleLoading">
                  批量结算（{{ settleableIds.length }}）
                </NButton>
              </template>
              确认结算选中的 {{ settleableIds.length }} 条工单？
            </NPopconfirm>
            <NPopconfirm v-if="allowBatchUnsettle && unsettleableIds.length > 0" @positive-click="handleBatchUnsettle">
              <template #trigger>
                <NButton class="cc-btn-soft" size="small" :loading="batchUnsettleLoading">
                  批量取消结算（{{ unsettleableIds.length }}）
                </NButton>
              </template>
              确认取消结算选中的 {{ unsettleableIds.length }} 条工单？
            </NPopconfirm>
            <NButton quaternary size="small" @click="checkedRowKeys = []">取消选择</NButton>
          </BatchBar>
        </template>

        <NDataTable
          v-model:checked-row-keys="checkedRowKeys"
          :columns="columns"
          :data="data"
          size="small"
          :bordered="false"
          :single-line="false"
          :scroll-x="1010"
          :loading="loading"
          remote
          :row-key="(row: any) => row.id"
          :row-class-name="(row: any) => (row._isDuplicate ? 'wo-row-dup' : '')"
          :pagination="mobilePagination"
          class="wo-table"
        >
          <template #empty>
            <EmptyState
              :title="`暂无${activeStatusLabel || ''}工单`"
              description="切换上方页签查看其他状态，或新建一张工单"
              icon="mdi:clipboard-text-off-outline"
            >
              <template #action>
                <NButton v-if="allowCreate" type="primary" size="small" @click="handleCreate">新建工单</NButton>
              </template>
            </EmptyState>
          </template>
        </NDataTable>
      </DataTableCard>
    </template>

    <!-- 编辑 / 新建整页 -->
    <WorkOrderOperateDrawer
      v-else
      v-model:visible="drawerVisible"
      :operate-type="operateType"
      :row-data="editingData"
      @submitted="handleSubmitted"
    />

    <OcrCorrectModal v-model:visible="ocrCorrectVisible" :order="ocrCorrectOrder" @saved="onOcrCorrectSaved" />

    <BatchOcrModal
      v-model:show="batchOcrVisible"
      :shop-id="selectedShopId || ''"
      :shop-name="shops.find(s => s.id === selectedShopId)?.name"
      @success="handleBatchOcrSuccess"
    />

    <WorkOrderDetailModal
      v-model:show="showDetail"
      :order="currentOrder"
      @edit="(id: string) => { showDetail = false; edit(id); }"
      @audit="handleDetailAudit"
      @abnormal="handleDetailAbnormal"
    />

    <!-- 快速录入弹窗 -->
    <NModal
      v-model:show="showQuickCreate"
      preset="card"
      class="cc-modal"
      title="快速录入工单"
      style="width: 480px"
      :mask-closable="false"
    >
      <NSpace vertical :size="16">
        <NFormItem label="选择门店" :show-feedback="false">
          <NSelect
            v-model:value="quickShopId"
            :options="shops.map(s => ({ label: `${s.name} (${s.brand || ''})`, value: s.id }))"
            placeholder="请选择门店"
          />
        </NFormItem>

        <p v-if="quickShopHasTemplate === false" class="cc-note cc-note--warn">
          该门店尚未关联标准模板，工单幅数将默认为 0。请先到门店管理关联模板。
        </p>
        <p v-else-if="quickShopHasTemplate" class="cc-note cc-note--ok">已关联模板：{{ quickShopHasTemplate }}</p>

        <NFormItem label="结算月份" :show-feedback="false">
          <NDatePicker
            :formatted-value="quickSettlementMonth || undefined"
            type="month"
            value-format="yyyy-MM"
            style="width: 100%"
            clearable
            placeholder="选择结算月份"
            @update:formatted-value="(val: string | undefined) => quickSettlementMonth = val || ''"
          />
        </NFormItem>

        <NUpload
          :max="99"
          accept="image/*"
          :show-file-list="false"
          :disabled="!quickShopId"
          :custom-request="({ file }) => handleBatchQuickUpload({ file: file.file as File })"
          multiple
        >
          <NButton type="primary" :loading="batchUploading" :disabled="!quickShopId" block>
            <template #icon><icon-ic-round-add-photo-alternate /></template>
            选择图片上传（一张图片=一个工单）
          </NButton>
        </NUpload>

        <p class="cc-note">上传图片后直接创建工单，OCR 在后端自动识别；编辑工单时可确认 OCR 识别结果。</p>

        <NProgress
          v-if="batchUploading && batchTotal > 0"
          type="line"
          :percentage="Math.round((batchDone / batchTotal) * 100)"
          indicator-placement="inside"
          processing
        />
      </NSpace>
    </NModal>

    <!-- 合并工单弹窗 -->
    <NModal
      v-model:show="showMergeModal"
      preset="card"
      class="cc-modal"
      :title="`合并重复工单 - ${mergeOrderNo}`"
      style="width: 600px"
      :mask-closable="false"
    >
      <NAlert type="warning" :bordered="false" class="mb-12px">
        检测到工单号
        {{ mergeOrderNo }}
        存在多条记录，请勾选要合并到当前工单的记录。合并后，仅转移被合并工单的图片；若当前工单缺少车牌号、车型等基础信息，会用被合并工单的内容自动补齐；当前工单的幅数明细保持不变；源工单将被删除。
      </NAlert>
      <EmptyState
        v-if="duplicateOrders.length === 0"
        title="没有其他重复工单"
        description="该工单号在当前结算月份下只有这一条记录"
      />
      <template v-else>
        <NSpace vertical :size="8">
          <NCard v-for="order in duplicateOrders" :key="order.id" size="small" :bordered="true">
            <NSpace justify="space-between" align="center">
              <NCheckbox
                :checked="mergeSelectedIds.includes(order.id)"
                @update:checked="(val: boolean) => toggleMergeSelect(order.id, val)"
              >
                <NSpace vertical :size="4">
                  <NText strong>{{ order.orderNo }}</NText>
                  <NText depth="3">
                    {{ order.shop?.name }} | {{ order.plateNumber || '无车牌' }} | 幅数:
                    {{ formatPaintCount(order.totalPaintCount) }}
                  </NText>
                  <NText depth="3">
                    项目数: {{ order.items?.length || 0 }} | 图片数:
                    {{ (order._count?.images ?? order.images?.length) || 0 }}
                  </NText>
                </NSpace>
              </NCheckbox>
            </NSpace>
          </NCard>
        </NSpace>
      </template>
      <template #footer>
        <NSpace justify="end">
          <NButton @click="showMergeModal = false">关闭</NButton>
          <NButton
            type="warning"
            :loading="mergeLoading"
            :disabled="mergeSelectedIds.length === 0"
            @click="handleMerge(mergeSelectedIds)"
          >
            合并选中的 {{ mergeSelectedIds.length }} 条工单
          </NButton>
        </NSpace>
      </template>
    </NModal>

    <!-- 异常标注弹窗 -->
    <NModal
      v-model:show="showAbnormalModal"
      preset="card"
      class="cc-modal"
      :title="abnormalFlag ? '标记异常' : '取消异常'"
      style="width: 400px"
    >
      <NSpace vertical :size="16">
        <NAlert v-if="abnormalFlag" type="warning" title="标记异常后该工单将无法结算" />
        <NInput
          v-model:value="abnormalRemark"
          type="textarea"
          :placeholder="abnormalFlag ? '请输入异常原因' : '备注（选填）'"
          :rows="3"
        />
      </NSpace>
      <template #footer>
        <NSpace justify="end">
          <NButton @click="showAbnormalModal = false">取消</NButton>
          <NButton :type="abnormalFlag ? 'warning' : 'primary'" @click="confirmAbnormal">
            {{ abnormalFlag ? '确认标记' : '确认取消异常' }}
          </NButton>
        </NSpace>
      </template>
    </NModal>

    <!-- 返工标记弹窗 -->
    <NModal
      v-model:show="showReworkModal"
      preset="card"
      class="cc-modal"
      :title="reworkFlag ? '标记返工' : '取消返工'"
      style="width: 400px"
    >
      <NSpace vertical :size="16">
        <NAlert v-if="reworkFlag" type="error" title="返工工单的幅数将不计入总幅数统计" />
        <NInput
          v-model:value="reworkRemarkInput"
          type="textarea"
          :placeholder="reworkFlag ? '请输入返工原因（选填）' : '备注（选填）'"
          :rows="3"
        />
      </NSpace>
      <template #footer>
        <NSpace justify="end">
          <NButton @click="showReworkModal = false">取消</NButton>
          <NButton :type="reworkFlag ? 'error' : 'primary'" @click="confirmRework">
            {{ reworkFlag ? '确认标记' : '确认取消' }}
          </NButton>
        </NSpace>
      </template>
    </NModal>

    <!-- 导入结果弹窗 -->
    <NModal v-model:show="showImportResult" preset="card" class="cc-modal" title="导入结果" style="width: 600px">
      <template v-if="importResult">
        <NAlert :type="importResult.failed > 0 ? 'warning' : 'success'" :bordered="false" class="mb-12px">
          成功导入 {{ importResult.success }} 条，失败 {{ importResult.failed }} 条
          <template v-if="importResult.mode">
            （部位数值按
            <strong>{{ importResult.mode === 'paintCount' ? '幅数' : '数量' }}</strong>
            导入）
          </template>
        </NAlert>
        <template v-if="importResult.errors?.length > 0">
          <NText strong class="mb-8px" style="display: block">错误详情：</NText>
          <div
            style="
              max-height: 300px;
              overflow-y: auto;
              background: var(--w-tag-bg);
              padding: 12px;
              border-radius: 9px;
              font-size: 13px;
            "
          >
            <div v-for="(err, idx) in importResult.errors" :key="idx" style="padding: 2px 0">
              <NTag type="error" size="small" style="margin-right: 6px">{{ idx + 1 }}</NTag>
              {{ err }}
            </div>
          </div>
        </template>
      </template>
      <template #footer>
        <NButton type="primary" @click="showImportResult = false">知道了</NButton>
      </template>
    </NModal>

    <!-- 一键OCR填充弹窗 -->
    <NModal
      v-model:show="showBatchOcrFill"
      preset="card"
      class="cc-modal"
      title="一键 OCR 填充空白字段"
      style="width: 600px"
      :mask-closable="false"
    >
      <NSpace vertical :size="16">
        <div class="cc-note">
          <div class="wo-note__title">批量 OCR 识别填充空白字段</div>
          对未审核、有图片、有空白字段的工单进行 OCR 识别，
          <strong>只填充空白字段</strong>
          （已有值的不覆盖）。
          <br />
          支持填充字段：车牌号、工单号、客户名称、电话、车型、车架号、品牌、日期。
        </div>

        <NRadioGroup v-model:value="batchOcrMode" :disabled="batchOcrLoading">
          <NSpace>
            <NRadio value="selected" :disabled="checkedRowKeys.length === 0">
              选中的工单（可处理 {{ ocrPendingSelectedCount }} 条）
            </NRadio>
            <NRadio value="all">当前页全部待审核工单（可处理 {{ ocrPendingAllCount }} 条）</NRadio>
          </NSpace>
        </NRadioGroup>

        <NDescriptions label-placement="left" bordered size="small" :column="1">
          <NDescriptionsItem label="处理范围">
            {{
              batchOcrMode === 'selected' ? `选中的 ${checkedRowKeys.length} 条工单` : `当前页 ${data.length} 条工单`
            }}
          </NDescriptionsItem>
          <NDescriptionsItem label="符合条件">
            <NTag type="success">
              {{ batchOcrMode === 'selected' ? ocrPendingSelectedCount : ocrPendingAllCount }} 条
            </NTag>
            <NText depth="3" style="font-size: 12px; margin-left: 8px">（未审核 + 有图片 + 有空白字段）</NText>
          </NDescriptionsItem>
        </NDescriptions>

        <!-- 进度显示 -->
        <template v-if="batchOcrLoading">
          <NCard size="small" :bordered="true">
            <NSpace vertical :size="8">
              <NSpace justify="space-between">
                <NSpace align="center" :size="6">
                  <SvgIcon icon="mdi:loading" class="wo-spin text-16px" />
                  <span>正在处理...</span>
                </NSpace>
                <span>{{ batchOcrProgress.current }} / {{ batchOcrProgress.total }}</span>
              </NSpace>
              <NProgress
                type="line"
                :percentage="
                  batchOcrProgress.total > 0 ? Math.round((batchOcrProgress.current / batchOcrProgress.total) * 100) : 0
                "
                :show-indicator="false"
              />
              <NSpace :size="16">
                <NTag type="success" size="small">成功 {{ batchOcrProgress.success }}</NTag>
                <NTag type="error" size="small">失败 {{ batchOcrProgress.failed }}</NTag>
                <NTag type="warning" size="small">跳过 {{ batchOcrProgress.skipped }}</NTag>
              </NSpace>
            </NSpace>
          </NCard>
        </template>

        <!-- 结果显示 -->
        <template v-if="batchOcrResult">
          <NAlert :type="batchOcrResult.failed > 0 ? 'warning' : 'success'" :bordered="false">
            <NSpace :size="12">
              <NTag type="success" size="small">成功 {{ batchOcrResult.success }}</NTag>
              <NTag v-if="batchOcrResult.failed > 0" type="error" size="small">失败 {{ batchOcrResult.failed }}</NTag>
              <NTag v-if="batchOcrResult.skipped > 0" type="warning" size="small">
                跳过 {{ batchOcrResult.skipped }}
              </NTag>
            </NSpace>
          </NAlert>
          <NCard size="small" :bordered="true" title="处理详情" style="max-height: 200px; overflow-y: auto">
            <NSpace vertical :size="4">
              <div v-for="(detail, idx) in batchOcrResult.details" :key="idx" style="font-size: 12px; line-height: 1.6">
                <NText v-if="detail.startsWith('✓') || detail.includes('成功')" type="success">{{ detail }}</NText>
                <NText v-else-if="detail.startsWith('✗') || detail.includes('失败')" type="error">{{ detail }}</NText>
                <NText v-else depth="3">{{ detail }}</NText>
              </div>
            </NSpace>
          </NCard>
        </template>
      </NSpace>
      <template #footer>
        <NSpace justify="end">
          <NButton v-if="batchOcrLoading" type="error" @click="cancelBatchOcr">取消处理</NButton>
          <NButton v-else @click="showBatchOcrFill = false">关闭</NButton>
          <NButton
            v-if="!batchOcrLoading && !batchOcrResult"
            type="primary"
            :loading="batchOcrLoading"
            @click="handleBatchOcrFill"
          >
            开始OCR填充
          </NButton>
        </NSpace>
      </template>
    </NModal>
  </div>
</template>

<style scoped>
.wo-page {
  max-width: 1440px;
  margin: 0 auto;
}

.wo-search {
  width: 260px;
}

.wo-shop {
  width: 150px;
}

.wo-month {
  width: 136px;
}

.wo-hint {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  margin-bottom: 12px;
  border: 1px solid rgba(234, 88, 12, 0.28);
  border-radius: 10px;
  background: var(--w-orange-50);
  color: var(--w-orange-t);
  font-size: 12.5px;
  font-weight: 500;
}

.wo-hint .n-button {
  margin-left: auto;
}

/* 同号重复行：整行浅橙底 + 首列橙色内边线，与对账页重复行样式一致 */
.wo-table :deep(tr.wo-row-dup > td),
.wo-table :deep(tr.wo-row-dup:hover > td) {
  background: var(--w-orange-50);
}

.wo-table :deep(tr.wo-row-dup > td:first-child) {
  box-shadow: inset 3px 0 0 var(--w-orange);
}

.is-active {
  border-color: var(--w-blue) !important;
  color: var(--w-blue) !important;
}

.wo-more {
  width: 328px;
  padding: 4px 2px;
}

.wo-more__title {
  margin-bottom: 10px;
  color: var(--w-ink);
  font-size: 13px;
  font-weight: 700;
}

.wo-more__field {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
}

.wo-more__label {
  flex-shrink: 0;
  width: 56px;
  color: var(--w-ink3);
  font-size: 12.5px;
}

.wo-more__actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid var(--w-line);
}

.wo-spin {
  animation: wo-spin 1s linear infinite;
}

@keyframes wo-spin {
  to {
    transform: rotate(360deg);
  }
}

.wo-note__title {
  margin-bottom: 2px;
  color: var(--w-ink);
  font-weight: 700;
}

@media (prefers-reduced-motion: reduce) {
  .wo-spin {
    animation: none;
  }
}
</style>
