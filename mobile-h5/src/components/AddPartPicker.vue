<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { showNotify } from 'vant'
import { ocrRecognizeImage } from '@/api/paint'
import type { PaintStandard } from '@/api/types/paint'
import { fetchImageAsFile } from '@/composables/useImageUpload'
import { compressImage } from '@/utils/image-compress'

/** 参照图：source 为 File 表示待上传图，为 string 表示已保存图片的 URL */
interface PartPickerImage {
  key: string
  previewUrl: string
  source: File | string
  label?: string
}

/** 后端推断出的参考部位：只供人工点选，不自动入库 */
interface OcrSuggestion {
  categoryId: string
  name: string
  score: number
  reason: string
}

interface OcrCandidateRaw {
  categoryId?: string
  matchedName?: string
  rawText?: string
  quantity?: number
  newPartQuantity?: number
  matched?: boolean
  /** 精确/别名/口语/历史学习等匹配来源，用于向用户解释「为什么是它」 */
  matchSource?: string
  /** 参考部位候选：词典外写法，或「更换件需选内侧/里外」时给出 */
  suggestions?: OcrSuggestion[]
  /** 原文是否为更换件 */
  replacement?: boolean
  /** 本店该部位每个新件的加成幅数（如 0.1） */
  newPartAddition?: number
  /** 后端将来可返回 bbox；支持 [x1,y1,x2,y2] 的 0-1 / 0-100 / 0-1000 归一化坐标 */
  bbox?: number[] | null
}

interface OcrBox {
  left: number
  top: number
  width: number
  height: number
}

interface OcrCandidate {
  rawText: string
  displayName: string
  categoryId: string
  coefficient: number | null
  quantity: number
  newPartQuantity: number
  matched: boolean
  matchSource: string
  suggestions: OcrSuggestion[]
  replacement: boolean
  newPartAddition: number
  bbox: OcrBox | null
  sourceImageKey: string
  sourceImageLabel: string
  status: 'pending' | 'confirmed' | 'skipped'
}

const props = withDefaults(defineProps<{
  standards: PaintStandard[]
  /** 已在工单中的部位 id，新增时禁用 */
  selectedIds: string[]
  images: PartPickerImage[]
  shopId?: string
  /** P2：门店历史频次 categoryId -> 次数，用于常用排序与歧义候选排序 */
  frequencies?: Record<string, number>
  /** 是否开放「OCR 识别部位」页签（仅超级管理员开放，其他角色走手动选择） */
  canOcr?: boolean
}>(), {
  shopId: '',
  frequencies: undefined,
  canOcr: true,
})

const emit = defineEmits<{
  (e: 'confirm', selections: { id: string, quantity: number, newPartQuantity?: number }[]): void
  /** 人工把图上原文改判为另一个部位：P2 写入学习表形成闭环 */
  (e: 'correction', payload: { rawText: string, categoryId: string }): void
}>()

const show = defineModel<boolean>('show', { default: false })

/** 默认落在 OCR 入口：识别结果只作加速器，警示条明确「仅供辅助」 */
const tab = ref<'ocr' | 'manual'>(props.canOcr ? 'ocr' : 'manual')
const imageIndex = ref(0)
const zoomed = ref(false)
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
const ocrLoading = ref(false)
const ocrSearched = ref(false)
const ocrCandidates = ref<OcrCandidate[]>([])
const picked = ref<Record<string, {
  quantity: number
  newPartQuantity?: number
  source: 'ocr' | 'manual'
  rawText?: string
  imageKey?: string
  imageLabel?: string
}>>({})

/** P1 逐项确认向导：一次只呈现一个候选，确认 / 换部位 / 跳过后再推进 */
const guideActive = ref(false)
const guideIndex = ref(0)
const pendingReplace = ref<OcrCandidate | null>(null)
const showCandidateList = ref(false)
const suggestBoxEl = ref<HTMLElement | null>(null)
const flashId = ref('')
let flashTimer: ReturnType<typeof setTimeout> | null = null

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
const pickedList = computed(() =>
  Object.entries(picked.value).map(([id, entry]) => ({ id, ...entry })),
)
const pickedCount = computed(() => pickedList.value.length)
const guideCurrent = computed(() => ocrCandidates.value[guideIndex.value] || null)
const pendingCandidates = computed(() => ocrCandidates.value.filter(c => c.status === 'pending'))
const confirmedCount = computed(() => ocrCandidates.value.filter(c => c.status === 'confirmed').length)
const skippedCount = computed(() => ocrCandidates.value.filter(c => c.status === 'skipped').length)
const guideProgress = computed(() => ocrCandidates.value.length === 0
  ? 0
  : (ocrCandidates.value.length - pendingCandidates.value.length) / ocrCandidates.value.length * 100)

/** 手动侧：不再隐藏已选部位——同一系统部位允许被多条原文重复选用（数量合并），只做搜索过滤；
 *  有门店历史频次时按使用频次降序，否则保持模板顺序 */
const filteredStandards = computed(() => {
  const q = search.value.trim().toLowerCase()
  const list = props.standards.filter((s) => {
    if (!q)
      return true
    const name = s.category?.name || ''
    return [name, s.alias || '', s.categoryId, s.categoryName || '']
      .some(v => v.toLowerCase().includes(q))
  })
  const hasFrequency = Object.keys(props.frequencies || {}).length > 0
  return hasFrequency
    ? [...list].sort((a, b) => frequencyOf(b.categoryId) - frequencyOf(a.categoryId))
    : list
})

/** 该部位当前已入选数量（工作台已勾 + 工单单上已有），用于列表徽标提示 */
function pickedCountOf(categoryId: string) {
  const pickedQty = picked.value[categoryId]?.quantity || 0
  const onOrder = props.selectedIds.includes(categoryId) ? 1 : 0
  return pickedQty + onOrder
}

function frequencyOf(categoryId: string) {
  return props.frequencies?.[categoryId] || 0
}

function standardName(s: PaintStandard) {
  return s.category?.name || s.alias || s.categoryName || s.categoryId
}

function coefficientOf(s: PaintStandard | undefined) {
  return s ? Number(s.coefficient) || 0 : 0
}

