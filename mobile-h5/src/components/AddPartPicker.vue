<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { showNotify } from 'vant'
import { confirmAction } from '@/composables/useConfirm'
import type { PaintStandard } from '@/api/types/paint'
import { resolveStandardForCarModel } from '@/utils/paint-count'

/** 参照图：source 为 File 表示待上传图，为 string 表示已保存图片的 URL */
interface PartPickerImage {
  key: string
  previewUrl: string
  source: File | string
  label?: string
}

const props = withDefaults(defineProps<{
  standards: PaintStandard[]
  /** 已在工单中的部位 id，新增时禁用 */
  selectedIds: string[]
  images: PartPickerImage[]
  /** 当前车型（用于车型专属系数预览，如全车包干） */
  carModel?: string
  /** 门店历史频次 categoryId -> 次数，用于常用排序 */
  frequencies?: Record<string, number>
  /** 默认打开模式；不传时默认列表挑选（有照片可在弹层内切到对照照片） */
  defaultMode?: 'list' | 'image'
  /** 部位标准是否加载中（加载中打开弹层时展示加载提示，加载完自动出现部位） */
  loading?: boolean
}>(), {
  carModel: '',
  frequencies: undefined,
  defaultMode: undefined,
  loading: false,
})

const emit = defineEmits<{
  (e: 'confirm', selections: { id: string, quantity: number, newPartQuantity?: number }[]): void
}>()

const show = defineModel<boolean>('show', { default: false })
/** 统一选部位：列表挑选 / 对照照片（纯手动，无部位 OCR） */
const mode = ref<'list' | 'image'>('list')

const imageIndex = ref(0)
const zoomed = ref(false)
/** 对照照片模式下一键收起照片参照，把纵向空间让给部位选择 */
const photoCollapsed = ref(false)
/** 图片真实缩放：1 为适应，双击 2.5×，双指最多 4×；offset 为平移像素 */
const imageScale = ref(1)
const offsetX = ref(0)
const offsetY = ref(0)
const dragging = ref(false)
const refViewEl = ref<HTMLElement | null>(null)
const MIN_SCALE = 1
const MAX_SCALE = 4
const DOUBLE_TAP_SCALE = 2.5
const search = ref('')
const picked = ref<Record<string, {
  quantity: number
  newPartQuantity?: number
}>>({})
/** 已选明细收起开关：选十几个部位时可只留汇总条，磁贴区不被挤压 */
const pickedCollapsed = ref(false)
/** 手势状态不进响应式：避免 touchmove 每帧触发组件更新 */
interface ZoomGesture {
  mode: 'pan' | 'pinch'
  startX: number
  startY: number
  startDist: number
  startScale: number
  startOffsetX: number
  startOffsetY: number
}
let gesture: ZoomGesture | null = null
let clickTimer: ReturnType<typeof setTimeout> | null = null
let gestureMoved = false

const currentImage = computed(() => props.images[imageIndex.value] || null)
/** 已选明细：与磁贴同序（门店频次降序，同频次按标准顺序），不按点击先后，删了重选不会跳到最后 */
const pickedList = computed(() => {
  const order = new Map(props.standards.map((s, i) => [s.categoryId, i]))
  const freq = props.frequencies || {}
  const byFreq = Object.keys(freq).length > 0
  return Object.entries(picked.value)
    .map(([id, entry]) => ({ id, ...entry }))
    .sort((a, b) => {
      if (byFreq) {
        const diff = (freq[b.id] || 0) - (freq[a.id] || 0)
        if (diff !== 0)
          return diff
      }
      return (order.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.id) ?? Number.MAX_SAFE_INTEGER)
    })
})
const pickedCount = computed(() => pickedList.value.length)
const hasFrequency = computed(() => Object.keys(props.frequencies || {}).length > 0)
const manualSortHint = computed(() => `按${hasFrequency.value ? '本店常用' : '模板顺序'} · 可重复选用`)
const manualHeadLabel = computed(() => search.value.trim() ? '搜索结果' : '全部部位')

function switchMode(next: 'list' | 'image') {
  if (next === 'image' && props.images.length === 0)
    next = 'list'
  if (mode.value === next)
    return
  mode.value = next
  resetImageZoom()
  zoomed.value = false
  if (next === 'image') {
    photoCollapsed.value = false
    // 照片占 152px 时自动收起已选明细，避免小屏上磁贴只剩一条缝
    pickedCollapsed.value = true
  }
}

/** 手动侧：工单已有部位不重复展示（改数量回项目卡）。
 *  同一系统部位仍可被多条原文重复选用（数量合并）；按门店历史频次排序，
 *  点选不重排网格（原位变色 + 角标），避免连续选 10+ 个部位时位移误点 */
const filteredStandards = computed(() => {
  const q = search.value.trim().toLowerCase()
  const existing = new Set(props.selectedIds)
  const list = props.standards.filter((s) => {
    if (existing.has(s.categoryId))
      return false
    if (!q)
      return true
    const name = s.category?.name || ''
    return [name, s.alias || '', s.categoryId, s.categoryName || '']
      .some(v => v.toLowerCase().includes(q))
  })
  return hasFrequency.value
    ? [...list].sort((a, b) => frequencyOf(b.categoryId) - frequencyOf(a.categoryId))
    : list
})

/** 搜索词命中「已在工单中」的部位时给出明确提示 */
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

/** 该部位本次已在工作台里的数量（不含工单原有） */
function pickedQtyOf(categoryId: string) {
  return picked.value[categoryId]?.quantity || 0
}

