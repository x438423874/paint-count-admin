<script setup lang="ts">
import { showConfirmDialog, showNotify } from 'vant'
import AppEmpty from '@/components/AppEmpty.vue'
import AppSheet from '@/components/AppSheet.vue'
import PopupPicker from '@/components/PopupPicker.vue'
import { useShopOptions } from '@/composables/useShopOptions'
import {
  analyzeOrderNoRules,
  createShop,
  fetchShopPageAdmin,
  fetchTemplates,
  getOrderNoRules,
  saveOrderNoRules,
  updateShop,
} from '@/api/admin'
import type { AdminShop, AdminTemplate, OrderNoRule } from '@/api/admin'

const { refreshShops } = useShopOptions({ includeAll: true })

const shops = ref<AdminShop[]>([])
const templates = ref<AdminTemplate[]>([])
const loading = ref(false)
const keyword = ref('')

const filtered = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  if (!kw)
    return shops.value
  return shops.value.filter(s =>
    s.name.toLowerCase().includes(kw)
    || (s.code || '').toLowerCase().includes(kw)
    || (s.brand || '').toLowerCase().includes(kw),
  )
})

const tplColumns = computed(() => [
  { text: '暂不绑定模板', value: '' },
  ...templates.value.map(t => ({ text: t.name, value: t.id })),
])

function tplName(id?: string | null) {
  if (!id)
    return ''
  return templates.value.find(t => t.id === id)?.name || '已绑定模板'
}

function isPriceCalcShop(s: any) {
  try {
    return Boolean(s?.priceRuleConfig && JSON.parse(s.priceRuleConfig)?.enabled)
  } catch {
    return false
  }
}

async function load() {
  loading.value = true
  try {
    const [pageRes, tplRes] = await Promise.all([
      fetchShopPageAdmin({ current: 1, size: 100 }),
      fetchTemplates(),
    ])
    shops.value = pageRes?.records || []
    templates.value = tplRes || []
  }
  catch (e: any) {
    showNotify({ type: 'danger', message: e?.message || '门店加载失败' })
  }
  finally {
    loading.value = false
  }
}

// ==================== 新增 / 编辑资料 ====================
const editShow = ref(false)
const showTplPicker = ref(false)
const saving = ref(false)
const form = reactive({
  id: '',
  name: '',
  code: '',
  brand: '',
  address: '',
  phone: '',
  standardTemplateId: '',
})
const origTemplateId = ref('')

const templateChanged = computed(() =>
  !!form.id && form.standardTemplateId !== origTemplateId.value,
)

function openCreate() {
  form.id = ''
  form.name = ''
  form.code = ''
  form.brand = ''
  form.address = ''
  form.phone = ''
  form.standardTemplateId = ''
  origTemplateId.value = ''
  editShow.value = true
}

function openEdit(s: AdminShop) {
  form.id = s.id
  form.name = s.name
  form.code = s.code
  form.brand = s.brand || ''
  form.address = s.address || ''
  form.phone = s.phone || ''
  form.standardTemplateId = s.standardTemplateId || ''
  origTemplateId.value = form.standardTemplateId
  editShow.value = true
}

async function onSaveEdit() {
  const name = form.name.trim()
  const brand = form.brand.trim()
  if (!name || !brand) {
    showNotify({ type: 'warning', message: '请填写门店名称和品牌' })
    return
  }
  if (!form.id && !form.code.trim()) {
    showNotify({ type: 'warning', message: '请填写门店编码' })
    return
  }
  if (templateChanged.value) {
    const targetName = form.standardTemplateId ? tplName(form.standardTemplateId) : '不绑定模板'
    try {
      await showConfirmDialog({
        title: '确认更换标准模板？',
        message: `切换为「${targetName}」将删除门店现有幅数标准，并用模板系数覆盖（历史已建工单不回溯）。`,
        confirmButtonText: '确认更换',
      })
    }
    catch {
      return
    }
  }
  saving.value = true
  try {
    const payload = {
      name,
      brand,
      address: form.address.trim() || undefined,
      phone: form.phone.trim() || undefined,
      standardTemplateId: form.standardTemplateId || undefined,
    }
    if (form.id) {
      await updateShop({ id: form.id, ...payload })
      showNotify({ type: 'success', message: '门店资料已保存' })
    }
    else {
      await createShop({ code: form.code.trim(), ...payload })
      showNotify({ type: 'success', message: '门店已创建' })
    }
    editShow.value = false
    await Promise.all([load(), refreshShops()])
  }
  catch (e: any) {
    showNotify({ type: 'danger', message: e?.message || '保存失败' })
  }
  finally {
    saving.value = false
  }
}

