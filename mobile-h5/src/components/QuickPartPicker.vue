<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { PaintStandard } from '@/api/types/paint'

/**
 * 选择部位（不带图片、直接选）
 *
 * 底部抽屉：搜索 + 本次已选（数量 / 新件）+ 两列部位磁贴 + 底栏总幅数。
 * 与 AddPartPicker（带参照图 / OCR 工作台）并行，数据口径保持一致。
 */
const props = withDefaults(defineProps<{
  standards: PaintStandard[]
  /** 工单已有部位 id：不在可选列表里重复出现，需改数量直接在项目卡里调 */
  selectedIds?: string[]
  /** 门店历史频次 categoryId -> 次数，用于常用排序 */
  frequencies?: Record<string, number>
}>(), {
  selectedIds: () => [],
  frequencies: undefined,
})

const emit = defineEmits<{
  (e: 'confirm', selections: { id: string, quantity: number, newPartQuantity?: number }[]): void
}>()

const show = defineModel<boolean>('show', { default: false })

const search = ref('')
const searchEl = ref<HTMLInputElement | null>(null)
const picked = ref<Record<string, {
  quantity: number
  newPartQuantity?: number
}>>({})

const hasFrequency = computed(() => Object.keys(props.frequencies || {}).length > 0)
const pickedList = computed(() =>
  Object.entries(picked.value).map(([id, entry]) => ({ id, ...entry })),
)
const pickedCount = computed(() => pickedList.value.length)

/** 搜索过滤：已选部位置顶，其余按门店常用 / 模板顺序 */
const filteredStandards = computed(() => {
  const q = search.value.trim().toLowerCase()
  const existing = new Set(props.selectedIds)
  // 工单已有部位不重复展示：改数量直接回项目卡，避免误以为是新添加
  const available = props.standards.filter(s => !existing.has(s.categoryId))
  const list = available.filter((s) => {
    if (!q)
      return true
    const name = s.category?.name || ''
    return [name, s.alias || '', s.categoryId, s.categoryName || '']
      .some(v => v.toLowerCase().includes(q))
  })
  const ordered = hasFrequency.value
    ? [...list].sort((a, b) => frequencyOf(b.categoryId) - frequencyOf(a.categoryId))
    : list
  if (Object.keys(picked.value).length === 0)
    return ordered
  const pickedFirst: PaintStandard[] = []
  const rest: PaintStandard[] = []
  for (const s of ordered) {
    if (picked.value[s.categoryId])
      pickedFirst.push(s)
    else
      rest.push(s)
  }
  return [...pickedFirst, ...rest]
})

/** 搜索词命中了「已在工单中」的部位时，给出明确提示而不是一条空结果 */
const existingHitName = computed(() => {
  const q = search.value.trim().toLowerCase()
  if (!q)
    return ''
  const existing = new Set(props.selectedIds)
  const hit = props.standards.find((s) => {
    if (!existing.has(s.categoryId))
      return false
    const name = s.category?.name || ''
    return [name, s.alias || '', s.categoryName || '']
      .some(v => v.toLowerCase().includes(q))
  })
  return hit ? standardName(hit) : ''
})

const pickedTotalPaint = computed(() =>
  pickedList.value.reduce((sum, entry) => sum + pickedPaintOf(entry), 0),
)
const pickedNewPartCount = computed(() =>
  pickedList.value.reduce((sum, entry) => sum + (entry.newPartQuantity || 0), 0),
)
const totalPaintText = computed(() => formatCount(pickedTotalPaint.value))

function frequencyOf(categoryId: string) {
  return props.frequencies?.[categoryId] || 0
}

function standardName(s: PaintStandard) {
  return s.category?.name || s.alias || s.categoryName || s.categoryId
}

function coefficientOf(s: PaintStandard | undefined) {
  return s ? Number(s.coefficient) || 0 : 0
}

/** 本店该部位每个新件的加成幅数（0 表示不参与新件加成，不显示新件入口） */
function newPartAdditionOf(categoryId: string) {
  const s = props.standards.find(item => item.categoryId === categoryId)
  return Number(s?.newPartAddition) || 0
}

function pickedName(id: string) {
  const s = props.standards.find(item => item.categoryId === id)
  return s ? standardName(s) : id
}