/** 该部位本次已选中的新件数量（用于磁贴高亮） */
function pickedNewQtyOf(categoryId: string) {
  return picked.value[categoryId]?.newPartQuantity || 0
}

/** 本店该部位每个新件的加成幅数（0 表示不参与新件加成，不显示新件选择） */
function newPartAdditionOf(categoryId: string) {
  const s = props.standards.find(item => item.categoryId === categoryId)
  return Number(s?.newPartAddition) || 0
}

/** 单条已选的幅数：生效系数×数量 + 新件数×新件加成 */
function pickedPaintOf(entry: { id: string, quantity: number, newPartQuantity?: number }) {
  const s = props.standards.find(item => item.categoryId === entry.id)
  const std = s ? resolveStandardForCarModel(s, props.carModel) : undefined
  const coef = Number(std?.coefficient) || 0
  const add = Number(std?.newPartAddition) || 0
  return entry.quantity * coef + (entry.newPartQuantity || 0) * add
}

/** 幅数显示：最多 2 位小数并去掉尾零，与详情页自动幅数口径一致 */
function formatCount(v: number) {
  const n = Number(v)
  const safe = Number.isFinite(n) ? n : 0
  const text = safe.toFixed(2)
  return text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text
}

/** 本次已选合计幅数 */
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
  return s ? Number(resolveStandardForCarModel(s, props.carModel).coefficient) || 0 : 0
}

function pickedName(id: string) {
  const s = props.standards.find(item => item.categoryId === id)
  return s ? standardName(s) : id
}

function reset() {
  imageIndex.value = 0
  zoomed.value = false
  photoCollapsed.value = false
  pickedCollapsed.value = false
  resetImageZoom()
  search.value = ''
  picked.value = {}
}

let savedOverflow = ''
watch(show, (v) => {
  if (v) {
    savedOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    reset()
    mode.value = props.defaultMode === 'image' && props.images.length ? 'image' : 'list'
    // 照片模式进入即收起明细（与 switchMode 保持一致）
    pickedCollapsed.value = mode.value === 'image'
  }
  else {
    document.body.style.overflow = savedOverflow
    if (clickTimer) {
      clearTimeout(clickTimer)
      clickTimer = null
    }
  }
})

onBeforeUnmount(() => {
  document.body.style.overflow = savedOverflow
  if (clickTimer)
    clearTimeout(clickTimer)
})

function switchImage(delta: number) {
  if (props.images.length === 0)
    return
  const next = imageIndex.value + delta
  imageIndex.value = (next + props.images.length) % props.images.length
  // 放大态下翻页保持全屏看图；普通态保持上下分栏
  resetImageZoom()
}

/** 缩放边界：图片最多拖出容器半个身位，避免整张图被拖没 */
function clampOffset(x: number, y: number, s = imageScale.value) {
  const view = refViewEl.value
  if (!view)
    return { x, y }
  const maxX = ((s - 1) * view.clientWidth) / 2
  const maxY = ((s - 1) * view.clientHeight) / 2
  return {
    x: Math.max(-maxX, Math.min(maxX, x)),
    y: Math.max(-maxY, Math.min(maxY, y)),
  }
}

function resetImageZoom() {
  imageScale.value = MIN_SCALE
  offsetX.value = 0
  offsetY.value = 0
  dragging.value = false
  gesture = null
  gestureMoved = false
  if (clickTimer) {
    clearTimeout(clickTimer)
    clickTimer = null
  }
}

/** 以某个屏幕点为焦点缩放：变换 translate(t) scale(s) 以中心为原点，
 *  保持焦点内容不动需 t' = t - c * s0 * (s1/s0 - 1)。 */
function zoomTo(nextScale: number, clientX?: number, clientY?: number) {
  const view = refViewEl.value
  const target = Math.max(MIN_SCALE, Math.min(MAX_SCALE, nextScale))
  const oldScale = imageScale.value
  if (!view || clientX === undefined || clientY === undefined) {
    imageScale.value = target
    const p = clampOffset(offsetX.value, offsetY.value, target)
    offsetX.value = p.x
    offsetY.value = p.y
    if (target === MIN_SCALE) {
      offsetX.value = 0
      offsetY.value = 0
    }
    return
  }
  const rect = view.getBoundingClientRect()
  const cx = clientX - (rect.left + rect.width / 2)
  const cy = clientY - (rect.top + rect.height / 2)
  const ratio = target / oldScale
  const p = clampOffset(
    offsetX.value - cx * oldScale * (ratio - 1),
    offsetY.value - cy * oldScale * (ratio - 1),
    target,
  )
  imageScale.value = target
  offsetX.value = p.x
  offsetY.value = p.y
}

/** 单击切换容器高度、双击做真实缩放；230ms 内第二次点击取消单击，避免高度闪两下 */
function onViewClick(e: MouseEvent) {
  if (gestureMoved) {
    gestureMoved = false
    return
  }
  if (clickTimer) {
    clearTimeout(clickTimer)
    clickTimer = null
    zoomTo(imageScale.value > 1 ? MIN_SCALE : DOUBLE_TAP_SCALE, e.clientX, e.clientY)
    return
  }
  clickTimer = setTimeout(() => {
    clickTimer = null
    zoomed.value = !zoomed.value
  }, 230)
}

function touchCenter(touches: TouchList) {
  return {
    x: (touches[0].clientX + touches[1].clientX) / 2,
    y: (touches[0].clientY + touches[1].clientY) / 2,
    dist: Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY),
  }
}