// ==================== 工单号规则 ====================
const rulesShow = ref(false)
const rulesLoading = ref(false)
const rulesSaving = ref(false)
const rulesShop = ref<AdminShop | null>(null)
const rules = ref<OrderNoRule[]>([])

async function openRules(s: AdminShop) {
  rulesShop.value = s
  rulesShow.value = true
  rulesLoading.value = true
  try {
    const res = await getOrderNoRules(s.id)
    rules.value = (res || []).map(r => ({
      pattern: r.pattern || '',
      length: Number(r.length || 0),
      description: r.description || '',
    }))
  }
  catch (e: any) {
    showNotify({ type: 'danger', message: e?.message || '规则加载失败' })
  }
  finally {
    rulesLoading.value = false
  }
}

function addRule() {
  rules.value.push({ pattern: '', length: 16, description: '' })
}

function removeRule(idx: number) {
  rules.value.splice(idx, 1)
}

async function smartGenerate() {
  if (!rulesShop.value)
    return
  rulesLoading.value = true
  try {
    const res = await analyzeOrderNoRules(rulesShop.value.id)
    rules.value = (res || []).map(r => ({
      pattern: r.pattern || '',
      length: Number(r.length || 0),
      description: r.description || '',
    }))
    showNotify({ type: 'success', message: `已根据历史工单生成 ${rules.value.length} 条规则（已自动保存）` })
  }
  catch (e: any) {
    showNotify({ type: 'danger', message: e?.message || '生成失败（需有历史已结算工单）' })
  }
  finally {
    rulesLoading.value = false
  }
}

async function onSaveRules() {
  if (!rulesShop.value)
    return
  const clean: OrderNoRule[] = []
  for (const r of rules.value) {
    const pat = r.pattern.trim().replace(/^\^/, '').replace(/\$$/, '')
    if (!pat)
      continue
    try {
      const re = new RegExp(`^${pat}$`)
      void re
    }
    catch {
      showNotify({ type: 'warning', message: `正则格式有误：${pat}` })
      return
    }
    clean.push({
      pattern: pat,
      length: Math.max(1, Number(r.length) || 1),
      description: r.description?.trim() || undefined,
    })
  }
  rulesSaving.value = true
  try {
    await saveOrderNoRules(rulesShop.value.id, clean)
    showNotify({ type: 'success', message: '工单号规则已保存' })
    rulesShow.value = false
  }
  catch (e: any) {
    showNotify({ type: 'danger', message: e?.message || '保存失败' })
  }
  finally {
    rulesSaving.value = false
  }
}

onMounted(load)
</script>

