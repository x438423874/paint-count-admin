<script setup lang="ts">
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { fetchWorkOrderLogPage } from '@/api/paint'
import type { WorkOrderLogRow } from '@/api/paint'
import { useShopOptions } from '@/composables/useShopOptions'

const router = useRouter()
const { shops } = useShopOptions({ includeAll: true })

// ==================== 筛选 ====================
const showShopPicker = ref(false)
const selectedShopId = ref('')
const selectedAction = ref('')

const ACTION_TABS = [
  { label: '全部', value: '' },
  { label: '删除', value: 'DELETE' },
  { label: '审核', value: 'AUDIT' },
  { label: '结算', value: 'SETTLE' },
  { label: '编辑', value: 'UPDATE' },
  { label: '创建', value: 'CREATE' },
  { label: '图片', value: 'IMAGE_ADD' },
]

const ACTION_LABEL: Record<string, string> = {
  CREATE: '创建',
  IMPORT: 'Excel 导入',
  UPDATE: '编辑',
  DELETE: '删除',
  AUDIT: '审核',
  UNAUDIT: '取消审核',
  SETTLE: '结算',
  UNSETTLE: '取消结算',
  VOID: '作废',
  UNVOID: '恢复作废',
  ABNORMAL: '标记异常',
  UNABNORMAL: '取消异常',
  REWORK: '返工标记',
  MERGE: '合并',
  ITEM_ADD: '添加部位',
  ITEM_DEL: '删除部位',
  IMAGE_ADD: '上传图片',
  IMAGE_DEL: '删除图片',
  MATCH: '图片归类',
  OCR_CORRECT: 'OCR 修正',
}

const ACTION_DANGER = new Set(['DELETE', 'VOID'])

function actionTone(action: string) {
  if (ACTION_DANGER.has(action))
    return 'red'
  if (action === 'AUDIT' || action === 'UNAUDIT' || action === 'SETTLE' || action === 'UNSETTLE')
    return 'blue'
  if (action === 'CREATE' || action === 'IMPORT')
    return 'green'
  if (action === 'ABNORMAL' || action === 'UNABNORMAL' || action === 'REWORK')
    return 'orange'
  return 'gray'
}

function formatTime(createdAt: string) {
  const d = new Date(createdAt)
  if (Number.isNaN(d.getTime()))
    return createdAt
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

// ==================== 列表 ====================
const records = ref<WorkOrderLogRow[]>([])
const page = ref(1)
const total = ref(0)
const loading = ref(false)
const finished = ref(false)
const error = ref(false)

async function loadPage(reset = false) {
  // 注意：van-list 触发 onLoad 时 loading 已为 true，此处不能再用 loading 早退（会死锁）
  if (!reset && finished.value)
    return
  if (reset) {
    page.value = 1
    records.value = []
    finished.value = false
  }
  loading.value = true
  try {
    const res: any = await fetchWorkOrderLogPage({
      shopId: selectedShopId.value || undefined,
      action: selectedAction.value || undefined,
      current: page.value,
      size: 20,
    })
    const list = res?.records || []
    records.value = reset ? list : [...records.value, ...list]
    total.value = res?.total || 0
    if (list.length < 20)
      finished.value = true
    else
      page.value++
  }
  catch {
    error.value = true
  }
  finally {
    loading.value = false
  }
}

function onLoad() {
  loadPage(false)
}

function onActionTab(value: string) {
  selectedAction.value = value
  loadPage(true)
}

function onShopConfirm(value: string) {
  selectedShopId.value = value
  loadPage(true)
}

function goOrder(orderId: string) {
  router.push({ name: 'WorkOrderDetail', query: { id: orderId } })
}
</script>

<template>
  <div class="log-page">
    <!-- 门店筛选 -->
    <div class="filter-bar">
      <button type="button" class="cc-chip shop-pill" @click="showShopPicker = true">
        <van-icon name="shop-o" size="14" />
        <span>{{ selectedShopId ? shops.find(s => s.id === selectedShopId)?.name || '该门店' : '全部门店' }}</span>
        <van-icon name="arrow-down" size="11" />
      </button>
      <span class="filter-total">共 {{ total }} 条</span>
    </div>

    <!-- 动作类型页签 -->
    <div class="tabs-wrap">
      <div class="cc-tabs">
        <button
          v-for="tab in ACTION_TABS"
          :key="tab.value"
          type="button"
          class="cc-tab"
          :class="{ on: selectedAction === tab.value }"
          @click="onActionTab(tab.value)"
        >
          {{ tab.label }}
        </button>
      </div>
    </div>

    <!-- 列表 -->
    <van-list
      v-model:loading="loading"
      v-model:error="error"
      :finished="finished"
      finished-text="没有更多了"
      error-text="加载失败，点击重试"
      @load="onLoad"
    >
      <div v-if="records.length > 0" class="cc-list-card log-list">
        <div v-for="row in records" :key="row.id" class="log-row">
          <div class="log-line1">
            <span class="pill" :class="actionTone(row.action)">
              {{ ACTION_LABEL[row.action] || row.action }}
            </span>
            <button
              v-if="row.action !== 'DELETE'"
              type="button"
              class="order-no"
              @click="goOrder(row.orderId)"
            >
              {{ row.orderNo }}
            </button>
            <span v-else class="order-no disabled">{{ row.orderNo }}</span>
            <span v-if="row.action === 'DELETE'" class="cc-tag deleted-tag">已删除</span>
          </div>
          <div v-if="row.detail" class="log-detail">
            {{ row.detail }}
          </div>
          <div class="log-meta">
            {{ formatTime(row.createdAt) }} · {{ row.username }}
          </div>
        </div>
      </div>
      <AppEmpty v-if="!loading && records.length === 0" description="暂无操作记录" />
    </van-list>

    <ShopPicker v-model:show="showShopPicker" :model-value="selectedShopId" @confirm="onShopConfirm" />
  </div>
</template>

<route lang="json5">
{
  name: 'WorkOrderLog'
}
</route>

<style lang="less" scoped>
.log-page {
  min-height: 100vh;
  background: var(--color-bg);
  padding: 0 14px 24px;
}

.filter-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 0 10px;

  .shop-pill {
    max-width: 70%;
    height: 36px;

    span {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
  }

  .filter-total {
    flex: none;
    font-size: 12px;
    color: var(--text-secondary);
  }
}

.tabs-wrap {
  position: sticky;
  top: 44px;
  z-index: 5;
  margin: 0 -14px;
  padding: 0 6px;
  background: var(--color-bg);
}

.log-list {
  margin-top: 10px;
}

.log-row {
  padding: 12px 14px;
  border-bottom: 1px solid var(--neutral-100);

  &:last-child {
    border-bottom: 0;
  }
}

.log-line1 {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.order-no {
  display: inline-flex;
  align-items: center;
  min-width: 0;
  min-height: 44px;
  margin: -12px 0;
  padding: 0;
  border: 0;
  background: transparent;
  font-family: 'SF Mono', 'Roboto Mono', ui-monospace, Menlo, Consolas, monospace;
  font-size: 13px;
  font-weight: 600;
  color: var(--signal-action);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;

  &.disabled {
    color: var(--text-tertiary);
    text-decoration: line-through;
    cursor: default;
  }
}

.deleted-tag {
  flex: none;
}

.log-detail {
  margin-top: 5px;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--text-regular);
  word-break: break-all;
}

.log-meta {
  margin-top: 5px;
  font-size: 12px;
  color: var(--text-tertiary);
}
</style>
