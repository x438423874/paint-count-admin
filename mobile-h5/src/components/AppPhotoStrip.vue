<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue'

/**
 * 清漆 · 照片展示与看图核对组件（4.6）
 * - 默认（编辑态）：横向缩略图胶片条，末尾「＋ 添加」，支持删除角标
 * - hero 模式（工单详情查看态）：大图主视图 + 缩略图切换，左右滑主图切张，点大图进全屏查看器
 * - 全屏查看器：双指捏合缩放（最高 5×）、双击放大/还原、单指拖动平移、1× 时左右滑切张、底部胶片条跳张
 * - 高清渐进加载：先铺缩略图秒开，后台加载高清图完成后淡入替换，失败可重试
 * - 传入 parts 时底部显示「核对部位」栏：横向标签快速核对 / 展开完整清单，勾选仅本次临时辅助，不改工单数据
 */
export interface StripImage {
  key: string
  url: string
  thumbUrl?: string
  caption?: string
}

export interface CheckPart {
  key: string
  name: string
  quantity?: number
  newPartQuantity?: number
  specialPaintText?: string
  paintCount?: string | number
}

const props = withDefaults(defineProps<{
  images: StripImage[]
  /** 可编辑时末尾显示「＋ 添加」 */
  editable?: boolean
  /** 选中/高亮缩略图下标（默认首张） */
  activeIndex?: number
  addLabel?: string
  /** 是否启用内置全屏查看器 */
  viewer?: boolean
  /** 可编辑时每张缩略图右上角显示删除按钮（编辑工单用） */
  removable?: boolean
  /** 紧凑尺寸（56px 缩略图），编辑工单等需要给下方内容让位的场景使用 */
  compact?: boolean
  /** 大图预览模式：查看态直接展示清晰主图，缩略图用于切换主图 */
  hero?: boolean
  /** 核对部位清单：传入后在全屏查看器底部提供部位核对工具 */
  parts?: CheckPart[]
}>(), {
  editable: false,
  activeIndex: 0,
  addLabel: '添加',
  viewer: true,
  removable: false,
  compact: false,
  hero: false,
  parts: () => [],
})

const emit = defineEmits<{
  (e: 'preview', index: number, image: StripImage): void
  (e: 'add'): void
  (e: 'remove', index: number): void
}>()

// ===== 缩略图条 / 主图状态 =====
const heroIndex = ref(0)

const active = computed(() => {
  if (props.hero)
    return Math.min(Math.max(heroIndex.value, 0), Math.max(props.images.length - 1, 0))
  if (props.activeIndex >= 0 && props.activeIndex < props.images.length)
    return props.activeIndex
  return 0
})

const heroImage = computed(() => props.images[active.value] || null)

watch(() => props.images.length, (len) => {
  if (heroIndex.value >= len)
    heroIndex.value = Math.max(0, len - 1)
})

watch(() => props.activeIndex, (idx) => {
  if (props.hero && idx >= 0 && idx < props.images.length)
    heroIndex.value = idx
})

let heroTouchStart: { x: number, y: number } | null = null

function onHeroTouchStart(e: TouchEvent) {
  if (e.touches.length !== 1) {
    heroTouchStart = null
    return
  }
  heroTouchStart = { x: e.touches[0].clientX, y: e.touches[0].clientY }
}

function onHeroTouchEnd(e: TouchEvent) {
  if (!heroTouchStart || props.images.length <= 1)
    return
  const t = e.changedTouches[0]
  if (!t)
    return
  const dx = t.clientX - heroTouchStart.x
  const dy = t.clientY - heroTouchStart.y
  heroTouchStart = null
  if (Math.abs(dx) > 44 && Math.abs(dx) > Math.abs(dy) * 1.4)
    heroIndex.value = (heroIndex.value + (dx < 0 ? 1 : -1) + props.images.length) % props.images.length
}

function onThumbClick(i: number) {
  if (props.hero) {
    heroIndex.value = i
    return
  }
  openViewer(i)
}

function openHeroFull() {
  openViewer(active.value)
}

// ===== 全屏查看器状态 =====
const viewerOpen = ref(false)
const viewerIndex = ref(0)
const hdReady = ref(false)
const hdError = ref(false)
const hdReloadKey = ref(0)

const imageScale = ref(1)
const offsetX = ref(0)
const offsetY = ref(0)
const swipeX = ref(0)
const dragging = ref(false)

const partsExpanded = ref(false)
const partsBarVisible = ref(true)
/** 本次查看临时核对勾选（仅内存状态，关闭查看器即清空） */
const checkedKeys = reactive(new Set<string>())

const MIN_SCALE = 1
const MAX_SCALE = 5
const DOUBLE_TAP_SCALE = 2.6

const stageEl = ref<HTMLElement | null>(null)
const sizeImgEl = ref<HTMLImageElement | null>(null)
const filmEl = ref<HTMLElement | null>(null)

const current = computed(() => props.images[viewerIndex.value] || null)

const scaleLabel = computed(() => `${Math.round(imageScale.value * 100) / 100}×`)

const checkedCount = computed(() => checkedKeys.size)

const zoomTransform = computed(() =>
  `translate(${offsetX.value + swipeX.value}px, ${offsetY.value}px) scale(${imageScale.value})`,
)