function pickedName(id: string) {
  const s = props.standards.find(item => item.categoryId === id)
  return s ? standardName(s) : id
}

function reset() {
  tab.value = 'ocr'
  imageIndex.value = 0
  zoomed.value = false
  resetImageZoom()
  search.value = ''
  ocrSearched.value = false
  ocrCandidates.value = []
  picked.value = {}
  guideActive.value = false
  guideIndex.value = 0
  pendingReplace.value = null
  showCandidateList.value = false
  flashId.value = ''
  if (flashTimer) {
    clearTimeout(flashTimer)
    flashTimer = null
  }
}

let savedOverflow = ''
watch(show, (v) => {
  if (v) {
    savedOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    reset()
  }
  else {
    document.body.style.overflow = savedOverflow
    if (flashTimer) {
      clearTimeout(flashTimer)
      flashTimer = null
    }
    if (clickTimer) {
      clearTimeout(clickTimer)
      clickTimer = null
    }
  }
})

onBeforeUnmount(() => {
  document.body.style.overflow = savedOverflow
  if (flashTimer)
    clearTimeout(flashTimer)
  if (clickTimer)
    clearTimeout(clickTimer)
})

function switchImage(delta: number) {
  if (props.images.length === 0)
    return
  const next = imageIndex.value + delta
  imageIndex.value = (next + props.images.length) % props.images.length
  zoomed.value = false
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

function flash(id: string) {
  flashId.value = id
  if (flashTimer)
    clearTimeout(flashTimer)
  flashTimer = setTimeout(() => {
    flashId.value = ''
  }, 1200)
}

/** 人工为一条原文选定参考部位：本次录入 + 写入学习表，下次同写法自动落到该部位 */
function learnMapping(rawText: string, categoryId: string) {
  if (!rawText || rawText === '（无原文）')
    return
  emit('correction', { rawText, categoryId })
}

/** 未匹配项直接点参考部位：一次点击完成「选用 + 记住」，无需再走手动搜索 */
function guideUseSuggestion(s: OcrSuggestion) {
  const c = guideCurrent.value
  if (!c)
    return
  const standard = props.standards.find(x => x.categoryId === s.categoryId)
  if (!standard)
    return
  // 已匹配项点参考部位等于「换部位」：从旧部位扣掉本条贡献（其他原文合入的数量保留），再并入新部位
  if (c.matched && c.categoryId && c.categoryId !== s.categoryId)
    releasePick(c.categoryId, c.quantity)
  // 同一系统部位允许被多条原文重复选用：已入选/单上已有都按数量合并，映射学习照常写入
  mergePick(s.categoryId, {
    quantity: c.quantity,
    newPartQuantity: c.newPartQuantity || undefined,
    source: 'ocr',
    rawText: c.rawText,
    imageKey: c.sourceImageKey,
    imageLabel: c.sourceImageLabel,
  })
  c.categoryId = s.categoryId
  c.displayName = standardName(standard)
  c.coefficient = coefficientOf(standard)
  c.matched = true
  c.matchSource = 'manual-reference'
  c.status = 'confirmed'
  learnMapping(c.rawText, s.categoryId)
  showNotify({ type: 'success', message: `已选用「${c.rawText}」→ ${c.displayName}` })
  flash(s.categoryId)
  advanceGuide()
}

function pickStandard(s: PaintStandard) {
  // 「换部位」路径：人工把 OCR 原文改判到正确部位，既是录入也是一条学习标注
  const replacing = pendingReplace.value
  if (replacing) {
    // 换部位时从旧部位扣掉本条贡献
    releasePick(replacing.categoryId, replacing.quantity)
    mergePick(s.categoryId, {
      quantity: replacing.quantity,
      newPartQuantity: replacing.newPartQuantity || undefined,
      source: 'ocr',
      rawText: replacing.rawText,
      imageKey: replacing.sourceImageKey,
      imageLabel: replacing.sourceImageLabel,
    })
    replacing.categoryId = s.categoryId
    replacing.displayName = standardName(s)
    replacing.coefficient = coefficientOf(s)
    replacing.status = 'confirmed'
    replacing.matchSource = 'manual-reference'
    pendingReplace.value = null
    learnMapping(replacing.rawText, s.categoryId)
    showNotify({ type: 'success', message: `已选用「${replacing.rawText}」→ ${standardName(s)}` })
    tab.value = 'ocr'
    advanceGuide()
    flash(s.categoryId)
    return
  }

  const image = currentImage.value
  mergePick(s.categoryId, {
    quantity: 1,
    source: 'manual',
    imageKey: image?.key,
    imageLabel: image ? `图 ${imageIndex.value + 1}` : undefined,
  })
  flash(s.categoryId)
}

function removePicked(id: string) {
  delete picked.value[id]
}

function setQuantity(id: string, value: string | number) {
  const entry = picked.value[id]
  if (!entry)
    return
  entry.quantity = Math.max(1, Number(value) || 1)
}

/** 已选行 → 对应参照图：直接切到来源图并放大，省去人工找图 */
function jumpToImage(entry: { imageKey?: string }) {
  if (!entry.imageKey)
    return
  const index = props.images.findIndex(img => img.key === entry.imageKey)
  if (index < 0)
    return
  imageIndex.value = index
  zoomed.value = true
  resetImageZoom()
}

/** bbox 兼容 0-1 / 0-100 / 0-1000 三种归一化；后端当前不返回，返回 null 时改用核对浮标 */
function normalizeBox(box?: number[] | null): OcrBox | null {
  if (!Array.isArray(box) || box.length < 4)
    return null
  const [x1, y1, x2, y2] = box.map(Number)
  if ([x1, y1, x2, y2].some(v => !Number.isFinite(v)))
    return null
  const maxCoord = Math.max(Math.abs(x2), Math.abs(y2))
  let scale = 0.1
  if (maxCoord <= 1)
    scale = 100
  else if (maxCoord <= 100)
    scale = 1
  const left = Math.min(x1, x2) * scale
  const top = Math.min(y1, y2) * scale
  const width = Math.abs(x2 - x1) * scale
  const height = Math.abs(y2 - y1) * scale
  if (left < 0 || top < 0 || width <= 0 || height <= 0 || left + width > 100.5 || top + height > 100.5)
    return null
  return { left, top, width, height }
}

/** 部件词根：后端未返回推断结果时的本地兜底，与后端口径保持一致 */
const PART_ROOTS = ['保险杠', '叶子板', '翼子板', '后围板', '后盖', '机盖', '前盖', '车门', '门板', '尾门', '侧裙', '后视镜', '杠', '盖', '门', '板', '柱', '顶', '裙', '梁', '灯', '镜']

function lcsLength(a: string, b: string) {
  const dp: number[] = []
  for (let j = 0; j <= b.length; j++)
    dp[j] = 0
  for (let i = 1; i <= a.length; i++) {
    let prev = 0
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j]
      dp[j] = a[i - 1] === b[j - 1] ? prev + 1 : Math.max(dp[j], dp[j - 1])
      prev = tmp
    }
  }
  return dp[b.length]
}

