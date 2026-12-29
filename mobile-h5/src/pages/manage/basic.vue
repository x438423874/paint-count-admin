<script setup lang="ts">
import BasicCategoryPanel from '@/components/manage/BasicCategoryPanel.vue'
import SpecialPaintPanel from '@/components/manage/SpecialPaintPanel.vue'
import TemplatePanel from '@/components/manage/TemplatePanel.vue'

const tab = ref<'category' | 'paint' | 'template'>('category')
const mountedTabs = reactive({ category: true, paint: false, template: false })

watch(tab, (v) => {
  mountedTabs[v] = true
})
</script>

<template>
  <div class="manage-basic-page mbp">
    <div class="seg top-seg">
      <button type="button" class="seg-btn" :class="{ on: tab === 'category' }" @click="tab = 'category'">
        部位管理
      </button>
      <button type="button" class="seg-btn" :class="{ on: tab === 'paint' }" @click="tab = 'paint'">
        特殊车漆
      </button>
      <button type="button" class="seg-btn" :class="{ on: tab === 'template' }" @click="tab = 'template'">
        标准模板
      </button>
    </div>

    <BasicCategoryPanel v-if="mountedTabs.category" v-show="tab === 'category'" />
    <SpecialPaintPanel v-if="mountedTabs.paint" v-show="tab === 'paint'" />
    <TemplatePanel v-if="mountedTabs.template" v-show="tab === 'template'" />
  </div>
</template>

<!-- 三个管理子面板共用表单/工具条样式（统一限定在 .mbp 下） -->
<style lang="less">
.mbp {
  padding: 12px 14px calc(28px + env(safe-area-inset-bottom));
  display: flex;
  flex-direction: column;
  gap: 12px;

  .top-seg {
    flex: none;
  }

  .panel {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .bar {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .search-box {
    flex: 1;
    display: flex;
    align-items: center;
    gap: 8px;
    height: 44px;
    padding: 0 12px;
    background: var(--color-surface);
    border: 1px solid var(--color-border);
    border-radius: 12px;
    color: var(--text-tertiary);

    &.sm {
      height: 40px;
    }

    input {
      flex: 1;
      min-width: 0;
      border: 0;
      outline: 0;
      background: transparent;
      font-size: 13.5px;
      color: var(--text-primary);
    }
  }

  .tpl-filter {
    flex: 1;
    min-width: 0;
    height: 44px;
    padding: 0 12px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    background: var(--color-surface);
    border: 1px solid var(--color-border);
    border-radius: 12px;
    font-size: 13.5px;
    font-weight: 600;
    color: var(--text-primary);
    text-align: left;
  }

  .count-line {
    font-size: 12px;
    color: var(--text-secondary);
    padding-left: 2px;
  }

  .form-body {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .fld {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .f-label {
    font-size: 13px;
    font-weight: 600;
    color: var(--text-secondary);
  }

  .req {
    color: var(--signal-danger);
    font-style: normal;
    margin-left: 2px;
  }

  .f-in {
    width: 100%;
    height: 46px;
    padding: 0 12px;
    border: 1px solid var(--color-border);
    border-radius: 12px;
    font-size: 14.5px;
    color: var(--text-primary);
    outline: 0;
    background: var(--color-surface);

    &:focus {
      border-color: var(--signal-action);
    }
  }

  .f-tip {
    font-size: 11.5px;
    color: var(--text-tertiary);
    line-height: 1.45;
  }

  .pick-btn {
    width: 100%;
    height: 46px;
    padding: 0 12px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    border: 1px solid var(--color-border);
    border-radius: 12px;
    background: var(--color-surface);
    font-size: 14px;
    color: var(--text-primary);
    text-align: left;

    &:disabled {
      background: var(--color-surface-alt);
      color: var(--text-secondary);
    }

    .ph {
      color: var(--text-tertiary);
    }
  }
}
</style>