function openViewer(index: number, options?: { expandParts?: boolean }) {
  const len = props.images.length
  if (!len)
    return
  const safeIndex = Math.min(Math.max(index || 0, 0), len - 1)
  emit('preview', safeIndex, props.images[safeIndex])
  if (!props.viewer)
    return
  viewerIndex.value = safeIndex
  resetImageZoom()
  checkedKeys.clear()
  partsExpanded.value = Boolean(options?.expandParts)
  partsBarVisible.value = true
  hdReady.value = false
  hdError.value = false
  viewerOpen.value = true
}

function closeViewer() {
  viewerOpen.value = false
}

function step(delta: number) {
  const len = props.images.length
  if (!len)
    return
  viewerIndex.value = (viewerIndex.value + delta + len) % len
}

function goToImage(index: number) {
  if (index < 0 || index >= props.images.length)
    return
  viewerIndex.value = index
}

function togglePart(key: string) {
  if (checkedKeys.has(key))
    checkedKeys.delete(key)
  else
    checkedKeys.add(key)
}

function checkAllParts() {
  props.parts.forEach(p => checkedKeys.add(p.key))
}

function resetParts() {
  checkedKeys.clear()
}

let savedBodyOverflow = ''
let stageBound = false

watch(viewerOpen, async (open) => {
  if (open) {
    savedBodyOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    document.body.classList.add('cc-viewer-open')
    window.addEventListener('keydown', onKeyDown)
    await nextTick()
    bindStage()
    scrollFilmIntoView()
  }
  else {
    document.body.style.overflow = savedBodyOverflow
    document.body.classList.remove('cc-viewer-open')
    window.removeEventListener('keydown', onKeyDown)
    unbindStage()
    resetImageZoom()
    clearTapTimers()
  }
})

watch(() => current.value?.key, () => {
  if (!viewerOpen.value)
    return
  hdReady.value = false
  hdError.value = false
  resetImageZoom()
  nextTick(scrollFilmIntoView)
})

watch(hdReady, (ready) => {
  if (ready)
    preloadNeighbors()
})

let preloadTimer: ReturnType<typeof setTimeout> | null = null

function preloadNeighbors() {
  if (preloadTimer)
    clearTimeout(preloadTimer)
  preloadTimer = setTimeout(() => {
    const len = props.images.length
    if (len <= 1)
      return
    for (const d of [-1, 1]) {
      const url = props.images[(viewerIndex.value + d + len) % len]?.url
      if (url) {
        const img = new Image()
        img.src = url
      }
    }
  }, 350)
}

function onHdLoad() {
  hdReady.value = true
}

function onHdError() {
  hdError.value = true
}

function retryHd() {
  hdError.value = false
  hdReloadKey.value += 1
}

function scrollFilmIntoView() {
  const el = filmEl.value
  if (!el)
    return
  const activeEl = el.querySelector('.vf-item.is-on') as HTMLElement | null
  activeEl?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' })
}

function onKeyDown(e: KeyboardEvent) {
  if (!viewerOpen.value)
    return
  if (e.key === 'Escape') {
    e.preventDefault()
    closeViewer()
  }
  else if (e.key === 'ArrowLeft') {
    e.preventDefault()
    step(-1)
  }
  else if (e.key === 'ArrowRight') {
    e.preventDefault()
    step(1)
  }
  else if (e.key === '+' || e.key === '=') {
    e.preventDefault()
    dragging.value = false
    zoomTo(imageScale.value * 1.3)
  }
  else if (e.key === '-') {
    e.preventDefault()
    dragging.value = false
    zoomTo(imageScale.value / 1.3)
  }
}

// ===== 缩放与平移手势 =====
type StageGesture
  = | { mode: 'pinch', lastDist: number, lastCx: number, lastCy: number }
    | { mode: 'pan', startX: number, startY: number, startOffsetX: number, startOffsetY: number }
    | { mode: 'swipe', startX: number, startY: number, lastX: number, lastY: number, horizontal: boolean | null }

let gesture: StageGesture | null = null
let pinchingInSeq = false
let seqStartTime = 0
let seqMaxMove = 0
let seqStartX = 0
let seqStartY = 0
let lastTapTime = 0
let lastTapX = 0
let lastTapY = 0
let singleTapTimer: ReturnType<typeof setTimeout> | null = null

function clearTapTimers() {
  if (singleTapTimer) {
    clearTimeout(singleTapTimer)
    singleTapTimer = null
  }
  lastTapTime = 0
}

function touchCenter(touches: TouchList) {
  return {
    x: (touches[0].clientX + touches[1].clientX) / 2,
    y: (touches[0].clientY + touches[1].clientY) / 2,
    dist: Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY),
  }
}

/** 以视图中心为参考的触点相对坐标 */
function relativePoint(clientX: number, clientY: number) {
  const view = stageEl.value
  if (!view)
    return { x: 0, y: 0 }
  const rect = view.getBoundingClientRect()
  return {
    x: clientX - (rect.left + rect.width / 2),
    y: clientY - (rect.top + rect.height / 2),
  }
}

function maxOffsets(scale: number) {
  const view = stageEl.value
  if (!view)
    return { maxX: 0, maxY: 0 }
  const imgW = sizeImgEl.value?.offsetWidth || view.clientWidth
  const imgH = sizeImgEl.value?.offsetHeight || view.clientHeight
  // 允许额外 56px 越界余量，方便查看贴近照片边缘的小字，松手后小幅回正由下次交互收敛
  const maxX = Math.max(0, (imgW * scale - view.clientWidth) / 2) + 56
  const maxY = Math.max(0, (imgH * scale - view.clientHeight) / 2) + 56
  return { maxX, maxY }
}