function onTouchStart(e: TouchEvent) {
  if ((e.target as HTMLElement).closest('button'))
    return
  gestureMoved = false
  if (e.touches.length === 2) {
    const c = touchCenter(e.touches)
    gesture = {
      mode: 'pinch',
      startX: c.x,
      startY: c.y,
      startDist: c.dist || 1,
      startScale: imageScale.value,
      startOffsetX: offsetX.value,
      startOffsetY: offsetY.value,
    }
    dragging.value = true
  }
  else if (e.touches.length === 1 && imageScale.value > 1) {
    gesture = {
      mode: 'pan',
      startX: e.touches[0].clientX,
      startY: e.touches[0].clientY,
      startDist: 0,
      startScale: imageScale.value,
      startOffsetX: offsetX.value,
      startOffsetY: offsetY.value,
    }
    dragging.value = true
  }
}

function onTouchMove(e: TouchEvent) {
  if (!gesture)
    return
  gestureMoved = true
  e.preventDefault()
  if (gesture.mode === 'pinch' && e.touches.length >= 2) {
    const c = touchCenter(e.touches)
    const target = Math.max(MIN_SCALE, Math.min(MAX_SCALE, gesture.startScale * c.dist / gesture.startDist))
    const rect = refViewEl.value?.getBoundingClientRect()
    const cx = rect ? c.x - (rect.left + rect.width / 2) : 0
    const cy = rect ? c.y - (rect.top + rect.height / 2) : 0
    const ratio = target / gesture.startScale
    const p = clampOffset(
      gesture.startOffsetX - cx * gesture.startScale * (ratio - 1),
      gesture.startOffsetY - cy * gesture.startScale * (ratio - 1),
      target,
    )
    imageScale.value = target
    offsetX.value = p.x
    offsetY.value = p.y
  }
  else if (gesture.mode === 'pan' && e.touches.length === 1) {
    const p = clampOffset(
      gesture.startOffsetX + e.touches[0].clientX - gesture.startX,
      gesture.startOffsetY + e.touches[0].clientY - gesture.startY,
    )
    offsetX.value = p.x
    offsetY.value = p.y
  }
}

function onTouchEnd(e: TouchEvent) {
  dragging.value = false
  // 捏合后抬起一指，顺势转为单指平移，避免手指跳动
  if (gesture?.mode === 'pinch' && e.touches.length === 1 && imageScale.value > 1) {
    gesture = {
      mode: 'pan',
      startX: e.touches[0].clientX,
      startY: e.touches[0].clientY,
      startDist: 0,
      startScale: imageScale.value,
      startOffsetX: offsetX.value,
      startOffsetY: offsetY.value,
    }
    dragging.value = true
    return
  }
  if (e.touches.length === 0)
    gesture = null
}

function onWheel(e: WheelEvent) {
  e.preventDefault()
  zoomTo(imageScale.value * (e.deltaY < 0 ? 1.15 : 1 / 1.15), e.clientX, e.clientY)
}

function pickStandard(s: PaintStandard) {
  mergePick(s.categoryId, { quantity: 1 })
}

function removePicked(id: string) {
  delete picked.value[id]
}

/** 清空本次已选（不影响工单原有部位）；选错一批时不用逐个点 × */
function clearPicked() {
  if (pickedCount.value === 0)
    return
  confirmAction({
    title: '清空已选部位',
    message: `将移除本次已选的 ${pickedCount.value} 个部位，工单原有部位不受影响。`,
    danger: true,
    confirmButtonText: '清空',
  }).then(() => {
    picked.value = {}
  }).catch(() => {})
}

