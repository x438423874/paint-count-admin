<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { showConfirmDialog, showDialog, showNotify } from 'vant'
import PopupPicker from '@/components/PopupPicker.vue'
import { useShopOptions } from '@/composables/useShopOptions'
import {
  ensureShopHalfSprayCategory,
  getCategories,
  getShopPriceConfig,
  previewShopPriceConfigRecalc,
  restoreShopPriceConfig,
  saveShopPriceConfig,
} from '@/api/paint'
import type { PaintCategory } from '@/api/types/paint'

interface ItemRow {
  categoryId: string
  price: number | string
  isGift: boolean
  finalCoefficient: number | string | null
  /** 合并统计到的主部位 ID（半喷等部位导出时并入主部位列） */
  mergeToCategoryId?: string
  /** 合并比例（默认 0.5） */
  mergeRatio?: number | string | null
}

interface ModelRuleRow {
  categoryId: string
  keyword: string
  price: number | string
  finalCoefficient: number | string | null
}

const router = useRouter()
const { shopColumns, refreshShops } = useShopOptions({ includeAll: false })

/** 返回上一页；直接打开/PWA 冷启动无历史时回首页，避免点击无反应 */
function goBack() {
  if (window.history.state?.back)
    history.back()
  else
    router.replace('/')
}

const categories = ref<PaintCategory[]>([])
const currentShopId = ref('')
const loading = ref(false)
const saving = ref(false)
const showShopPicker = ref(false)
const hasBackup = ref(false)

const form = reactive({
  enabled: false,
  basePaintPrice: 165 as number | string,
  ignoreSpecialPaint: true,
  autoGenerateOrderNo: false,
  allowVinSuffixPlate: false,
  showAmount: true,
  recalcPendingOrders: false,
  items: [] as ItemRow[],
  modelRules: [] as ModelRuleRow[],
})

const currentShopName = computed(() => {
  const hit = shopColumns.value.find(s => s.value === currentShopId.value)
  return hit?.text || '请选择门店'
})

const safeBasePrice = computed(() => {
  const b = Number(form.basePaintPrice)
  return Number.isFinite(b) && b > 0 ? b : 165
})

function round4(v: number) {
  if (!Number.isFinite(v))
    return 0
  return Math.round(v * 10000 + 1e-9) / 10000
}

function coeffOf(price: number | string, isGift?: boolean) {
  if (isGift)
    return 0
  const p = Number(price)
  if (!Number.isFinite(p) || p <= 0)
    return 0
  return round4(p / safeBasePrice.value)
}

function hasFinalValue(finalC: number | string | null | undefined): boolean {
  if (finalC === null || finalC === undefined || finalC === '')
    return false
  return Number.isFinite(Number(finalC))
}

function effectiveCoeff(price: number | string, isGift?: boolean, finalC?: number | string | null): number {
  if (hasFinalValue(finalC))
    return round4(Number(finalC))
  return coeffOf(price, isGift)
}

function categoryName(id: string) {
  return categories.value.find(c => c.id === id)?.name || ''
}

function categoryOptions(excludeIds: string[] = []) {
  const set = new Set(excludeIds)
  return categories.value
    .filter(c => !set.has(c.id))
    .map(c => ({ text: c.name, value: c.id }))
}

// 部位选择弹层状态
const showCatPicker = ref(false)
const catPickerTitle = ref('选择部位')
const catPickerColumns = ref<{ text: string, value: string }[]>([])
let onCatPicked: ((id: string) => void) | null = null

function openCategoryPicker(title: string, columns: { text: string, value: string }[], cb: (id: string) => void) {
  catPickerTitle.value = title
  catPickerColumns.value = columns
  onCatPicked = cb
  showCatPicker.value = true
}

function handleCatConfirm(value: string) {
  onCatPicked?.(value)
  onCatPicked = null
}

function openItemPicker(row: ItemRow, index: number) {
  const others = form.items.filter((_, i) => i !== index).map(i => i.categoryId).filter(Boolean)
  openCategoryPicker('选择原系统部位', categoryOptions(others), (id) => {
    row.categoryId = id
  })
}