function pickedQtyOf(categoryId: string) {
  return picked.value[categoryId]?.quantity || 0
}

/** 单条幅数：系数×数量 + 新件数×新件加成 */
function pickedPaintOf(entry: { id: string, quantity: number, newPartQuantity?: number }) {
  const s = props.standards.find(item => item.categoryId === entry.id)
  const coef = Number(s?.coefficient) || 0
  const add = Number(s?.newPartAddition) || 0
  return entry.quantity * coef + (entry.newPartQuantity || 0) * add
}

/** 幅数显示：最多 2 位小数并去掉尾零，与详情页自动幅数口径一致 */
function formatCount(v: number) {
  const n = Number(v)
  const safe = Number.isFinite(n) ? n : 0
  const text = safe.toFixed(2)
  return text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text
}

function reset() {
  search.value = ''
  picked.value = {}
}

watch(show, (v) => {
  if (v) {
    reset()
    return
  }
  searchEl.value?.blur()
})

/** 点磁贴：未选加入数量 1，已选继续累加（可重复点选） */
function pickStandard(s: PaintStandard) {
  const entry = picked.value[s.categoryId]
  if (entry) {
    entry.quantity = Math.min(99, entry.quantity + 1)
    return
  }
  picked.value[s.categoryId] = { quantity: 1 }
}

function removePicked(id: string) {
  delete picked.value[id]
}

function setQuantity(id: string, value: string | number) {
  const entry = picked.value[id]
  if (!entry)
    return
  const next = Math.max(1, Math.min(99, Number(value) || 1))
  entry.quantity = next
  if (entry.newPartQuantity && entry.newPartQuantity > next)
    entry.newPartQuantity = next
}

/** 设置新件数：0 ~ 数量；0 表示非新件 */
function setNewPartQuantity(id: string, value: string | number) {
  const entry = picked.value[id]
  if (!entry)
    return
  const max = Math.max(0, entry.quantity)
  const next = Math.max(0, Math.min(max, Math.round(Number(value) || 0)))
  entry.newPartQuantity = next || undefined
}

function onConfirm() {
  if (pickedCount.value === 0)
    return
  emit('confirm', pickedList.value.map(item => ({
    id: item.id,
    quantity: item.quantity,
    newPartQuantity: item.newPartQuantity,
  })))
  show.value = false
}
</script>