function setQuantity(id: string, value: string | number) {
  const entry = picked.value[id]
  if (!entry)
    return
  const next = Math.max(1, Number(value) || 1)
  entry.quantity = next
  // 新件数不能超过数量，数量调小时同步收敛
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

/** 统一入选：同一部位可重复点选，按数量合并而不是覆盖/消失 */
function mergePick(categoryId: string, entry: {
  quantity: number
  newPartQuantity?: number
}) {
  const prev = picked.value[categoryId]
  const entryNew = Math.max(0, Number(entry.newPartQuantity) || 0)
  if (prev) {
    const mergedQty = Math.min(99, prev.quantity + Math.max(1, entry.quantity))
    const mergedNew = Math.min(mergedQty, Math.max(prev.newPartQuantity || 0, entryNew))
    picked.value[categoryId] = {
      ...prev,
      quantity: mergedQty,
      newPartQuantity: mergedNew || undefined,
    }
    showNotify({ type: 'success', message: `已并入已选部位（数量 ${picked.value[categoryId].quantity}）` })
  }
  else {
    const qty = Math.max(1, Math.min(99, Math.round(Number(entry.quantity) || 1)))
    picked.value[categoryId] = {
      quantity: qty,
      newPartQuantity: Math.min(qty, entryNew) || undefined,
    }
  }
}

function onConfirm() {
  if (pickedCount.value === 0)
    return
  emit('confirm', pickedList.value.map(({ id, quantity, newPartQuantity }) => ({
    id,
    quantity,
    newPartQuantity: newPartQuantity || 0,
  })))
  show.value = false
}
</script>

<template>
  <Teleport to="body">
    <Transition name="part-picker-fade">
      <div v-if="show" class="part-picker" role="dialog" aria-modal="true" aria-label="添加部位" @click.self="show = false">
        <div class="part-picker-sheet" :class="{ 'is-zoomed': zoomed && images.length }">
          <template v-if="!(zoomed && images.length)">
            <div class="sheet-grab" />
            <div class="sheet-head">
              <h3>添加部位</h3>
              <span v-if="pickedCount" class="head-count">已选 {{ pickedCount }}</span>
              <span class="head-spacer" />
              <button type="button" class="head-close" aria-label="关闭" @click="show = false">
                <van-icon name="cross" size="18" />
              </button>
            </div>
            <div v-if="images.length" class="mode-seg" role="tablist" aria-label="选择方式">
              <button
                type="button"
                role="tab"
                :aria-selected="mode === 'list'"
                :class="{ on: mode === 'list' }"
                @click="switchMode('list')"
              >
                列表挑选
              </button>
              <button
                type="button"
                role="tab"
                :aria-selected="mode === 'image'"
                :class="{ on: mode === 'image' }"
                @click="switchMode('image')"
              >
                对照照片
              </button>
            </div>
          </template>

          <!-- 照片收起后的紧凑参照条（点一下恢复看图） -->
          <button
            v-if="images.length && mode === 'image' && photoCollapsed && !zoomed"
            type="button"
            class="ref-collapsed-bar"
            aria-label="展开对照照片"
            @click="photoCollapsed = false"
          >
            <van-icon name="photograph" size="15" />
            <span class="ref-collapsed-text">照片 {{ imageIndex + 1 }}/{{ images.length }} · 展开</span>
            <van-icon name="arrow-down" size="14" />
          </button>

          <!-- 图片区：仅「对照照片」模式且未收起时（或全屏放大时）展示；纯看图，不叠加 OCR 标签 -->
          <div v-if="images.length && ((mode === 'image' && !photoCollapsed) || zoomed)" class="ref-pane" :class="{ zoomed }">
            <div
              ref="refViewEl"
              class="ref-view"
              @click="onViewClick"
              @touchstart="onTouchStart"
              @touchmove="onTouchMove"
              @touchend="onTouchEnd"
              @touchcancel="onTouchEnd"
              @wheel="onWheel"
            >
              <div
                v-if="currentImage"
                class="ref-canvas"
                :class="{ dragging }"
                :style="{ transform: `translate(${offsetX}px, ${offsetY}px) scale(${imageScale})` }"
              >
                <div class="ref-stage">
                  <img
                    :src="currentImage.previewUrl"
                    :alt="`工单图片 ${imageIndex + 1}，共 ${images.length} 张，双击放大，双指缩放，拖动平移`"
                  >
                </div>
              </div>
              <div v-else class="ref-empty">
                暂无图片
              </div>
            </div>

            <!-- 图片浮层：翻页 / 复位 / 收起 / 放大返回（实色深底，无毛玻璃） -->
            <div class="ref-top" :class="{ 'is-zoomed': zoomed }">
              <button v-if="zoomed" type="button" class="ref-btn" aria-label="关闭" @click="show = false">
                <van-icon name="cross" size="16" />
              </button>
              <div class="ref-pill ref-pager">
                <button type="button" class="pager-btn" aria-label="上一张" @click="switchImage(-1)">
                  <van-icon name="arrow-left" size="14" />
                </button>
                <span class="ref-title">{{ images.length ? imageIndex + 1 : 0 }} / {{ images.length }}</span>
                <button type="button" class="pager-btn" aria-label="下一张" @click="switchImage(1)">
                  <van-icon name="arrow" size="14" />
                </button>
              </div>
              <span class="ref-top-spacer" />
              <button v-if="imageScale > 1" type="button" class="ref-btn reset-btn" @click="resetImageZoom">
                {{ Math.round(imageScale * 100) }}% 复位
              </button>
              <button
                v-if="!zoomed"
                type="button"
                class="ref-btn collapse-btn"
                aria-label="收起照片参照"
                @click="photoCollapsed = true; resetImageZoom()"
              >
                <van-icon name="arrow-up" size="13" />
                收起
              </button>
              <button type="button" class="ref-btn zoom-btn" @click="zoomed = !zoomed">
                <van-icon :name="zoomed ? 'arrow-down' : 'photograph'" size="14" />
                {{ zoomed ? '返回选择' : '放大看图' }}
              </button>
            </div>

            <div v-if="images.length > 1 && !zoomed" class="ref-film">
              <button
                v-for="(img, i) in images"
                :key="img.key"
                type="button"
                class="ref-thumb"
                :class="{ on: i === imageIndex }"
                :aria-label="`查看第 ${i + 1} 张图片`"
                @click="imageIndex = i; resetImageZoom()"
              >
                <img :src="img.previewUrl" alt="">
              </button>
            </div>
            <div v-if="zoomed" class="zoom-hint">
              双击放大 · 双指缩放 · 拖拽平移
            </div>
          </div>

          <!-- 部位选择面板：搜索与已选固定在上方不滚走，磁贴区独立滚动 -->
          <div v-show="!zoomed || !images.length" class="picker-panel">
            <div class="picker-top">
              <div class="search-wrap">
                <van-icon name="search" class="search-ico" size="16" />
                <input
                  v-model="search"
                  class="search-box"
                  type="search"
                  placeholder="搜索部位名 / 别名，如 前杠、机盖"
                  aria-label="搜索部位"
                >
                <button v-if="search" type="button" class="search-clear" aria-label="清空搜索" @click="search = ''">
                  <van-icon name="clear" size="16" />
                </button>
              </div>

              <!-- 搜索命中工单已有部位：提示回项目卡改数量（列表不重复展示） -->
              <div v-if="existingHitName && filteredStandards.length > 0" class="existing-tip">
                <van-icon name="info-o" size="13" />
                <span>「{{ existingHitName }}」已在工单中，改数量请回项目卡</span>
              </div>

              <!-- 已选部位：展开态限高（约 5–6 行）内部滚动，支持收起明细，避免选十几个部位挤占磁贴空间 -->
              <div v-if="pickedCount > 0" class="picked-dock">
                <div class="picked-bar">
                  <span class="picked-bar-label">本次已选</span>
                  <span class="picked-bar-count">{{ pickedCount }}</span>
                  <span v-if="pickedNewPartCount" class="picked-bar-new">新件 {{ pickedNewPartCount }}</span>
                  <span class="picked-bar-spacer" />
                  <button
                    v-if="pickedCount >= 3"
                    type="button"
                    class="picked-clear"
                    @click="clearPicked"
                  >
                    清空
                  </button>
                  <button
                    type="button"
                    class="picked-toggle"
                    :aria-expanded="!pickedCollapsed"
                    @click="pickedCollapsed = !pickedCollapsed"
                  >
                    {{ pickedCollapsed ? '展开明细' : '收起明细' }}
                    <van-icon :name="pickedCollapsed ? 'arrow-down' : 'arrow-up'" size="12" />
                  </button>
                </div>
                <div v-show="!pickedCollapsed" class="pick-list">
                  <div v-for="item in pickedList" :key="item.id" class="pick-row" :class="{ 'is-new': (item.newPartQuantity || 0) > 0 }">
                    <span class="pick-name">{{ pickedName(item.id) }}</span>
                    <van-stepper
                      :model-value="item.quantity"
                      min="1"
                      max="99"
                      input-width="26px"
                      button-size="28px"
                      @update:model-value="v => setQuantity(item.id, v)"
                    />
                    <template v-if="newPartAdditionOf(item.id) > 0">
                      <button
                        v-if="!(item.newPartQuantity > 0)"
                        type="button"
                        class="new-chip"
                        :aria-label="`设为新件，每件加 ${formatCount(newPartAdditionOf(item.id))} 幅`"
                        @click="setNewPartQuantity(item.id, 1)"
                      >
                        ＋新件<i>+{{ formatCount(newPartAdditionOf(item.id)) }}</i>
                      </button>
                      <span v-else class="pick-new">
                        <em>新件</em>
                        <van-stepper
                          :model-value="item.newPartQuantity"
                          min="0"
                          :max="item.quantity"
                          input-width="26px"
                          button-size="28px"
                          @update:model-value="v => setNewPartQuantity(item.id, v)"
                        />
                      </span>
                    </template>
                    <button class="picked-del" aria-label="移除" @click="removePicked(item.id)">
                      <van-icon name="cross" size="15" />
                    </button>
                  </div>
                </div>
              </div>
            </div>

            <div class="entry-body">
              <div class="list-head">
                <span>{{ manualHeadLabel }} · {{ filteredStandards.length }}</span>
                <span>{{ manualSortHint }}</span>
              </div>
              <div class="part-grid">
                <button
                  v-for="s in filteredStandards"
                  :key="s.categoryId"
                  type="button"
                  class="part-tile"
                  :class="{ 'picked': pickedQtyOf(s.categoryId) > 0, 'is-new': pickedNewQtyOf(s.categoryId) > 0 }"
                  :aria-pressed="pickedQtyOf(s.categoryId) > 0"
                  @click="pickStandard(s)"
                >
                  <span class="tile-top">
                    <span class="tile-name">{{ standardName(s) }}</span>
                    <span class="tile-flags">
                      <span v-if="pickedQtyOf(s.categoryId) > 0" class="tile-count">×{{ pickedQtyOf(s.categoryId) }}</span>
                    </span>
                  </span>
                  <span class="tile-meta">
                    <span class="tile-coef"><b>{{ formatCount(coefficientOf(s)) }}</b> 幅</span>
                    <span
                      v-if="newPartAdditionOf(s.categoryId) > 0"
                      class="tile-new"
                      :class="{ on: pickedNewQtyOf(s.categoryId) > 0 }"
                    >
                      {{ pickedNewQtyOf(s.categoryId) > 0 ? `新件 ${pickedNewQtyOf(s.categoryId)}` : `新件 +${formatCount(newPartAdditionOf(s.categoryId))}` }}
                    </span>
                  </span>
                </button>
              </div>
              <div v-if="filteredStandards.length === 0" class="empty-tip grid-empty">
                <template v-if="loading">
                  <van-loading size="16" />
                  <span>部位标准加载中，请稍候…</span>
                </template>
                <template v-else-if="existingHitName">
                  「{{ existingHitName }}」已在工单中，直接在项目卡里改数量即可
                </template>
                <template v-else-if="search.trim()">
                  <span>没有匹配的部位，换个关键词试试</span>
                  <button type="button" class="empty-clear" @click="search = ''">
                    清空搜索
                  </button>
                </template>
                <template v-else>
                  可添加的部位都已选过了，直接在项目卡里调整数量即可
                </template>
              </div>
            </div>

            <!-- 底栏：合计幅数 + 确定添加 -->
            <div class="picker-footer">
              <button class="foot-cancel" @click="show = false">
                取消
              </button>
              <div class="foot-sum">
                <span class="foot-sum-main">合计 <b>{{ totalPaintText }}</b> 幅</span>
                <span class="foot-sum-sub">
                  {{ pickedCount > 0 ? `已选 ${pickedCount} 项` : '未选择部位' }}<template v-if="pickedNewPartCount"> · <b class="foot-sum-new">新件 {{ pickedNewPartCount }} 件</b></template>
                </span>
              </div>
              <button class="foot-btn primary" :disabled="pickedCount === 0" @click="onConfirm">
                {{ pickedCount > 0 ? `确定添加 ${pickedCount} 项` : '确定添加' }}
              </button>
            </div>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style lang="less" scoped>
.part-picker {
  position: fixed;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  inset: 0;
  z-index: 210; /* 高于详情页 fixed action-bar 的 z-index:100 */
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  background: rgba(11, 21, 38, 0.44);
  overscroll-behavior: contain;
  font-family: var(--font-sans);
  -webkit-tap-highlight-color: transparent;

  * {
    box-sizing: border-box;
  }
}

.part-picker-sheet {
  display: flex;
  flex-direction: column;
  width: 100%;
  /* 先写 vh 兜底：iOS < 15.4 / 旧版安卓 WebView / 旧版微信内核不支持 dvh，会整条声明失效 */
  height: 93vh;
  height: 93dvh;
  max-height: 93vh;
  max-height: 93dvh;
  padding-bottom: env(safe-area-inset-bottom);
  border-radius: 24px 24px 0 0;
  background: var(--color-surface);
  overflow: hidden;

  &.is-zoomed {
    height: 100vh;
    height: 100dvh;
    max-height: 100vh;
    max-height: 100dvh;
    padding-bottom: 0;
    border-radius: 0;
    background: #0b1220;
  }
}

.sheet-grab {
  flex: none;
  width: 36px;
  height: 4px;
  margin: 6px auto 2px;
  border-radius: 2px;
  background: var(--color-border-strong);
}

.sheet-head {
  flex: none;
  display: flex;
  align-items: center;
  height: 46px;
  padding: 0 8px 0 14px;

  h3 {
    margin: 0;
    font-size: 17px;
    font-weight: 700;
    color: var(--text-primary);
  }

  .head-count {
    margin-left: 8px;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--signal-action-bg);
    color: var(--signal-action-press);
    font-size: 12px;
    font-weight: 600;
  }

  .head-spacer {
    flex: 1;
  }

  .head-close {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 44px;
    height: 44px;
    border: 0;
    border-radius: 12px;
    background: transparent;
    color: var(--text-secondary);

    &:active {
      background: var(--neutral-100);
    }
  }
}

