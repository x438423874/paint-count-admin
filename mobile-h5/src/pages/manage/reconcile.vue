<script setup lang="ts">
import { showConfirmDialog, showNotify } from 'vant'
import { formatPaintCount } from '@/utils/paint-count'
import { useShopOptions } from '@/composables/useShopOptions'
import { getWorkOrderStatusCounts } from '@/api/paint'
import {
  getSealStatus,
  reconcileWorkOrderExcel,
  sealSettlementMonth,
  unsealSettlementMonth,
} from '@/api/admin'
import type { ReconcileItem, ReconcileItemType, ReconcileResult, SealStatusInfo } from '@/api/admin'
import AppEmpty from '@/components/AppEmpty.vue'
import PopupPicker from '@/components/PopupPicker.vue'
import ShopPicker from '@/components/ShopPicker.vue'

const router = useRouter()
const { ensureShops, getShopName } = useShopOptions({ includeAll: false })

const selectedShopId = ref('')
const selectedMonth = ref('')
const showShopPicker = ref(false)
const showMonthPicker = ref(false)

// 近 24 个月（新→旧），超管不限在岗期
const monthColumns = computed(() => {
  const out: { text: string, value: string }[] = []
  const now = new Date()
  for (let i = 0; i < 24; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1)
    const v = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
    out.push({ text: `${d.getFullYear()} 年 ${d.getMonth() + 1} 月`, value: v })
  }
  return out
})

function onShopConfirm(value: string) {
  if (value === selectedShopId.value)
    return
  selectedShopId.value = value
  onConditionChange()
}

function onMonthConfirm(value: string) {
  if (value === selectedMonth.value)
    return
  selectedMonth.value = value
  onConditionChange()
}

// ==================== 封单状态 ====================
const sealInfo = ref<SealStatusInfo | null>(null)
const statusCounts = ref({ pending: 0, draft: 0 })
const sealLoading = ref(false)
const lastFile = ref<File | null>(null)

const unauditedCount = computed(() => Number(statusCounts.value.draft || 0) + Number(statusCounts.value.pending || 0))
const sealedAtText = computed(() => {
  const t = sealInfo.value?.sealedAt
  if (!t)
    return ''
  const d = new Date(t)
  return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
})

async function loadSealStatus() {
  if (!selectedShopId.value || !selectedMonth.value) {
    sealInfo.value = null
    return
  }
  try {
    const [sealRes, cntRes] = await Promise.allSettled([
      getSealStatus(selectedShopId.value, selectedMonth.value),
      getWorkOrderStatusCounts(selectedShopId.value, selectedMonth.value),
    ])
    if (sealRes.status === 'fulfilled')
      sealInfo.value = (sealRes.value as any)?.data ?? sealRes.value
    if (cntRes.status === 'fulfilled') {
      const c: any = (cntRes.value as any)?.data ?? cntRes.value
      statusCounts.value = { pending: Number(c?.pending || 0), draft: Number(c?.draft || 0) }
    }
  }
  catch {
    // 状态读取失败不阻塞对账
  }
}

async function doSeal(force: boolean) {
  sealLoading.value = true
  try {
    await sealSettlementMonth(selectedShopId.value, selectedMonth.value, force)
    showNotify({ type: 'success', message: '封单成功，该月工单已锁定' })
    await Promise.all([loadSealStatus(), lastFile.value ? runReconcile() : Promise.resolve()])
  }
  catch (e: any) {
    const msg = e?.message || '封单失败'
    // 后端提示存在未审核工单需强制封单时，提供二次确认强制封单
    if (!force && msg.includes('强制封单')) {
      showConfirmDialog({
        title: '存在未审核工单',
        message: msg,
        confirmButtonText: '强制封单',
        confirmButtonColor: '#dc2626',
        cancelButtonText: '去审核',
      }).then(() => doSeal(true)).catch(() => {
        router.push({ name: 'WorkOrder', query: { status: 'PENDING' } })
      })
      return
    }
    showNotify({ type: 'danger', message: msg })
  }
  finally {
    sealLoading.value = false
  }
}