function openModelItemPicker(row: ModelRuleRow) {
  // 车型专属价格优先推荐已配置的普通部位，同时允许从全部原系统部位选择
  const fromItems = form.items.filter(i => i.categoryId).map(i => ({ text: categoryName(i.categoryId) || i.categoryId, value: i.categoryId }))
  const all = categoryOptions()
  const seen = new Set<string>()
  const merged = [...fromItems, ...all].filter((o) => {
    if (seen.has(o.value))
      return false
    seen.add(o.value)
    return true
  })
  openCategoryPicker('选择部位（如全车外表）', merged, (id) => {
    row.categoryId = id
  })
}

function onShopConfirm(id: string) {
  if (!id || id === currentShopId.value)
    return
  currentShopId.value = id
  void loadConfig()
}

function addItem() {
  const used = new Set(form.items.map(i => i.categoryId))
  const next = categories.value.find(c => !used.has(c.id))
  form.items.push({
    categoryId: next?.id || '',
    price: 165,
    isGift: false,
    finalCoefficient: '',
    mergeToCategoryId: '',
    mergeRatio: null,
  })
}

function removeItem(index: number) {
  const removed = form.items[index]
  form.items.splice(index, 1)
  // 被删除部位若是其他行的合并目标，同步清除合并设置，避免保存时报错
  if (removed?.categoryId) {
    for (const row of form.items) {
      if (row.mergeToCategoryId === removed.categoryId) {
        row.mergeToCategoryId = ''
        row.mergeRatio = null
      }
    }
  }
}

/** 「合并统计到」可选主部位：已配置部位（不含自身，合并部位不能再作为主部位） */
function openMergeTargetPicker(row: ItemRow) {
  const opts: { text: string, value: string }[] = [{ text: '不合并（导出独立成列）', value: '__none__' }]
  const seen = new Set<string>()
  for (const it of form.items) {
    if (!it.categoryId || it.categoryId === row.categoryId) continue
    if (it.mergeToCategoryId) continue
    if (seen.has(it.categoryId)) continue
    seen.add(it.categoryId)
    const name = categoryName(it.categoryId)
    if (!name || name.includes('半喷')) continue
    opts.push({ text: name, value: it.categoryId })
  }
  openCategoryPicker('合并统计到（导出并入主部位列）', opts, (id) => {
    if (id === '__none__') {
      row.mergeToCategoryId = ''
      row.mergeRatio = null
      return
    }
    row.mergeToCategoryId = id
    const r = Number(row.mergeRatio)
    if (!Number.isFinite(r) || r <= 0 || r > 1) row.mergeRatio = 0.5
  })
}

/** 可添加半喷部位的主部位：已配置、非合并部位、且尚未配置其半喷部位 */
function halfMainOptions() {
  const targeted = new Set(form.items.map(i => i.mergeToCategoryId).filter(Boolean) as string[])
  const seen = new Set<string>()
  const opts: { text: string, value: string }[] = []
  for (const it of form.items) {
    if (!it.categoryId || it.mergeToCategoryId) continue
    if (targeted.has(it.categoryId) || seen.has(it.categoryId)) continue
    seen.add(it.categoryId)
    const name = categoryName(it.categoryId)
    if (!name || name.includes('半喷')) continue
    opts.push({ text: name, value: it.categoryId })
  }
  return opts
}

function openHalfSprayPicker() {
  const opts = halfMainOptions()
  if (!opts.length) {
    showNotify({ type: 'warning', message: '请先添加并配置主部位（如 前后杠）的元价行，再添加半喷部位' })
    return
  }
  openCategoryPicker('选择要半喷的主部位', opts, async (mainId) => {
    const mainRow = form.items.find(i => i.categoryId === mainId && !i.mergeToCategoryId)
    if (!mainRow) return
    try {
      const res = await ensureShopHalfSprayCategory(currentShopId.value, mainRow.categoryId)
      const halfCat = res?.category
      if (!halfCat?.id) return
      if (!categories.value.some(c => c.id === halfCat.id)) {
        categories.value.push({ id: halfCat.id, name: halfCat.name, code: halfCat.code })
      }
      if (form.items.some(i => i.categoryId === halfCat.id)) {
        showNotify({ type: 'warning', message: `「${halfCat.name}」已在元价配置中，无需重复添加` })
        return
      }
      const mainPrice = mainRow.isGift ? 0 : Number(mainRow.price) || 0
      const mainEff = effectiveCoeff(mainPrice, mainRow.isGift, mainRow.finalCoefficient)
      const rawRatio = Number(res.mergeRatio)
      const ratio = Number.isFinite(rawRatio) && rawRatio > 0 && rawRatio <= 1 ? rawRatio : 0.5
      const halfPrice = Math.round((mainPrice * ratio + 1e-9) * 100) / 100
      const halfCoeff = round4(mainEff * ratio)
      form.items.push({
        categoryId: halfCat.id,
        price: halfPrice,
        isGift: false,
        finalCoefficient: String(halfCoeff),
        mergeToCategoryId: mainRow.categoryId,
        mergeRatio: ratio,
      })
      showNotify({
        type: 'success',
        message: `已添加「${halfCat.name}」：单价 ${halfPrice} 元、最终幅数 ${halfCoeff} 幅，导出合并到「${categoryName(mainRow.categoryId)}」按 ${ratio} 计`,
      })
    }
    catch {
      // 拦截器已弹出错误提示
    }
  })
}