/** 前端兜底推断：旧后端 / 离线演示时仍能看到参考部位 */
function localSuggestions(text: string): OcrSuggestion[] {
  const norm = text.replace(/^(喷漆|喷|维修|修复|更换|做漆)\s*/, '').trim()
  if (!norm)
    return []
  const root = PART_ROOTS.find(r => norm.includes(r)) || ''
  // 与后端同一口径：模板里有「保险杠下段」就把它列为首选，没有则规则自动失效
  const innerBumper = /内杠/.test(norm)
  const tailGate = /尾门|尾盖/.test(norm)
  return props.standards
    .filter(s => !props.selectedIds.includes(s.categoryId))
    .map((s) => {
      const name = standardName(s)
      let score = (2 * lcsLength(norm, name) / (norm.length + name.length)) * 60
      const reasons: string[] = []
      const nameRoot = PART_ROOTS.find(r => name.includes(r)) || ''
      if (root && root === nameRoot) {
        score += 30
        reasons.push(`同属「${root}」类`)
      }
      const count = frequencyOf(s.categoryId)
      if (count > 0) {
        score += Math.min(12, Math.log10(count + 1) * 4)
        reasons.push(`本店常用 ${count} 次`)
      }
      if (innerBumper && name === '保险杠下段') {
        score = Math.max(score, 90)
        reasons.unshift('业务习惯：后内杠多归保险杠下段')
      }
      if (tailGate && (name === '后盖' || name === '尾盖')) {
        score = Math.max(score, 88)
        reasons.unshift('业务习惯：尾门多归后盖')
      }
      return {
        categoryId: s.categoryId,
        name,
        score: Math.min(99, Math.round(score)),
        reason: reasons.slice(0, 2).join(' · ') || '字面相近',
      }
    })
    .filter(s => s.score >= 25)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
}

function mergeSuggestions(groups: OcrSuggestion[][]): OcrSuggestion[] {
  const map = new Map<string, OcrSuggestion>()
  for (const list of groups) {
    for (const item of list) {
      const old = map.get(item.categoryId)
      if (!old || item.score > old.score)
        map.set(item.categoryId, item)
    }
  }
  return [...map.values()].sort((a, b) => b.score - a.score).slice(0, 3)
}

function matchSourceLabel(source: string) {
  if (source === 'learned')
    return '本店历史选定'
  if (source === 'learned-fuzzy')
    return '按本店历史近似匹配'
  if (source === 'manual-reference')
    return '本次选定参考部位'
  if (source === 'spoken')
    return '口语简称'
  if (source === 'alias')
    return '门店别名'
  if (source === 'both-sides')
    return '内外都喷·自动拆分'
  if (source === 'replacement-inner')
    return '更换件·自动加内侧'
  return ''
}

/** OCR：把后端返回的部位候选转成界面模型。
 *  精确命中才叫「已匹配」；词典外写法给出可解释的参考部位，由人工点选一次并记住。 */
function normalizeCandidate(raw: OcrCandidateRaw, image: PartPickerImage): OcrCandidate {
  let standard = props.standards.find(s => s.categoryId === raw.categoryId)
  if (!standard && raw.matchedName) {
    standard = props.standards.find(s =>
      standardName(s) === raw.matchedName || s.alias === raw.matchedName)
  }
  const rawText = raw.rawText || raw.matchedName || '（无原文）'

  const serverSuggestions = (raw.suggestions || [])
    .filter(s => !!s.categoryId && props.standards.some(x => x.categoryId === s.categoryId))
    .map(s => ({
      ...s,
      name: standardName(props.standards.find(x => x.categoryId === s.categoryId)!),
    }))
  // 名称包含属于低置信线索，降级为推荐，不再冒充精确匹配
  let contains: OcrSuggestion[] = []
  if (!standard) {
    contains = props.standards
      .filter((s) => {
        const name = standardName(s)
        return !!name && (rawText.includes(name) || name.includes(rawText))
      })
      .map(s => ({
        categoryId: s.categoryId,
        name: standardName(s),
        score: 78,
        reason: '名称相近',
      }))
  }
  let fallback: OcrSuggestion[] = []
  if (serverSuggestions.length === 0)
    fallback = localSuggestions(rawText)
  let fallbackName = '未匹配'
  if (raw.matchedName && raw.matchedName !== rawText)
    fallbackName = raw.matchedName

  return {
    rawText,
    displayName: standard
      ? standardName(standard)
      : fallbackName,
    categoryId: standard?.categoryId || '',
    coefficient: standard ? coefficientOf(standard) : null,
    // 数量=同一部位喷几个（正整数）：模型误填手写幅数(1.5)或印刷工时(2)时回退 1
    quantity: Number.isInteger(Number(raw.quantity)) && Number(raw.quantity) >= 1 ? Number(raw.quantity) : 1,
    newPartQuantity: raw.newPartQuantity || 0,
    matched: !!standard,
    matchSource: raw.matchSource || 'none',
    suggestions: standard ? [] : mergeSuggestions([contains, serverSuggestions, fallback]),
    replacement: !!raw.replacement,
    newPartAddition: Number(raw.newPartAddition) || 0,
    bbox: normalizeBox(raw.bbox),
    sourceImageKey: image.key,
    sourceImageLabel: `图 ${imageIndex.value + 1}`,
    status: 'pending',
  }
}