<template>
  <div class="shops-page">
    <div class="bar">
      <div class="search-box">
        <van-icon name="search" size="15" />
        <input v-model="keyword" type="search" placeholder="搜索门店名称 / 编码 / 品牌">
      </div>
      <button type="button" class="cc-btn xs" @click="openCreate">
        ＋ 新增
      </button>
    </div>
    <div class="count-line">
      共 {{ shops.length }} 家门店<span v-if="loading"> · 加载中…</span>
    </div>

    <div v-if="filtered.length === 0" class="cc-card">
      <AppEmpty icon="shop-o" description="没有匹配的门店" />
    </div>
    <div v-else class="shop-list">
      <div v-for="s in shops.length ? filtered : []" :key="s.id" class="cc-card shop-card">
        <div class="sh-head">
          <div class="sh-name">
            {{ s.name }}
          </div>
          <span class="st-pill" :class="{ off: s.status !== 'ENABLED' }">
            {{ s.status === 'ENABLED' ? '启用' : '停用' }}
          </span>
        </div>
        <div class="sh-meta">
          编码 {{ s.code }} · 品牌 {{ s.brand || '—' }}
        </div>
        <div class="sh-meta sub">
          {{ [s.phone, s.address].filter(Boolean).join(' · ') || '未填写电话/地址' }}
        </div>
        <div class="sh-tpl" :class="{ unbound: !s.standardTemplateId }">
          <van-icon name="bookmark-o" size="13" />
          <span class="van-ellipsis">{{ s.standardTemplateId ? (s.standardTemplate?.name || tplName(s.standardTemplateId)) : isPriceCalcShop(s) ? '价格换算幅数标准（无需模板）' : '未绑定幅数标准模板' }}</span>
        </div>
        <div class="sh-ops">
          <button type="button" class="cc-btn sec xs" @click="openEdit(s)">
            编辑资料/模板
          </button>
          <button type="button" class="cc-btn ghost xs" @click="openRules(s)">
            单号规则
          </button>
        </div>
      </div>
    </div>

    <!-- 门店资料弹层 -->
    <AppSheet v-model:show="editShow" :title="form.id ? '编辑门店' : '新增门店'">
      <div class="form-body">
        <label class="fld">
          <span class="f-label">门店名称<i class="req">*</i></span>
          <input v-model="form.name" class="f-in" type="text" placeholder="如：佛山瑞华别克雪佛兰">
        </label>
        <label class="fld">
          <span class="f-label">门店编码<i v-if="!form.id" class="req">*</i></span>
          <input v-if="!form.id" v-model="form.code" class="f-in" type="text" placeholder="如：fs-ruihua">
          <div v-else class="readonly-val">
            {{ form.code }}（编码创建后不可修改）
          </div>
        </label>
        <label class="fld">
          <span class="f-label">品牌<i class="req">*</i></span>
          <input v-model="form.brand" class="f-in" type="text" placeholder="如：别克/雪佛兰">
        </label>
        <label class="fld">
          <span class="f-label">电话</span>
          <input v-model="form.phone" class="f-in" type="tel" placeholder="联系电话">
        </label>
        <label class="fld">
          <span class="f-label">地址</span>
          <input v-model="form.address" class="f-in" type="text" placeholder="门店地址">
        </label>
        <div class="fld">
          <span class="f-label">幅数标准模板</span>
          <button type="button" class="pick-btn" @click="showTplPicker = true">
            <span class="van-ellipsis" :class="{ ph: !form.standardTemplateId }">{{ form.standardTemplateId ? tplName(form.standardTemplateId) : '无需绑定（如启用价格换算）' }}</span>
            <van-icon name="arrow" size="14" />
          </button>
          <span v-if="templateChanged" class="warn-tip">
            注意：更换模板将用新模板系数覆盖该门店现有幅数标准，保存时会再次确认。
          </span>
        </div>
      </div>
      <template #footer>
        <button type="button" class="cc-btn sec" @click="editShow = false">
          取消
        </button>
        <button type="button" class="cc-btn" :disabled="saving" @click="onSaveEdit">
          {{ saving ? '保存中…' : '保存' }}
        </button>
      </template>
    </AppSheet>

    <!-- 工单号规则弹层 -->
    <AppSheet v-model:show="rulesShow" :title="`单号规则 - ${rulesShop?.name || ''}`">
      <div class="rules-body">
        <div class="rule-top">
          <p class="r-tip">
            用于建单时自动识别工单号，正则无需写首尾 ^ $。
          </p>
          <button type="button" class="cc-btn ghost xs" :disabled="rulesLoading" @click="smartGenerate">
            智能分析生成
          </button>
        </div>
        <div class="cc-hint-strip">
          <van-icon name="info-o" class="cc-info-ico" />
          <span>「智能分析生成」会根据该店已结算历史工单自动归纳规则并直接保存。</span>
        </div>
        <div v-if="rulesLoading" class="load-line">
          <van-loading size="18">
            加载中…
          </van-loading>
        </div>
        <template v-else>
          <div v-if="rules.length === 0" class="empty-mini">
            暂无规则，可点「智能分析生成」或下方手动添加
          </div>
          <div v-for="(r, idx) in rules" :key="idx" class="rule-item">
            <div class="ri-head">
              <input v-model="r.description" class="ri-desc" type="text" placeholder="规则备注（选填）">
              <button type="button" class="ri-del" @click="removeRule(idx)">
                <van-icon name="cross" size="14" />
              </button>
            </div>
            <div class="ri-row">
              <label class="ri-in pat">
                <span>匹配正则（如 [A-Z]{2}D[0-9]+）</span>
                <input v-model="r.pattern" type="text" placeholder="如 BYD[A-Z0-9]+">
              </label>
              <label class="ri-in len">
                <span>长度</span>
                <input v-model="r.length" type="number" inputmode="numeric">
              </label>
            </div>
          </div>
          <button type="button" class="cc-btn sec xs add-rule block" @click="addRule">
            ＋ 添加规则
          </button>
        </template>
      </div>
      <template #footer>
        <button type="button" class="cc-btn sec" @click="rulesShow = false">
          取消
        </button>
        <button type="button" class="cc-btn" :disabled="rulesSaving || rulesLoading" @click="onSaveRules">
          {{ rulesSaving ? '保存中…' : '保存规则' }}
        </button>
      </template>
    </AppSheet>

    <PopupPicker
      v-model:show="showTplPicker"
      :columns="tplColumns"
      :model-value="form.standardTemplateId"
      title="选择标准模板"
      @confirm="v => (form.standardTemplateId = v)"
    />
  </div>
