<script setup lang="ts">
import { showConfirmDialog, showNotify } from 'vant'
import AppEmpty from '@/components/AppEmpty.vue'
import AppSheet from '@/components/AppSheet.vue'
import {
  createTemplate,
  deleteTemplate,
  fetchCategoriesAdmin,
  fetchTemplateDetail,
  fetchTemplates,
  updateTemplate,
} from '@/api/admin'
import type { AdminCategory, AdminTemplate } from '@/api/admin'

interface DraftItem {
  categoryId: string
  name: string
  code: string
  coefficient: string
  newPartAddition: string
  alias: string
  specialPaintId?: string | null
}

const templates = ref<AdminTemplate[]>([])
const categories = ref<AdminCategory[]>([])
const loading = ref(false)

async function load() {
  loading.value = true
  try {
    const [tplRes, catRes] = await Promise.all([fetchTemplates(), fetchCategoriesAdmin()])
    templates.value = tplRes || []
    categories.value = catRes || []
  }
  catch (e: any) {
    showNotify({ type: 'danger', message: e?.message || '模板加载失败' })
  }
  finally {
    loading.value = false
  }
}

// ==================== 基础信息（只改元数据，不动明细） ====================
const metaShow = ref(false)
const metaSaving = ref(false)
const metaForm = reactive({
  id: '',
  name: '',
  version: '',
  description: '',
  isActive: true,
})

function openCreate() {
  metaForm.id = ''
  metaForm.name = ''
  metaForm.version = ''
  metaForm.description = ''
  metaForm.isActive = true
  metaShow.value = true
}

function openMeta(t: AdminTemplate) {
  metaForm.id = t.id
  metaForm.name = t.name
  metaForm.version = t.version || ''
  metaForm.description = t.description || ''
  metaForm.isActive = t.isActive !== false
  metaShow.value = true
}

async function saveMeta() {
  const name = metaForm.name.trim()
  if (!name) {
    showNotify({ type: 'warning', message: '请填写模板名称' })
    return
  }
  metaSaving.value = true
  try {
    if (metaForm.id) {
      // 不传 items，后端不会替换明细，也不会触发门店快照同步
      await updateTemplate({
        id: metaForm.id,
        name,
        version: metaForm.version.trim() || undefined,
        description: metaForm.description.trim() || undefined,
        isActive: metaForm.isActive,
      })
      showNotify({ type: 'success', message: '模板信息已保存' })
    }
    else {
      await createTemplate({
        name,
        version: metaForm.version.trim() || undefined,
        description: metaForm.description.trim() || undefined,
      })
      showNotify({ type: 'success', message: '模板已创建，可继续添加部位系数' })
    }
    metaShow.value = false
    await load()
  }
  catch (e: any) {
    showNotify({ type: 'danger', message: e?.message || '保存失败' })
  }
  finally {
    metaSaving.value = false
  }
}

function onDelete(t: AdminTemplate) {
  if (t._count?.shops) {
    showNotify({ type: 'warning', message: `该模板已被 ${t._count.shops} 个门店使用，请先在门店设置中更换模板` })
    return
  }
  showConfirmDialog({
    title: '删除标准模板',
    message: `确定删除「${t.name}」及其全部系数明细？`,
    confirmButtonColor: '#dc2626',
  }).then(async () => {
    try {
      await deleteTemplate(t.id)
      showNotify({ type: 'success', message: '已删除模板' })
      await load()
    }
    catch (e: any) {
      showNotify({ type: 'danger', message: e?.message || '删除失败' })
    }
  }).catch(() => {})
}

// ==================== 明细 / 系数编辑 ====================
const itemsShow = ref(false)
const itemsLoading = ref(false)
const itemsSaving = ref(false)
const curTemplateId = ref('')
const curTemplateName = ref('')
const curTemplateDesc = ref('')
const curTemplateVersion = ref('')
const curShopCount = ref(0)
const draftItems = ref<DraftItem[]>([])
const itemKeyword = ref('')

const filteredDraft = computed(() => {
  const kw = itemKeyword.value.trim().toLowerCase()
  if (!kw)
    return draftItems.value
  return draftItems.value.filter(i =>
    i.name.toLowerCase().includes(kw)
    || i.code.toLowerCase().includes(kw)
    || i.alias.toLowerCase().includes(kw),
  )
})