function confirmSeal() {
  if (!selectedShopId.value || !selectedMonth.value) {
    showNotify({ type: 'warning', message: '请先选择门店和月份' })
    return
  }
  const stats = sealInfo.value?.stats
  const lines = [
    `${getShopName(selectedShopId.value)} · ${selectedMonth.value}`,
    stats ? `共 ${stats.orderCount} 单，合计 ${formatPaintCount(stats.totalPaintCount)} 幅` : '',
    '封单后「已审核」工单将自动结算为「已结算」，全部工单锁定不可修改。',
  ].filter(Boolean)
  showConfirmDialog({
    title: '确认封单？',
    message: lines.join('\n'),
    confirmButtonText: '确认封单',
  }).then(() => doSeal(false)).catch(() => {})
}

function confirmUnseal() {
  showConfirmDialog({
    title: '确认解封？',
    message: `解封后 ${selectedMonth.value} 的工单将恢复可修改、审核与结算状态。`,
    confirmButtonText: '确认解封',
  }).then(async () => {
    sealLoading.value = true
    try {
      await unsealSettlementMonth(selectedShopId.value, selectedMonth.value)
      showNotify({ type: 'success', message: '解封成功' })
      await loadSealStatus()
    }
    catch (e: any) {
      showNotify({ type: 'danger', message: e?.message || '解封失败' })
    }
    finally {
      sealLoading.value = false
    }
  }).catch(() => {})
}

// ==================== 对账 ====================
const fileInputRef = ref<HTMLInputElement | null>(null)
const result = ref<ReconcileResult | null>(null)
const reconciling = ref(false)
const reconcileError = ref('')
const reconciledAt = ref('')
const activeType = ref<'all' | ReconcileItemType>('all')
let condSeq = 0

function onConditionChange() {
  condSeq++
  result.value = null
  reconcileError.value = ''
  // 月份/门店变更后封单状态独立刷新
  loadSealStatus()
  // 原文件仍在则自动按新门店/月份重对，减少重复选文件操作
  if (lastFile.value)
    runReconcile()
}

function triggerPickFile() {
  if (!selectedShopId.value) {
    showNotify({ type: 'warning', message: '请先选择要对账的门店' })
    showShopPicker.value = true
    return
  }
  fileInputRef.value?.click()
}

function onFileChange(ev: Event) {
  const input = ev.target as HTMLInputElement
  const f = input.files?.[0]
  input.value = ''
  if (!f)
    return
  if (f.size > 10 * 1024 * 1024) {
    showNotify({ type: 'warning', message: 'Excel 文件不能超过 10MB' })
    return
  }
  lastFile.value = f
  runReconcile()
}

async function runReconcile() {
  const file = lastFile.value
  if (!file || !selectedShopId.value || !selectedMonth.value)
    return
  const seq = ++condSeq
  reconciling.value = true
  reconcileError.value = ''
  try {
    const res = await reconcileWorkOrderExcel(file, selectedShopId.value, selectedMonth.value)
    if (seq !== condSeq)
      return
    result.value = res
    const now = new Date()
    reconciledAt.value = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
    // 自动定位最需要处理的差异页签
    const s = res.summary
    if (s.diffCount > 0)
      activeType.value = 'diff'
    else if (s.missingInSystemCount > 0)
      activeType.value = 'missing_in_system'
    else if (s.extraInSystemCount > 0)
      activeType.value = 'extra_in_system'
    else if (s.duplicateCount > 0)
      activeType.value = 'duplicate'
    else
      activeType.value = 'all'
  }
  catch (e: any) {
    if (seq !== condSeq)
      return
    reconcileError.value = e?.message || '对账失败，请检查文件格式'
    showNotify({ type: 'danger', message: reconcileError.value })
  }
  finally {
    if (seq === condSeq)
      reconciling.value = false
  }
}

const diffBalanced = computed(() => !!result.value && Math.abs(Number(result.value.summary.diff || 0)) < 0.001)

function signedNum(n?: number) {
  const v = Number(n || 0)
  return `${v > 0 ? '+' : ''}${formatPaintCount(v)}`
}