function onGiftChange(row: ItemRow, val: boolean) {
  row.isGift = val
  row.price = val ? 0 : (Number(row.price) > 0 ? row.price : 165)
}

function addModelRule() {
  const fullCat = categories.value.find(c => c.name === '全车外表') || categories.value.find(c => c.name.includes('全车'))
  const defaultCat = fullCat?.id || form.items.find(i => i.categoryId)?.categoryId || categories.value[0]?.id || ''
  form.modelRules.push({ categoryId: defaultCat, keyword: '', price: 2100, finalCoefficient: '' })
}

function removeModelRule(index: number) {
  form.modelRules.splice(index, 1)
}

async function loadConfig() {
  if (!currentShopId.value)
    return
  loading.value = true
  try {
    const cfg = await getShopPriceConfig(currentShopId.value)
    hasBackup.value = Boolean(cfg?.hasBackup)
    form.enabled = Boolean(cfg?.enabled)
    form.basePaintPrice = Number(cfg?.basePaintPrice) > 0 ? Number(cfg.basePaintPrice) : 165
    form.ignoreSpecialPaint = cfg?.ignoreSpecialPaint !== undefined ? Boolean(cfg.ignoreSpecialPaint) : true
    form.autoGenerateOrderNo = Boolean(cfg?.autoGenerateOrderNo)
    form.allowVinSuffixPlate = Boolean(cfg?.allowVinSuffixPlate)
    form.showAmount = cfg?.showAmount !== false
    form.items = (cfg?.items || []).map(it => ({
      categoryId: it.categoryId,
      price: Number(it.price) || 0,
      isGift: Boolean(it.isGift),
      finalCoefficient: it.finalCoefficient !== null && it.finalCoefficient !== undefined ? String(it.finalCoefficient) : '',
      mergeToCategoryId: it.mergeToCategoryId || '',
      mergeRatio: it.mergeToCategoryId && it.mergeRatio !== null && it.mergeRatio !== undefined ? Number(it.mergeRatio) : null,
    }))
    form.modelRules = (cfg?.modelRules || []).map(r => ({
      categoryId: r.categoryId,
      keyword: r.keyword,
      price: Number(r.price) || 0,
      finalCoefficient: r.finalCoefficient !== null && r.finalCoefficient !== undefined ? String(r.finalCoefficient) : '',
    }))
    form.recalcPendingOrders = false
  }
  catch {
    showNotify({ type: 'danger', message: '加载门店价格配置失败' })
  }
  finally {
    loading.value = false
  }
}

function buildPayload() {
  return {
    enabled: form.enabled,
    basePaintPrice: Number(form.basePaintPrice) || 165,
    ignoreSpecialPaint: form.ignoreSpecialPaint,
    autoGenerateOrderNo: form.autoGenerateOrderNo,
    allowVinSuffixPlate: form.allowVinSuffixPlate,
    showAmount: form.showAmount,
    items: form.items.map(it => ({
      categoryId: it.categoryId,
      price: it.isGift ? 0 : Number(it.price) || 0,
      isGift: Boolean(it.isGift),
      finalCoefficient: hasFinalValue(it.finalCoefficient) ? Number(it.finalCoefficient) : null,
      mergeToCategoryId: it.mergeToCategoryId || undefined,
      mergeRatio: it.mergeToCategoryId ? Number(it.mergeRatio ?? 0.5) : undefined,
    })),
    modelRules: form.modelRules.map(r => ({
      categoryId: r.categoryId,
      keyword: r.keyword.trim(),
      price: Number(r.price) || 0,
      finalCoefficient: hasFinalValue(r.finalCoefficient) ? Number(r.finalCoefficient) : null,
    })),
    recalcPendingOrders: form.enabled && form.recalcPendingOrders,
  }
}