async function openItems(t: AdminTemplate) {
  curTemplateId.value = t.id
  curTemplateName.value = t.name
  curShopCount.value = t._count?.shops || 0
  itemKeyword.value = ''
  itemsShow.value = true
  itemsLoading.value = true
  try {
    const det = await fetchTemplateDetail(t.id)
    curTemplateDesc.value = det.description || ''
    curTemplateVersion.value = det.version || ''
    draftItems.value = (det.items || []).map(it => ({
      categoryId: it.categoryId,
      name: it.category?.name || '未知部位',
      code: it.category?.code || '',
      coefficient: String(Number(it.coefficient ?? 0)),
      newPartAddition: String(Number(it.newPartAddition ?? 0)),
      alias: it.alias || '',
      specialPaintId: it.specialPaintId || null,
    }))
  }
  catch (e: any) {
    showNotify({ type: 'danger', message: e?.message || '明细加载失败' })
    itemsShow.value = false
  }
  finally {
    itemsLoading.value = false
  }
}

function removeItem(catId: string) {
  draftItems.value = draftItems.value.filter(i => i.categoryId !== catId)
}

// 添加部位（多选）
const addShow = ref(false)
const addChecked = ref<string[]>([])
const addKeyword = ref('')

const addCandidates = computed(() => {
  const used = new Set(draftItems.value.map(i => i.categoryId))
  const kw = addKeyword.value.trim().toLowerCase()
  return categories.value
    .filter(c => !used.has(c.id))
    .filter(c => !kw || c.name.toLowerCase().includes(kw) || (c.code || '').toLowerCase().includes(kw))
})

function openAddItems() {
  addChecked.value = []
  addKeyword.value = ''
  addShow.value = true
}

function toggleAddCheck(id: string) {
  if (addChecked.value.includes(id))
    addChecked.value = addChecked.value.filter(x => x !== id)
  else
    addChecked.value = [...addChecked.value, id]
}

function confirmAddItems() {
  const chosen = categories.value.filter(c => addChecked.value.includes(c.id))
  const extra: DraftItem[] = chosen.map(c => ({
    categoryId: c.id,
    name: c.name,
    code: c.code,
    coefficient: '1',
    newPartAddition: '0',
    alias: '',
    specialPaintId: null,
  }))
  draftItems.value = [...draftItems.value, ...extra]
  addShow.value = false
}

async function saveItems() {
  if (draftItems.value.some(i => !(Number(i.coefficient) >= 0) || !(Number(i.newPartAddition) >= 0))) {
    showNotify({ type: 'warning', message: '系数与新件加成需为不小于 0 的数字' })
    return
  }
  // 去重保护
  const ids = draftItems.value.map(i => i.categoryId)
  if (new Set(ids).size !== ids.length) {
    showNotify({ type: 'warning', message: '存在重复的部位，请先移除重复项' })
    return
  }
  const countTip = curShopCount.value > 0
    ? `\n当前有 ${curShopCount.value} 个门店正在使用此模板，保存后这些门店的幅数标准快照会同步更新（已建工单不回溯）。`
    : '\n当前暂无门店引用此模板，保存后仅更新模板明细。'
  showConfirmDialog({
    title: '保存并同步模板系数？',
    message: `本次共 ${draftItems.value.length} 个部位。${countTip}`,
    confirmButtonText: '确认保存',
  }).then(async () => {
    itemsSaving.value = true
    try {
      await updateTemplate({
        id: curTemplateId.value,
        name: curTemplateName.value,
        description: curTemplateDesc.value || undefined,
        version: curTemplateVersion.value || undefined,
        items: draftItems.value.map(i => ({
          categoryId: i.categoryId,
          coefficient: Number(i.coefficient) || 0,
          newPartAddition: Number(i.newPartAddition) || 0,
          alias: i.alias.trim() || undefined,
          specialPaintId: i.specialPaintId || undefined,
        })),
      })
      showNotify({ type: 'success', message: '模板系数已保存并同步' })
      itemsShow.value = false
      await load()
    }
    catch (e: any) {
      showNotify({ type: 'danger', message: e?.message || '保存失败' })
    }
    finally {
      itemsSaving.value = false
    }
  }).catch(() => {})
}

onMounted(load)
</script>