.mode-seg {
  flex: none;
  display: flex;
  height: 40px;
  margin: 0 12px 8px;
  padding: 2px;
  border-radius: 11px;
  background: var(--neutral-100);

  button {
    flex: 1;
    border: 0;
    border-radius: 9px;
    background: transparent;
    color: var(--text-secondary);
    font-family: inherit;
    font-size: 13.5px;
    font-weight: 600;

    &.on {
      background: var(--color-surface);
      color: var(--signal-action);
      font-weight: 700;
      box-shadow: 0 1px 3px rgba(11, 21, 38, 0.08);
    }
  }
}

/* ============ 对照照片舞台 + 实色浮层工具条 ============ */
.ref-pane {
  position: relative;
  flex: 0 0 152px;
  height: 152px;
  min-height: 0;
  background: #0b1220;
  overflow: hidden;

  &.zoomed {
    flex: 1 1 0;
    height: auto;
  }
}

.ref-collapsed-bar {
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  width: calc(100% - 24px);
  min-height: 40px;
  margin: 0 12px 8px;
  padding: 0 12px;
  border: 1px dashed var(--color-border-strong);
  border-radius: 10px;
  background: var(--color-surface-alt);
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 12.5px;

  .van-icon {
    flex: none;
    color: var(--signal-action);
  }
}

