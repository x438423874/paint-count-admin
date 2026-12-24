<script setup lang="ts">
import { computed, ref, watch } from 'vue'

/**
 * 清漆 · 照片胶片条（4.6）
 * - 横向滚动，缩略图 74×74、圆角 12、间距 8；首张或选中张加 2px 蓝描边
 * - 每张左下角「图 N」角标
 * - 末尾「＋ 添加」虚线框（可编辑时）
 * - 点击缩略图打开全屏查看器（黑底、关闭 44×44、计数「1 / 3」、底部说明）
 * - 不做「部位 ↔ 图片」来源角标（工单项目表无图片关联字段）
 */
export interface StripImage {
  key: string
  url: string
  thumbUrl?: string
  caption?: string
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
  /** 紧凑尺寸（60px 缩略图），编辑工单等需要给下方内容让位的场景使用 */
  compact?: boolean
}>(), {
  editable: false,
  activeIndex: 0,
  addLabel: '添加',
  viewer: true,
  removable: false,
  compact: false,
})

const emit = defineEmits<{
  (e: 'preview', index: number, image: StripImage): void
  (e: 'add'): void
  (e: 'remove', index: number): void
}>()

const viewerOpen = ref(false)
const viewerIndex = ref(0)

const active = computed(() => {
  if (props.activeIndex >= 0 && props.activeIndex < props.images.length)
    return props.activeIndex
  return 0
})

const current = computed(() => props.images[viewerIndex.value])

function openViewer(index: number) {
  emit('preview', index, props.images[index])
  if (!props.viewer || !props.images.length)
    return
  viewerIndex.value = index
  viewerOpen.value = true
}

function step(delta: number) {
  const len = props.images.length
  if (!len)
    return
  viewerIndex.value = (viewerIndex.value + delta + len) % len
}

watch(viewerOpen, (open) => {
  if (open)
    document.body.classList.add('cc-viewer-open')
  else
    document.body.classList.remove('cc-viewer-open')
})

function closeViewer() {
  viewerOpen.value = false
}
</script>

<template>
  <div class="photo-strip-wrap">
    <div class="photo-strip" :class="{ 'is-compact': compact }">
      <button
        v-for="(img, i) in images"
        :key="img.key"
        type="button"
        class="thumb"
        :class="{ active: i === active }"
        :aria-label="`查看第 ${i + 1} 张图片`"
        @click="openViewer(i)"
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

    <!-- 全屏查看器 -->
    <Teleport to="body">
      <div
        v-if="viewerOpen && current"
        class="cc-viewer"
        role="dialog"
        aria-modal="true"
        aria-label="查看图片"
        @click.self="closeViewer"
      >
        <div class="viewer-top">
          <button type="button" class="viewer-close" aria-label="关闭查看" @click="closeViewer">
            <van-icon name="cross" size="22" />
          </button>
          <span class="v-count">{{ viewerIndex + 1 }} / {{ images.length }}</span>
          <span class="viewer-spacer" />
        </div>
        <div class="viewer-stage" @click.self="closeViewer">
          <button
            v-if="images.length > 1"
            type="button"
            class="viewer-nav prev"
            aria-label="上一张"
            @click.stop="step(-1)"
          >
            <van-icon name="arrow-left" size="20" />
          </button>
          <img :src="current.url" :alt="current.caption || `图 ${viewerIndex + 1}`" class="viewer-img" @click.stop>
          <button
            v-if="images.length > 1"
            type="button"
            class="viewer-nav next"
            aria-label="下一张"
            @click.stop="step(1)"
          >
            <van-icon name="arrow" size="20" />
          </button>
        </div>
        <div class="viewer-cap" @click="closeViewer">
          {{ current.caption || `图 ${viewerIndex + 1}` }}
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

:global(.cc-viewer-open) {
  overflow: hidden;
}

.cc-viewer {
  position: fixed;
  inset: 0;
  z-index: 3000;
  display: flex;
  flex-direction: column;
  background: var(--text-primary);
  color: var(--text-invert);
}

.viewer-top {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: calc(8px + env(safe-area-inset-top)) 10px 0;
}

.viewer-close,
.viewer-nav {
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

.v-count {
  font-family: var(--font-number);
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.5px;
  opacity: 0.9;
  font-variant-numeric: tabular-nums;
}

.viewer-stage {
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 12px;
}

.viewer-img {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  border-radius: 8px;
}

.viewer-nav {
  flex: none;
  background: rgba(255, 255, 255, 0.1);
}

.viewer-cap {
  flex: none;
  padding: 0 20px calc(24px + env(safe-area-inset-bottom));
  text-align: center;
  font-size: 12px;
  color: rgba(255, 255, 255, 0.65);
}
</style>
