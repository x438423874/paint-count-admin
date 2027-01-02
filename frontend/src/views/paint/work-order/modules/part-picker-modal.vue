<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { NButton, NInput, NModal } from 'naive-ui';
import SvgIcon from '@/components/custom/svg-icon.vue';

/**
 * 添加部位（桌面版，弹层内可切换「直接挑选 / 对照图片」）
 *
 * 左侧搜索 + 可添加部位磁贴（按本店常用排序），右侧本次已选（数量 / 新件）， 底部实时合计。工单已有部位不重复展示，改数量回项目表格即可。 口径与 H5 AddPartPicker 一致：系数×数量 + 新件数×新件加成。
 */
defineOptions({ name: 'WorkOrderPartPickerModal' });

export interface PickerCategory {
  id: string;
  name: string;
  alias?: string;
  paintCount: number;
  newPartAddition: number;
  modelCoefficients?: { keyword: string; coefficient: number }[];
}

export interface PickerSelection {
  categoryId: string;
  quantity: number;
  newPartQuantity?: number;
}

export interface PickerImage {
  key?: string;
  /** 大图地址（用于看图区展示/缩放） */
  url: string;
  /** 缩略图地址（缺省用大图） */
  thumb?: string;
}

const props = withDefaults(
  defineProps<{
    visible: boolean;
    categories: PickerCategory[];
    /** plain：无图直接挑选；image：对照工单图片挑选 */
    mode?: 'plain' | 'image';
    /** 看图模式下的工单图片列表 */
    images?: PickerImage[];
    /** 工单已有部位 id：不在可选列表里重复出现 */
    selectedIds?: string[];
    /** 门店历史频次 categoryId -> 次数，用于常用排序 */
    frequencies?: Record<string, number>;
    /** 当前车型（用于车型专属系数预览，如全车包干） */
    carModel?: string;
    /** 部位列表是否加载中（加载中打开时展示加载提示） */
    loading?: boolean;
  }>(),
  {
    mode: 'plain',
    images: () => [],
    selectedIds: () => [],
    frequencies: () => ({}),
    carModel: '',
    loading: false
  }
);

/** 弹层内部模式：父组件传入默认模式，打开后可在「直接挑选 / 对照图片」之间自由切换 */
const innerMode = ref<'plain' | 'image'>(props.mode);
const isImageMode = computed(() => innerMode.value === 'image');

function switchMode(next: 'plain' | 'image') {
  if (next === 'image' && (props.images || []).length === 0) return;
  if (innerMode.value === next) return;
  innerMode.value = next;
  resetViewer();
}

const modalStyle = computed(() => ({
  width: isImageMode.value ? '1200px' : '880px',
  maxWidth: '96vw'
}));

const selectedSet = computed(() => new Set(props.selectedIds || []));

const emit = defineEmits<{
  (e: 'update:visible', value: boolean): void;
  (e: 'confirm', selections: PickerSelection[]): void;
}>();

interface PickedEntry {
  quantity: number;
  newPartQuantity?: number;
}

const search = ref('');
const picked = ref<Record<string, PickedEntry>>({});

const hasFrequency = computed(() => Object.keys(props.frequencies || {}).length > 0);

const pickedList = computed(() => Object.entries(picked.value).map(([id, entry]) => ({ id, ...entry })));
const pickedCount = computed(() => pickedList.value.length);

/** 可添加部位：排除工单已有 */
const availableCategories = computed(() => props.categories.filter(c => !selectedSet.value.has(c.id)));

/** 搜索过滤：本次已选置顶，其余按门店常用 / 模板顺序 */
const filteredCategories = computed(() => {
  const q = search.value.trim().toLowerCase();
  const list = availableCategories.value.filter(c => {
    if (!q) return true;
    return [c.name, c.alias || '', c.id].some(v => (v || '').toLowerCase().includes(q));
  });
  const ordered = hasFrequency.value ? [...list].sort((a, b) => frequencyOf(b.id) - frequencyOf(a.id)) : list;
  if (Object.keys(picked.value).length === 0) return ordered;
  const pickedFirst: PickerCategory[] = [];
  const rest: PickerCategory[] = [];
  for (const c of ordered) {
    if (picked.value[c.id]) pickedFirst.push(c);
    else rest.push(c);
  }
  return [...pickedFirst, ...rest];
});