const typeTabs = computed(() => {
  const s = result.value?.summary
  const total = result.value?.items?.length || 0
  const tabs: { key: 'all' | ReconcileItemType, label: string, count: number }[] = [
    { key: 'all', label: '全部', count: total },
    { key: 'diff', label: '幅数不一致', count: s?.diffCount || 0 },
    { key: 'missing_in_system', label: 'Excel 有系统无', count: s?.missingInSystemCount || 0 },
    { key: 'extra_in_system', label: '系统有 Excel 无', count: s?.extraInSystemCount || 0 },
    { key: 'duplicate', label: '重复', count: s?.duplicateCount || 0 },
    { key: 'matched', label: '一致', count: s?.matchedCount || 0 },
  ]
  if (s?.voidedCount)
    tabs.push({ key: 'voided', label: '已作废', count: s.voidedCount })
  return tabs
})

const filteredItems = computed(() => {
  const items = result.value?.items || []
  return activeType.value === 'all' ? items : items.filter(i => i.type === activeType.value)
})

const TYPE_META: Record<ReconcileItemType, { label: string, cls: string }> = {
  matched: { label: '一致', cls: 'ok' },
  diff: { label: '幅数不一致', cls: 'danger' },
  missing_in_system: { label: '系统缺单', cls: 'warn' },
  extra_in_system: { label: '系统多单', cls: 'warn' },
  duplicate: { label: '重复', cls: 'info' },
  voided: { label: '已作废', cls: 'muted' },
}

const STATUS_LABEL: Record<string, string> = {
  DRAFT: '草稿',
  PENDING: '待审核',
  AUDITED: '已审核',
  SETTLED: '已结算',
  ABNORMAL: '异常',
  VOID: '已作废',
  COMPLETED: '已完成',
}

function goDetail(item: ReconcileItem) {
  if (!item.id)
    return
  router.push({ name: 'WorkOrderDetail', query: { id: item.id } })
}

function goCreateMissing(item: ReconcileItem) {
  router.push({
    name: 'WorkOrderCreate',
    query: {
      mode: 'manual',
      shopId: selectedShopId.value,
      settlementMonth: selectedMonth.value,
      plateNumber: item.plateNumber || '',
      orderNo: item.orderNo || '',
    },
  })
}

onMounted(async () => {
  const now = new Date()
  selectedMonth.value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
  const list = await ensureShops()
  if (!selectedShopId.value && list.length > 0)
    selectedShopId.value = list[0].id
  loadSealStatus()
})
</script>

