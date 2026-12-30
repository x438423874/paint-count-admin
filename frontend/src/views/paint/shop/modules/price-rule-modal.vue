<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { NAlert, NButton, NCheckbox, NDivider, NInput, NInputNumber, NModal, NSelect, NSwitch, NTable } from 'naive-ui';
import {
  ensureShopHalfSprayCategory,
  fetchPaintCategoryList,
  fetchShopPriceConfig,
  previewShopPriceConfigRecalc,
  restoreShopPriceConfig,
  saveShopPriceConfig
} from '@/service/api';
import { useShopOptions } from '@/hooks/business/use-shop-options';

interface ItemRow {
  categoryId: string;
  price: number | null;
  isGift: boolean;
  finalCoefficient: number | null;
  /** 合并统计到的主部位 ID（半喷等部位导出时并入主部位列） */
  mergeToCategoryId?: string | null;
  /** 合并比例（默认 0.5） */
  mergeRatio?: number | null;
}

interface ModelRuleRow {
  categoryId: string;
  keyword: string;
  price: number | null;
  finalCoefficient: number | null;
}

const props = defineProps<{
  shopId: string;
  shopName: string;
}>();

const emit = defineEmits<{ (e: 'submitted'): void }>();

const visible = defineModel<boolean>('show', { default: false });
const { refreshShops } = useShopOptions();

const loading = ref(false);
const submitting = ref(false);
const hasBackup = ref(false);
const categories = ref<{ id: string; name: string; code?: string }[]>([]);
const halfPickerVisible = ref(false);
const halfMainId = ref<string | null>(null);
const halfAdding = ref(false);

const model = reactive({
  enabled: false,
  basePaintPrice: 165 as number | null,
  ignoreSpecialPaint: true,
  autoGenerateOrderNo: false,
  allowVinSuffixPlate: false,
  showAmount: true,
  recalcPendingOrders: false,
  items: [] as ItemRow[],
  modelRules: [] as ModelRuleRow[]
});

function roundHalfUp(value: number, decimals: number) {
  if (!Number.isFinite(value)) return 0;
  const f = 10 ** decimals;
  return (value >= 0 ? Math.round(value * f + 1e-9) : -Math.round(-value * f + 1e-9)) / f;
}

const safeBasePrice = computed(() => {
  const b = Number(model.basePaintPrice);
  return Number.isFinite(b) && b > 0 ? b : 165;
});

function coeffPreview(price: number | null, isGift?: boolean) {
  if (isGift || !price || price <= 0) return 0;
  return roundHalfUp(price / safeBasePrice.value, 4);
}

/** 生效幅数（系数）：最终幅数已填（含0）优先，留空用参考幅数 */
function effectiveCoeff(price: number | null, isGift?: boolean, finalC?: number | null) {
  if (finalC !== null && finalC !== undefined && String(finalC) !== '' && Number.isFinite(Number(finalC))) {
    return roundHalfUp(Number(finalC), 4);
  }
  return coeffPreview(price, isGift);
}

function allCategoryOptions() {
  return categories.value.map(c => ({ label: c.name, value: c.id }));
}

function itemCategoryOptions(currentId: string) {
  const used = new Set(model.items.map(i => i.categoryId).filter(id => id && id !== currentId));
  return categories.value.filter(c => !used.has(c.id)).map(c => ({ label: c.name, value: c.id }));
}

