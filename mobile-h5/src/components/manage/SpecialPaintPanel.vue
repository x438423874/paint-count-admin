<script setup lang="ts">
import { showConfirmDialog, showNotify } from 'vant'
import AppEmpty from '@/components/AppEmpty.vue'
import AppSheet from '@/components/AppSheet.vue'
import PopupPicker from '@/components/PopupPicker.vue'
import {
  createSpecialPaint,
  deleteSpecialPaint,
  fetchSpecialPaints,
  fetchTemplates,
  updateSpecialPaint,
} from '@/api/admin'
import type { AdminSpecialPaint, AdminTemplate } from '@/api/admin'

const list = ref<AdminSpecialPaint[]>([])
const templates = ref<AdminTemplate[]>([])
const loading = ref(false)
const filterTemplateId = ref('')

const filtered = computed(() => {
  if (!filterTemplateId.value)
    return list.value
  return list.value.filter(s => s.templateId === filterTemplateId.value)
})

const templateColumns = computed(() =>
  templates.value.map(t => ({ text: t.name, value: t.id })),
)

const filterColumns = computed(() => [
  { text: '全部模板', value: '' },
  ...templateColumns.value,
])

function templateName(id?: string | null) {
  if (!id)
    return '未关联模板'
  return templates.value.find(t => t.id === id)?.name || '未知模板'
}

async function load() {
  loading.value = true
  try {
    const [spRes, tplRes] = await Promise.all([fetchSpecialPaints(), fetchTemplates()])
    list.value = spRes || []
    templates.value = tplRes || []
  }
  catch (e: any) {
    showNotify({ type: 'danger', message: e?.message || '特殊车漆加载失败' })
  }
  finally {
    loading.value = false
  }
}

// ==================== 新增 / 编辑 ====================
const sheetShow = ref(false)
const showTplPicker = ref(false)
const showFilterPicker = ref(false)
const saving = ref(false)
const editingId = ref('')
const form = reactive({
  templateId: '',
  name: '',
  multiplier: '1.6',
  description: '',
  isActive: true,
})

function openCreate() {
  editingId.value = ''
  form.templateId = filterTemplateId.value || templates.value[0]?.id || ''
  form.name = ''
  form.multiplier = '1.6'
  form.description = ''
  form.isActive = true
  sheetShow.value = true
}

function openEdit(s: AdminSpecialPaint) {
  editingId.value = s.id
  form.templateId = s.templateId || ''
  form.name = s.name
  form.multiplier = String(Number(s.multiplier ?? 1))
  form.description = s.description || ''
  form.isActive = s.isActive !== false
  sheetShow.value = true
}

async function onSave() {
  const name = form.name.trim()
  const mult = Number(form.multiplier)
  if (!editingId.value && !form.templateId) {
    showNotify({ type: 'warning', message: '请选择所属模板' })
    return
  }
  if (!name) {
    showNotify({ type: 'warning', message: '请填写车漆名称' })
    return
  }
  if (!Number.isFinite(mult) || mult <= 0) {
    showNotify({ type: 'warning', message: '倍数需大于 0，如 1.6' })
    return
  }
  saving.value = true
  try {
    if (editingId.value) {
      await updateSpecialPaint({
        id: editingId.value,
        name,
        multiplier: mult,
        description: form.description.trim() || undefined,
        isActive: form.isActive,
      })
    }
    else {
      await createSpecialPaint({
        templateId: form.templateId,
        name,
        multiplier: mult,
        description: form.description.trim() || undefined,
        isActive: form.isActive,
      })
    }
    showNotify({ type: 'success', message: '已保存' })
    sheetShow.value = false
    await load()
  }
  catch (e: any) {
    showNotify({ type: 'danger', message: e?.message || '保存失败' })
  }
  finally {
    saving.value = false
  }
}

function onDelete(s: AdminSpecialPaint) {
  showConfirmDialog({
    title: '删除特殊车漆',
    message: `确定删除「${s.name}（×${Number(s.multiplier)}）」？若已被模板或工单引用可能无法删除。`,
    confirmButtonColor: '#dc2626',
  }).then(async () => {
    try {
      await deleteSpecialPaint(s.id)
      showNotify({ type: 'success', message: '已删除' })
      await load()
    }
    catch (e: any) {
      showNotify({ type: 'danger', message: e?.message || '删除失败' })
    }
  }).catch(() => {})
}

onMounted(load)
</script>