.ref-collapsed-text {
  flex: 1;
  min-width: 0;
  text-align: left;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ref-view {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 6px 8px;
  overflow: hidden;
  touch-action: none; /* 交给手势处理，禁止浏览器把双指当页面缩放 */
  cursor: zoom-in;
}

.ref-canvas {
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  transform-origin: center center;
  transition: transform 0.18s ease;
  will-change: transform;

  &.dragging {
    transition: none; /* 跟手，不要回弹延迟 */
  }

  img {
    max-width: 100%;
    max-height: 100%;
    object-fit: contain;
    pointer-events: none; /* 防止原生拖拽抢走手势 */
    user-select: none;
    display: block;
  }
}

.ref-stage {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  /* 明确尺寸，img 的 max-height:100% 才有参照，否则多包一层后按原图尺寸溢出 */
  width: 100%;
  height: 100%;

  img {
    max-width: 100%;
    max-height: 100%;
    object-fit: contain;
  }
}

.ref-empty {
  font-size: 12.5px;
  color: rgba(255, 255, 255, 0.6);
}

.ref-top {
  position: absolute;
  top: 6px;
  left: 8px;
  right: 8px;
  z-index: 6;
  display: flex;
  align-items: center;
  gap: 4px;
  pointer-events: none;

  &.is-zoomed {
    top: calc(10px + env(safe-area-inset-top));
  }

  > * {
    pointer-events: auto;
  }
}

.ref-btn,
.ref-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  min-height: 30px;
  padding: 0 8px;
  border: 1px solid rgba(255, 255, 255, 0.18);
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.86);
  color: #fff;
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
}

.ref-btn {
  position: relative;
  min-width: 30px;

  /* 视觉 30px，热区约 40px（全屏放大时已恢复 40px 实体高度） */
  &::after {
    content: '';
    position: absolute;
    top: -5px;
    right: -2px;
    bottom: -5px;
    left: -2px;
    inset: -5px -2px;
  }
  &:active {
    background: rgba(15, 23, 42, 1);
  }
}