<template>
  <Teleport to="body">
    <Transition name="qp-fade">
      <div v-if="show" class="qp-mask" @click.self="show = false">
        <div class="qp-sheet" role="dialog" aria-modal="true" aria-label="选择部位">
          <div class="qp-grab" />

          <div class="qp-head">
            <div class="qp-title">
              <h3>选择部位</h3>
              <span v-if="pickedCount" class="qp-title-count">已选 {{ pickedCount }}</span>
            </div>
            <button type="button" class="qp-close" aria-label="关闭" @click="show = false">
              <van-icon name="cross" size="15" />
            </button>
          </div>

          <div class="qp-search">
            <van-icon name="search" class="qp-search-ico" size="16" />
            <input
              ref="searchEl"
              v-model="search"
              class="qp-search-input"
              type="search"
              placeholder="搜索部位名 / 别名，如 前杠、机盖"
              aria-label="搜索部位"
            >
            <button v-if="search" type="button" class="qp-search-clear" aria-label="清空搜索" @click="search = ''">
              <van-icon name="clear" size="16" />
            </button>
          </div>

          <div class="qp-scroll">
            <!-- 搜索命中已在工单中的部位：明确提示回项目卡改数量（不在列表里重复展示） -->
            <div v-if="existingHitName && filteredStandards.length > 0" class="qp-existing-tip">
              <van-icon name="info-o" size="13" />
              <span>「{{ existingHitName }}」已在工单中，改数量请回项目卡</span>
            </div>

            <!-- 本次已选：调数量 / 新件，点磁贴也可继续加 -->
            <section v-if="pickedCount > 0" class="qp-picked">
              <div class="qp-sec-head">
                <span>本次已选</span>
                <span>点磁贴加数量</span>
              </div>
              <div class="qp-pick-list">
                <div
                  v-for="item in pickedList"
                  :key="item.id"
                  class="qp-pick-row"
                  :class="{ 'is-new': (item.newPartQuantity || 0) > 0 }"
                >
                  <span class="qp-pick-name">{{ pickedName(item.id) }}</span>
                  <van-stepper
                    class="qp-stepper"
                    :model-value="item.quantity"
                    min="1"
                    max="99"
                    input-width="26px"
                    button-size="24px"
                    @update:model-value="v => setQuantity(item.id, v)"
                  />
                  <template v-if="newPartAdditionOf(item.id) > 0">
                    <button
                      v-if="!(item.newPartQuantity > 0)"
                      type="button"
                      class="qp-new-chip"
                      :aria-label="`设为新件，每件加 ${formatCount(newPartAdditionOf(item.id))} 幅`"
                      @click="setNewPartQuantity(item.id, 1)"
                    >
                      ＋新件<i>+{{ formatCount(newPartAdditionOf(item.id)) }}</i>
                    </button>
                    <span v-else class="qp-new-on">
                      <em>新件</em>
                      <van-stepper
                        class="qp-stepper"
                        :model-value="item.newPartQuantity"
                        min="0"
                        :max="item.quantity"
                        input-width="22px"
                        button-size="22px"
                        @update:model-value="v => setNewPartQuantity(item.id, v)"
                      />
                    </span>
                  </template>
                  <button type="button" class="qp-remove" aria-label="移除" @click="removePicked(item.id)">
                    <van-icon name="cross" size="14" />
                  </button>
                </div>
              </div>
            </section>

            <!-- 全部部位 -->
            <section class="qp-all">
              <div class="qp-sec-head">
                <span>{{ search.trim() ? '搜索结果' : '全部部位' }} · {{ filteredStandards.length }}</span>
                <span>{{ search.trim() ? '点选加入' : '点选加入 · 可重复' }}</span>
              </div>
              <div class="qp-grid">
                <button
                  v-for="s in filteredStandards"
                  :key="s.categoryId"
                  type="button"
                  class="qp-tile"
                  :class="{ picked: pickedQtyOf(s.categoryId) > 0 }"
                  :aria-pressed="pickedQtyOf(s.categoryId) > 0"
                  @click="pickStandard(s)"
                >
                  <span class="qp-tile-top">
                    <span class="qp-tile-name">{{ standardName(s) }}</span>
                    <span v-if="pickedQtyOf(s.categoryId) > 0" class="qp-tile-qty">×{{ pickedQtyOf(s.categoryId) }}</span>
                  </span>
                  <span class="qp-tile-meta">
                    <span class="qp-coef"><b>{{ coefficientOf(s).toFixed(1) }}</b> 幅</span>
                    <span v-if="newPartAdditionOf(s.categoryId) > 0" class="qp-tile-new">新件 +{{ formatCount(newPartAdditionOf(s.categoryId)) }}</span>
                  </span>
                </button>
              </div>
              <div v-if="filteredStandards.length === 0" class="qp-empty">
                <template v-if="existingHitName">
                  「{{ existingHitName }}」已在工单中，直接在项目卡里改数量即可
                </template>
                <template v-else-if="search.trim()">
                  没有匹配的部位，换个关键词试试
                </template>
                <template v-else>
                  可添加的部位都已选过了，直接在项目卡里调整数量即可
                </template>
              </div>
            </section>
          </div>

          <div class="qp-foot">
            <button type="button" class="qp-cancel" @click="show = false">
              取消
            </button>
            <div class="qp-sum">
              <span class="qp-sum-main">本次合计 <b>{{ totalPaintText }}</b> 幅</span>
              <span class="qp-sum-sub">
                {{ pickedCount > 0 ? `已选 ${pickedCount} 项` : '未选择部位' }}<template v-if="pickedNewPartCount"> · <i>新件 {{ pickedNewPartCount }} 件</i></template>
              </span>
            </div>
            <button type="button" class="qp-confirm" :disabled="pickedCount === 0" @click="onConfirm">
              确定添加
            </button>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style lang="less" scoped>
.qp-mask {
  position: fixed;
  inset: 0;
  z-index: 210; /* 高于详情页 fixed action-bar 的 z-index:100 */
  display: flex;
  align-items: flex-end;
  justify-content: center;
  background: rgba(11, 18, 32, 0.48);
}

