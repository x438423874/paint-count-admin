<script setup lang="ts">
import { ref, watch } from 'vue'
import AppEmpty from '@/components/AppEmpty.vue'

export interface CategoryMultiOption {
  id: string
  label: string
}

export interface CategoryMultiSelection {
  id: string
  quantity: number
}

withDefaults(defineProps<{
  options: CategoryMultiOption[]
  title?: string
}>(), {
  title: '选择部位（可多选）',
})

const emit = defineEmits<{
  (e: 'confirm', selections: CategoryMultiSelection[]): void
}>()

/**
 * 部位多选弹层（添加部位）
 *
 * 勾选行内直接显示数量步进器，选部位的同时定数量，省去逐行二次调整。
 * 每次打开重置勾选，确认时返回勾选的 id 与数量列表。
 */
const show = defineModel<boolean>('show', { default: false })

const checked = ref<string[]>([])
const quantities = ref<Record<string, number>>({})

// 每次打开重置勾选
watch(show, (v) => {
  if (v) {
    checked.value = []
    quantities.value = {}
  }
})

function isChecked(id: string) {
  return checked.value.includes(id)
}

function toggle(id: string) {
  const idx = checked.value.indexOf(id)
  if (idx >= 0) {
    checked.value.splice(idx, 1)
    delete quantities.value[id]
  }
  else {
    checked.value.push(id)
    quantities.value[id] = 1
  }
}

function setQuantity(id: string, value: string | number) {
  quantities.value[id] = Math.max(1, Number(value) || 1)
}

function onConfirm() {
  if (checked.value.length === 0)
    return
  emit('confirm', checked.value.map(id => ({ id, quantity: quantities.value[id] || 1 })))
  show.value = false
}
</script>

<template>
  <van-popup
    v-model:show="show"
    position="bottom"
    :style="{ borderTopLeftRadius: '24px', borderTopRightRadius: '24px' }"
  >
    <div class="category-multi-picker">
      <div class="cmp-grab" />
      <div class="cmp-head">
        <h3>{{ title }}</h3>
        <span class="cmp-count">已选 {{ checked.length }}</span>
      </div>
      <div class="cmp-list">
        <div
          v-for="opt in options"
          :key="opt.id"
          class="cmp-row"
          :class="{ on: isChecked(opt.id) }"
          role="button"
          tabindex="0"
          :aria-pressed="isChecked(opt.id)"
          @click="toggle(opt.id)"
          @keydown.enter.prevent="toggle(opt.id)"
        >
          <span class="cmp-check" :class="{ on: isChecked(opt.id) }">
            <van-icon v-if="isChecked(opt.id)" name="success" size="13" />
          </span>
          <span class="cmp-label">{{ opt.label }}</span>
          <span v-if="isChecked(opt.id)" class="cmp-qty" @click.stop>
            <van-stepper
              :model-value="quantities[opt.id]"
              min="1"
              input-width="34px"
              button-size="28px"
              @change="(v: string | number) => setQuantity(opt.id, v)"
            />
          </span>
        </div>
        <AppEmpty v-if="options.length === 0" description="暂无可选部位" />
      </div>
      <div class="cmp-foot">
        <button type="button" class="cc-btn sec" @click="show = false">
          取消
        </button>
        <button type="button" class="cc-btn" :disabled="checked.length === 0" @click="onConfirm">
          确定{{ checked.length ? `（${checked.length}）` : '' }}
        </button>
      </div>
    </div>
  </van-popup>
</template>

<style lang="less" scoped>
.category-multi-picker {
  display: flex;
  flex-direction: column;
  max-height: 84vh;
  background: var(--color-surface);
  padding-bottom: calc(10px + env(safe-area-inset-bottom));
}

.cmp-grab {
  flex: none;
  width: 36px;
  height: 4px;
  margin: 8px auto 6px;
  border-radius: 2px;
  background: var(--color-border-strong);
}

.cmp-head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 4px 16px 10px;

  h3 {
    margin: 0;
    font-size: 17px;
    font-weight: 700;
    color: var(--text-primary);
  }

  .cmp-count {
    flex: none;
    font-size: 12px;
    color: var(--text-secondary);
  }
}

.cmp-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 0 16px;
  scrollbar-width: none;

  &::-webkit-scrollbar {
    display: none;
  }
}

.cmp-row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 56px;
  padding: 8px 0;
  border-bottom: 1px solid var(--neutral-100);
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;

  &:last-of-type {
    border-bottom: 0;
  }
}

.cmp-check {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: 1.5px solid var(--color-border-strong);
  border-radius: 7px;
  background: var(--color-surface);
  color: var(--text-invert);
  transition:
    background 0.12s ease,
    border-color 0.12s ease;

  &.on {
    border-color: var(--signal-action);
    background: var(--signal-action);
  }
}

.cmp-label {
  flex: 1;
  min-width: 0;
  font-size: 14.5px;
  font-weight: 500;
  color: var(--text-primary);
  line-height: 1.4;
}

.cmp-qty {
  flex: none;
  margin-left: auto;
}

.cmp-foot {
  flex: none;
  display: flex;
  gap: 10px;
  padding: 10px 16px 0;

  .cc-btn {
    flex: 1;
    height: 48px;
    font-size: 15px;
  }

  .cc-btn.sec {
    flex: 0 0 100px;
  }
}
</style>
