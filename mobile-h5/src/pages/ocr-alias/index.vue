<script setup lang="ts">
import { computed, ref } from 'vue'
import { deleteOcrAlias, fetchOcrAliasPage, getShopCategoriesWithStandard, updateOcrAlias, upsertOcrAlias } from '@/api/paint'
import type { OcrAliasRow } from '@/api/paint'
import { useShopOptions } from '@/composables/useShopOptions'

const { shops, ensureShops, getShopName } = useShopOptions({ includeAll: true })

// ==================== 筛选 ====================
const showShopPicker = ref(false)
const selectedShopId = ref('')

// ==================== 列表 ====================
const rows = ref<OcrAliasRow[]>([])
const page = ref(1)
const total = ref(0)
const loading = ref(false)
const finished = ref(false)
const error = ref(false)

async function loadPage(reset = false) {
  // 注意：van-list 触发 onLoad 时 loading 已为 true，此处不能再用 loading 早退（会死锁）
  if (!reset && finished.value)
    return
  if (reset) {
    page.value = 1
    rows.value = []
    finished.value = false
  }
  loading.value = true
  try {
    const res: any = await fetchOcrAliasPage({
      shopId: selectedShopId.value || undefined,
      current: page.value,
      size: 20,
    })
    const list: OcrAliasRow[] = res?.records || []
    rows.value = reset ? list : [...rows.value, ...list]
    total.value = res?.total || 0
    if (list.length < 20)
      finished.value = true
    else
      page.value++
  }
  catch {
    error.value = true
  }
  finally {
    loading.value = false
  }
}

function onLoad() {
  loadPage(false)
}

function onShopConfirm(value: string) {
  selectedShopId.value = value
  loadPage(true)
}