async function handlePreviewRecalc() {
  try {
    const res = await previewShopPriceConfigRecalc(currentShopId.value, buildPayload())
    const lines = [
      `将影响 ${res.affectedOrders} 张未审核工单，跳过 ${res.skippedSealedOrders} 张封单月份工单，总幅数变化 ${res.totalPaintDelta >= 0 ? '+' : ''}${res.totalPaintDelta} 幅。`,
      ...res.details.slice(0, 6).map(d => `${d.orderNo || d.plateNumber || d.orderId}（${d.settlementMonth || '无月份'}）：${d.oldTotal} → ${d.newTotal}`),
    ]
    if (res.affectedOrders > res.details.length)
      lines.push(`……另有 ${res.affectedOrders - res.details.length} 张工单明细已省略`)
    await showDialog({ title: '重算影响预览（未写入）', message: lines.join('\n') })
  }
  catch {
    showNotify({ type: 'danger', message: '加载重算预览失败' })
  }
}

async function handleSave() {
  if (!currentShopId.value) {
    showNotify({ type: 'warning', message: '请先选择门店' })
    return
  }

  if (form.enabled) {
    const b = Number(form.basePaintPrice)
    if (!Number.isFinite(b) || b <= 0) {
      showNotify({ type: 'warning', message: '默认金额必须大于 0' })
      return
    }
    const ids: string[] = []
    for (const it of form.items) {
      if (!it.categoryId) {
        showNotify({ type: 'warning', message: '有部位未选择，请选择或删除该行' })
        return
      }
      const p = Number(it.price)
      if (!it.isGift && (!Number.isFinite(p) || p < 0)) {
        showNotify({ type: 'warning', message: '请填写不小于 0 的部位单价' })
        return
      }
      if (hasFinalValue(it.finalCoefficient)) {
        const f = Number(it.finalCoefficient)
        if (!Number.isFinite(f) || f < 0 || f > 9999) {
          showNotify({ type: 'warning', message: '最终幅数必须为 0~9999 之间的数字（留空则按参考幅数）' })
          return
        }
      }
      ids.push(it.categoryId)
    }
    if (new Set(ids).size !== ids.length) {
      showNotify({ type: 'warning', message: '同一部位重复配置，请合并后保存' })
      return
    }
    const rowByCat = new Map(form.items.filter(i => i.categoryId).map(i => [i.categoryId, i]))
    for (const it of form.items) {
      if (!it.mergeToCategoryId) continue
      const target = rowByCat.get(it.mergeToCategoryId)
      if (!target) {
        showNotify({ type: 'warning', message: '合并统计的目标部位不存在，请重新选择或清除合并设置' })
        return
      }
      if (target.mergeToCategoryId) {
        showNotify({ type: 'warning', message: '合并统计只支持一级合并，目标部位不能同时是合并部位' })
        return
      }
      const ratio = Number(it.mergeRatio)
      if (!Number.isFinite(ratio) || ratio <= 0 || ratio > 1) {
        showNotify({ type: 'warning', message: '合并统计比例必须为大于 0 且不超过 1 的数字（半喷填 0.5）' })
        return
      }
    }
    for (const r of form.modelRules) {
      if (!r.categoryId || !r.keyword.trim()) {
        showNotify({ type: 'warning', message: '车型专属价格需选部位并填车型关键词（如：汉兰达）' })
        return
      }
      if (!Number.isFinite(Number(r.price)) || Number(r.price) < 0) {
        showNotify({ type: 'warning', message: '车型专属价格必须不小于 0' })
        return
      }
      if (hasFinalValue(r.finalCoefficient)) {
        const f = Number(r.finalCoefficient)
        if (!Number.isFinite(f) || f < 0 || f > 9999) {
          showNotify({ type: 'warning', message: '车型专属最终幅数必须不小于 0' })
          return
        }
      }
    }

    try {
      await showConfirmDialog({
        title: '确认保存元价换算配置？',
        message: `将以元价配置替换「${currentShopName.value}」原有幅数系数（首次启用前的旧系数会自动备份，可随时一键恢复）。${form.recalcPendingOrders ? '同时会改写未封单、未审核工单的幅数（手改明细保留）。' : ''}`,
      })
    }
    catch {
      return
    }
  }

  saving.value = true
  try {
    const res = await saveShopPriceConfig(currentShopId.value, buildPayload())
    const extra = form.enabled && form.recalcPendingOrders ? `，已重算 ${res?.recalculatedOrders || 0} 张工单` : ''
    const backupTip = res?.backupCreated ? '，已备份启用前系数' : ''
    showNotify({ type: 'success', message: `${form.enabled ? '幅数标准已更新' : '配置已保存'}${extra}${backupTip}` })
    await Promise.all([loadConfig(), refreshShops()])
  }
  catch {
    // 拦截器已弹出错误提示
  }
  finally {
    saving.value = false
  }
}