<template>
  <div class="manage-page reconcile-page">
    <!-- 门店 / 月份 / 封单状态 -->
    <div class="cc-card cond-card">
      <div class="cond-row" @click="showShopPicker = true">
        <span class="cond-label">门店</span>
        <span class="cond-val">{{ getShopName(selectedShopId) }}</span>
        <van-icon name="arrow" size="14" class="muted" />
      </div>
      <div class="cond-row" @click="showMonthPicker = true">
        <span class="cond-label">结算月份</span>
        <span class="cond-val">{{ selectedMonth }}</span>
        <van-icon name="arrow" size="14" class="muted" />
      </div>
      <div class="seal-bar" :class="{ sealed: sealInfo?.isSealed }">
        <div class="seal-left">
          <van-icon :name="sealInfo?.isSealed ? 'lock' : 'unlock'" size="16" />
          <div>
            <div class="seal-title">
              {{ sealInfo?.isSealed ? '已封单锁定' : '未封单（可修改）' }}
              <span v-if="unauditedCount > 0 && !sealInfo?.isSealed" class="pend-tag">待审核 {{ unauditedCount }}</span>
            </div>
            <div class="seal-sub">
              {{ sealInfo?.isSealed ? `${sealedAtText} 封单` : `该月 ${sealInfo?.stats?.orderCount ?? 0} 单 · ${formatPaintCount(sealInfo?.stats?.totalPaintCount)} 幅` }}
            </div>
          </div>
        </div>
        <button
          v-if="!sealInfo?.isSealed"
          type="button"
          class="cc-btn xs warn-btn"
          :disabled="sealLoading"
          @click="confirmSeal"
        >
          封单
        </button>
        <button
          v-else
          type="button"
          class="cc-btn sec xs"
          :disabled="sealLoading"
          @click="confirmUnseal"
        >
          解封
        </button>
      </div>
    </div>

    <!-- 上传对账 -->
    <div class="upload-card">
      <input
        ref="fileInputRef"
        type="file"
        accept=".xlsx,.xls,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        class="hidden-input"
        @change="onFileChange"
      >
      <template v-if="!result">
        <button type="button" class="cc-btn upload-btn block" :disabled="reconciling" @click="triggerPickFile">
          <van-icon :name="reconciling ? 'loading' : 'description'" size="17" :class="{ spin: reconciling }" />
          {{ reconciling ? '正在对账，请稍候…' : '选择 Excel 台账开始对账' }}
        </button>
        <div class="up-hint">
          支持 .xlsx / .xls（≤10MB）· 仅比对幅数，不会修改或导入工单
        </div>
      </template>
      <template v-else>
        <div class="result-meta">
          <span class="file-name van-ellipsis">{{ lastFile?.name }}</span>
          <span class="time">{{ reconciledAt }} 对账</span>
        </div>
        <div class="result-actions">
          <button type="button" class="cc-btn sec xs flex1" :disabled="reconciling" @click="triggerPickFile">
            换文件
          </button>
          <button type="button" class="cc-btn ghost xs flex1" :disabled="reconciling" @click="runReconcile">
            <van-icon v-if="reconciling" name="loading" class="spin" size="14" />
            {{ reconciling ? '对账中…' : '重新对账' }}
          </button>
        </div>
      </template>
      <div v-if="reconcileError" class="err-text">
        {{ reconcileError }}
      </div>
    </div>

    <!-- 对账概览 -->
    <template v-if="result">
      <div class="cc-card sum-card">
        <div class="sum-two">
          <div class="sum-cell">
            <div class="s-label">
              Excel 总幅数
            </div>
            <div class="s-val cc-num">
              {{ formatPaintCount(result.summary.excelTotal) }}
            </div>
            <div class="s-sub">
              {{ result.summary.excelCount || 0 }} 行
            </div>
          </div>
          <div class="sum-cell">
            <div class="s-label">
              系统总幅数
            </div>
            <div class="s-val cc-num">
              {{ formatPaintCount(result.summary.systemTotal) }}
            </div>
            <div class="s-sub">
              {{ result.summary.systemCount || 0 }} 单
            </div>
          </div>
        </div>
        <div class="diff-banner" :class="{ ok: diffBalanced, bad: !diffBalanced }">
          <van-icon :name="diffBalanced ? 'checked' : 'warning-o'" size="16" />
          <span v-if="diffBalanced">Excel 与系统总幅数完全一致</span>
          <span v-else>差额（Excel − 系统）：<b class="cc-num">{{ signedNum(result.summary.diff) }}</b></span>
        </div>
        <div class="mini-grid">
          <div class="mini-cell clickable" @click="activeType = 'matched'">
            <b class="cc-num c-ok">{{ result.summary.matchedCount || 0 }}</b>
            <span>一致</span>
          </div>
          <div class="mini-cell clickable" @click="activeType = 'diff'">
            <b class="cc-num c-danger">{{ result.summary.diffCount || 0 }}</b>
            <span>幅数不一致</span>
          </div>
          <div class="mini-cell clickable" @click="activeType = 'missing_in_system'">
            <b class="cc-num c-warn">{{ result.summary.missingInSystemCount || 0 }}</b>
            <span>系统缺单</span>
          </div>
          <div class="mini-cell clickable" @click="activeType = 'extra_in_system'">
            <b class="cc-num c-warn">{{ result.summary.extraInSystemCount || 0 }}</b>
            <span>系统多单</span>
          </div>
        </div>
      </div>

      <div class="cc-chips type-chips">
        <button
          v-for="t in typeTabs"
          :key="t.key"
          type="button"
          class="cc-chip"
          :class="{ on: activeType === t.key }"
          @click="activeType = t.key"
        >
          {{ t.label }}<span class="cnt">{{ t.count }}</span>
        </button>
      </div>

      <div v-if="filteredItems.length === 0" class="cc-card">
        <AppEmpty description="该分类下没有记录" hint="可切换上方其他分类查看" icon="smile-o" />
      </div>
      <div v-else class="item-list">
        <div v-for="(item, idx) in filteredItems" :key="`${item.type}-${item.orderNo}-${idx}`" class="cc-card item-card">
          <div class="ic-head">
            <div class="ic-title">
              <span class="plate">{{ item.plateNumber || '无车牌' }}</span>
              <span v-if="item.orderNo" class="ono">{{ item.orderNo }}</span>
            </div>
            <span class="type-pill" :class="TYPE_META[item.type]?.cls">{{ TYPE_META[item.type]?.label || item.type }}</span>
          </div>
          <div class="ic-nums cc-num">
            <span>Excel <b>{{ item.excelPaintCount !== undefined ? formatPaintCount(item.excelPaintCount) : '—' }}</b></span>
            <span class="sep">vs</span>
            <span>系统 <b>{{ item.systemPaintCount !== undefined ? formatPaintCount(item.systemPaintCount) : '—' }}</b></span>
            <span v-if="item.type === 'diff'" class="d-val" :class="Number(item.diff || 0) !== 0 ? 'c-danger' : ''">
              {{ signedNum(item.diff) }}
            </span>
            <span v-if="item.count && item.count > 1" class="dup-tag">×{{ item.count }} 单</span>
            <span v-if="item.status" class="st-txt">{{ STATUS_LABEL[item.status] || item.status }}</span>
          </div>
          <div v-if="item.voidReason || item.reworkRemark || item.remark" class="ic-note">
            {{ item.voidReason || item.reworkRemark || item.remark }}
          </div>
          <div v-if="item.id || item.type === 'missing_in_system'" class="ic-foot">
            <button v-if="item.id" type="button" class="cc-btn ghost xs" @click="goDetail(item)">
              去详情核对修改 <van-icon name="arrow" size="12" />
            </button>
            <button
              v-else-if="item.type === 'missing_in_system'"
              type="button"
              class="cc-btn xs"
              :disabled="sealInfo?.isSealed"
              @click="goCreateMissing(item)"
            >
              补建工单
            </button>
          </div>
        </div>
      </div>
    </template>
    <div v-else-if="!reconciling" class="empty-tip">
      <AppEmpty icon="balance-o" description="上传门店月报 Excel 开始核对" hint="差异单可直接跳工单详情修改或补建，核对无误后封单" />
    </div>

    <ShopPicker v-model:show="showShopPicker" :model-value="selectedShopId" :include-all="false" @confirm="onShopConfirm" />
    <PopupPicker
      v-model:show="showMonthPicker"
      :model-value="selectedMonth"
      :columns="monthColumns"
      title="选择结算月份"
      @confirm="onMonthConfirm"
    />
  </div>