function formatTime(createdAt: string) {
  const d = new Date(createdAt)
  if (Number.isNaN(d.getTime()))
    return createdAt
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

// ==================== 新增 / 编辑 ====================
const showForm = ref(false)
const submitting = ref(false)
const editingId = ref<string | null>(null)
const form = reactive({ shopId: '', rawText: '', categoryId: '' })

/** 部位选项（按门店加载本店模板部位） */
const categoryOptions = ref<Array<{ text: string, value: string }>>([])
const showCategoryPicker = ref(false)
const categoryLabel = computed(() => {
  const hit = categoryOptions.value.find(o => o.value === form.categoryId)
  return hit?.text || ''
})

async function loadCategories(shopId: string) {
  categoryOptions.value = []
  form.categoryId = ''
  if (!shopId)
    return
  try {
    const list: any = await getShopCategoriesWithStandard(shopId)
    categoryOptions.value = (list || []).map((s: any) => ({
      text: `${s.category?.name || s.alias || s.categoryId} (${Number(s.coefficient).toFixed(1)}幅)`,
      value: s.categoryId,
    }))
  }
  catch {
    categoryOptions.value = []
  }
}

/** 编辑时门店锁定（换店等于新增另一条，避免误改别的店） */
const shopLocked = computed(() => !!editingId.value)

/** 单店账号自动选中唯一门店 */
const singleShopId = computed(() => (shops.value.length === 1 ? shops.value[0].id : ''))

function openCreate() {
  editingId.value = null
  form.shopId = selectedShopId.value || singleShopId.value
  form.rawText = ''
  form.categoryId = ''
  categoryOptions.value = []
  if (form.shopId)
    loadCategories(form.shopId)
  showForm.value = true
}

function openEdit(row: OcrAliasRow) {
  editingId.value = row.id
  form.shopId = row.shopId
  form.rawText = row.rawText
  form.categoryId = row.categoryId
  loadCategories(row.shopId)
  showForm.value = true
}

const showFormShopPicker = ref(false)
const formShopColumns = computed(() =>
  shops.value.map(s => ({ text: s.name, value: s.id })))

function onFormShopConfirm(value: string) {
  form.shopId = value
  showFormShopPicker.value = false
  loadCategories(value)
}

function onCategoryConfirm(value: string) {
  form.categoryId = value
  showCategoryPicker.value = false
}

async function submitForm() {
  if (!form.shopId) {
    showNotify({ type: 'warning', message: '请选择门店' })
    return
  }
  if (!form.rawText.trim()) {
    showNotify({ type: 'warning', message: '请填写门店称呼（图上原文）' })
    return
  }
  if (!form.categoryId) {
    showNotify({ type: 'warning', message: '请选择系统部位' })
    return
  }
  submitting.value = true
  try {
    if (editingId.value)
      await updateOcrAlias(editingId.value, { rawText: form.rawText.trim(), categoryId: form.categoryId })
    else
      await upsertOcrAlias({ shopId: form.shopId, rawText: form.rawText.trim(), categoryId: form.categoryId })
    showForm.value = false
    showNotify({ type: 'success', message: '已保存，本店下次识别直接生效' })
    loadPage(true)
  }
  catch (e: any) {
    showNotify({ type: 'danger', message: e?.message || '保存失败' })
  }
  finally {
    submitting.value = false
  }
}

async function handleDelete(row: OcrAliasRow) {
  try {
    await deleteOcrAlias(row.id)
    showNotify({ type: 'success', message: '已删除' })
    loadPage(true)
  }
  catch (e: any) {
    showNotify({ type: 'danger', message: e?.message || '删除失败' })
  }
}

const deleteMsg = ref('')
const showDeleteConfirm = ref(false)
const pendingDelete = ref<OcrAliasRow | null>(null)

function askDelete(row: OcrAliasRow) {
  pendingDelete.value = row
  deleteMsg.value = `删除后「${row.rawText}」在本店恢复默认匹配，确定删除？`
  showDeleteConfirm.value = true
}

function confirmDelete() {
  showDeleteConfirm.value = false
  if (pendingDelete.value)
    handleDelete(pendingDelete.value)
}

onMounted(async () => {
  await ensureShops()
  if (singleShopId.value)
    selectedShopId.value = singleShopId.value
  loadPage(true)
})
</script>

<template>
  <div class="alias-page">
    <div class="intro-card">
      各店对同一部位的称呼不同（如讯锐的「龙门架」即系统里的「大梁」）。在这里登记「门店称呼 → 系统部位」后，
      本店 OCR 识别直接按此命中；工单确认时人工选过的部位也会自动记进来。
    </div>

    <!-- 筛选栏 -->
    <div class="filter-bar">
      <div class="shop-pill" @click="showShopPicker = true">
        <van-icon name="shop-o" size="13" />
        <span>{{ selectedShopId ? getShopName(selectedShopId) || '该门店' : '全部门店' }}</span>
        <van-icon name="arrow-down" size="10" />
      </div>
      <span class="filter-total">共 {{ total }} 条</span>
      <van-button size="small" type="primary" icon="plus" round @click="openCreate">
        新增
      </van-button>
    </div>

    <!-- 列表 -->
    <van-list
      v-model:loading="loading"
      v-model:error="error"
      :finished="finished"
      finished-text="没有更多了"
      error-text="加载失败，点击重试"
      @load="onLoad"
    >
      <div v-for="row in rows" :key="row.id" class="alias-row">
        <div class="alias-main">
          <div class="alias-line1">
            <span class="raw-text">{{ row.rawText }}</span>
            <van-icon name="arrow" size="12" color="#c8c9cc" />
            <van-tag type="primary" size="medium">
              {{ row.categoryName }}
            </van-tag>
          </div>
          <div class="alias-meta">
            {{ row.shopName }} · 命中 {{ row.hitCount }} 次 · {{ formatTime(row.updatedAt) }}
          </div>
        </div>
        <div class="alias-actions">
          <van-button size="small" plain @click="openEdit(row)">
            编辑
          </van-button>
          <van-button size="small" plain type="danger" @click="askDelete(row)">
            删除
          </van-button>
        </div>
      </div>
      <AppEmpty v-if="!loading && rows.length === 0" description="暂无映射，点右上「新增」添加" />
    </van-list>

    <ShopPicker v-model:show="showShopPicker" :model-value="selectedShopId" @confirm="onShopConfirm" />

    <!-- 新增 / 编辑弹窗 -->
    <van-popup v-model:show="showForm" position="bottom" round style="padding: 20px">
      <div class="popup-title">
        {{ editingId ? '编辑映射' : '新增映射' }}
      </div>
      <van-cell-group inset>
        <van-field
          :model-value="form.shopId ? getShopName(form.shopId) : ''"
          label="门店"
          placeholder="请选择门店"
          readonly
          is-link
          :disabled="shopLocked"
          @click="!shopLocked && (showFormShopPicker = true)"
        />
        <van-field v-model="form.rawText" label="门店称呼" placeholder="如：龙门架 / 后内杠 / 尾门" :maxlength="100" required />
        <van-field
          :model-value="categoryLabel"
          label="系统部位"
          placeholder="请选择对应部位"
          readonly
          is-link
          required
          @click="form.shopId && (showCategoryPicker = true)"
        />
      </van-cell-group>
      <div style="margin: 16px">
        <van-button round block type="primary" :loading="submitting" @click="submitForm">
          保存
        </van-button>
      </div>
    </van-popup>

    <!-- 表单内门店选择 -->
    <van-popup v-model:show="showFormShopPicker" position="bottom" round>
      <van-picker
        :columns="formShopColumns"
        :model-value="form.shopId ? [form.shopId] : []"
        title="选择门店"
        @confirm="(e: any) => onFormShopConfirm(e.selectedValues?.[0] ?? e.value)"
        @cancel="showFormShopPicker = false"
      />
    </van-popup>

    <!-- 系统部位选择 -->
    <van-popup v-model:show="showCategoryPicker" position="bottom" round>
      <van-picker
        :columns="categoryOptions"
        :model-value="form.categoryId ? [form.categoryId] : []"
        title="选择系统部位"
        @confirm="(e: any) => onCategoryConfirm(e.selectedValues?.[0] ?? e.value)"
        @cancel="showCategoryPicker = false"
      />
    </van-popup>

    <!-- 删除确认 -->
    <van-dialog
      v-model:show="showDeleteConfirm"
      title="删除映射"
      :message="deleteMsg"
      show-cancel-button
      @confirm="confirmDelete"
    />
  </div>
</template>

<route lang="json5">
{
  name: 'OcrAlias'
}
</route>

<style lang="less" scoped>
.alias-page {
  min-height: 100vh;
  background: var(--color-bg, #f7f8fa);
  padding-bottom: 24px;
}

.intro-card {
  margin: 10px 14px;
  padding: 10px 12px;
  border-radius: 10px;
  background: #fffbe8;
  color: #ad8b00;
  font-size: 12px;
  line-height: 1.6;
}

.filter-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 14px 10px;

  .shop-pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 5px 10px;
    border-radius: 14px;
    background: #fff;
    font-size: 13px;
    color: var(--text-regular, #333);
  }

  .filter-total {
    flex: 1;
    font-size: 12px;
    color: var(--text-secondary, #999);
  }
}

.alias-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  background: #fff;
  border-bottom: 1px solid var(--color-border-light, #f0f0f0);

  .alias-main {
    flex: 1;
    min-width: 0;
  }

  .alias-line1 {
    display: flex;
    align-items: center;
    gap: 6px;

    .raw-text {
      font-size: 14px;
      font-weight: 600;
      color: var(--text-regular, #333);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
  }

  .alias-meta {
    margin-top: 3px;
    font-size: 11px;
    color: var(--text-secondary, #999);
  }

  .alias-actions {
    display: flex;
    flex-direction: column;
    gap: 6px;
    flex-shrink: 0;
  }
}

.popup-title {
  text-align: center;
  font-size: 16px;
  font-weight: 600;
  color: var(--text-primary, #323233);
  margin-bottom: 12px;
}
</style>