async function runOcr() {
  const image = currentImage.value
  if (!image) {
    showNotify({ type: 'warning', message: '没有可识别的图片' })
    return
  }
  if (!props.shopId) {
    showNotify({ type: 'warning', message: '门店信息缺失，无法识别' })
    return
  }
  ocrLoading.value = true
  try {
    const raw = image.source instanceof File ? image.source : await fetchImageAsFile(image.source)
    const compressed = await compressImage(raw)
    // 只取部位结果：OCR 模式 items 不会覆盖工单基础字段，避免误改已填内容
    const result = await ocrRecognizeImage(compressed, props.shopId, 'items')
    const items: OcrCandidateRaw[] = (result as any)?.items || []
    ocrCandidates.value = items.map(raw => normalizeCandidate(raw, image))
    ocrSearched.value = true
    guideIndex.value = 0
    guideActive.value = ocrCandidates.value.length > 0
    showCandidateList.value = false
    revealSuggestions()
    if (ocrCandidates.value.length === 0)
      showNotify({ type: 'warning', message: '未识别到部位，请切到「手动选择部位」补录' })
  }
  catch {
    showNotify({ type: 'danger', message: '识别失败，请稍后重试' })
  }
  finally {
    ocrLoading.value = false
  }
}

/** 统一入选：同一系统部位可被多条原文共用（如「后保险杠皮（下）」与「后牌照饰板」都归保险杠下段），
 *  重复入选按数量合并而不是覆盖/消失 */
function mergePick(categoryId: string, entry: {
  quantity: number
  newPartQuantity?: number
  source: 'ocr' | 'manual'
  rawText?: string
  imageKey?: string
  imageLabel?: string
}) {
  const prev = picked.value[categoryId]
  if (prev) {
    picked.value[categoryId] = {
      ...prev,
      quantity: Math.min(99, prev.quantity + Math.max(1, entry.quantity)),
      newPartQuantity: Math.max(prev.newPartQuantity || 0, entry.newPartQuantity || 0) || undefined,
    }
    showNotify({ type: 'success', message: `已并入已选部位（数量 ${picked.value[categoryId].quantity}）` })
  }
  else {
    picked.value[categoryId] = { ...entry }
  }
}

/** 从已选里扣掉某条候选的贡献（换部位时调用；其他原文合入的数量保留） */
function releasePick(categoryId: string | undefined, quantity: number) {
  if (!categoryId)
    return
  const prev = picked.value[categoryId]
  if (!prev)
    return
  const left = prev.quantity - Math.max(1, quantity)
  if (left >= 1)
    picked.value[categoryId] = { ...prev, quantity: left }
  else
    delete picked.value[categoryId]
}

function addCandidate(c: OcrCandidate) {
  if (!c.categoryId)
    return
  mergePick(c.categoryId, {
    quantity: c.quantity,
    newPartQuantity: c.newPartQuantity || undefined,
    source: 'ocr',
    rawText: c.rawText,
    imageKey: c.sourceImageKey,
    imageLabel: c.sourceImageLabel,
  })
}

/** 切到未匹配项时把参考部位滚进下半区可视范围；只滚内容区，上方参照图保持不动 */
function revealSuggestions() {
  void nextTick(() => {
    const el = suggestBoxEl.value
    if (!el || !guideActive.value || !guideCurrent.value || guideCurrent.value.matched)
      return
    const body = el.closest('.entry-body') as HTMLElement | null
    if (!body)
      return
    const box = el.getBoundingClientRect()
    const view = body.getBoundingClientRect()
    const overflow = box.bottom - (view.bottom - 12)
    if (overflow > 0)
      body.scrollTop += overflow
  })
}

function advanceGuide() {
  const next = ocrCandidates.value.findIndex(c => c.status === 'pending')
  if (next >= 0) {
    guideIndex.value = next
  }
  else {
    guideActive.value = false
    guideIndex.value = 0
  }
  revealSuggestions()
}

function guideConfirm() {
  const c = guideCurrent.value
  if (!c || !c.matched || props.selectedIds.includes(c.categoryId))
    return
  addCandidate(c)
  c.status = 'confirmed'
  flash(c.categoryId)
  advanceGuide()
}

function guideSkip() {
  const c = guideCurrent.value
  if (!c)
    return
  c.status = 'skipped'
  advanceGuide()
}

function guideReplace() {
  const c = guideCurrent.value
  if (!c)
    return
  pendingReplace.value = c
  tab.value = 'manual'
  showNotify({ message: `正在为「${c.rawText}」改判部位，请在下方点选` })
}

function backToSource() {
  const c = guideCurrent.value
  if (!c)
    return
  const index = props.images.findIndex(img => img.key === c.sourceImageKey)
  if (index >= 0)
    imageIndex.value = index
}