<template>
  <div class="panel">
    <div class="bar">
      <button type="button" class="tpl-filter" @click="showFilterPicker = true">
        <span class="van-ellipsis">{{ filterTemplateId ? templateName(filterTemplateId) : '全部模板' }}</span>
        <van-icon name="arrow-down" size="13" />
      </button>
      <button type="button" class="cc-btn xs" @click="openCreate">
        ＋ 新增车漆
      </button>
    </div>
    <div class="count-line">
      特殊车漆按模板归属 · 共 {{ filtered.length }} 条<span v-if="loading"> · 加载中…</span>
    </div>

    <div v-if="filtered.length === 0" class="cc-card">
      <AppEmpty icon="brush-o" description="暂无特殊车漆" hint="可点击右上角「新增车漆」创建" />
    </div>
    <div v-else class="cards">
      <div v-for="s in filtered" :key="s.id" class="cc-card sp-card">
        <div class="sp-head">
          <div class="sp-name">
            {{ s.name }}
            <span v-if="!s.isActive" class="off-tag">停用</span>
          </div>
          <span class="mult-badge cc-num">×{{ Number(s.multiplier) }}</span>
        </div>
        <div class="sp-tpl">
          所属模板：{{ templateName(s.templateId) }}
        </div>
        <div v-if="s.description" class="sp-desc">
          {{ s.description }}
        </div>
        <div class="sp-ops">
          <button type="button" class="cc-btn sec xs" @click="openEdit(s)">
            编辑
          </button>
          <button type="button" class="cc-btn danger-text xs" @click="onDelete(s)">
            删除
          </button>
        </div>
      </div>
    </div>

    <AppSheet v-model:show="sheetShow" :title="editingId ? '编辑特殊车漆' : '新增特殊车漆'">
      <div class="form-body">
        <div class="fld">
          <span class="f-label">所属模板<i class="req">*</i></span>
          <button
            type="button"
            class="pick-btn"
            :disabled="!!editingId"
            @click="!editingId && (showTplPicker = true)"
          >
            <span :class="{ ph: !form.templateId }">{{ form.templateId ? templateName(form.templateId) : '请选择模板' }}</span>
            <van-icon v-if="!editingId" name="arrow" size="14" />
          </button>
          <span v-if="editingId" class="f-tip">编辑时不可变更所属模板</span>
        </div>
        <label class="fld">
          <span class="f-label">车漆名称<i class="req">*</i></span>
          <input v-model="form.name" class="f-in" type="text" placeholder="如：哑光漆 / 珠光漆">
        </label>
        <label class="fld">
          <span class="f-label">倍数<i class="req">*</i></span>
          <input v-model="form.multiplier" class="f-in" type="number" inputmode="decimal" step="0.1" placeholder="如 1.6">
          <span class="f-tip">工单幅数 × 该倍数，例如 1.6 表示 1.6 倍</span>
        </label>
        <label class="fld">
          <span class="f-label">说明（选填）</span>
          <input v-model="form.description" class="f-in" type="text" placeholder="补充说明">
        </label>
        <div class="switch-row">
          <span class="f-label">启用状态</span>
          <van-switch v-model="form.isActive" size="22" />
        </div>
      </div>
      <template #footer>
        <button type="button" class="cc-btn sec" @click="sheetShow = false">
          取消
        </button>
        <button type="button" class="cc-btn" :disabled="saving" @click="onSave">
          {{ saving ? '保存中…' : '保存' }}
        </button>
      </template>
    </AppSheet>

    <PopupPicker
      v-model:show="showTplPicker"
      :columns="templateColumns"
      :model-value="form.templateId"
      title="选择所属模板"
      @confirm="v => (form.templateId = v)"
    />
    <PopupPicker
      v-model:show="showFilterPicker"
      :columns="filterColumns"
      :model-value="filterTemplateId"
      title="按模板筛选"
      @confirm="v => (filterTemplateId = v)"
    />
  </div>
</template>

<style scoped lang="less">
.cards {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}

.sp-card {
  display: flex;
  flex-direction: column;
  gap: 6px;

  .sp-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }

  .sp-name {
    font-size: 15px;
    font-weight: 700;
    color: var(--text-primary);
    display: flex;
    align-items: center;
    gap: 4px;
    flex-wrap: wrap;
  }

  .off-tag {
    font-size: 10px;
    padding: 1px 5px;
    border-radius: 4px;
    background: var(--neutral-100);
    color: var(--text-tertiary);
  }

  .mult-badge {
    font-size: 14px;
    font-weight: 700;
    color: var(--signal-action-press);
    background: var(--signal-action-bg);
    padding: 2px 7px;
    border-radius: 8px;
    flex: none;
  }

  .sp-tpl {
    font-size: 11px;
    color: var(--text-tertiary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .sp-desc {
    font-size: 11.5px;
    color: var(--text-secondary);
  }

  .sp-ops {
    margin-top: 4px;
    display: flex;
    gap: 8px;
  }
}

.switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;

  .f-label {
    font-size: 13px;
    font-weight: 600;
    color: var(--text-secondary);
  }
}
</style>