function clampOffsets(x: number, y: number, scale = imageScale.value) {
  if (scale <= MIN_SCALE + 0.001)
    return { x: 0, y: 0 }
  const { maxX, maxY } = maxOffsets(scale)
  return {
    x: Math.max(-maxX, Math.min(maxX, x)),
    y: Math.max(-maxY, Math.min(maxY, y)),
  }
}

function resetImageZoom() {
  imageScale.value = MIN_SCALE
  offsetX.value = 0
  offsetY.value = 0
  swipeX.value = 0
  dragging.value = false
  gesture = null
}

/** 焦点缩放精确公式：t1 = t0*r + f*(1-r)，其中 f 为相对舞台中心的焦点坐标 */
function applyFocalZoom(nextScale: number, clientX?: number, clientY?: number) {
  const s0 = imageScale.value
  const s1 = Math.max(MIN_SCALE, Math.min(MAX_SCALE, nextScale))
  const f = (clientX !== undefined && clientY !== undefined)
    ? relativePoint(clientX, clientY)
    : { x: 0, y: 0 }
  if (s1 <= MIN_SCALE) {
    resetImageZoom()
    return
  }
  const r = s1 / s0
  const p = clampOffsets(
    offsetX.value * r + f.x * (1 - r),
    offsetY.value * r + f.y * (1 - r),
    s1,
  )
  imageScale.value = s1
  offsetX.value = p.x
  offsetY.value = p.y
}

function zoomTo(nextScale: number, clientX?: number, clientY?: number) {
  dragging.value = false
  applyFocalZoom(nextScale, clientX, clientY)
}

function onDoubleTap(clientX: number, clientY: number) {
  dragging.value = false
  if (imageScale.value > 1.05)
    resetImageZoom()
  else
    applyFocalZoom(DOUBLE_TAP_SCALE, clientX, clientY)
}

function onStageTouchStart(e: TouchEvent) {
  if ((e.target as HTMLElement | null)?.closest('button'))
    return
  if (e.touches.length === 2) {
    e.preventDefault()
    clearTapTimers()
    pinchingInSeq = true
    seqMaxMove = 999
    const c = touchCenter(e.touches)
    const rel = relativePoint(c.x, c.y)
    gesture = { mode: 'pinch', lastDist: c.dist || 1, lastCx: rel.x, lastCy: rel.y }
    dragging.value = true
    swipeX.value = 0
    return
  }
  if (e.touches.length === 1) {
    const t = e.touches[0]
    seqStartTime = Date.now()
    seqMaxMove = 0
    seqStartX = t.clientX
    seqStartY = t.clientY
    if (imageScale.value > MIN_SCALE + 0.001) {
      dragging.value = true
      gesture = {
        mode: 'pan',
        startX: t.clientX,
        startY: t.clientY,
        startOffsetX: offsetX.value,
        startOffsetY: offsetY.value,
      }
    }
    else {
      dragging.value = false
      gesture = { mode: 'swipe', startX: t.clientX, startY: t.clientY, lastX: t.clientX, lastY: t.clientY, horizontal: null }
    }
  }
}

function onStageTouchMove(e: TouchEvent) {
  if (!gesture)
    return
  e.preventDefault()
  const t0 = e.touches[0]
  if (t0) {
    seqMaxMove = Math.max(seqMaxMove, Math.hypot(t0.clientX - seqStartX, t0.clientY - seqStartY))
  }

  if (gesture.mode === 'pinch' && e.touches.length >= 2) {
    const c = touchCenter(e.touches)
    const rel = relativePoint(c.x, c.y)
    const s0 = imageScale.value
    const rawScale = s0 * (c.dist / (gesture.lastDist || 1))
    const s1 = Math.max(MIN_SCALE, Math.min(MAX_SCALE, rawScale))
    // 先随双指中心平移，再以新中心为焦点缩放，手指下的内容保持稳定不飘移
    const panX = offsetX.value + (rel.x - gesture.lastCx)
    const panY = offsetY.value + (rel.y - gesture.lastCy)
    const r = s1 / s0
    const p = clampOffsets(
      panX * r + rel.x * (1 - r),
      panY * r + rel.y * (1 - r),
      s1,
    )
    imageScale.value = s1
    offsetX.value = s1 <= MIN_SCALE ? 0 : p.x
    offsetY.value = s1 <= MIN_SCALE ? 0 : p.y
    gesture.lastDist = c.dist || 1
    gesture.lastCx = rel.x
    gesture.lastCy = rel.y
  }
  else if (gesture.mode === 'pan' && e.touches.length === 1) {
    const t = e.touches[0]
    const p = clampOffsets(
      gesture.startOffsetX + t.clientX - gesture.startX,
      gesture.startOffsetY + t.clientY - gesture.startY,
    )
    offsetX.value = p.x
    offsetY.value = p.y
  }
  else if (gesture.mode === 'swipe' && e.touches.length === 1) {
    const t = e.touches[0]
    const dx = t.clientX - gesture.startX
    const dy = t.clientY - gesture.startY
    if (gesture.horizontal === null && (Math.abs(dx) > 8 || Math.abs(dy) > 8))
      gesture.horizontal = Math.abs(dx) > Math.abs(dy) * 1.15
    if (gesture.horizontal) {
      dragging.value = true
      const damp = props.images.length > 1 ? 0.85 : 0.25
      swipeX.value = dx * damp
    }
    gesture.lastX = t.clientX
    gesture.lastY = t.clientY
  }
}