async function loadData() {
  if (!props.shopId) return;
  loading.value = true;
  try {
    const [{ data: cfg, error: cfgErr }, { data: cats, error: catErr }] = await Promise.all([
      fetchShopPriceConfig(props.shopId),
      fetchPaintCategoryList()
    ]);
    if (catErr || !cats) return;
    categories.value = (cats as any[])
      .filter((c: any) => !c.shopId || c.shopId === props.shopId)
      .sort((a: any, b: any) => (a.sortOrder || 0) - (b.sortOrder || 0))
      .map((c: any) => ({ id: c.id, name: c.name, code: c.code }));
    hasBackup.value = Boolean(cfg?.hasBackup);
    if (!cfgErr && cfg) {
      model.enabled = Boolean(cfg.enabled);
      model.basePaintPrice = Number(cfg.basePaintPrice) > 0 ? Number(cfg.basePaintPrice) : 165;
      model.ignoreSpecialPaint = cfg.ignoreSpecialPaint !== undefined ? Boolean(cfg.ignoreSpecialPaint) : true;
      model.autoGenerateOrderNo = Boolean(cfg.autoGenerateOrderNo);
      model.allowVinSuffixPlate = Boolean(cfg.allowVinSuffixPlate);
      model.showAmount = cfg.showAmount !== false;
      model.items = (cfg.items || []).map(it => ({
        categoryId: it.categoryId,
        price: Number(it.price) || 0,
        isGift: Boolean(it.isGift),
        finalCoefficient:
          it.finalCoefficient !== null && it.finalCoefficient !== undefined ? Number(it.finalCoefficient) : null,
        mergeToCategoryId: it.mergeToCategoryId || null,
        mergeRatio:
          it.mergeToCategoryId && it.mergeRatio !== null && it.mergeRatio !== undefined ? Number(it.mergeRatio) : null
      }));
      model.modelRules = (cfg.modelRules || []).map(r => ({
        categoryId: r.categoryId,
        keyword: r.keyword,
        price: Number(r.price) || 0,
        finalCoefficient:
          r.finalCoefficient !== null && r.finalCoefficient !== undefined ? Number(r.finalCoefficient) : null
      }));
    } else {
      model.enabled = false;
      model.basePaintPrice = 165;
      model.ignoreSpecialPaint = true;
      model.items = [];
      model.modelRules = [];
    }
    model.recalcPendingOrders = false;
  } finally {
    loading.value = false;
  }
}

watch(visible, show => {
  if (show) loadData();
});

function addItem() {
  const used = new Set(model.items.map(i => i.categoryId));
  const next = categories.value.find(c => !used.has(c.id));
  model.items.push({
    categoryId: next?.id || '',
    price: 165,
    isGift: false,
    finalCoefficient: null,
    mergeToCategoryId: null,
    mergeRatio: null
  });
}

function removeItem(idx: number) {
  const removed = model.items[idx];
  model.items.splice(idx, 1);
  // 被删除部位若是其他行的合并目标，同步清除合并设置，避免保存时报错
  if (removed?.categoryId) {
    for (const row of model.items) {
      if (row.mergeToCategoryId === removed.categoryId) {
        row.mergeToCategoryId = null;
        row.mergeRatio = null;
      }
    }
  }
}

/** 「合并统计到」可选主部位：当前已配置的部位（不含自身，合并部位不能再作为主部位） */
function mergeTargetOptions(row: ItemRow) {
  const seen = new Set<string>();
  const opts: { label: string; value: string }[] = [];
  for (const it of model.items) {
    if (it.categoryId && it.categoryId !== row.categoryId && !it.mergeToCategoryId && !seen.has(it.categoryId)) {
      seen.add(it.categoryId);
      const cat = categories.value.find(c => c.id === it.categoryId);
      if (cat) opts.push({ label: cat.name, value: it.categoryId });
    }
  }
  return opts;
}

function onMergeTargetChange(row: ItemRow, val: string | null) {
  row.mergeToCategoryId = val || null;
  if (val) {
    const r = Number(row.mergeRatio);
    if (!Number.isFinite(r) || r <= 0 || r > 1) row.mergeRatio = 0.5;
  } else {
    row.mergeRatio = null;
  }
}

/** 可添加半喷部位的主部位：已配置、非合并部位、且尚未配置其半喷部位 */
const halfMainOptions = computed(() => {
  const targeted = new Set(model.items.map(i => i.mergeToCategoryId).filter(Boolean) as string[]);
  const seen = new Set<string>();
  const opts: { label: string; value: string }[] = [];
  for (const it of model.items) {
    if (it.categoryId && !it.mergeToCategoryId && !targeted.has(it.categoryId) && !seen.has(it.categoryId)) {
      seen.add(it.categoryId);
      const cat = categories.value.find(c => c.id === it.categoryId);
      if (cat && !cat.name.includes('半喷')) {
        opts.push({ label: cat.name, value: it.categoryId });
      }
    }
  }
  return opts;
});

function openHalfSprayPicker() {
  if (!halfMainOptions.value.length) {
    window.$message?.warning('请先添加并配置主部位（如 前后杠）的元价行，再添加半喷部位');
    return;
  }
  halfMainId.value = halfMainOptions.value[0].value;
  halfPickerVisible.value = true;
}