.ref-pager {
  padding: 0 2px;
  gap: 0;
}

.pager-btn {
  position: relative;
  width: 28px;
  height: 28px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  background: transparent;
  color: #fff;

  &::after {
    content: '';
    position: absolute;
    top: -4px;
    right: -2px;
    bottom: -4px;
    left: -2px;
    inset: -4px -2px;
  }
}

/* 全屏放大看图时恢复 40px 大触控按钮 */
.is-zoomed {
  .ref-btn,
  .ref-pill {
    min-height: 40px;
    padding: 0 12px;
    font-size: 12px;
  }

  .pager-btn {
    width: 38px;
    height: 38px;
  }
}

.ref-title {
  padding: 0 2px;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.ref-top-spacer {
  flex: 1 1 auto;
  min-width: 0;
}

.zoom-btn {
  padding: 0 10px;
}

.ref-film {
  position: absolute;
  left: 8px;
  right: 8px;
  bottom: 6px;
  z-index: 5;
  display: flex;
  gap: 5px;
  overflow-x: auto;
  scrollbar-width: none;

  &::-webkit-scrollbar {
    display: none;
  }
}

.ref-thumb {
  flex: 0 0 auto;
  width: 38px;
  height: 30px;
  padding: 0;
  border: 2px solid rgba(255, 255, 255, 0.35);
  border-radius: 6px;
  overflow: hidden;
  background: rgba(15, 23, 42, 0.5);

  img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  &.on {
    border-color: #fff;
    box-shadow: 0 0 0 2px var(--signal-action);
  }
}

.zoom-hint {
  position: absolute;
  left: 50%;
  bottom: calc(12px + env(safe-area-inset-bottom));
  transform: translateX(-50%);
  z-index: 5;
  padding: 4px 10px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.62);
  color: rgba(255, 255, 255, 0.86);
  font-size: 11.5px;
  white-space: nowrap;
  pointer-events: none;
}

/* ============ 下栏：圆角底部抽屉 ============ */
.picker-panel {
  position: relative;
  z-index: 8;
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--color-surface);
  overflow: hidden;
}

.picker-top {
  flex: none;
  padding: 8px 12px 0;
  background: var(--color-surface);
  border-bottom: 1px solid var(--color-border);
}

.entry-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 8px 12px 12px;
  -webkit-overflow-scrolling: touch;
}

.empty-tip {
  font-size: 12.5px;
  color: var(--text-tertiary);
  padding: 12px 0;
  display: block;
  text-align: center;
}

.empty-clear {
  display: inline-flex;
  align-items: center;
  height: 32px;
  margin-left: 8px;
  padding: 0 10px;
  border: 1px solid var(--signal-action-border);
  border-radius: 8px;
  background: var(--signal-action-bg);
  color: var(--signal-action-press);
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;

  &:active {
    background: var(--signal-action-border);
  }
}

/* ---- 手动选择 ---- */
.search-wrap {
  position: relative;
  margin-bottom: 8px;
}

.search-ico {
  position: absolute;
  left: 11px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--text-tertiary);
  pointer-events: none;
}

.search-box {
  width: 100%;
  height: 38px;
  padding: 0 36px;
  border: 1px solid var(--color-border);
  border-radius: 10px;
  background: var(--color-surface-alt);
  color: var(--text-primary);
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

.search-clear {
  position: absolute;
  right: 4px;
  top: 50%;
  transform: translateY(-50%);
  width: 36px;
  height: 36px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  background: transparent;
  color: var(--text-tertiary);
}

/* ---- 手动选择：搜索命中已有部位提示 ---- */
.existing-tip {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-bottom: 8px;
  padding: 6px 10px;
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

/* ---- 手动选择：已选汇总条 + 限高独立滚动的已选行 ---- */
.picked-dock {
  margin-bottom: 8px;
}

.picked-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 30px;
}

.picked-bar-label {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--text-primary);
}

.picked-bar-count {
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--signal-action-bg);
  color: var(--signal-action-press);
  font-size: 11.5px;
  font-weight: 700;
  line-height: 1.4;
}

.picked-bar-new {
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--signal-pending);
  color: var(--text-invert);
  font-size: 11px;
  font-weight: 700;
  line-height: 1.4;
}

.picked-bar-spacer {
  flex: 1;
  min-width: 4px;
}

.picked-clear {
  position: relative;
  flex: none;
  display: inline-flex;
  align-items: center;
  height: 30px;
  padding: 0 8px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;

  /* 热区扩到 40px 高，不占布局 */
  &::after {
    content: '';
    position: absolute;
    top: -5px;
    right: -2px;
    bottom: -5px;
    left: -2px;
    inset: -5px -2px;
  }
  &:active {
    background: var(--neutral-100);
  }
}

.picked-toggle {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 30px;
  padding: 0 4px 0 8px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--signal-action);
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;

  &::after {
    content: '';
    position: absolute;
    top: -5px;
    right: -2px;
    bottom: -5px;
    left: -2px;
    inset: -5px -2px;
  }
  &:active {
    background: var(--signal-action-bg);
  }
}

/* 展开态约 5–6 行（30dvh，上限 240px），收起态整个列表隐藏只留汇总条 */
.pick-list {
  max-height: min(30vh, 240px);
  max-height: min(30dvh, 240px);
  margin-bottom: 0;
  border: 1px solid var(--color-border);
  border-radius: 12px;
  background: var(--color-surface);
  overflow-y: auto;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
}