.qp-sheet {
  width: 100%;
  max-width: 560px;
  height: 88dvh;
  max-height: 720px;
  display: flex;
  flex-direction: column;
  background: var(--color-surface);
  border-radius: var(--radius-xl) var(--radius-xl) 0 0;
  box-shadow: 0 -12px 40px rgba(11, 18, 32, 0.18);
  overflow: hidden;
  font-family: var(--font-sans);
  -webkit-tap-highlight-color: transparent;

  * {
    box-sizing: border-box;
  }
}

.qp-grab {
  flex: none;
  width: 36px;
  height: 4px;
  margin: 8px auto 0;
  border-radius: 2px;
  background: var(--color-border-strong);
}

.qp-head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 16px 10px;
}

.qp-title {
  display: flex;
  align-items: baseline;
  gap: 8px;

  h3 {
    margin: 0;
    font-size: 18px;
    font-weight: 700;
    letter-spacing: -0.01em;
    color: var(--text-primary);
  }
}

.qp-title-count {
  padding: 2px 7px;
  border-radius: 99px;
  background: var(--signal-action-bg);
  color: var(--signal-action-press);
  font-size: 11.5px;
  font-weight: 700;
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
}

.qp-close {
  flex: none;
  width: 34px;
  height: 34px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 50%;
  background: var(--neutral-100);
  color: var(--text-secondary);

  &:active {
    background: var(--neutral-200);
  }
}

/* ---- 搜索 ---- */
.qp-search {
  position: relative;
  flex: none;
  margin: 0 16px 10px;
}

.qp-search-ico {
  position: absolute;
  left: 10px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--text-tertiary);
  pointer-events: none;
}

.qp-search-input {
  width: 100%;
  height: 42px;
  padding: 0 36px 0 34px;
  border: 1px solid var(--color-border);
  border-radius: 12px;
  background: var(--color-surface-alt);
  color: var(--text-primary);
  font-family: inherit;
  font-size: 14px;
  outline: none;
  appearance: none;

  &::placeholder {
    color: var(--text-tertiary);
  }
  &:focus {
    border-color: var(--signal-action);
    background: var(--color-surface);
  }
  &::-webkit-search-cancel-button {
    display: none;
  }
}

.qp-search-clear {
  position: absolute;
  right: 4px;
  top: 50%;
  transform: translateY(-50%);
  width: 34px;
  height: 34px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  background: transparent;
  color: var(--text-tertiary);
}

/* ---- 滚动内容 ---- */
.qp-scroll {
  flex: 1 1 0;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 2px 16px 14px;
  scrollbar-width: none;

  &::-webkit-scrollbar {
    display: none;
  }
}

.qp-sec-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
  font-size: 12px;
  color: var(--text-tertiary);

  span:first-child {
    flex: none;
    font-weight: 600;
    color: var(--text-secondary);
  }
  span:last-child {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}

/* ---- 已选行 ---- */
.qp-existing-tip {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-bottom: 10px;
  padding: 8px 10px;
  border: 1px solid var(--color-border);
  border-radius: 10px;
  background: var(--color-surface-alt);
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.4;

  .van-icon {
    flex: none;
    color: var(--signal-action);
  }
  span {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}

.qp-picked {
  margin-bottom: 14px;
}

.qp-pick-list {
  border: 1px solid var(--color-border);
  border-radius: 14px;
  background: var(--color-surface);
  overflow: hidden;
}

.qp-pick-row {
  display: flex;
  align-items: center;
  gap: 4px;
  min-height: 46px;
  padding: 0 4px 0 11px;

  & + .qp-pick-row {
    border-top: 1px solid var(--color-border);
  }
  &.is-new {
    background: var(--signal-pending-bg);
  }
}

.qp-pick-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.qp-stepper {
  flex: none;
}

/* 新件未选：橙色虚线胶囊 */
.qp-new-chip {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  min-height: 32px;
  padding: 0 8px;
  border: 1px dashed var(--signal-pending);
  border-radius: 9px;
  background: var(--signal-pending-bg);
  color: var(--signal-pending-text);
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 700;
  white-space: nowrap;

  i {
    font-style: normal;
    font-size: 10.5px;
    font-weight: 600;
    margin-left: 1px;
  }
  &:active {
    background: color-mix(in srgb, var(--signal-pending) 18%, var(--signal-pending-bg));
  }
}

/* 新件已选：实心橙标 + 件数步进器 */
.qp-new-on {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 2px;

  em {
    display: inline-flex;
    align-items: center;
    height: 22px;
    padding: 0 5px;
    border-radius: 7px;
    background: var(--signal-pending);
    color: var(--text-invert);
    font-size: 11px;
    font-style: normal;
    font-weight: 700;
    line-height: 1;
    white-space: nowrap;
  }
}

.qp-remove {
  flex: none;
  width: 28px;
  height: 28px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--text-tertiary);

  &:active {
    background: var(--neutral-100);
    color: var(--signal-danger);
  }
}