function onStageTouchEnd(e: TouchEvent) {
  if ((e.target as HTMLElement | null)?.closest('button')) {
    if (e.touches.length === 0)
      gesture = null
    return
  }
  if (e.touches.length > 0) {
    // 捏合后抬起一指：平滑切换为单指平移，避免画面跳动
    if (gesture?.mode === 'pinch' && imageScale.value > MIN_SCALE + 0.001) {
      const t = e.touches[0]
      gesture = {
        mode: 'pan',
        startX: t.clientX,
        startY: t.clientY,
        startOffsetX: offsetX.value,
        startOffsetY: offsetY.value,
      }
      dragging.value = true
    }
    return
  }

  const wasSwipe = gesture?.mode === 'swipe' ? gesture : null
  gesture = null
  dragging.value = false

  if (wasSwipe && Math.abs(swipeX.value) > 64 && props.images.length > 1) {
    step(swipeX.value < 0 ? 1 : -1)
  }
  swipeX.value = 0

  // 收敛缩放到最小倍率时的残余位移
  if (imageScale.value <= MIN_SCALE + 0.05 && offsetX.value !== 0) {
    offsetX.value = 0
    offsetY.value = 0
  }

  if (pinchingInSeq || seqMaxMove >= 10 || Date.now() - seqStartTime > 300) {
    if (e.touches.length === 0)
      pinchingInSeq = false
    return
  }

  const t = e.changedTouches[0]
  const cx = t ? t.clientX : seqStartX
  const cy = t ? t.clientY : seqStartY
  const now = Date.now()
  e.preventDefault()

  if (lastTapTime && now - lastTapTime < 280 && Math.hypot(cx - lastTapX, cy - lastTapY) < 44) {
    clearTapTimers()
    onDoubleTap(cx, cy)
  }
  else {
    lastTapTime = now
    lastTapX = cx
    lastTapY = cy
    singleTapTimer = setTimeout(() => {
      singleTapTimer = null
      // 单击图片切换底部核对栏/胶片条显隐，方便腾出全屏看细节
      partsBarVisible.value = !partsBarVisible.value
    }, 270)
  }
}

function onStageWheel(e: WheelEvent) {
  e.preventDefault()
  const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15
  applyFocalZoom(imageScale.value * factor, e.clientX, e.clientY)
}

function onStageDblClick(e: MouseEvent) {
  e.preventDefault()
  e.stopPropagation()
  onDoubleTap(e.clientX, e.clientY)
}

function bindStage() {
  if (stageBound || !stageEl.value)
    return
  const el = stageEl.value
  el.addEventListener('touchstart', onStageTouchStart, { passive: false })
  el.addEventListener('touchmove', onStageTouchMove, { passive: false })
  el.addEventListener('touchend', onStageTouchEnd, { passive: false })
  el.addEventListener('touchcancel', onStageTouchEnd, { passive: false })
  el.addEventListener('wheel', onStageWheel, { passive: false })
  el.addEventListener('dblclick', onStageDblClick)
  stageBound = true
}

function unbindStage() {
  if (!stageBound || !stageEl.value)
    return
  const el = stageEl.value
  el.removeEventListener('touchstart', onStageTouchStart)
  el.removeEventListener('touchmove', onStageTouchMove)
  el.removeEventListener('touchend', onStageTouchEnd)
  el.removeEventListener('touchcancel', onStageTouchEnd)
  el.removeEventListener('wheel', onStageWheel)
  el.removeEventListener('dblclick', onStageDblClick)
  stageBound = false
}

defineExpose({ openViewer })

onBeforeUnmount(() => {
  document.body.style.overflow = savedBodyOverflow || document.body.style.overflow
  document.body.classList.remove('cc-viewer-open')
  window.removeEventListener('keydown', onKeyDown)
  unbindStage()
  clearTapTimers()
  if (preloadTimer)
    clearTimeout(preloadTimer)
})
</script>