function revisitCandidate(c: OcrCandidate) {
  c.status = 'pending'
  guideIndex.value = ocrCandidates.value.indexOf(c)
  guideActive.value = true
  showCandidateList.value = false
  tab.value = 'ocr'
  zoomed.value = false
  const index = props.images.findIndex(img => img.key === c.sourceImageKey)
  if (index >= 0)
    imageIndex.value = index
  revealSuggestions()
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
      <div v-if="show" class="part-picker" role="dialog" aria-modal="true" aria-label="添加部位">
        <!-- 上栏：参照图始终可见，不设遮罩 -->
        <div class="ref-pane" :class="{ zoomed }">
          <div class="ref-toolbar">
            <button class="ref-nav" aria-label="上一张" @click="switchImage(-1)">
              ‹
            </button>
            <span class="ref-title">工单图片 {{ images.length ? imageIndex + 1 : 0 }} / {{ images.length }}</span>
            <span v-if="guideActive" class="guide-chip">核对中 {{ guideIndex + 1 }}/{{ ocrCandidates.length }}</span>
            <button class="ref-nav" aria-label="下一张" @click="switchImage(1)">
              ›
            </button>
            <button class="ref-zoom" @click="zoomed = !zoomed">
              {{ zoomed ? '返回选择' : '点图放大' }}
            </button>
            <button v-if="imageScale > 1" class="ref-reset" @click="resetImageZoom">
              {{ Math.round(imageScale * 100) }}% 复位
            </button>
          </div>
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
            <!-- 图片、bbox、核对浮标同处一个 transform 容器，缩放后不错位 -->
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
                <!-- 有 bbox 时按归一化坐标画框；无 bbox 时用核对浮标，绝不伪造定位 -->
                <div
                  v-if="guideActive && guideCurrent && guideCurrent.bbox && guideCurrent.sourceImageKey === currentImage.key"
                  class="ocr-box"
                  :style="{
                    left: `${guideCurrent.bbox.left}%`,
                    top: `${guideCurrent.bbox.top}%`,
                    width: `${guideCurrent.bbox.width}%`,
                    height: `${guideCurrent.bbox.height}%`,
                  }"
                >
                  <span class="ocr-box-tag">核对 {{ guideIndex + 1 }}</span>
                </div>
                <div
                  v-else-if="guideActive && guideCurrent && guideCurrent.sourceImageKey === currentImage.key"
                  class="verify-card"
                  aria-live="polite"
                >
                  <b>核对 {{ guideIndex + 1 }}/{{ ocrCandidates.length }}</b>
                  <span>图上原文：{{ guideCurrent.rawText }}</span>
                </div>
                <button
                  v-else-if="guideActive && guideCurrent"
                  class="back-to-source"
                  @click.stop="backToSource"
                >
                  候选来自{{ guideCurrent.sourceImageLabel }} · 点此切回
                </button>
              </div>
            </div>
            <div v-else class="ref-empty">
              暂无图片
            </div>
          </div>
          <div v-if="images.length > 1" class="ref-film">
            <button
              v-for="(img, i) in images"
              :key="img.key"
              class="ref-thumb"
              :class="{ on: i === imageIndex }"
              :aria-label="`查看第 ${i + 1} 张图片`"
              @click="imageIndex = i; zoomed = false; resetImageZoom()"
            >
              <img :src="img.previewUrl" alt="">
            </button>
          </div>
        </div>

        <!-- 下栏：OCR / 手动 并列双入口，浮层本身不覆盖图片（OCR 页签仅超管可见） -->
        <div class="picker-panel">
          <div class="entry-tabs" role="tablist">
            <button
              v-if="canOcr"
              class="entry-tab"
              :class="{ on: tab === 'ocr' }"
              role="tab"
              :aria-selected="tab === 'ocr'"
              @click="tab = 'ocr'"
            >
              <span class="ic">⌁</span> OCR 识别部位
            </button>
            <button
              class="entry-tab"
              :class="{ on: tab === 'manual' }"
              role="tab"
              :aria-selected="tab === 'manual'"
              @click="tab = 'manual'"
            >
              <span class="ic">☰</span> 手动选择部位
            </button>
          </div>

          <!-- OCR 候选：逐项确认向导，禁止一键全选 -->
          <div v-show="tab === 'ocr'" class="entry-body">
            <div class="warn-strip">
              <span>⚠</span>
              <span>识别仅供辅助：实测召回率 17–35%，且有幻觉与非喷漆项混入。请对照图片逐项确认，勿直接采用。</span>
            </div>
            <van-button
              size="small"
              type="primary"
              plain block
              :loading="ocrLoading"
              loading-text="识别中..."
              @click="runOcr"
            >
              ⌁ 识别当前图片（{{ imageIndex + 1 }}/{{ images.length }}）
            </van-button>

            <template v-if="guideActive && guideCurrent">
              <div class="guide-head">
                <b>逐项确认 {{ guideIndex + 1 }} / {{ ocrCandidates.length }}</b>
                <span>已加入 {{ confirmedCount }} · 跳过 {{ skippedCount }}</span>
              </div>
              <div class="guide-bar">
                <i :style="{ width: `${guideProgress}%` }" />
              </div>
              <div class="guide-card">
                <div class="guide-row">
                  <span class="label">图上原文</span>
                  <b>{{ guideCurrent.rawText }}</b>
                </div>
                <div class="guide-row">
                  <span class="label">系统部位</span>
                  <b :class="{ missing: !guideCurrent.matched }">
                    {{ guideCurrent.displayName }}
                    <i v-if="matchSourceLabel(guideCurrent.matchSource)" class="source-tag">{{ matchSourceLabel(guideCurrent.matchSource) }}</i>
                  </b>
                </div>
                <div class="guide-row">
                  <span class="label">系数</span>
                  <b class="coef">{{ guideCurrent.coefficient === null ? '未匹配' : `${guideCurrent.coefficient.toFixed(1)} 幅` }}</b>
                </div>
                <div v-if="guideCurrent.newPartQuantity > 0 && guideCurrent.newPartAddition > 0" class="guide-row">
                  <span class="label">新件</span>
                  <b class="new-part">已标 {{ guideCurrent.newPartQuantity }} 件 · 加 {{ guideCurrent.newPartAddition.toFixed(1) }} 幅</b>
                </div>

                <!-- 词典外写法 / 更换件：给出可解释的参考部位，点一次即选用并记住这条写法 -->
                <div v-if="!guideCurrent.matched" ref="suggestBoxEl" class="suggest-box">
                  <div class="suggest-head">
                    <b>{{ guideCurrent.replacement ? '本店更换件常用部位' : (guideCurrent.suggestions.length ? '推测的参考部位' : '没有把握的参考部位') }}</b>
                    <span>{{ guideCurrent.suggestions.length ? '点一个即选用，本店下次自动按此匹配' : '请用「换部位」指定一次' }}</span>
                  </div>
                  <button
                    v-for="(s, si) in guideCurrent.suggestions"
                    :key="s.categoryId"
                    class="suggest-item"
                    @click="guideUseSuggestion(s)"
                  >
                    <span class="suggest-name">{{ s.name }}</span>
                    <span class="suggest-reason">{{ s.reason }}</span>
                    <span class="suggest-score" :class="{ first: si === 0 }">{{ si === 0 ? '首选' : '备选' }}</span>
                  </button>
                  <div v-if="guideCurrent.suggestions.length" class="suggest-foot">
                    都不对？用下方「换部位」搜索全部部位
                  </div>
                </div>

                <div class="guide-actions">
                  <button class="g-btn" @click="guideSkip">
                    跳过
                  </button>
                  <button class="g-btn" @click="guideReplace">
                    换部位
                  </button>
                  <button class="g-btn primary" :disabled="!guideCurrent.matched" @click="guideConfirm">
                    确认加入
                  </button>
                </div>
                <p class="guide-hint">
                  对照上方图片确认；选定一次参考部位后，本店会记下这条原文，下次自动按此匹配（各门店各自独立）。
                </p>
              </div>
            </template>

            <div v-else-if="!ocrSearched" class="empty-tip">
              点上方按钮识别当前图片
            </div>
            <div v-else-if="ocrCandidates.length === 0" class="empty-tip">
              没有识别到部位，请切到「手动选择部位」补录
            </div>
            <div v-else class="guide-done">
              <b>候选已处理完</b>
              <span>确认 {{ confirmedCount }} 项 · 跳过 {{ skippedCount }} 项</span>
              <div class="done-actions">
                <button class="g-btn" @click="tab = 'manual'">
                  手动补录
                </button>
                <button class="g-btn primary" @click="runOcr">
                  重新识别此图
                </button>
              </div>
            </div>

            <button v-if="ocrCandidates.length > 0" class="list-toggle" @click="showCandidateList = !showCandidateList">
              {{ showCandidateList ? '收起' : '展开' }}候选清单（{{ ocrCandidates.length }}）
            </button>
            <template v-if="showCandidateList">
              <div class="cand-title">
                图上原文 → 系统部位 → 系数 / 状态
              </div>
              <div
                v-for="(c, i) in ocrCandidates"
                :key="`${c.rawText}-${i}`"
                class="cand-card"
                :class="[`state-${c.status}`, { flash: flashId === c.categoryId }]"
              >
                <div class="cand-line">
                  <span class="cand-name">{{ c.displayName }}</span>
                  <span class="state-tag">{{ c.status === 'confirmed' ? '已加入' : (c.status === 'skipped' ? '已跳过' : '待确认') }}</span>
                </div>
                <div class="cand-raw">
                  {{ c.sourceImageLabel }} · 原文：{{ c.rawText }} · {{ c.coefficient === null ? '未匹配' : `${c.coefficient.toFixed(1)} 幅` }}
                  <span v-if="matchSourceLabel(c.matchSource)"> · {{ matchSourceLabel(c.matchSource) }}</span>
                </div>
                <button class="cand-add" @click="revisitCandidate(c)">
                  回到校对
                </button>
              </div>
            </template>
          </div>

          <!-- 手动选择：搜索 + 常用快捷条 + 全部部位 -->
          <div v-show="tab === 'manual'" class="entry-body">
            <div v-if="pendingReplace" class="replace-strip">
              为「{{ pendingReplace.rawText }}」选择正确部位（选中后自动回到 OCR 核对）
            </div>
            <input
              v-model="search"
              class="search-box"
              type="search"
              placeholder="搜索部位名 / 别名，如 前杠、机盖"
              aria-label="搜索部位"
            >
            <div class="chip-title">
              全部部位（{{ filteredStandards.length }}）· {{ Object.keys(frequencies || {}).length ? '按本店使用频次排序' : '按门店模板顺序' }} · 已选部位可重复选用，数量自动合并
            </div>
            <div class="all-list">
              <button
                v-for="s in filteredStandards"
                :key="s.categoryId"
                class="all-row"
                @click="pickStandard(s)"
              >
                <span>{{ standardName(s) }}</span>
                <span v-if="pickedCountOf(s.categoryId)" class="picked-mark">已选×{{ pickedCountOf(s.categoryId) }}</span>
                <span class="all-coef">{{ coefficientOf(s).toFixed(1) }} 幅</span>
              </button>
              <span v-if="filteredStandards.length === 0" class="empty-tip">没有匹配的部位</span>
            </div>
          </div>

          <!-- 两路合并的已选清单 -->
          <div v-if="pickedCount > 0" class="picked-box">
            <div class="picked-head">
              已选 {{ pickedCount }} 项 · 点部位名看来源图，点数字调数量
            </div>
            <div v-for="item in pickedList" :key="item.id" class="picked-row" :class="{ flash: flashId === item.id }">
              <button
                class="picked-jump"
                :disabled="!item.imageKey"
                :aria-label="item.imageKey ? `查看${item.imageLabel}来源图` : '无来源图'"
                @click="jumpToImage(item)"
              >
                <span class="picked-name">{{ pickedName(item.id) }}</span>
                <em v-if="item.source === 'ocr'">OCR 建议</em>
                <i v-if="item.imageLabel" class="src-badge">{{ item.imageLabel }}</i>
              </button>
              <van-stepper
                :model-value="item.quantity"
                min="1"
                max="99"
                input-width="30px"
                button-size="22px"
                @update:model-value="v => setQuantity(item.id, v)"
              />
              <button class="picked-del" aria-label="移除" @click="removePicked(item.id)">
                ×
              </button>
            </div>
          </div>

          <div class="picker-footer">
            <button class="foot-btn" @click="show = false">
              取消
            </button>
            <button class="foot-btn primary" :disabled="pickedCount === 0" @click="onConfirm">
              确定（{{ pickedCount }}）
            </button>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style lang="less" scoped>