async function confirmAddHalfSpray() {
  const mainId = halfMainId.value;
  const mainRow = model.items.find(i => i.categoryId === mainId && !i.mergeToCategoryId);
  if (!mainRow) {
    window.$message?.warning('请选择要半喷的主部位');
    return;
  }
  halfAdding.value = true;
  try {
    const { data, error } = await ensureShopHalfSprayCategory(props.shopId, mainRow.categoryId);
    if (error || !data) return;
    const halfCat = data.category;
    if (!categories.value.some(c => c.id === halfCat.id)) categories.value.push(halfCat);
    if (model.items.some(i => i.categoryId === halfCat.id)) {
      window.$message?.warning(`「${halfCat.name}」已在元价配置中，无需重复添加`);
      halfPickerVisible.value = false;
      return;
    }
    const mainPrice = mainRow.isGift ? 0 : Number(mainRow.price) || 0;
    const mainEff = effectiveCoeff(mainPrice, mainRow.isGift, mainRow.finalCoefficient);
    const rawRatio = Number(data.mergeRatio);
    const ratio = Number.isFinite(rawRatio) && rawRatio > 0 && rawRatio <= 1 ? rawRatio : 0.5;
    const halfPrice = roundHalfUp(mainPrice * ratio, 2);
    const halfCoeff = roundHalfUp(mainEff * ratio, 4);
    model.items.push({
      categoryId: halfCat.id,
      price: halfPrice,
      isGift: false,
      finalCoefficient: halfCoeff,
      mergeToCategoryId: mainRow.categoryId,
      mergeRatio: ratio
    });
    halfPickerVisible.value = false;
    halfMainId.value = null;
    const mainName = categories.value.find(c => c.id === mainRow.categoryId)?.name || '';
    window.$message?.success(
      `已添加「${halfCat.name}」：单价 ${halfPrice} 元、最终幅数 ${halfCoeff} 幅，导出合并到「${mainName}」按 ${ratio} 计`
    );
  } finally {
    halfAdding.value = false;
  }
}

function onGiftChange(row: ItemRow, val: boolean) {
  row.isGift = val;
  if (val) row.price = 0;
  else if (!row.price) row.price = 165;
}

function addModelRule() {
  const defaultCat =
    model.items.find(i => i.categoryId)?.categoryId ||
    categories.value.find(c => c.name.includes('全车'))?.id ||
    categories.value[0]?.id ||
    '';
  model.modelRules.push({ categoryId: defaultCat, keyword: '', price: 2100, finalCoefficient: null });
}

function removeModelRule(idx: number) {
  model.modelRules.splice(idx, 1);
}

function confirmDialog(options: { title: string; content: string; positiveText: string }): Promise<boolean> {
  return new Promise(resolve => {
    const d = window.$dialog?.warning({
      ...options,
      negativeText: '取消',
      onPositiveClick: () => resolve(true),
      onNegativeClick: () => {
        resolve(false);
        d?.destroy();
      },
      onClose: () => {
        resolve(false);
        d?.destroy();
      }
    });
    if (!d) resolve(true);
  });
}

function buildPayload() {
  return {
    enabled: model.enabled,
    basePaintPrice: Number(model.basePaintPrice) || 165,
    ignoreSpecialPaint: model.ignoreSpecialPaint,
    autoGenerateOrderNo: model.autoGenerateOrderNo,
    allowVinSuffixPlate: model.allowVinSuffixPlate,
    showAmount: model.showAmount,
    items: model.items.map(it => ({
      categoryId: it.categoryId,
      price: it.isGift ? 0 : Number(it.price) || 0,
      isGift: Boolean(it.isGift),
      finalCoefficient:
        it.finalCoefficient === null || it.finalCoefficient === undefined ? null : Number(it.finalCoefficient),
      mergeToCategoryId: it.mergeToCategoryId || undefined,
      mergeRatio: it.mergeToCategoryId ? Number(it.mergeRatio ?? 0.5) : undefined
    })),
    modelRules: model.modelRules.map(r => ({
      categoryId: r.categoryId,
      keyword: r.keyword.trim(),
      price: Number(r.price) || 0,
      finalCoefficient:
        r.finalCoefficient === null || r.finalCoefficient === undefined ? null : Number(r.finalCoefficient)
    })),
    recalcPendingOrders: model.enabled && model.recalcPendingOrders
  };
}