<template>
  <div class="panel">
    <div class="bar tpl-bar">
      <span class="tpl-count">共 {{ templates.length }} 套标准模板</span>
      <button type="button" class="cc-btn xs" @click="openCreate">
        ＋ 新建模板
      </button>
    </div>

    <div class="cc-hint-strip tip-strip">
      <van-icon name="info-o" class="cc-info-ico" />
      <span>改「基础信息」不影响门店；改「部位系数」保存后会同步引用该模板的门店标准。</span>
    </div>

    <div v-if="templates.length === 0" class="cc-card">
      <AppEmpty icon="notes-o" description="暂无标准模板" hint="点击右上角「新建模板」创建" />
    </div>
    <div v-else class="cards-col">
      <div v-for="t in templates" :key="t.id" class="cc-card tpl-card">
        <div class="t-head">
          <div class="t-title">
            {{ t.name }}
            <span v-if="t.version" class="ver">v{{ t.version }}</span>
          </div>
          <span class="st" :class="{ off: !t.isActive }">{{ t.isActive ? '启用' : '停用' }}</span>
        </div>
        <div v-if="t.description" class="t-desc">
          {{ t.description }}
        </div>
        <div class="t-meta">
          <span>{{ t._count?.items ?? '—' }} 个部位</span>
          <span class="dot">·</span>
          <span>{{ t._count?.shops ?? 0 }} 家门店引用</span>
        </div>
        <div class="t-ops">
          <button type="button" class="cc-btn ghost xs main-op" @click="openItems(t)">
            部位系数明细
          </button>
          <button type="button" class="cc-btn sec xs" @click="openMeta(t)">
            基础信息
          </button>
          <button type="button" class="cc-btn sec xs icon-del" :class="{ dim: (t._count?.shops || 0) > 0 }" aria-label="删除" @click="onDelete(t)">
            <van-icon name="delete-o" size="15" />
          </button>
        </div>
      </div>
    </div>

    <!-- 基础信息弹层 -->
    <AppSheet v-model:show="metaShow" :title="metaForm.id ? '编辑模板信息' : '新建标准模板'">
      <div class="form-body">
        <label class="fld">
          <span class="f-label">模板名称<i class="req">*</i></span>
          <input v-model="metaForm.name" class="f-in" type="text" placeholder="如：佛山瑞华比亚迪标准">
        </label>
        <label class="fld">
          <span class="f-label">版本号</span>
          <input v-model="metaForm.version" class="f-in" type="text" placeholder="如：1.0">
        </label>
        <label class="fld">
          <span class="f-label">说明</span>
          <input v-model="metaForm.description" class="f-in" type="text" placeholder="模板用途说明">
        </label>
        <div v-if="metaForm.id" class="switch-row">
          <span class="f-label">是否启用</span>
          <van-switch v-model="metaForm.isActive" size="22" />
        </div>
        <p v-if="!metaForm.id" class="f-tip">
          创建后回到列表点「部位系数明细」添加部位及系数。
        </p>
      </div>
      <template #footer>
        <button type="button" class="cc-btn sec" @click="metaShow = false">
          取消
        </button>
        <button type="button" class="cc-btn" :disabled="metaSaving" @click="saveMeta">
          {{ metaSaving ? '保存中…' : '保存' }}
        </button>
      </template>
    </AppSheet>

    <!-- 明细系数编辑弹层 -->
    <AppSheet v-model:show="itemsShow" :title="`部位系数 - ${curTemplateName}`">
      <div class="items-body">
        <div class="cc-hint-strip">
          <van-icon name="warning-o" class="cc-info-ico" />
          <span>保存会整体替换模板明细{{ curShopCount > 0 ? `并同步刷新 ${curShopCount} 家引用门店的标准快照` : '' }}（不回溯已建工单）。</span>
        </div>
        <div class="items-bar">
          <div class="search-box sm">
            <van-icon name="search" size="14" />
            <input v-model="itemKeyword" type="search" placeholder="搜索当前部位">
          </div>
          <button type="button" class="cc-btn sec xs" @click="openAddItems">
            ＋ 部位
          </button>
        </div>
        <div class="items-count">
          共 {{ draftItems.length }} 项 · 已显示 {{ filteredDraft.length }} 项
        </div>

        <div v-if="itemsLoading" class="loading-line">
          <van-loading size="18">
            加载明细…
          </van-loading>
        </div>
        <div v-else-if="filteredDraft.length === 0" class="empty-mini">
          {{ draftItems.length === 0 ? '暂无明细，点右上角「＋ 部位」添加' : '没有匹配的明细' }}
        </div>
        <div v-else class="draft-list">
          <div v-for="it in filteredDraft" :key="it.categoryId" class="draft-row">
            <div class="d-top">
              <div class="d-name">
                {{ it.name }}<span class="d-code">{{ it.code }}</span>
              </div>
              <button type="button" class="d-del" aria-label="移除部位" @click="removeItem(it.categoryId)">
                <van-icon name="cross" size="14" />
              </button>
            </div>
            <div class="d-inputs">
              <label class="d-in">
                <span>系数</span>
                <input v-model="it.coefficient" type="number" inputmode="decimal" step="0.01">
              </label>
              <label class="d-in">
                <span>新件加成</span>
                <input v-model="it.newPartAddition" type="number" inputmode="decimal" step="0.01">
              </label>
              <label class="d-in">
                <span>别名(选填)</span>
                <input v-model="it.alias" type="text" placeholder="别名">
              </label>
            </div>
          </div>
        </div>
      </div>
      <template #footer>
        <button type="button" class="cc-btn sec" @click="itemsShow = false">
          关闭
        </button>
        <button type="button" class="cc-btn" :disabled="itemsSaving || itemsLoading" @click="saveItems">
          {{ itemsSaving ? '保存同步中…' : '保存全部明细' }}
        </button>
      </template>
    </AppSheet>

    <!-- 添加部位多选弹层 -->
    <AppSheet v-model:show="addShow" title="添加部位到模板">
      <div class="items-body">
        <div class="search-box sm">
          <van-icon name="search" size="14" />
          <input v-model="addKeyword" type="search" placeholder="搜索可添加部位">
        </div>
        <div v-if="addCandidates.length === 0" class="empty-mini">
          没有可添加的部位（全部已添加或无匹配）
        </div>
        <div class="cc-list-card pick-list">
          <button
            v-for="c in addCandidates"
            :key="c.id"
            type="button"
            class="cc-list-row"
            @click="toggleAddCheck(c.id)"
          >
            <span class="pick-name">{{ c.name }}<small>{{ c.code }}</small></span>
            <van-checkbox :model-value="addChecked.includes(c.id)" shape="square" @click.stop="toggleAddCheck(c.id)" />
          </button>
        </div>
      </div>
      <template #footer>
        <button type="button" class="cc-btn sec" @click="addShow = false">
          取消
        </button>
        <button type="button" class="cc-btn" :disabled="addChecked.length === 0" @click="confirmAddItems">
          添加 ({{ addChecked.length }})
        </button>
      </template>
    </AppSheet>
  </div>