</template>

<style scoped lang="less">
.reconcile-page {
  padding: 12px 14px calc(28px + env(safe-area-inset-bottom));
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.cond-row {
  display: flex;
  align-items: center;
  height: 40px;
  font-size: 14px;

  .cond-label {
    width: 64px;
    color: var(--text-secondary);
    flex: none;
  }

  .cond-val {
    flex: 1;
    font-weight: 600;
    color: var(--text-primary);
  }

  .muted {
    color: var(--text-tertiary);
  }
}

.seal-bar {
  margin-top: 8px;
  padding: 10px 12px;
  border-radius: 12px;
  background: var(--signal-done-bg);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;

  &.sealed {
    background: var(--signal-pending-bg);
  }

  .seal-left {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--signal-done-text);
    min-width: 0;
  }

  &.sealed .seal-left {
    color: var(--signal-pending-text);
  }

  .seal-title {
    font-size: 13.5px;
    font-weight: 600;
    color: var(--text-primary);
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }

  .pend-tag {
    font-size: 10.5px;
    padding: 1px 6px;
    border-radius: 999px;
    background: var(--signal-pending-bg);
    color: var(--signal-pending-text);
  }

  .seal-sub {
    font-size: 11.5px;
    color: var(--text-secondary);
    margin-top: 2px;
  }
}

.warn-btn {
  background: var(--signal-pending) !important;
}