async function handlePreviewRecalc() {
  const { data, error } = await previewShopPriceConfigRecalc(props.shopId, buildPayload());
  if (error || !data) return;
  const lines = [
    `将影响 ${data.affectedOrders} 张未审核工单，跳过 ${data.skippedSealedOrders} 张封单月份工单，总幅数变化 ${data.totalPaintDelta >= 0 ? '+' : ''}${data.totalPaintDelta} 幅。`,
    ...data.details
      .slice(0, 8)
      .map(
        d =>
          `${d.orderNo || d.plateNumber || d.orderId}（${d.settlementMonth || '无月份'}）：${d.oldTotal} → ${d.newTotal}${d.delta ? ` (${d.delta > 0 ? '+' : ''}${d.delta})` : ''}`
      )
  ];
  if (data.affectedOrders > data.details.length)
    lines.push(`……另有 ${data.affectedOrders - data.details.length} 张工单受影响的明细已省略`);
  window.$dialog?.info({
    title: '重算影响预览（未写入）',
    content: lines.join('\n'),
    positiveText: '知道了'
  });
}

function validateItemRows(): boolean {
  for (const it of model.items) {
    if (!it.categoryId) {
      window.$message?.warning('存在未选择部位的行，请选择原系统部位或删除该行');
      return false;
    }
    if (!it.isGift && (it.price === null || it.price === undefined || Number(it.price) < 0)) {
      window.$message?.warning('请填写正确的部位单价（不小于 0）');
      return false;
    }
  }
  const ids = model.items.map(i => i.categoryId);
  if (new Set(ids).size !== ids.length) {
    window.$message?.warning('同一部位不能重复配置，请合并后保存');
    return false;
  }
  return true;
}

function validateMergeRows(): boolean {
  const rowByCat = new Map(model.items.filter(i => i.categoryId).map(i => [i.categoryId, i]));
  for (const it of model.items.filter(row => row.mergeToCategoryId)) {
    const target = rowByCat.get(it.mergeToCategoryId as string);
    if (!target) {
      window.$message?.warning('合并统计的目标部位不存在，请重新选择或清除合并设置');
      return false;
    }
    if (target.mergeToCategoryId) {
      window.$message?.warning('合并统计只支持一级合并，目标部位不能同时是合并部位');
      return false;
    }
    const ratio = Number(it.mergeRatio);
    if (!Number.isFinite(ratio) || ratio <= 0 || ratio > 1) {
      window.$message?.warning('合并统计比例必须为大于 0 且不超过 1 的数字（半喷填 0.5）');
      return false;
    }
  }
  return true;
}

function validateModelRules(): boolean {
  for (const r of model.modelRules) {
    if (!r.categoryId || !r.keyword.trim()) {
      window.$message?.warning('车型专属价格需选择部位并填写车型关键词（如：汉兰达）');
      return false;
    }
    if (r.price === null || r.price === undefined || Number(r.price) < 0) {
      window.$message?.warning('请填写正确的车型专属价格');
      return false;
    }
  }
  return true;
}

function validateConfig(): boolean {
  if (!model.enabled) return true;
  const b = Number(model.basePaintPrice);
  if (!Number.isFinite(b) || b <= 0) {
    window.$message?.warning('请填写大于 0 的默认金额（元/幅）');
    return false;
  }
  return validateItemRows() && validateMergeRows() && validateModelRules();
}

async function confirmSave(): Promise<boolean> {
  const tips: string[] = [];
  if (model.enabled) {
    tips.push('以元价配置替换门店原有幅数系数（首次启用前的旧系数会自动备份，可随时一键恢复）');
  }
  if (model.enabled && model.recalcPendingOrders) {
    tips.push('改写一个或多个未封单、未审核工单的幅数（手改过的明细保留）');
  }
  if (!tips.length) return true;
  return confirmDialog({
    title: '确认保存元价换算配置',
    content: `${tips.join('；')}。是否继续？`,
    positiveText: '确认保存'
  });
}