.part-picker {
  position: fixed;
  inset: 0;
  z-index: 210; /* 高于详情页 fixed action-bar 的 z-index:100 */
  display: flex;
  flex-direction: column;
  background: var(--color-bg);
  overscroll-behavior: contain;
}

.ref-pane {
  height: 42dvh;
  flex: 0 0 42dvh;
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--color-surface);
  border-bottom: 1px solid var(--color-border);
  transition:
    height 0.2s ease,
    flex-basis 0.2s ease;

  &.zoomed {
    height: 82dvh;
    flex-basis: 82dvh;
  }
}

.ref-toolbar {
  height: 34px;
  flex: 0 0 34px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 12px;
  font-size: 11px;
  color: var(--text-secondary);
}

.ref-nav {
  width: 28px;
  height: 28px;
  border: 0;
  background: var(--neutral-100);
  border-radius: var(--radius-sm);
  color: var(--text-regular);
  font-size: 17px;
  line-height: 1;
}

.ref-title {
  font-weight: 600;
  color: var(--text-primary);
}

.ref-zoom,
.ref-reset {
  margin-left: auto;
  border: 1px solid var(--color-primary);
  background: var(--color-info-bg);
  color: var(--color-primary);
  border-radius: var(--radius-sm);
  font-size: 11px;
  min-height: 28px;
  padding: 0 8px;
}