async function handleRestore() {
  try {
    await showConfirmDialog({
      title: '恢复启用前系数？',
      message: `将用首次启用价格换算前的备份覆盖「${currentShopName.value}」当前门店系数并关闭价格换算。`,
    })
  }
  catch {
    return
  }
  saving.value = true
  try {
    const res = await restoreShopPriceConfig(currentShopId.value)
    showNotify({ type: 'success', message: `已恢复 ${res?.restoredStandards || 0} 条启用前门店系数` })
    await loadConfig()
  }
  catch {
    // 拦截器已弹出错误提示
  }
  finally {
    saving.value = false
  }
}

onMounted(async () => {
  try {
    const [, catList] = await Promise.all([
      refreshShops(),
      getCategories(),
    ])
    categories.value = (catList || [])
      .filter((c: any) => !c.shopId)
      .sort((a: any, b: any) => (a.sortOrder || 0) - (b.sortOrder || 0))
    const yf = shopColumns.value.find(s => s.text.includes('广州元丰')) || shopColumns.value[0]
    if (yf) {
      currentShopId.value = yf.value
      await loadConfig()
    }
  }
  catch {
    showNotify({ type: 'danger', message: '初始化数据失败，请下拉重试' })
  }
})
</script>

<template>
  <div class="mpr-page">
    <van-nav-bar
      title="门店元价设置"

      left-arrow placeholder safe-area-inset-top fixed
      @click-left="goBack()"
    />

    <div class="mpr-body" :class="{ 'has-restore': hasBackup }">
      <!-- 门店选择 -->
      <div class="mcard shop-pick" @click="showShopPicker = true">
        <div class="shop-pick-left">
          <div class="shop-label">
            当前门店
          </div>
          <div class="shop-name">
            {{ currentShopName }}
          </div>
        </div>
        <van-icon name="arrow" size="16" color="#969799" />
      </div>

      <div v-if="loading" class="loading-box">
        <van-loading size="20px">
          加载中...
        </van-loading>
      </div>

      <template v-else-if="currentShopId">
        <!-- 基础开关 -->
        <div class="mcard">
          <div class="row-between">
            <div>
              <div class="title-main">
                启用价格换算
              </div>
              <div class="sub-tip">
                开启后按「单价 ÷ 默认金额」生成幅数标准；关闭则走原模板系数
              </div>
            </div>
            <van-switch v-model="form.enabled" size="22px" />
          </div>

          <template v-if="form.enabled">
            <div class="field-row">
              <span class="field-label">默认金额（元/幅）</span>
              <input v-model="form.basePaintPrice" type="number" inputmode="decimal" class="num-input" placeholder="165">
            </div>
            <div class="row-between mt10">
              <div>
                <div class="title-main">
                  忽略特殊车漆
                </div>
                <div class="sub-tip">
                  建单页不显示特殊车漆，也不乘特殊漆倍数
                </div>
              </div>
              <van-switch v-model="form.ignoreSpecialPaint" size="22px" />
            </div>
          </template>
        </div>

        <div class="mcard">
          <div class="row-between">
            <div>
              <div class="title-main">
                自动生成工单号
              </div>
              <div class="sub-tip">
                无原厂工单号时，留空按「日期+车牌/尾号」自动编号
              </div>
            </div>
            <van-switch v-model="form.autoGenerateOrderNo" size="22px" />
          </div>
          <div class="row-between mt10">
            <div>
              <div class="title-main">
                允许车架尾号作车牌
              </div>
              <div class="sub-tip">
                车牌栏可填车架后 6~8 位（推荐后 6 位）；有完整 VIN 档案时自动带出完整车牌
              </div>
            </div>
            <van-switch v-model="form.allowVinSuffixPlate" size="22px" />
          </div>
          <div class="row-between mt10">
            <div>
              <div class="title-main">
                显示产值金额
              </div>
              <div class="sub-tip">
                开启后仅超管可见本车与当月金额；关闭后所有人（含超管）隐藏金额
              </div>
            </div>
            <van-switch v-model="form.showAmount" size="22px" />
          </div>
        </div>

        <template v-if="form.enabled">
          <!-- 部位元价 -->
          <div class="section-head">
            <span>部位幅数标准（原系统部位）</span>
            <span class="count-tag">{{ form.items.length }}</span>
          </div>
          <div class="mcard list-card">
            <div class="sub-tip">
              参考幅数＝单价÷默认金额；最终幅数用于给师傅结算（可取整如 0.5、1、2），留空就用参考幅数。填了最终幅数的部位不受后续改默认金额影响。
              半喷等部位可设「合并统计到」主部位与比例，导出 Excel 时不单独成列、数量×比例并入主部位列。
            </div>
            <div v-for="(row, idx) in form.items" :key="idx" class="item-block">
              <div class="item-head">
                <button type="button" class="cat-select-btn" @click="openItemPicker(row, idx)">
                  <span :class="{ placeholder: !row.categoryId }">{{ categoryName(row.categoryId) || '请选择部位' }}</span>
                  <van-icon name="arrow" size="14" color="#969799" />
                </button>
                <button type="button" class="del-btn" @click="removeItem(idx)">
                  <van-icon name="cross" size="16" />
                </button>
              </div>
              <div class="item-meta">
                <div class="price-wrap">
                  <span class="small-label">单价</span>
                  <input
                    v-model="row.price"
                    type="number"
                    inputmode="decimal"
                    class="price-input"
                    :disabled="row.isGift"
                    placeholder="0"
                  >
                  <span class="unit">元</span>
                </div>
                <label class="gift-wrap">
                  <van-checkbox :model-value="row.isGift" icon-size="16px" @update:model-value="val => onGiftChange(row, val)">赠送</van-checkbox>
                </label>
              </div>
              <div class="final-row">
                <span class="ref-text">参考 {{ coeffOf(row.price, row.isGift).toFixed(2) }} 幅</span>
                <div class="final-input-wrap">
                  <span class="small-label">最终幅数</span>
                  <input
                    v-model="row.finalCoefficient"
                    type="number"
                    inputmode="decimal"
                    class="final-input"
                    :placeholder="`留空用 ${coeffOf(row.price, row.isGift).toFixed(2)}`"
                  >
                </div>
                <span class="preview-text">按 {{ effectiveCoeff(row.price, row.isGift, row.finalCoefficient).toFixed(2) }} 幅</span>
              </div>
              <div class="merge-row">
                <span class="small-label">合并统计到</span>
                <button
                  type="button"
                  class="merge-select-btn"
                  :class="{ placeholder: !row.mergeToCategoryId }"
                  @click="openMergeTargetPicker(row)"
                >
                  {{ row.mergeToCategoryId ? (categoryName(row.mergeToCategoryId) || '请选择主部位') : '不合并（导出独立成列）' }}
                </button>
                <template v-if="row.mergeToCategoryId">
                  <span class="small-label">比例</span>
                  <input
                    v-model="row.mergeRatio"
                    type="number"
                    inputmode="decimal"
                    class="ratio-input"
                    placeholder="0.5"
                  >
                </template>
              </div>
            </div>
            <div v-if="!form.items.length" class="empty-tip">
              暂未配置部位，点击下方按钮添加
            </div>
            <div class="add-btn-row">
              <van-button class="add-btn" plain block type="primary" size="small" icon="plus" @click="addItem">
                添加部位
              </van-button>
              <van-button class="add-btn" plain block type="primary" size="small" icon="plus" @click="openHalfSprayPicker">
                添加半喷部位
              </van-button>
            </div>
          </div>

          <!-- 车型专属价格 -->
          <div class="section-head">
            <span>车型专属价格（全车包干可选）</span>
            <span class="count-tag">{{ form.modelRules.length }}</span>
          </div>
          <div class="mcard list-card">
            <div class="sub-tip mb8">
              工单车型包含关键词时优先按此价格折算，未匹配则用上方默认系数
            </div>
            <div v-for="(row, idx) in form.modelRules" :key="idx" class="item-block">
              <div class="item-head">
                <button type="button" class="cat-select-btn" @click="openModelItemPicker(row)">
                  <span :class="{ placeholder: !row.categoryId }">{{ categoryName(row.categoryId) || '选择部位' }}</span>
                  <van-icon name="arrow" size="14" color="#969799" />
                </button>
                <button type="button" class="del-btn" @click="removeModelRule(idx)">
                  <van-icon name="cross" size="16" />
                </button>
              </div>
              <div class="item-meta">
                <input v-model="row.keyword" class="kw-input" placeholder="车型关键词 如：汉兰达">
                <div class="price-wrap">
                  <input v-model="row.price" type="number" inputmode="decimal" class="price-input short" placeholder="价格">
                  <span class="unit">元</span>
                </div>
              </div>
              <div class="final-row">
                <span class="ref-text">参考 {{ coeffOf(row.price).toFixed(2) }} 幅</span>
                <div class="final-input-wrap">
                  <span class="small-label">最终幅数</span>
                  <input
                    v-model="row.finalCoefficient"
                    type="number"
                    inputmode="decimal"
                    class="final-input"
                    :placeholder="`留空用 ${coeffOf(row.price).toFixed(2)}`"
                  >
                </div>
                <span class="preview-text">按 {{ effectiveCoeff(row.price, false, row.finalCoefficient).toFixed(2) }} 幅</span>
              </div>
            </div>
            <div v-if="!form.modelRules.length" class="empty-tip">
              无车型专属价格时全部按默认系数计算
            </div>
            <van-button class="add-btn" plain block type="primary" size="small" icon="plus" @click="addModelRule">
              添加车型专属价格
            </van-button>
          </div>

          <!-- 重算选项 -->
          <div class="mcard recalc-card">
            <van-checkbox v-model="form.recalcPendingOrders" icon-size="16px">
              同时重算未封单的草稿/待审核工单幅数
            </van-checkbox>
            <div class="sub-tip mt6">
              默认只更新幅数标准（系数），已保存工单不变；勾选后手改过的明细仍保留。
            </div>
            <van-button class="preview-btn" plain type="default" size="small" :disabled="!form.enabled" @click="handlePreviewRecalc">
              预览影响工单
            </van-button>
          </div>
        </template>
      </template>
    </div>

    <!-- 底部固定保存栏 -->
    <div class="mpr-footer">
      <van-button v-if="hasBackup" type="warning" plain round block :loading="saving" :disabled="loading || !currentShopId" @click="handleRestore">
        恢复启用前系数
      </van-button>
      <van-button type="primary" round block :loading="saving" :disabled="loading || !currentShopId" @click="handleSave">
        {{ form.enabled ? '保存并重算幅数标准' : '保存配置' }}
      </van-button>
    </div>

    <PopupPicker v-model:show="showShopPicker" :columns="shopColumns" title="选择门店" :model-value="currentShopId" @confirm="onShopConfirm" />
    <PopupPicker v-model:show="showCatPicker" :columns="catPickerColumns" :title="catPickerTitle" @confirm="handleCatConfirm" />
  </div>