.pick-row {
  display: flex;
  align-items: center;
  gap: 4px;
  min-height: 42px;
  padding: 0 2px 0 9px;

  & + .pick-row {
    border-top: 1px solid var(--color-border);
  }
  &.is-new {
    background: var(--signal-pending-bg);
    box-shadow: inset 4px 0 0 var(--signal-pending);
  }
}

.pick-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
}

/* 新件未勾选：醒目的橙色虚线胶囊，点一下即设为新件 */
.new-chip {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  min-height: 28px;
  padding: 0 7px;
  border: 1px dashed var(--signal-pending);
  border-radius: 8px;
  background: var(--signal-pending-bg);
  color: var(--signal-pending-text);
  font-family: inherit;
  font-size: 11px;
  font-weight: 700;
  white-space: nowrap;

  i {
    margin-left: 1px;
    font-size: 10.5px;
    font-style: normal;
    font-weight: 600;
  }
  &:active {
    background: color-mix(in srgb, var(--signal-pending) 18%, var(--signal-pending-bg));
  }
}

/* 新件已勾选：实心橙色「新件」标 + 件数步进器 */
.pick-new {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 2px;

  em {
    display: inline-flex;
    align-items: center;
    height: 22px;
    padding: 0 6px;
    border-radius: 7px;
    background: var(--signal-pending);
    color: var(--text-invert);
    font-size: 11.5px;
    font-style: normal;
    font-weight: 700;
    line-height: 1;
    letter-spacing: 0.02em;
    white-space: nowrap;
  }
}

.picked-del {
  position: relative;
  flex: 0 0 auto;
  width: 30px;
  height: 30px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--text-tertiary);

  /* 热区约 40px，避免选 10+ 时点 × 落空；左侧少扩一点，别抢步进器的 + */
  &::after {
    content: '';
    position: absolute;
    top: -5px;
    right: -5px;
    bottom: -5px;
    left: -3px;
  }
  &:active {
    background: var(--neutral-100);
    color: var(--signal-danger);
  }
}

.list-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin: 0 2px 8px;
  font-size: 12px;
  color: var(--text-tertiary);

  span:first-child {
    flex: 0 0 auto;
    font-weight: 600;
    color: var(--text-secondary);
  }
  span:last-child {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}

.part-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 7px;
}

.part-tile {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  justify-content: center;
  gap: 4px;
  min-height: 54px;
  padding: 6px 10px;
  text-align: left;
  border: 1px solid var(--color-border);
  border-radius: 12px;
  background: var(--color-surface);
  transition:
    background 0.15s ease,
    border-color 0.15s ease;

  &:active {
    background: var(--neutral-100);
  }
  &.picked {
    border-color: var(--signal-action-border);
    background: var(--signal-action-bg);

    .tile-name {
      color: var(--signal-action-press);
    }
    .tile-coef {
      color: var(--signal-action-press);
    }
  }
  /* 已选且含新件：整块磁贴切成橙色高亮，和普通已选一眼区分 */
  &.is-new {
    border-color: var(--signal-pending);
    background: var(--signal-pending-bg);

    .tile-name,
    .tile-coef {
      color: var(--signal-pending-text);
    }
    .tile-count {
      background: var(--signal-pending);
    }
  }
}

.tile-flags {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.tile-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  width: 100%;
}

.tile-name {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.tile-count {
  flex: 0 0 auto;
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

.tile-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 5px;
  width: 100%;
}

.tile-coef {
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

.tile-new {
  flex: 0 0 auto;
  padding: 1px 5px;
  border: 1px solid var(--signal-pending-border);
  border-radius: 5px;
  background: var(--signal-pending-bg);
  color: var(--signal-pending-text);
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1.4;
  white-space: nowrap;

  /* 已设新件：meta 行换成实心橙标「新件 N」，右上只留 ×N，长名不再被双角标挤截断 */
  &.on {
    border-color: var(--signal-pending);
    background: var(--signal-pending);
    color: var(--text-invert);
    font-weight: 700;
  }
}

.grid-empty {
  grid-column: 1 / -1;
}

/* ---- 底栏：合计幅数 + 确定添加 ---- */
.picker-footer {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px 10px;
  border-top: 1px solid var(--color-border);
  background: var(--color-surface);
}

.foot-cancel {
  flex: 0 0 auto;
  min-height: 44px;
  padding: 0 6px;
  border: 0;
  background: transparent;
  color: var(--text-secondary);
  font-size: 14px;

  &:active {
    background: var(--neutral-100);
    border-radius: 10px;
  }
}

.foot-sum {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding-left: 4px;
}

.foot-sum-main {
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

.foot-sum-sub {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  color: var(--text-tertiary);
}

.foot-sum-new {
  display: inline-block;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--signal-pending);
  color: var(--text-invert);
  font-size: 11px;
  font-weight: 700;
  line-height: 1.5;
  white-space: nowrap;
}

.foot-btn {
  flex: 0 0 auto;
  min-width: 108px;
  min-height: 44px;
  padding: 0 14px;
  border-radius: 12px;
  font-size: 14px;
  font-weight: 500;
  white-space: nowrap;

  &.primary {
    border: 1px solid var(--signal-action);
    background: var(--signal-action);
    color: var(--text-invert);
    font-size: 15px;
    font-weight: 600;

    &:active {
      background: var(--signal-action-press);
    }
  }
  &:disabled {
    opacity: 0.45;
  }
}

/* ---- 过渡 ---- */
.part-picker-fade-enter-active,
.part-picker-fade-leave-active {
  transition: opacity 0.18s ease;
}
.part-picker-fade-enter-from,
.part-picker-fade-leave-to {
  opacity: 0;
}
</style>