<template>
  <div class="photo-strip-wrap">
    <!-- 查看态/编辑态大图预览模式：主图 + 缩略图切换（编辑态可增删） -->
    <template v-if="hero">
      <div v-if="heroImage" class="hero-card">
        <div
          class="hero-stage"
          role="button"
          tabindex="0"
          :aria-label="`查看第 ${active + 1} 张大图`"
          @click="openHeroFull"
          @keydown.enter="openHeroFull"
          @touchstart.passive="onHeroTouchStart"
          @touchend.passive="onHeroTouchEnd"
        >
          <img :key="heroImage.key" :src="heroImage.url" :alt="heroImage.caption || `图 ${active + 1}`" class="hero-img">
        </div>
        <span
          v-if="removable"
          class="hero-del"
          role="button"
          tabindex="0"
          :aria-label="`删除第 ${active + 1} 张图片`"
          @click.stop="emit('remove', active)"
          @keydown.enter.stop="emit('remove', active)"
        >
          <van-icon name="cross" size="12" />
          移除
        </span>
        <span v-if="removable" class="hero-idx">图 {{ active + 1 }} / {{ images.length }}</span>
      </div>
      <button
        v-else-if="editable"
        type="button"
        class="hero-empty-add"
        @click="emit('add')"
      >
        <van-icon name="photo-o" size="28" />
        <b>添加工单照片</b>
        <small>支持多选，保存时上传</small>
      </button>
      <div class="photo-strip hero-film">
        <button
          v-for="(img, i) in images"
          :key="img.key"
          type="button"
          class="thumb"
          :class="{ active: i === active }"
          :aria-label="`切换到第 ${i + 1} 张图片`"
          @click="onThumbClick(i)"
        >
          <img :src="img.thumbUrl || img.url" :alt="img.caption || `图 ${i + 1}`" loading="lazy">
          <span class="idx">图 {{ i + 1 }}</span>
          <span
            v-if="removable"
            class="thumb-del"
            role="button"
            tabindex="0"
            :aria-label="`删除第 ${i + 1} 张图片`"
            @click.stop="emit('remove', i)"
            @keydown.enter.stop="emit('remove', i)"
          >
            <van-icon name="cross" size="11" />
          </span>
        </button>
        <button
          v-if="editable"
          type="button"
          class="thumb-add"
          :aria-label="addLabel"
          @click="emit('add')"
        >
          <van-icon name="plus" size="20" />
          <span>{{ addLabel }}</span>
        </button>
      </div>
    </template>

    <!-- 编辑态/默认横向缩略图胶片条 -->
    <div v-else class="photo-strip" :class="{ 'is-compact': compact }">
      <button
        v-for="(img, i) in images"
        :key="img.key"
        type="button"
        class="thumb"
        :class="{ active: i === active }"
        :aria-label="`查看第 ${i + 1} 张图片`"
        @click="onThumbClick(i)"
      >
        <img :src="img.thumbUrl || img.url" :alt="img.caption || `图 ${i + 1}`" loading="lazy">
        <span class="idx">图 {{ i + 1 }}</span>
        <span
          v-if="removable"
          class="thumb-del"
          role="button"
          tabindex="0"
          :aria-label="`删除第 ${i + 1} 张图片`"
          @click.stop="emit('remove', i)"
          @keydown.enter.stop="emit('remove', i)"
        >
          <van-icon name="cross" size="11" />
        </span>
      </button>
      <button
        v-if="editable"
        type="button"
        class="thumb-add"
        :aria-label="addLabel"
        @click="emit('add')"
      >
        <van-icon name="plus" size="20" />
        <span>{{ addLabel }}</span>
      </button>
    </div>

    <!-- 全屏查看核对器 -->
    <Teleport to="body">
      <div
        v-if="viewerOpen && current"
        class="cc-viewer"
        role="dialog"
        aria-modal="true"
        aria-label="查看图片并核对部位"
      >
        <div class="viewer-top">
          <button type="button" class="viewer-btn" aria-label="关闭查看" @click="closeViewer">
            <van-icon name="cross" size="22" />
          </button>
          <div class="viewer-top-center">
            <span class="v-count">{{ viewerIndex + 1 }} / {{ images.length }}</span>
            <button
              v-if="imageScale > 1.01"
              type="button"
              class="v-scale-chip"
              aria-label="恢复原始比例"
              @click="resetImageZoom"
            >
              {{ scaleLabel }} · 还原
            </button>
          </div>
          <button
            v-if="images.length > 1"
            type="button"
            class="viewer-btn"
            aria-label="下一张图片"
            @click="step(1)"
          >
            <van-icon name="arrow" size="20" />
          </button>
          <span v-else class="viewer-spacer" />
        </div>

        <div ref="stageEl" class="viewer-stage">
          <div class="zoom-layer" :class="{ 'is-dragging': dragging }" :style="{ transform: zoomTransform }" @click.self="closeViewer">
            <img
              :src="current.thumbUrl || current.url"
              :alt="current.caption || `图 ${viewerIndex + 1}`"
              class="v-img base-img"
              draggable="false"
            >
            <img
              ref="sizeImgEl"
              :key="`${current.key}-${hdReloadKey}`"
              :src="current.url"
              :alt="current.caption || `图 ${viewerIndex + 1}`"
              class="v-img hd-img"
              :class="{ 'is-ready': hdReady }"
              draggable="false"
              @load="onHdLoad"
              @error="onHdError"
            >
          </div>

          <div v-if="!hdReady && !hdError" class="hd-loading">
            <van-icon name="loading" spin size="13" />
            高清加载中
          </div>
          <button v-else-if="hdError" type="button" class="hd-retry" @click="retryHd">
            高清图加载失败，点这里重试
          </button>

          <button
            v-if="images.length > 1"
            type="button"
            class="viewer-arrow prev"
            aria-label="上一张"
            @click.stop="step(-1)"
          >
            <van-icon name="arrow-left" size="18" />
          </button>
          <button
            v-if="images.length > 1"
            type="button"
            class="viewer-arrow next"
            aria-label="下一张"
            @click.stop="step(1)"
          >
            <van-icon name="arrow" size="18" />
          </button>
        </div>

        <!-- 单击图片收起底部栏时的悬浮恢复入口 -->
        <button
          v-if="!partsBarVisible"
          type="button"
          class="restore-bar"
          @click="partsBarVisible = true"
        >
          <van-icon name="arrow-up" size="12" />
          {{ parts.length ? '显示部位清单' : '显示缩略图' }}
        </button>

        <div v-if="partsBarVisible" class="viewer-bottom">
          <!-- 多图胶片导航 -->
          <div v-if="images.length > 1" ref="filmEl" class="viewer-film">
            <button
              v-for="(img, i) in images"
              :key="img.key"
              type="button"
              class="vf-item"
              :class="{ 'is-on': i === viewerIndex }"
              :aria-label="`跳到图 ${i + 1}`"
              @click="goToImage(i)"
            >
              <img :src="img.thumbUrl || img.url" :alt="`图 ${i + 1}`" loading="lazy">
            </button>
          </div>
          <div v-if="current.caption" class="viewer-cap">
            {{ current.caption }}
          </div>

          <!-- 部位核对栏 -->
          <div v-if="parts.length" class="parts-dock" :class="{ 'is-expanded': partsExpanded }">
            <div
              class="pd-head"
              role="button"
              tabindex="0"
              :aria-expanded="partsExpanded"
              @click="partsExpanded = !partsExpanded"
              @keydown.enter="partsExpanded = !partsExpanded"
            >
              <div class="pd-title">
                <span class="pd-label">核对部位</span>
                <span class="pd-progress" :class="{ 'is-done': checkedCount === parts.length }">
                  已核 {{ checkedCount }}/{{ parts.length }}
                </span>
                <span class="pd-bar">
                  <i :style="{ width: `${parts.length ? (checkedCount / parts.length) * 100 : 0}%` }" />
                </span>
              </div>
              <div class="pd-head-right">
                <button
                  v-if="checkedCount > 0"
                  type="button"
                  class="pd-reset"
                  @click.stop="resetParts"
                >
                  重置
                </button>
                <span class="pd-toggle">
                  {{ partsExpanded ? '收起' : '展开清单' }}
                  <van-icon :name="partsExpanded ? 'arrow-down' : 'arrow-up'" size="12" />
                </span>
              </div>
            </div>

            <!-- 收起态：横向部位胶囊，可快速滑动勾选 -->
            <div v-if="!partsExpanded" class="pd-chips">
              <button
                v-for="p in parts"
                :key="p.key"
                type="button"
                class="pd-chip"
                :class="{ 'is-checked': checkedKeys.has(p.key) }"
                @click="togglePart(p.key)"
              >
                <van-icon v-if="checkedKeys.has(p.key)" name="success" size="11" />
                <span>{{ p.name }}</span>
                <small v-if="p.quantity !== undefined">×{{ p.quantity }}</small>
              </button>
            </div>

            <!-- 展开态：完整部位清单 -->
            <template v-else>
              <div class="pd-list">
                <button
                  v-for="p in parts"
                  :key="p.key"
                  type="button"
                  class="pd-row"
                  :class="{ 'is-checked': checkedKeys.has(p.key) }"
                  @click="togglePart(p.key)"
                >
                  <span class="pd-check" aria-hidden="true">
                    <van-icon v-if="checkedKeys.has(p.key)" name="success" size="12" />
                  </span>
                  <div class="pd-info">
                    <div class="pd-name-line">
                      <span class="pd-name">{{ p.name }}</span>
                      <span v-if="p.newPartQuantity" class="pd-tag is-new">新件 {{ p.newPartQuantity }}</span>
                      <span v-if="p.specialPaintText" class="pd-tag is-sp">{{ p.specialPaintText }}</span>
                    </div>
                    <div class="pd-meta">
                      数量 {{ p.quantity ?? 1 }}
                    </div>
                  </div>
                  <span class="pd-paint"><b>{{ p.paintCount ?? 0 }}</b> 幅</span>
                </button>
              </div>
              <div class="pd-foot">
                <span class="pd-tip">仅用于本次看图核对，不修改工单</span>
                <div class="pd-foot-btns">
                  <button type="button" class="pd-link" @click="resetParts">
                    清空
                  </button>
                  <button type="button" class="pd-link primary" @click="checkAllParts">
                    全部已核
                  </button>
                </div>
              </div>
            </template>
          </div>
          <div v-else class="viewer-hint-bar">
            双击放大 · 双指缩放 · 左右滑切换
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style lang="less" scoped>
.photo-strip {
  display: flex;
  gap: 8px;
  overflow-x: auto;
  scrollbar-width: none;
  padding-bottom: 2px;

  &::-webkit-scrollbar {
    display: none;
  }
}