</template>

<route lang="json5">
{
  name: '/manage/price-rule',
  meta: {
    hideNavBar: true
  }
}
</route>

<style scoped lang="less">
.mpr-page {
  min-height: 100vh;
  background: var(--color-bg, #f6f7f9);
}

.mpr-body {
  padding: 12px 14px calc(90px + env(safe-area-inset-bottom));
  display: flex;
  flex-direction: column;
  gap: 10px;

  &.has-restore {
    padding-bottom: calc(140px + env(safe-area-inset-bottom));
  }
}

.mcard {
  background: var(--color-surface, #fff);
  border-radius: 12px;
  padding: 14px;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.04);
}

.shop-pick {
  display: flex;
  align-items: center;
  justify-content: space-between;
  cursor: pointer;

  &:active {
    background: #f2f3f5;
  }
}

.shop-label {
  font-size: 12px;
  color: var(--text-tertiary, #969799);
}

.shop-name {
  margin-top: 4px;
  font-size: 16px;
  font-weight: 600;
  color: var(--text-primary, #323233);
}

.loading-box {
  padding: 40px 0;
  display: flex;
  justify-content: center;
}

.row-between {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.mt10 {
  margin-top: 12px;
}

.mt6 {
  margin-top: 6px;
}

.mb8 {
  margin-bottom: 8px;
}

.title-main {
  font-size: 15px;
  font-weight: 600;
  color: var(--text-primary, #323233);
}

.sub-tip {
  margin-top: 4px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-tertiary, #969799);
}

.field-row {
  margin-top: 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-top: 12px;
  border-top: 1px solid var(--color-border, #ebedf0);
}

.field-label {
  font-size: 14px;
  color: var(--text-primary, #323233);
}

.num-input {
  width: 120px;
  text-align: right;
  border: 1px solid var(--color-border, #dcdee0);
  border-radius: 8px;
  padding: 7px 10px;
  font-size: 15px;
  font-weight: 600;
  outline: none;
  background: var(--color-surface, #fff);
}

.section-head {
  margin-top: 4px;
  padding: 0 4px;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-secondary, #646566);
}

.count-tag {
  padding: 1px 8px;
  border-radius: 10px;
  background: #e8f0fe;
  color: #1677ff;
  font-size: 12px;
}

.list-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.item-block {
  padding: 10px 12px;
  border: 1px solid var(--color-border, #ebedf0);
  border-radius: 10px;
  background: var(--color-bg, #fafbfc);
}

.item-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.cat-select-btn {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  background: var(--color-surface, #fff);
  border: 1px solid var(--color-border, #dcdee0);
  border-radius: 8px;
  padding: 8px 10px;
  font-size: 14px;
  font-weight: 500;
  color: var(--text-primary, #323233);
}

.cat-select-btn .placeholder {
  color: #c8c9cc;
  font-weight: 400;
}

.del-btn {
  padding: 6px;
  border: none;
  background: transparent;
  color: #ee0a24;
}

.item-meta {
  margin-top: 8px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}

.price-wrap {
  display: flex;
  align-items: center;
  gap: 4px;
}

.small-label {
  font-size: 12px;
  color: var(--text-secondary, #646566);
}

.price-input {
  width: 76px;
  padding: 5px 8px;
  border: 1px solid var(--color-border, #dcdee0);
  border-radius: 6px;
  font-size: 14px;
  background: var(--color-surface, #fff);
  outline: none;

  &:disabled {
    background: #f2f3f5;
    color: #969799;
  }

  &.short {
    width: 76px;
  }
}

.unit {
  font-size: 12px;
  color: var(--text-tertiary, #969799);
}

.kw-input {
  flex: 1;
  min-width: 120px;
  padding: 5px 8px;
  border: 1px solid var(--color-border, #dcdee0);
  border-radius: 6px;
  font-size: 13px;
  background: var(--color-surface, #fff);
  outline: none;
}

.gift-wrap {
  display: flex;
  align-items: center;
  font-size: 13px;
}

.preview-text {
  margin-left: auto;
  font-size: 12px;
  font-weight: 600;
  color: #1677ff;
}

.final-row {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px dashed var(--color-border, #ebedf0);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}

.ref-text {
  font-size: 12px;
  color: var(--text-tertiary, #969799);
}

.final-input-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
}

.final-input {
  width: 108px;
  padding: 5px 8px;
  border: 1px solid #1677ff55;
  border-radius: 6px;
  font-size: 14px;
  font-weight: 600;
  background: var(--color-surface, #fff);
  outline: none;
}

.empty-tip {
  text-align: center;
  padding: 10px 0;
  font-size: 12px;
  color: var(--text-tertiary, #969799);
}

.merge-row {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px dashed var(--color-border, #ebedf0);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
}

.merge-select-btn {
  flex: 1;
  min-width: 0;
  max-width: 200px;
  padding: 5px 8px;
  border: 1px solid var(--color-border, #dcdee0);
  border-radius: 6px;
  background: var(--color-surface, #fff);
  font-size: 13px;
  color: var(--text-primary, #323233);
  text-align: left;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.merge-select-btn.placeholder {
  color: #969799;
}

.ratio-input {
  width: 64px;
  padding: 5px 8px;
  border: 1px solid var(--color-border, #dcdee0);
  border-radius: 6px;
  font-size: 13px;
  background: var(--color-surface, #fff);
  outline: none;
}

.add-btn-row {
  display: flex;
  gap: 8px;
}

.add-btn {
  flex: 1;
  min-width: 0;
  margin-top: 4px;
}

.recalc-card {
  font-size: 13px;

  .preview-btn {
    margin-top: 8px;
  }
}

.mpr-footer {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 10;
  padding: 10px 14px calc(10px + env(safe-area-inset-bottom));
  background: var(--color-surface, #fff);
  box-shadow: 0 -2px 8px rgba(0, 0, 0, 0.06);
}
</style>