.ref-reset {
  margin-left: 0;
  border-color: var(--color-border);
  background: var(--neutral-100);
  color: var(--text-regular);
  font-variant-numeric: tabular-nums;
}

.ref-view {
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0 10px;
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
  }
}

.ref-empty {
  font-size: 12px;
  color: var(--text-tertiary);
}

.ref-film {
  height: 52px;
  flex: 0 0 52px;
  display: flex;
  gap: 6px;
  align-items: center;
  padding: 0 12px 6px;
  overflow-x: auto;
}

.ref-thumb {
  flex: 0 0 44px;
  width: 44px;
  height: 44px;
  padding: 0;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  overflow: hidden;
  background: var(--neutral-100);

  img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  &.on {
    border: 2px solid var(--color-primary);
  }
}

.picker-panel {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--color-surface);
}

.entry-tabs {
  display: flex;
  gap: 8px;
  padding: 8px 12px;
  flex: 0 0 auto;
}

.entry-tab {
  flex: 1;
  min-height: 44px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  font-size: 12px;
  font-weight: 600;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-bg);
  color: var(--text-secondary);

  .ic {
    font-size: 14px;
    font-weight: 400;
  }
  &.on {
    border-color: var(--color-primary);
    background: var(--color-info-bg);
    color: var(--color-primary);
  }
}

.entry-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 0 12px 8px;
}

.warn-strip {
  display: flex;
  gap: 6px;
  align-items: flex-start;
  font-size: 10px;
  line-height: 1.5;
  color: var(--color-warning);
  background: var(--color-warning-bg);
  border-radius: var(--radius-sm);
  padding: 6px 8px;
  margin-bottom: 8px;
}

.cand-title,
.chip-title {
  font-size: 10px;
  color: var(--text-tertiary);
  margin: 10px 0 6px;
}

.empty-tip {
  font-size: 11px;
  color: var(--text-tertiary);
  padding: 8px 0;
  display: block;
}

.cand-card {
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-bg);
  padding: 8px;
  margin-bottom: 6px;

  &.added {
    border-color: var(--color-success);
    background: var(--color-success-bg);
  }
}

.cand-line {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.cand-name {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}
.cand-coef {
  font-size: 11px;
  color: var(--color-primary);
}
.cand-raw {
  font-size: 10px;
  color: var(--text-tertiary);
  margin: 4px 0 6px;
}

.cand-add {
  min-height: 30px;
  padding: 0 10px;
  font-size: 11px;
  border: 1px solid var(--color-primary);
  border-radius: var(--radius-sm);
  background: var(--color-info-bg);
  color: var(--color-primary);

  &:disabled {
    border-color: var(--color-border);
    color: var(--text-tertiary);
    background: var(--neutral-100);
  }
}

.search-box {
  width: 100%;
  height: 36px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-bg);
  color: var(--text-regular);
  font-size: 12px;
  padding: 0 10px;
  outline: none;

  &:focus {
    border-color: var(--color-primary);
  }
}

.all-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.all-row {
  min-height: 40px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 6px;
  padding: 0 10px;
  font-size: 12px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-bg);
  color: var(--text-regular);

  .all-coef {
    font-size: 11px;
    color: var(--color-primary);
  }

  .picked-mark {
    font-size: 10px;
    color: var(--color-success);
    background: color-mix(in srgb, var(--color-success) 12%, transparent);
    border-radius: 4px;
    padding: 1px 5px;
  }
}

.picked-mark {
  font-size: 10px;
  color: var(--color-success);
}

.picked-box {
  flex: 0 0 auto;
  max-height: 132px;
  overflow-y: auto;
  border-top: 1px solid var(--color-border);
  background: var(--color-info-bg);
  padding: 6px 12px;
}

.picked-head {
  font-size: 10px;
  color: var(--text-secondary);
  margin-bottom: 4px;
}

.picked-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 34px;
}

.picked-name {
  flex: 0 1 auto;
  min-width: 0;
  font-size: 11px;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;

  em {
    font-style: normal;
    font-size: 9px;
    color: var(--color-primary);
    margin-left: 4px;
  }
}

.picked-del {
  width: 26px;
  height: 26px;
  border: 0;
  background: transparent;
  color: var(--text-tertiary);
  font-size: 18px;
  line-height: 1;
}

.picker-footer {
  flex: 0 0 auto;
  display: flex;
  gap: 12px;
  padding: 8px 12px calc(8px + env(safe-area-inset-bottom));
  border-top: 1px solid var(--color-border);
}

.foot-btn {
  flex: 1;
  min-height: 40px;
  font-size: 13px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface);
  color: var(--text-regular);

  &.primary {
    background: var(--color-primary);
    border-color: var(--color-primary);
    color: var(--text-invert);
  }
  &:disabled {
    opacity: 0.5;
  }
}

/* ---- P1：逐项确认向导 / 行图联动 ---- */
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

.ocr-box {
  position: absolute;
  border: 2px solid var(--color-primary);
  border-radius: 4px;
  box-shadow: 0 0 0 2px var(--color-info-bg);
  pointer-events: none;
}

.ocr-box-tag {
  position: absolute;
  top: -17px;
  left: -2px;
  font-size: 9px;
  line-height: 14px;
  padding: 0 5px;
  border-radius: 3px;
  background: var(--color-primary);
  color: var(--text-invert);
  white-space: nowrap;
}