/** 搜索命中了工单已有部位时，给出明确提示而不是空结果 */
const existingHitName = computed(() => {
  const q = search.value.trim().toLowerCase();
  if (!q) return '';
  const hit = props.categories.find(c => {
    if (!selectedSet.value.has(c.id)) return false;
    return [c.name, c.alias || ''].some(v => (v || '').toLowerCase().includes(q));
  });
  return hit ? hit.name : '';
});

const emptyText = computed(() => {
  if (props.loading) return '部位加载中，请稍候…';
  if (existingHitName.value) return `「${existingHitName.value}」已在工单中，改数量请回项目表格`;
  if (search.value.trim()) return '没有匹配的部位，换个关键词试试';
  return '可添加的部位都已选过了，直接在项目表格里调整数量即可';
});

const pickedNewPartCount = computed(() =>
  pickedList.value.reduce((sum, entry) => sum + (entry.newPartQuantity || 0), 0)
);

const pickedTotalPaint = computed(() => pickedList.value.reduce((sum, entry) => sum + pickedPaintOf(entry), 0));
const totalPaintText = computed(() => formatCount(pickedTotalPaint.value));

function frequencyOf(categoryId: string) {
  return props.frequencies?.[categoryId] || 0;
}

function categoryById(id: string) {
  return props.categories.find(c => c.id === id);
}

function nameOf(id: string) {
  return categoryById(id)?.name || id;
}

function coefficientOf(id: string) {
  const cat = categoryById(id);
  const carModel = String(props.carModel || '')
    .replace(/\s+/g, '')
    .toLowerCase();
  if (cat?.modelCoefficients?.length && carModel) {
    const hit = cat.modelCoefficients.find(
      r => r.keyword && carModel.includes(r.keyword.replace(/\s+/g, '').toLowerCase())
    );
    if (hit) return Number(hit.coefficient) || 0;
  }
  return Number(cat?.paintCount) || 0;
}

/** 本店该部位每个新件的加成幅数（0 表示不显示新件入口） */
function newPartAdditionOf(id: string) {
  return Number(categoryById(id)?.newPartAddition) || 0;
}

function pickedQtyOf(id: string) {
  return picked.value[id]?.quantity || 0;
}

/** 该部位本次已选中的新件数量（用于磁贴高亮） */
function pickedNewOf(id: string) {
  return picked.value[id]?.newPartQuantity || 0;
}

/** 单条幅数：系数×数量 + 新件数×新件加成 */
function pickedPaintOf(entry: { id: string; quantity: number; newPartQuantity?: number }) {
  return entry.quantity * coefficientOf(entry.id) + (entry.newPartQuantity || 0) * newPartAdditionOf(entry.id);
}

/** 幅数显示：最多 2 位小数并去掉尾零，与 H5 口径一致 */
function formatCount(v: number) {
  const n = Number(v);
  const safe = Number.isFinite(n) ? n : 0;
  const text = safe.toFixed(2);
  return text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text;
}

// ==================== 看图区：切换 / 缩放 / 拖动 ====================

const imageList = computed(() =>
  (props.images || [])
    .filter(img => img && img.url)
    .map((img, index) => ({
      key: img.key || String(index),
      url: img.url,
      thumb: img.thumb || img.url
    }))
);

const activeImageIndex = ref(0);
const activeImage = computed(() => imageList.value[activeImageIndex.value] || null);

const zoom = ref(1);
const panX = ref(0);
const panY = ref(0);
const dragging = ref(false);
const stageRef = ref<HTMLElement | null>(null);
let dragOrigin = { x: 0, y: 0, panX: 0, panY: 0 };

const stageImgStyle = computed(() => {
  let cursor = 'zoom-in';
  if (zoom.value > 1) cursor = dragging.value ? 'grabbing' : 'grab';
  return {
    transform: `translate(${panX.value}px, ${panY.value}px) scale(${zoom.value})`,
    cursor
  };
});

function resetViewer() {
  zoom.value = 1;
  panX.value = 0;
  panY.value = 0;
  dragging.value = false;
}

function clampPan() {
  const el = stageRef.value;
  if (!el) return;
  const maxX = (el.clientWidth * (zoom.value - 1)) / 2;
  const maxY = (el.clientHeight * (zoom.value - 1)) / 2;
  panX.value = Math.max(-maxX, Math.min(maxX, panX.value));
  panY.value = Math.max(-maxY, Math.min(maxY, panY.value));
}

function setZoom(next: number) {
  zoom.value = Math.max(1, Math.min(4, Math.round((Number(next) || 1) * 100) / 100));
  if (zoom.value === 1) {
    panX.value = 0;
    panY.value = 0;
    return;
  }
  clampPan();
}