/* ---- 部位磁贴 ---- */
.qp-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.qp-tile {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 5px;
  min-height: 62px;
  padding: 9px 10px;
  text-align: left;
  border: 1px solid var(--color-border);
  border-radius: 14px;
  background: var(--color-surface);
  font-family: inherit;
  transition:
    background 0.15s ease,
    border-color 0.15s ease;

  &:active {
    background: var(--neutral-100);
  }
  &.picked {
    border-color: var(--signal-action-border);
    background: var(--signal-action-bg);

    .qp-tile-name {
      color: var(--signal-action-press);
    }
  }
}

.qp-tile-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  width: 100%;
}

.qp-tile-name {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

.qp-tile-qty {
  flex: none;
  padding: 1px 5px;
  border-radius: 6px;
  background: var(--signal-action);
  color: var(--text-invert);
  font-family: var(--font-number);
  font-size: 11px;
  font-weight: 700;
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.qp-tile-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 5px;
  width: 100%;
}

.qp-coef {
  flex: none;
  font-size: 12px;
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;

  b {
    font-family: var(--font-number);
    font-size: 13px;
    font-weight: 700;
  }
}

.qp-tile-new {
  flex: none;
  padding: 1px 5px;
  border: 1px solid var(--signal-pending-border);
  border-radius: 5px;
  background: var(--signal-pending-bg);
  color: var(--signal-pending-text);
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1.4;
  white-space: nowrap;
}

.qp-tile.picked .qp-coef {
  color: var(--signal-action-press);
}

.qp-empty {
  padding: 28px 0;
  text-align: center;
  font-size: 13px;
  color: var(--text-tertiary);
}

/* ---- 底栏 ---- */
.qp-foot {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 14px calc(10px + env(safe-area-inset-bottom));
  border-top: 1px solid var(--color-border);
  background: var(--color-surface);
  box-shadow: var(--shadow-bar);
}

.qp-cancel {
  flex: none;
  min-height: 42px;
  padding: 0 6px;
  border: 0;
  background: transparent;
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 14px;

  &:active {
    background: var(--neutral-100);
    border-radius: 10px;
  }
}

.qp-sum {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding-left: 2px;
}

.qp-sum-main {
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;

  b {
    margin: 0 1px;
    font-family: var(--font-number);
    font-size: 20px;
    font-weight: 700;
    color: var(--signal-action);
    font-variant-numeric: tabular-nums;
  }
}

.qp-sum-sub {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  color: var(--text-tertiary);

  i {
    font-style: normal;
    font-weight: 700;
    color: var(--signal-pending-text);
  }
}

.qp-confirm {
  flex: none;
  min-width: 104px;
  min-height: 44px;
  padding: 0 16px;
  border: 1px solid var(--signal-action);
  border-radius: 12px;
  background: var(--signal-action);
  color: var(--text-invert);
  font-family: inherit;
  font-size: 15px;
  font-weight: 600;

  &:active {
    background: var(--signal-action-press);
  }
  &:disabled {
    opacity: 0.45;
  }
}

/* ---- 过渡 ---- */
.qp-fade-enter-active,
.qp-fade-leave-active {
  transition: opacity 0.2s ease;

  .qp-sheet {
    transition: transform 0.24s cubic-bezier(0.22, 1, 0.36, 1);
  }
}

.qp-fade-enter-from,
.qp-fade-leave-to {
  opacity: 0;

  .qp-sheet {
    transform: translateY(100%);
  }
}
</style>