.thumb {
  position: relative;
  width: 74px;
  height: 74px;
  padding: 0;
  border: 1px solid var(--color-border);
  border-radius: 12px;
  overflow: hidden;
  background: var(--color-surface);
  flex: none;
  cursor: pointer;

  img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }

  &.active {
    border-color: var(--signal-action);
    box-shadow: 0 0 0 2px rgba(21, 94, 239, 0.18);
  }

  .idx {
    position: absolute;
    left: 5px;
    bottom: 5px;
    padding: 1px 4px;
    border-radius: 4px;
    background: rgba(11, 21, 38, 0.66);
    color: var(--text-invert);
    font-family: var(--font-number);
    font-size: 11px;
    font-weight: 700;
    line-height: 1.3;
  }

  .thumb-del {
    position: absolute;
    top: 4px;
    right: 4px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: rgba(11, 21, 38, 0.66);
    color: var(--text-invert);
    line-height: 1;

    &::after {
      content: '';
      position: absolute;
      top: -8px;
      right: -8px;
      bottom: -8px;
      left: -8px;
      inset: -8px;
    }
  }
}

.photo-strip.is-compact {
  .thumb {
    width: 56px;
    height: 56px;
    border-radius: 10px;
  }

  .thumb-add {
    width: 56px;
    height: 56px;
    border-radius: 10px;
    font-size: 11.5px;
  }
}