function zoomBy(step: number) {
  setZoom(zoom.value + step);
}

function onStageWheel(e: WheelEvent) {
  if (!activeImage.value) return;
  zoomBy(e.deltaY < 0 ? 0.25 : -0.25);
}

function toggleZoom() {
  if (!activeImage.value) return;
  setZoom(zoom.value > 1 ? 1 : 2);
}

function onPointerDown(e: PointerEvent) {
  if (zoom.value <= 1) return;
  dragging.value = true;
  dragOrigin = { x: e.clientX, y: e.clientY, panX: panX.value, panY: panY.value };
  (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
}

function onPointerMove(e: PointerEvent) {
  if (!dragging.value) return;
  panX.value = dragOrigin.panX + (e.clientX - dragOrigin.x);
  panY.value = dragOrigin.panY + (e.clientY - dragOrigin.y);
  clampPan();
}

function onPointerUp(e: PointerEvent) {
  if (!dragging.value) return;
  dragging.value = false;
  (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
}

function selectImage(index: number) {
  if (index === activeImageIndex.value) return;
  activeImageIndex.value = index;
  resetViewer();
}

function stepImage(delta: number) {
  const total = imageList.value.length;
  if (total <= 1) return;
  activeImageIndex.value = (activeImageIndex.value + delta + total) % total;
  resetViewer();
}

watch(
  () => imageList.value.length,
  total => {
    if (activeImageIndex.value > total - 1) {
      activeImageIndex.value = 0;
      resetViewer();
    }
  }
);

function reset() {
  innerMode.value = props.mode === 'image' && props.images.length > 0 ? 'image' : 'plain';
  search.value = '';
  picked.value = {};
  activeImageIndex.value = 0;
  resetViewer();
}

watch(
  () => props.visible,
  v => {
    if (v) reset();
  }
);

/** 点磁贴：未选加入数量 1，已选继续累加（可重复点选） */
function pick(category: PickerCategory) {
  const entry = picked.value[category.id];
  if (entry) {
    entry.quantity = Math.min(99, entry.quantity + 1);
    return;
  }
  picked.value[category.id] = { quantity: 1 };
}

function removePicked(id: string) {
  picked.value = Object.fromEntries(Object.entries(picked.value).filter(([key]) => key !== id));
}

function setQuantity(id: string, value: number) {
  const entry = picked.value[id];
  if (!entry) return;
  const next = Math.max(1, Math.min(99, Math.round(Number(value) || 1)));
  entry.quantity = next;
  if (entry.newPartQuantity && entry.newPartQuantity > next) entry.newPartQuantity = next;
}

/** 设置新件数：0 ~ 数量；0 表示非新件 */
function setNewPartQuantity(id: string, value: number) {
  const entry = picked.value[id];
  if (!entry) return;
  const max = Math.max(0, entry.quantity);
  const next = Math.max(0, Math.min(max, Math.round(Number(value) || 0)));
  entry.newPartQuantity = next || undefined;
}

function close() {
  emit('update:visible', false);
}

function onConfirm() {
  if (pickedCount.value === 0) return;
  emit(
    'confirm',
    pickedList.value.map(item => ({
      categoryId: item.id,
      quantity: item.quantity,
      newPartQuantity: item.newPartQuantity
    }))
  );
  close();
}
</script>

<template>
  <NModal
    :show="visible"
    preset="card"
    class="cc-modal wo-part-modal"
    :style="modalStyle"
    :bordered="false"
    :segmented="{ content: true, footer: true }"
    @update:show="(v: boolean) => emit('update:visible', v)"
  >
    <template #header>
      <div class="pp-head">
        <span class="pp-head-title">添加部位</span>
        <span v-if="pickedCount" class="cc-mark cc-mark--blue">已选 {{ pickedCount }}</span>
        <div v-if="imageList.length > 0" class="pp-mode-seg" role="tablist" aria-label="选择方式">
          <button
            type="button"
            role="tab"
            :aria-selected="!isImageMode"
            :class="{ on: !isImageMode }"
            @click="switchMode('plain')"
          >
            直接挑选
          </button>
          <button
            type="button"
            role="tab"
            :aria-selected="isImageMode"
            :class="{ on: isImageMode }"
            @click="switchMode('image')"
          >
            对照图片
          </button>
        </div>
        <span class="pp-head-sub">
          {{ isImageMode ? '对照工单图片挑选，已有部位不重复显示' : '已有部位不重复显示，改数量回项目表格' }}
        </span>
      </div>
    </template>

    <div class="pp-body" :class="{ 'is-image': isImageMode }">
      <!-- 看图模式：左侧图片区（缩放 / 拖动 / 缩略图切换） -->
      <div v-if="isImageMode" class="pp-image">
        <div
          ref="stageRef"
          class="pp-stage"
          :class="{ 'is-zoomed': zoom > 1, 'is-dragging': dragging }"
          @wheel.prevent="onStageWheel"
        >
          <template v-if="activeImage">
            <img
              class="pp-stage-img"
              :src="activeImage.url"
              :alt="`工单图片 ${activeImageIndex + 1}`"
              :style="stageImgStyle"
              draggable="false"
              @dblclick="toggleZoom"
              @pointerdown="onPointerDown"
              @pointermove="onPointerMove"
              @pointerup="onPointerUp"
              @pointercancel="onPointerUp"
            />
            <div class="pp-stage-top">
              <span class="pp-stage-count">{{ activeImageIndex + 1 }} / {{ imageList.length }}</span>
              <span v-if="zoom > 1" class="pp-stage-hint">按住拖动平移 · 双击还原</span>
            </div>
            <button
              v-if="imageList.length > 1"
              type="button"
              class="is-prev pp-stage-nav"
              aria-label="上一张"
              title="上一张"
              @click="stepImage(-1)"
            >
              <SvgIcon icon="mdi:chevron-left" class="text-20px" />
            </button>
            <button
              v-if="imageList.length > 1"
              type="button"
              class="pp-stage-nav is-next"
              aria-label="下一张"
              title="下一张"
              @click="stepImage(1)"
            >
              <SvgIcon icon="mdi:chevron-right" class="text-20px" />
            </button>
            <div class="pp-stage-tools" @pointerdown.stop>
              <button type="button" :disabled="zoom <= 1" aria-label="缩小" title="缩小" @click="zoomBy(-0.25)">
                <SvgIcon icon="mdi:minus" class="text-14px" />
              </button>
              <button type="button" class="pp-stage-pct" title="还原为适应大小" @click="setZoom(1)">
                {{ Math.round(zoom * 100) }}%
              </button>
              <button type="button" :disabled="zoom >= 4" aria-label="放大" title="放大" @click="zoomBy(0.25)">
                <SvgIcon icon="mdi:plus" class="text-14px" />
              </button>
            </div>
          </template>
          <div v-else class="pp-image-empty">
            <SvgIcon icon="mdi:image-outline" class="text-28px" />
            <b>工单暂无图片</b>
            <span>可关闭后在右侧上传工单图片，再回来对照图片挑选</span>
            <small>右侧仍可直接挑选部位</small>
          </div>
        </div>
        <div v-if="imageList.length > 1" class="pp-thumbs">
          <button
            v-for="(img, idx) in imageList"
            :key="img.key"
            type="button"
            class="pp-thumb"
            :class="{ active: idx === activeImageIndex }"
            :aria-label="`查看第 ${idx + 1} 张图片`"
            @click="selectImage(idx)"
          >
            <img :src="img.thumb" :alt="`缩略图 ${idx + 1}`" draggable="false" />
            <span>{{ idx + 1 }}</span>
          </button>
        </div>
      </div>

      <!-- 左：搜索 + 部位磁贴 -->
      <div class="pp-left">
        <NInput v-model:value="search" placeholder="搜索部位名 / 别名，如 前杠、机盖" clearable>
          <template #prefix>
            <SvgIcon icon="mdi:magnify" class="text-16px" />
          </template>
        </NInput>

        <div v-if="existingHitName" class="pp-tip">
          <SvgIcon icon="mdi:information-outline" class="text-15px" />
          <span>「{{ existingHitName }}」已在工单中，改数量请回项目表格</span>
        </div>

        <div class="pp-sec-head">
          <span>{{ search.trim() ? '搜索结果' : '全部部位' }} · {{ filteredCategories.length }}</span>
          <span>{{ hasFrequency ? '按本店常用排序' : '按门店模板顺序' }} · 点选加入</span>
        </div>

        <div v-if="filteredCategories.length > 0" class="pp-grid">
          <button
            v-for="c in filteredCategories"
            :key="c.id"
            type="button"
            class="pp-tile"
            :class="{ picked: pickedQtyOf(c.id) > 0, 'is-new': pickedNewOf(c.id) > 0 }"
            @click="pick(c)"
          >
            <span class="pp-tile-top">
              <span class="pp-tile-name" :title="c.name">{{ c.name }}</span>
              <span class="pp-tile-flags">
                <span v-if="pickedNewOf(c.id) > 0" class="pp-tile-new">新件 {{ pickedNewOf(c.id) }}</span>
                <span v-if="pickedQtyOf(c.id) > 0" class="pp-tile-qty">{{ pickedQtyOf(c.id) }}</span>
              </span>
            </span>
            <span class="pp-tile-meta">
              <span class="pp-coef">{{ formatCount(coefficientOf(c.id)) }} 幅</span>
              <span v-if="c.newPartAddition > 0" class="pp-newmark">新件 +{{ formatCount(c.newPartAddition) }}</span>
            </span>
          </button>
        </div>
        <div v-else class="pp-empty">
          <SvgIcon icon="mdi:shape-outline" class="text-22px" />
          <span>{{ emptyText }}</span>
        </div>
      </div>

      <!-- 右：本次已选 -->
      <aside class="pp-right">
        <div class="pp-right-head">
          <b>本次已选</b>
          <span>{{ pickedCount }} 项</span>
        </div>

        <div v-if="pickedCount === 0" class="pp-right-empty">
          <SvgIcon icon="mdi:gesture-tap" class="text-24px" />
          <span>从左侧点选部位加入本次添加</span>
          <small>已选部位可调数量与件数，幅数实时合计</small>
        </div>

        <div v-else class="pp-picked-list">
          <div
            v-for="item in pickedList"
            :key="item.id"
            class="pp-picked"
            :class="{ 'is-new': (item.newPartQuantity || 0) > 0 }"
          >
            <div class="pp-picked-top">
              <span class="pp-picked-name" :title="nameOf(item.id)">{{ nameOf(item.id) }}</span>
              <span class="pp-picked-sum">{{ formatCount(pickedPaintOf(item)) }} 幅</span>
              <button type="button" class="pp-remove" aria-label="移除" title="移除" @click="removePicked(item.id)">
                <SvgIcon icon="mdi:close" class="text-14px" />
              </button>
            </div>

            <div class="pp-picked-ctrl">
              <span class="pp-ctrl-k">数量</span>
              <span class="pp-step">
                <button
                  type="button"
                  :disabled="item.quantity <= 1"
                  aria-label="减少数量"
                  @click="setQuantity(item.id, item.quantity - 1)"
                >
                  <SvgIcon icon="mdi:minus" class="text-13px" />
                </button>
                <span class="cc-num pp-step-val">{{ item.quantity }}</span>
                <button
                  type="button"
                  :disabled="item.quantity >= 99"
                  aria-label="增加数量"
                  @click="setQuantity(item.id, item.quantity + 1)"
                >
                  <SvgIcon icon="mdi:plus" class="text-13px" />
                </button>
              </span>

              <template v-if="newPartAdditionOf(item.id) > 0">
                <button
                  v-if="(item.newPartQuantity || 0) <= 0"
                  type="button"
                  class="pp-new-chip"
                  :aria-label="`设为新件，每件加 ${formatCount(newPartAdditionOf(item.id))} 幅`"
                  @click="setNewPartQuantity(item.id, 1)"
                >
                  ＋新件
                  <i>+{{ formatCount(newPartAdditionOf(item.id)) }}</i>
                </button>
                <span v-else class="pp-new-on">
                  <em>新件</em>
                  <span class="pp-step pp-step--sm">
                    <button
                      type="button"
                      :disabled="(item.newPartQuantity || 0) <= 0"
                      aria-label="减少新件"
                      @click="setNewPartQuantity(item.id, (item.newPartQuantity || 0) - 1)"
                    >
                      <SvgIcon icon="mdi:minus" class="text-12px" />
                    </button>
                    <span class="pp-step-val cc-num">{{ item.newPartQuantity }}</span>
                    <button
                      type="button"
                      :disabled="(item.newPartQuantity || 0) >= item.quantity"
                      aria-label="增加新件"
                      @click="setNewPartQuantity(item.id, (item.newPartQuantity || 0) + 1)"
                    >
                      <SvgIcon icon="mdi:plus" class="text-12px" />
                    </button>
                  </span>
                </span>
              </template>
            </div>
          </div>
        </div>
      </aside>
    </div>

    <template #footer>
      <div class="pp-foot">
        <div class="pp-foot-sum">
          <span class="pp-foot-k">本次合计</span>
          <b class="cc-num">{{ totalPaintText }}</b>
          <span class="pp-foot-u">幅</span>
          <span class="pp-foot-sub">
            已选 {{ pickedCount }} 项
            <b v-if="pickedNewPartCount" class="pp-foot-new">新件 {{ pickedNewPartCount }} 件</b>
          </span>
        </div>
        <div class="pp-foot-actions">
          <NButton @click="close">取消</NButton>
          <NButton type="primary" :disabled="pickedCount === 0" @click="onConfirm">
            {{ pickedCount === 0 ? '确定添加' : `确定添加（${totalPaintText} 幅）` }}
          </NButton>
        </div>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.wo-part-modal :deep(.n-card__content) {
  padding: 0;
}

.pp-head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.pp-head-title {
  color: var(--w-ink);
  font-size: 16px;
  font-weight: 700;
}

.pp-mode-seg {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  height: 32px;
  padding: 2px;
  border-radius: 8px;
  background: var(--w-tag-bg);
  margin-left: 8px;
}

.pp-mode-seg button {
  height: 28px;
  padding: 0 12px;
  border: 0;
  outline: none;
  border-radius: 6px;
  background: transparent;
  color: var(--w-ink3);
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}

.pp-mode-seg button:focus-visible {
  box-shadow: 0 0 0 2px rgba(21, 94, 239, 0.35);
}

.pp-mode-seg button.on {
  background: var(--w-surf);
  color: var(--w-blue-d);
  box-shadow: 0 1px 2px rgba(11, 21, 38, 0.08);
}

.pp-head-sub {
  margin-left: 4px;
  overflow: hidden;
  color: var(--w-ink4);
  font-size: 12px;
  font-weight: 400;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.pp-body {
  display: flex;
  gap: 14px;
  height: 540px;
  padding: 14px 18px;
}

.pp-body.is-image {
  height: 560px;
}

.pp-body.is-image .pp-left {
  flex: 0 0 300px;
}

.pp-body.is-image .pp-grid {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.pp-body.is-image .pp-right {
  flex: 0 0 264px;
}

/* ---- 看图区 ---- */
.pp-image {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.pp-stage {
  position: relative;
  display: flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  min-height: 0;
  overflow: hidden;
  border-radius: 12px;
  background: radial-gradient(circle at 50% 0%, #2a3446 0%, #1a2230 55%, #121821 100%);
  user-select: none;
}

.pp-stage-img {
  display: block;
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  transform-origin: center center;
  transition: transform 0.08s linear;
  will-change: transform;

  .pp-stage.is-dragging & {
    transition: none;
  }
}

.pp-stage-top {
  position: absolute;
  top: 10px;
  left: 10px;
  display: flex;
  align-items: center;
  gap: 8px;
  pointer-events: none;
}

.pp-stage-count {
  display: inline-flex;
  align-items: center;
  height: 24px;
  padding: 0 9px;
  border-radius: 8px;
  background: rgba(11, 16, 24, 0.68);
  color: #fff;
  font-family: var(--w-font-num);
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  backdrop-filter: blur(6px);
}

.pp-stage-hint {
  padding: 3px 8px;
  border-radius: 7px;
  background: rgba(11, 16, 24, 0.52);
  color: rgba(255, 255, 255, 0.76);
  font-size: 11.5px;
}

.pp-stage-nav {
  position: absolute;
  top: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 44px;
  padding: 0;
  border: 0;
  border-radius: 10px;
  background: rgba(11, 16, 24, 0.58);
  color: #fff;
  cursor: pointer;
  transform: translateY(-50%);
  backdrop-filter: blur(6px);
  transition: background 0.14s ease-out;

  &:hover {
    background: rgba(11, 16, 24, 0.8);
  }

  &.is-prev {
    left: 10px;
  }

  &.is-next {
    right: 10px;
  }
}

.pp-stage-tools {
  position: absolute;
  right: 10px;
  bottom: 10px;
  display: inline-flex;
  align-items: center;
  height: 32px;
  overflow: hidden;
  border-radius: 9px;
  background: rgba(11, 16, 24, 0.68);
  backdrop-filter: blur(6px);

  button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 100%;
    padding: 0;
    border: 0;
    background: transparent;
    color: #fff;
    cursor: pointer;

    &:hover:not(:disabled) {
      background: rgba(255, 255, 255, 0.12);
    }

    &:disabled {
      color: rgba(255, 255, 255, 0.34);
      cursor: not-allowed;
    }
  }
}

.pp-stage-pct {
  width: auto !important;
  min-width: 52px;
  padding: 0 4px !important;
  font-family: var(--w-font-num);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.pp-image-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 24px;
  color: rgba(255, 255, 255, 0.56);
  font-size: 12.5px;
  text-align: center;

  b {
    color: rgba(255, 255, 255, 0.9);
    font-size: 14px;
    font-weight: 600;
  }

  small {
    color: rgba(255, 255, 255, 0.42);
    font-size: 11.5px;
  }
}

.pp-thumbs {
  display: flex;
  flex-shrink: 0;
  gap: 6px;
  padding-bottom: 2px;
  overflow-x: auto;
}

.pp-thumb {
  position: relative;
  flex: 0 0 auto;
  width: 56px;
  height: 44px;
  padding: 0;
  overflow: hidden;
  border: 1px solid transparent;
  border-radius: 8px;
  background: var(--w-table-head);
  cursor: pointer;

  img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  span {
    position: absolute;
    right: 3px;
    bottom: 2px;
    padding: 0 4px;
    border-radius: 4px;
    background: rgba(11, 16, 24, 0.62);
    color: #fff;
    font-family: var(--w-font-num);
    font-size: 10px;
    line-height: 1.5;
  }

  &.active {
    border-color: var(--w-blue);
    box-shadow: 0 0 0 2px color-mix(in srgb, var(--w-blue) 22%, transparent);
  }
}

/* ---- 左：搜索 + 磁贴 ---- */
.pp-left {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}

.pp-tip {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 9px;
  margin-top: 8px;
  border-radius: 8px;
  background: var(--w-orange-50);
  color: var(--w-orange-t);
  font-size: 12px;
  line-height: 1.4;
}

.pp-sec-head {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin: 12px 2px 8px;
  color: var(--w-ink4);
  font-size: 12px;

  span:first-child {
    color: var(--w-ink2);
    font-weight: 600;
  }

  span:last-child {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
}

.pp-grid {
  display: grid;
  flex: 1;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  align-content: start;
  gap: 8px;
  min-height: 0;
  padding-right: 2px;
  overflow-y: auto;
}

.pp-tile {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
  min-height: 58px;
  padding: 9px 10px;
  border: 1px solid var(--w-line);
  border-radius: 11px;
  background: var(--w-surf);
  color: var(--w-ink);
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  transition:
    border-color 0.14s ease-out,
    background 0.14s ease-out;

  &:hover {
    border-color: var(--w-blue);
    background: color-mix(in srgb, var(--w-blue) 4%, var(--w-surf));
  }

  &.picked {
    border-color: var(--w-blue);
    background: var(--w-blue-50);

    .pp-tile-name {
      color: var(--w-blue-d);
    }

    .pp-coef {
      color: var(--w-blue-d);
    }
  }
  /* 已选且含新件：整块磁贴橙色高亮，与普通已选一眼区分 */
  &.is-new {
    border-color: var(--w-orange);
    background: var(--w-orange-50);

    .pp-tile-name,
    .pp-coef {
      color: var(--w-orange-t);
    }

    .pp-tile-qty {
      background: var(--w-orange);
    }
  }
}

.pp-tile-flags {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 4px;
}

.pp-tile-new {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  height: 18px;
  padding: 0 5px;
  border-radius: 6px;
  background: var(--w-orange);
  color: var(--w-on-blue);
  font-size: 10.5px;
  font-weight: 700;
  line-height: 1;
  white-space: nowrap;
}

.pp-tile-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}

.pp-tile-name {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  color: var(--w-ink);
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.pp-tile-qty {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 18px;
  padding: 0 5px;
  border-radius: 6px;
  background: var(--w-blue);
  color: var(--w-on-blue);
  font-family: var(--w-font-num);
  font-size: 11px;
  font-weight: 700;
  line-height: 1;
}

.pp-tile-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.pp-coef {
  color: var(--w-ink3);
  font-family: var(--w-font-num);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.pp-newmark {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  height: 17px;
  padding: 0 4px;
  border: 1px solid color-mix(in srgb, var(--w-orange) 45%, transparent);
  border-radius: 5px;
  background: var(--w-orange-50);
  color: var(--w-orange-t);
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
}

.pp-empty {
  display: flex;
  flex: 1;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 0;
  padding: 20px;
  border: 1px dashed var(--w-line2);
  border-radius: 12px;
  color: var(--w-ink4);
  font-size: 12.5px;
  text-align: center;
}

/* ---- 右：本次已选 ---- */
.pp-right {
  display: flex;
  flex: 0 0 292px;
  flex-direction: column;
  min-height: 0;
  border: 1px solid var(--w-line);
  border-radius: 12px;
  background: var(--w-table-head);
}

.pp-right-head {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: space-between;
  padding: 10px 12px;
  border-bottom: 1px solid var(--w-line);

  b {
    color: var(--w-ink);
    font-size: 13px;
    font-weight: 700;
  }

  span {
    color: var(--w-ink3);
    font-size: 12px;
  }
}

.pp-right-empty {
  display: flex;
  flex: 1;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 20px;
  color: var(--w-ink4);
  font-size: 12.5px;
  text-align: center;

  small {
    font-size: 11.5px;
  }
}

.pp-picked-list {
  flex: 1;
  min-height: 0;
  padding: 4px 10px 8px;
  overflow-y: auto;
}

.pp-picked {
  padding: 9px 0 8px;

  & + .pp-picked {
    border-top: 1px solid var(--w-line);
  }

  &.is-new {
    margin: 0 -8px;
    padding: 9px 8px 8px;
    border-radius: 9px;
    background: var(--w-orange-50);
    box-shadow: inset 3px 0 0 var(--w-orange);
  }
}

.pp-picked-top {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.pp-picked-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--w-ink);
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.pp-picked-sum {
  flex: 0 0 auto;
  color: var(--w-ink);
  font-family: var(--w-font-num);
  font-size: 13px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.pp-remove {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--w-ink4);
  cursor: pointer;

  &:hover {
    background: var(--w-tag-bg);
    color: var(--w-red-t);
  }
}

.pp-picked-ctrl {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: 7px;
}

.pp-ctrl-k {
  color: var(--w-ink4);
  font-size: 11.5px;
}

.pp-step {
  display: inline-flex;
  align-items: center;
  height: 28px;
  border: 1px solid var(--w-line2);
  border-radius: 8px;
  background: var(--w-surf);
  overflow: hidden;

  button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 100%;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--w-ink2);
    cursor: pointer;

    &:hover:not(:disabled) {
      background: var(--w-tag-bg);
      color: var(--w-ink);
    }

    &:disabled {
      color: var(--w-line2);
      cursor: not-allowed;
    }
  }
}

.pp-step--sm {
  height: 26px;

  button {
    width: 23px;
  }
}

.pp-step-val {
  min-width: 26px;
  color: var(--w-ink);
  font-size: 12.5px;
  font-weight: 700;
  text-align: center;
}

.pp-new-chip {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 28px;
  padding: 0 8px;
  border: 1px dashed var(--w-orange);
  border-radius: 8px;
  background: var(--w-orange-50);
  color: var(--w-orange-t);
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 700;
  white-space: nowrap;
  cursor: pointer;

  i {
    font-size: 10.5px;
    font-style: normal;
    font-weight: 600;
  }

  &:hover {
    background: color-mix(in srgb, var(--w-orange) 14%, var(--w-orange-50));
  }
}

.pp-new-on {
  display: inline-flex;
  align-items: center;
  gap: 4px;

  em {
    display: inline-flex;
    align-items: center;
    height: 24px;
    padding: 0 7px;
    border-radius: 7px;
    background: var(--w-orange);
    color: var(--w-on-blue);
    font-size: 11.5px;
    font-style: normal;
    font-weight: 700;
    line-height: 1;
    letter-spacing: 0.02em;
    white-space: nowrap;
  }
}

/* ---- 底栏 ---- */
.pp-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.pp-foot-sum {
  display: flex;
  align-items: baseline;
  gap: 4px;
  min-width: 0;
}

.pp-foot-k {
  color: var(--w-ink3);
  font-size: 12.5px;
}

.pp-foot-sum b {
  color: var(--w-blue);
  font-size: 24px;
  font-weight: 700;
  line-height: 1;
}

.pp-foot-u {
  color: var(--w-ink3);
  font-size: 12px;
  font-weight: 600;
}

.pp-foot-sub {
  margin-left: 8px;
  color: var(--w-ink4);
  font-size: 12px;
  white-space: nowrap;
}

.pp-foot-new {
  display: inline-block;
  margin-left: 4px;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--w-orange);
  color: var(--w-on-blue);
  font-size: 11.5px;
  font-weight: 700;
  line-height: 1.5;
}

.pp-foot-actions {
  display: flex;
  flex-shrink: 0;
  gap: 8px;
}
</style>