</template>

<style scoped lang="less">
.shops-page {
  padding: 12px 14px calc(28px + env(safe-area-inset-bottom));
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
}

.shop-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.shop-card {
  .sh-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .sh-name {
    font-size: 15.5px;
    font-weight: 700;
    color: var(--text-primary);
  }

  .st-pill {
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

  .sh-meta {
    margin-top: 5px;
    font-size: 12px;
    color: var(--text-secondary);

    &.sub {
      color: var(--text-tertiary);
    }
  }

  .sh-tpl {
    margin-top: 9px;
    padding: 7px 10px;
    border-radius: 9px;
    background: var(--signal-action-bg);
    color: var(--signal-action-press);
    font-size: 12px;
    display: flex;
    align-items: center;
    gap: 6px;

    &.unbound {
      background: var(--signal-pending-bg);
      color: var(--signal-pending-text);
    }
  }

  .sh-ops {
    margin-top: 12px;
    display: flex;
    gap: 10px;
  }
}

.readonly-val {
  height: 46px;
  line-height: 46px;
  padding: 0 12px;
  border-radius: 12px;
  background: var(--color-surface-alt);
  font-size: 13.5px;
  color: var(--text-secondary);
}

.warn-tip {
  font-size: 11.5px;
  color: var(--signal-pending-text);
  line-height: 1.45;
}

.rules-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.rule-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;

  .r-tip {
    margin: 0;
    font-size: 12px;
    color: var(--text-secondary);
    line-height: 1.4;
  }
}

.load-line {
  display: flex;
  justify-content: center;
  padding: 20px 0;
}

.empty-mini {
  text-align: center;
  padding: 20px 8px;
  font-size: 13px;
  color: var(--text-tertiary);
}

.rule-item {
  background: var(--color-surface-alt);
  border: 1px solid var(--color-border);
  border-radius: 12px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;

  .ri-head {
    display: flex;
    gap: 8px;
    align-items: center;
  }

  .ri-desc {
    flex: 1;
    height: 34px;
    border: 0;
    background: transparent;
    font-size: 13px;
    font-weight: 600;
    color: var(--text-primary);
    outline: 0;
  }

  .ri-del {
    width: 28px;
    height: 28px;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--text-tertiary);
    background: transparent;
  }

  .ri-row {
    display: flex;
    gap: 10px;
  }

  .ri-in {
    display: flex;
    flex-direction: column;
    gap: 4px;

    &.pat {
      flex: 1;
      min-width: 0;
    }
    &.len {
      width: 70px;
      flex: none;
    }

    span {
      font-size: 10.5px;
      color: var(--text-secondary);
    }

    input {
      width: 100%;
      height: 38px;
      padding: 0 10px;
      border: 1px solid var(--color-border);
      border-radius: 8px;
      background: var(--color-surface);
      font-size: 13px;
      color: var(--text-primary);
      outline: 0;
    }
  }
}

.add-rule {
  margin-top: 4px;
}
</style>