.thumb-add {
  width: 74px;
  height: 74px;
  border: 1px dashed var(--color-border-strong);
  border-radius: 12px;
  background: var(--color-surface-alt);
  color: var(--signal-action);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  flex: none;
  cursor: pointer;

  span {
    color: var(--text-secondary);
  }
}

/* ===== 查看态大图预览卡（无叠加控件，按宽度自适应铺满显示） ===== */
.hero-card {
  position: relative;
  margin-bottom: 8px;
  border-radius: 14px;
  overflow: hidden;
  background: var(--color-surface-alt);
  border: 1px solid var(--color-border);
}

.hero-del {
  position: absolute;
  top: 10px;
  right: 10px;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 28px;
  padding: 0 9px;
  border: 0;
  border-radius: 999px;
  background: rgba(11, 21, 38, 0.68);
  color: var(--text-invert);
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;

  &::after {
    content: '';
    position: absolute;
    top: -8px;
    right: -8px;
    bottom: -8px;
    left: -8px;
    inset: -8px;
  }
}

.hero-idx {
  position: absolute;
  left: 10px;
  bottom: 10px;
  padding: 2px 7px;
  border-radius: 6px;
  background: rgba(11, 21, 38, 0.66);
  color: var(--text-invert);
  font-family: var(--font-number);
  font-size: 11px;
  font-weight: 700;
  line-height: 1.4;
  pointer-events: none;
}

.hero-empty-add {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-height: 124px;
  margin-bottom: 8px;
  border: 1px dashed var(--color-border-strong);
  border-radius: 14px;
  background: var(--color-surface-alt);
  color: var(--signal-action);
  font-family: inherit;
  cursor: pointer;

  b {
    font-size: 13.5px;
    font-weight: 600;
    color: var(--text-regular);
  }

  small {
    font-size: 11.5px;
    color: var(--text-secondary);
  }
}

.hero-stage {
  position: relative;
  display: block;
  cursor: zoom-in;
  overflow: hidden;
}

.hero-img {
  display: block;
  width: 100%;
  height: auto;
}

.hero-film {
  .thumb,
  .thumb-add {
    width: 64px;
    height: 64px;
    border-radius: 10px;
  }

  .thumb-add {
    font-size: 11.5px;
  }
}

/* ===== 全屏查看核对器 ===== */
:global(.cc-viewer-open) {
  overflow: hidden;
}

.cc-viewer {
  position: fixed;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  inset: 0;
  z-index: 3000;
  display: flex;
  flex-direction: column;
  background: #0b1322;
  color: var(--text-invert);
  overscroll-behavior: contain;
  user-select: none;
  -webkit-user-select: none;
}

.viewer-top {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: calc(8px + env(safe-area-inset-top)) 10px 4px;
  z-index: 2;
}

.viewer-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  padding: 0;
  border: 0;
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.12);
  color: var(--text-invert);
  cursor: pointer;
}

.viewer-spacer {
  width: 44px;
}

.viewer-top-center {
  display: flex;
  align-items: center;
  gap: 10px;
}

.v-count {
  font-family: var(--font-number);
  font-size: 14px;
  font-weight: 600;
  letter-spacing: 0.5px;
  font-variant-numeric: tabular-nums;
}

.v-scale-chip {
  padding: 4px 10px;
  border: 0;
  border-radius: 999px;
  background: rgba(21, 94, 239, 0.92);
  color: #ffffff;
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.viewer-stage {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  touch-action: none;
}

.zoom-layer {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  inset: 0;
  transform-origin: 50% 50%;
  transition: transform 0.22s ease-out;
  will-change: transform;

  &.is-dragging {
    transition: none;
  }
}

.v-img {
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  max-width: 100%;
  max-height: 100%;
  width: auto;
  height: auto;
  object-fit: contain;
  -webkit-user-drag: none;
}

.hd-img {
  opacity: 0;
  transition: opacity 0.2s ease;

  &.is-ready {
    opacity: 1;
  }
}

.hd-loading {
  position: absolute;
  left: 50%;
  bottom: 14px;
  transform: translateX(-50%);
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 11px;
  border-radius: 999px;
  background: rgba(11, 21, 38, 0.75);
  color: rgba(255, 255, 255, 0.85);
  font-size: 11.5px;
  pointer-events: none;
  animation: hdFadeIn 0.3s ease 0.35s both;
}

.hd-retry {
  position: absolute;
  left: 50%;
  bottom: 14px;
  transform: translateX(-50%);
  padding: 7px 14px;
  border: 1px solid rgba(255, 255, 255, 0.25);
  border-radius: 999px;
  background: rgba(220, 38, 38, 0.85);
  color: #ffffff;
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
}

@keyframes hdFadeIn {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}

.viewer-arrow {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  width: 36px;
  height: 48px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.1);
  color: rgba(255, 255, 255, 0.85);
  cursor: pointer;

  &.prev {
    left: 8px;
  }

  &.next {
    right: 8px;
  }
}