</template>

<style scoped lang="less">
.tpl-bar {
  justify-content: space-between;

  .tpl-count {
    font-size: 12.5px;
    color: var(--text-secondary);
    font-weight: 600;
  }
}

.tip-strip {
  font-size: 11.5px;
  line-height: 1.5;
}

.cards-col {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.tpl-card {
  .t-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
  }

  .t-title {
    font-size: 15px;
    font-weight: 700;
    color: var(--text-primary);
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;

    .ver {
      font-size: 11px;
      font-weight: 500;
      color: var(--text-tertiary);
    }
  }

  .st {
    flex: none;
    font-size: 11px;
    font-weight: 600;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--signal-done-bg);
    color: var(--signal-done-text);

    &.off {
      background: var(--neutral-100);
      color: var(--text-tertiary);
    }
  }

  .t-desc {
    margin-top: 6px;
    font-size: 12px;
    color: var(--text-secondary);
    line-height: 1.45;
  }

  .t-meta {
    margin-top: 8px;
    font-size: 11.5px;
    color: var(--text-tertiary);
    display: flex;
    gap: 6px;
  }

  .t-ops {
    margin-top: 12px;
    display: flex;
    gap: 8px;

    .main-op {
      flex: 1;
    }

    .icon-del {
      width: 44px;
      padding: 0;
    }
  }
}

.dim {
  opacity: 0.55;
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

.items-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.items-bar {
  display: flex;
  align-items: center;
  gap: 10px;

  .search-box {
    flex: 1;
  }
}

.items-count {
  font-size: 11.5px;
  color: var(--text-tertiary);
}

.loading-line {
  display: flex;
  justify-content: center;
  padding: 30px 0;
}

.empty-mini {
  text-align: center;
  padding: 24px 8px;
  font-size: 13px;
  color: var(--text-tertiary);
}

.draft-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.draft-row {
  background: var(--color-surface-alt);
  border: 1px solid var(--color-border);
  border-radius: 12px;
  padding: 10px 12px;

  .d-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .d-name {
    font-size: 13.5px;
    font-weight: 600;
    color: var(--text-primary);

    .d-code {
      margin-left: 6px;
      font-size: 11px;
      font-weight: 400;
      color: var(--text-tertiary);
    }
  }

  .d-del {
    width: 30px;
    height: 30px;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: 8px;
    background: transparent;
    color: var(--text-tertiary);
  }

  .d-inputs {
    margin-top: 8px;
    display: grid;
    grid-template-columns: 1fr 1fr 1.15fr;
    gap: 8px;
  }

  .d-in {
    display: flex;
    flex-direction: column;
    gap: 3px;

    span {
      font-size: 10.5px;
      color: var(--text-secondary);
    }

    input {
      width: 100%;
      height: 36px;
      padding: 0 8px;
      border: 1px solid var(--color-border);
      border-radius: 8px;
      background: var(--color-surface);
      font-size: 13.5px;
      color: var(--text-primary);
      outline: 0;

      &:focus {
        border-color: var(--signal-action);
      }
    }
  }
}

.pick-list {
  max-height: 46vh;
  overflow-y: auto;
}

.pick-name {
  flex: 1;
  display: flex;
  flex-direction: column;
  font-size: 14px;
  font-weight: 500;

  small {
    font-size: 11px;
    color: var(--text-tertiary);
  }
}
</style>