.verify-card {
  position: absolute;
  bottom: 6px;
  left: 50%;
  transform: translateX(-50%);
  max-width: 94%;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 5px 8px;
  border: 1px solid var(--color-primary);
  border-radius: var(--radius-sm);
  background: var(--color-info-bg);
  color: var(--text-primary);
  font-size: 10px;
  line-height: 1.4;
  pointer-events: none;

  b {
    color: var(--color-primary);
  }
  span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}

.back-to-source {
  position: absolute;
  top: 6px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 2;
  min-height: 28px;
  padding: 3px 8px;
  font-size: 10px;
  border: 1px solid var(--color-warning);
  border-radius: var(--radius-sm);
  background: var(--color-warning-bg);
  color: var(--color-warning);
  white-space: nowrap;
}

.guide-chip {
  flex: 0 0 auto;
  font-size: 9px;
  color: var(--color-primary);
  background: var(--color-info-bg);
  border-radius: 10px;
  padding: 2px 6px;
  white-space: nowrap;
}

.guide-head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 8px;
  font-size: 10px;
  color: var(--text-secondary);
  margin-top: 10px;

  b {
    color: var(--color-primary);
    font-size: 11px;
  }
}

.guide-bar {
  height: 3px;
  border-radius: 2px;
  background: var(--neutral-100);
  margin: 5px 0 8px;
  overflow: hidden;

  i {
    display: block;
    height: 100%;
    background: var(--color-primary);
    transition: width 0.2s ease;
  }
}

.guide-card {
  border: 1px solid var(--color-primary);
  border-radius: var(--radius-sm);
  background: var(--color-info-bg);
  padding: 8px;
}

.guide-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-height: 24px;
  font-size: 12px;

  .label {
    flex: 0 0 48px;
    font-size: 10px;
    color: var(--text-tertiary);
  }
  b {
    color: var(--text-primary);
    word-break: break-all;
  }
  b.missing {
    color: var(--color-warning);
  }
  b.coef {
    color: var(--color-primary);
  }
  b.new-part {
    color: var(--color-warning);
  }
}

.guide-actions,
.done-actions {
  display: flex;
  gap: 6px;
  margin-top: 8px;
}

.g-btn {
  flex: 1;
  min-height: 36px;
  font-size: 11px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface);
  color: var(--text-regular);

  &.primary {
    border-color: var(--color-primary);
    background: var(--color-primary);
    color: var(--text-invert);
  }
  &:disabled {
    opacity: 0.5;
  }
}

.source-tag {
  display: inline-block;
  font-style: normal;
  font-size: 9px;
  font-weight: 400;
  color: var(--color-primary);
  background: var(--color-surface);
  border: 1px solid var(--color-primary);
  border-radius: 8px;
  padding: 1px 5px;
  margin-left: 4px;
  vertical-align: middle;
}

.suggest-box {
  margin-top: 8px;
  border-top: 1px dashed var(--color-border);
  padding-top: 8px;
}

.suggest-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px;
  margin-bottom: 6px;

  b {
    font-size: 11px;
    color: var(--text-primary);
  }
  span {
    font-size: 9px;
    color: var(--text-tertiary);
  }
}

.suggest-item {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-height: 38px;
  margin-bottom: 5px;
  padding: 5px 8px;
  text-align: left;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface);

  &:active {
    border-color: var(--color-primary);
    background: var(--color-info-bg);
  }
}

.suggest-name {
  flex: 0 0 auto;
  font-size: 12px;
  font-weight: 600;
  color: var(--color-primary);
}

.suggest-reason {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 9px;
  line-height: 1.4;
  color: var(--text-tertiary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.suggest-score {
  flex: 0 0 auto;
  font-size: 9px;
  color: var(--text-tertiary);

  &.first {
    color: var(--color-primary);
    font-weight: 600;
  }
}

.suggest-foot {
  font-size: 9px;
  color: var(--text-tertiary);
  margin-top: 4px;
}

.guide-hint {
  font-size: 9px;
  line-height: 1.5;
  color: var(--text-tertiary);
  margin: 6px 0 0;
}

.guide-done {
  display: flex;
  flex-direction: column;
  gap: 4px;
  text-align: center;
  padding: 12px 8px;
  border: 1px dashed var(--color-border);
  border-radius: var(--radius-sm);
  margin-top: 10px;

  b {
    font-size: 12px;
    color: var(--color-primary);
  }
  span {
    font-size: 10px;
    color: var(--text-secondary);
  }
}

.list-toggle {
  width: 100%;
  min-height: 32px;
  font-size: 10px;
  color: var(--color-primary);
  background: transparent;
  border: 0;
  margin-top: 6px;
}

.state-tag {
  font-size: 9px;
  padding: 2px 6px;
  border-radius: 9px;
  background: var(--neutral-100);
  color: var(--text-tertiary);
}

.cand-card {
  &.flash {
    outline: 2px solid var(--color-primary);
    outline-offset: 1px;
  }
  &.state-confirmed .state-tag {
    background: var(--color-success-bg);
    color: var(--color-success);
  }
  &.state-skipped {
    opacity: 0.65;
  }
}

.replace-strip {
  font-size: 10px;
  line-height: 1.5;
  color: var(--color-primary);
  background: var(--color-info-bg);
  border-radius: var(--radius-sm);
  padding: 6px 8px;
  margin-bottom: 8px;
}

.chip small {
  font-size: 9px;
  color: var(--color-primary);
  margin-left: 4px;
}

.picked-jump {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 0;
  border: 0;
  background: transparent;
  text-align: left;

  &:disabled {
    cursor: default;
  }
}

.src-badge {
  flex: 0 0 auto;
  font-style: normal;
  font-size: 9px;
  color: var(--color-primary);
  border: 1px solid var(--color-primary);
  border-radius: 8px;
  padding: 0 5px;
}

.picked-row.flash {
  background: var(--color-success-bg);
  border-radius: var(--radius-sm);
}

.part-picker-fade-enter-active,
.part-picker-fade-leave-active {
  transition: opacity 0.18s ease;
}
.part-picker-fade-enter-from,
.part-picker-fade-leave-to {
  opacity: 0;
}
</style>