.restore-bar {
  flex: none;
  align-self: center;
  margin-bottom: calc(10px + env(safe-area-inset-bottom));
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 7px 14px;
  border: 0;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.14);
  color: #ffffff;
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
}

.viewer-bottom {
  flex: none;
  background: rgba(17, 27, 46, 0.96);
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  padding-bottom: env(safe-area-inset-bottom);
}

.viewer-film {
  display: flex;
  gap: 6px;
  overflow-x: auto;
  scrollbar-width: none;
  padding: 8px 12px 4px;

  &::-webkit-scrollbar {
    display: none;
  }
}

.vf-item {
  flex: none;
  width: 44px;
  height: 44px;
  padding: 0;
  border: 2px solid transparent;
  border-radius: 8px;
  overflow: hidden;
  background: transparent;
  opacity: 0.65;
  cursor: pointer;

  img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }

  &.is-on {
    border-color: var(--signal-action);
    opacity: 1;
  }
}

.viewer-cap {
  padding: 2px 16px 4px;
  text-align: center;
  font-size: 12px;
  color: rgba(255, 255, 255, 0.65);
}

.viewer-hint-bar {
  padding: 8px 12px 10px;
  text-align: center;
  font-size: 11.5px;
  color: rgba(255, 255, 255, 0.48);
}

/* ===== 部位核对栏 ===== */
.parts-dock {
  padding: 4px 12px 10px;
}

.pd-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 38px;
  cursor: pointer;
}

.pd-title {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.pd-label {
  font-size: 13.5px;
  font-weight: 700;
  color: #ffffff;
}

.pd-progress {
  padding: 2px 7px;
  border-radius: 999px;
  background: rgba(21, 94, 239, 0.22);
  color: #8db6ff;
  font-size: 11.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;

  &.is-done {
    background: rgba(14, 159, 110, 0.24);
    color: #5eead4;
  }
}

.pd-bar {
  width: 48px;
  height: 4px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.12);
  overflow: hidden;

  i {
    display: block;
    height: 100%;
    border-radius: inherit;
    background: #4ade80;
    transition: width 0.2s ease;
  }
}

.pd-head-right {
  display: flex;
  align-items: center;
  gap: 10px;
}

.pd-reset {
  padding: 4px 6px;
  border: 0;
  background: transparent;
  color: rgba(255, 255, 255, 0.6);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
}

.pd-toggle {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 12px;
  color: #8db6ff;
  font-weight: 600;
}

.pd-chips {
  display: flex;
  gap: 6px;
  overflow-x: auto;
  scrollbar-width: none;
  padding: 2px 0 2px;

  &::-webkit-scrollbar {
    display: none;
  }
}

.pd-chip {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 32px;
  padding: 4px 10px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.06);
  color: rgba(255, 255, 255, 0.92);
  font-family: inherit;
  font-size: 12.5px;
  cursor: pointer;

  small {
    color: rgba(255, 255, 255, 0.55);
    font-size: 11px;
  }

  &.is-checked {
    border-color: rgba(14, 159, 110, 0.7);
    background: rgba(14, 159, 110, 0.26);
    color: #ffffff;

    small {
      color: rgba(255, 255, 255, 0.8);
    }
  }
}

.pd-list {
  max-height: 32vh;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.04);
}

.pd-row {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 12px;
  border: 0;
  border-bottom: 1px solid rgba(255, 255, 255, 0.06);
  background: transparent;
  color: inherit;
  text-align: left;
  font-family: inherit;
  cursor: pointer;

  &:last-child {
    border-bottom: 0;
  }

  &.is-checked {
    background: rgba(14, 159, 110, 0.15);

    .pd-name {
      color: #a7f3d0;
    }
  }
}

.pd-check {
  flex: none;
  width: 22px;
  height: 22px;
  border: 1.5px solid rgba(255, 255, 255, 0.38);
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: #ffffff;

  .is-checked & {
    border-color: #10b981;
    background: #10b981;
  }
}

.pd-info {
  flex: 1;
  min-width: 0;
}

.pd-name-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.pd-name {
  font-size: 14px;
  font-weight: 600;
  color: #ffffff;
}

.pd-tag {
  padding: 1px 6px;
  border-radius: 5px;
  font-size: 10.5px;
  font-weight: 600;

  &.is-new {
    background: rgba(234, 88, 12, 0.24);
    color: #fdba74;
  }

  &.is-sp {
    background: rgba(21, 94, 239, 0.26);
    color: #93c5fd;
  }
}

.pd-meta {
  margin-top: 2px;
  font-size: 11.5px;
  color: rgba(255, 255, 255, 0.52);
}

.pd-paint {
  flex: none;
  font-size: 12px;
  color: rgba(255, 255, 255, 0.75);

  b {
    font-family: var(--font-number);
    font-size: 15px;
    color: #ffffff;
  }
}

.pd-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 8px;
}

.pd-tip {
  font-size: 11px;
  color: rgba(255, 255, 255, 0.45);
}

.pd-foot-btns {
  display: flex;
  gap: 8px;
}

.pd-link {
  padding: 5px 11px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 999px;
  background: transparent;
  color: rgba(255, 255, 255, 0.85);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;

  &.primary {
    border-color: transparent;
    background: var(--signal-action);
    color: #ffffff;
  }
}
</style>
