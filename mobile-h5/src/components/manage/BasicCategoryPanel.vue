<script setup lang="ts">
import { showConfirmDialog, showNotify } from 'vant'
import AppEmpty from '@/components/AppEmpty.vue'
import AppSheet from '@/components/AppSheet.vue'
import { createCategory, deleteCategory, fetchCategoriesAdmin, updateCategory } from '@/api/admin'
import type { AdminCategory } from '@/api/admin'

const list = ref<AdminCategory[]>([])
const loading = ref(false)
const keyword = ref('')

const filtered = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  const sorted = [...list.value].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
  if (!kw)
    return sorted
  return sorted.filter(c => c.name.toLowerCase().includes(kw) || (c.code || '').toLowerCase().includes(kw))
})

async function load() {
  loading.value = true
  try {
    list.value = (await fetchCategoriesAdmin()) || []
  }
  catch (e: any) {
    showNotify({ type: 'danger', message: e?.message || '部位加载失败' })
  }
  finally {
    loading.value = false
  }
}

// ==================== 新增 / 编辑 ====================
const sheetShow = ref(false)
const saving = ref(false)
const editingId = ref('')
const form = reactive({
  name: '',
  code: '',
  sortOrder: 0,
  isSpecial: false,
})

function openCreate() {
  editingId.value = ''
  form.name = ''
  form.code = ''
  form.sortOrder = list.value.length
  form.isSpecial = false
  sheetShow.value = true
}

function openEdit(c: AdminCategory) {
  editingId.value = c.id
  form.name = c.name
  form.code = c.code
  form.sortOrder = Number(c.sortOrder || 0)
  form.isSpecial = !!c.isSpecial
  sheetShow.value = true
}

async function onSave() {
  const name = form.name.trim()
  const code = form.code.trim()
  if (!name || !code) {
    showNotify({ type: 'warning', message: '请填写部位名称和编码' })
    return
  }
  saving.value = true
  try {
    const payload = {
      name,
      code,
      sortOrder: Number(form.sortOrder) || 0,
      isSpecial: form.isSpecial,
    }
    if (editingId.value)
      await updateCategory(editingId.value, payload)
    else
      await createCategory(payload)
    showNotify({ type: 'success', message: editingId.value ? '已保存部位' : '已新增部位' })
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

function onDelete(c: AdminCategory) {
  showConfirmDialog({
    title: '删除部位',
    message: `确定删除「${c.name}」？若已被标准模板或历史工单引用，系统将阻止删除。`,
    confirmButtonColor: '#dc2626',
  }).then(async () => {
    try {
      await deleteCategory(c.id)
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
      <div class="search-box">
        <van-icon name="search" size="15" />
        <input v-model="keyword" type="search" placeholder="搜索部位名称或编码">
      </div>
      <button type="button" class="cc-btn xs" @click="openCreate">
        ＋ 新增
      </button>
    </div>
    <div class="count-line">
      共 {{ filtered.length }} 个部位<span v-if="loading"> · 加载中…</span>
    </div>

    <div v-if="filtered.length === 0" class="cc-card">
      <AppEmpty icon="apps-o" description="没有匹配的部位" hint="可点击右上角「新增」创建部位" />
    </div>
    <div v-else class="cc-list-card rows">
      <div v-for="c in filtered" :key="c.id" class="cat-row">
        <div class="c-main">
          <div class="c-name">
            {{ c.name }}
            <span class="tag" :class="c.isSpecial ? 'sp' : ''">{{ c.isSpecial ? '特殊' : '常规' }}</span>
          </div>
          <div class="c-sub">
            {{ c.code }} · 排序 {{ c.sortOrder ?? 0 }}
          </div>
        </div>
        <div class="c-ops">
          <button type="button" class="op-btn edit" @click="openEdit(c)">
            编辑
          </button>
          <button type="button" class="op-btn del" @click="onDelete(c)">
            删除
          </button>
        </div>
      </div>
    </div>

    <AppSheet v-model:show="sheetShow" :title="editingId ? '编辑部位' : '新增部位'">
      <div class="form-body">
        <label class="fld">
          <span class="f-label">部位名称<i class="req">*</i></span>
          <input v-model="form.name" class="f-in" type="text" placeholder="如：前保险杠">
        </label>
        <label class="fld">
          <span class="f-label">编码（英文/下划线）<i class="req">*</i></span>
          <input v-model="form.code" class="f-in" type="text" placeholder="如：FRONT_BUMPER" autocapitalize="characters">
        </label>
        <label class="fld">
          <span class="f-label">排序序号</span>
          <input v-model="form.sortOrder" class="f-in" type="number" inputmode="numeric">
        </label>
        <div class="fld">
          <span class="f-label">类型</span>
          <div class="seg type-seg">
            <button type="button" class="seg-btn" :class="{ on: !form.isSpecial }" @click="form.isSpecial = false">
              常规部位
            </button>
            <button type="button" class="seg-btn" :class="{ on: form.isSpecial }" @click="form.isSpecial = true">
              特殊部位
            </button>
          </div>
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
  </div>
</template>

<style scoped lang="less">
.panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.bar {
  display: flex;
  align-items: center;
  gap: 10px;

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

    input {
      flex: 1;
      min-width: 0;
      border: 0;
      outline: 0;
      background: transparent;
      font-size: 14px;
      color: var(--text-primary);
    }
  }
}

.count-line {
  font-size: 12px;
  color: var(--text-secondary);
  padding-left: 2px;
}

.rows {
  overflow: hidden;
}

.cat-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--color-border);

  &:last-child {
    border-bottom: 0;
  }

  .c-name {
    font-size: 14.5px;
    font-weight: 600;
    color: var(--text-primary);
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .tag {
    font-size: 10px;
    padding: 1px 6px;
    border-radius: 6px;
    background: var(--neutral-100);
    color: var(--text-secondary);

    &.sp {
      background: var(--signal-pending-bg);
      color: var(--signal-pending-text);
    }
  }

  .c-sub {
    margin-top: 3px;
    font-size: 11.5px;
    color: var(--text-tertiary);
  }

  .c-ops {
    display: flex;
    gap: 8px;
    flex: none;
  }
}

.op-btn {
  height: 34px;
  padding: 0 12px;
  border-radius: 10px;
  font-size: 12.5px;
  font-weight: 600;

  &.edit {
    background: var(--signal-action-bg);
    color: var(--signal-action-press);
  }

  &.del {
    background: var(--signal-danger-bg);
    color: var(--signal-danger-text);
  }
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

  .f-label {
    font-size: 13px;
    font-weight: 600;
    color: var(--text-secondary);

    .req {
      color: var(--signal-danger);
      font-style: normal;
      margin-left: 2px;
    }
  }

  .f-in {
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
}
</style>