async function handleSave() {
  if (!validateConfig() || !(await confirmSave())) return;

  submitting.value = true;
  try {
    const { data, error } = await saveShopPriceConfig(props.shopId, buildPayload());
    if (error || !data) return;
    const extra =
      model.enabled && model.recalcPendingOrders ? `，已重算 ${data.recalculatedOrders || 0} 张未审核工单` : '';
    const backupTip = data.backupCreated ? '，已备份启用前系数' : '';
    window.$message?.success(`${model.enabled ? '幅数标准（系数）已更新' : '配置已保存'}${extra}${backupTip}`);
    visible.value = false;
    refreshShops().catch(() => undefined);
    emit('submitted');
  } finally {
    submitting.value = false;
  }
}

async function handleRestore() {
  const ok = await confirmDialog({
    title: '恢复启用前系数',
    content: `将用首次启用价格换算前的备份覆盖「${props.shopName}」当前门店系数并关闭价格换算，是否继续？`,
    positiveText: '确认恢复'
  });
  if (!ok) return;
  submitting.value = true;
  try {
    const { data, error } = await restoreShopPriceConfig(props.shopId);
    if (error || !data) return;
    window.$message?.success(`已恢复 ${data.restoredStandards} 条启用前门店系数`);
    await loadData();
    emit('submitted');
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <NModal
    v-model:show="visible"
    preset="card"
    :title="`门店元价设置 - ${shopName}`"
    class="cc-modal"
    style="width: 960px; max-width: 96vw"
  >
    <div class="pr-body" :style="{ opacity: loading ? 0.6 : 1 }">
      <div class="pr-top">
        <div class="pr-field">
          <span class="pr-label">启用价格换算</span>
          <NSwitch v-model:value="model.enabled" />
          <span class="pr-hint">关闭时门店完全按原有标准模板/系数计算</span>
        </div>
        <template v-if="model.enabled">
          <div class="pr-field">
            <span class="pr-label">默认金额</span>
            <NInputNumber
              v-model:value="model.basePaintPrice"
              :min="0.01"
              :precision="2"
              :step="5"
              style="width: 140px"
            />
            <span class="pr-hint">元 / 幅（默认 165，改后下方系数自动重算）</span>
          </div>
          <div class="pr-field">
            <span class="pr-label">忽略特殊车漆</span>
            <NSwitch v-model:value="model.ignoreSpecialPaint" />
            <span class="pr-hint">开启后建单页不显示特殊车漆，也不乘特殊漆倍数</span>
          </div>
        </template>
        <div class="pr-field">
          <span class="pr-label">自动生成工单号</span>
          <NSwitch v-model:value="model.autoGenerateOrderNo" />
          <span class="pr-hint">开启后工单号留空按「日期+车牌/尾号」自动生成，同日同车多自动加序号</span>
        </div>
        <div class="pr-field">
          <span class="pr-label">允许车架尾号作车牌</span>
          <NSwitch v-model:value="model.allowVinSuffixPlate" />
          <span class="pr-hint">开启后车牌栏可填 6~8 位车架尾号（推荐后 6 位）；有完整车架档案时自动带出完整车牌</span>
        </div>
        <div class="pr-field">
          <span class="pr-label">显示产值金额</span>
          <NSwitch v-model:value="model.showAmount" />
          <span class="pr-hint">
            开启后仅超级管理员可见本车金额与当月金额（管理员、负责人、员工均不可见）；关闭后所有人隐藏金额
          </span>
        </div>
      </div>

      <NAlert v-if="model.enabled" type="info" :bordered="false" class="pr-alert">
        <div>
          <b>参考幅数</b>
          ＝单价 ÷ 默认金额自动换算（如 180÷165≈1.09）；
          <b>最终幅数</b>
          是您实际给师傅结算的幅数标准（可取整，如 1.1、0.5、2）。
        </div>
        <div>
          <b>最终幅数留空就用参考幅数</b>
          ；填了最终幅数后，以后修改默认金额重算也不会覆盖它。保存后建单自动按最终生效幅数计算，单张工单仍可手改幅数。
        </div>
        <div>
          <b>合并统计到</b>
          ：用于半喷等按比例计幅的部位（如「前后杠半喷」合并到「前后杠」、比例 0.5）。导出 Excel 时不单独成列，数量 ×
          比例并入主部位列，合计部位也按折算数量统计；建单、算幅、金额仍按该部位自身系数计算。
        </div>
      </NAlert>

      <template v-if="model.enabled">
        <NDivider title-placement="left" class="pr-divider">部位幅数标准（全部使用原系统部位）</NDivider>
        <NTable size="small" :bordered="false" :single-line="false">
          <thead>
            <tr>
              <th style="width: 155px">部位</th>
              <th style="width: 48px">赠送</th>
              <th style="width: 100px">单价（元）</th>
              <th style="width: 70px">参考幅数</th>
              <th style="width: 130px">最终幅数（留空用参考）</th>
              <th style="width: 80px">实际执行幅数</th>
              <th style="width: 165px">合并统计到（导出用）</th>
              <th style="width: 50px">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(row, idx) in model.items" :key="idx">
              <td>
                <NSelect
                  v-model:value="row.categoryId"
                  :options="itemCategoryOptions(row.categoryId)"
                  placeholder="选择原系统部位"
                  filterable
                />
              </td>
              <td>
                <NSwitch :value="row.isGift" size="small" @update:value="val => onGiftChange(row, val)" />
              </td>
              <td>
                <NInputNumber
                  v-model:value="row.price"
                  :min="0"
                  :precision="2"
                  :disabled="row.isGift"
                  placeholder="元"
                  style="width: 100%"
                />
              </td>
              <td class="pr-ref">{{ coeffPreview(row.price, row.isGift).toFixed(2) }}</td>
              <td>
                <NInputNumber
                  v-model:value="row.finalCoefficient"
                  :min="0"
                  :precision="2"
                  clearable
                  :placeholder="`留空用 ${coeffPreview(row.price, row.isGift).toFixed(2)}`"
                  style="width: 100%"
                />
              </td>
              <td class="pr-num">{{ effectiveCoeff(row.price, row.isGift, row.finalCoefficient).toFixed(2) }}</td>
              <td>
                <div class="pr-merge-cell">
                  <NSelect
                    v-model:value="row.mergeToCategoryId"
                    :options="mergeTargetOptions(row)"
                    placeholder="不合并"
                    size="small"
                    clearable
                    filterable
                    @update:value="val => onMergeTargetChange(row, val)"
                  />
                  <div v-if="row.mergeToCategoryId" class="pr-merge-ratio">
                    <span class="pr-hint">比例</span>
                    <NInputNumber
                      v-model:value="row.mergeRatio"
                      :min="0.01"
                      :max="1"
                      :step="0.05"
                      :precision="2"
                      size="small"
                      style="width: 86px"
                    />
                  </div>
                </div>
              </td>
              <td>
                <NButton size="tiny" quaternary type="error" @click="removeItem(idx)">删除</NButton>
              </td>
            </tr>
            <tr v-if="!model.items.length">
              <td colspan="8" class="pr-empty">暂未配置部位，点击下方按钮从原系统部位中添加</td>
            </tr>
          </tbody>
        </NTable>
        <div class="pr-add-row">
          <NButton size="small" dashed @click="addItem">+ 添加部位</NButton>
          <NButton size="small" dashed type="primary" @click="openHalfSprayPicker">+ 添加半喷部位</NButton>
          <span class="pr-hint">
            提示：给师傅最终按「个/幅」整数或 0.5 档结算的部位，可直接在「最终幅数」填
            1、0.5；「添加半喷部位」会按主部位半价、半系数自动生成一行，导出时数量 × 0.5 并入主部位列。
          </span>
        </div>
        <div v-if="halfPickerVisible" class="pr-half-picker">
          <span class="pr-hint">选择要半喷的主部位：</span>
          <NSelect
            v-model:value="halfMainId"
            :options="halfMainOptions"
            size="small"
            filterable
            placeholder="选择主部位（如 前后杠）"
            style="width: 200px"
          />
          <NButton
            size="small"
            type="primary"
            :loading="halfAdding"
            :disabled="!halfMainId"
            @click="confirmAddHalfSpray"
          >
            确定添加
          </NButton>
          <NButton size="small" @click="halfPickerVisible = false">取消</NButton>
        </div>

        <NDivider title-placement="left" class="pr-divider">车型专属价格（可选，如全车喷漆按车型一口价）</NDivider>
        <NTable size="small" :bordered="false" :single-line="false">
          <thead>
            <tr>
              <th style="width: 170px">部位</th>
              <th style="width: 130px">车型关键词</th>
              <th style="width: 115px">单价（元）</th>
              <th style="width: 85px">参考幅数</th>
              <th style="width: 165px">最终幅数（留空用参考）</th>
              <th style="width: 90px">实际执行幅数</th>
              <th style="width: 55px">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(row, idx) in model.modelRules" :key="idx">
              <td>
                <NSelect
                  v-model:value="row.categoryId"
                  :options="allCategoryOptions()"
                  filterable
                  placeholder="如：全车外表"
                />
              </td>
              <td>
                <NInput v-model:value="row.keyword" placeholder="如：汉兰达" />
              </td>
              <td>
                <NInputNumber v-model:value="row.price" :min="0" :precision="2" style="width: 100%" />
              </td>
              <td class="pr-ref">{{ coeffPreview(row.price).toFixed(2) }}</td>
              <td>
                <NInputNumber
                  v-model:value="row.finalCoefficient"
                  :min="0"
                  :precision="2"
                  clearable
                  :placeholder="`留空用 ${coeffPreview(row.price).toFixed(2)}`"
                  style="width: 100%"
                />
              </td>
              <td class="pr-num">{{ effectiveCoeff(row.price, false, row.finalCoefficient).toFixed(2) }}</td>
              <td>
                <NButton size="tiny" quaternary type="error" @click="removeModelRule(idx)">删除</NButton>
              </td>
            </tr>
            <tr v-if="!model.modelRules.length">
              <td colspan="7" class="pr-empty">未配置时全部按上方部位幅数标准计算</td>
            </tr>
          </tbody>
        </NTable>
        <div class="pr-add-row">
          <NButton size="small" dashed @click="addModelRule">+ 添加车型专属价格</NButton>
          <span class="pr-hint">
            工单车型包含关键词时优先按此价格折算幅数（如全车外表：汉兰达 2200、凯美瑞 2100）。
          </span>
        </div>

        <div class="pr-recalc-box">
          <div class="pr-recalc-row">
            <NCheckbox v-model:checked="model.recalcPendingOrders">
              同时重算该门店未封单的草稿/待审核工单幅数（手改过的明细保留；已审核、已结算、已封单工单不动）
            </NCheckbox>
            <NButton size="tiny" tertiary type="info" :disabled="!model.enabled" @click="handlePreviewRecalc">
              预览影响
            </NButton>
          </div>
        </div>
      </template>
    </div>
    <template #footer>
      <div class="pr-foot">
        <NButton v-if="hasBackup" type="warning" ghost :loading="submitting" @click="handleRestore">
          恢复启用前系数
        </NButton>
        <NButton @click="visible = false">取消</NButton>
        <NButton type="primary" :loading="submitting" @click="handleSave">保存并重算幅数标准</NButton>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.pr-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.pr-top {
  display: flex;
  flex-wrap: wrap;
  gap: 16px 28px;
  align-items: center;
}

.pr-field {
  display: flex;
  align-items: center;
  gap: 10px;
}

.pr-label {
  color: var(--w-ink);
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
}

.pr-hint {
  color: var(--w-ink4);
  font-size: 12px;
}

.pr-alert {
  margin-top: 2px;
}

.pr-divider {
  margin: 10px 0 6px;
  font-size: 13px;
}

.pr-num {
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  color: #1677ff;
}

.pr-ref {
  font-variant-numeric: tabular-nums;
  color: var(--w-ink4);
}

.pr-empty {
  color: var(--w-ink4);
  text-align: center;
  font-size: 12.5px;
  padding: 14px 0;
}

.pr-add-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  margin-top: 6px;
}

.pr-merge-cell {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.pr-merge-ratio {
  display: flex;
  align-items: center;
  gap: 6px;
}

.pr-half-picker {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 6px;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--w-surf, #f8fafc);
}

.pr-recalc-box {
  margin-top: 10px;
  padding: 10px 12px;
  background: var(--w-surf, #f8fafc);
  border-radius: 8px;
}

.pr-recalc-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.pr-foot {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