.upload-card {
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: 16px;
  padding: 12px 14px;

  .hidden-input {
    display: none;
  }

  .up-hint {
    margin-top: 8px;
    font-size: 11.5px;
    color: var(--text-tertiary);
    text-align: center;
  }

  .result-meta {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 10px;

    .file-name {
      flex: 1;
      min-width: 0;
      font-size: 13px;
      font-weight: 600;
      color: var(--text-primary);
    }

    .time {
      flex: none;
      font-size: 11.5px;
      color: var(--text-tertiary);
    }
  }

  .result-actions {
    display: flex;
    gap: 10px;

    .flex1 {
      flex: 1;
    }
  }

  .err-text {
    margin-top: 8px;
    font-size: 12px;
    color: var(--signal-danger-text);
  }
}

.sum-card {
  .sum-two {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
  }

  .sum-cell {
    background: var(--color-surface-alt);
    border-radius: 12px;
    padding: 10px 12px;

    .s-label {
      font-size: 12px;
      color: var(--text-secondary);
    }

    .s-val {
      font-size: 26px;
      font-weight: 700;
      color: var(--text-primary);
      margin-top: 4px;
    }

    .s-sub {
      font-size: 11px;
      color: var(--text-tertiary);
    }
  }

  .diff-banner {
    margin-top: 10px;
    padding: 9px 12px;
    border-radius: 10px;
    font-size: 13px;
    display: flex;
    align-items: center;
    gap: 6px;

    &.ok {
      background: var(--signal-done-bg);
      color: var(--signal-done-text);
    }

    &.bad {
      background: var(--signal-danger-bg);
      color: var(--signal-danger-text);
    }
  }

  .mini-grid {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    margin-top: 12px;
    text-align: center;
  }

  .mini-cell {
    display: flex;
    flex-direction: column;
    gap: 3px;

    b {
      font-size: 18px;
    }

    span {
      font-size: 11px;
      color: var(--text-secondary);
    }
  }
}

.c-ok {
  color: var(--signal-done-text);
}
.c-danger {
  color: var(--signal-danger-text);
}
.c-warn {
  color: var(--signal-pending-text);
}

.type-chips {
  .cnt {
    margin-left: 3px;
    font-size: 11px;
    opacity: 0.8;
  }
}

.item-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.item-card {
  .ic-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .ic-title {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    flex-wrap: wrap;

    .ono {
      font-size: 11.5px;
      color: var(--text-tertiary);
    }
  }

  .type-pill {
    flex: none;
    font-size: 11px;
    font-weight: 600;
    padding: 2px 8px;
    border-radius: 999px;

    &.ok {
      background: var(--signal-done-bg);
      color: var(--signal-done-text);
    }
    &.danger {
      background: var(--signal-danger-bg);
      color: var(--signal-danger-text);
    }
    &.warn {
      background: var(--signal-pending-bg);
      color: var(--signal-pending-text);
    }
    &.info {
      background: var(--signal-action-bg);
      color: var(--signal-action-press);
    }
    &.muted {
      background: var(--neutral-100);
      color: var(--text-secondary);
    }
  }

  .ic-nums {
    margin-top: 8px;
    display: flex;
    align-items: center;
    gap: 10px;
    font-size: 13px;
    color: var(--text-secondary);
    flex-wrap: wrap;

    b {
      color: var(--text-primary);
      font-size: 15px;
    }

    .sep {
      color: var(--text-tertiary);
      font-size: 11px;
    }

    .d-val {
      font-weight: 700;
    }

    .dup-tag {
      font-size: 11px;
      padding: 1px 6px;
      border-radius: 6px;
      background: var(--signal-action-bg);
      color: var(--signal-action-press);
    }

    .st-txt {
      font-size: 11.5px;
      color: var(--text-tertiary);
    }
  }

  .ic-note {
    margin-top: 6px;
    font-size: 12px;
    color: var(--text-secondary);
    word-break: break-all;
  }

  .ic-foot {
    margin-top: 10px;
    display: flex;
    justify-content: flex-end;
  }
}

.spin {
  animation: r-spin 1s linear infinite;
}

@keyframes r-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
