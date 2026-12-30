<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { onBeforeRouteLeave } from 'vue-router';
import { NButton, NImage, NInput, NInputNumber, NSelect, NTooltip } from 'naive-ui';
import {
  createWorkOrder,
  fetchCategoryFrequency,
  fetchOrderNoRules,
  fetchShopCategoriesWithStandard,
  fetchShopPriceConfig,
  fetchSpecialPaintList,
  fetchVehicleByPlate,
  fetchWorkOrderById,
  removeWorkOrderImage,
  updateWorkOrder,
  uploadWorkOrderImage
} from '@/service/api';
import type { OrderNoRule, PaintOrderStatus } from '@/service/api/paint';
import { fetchPaintVehiclePage } from '@/service/api/paint/vehicle';
import { useFormRules, useNaiveForm } from '@/hooks/common/form';
import { useShopOptions } from '@/hooks/business/use-shop-options';
import { compressDualImage } from '@/utils/image-compress';
import { analyzeOrderNoErrors } from '@/utils/order-no-rule';
import { canCreateWorkOrder, canOcr, canUpdateWorkOrder, isSuperAdmin } from '@/utils/permission';
import { formatMoney, previewItemsAmount } from '@/utils/price-amount';
import { phoneRegex, plateNumberRegex, vinRegex } from '@/utils/validators';
import { formatPaintCount } from '@/utils/paint-count';
import { applyOcrFields } from '@/utils/ocr-fields';
import { resolveUploadUrl } from '@/utils/upload-url';
import { $t } from '@/locales';
import EmptyState from '@/components/common/EmptyState.vue';
import SvgIcon from '@/components/custom/svg-icon.vue';
import OcrCanvasModal from './ocr-canvas-modal.vue';
import PartPickerModal from './part-picker-modal.vue';
import type { PickerImage, PickerSelection } from './part-picker-modal.vue';

const VIN_SUFFIX_PLATE_RE = /^[A-Z0-9]{6,8}$/;

defineOptions({
  name: 'WorkOrderOperateDrawer'
});

interface Props {
  operateType: NaiveUI.TableOperateType;
  rowData?: any | null;
}

const props = defineProps<Props>();

interface Emits {
  (e: 'submitted'): void;
}

const emit = defineEmits<Emits>();

const visible = defineModel<boolean>('visible', {
  default: false
});

// OCR 识别入口：批量 OCR 权限点 + 后端 OCR 接口要求的 paint:work-order:create
const allowOcr = computed(() => canOcr() && canCreateWorkOrder());
const allowCreateOrder = computed(() => canCreateWorkOrder());
const allowUpdateOrder = computed(() => canUpdateWorkOrder());
const allowSave = computed(() => (props.operateType === 'edit' ? allowUpdateOrder.value : allowCreateOrder.value));

const { formRef, validate, restoreValidation } = useNaiveForm();
const { defaultRequiredRule } = useFormRules();

// 门店走 paint store 共享缓存，全应用只请求一次（原为每次打开抽屉各请求一次）
const { shops, ensureShops } = useShopOptions();
const categories = ref<
  {
    id: string;
    name: string;
    alias: string;
    paintCount: number;
    newPartAddition: number;
    modelCoefficients?: { keyword: string; coefficient: number }[];
  }[]
>([]);
const shopIgnoreSpecialPaint = ref(false);
const shopPriceConfig = ref<any>(null);
const showAmountPreview = computed(
  () => isSuperAdmin() && Boolean(shopPriceConfig.value?.enabled && shopPriceConfig.value?.showAmount !== false)
);
const specialPaints = ref<{ id: string; name: string; multiplier: number }[]>([]);
const loadingCategories = ref(false);
const shopHasTemplate = ref(true);
/** 点击「添加部位」后正在等待门店部位加载（按钮显示加载中，避免首次点击被吞） */
const partPickerWaiting = ref(false);
const orderNoRules = ref<OrderNoRule[]>([]);
const ocrOrderNoCandidates = ref<string[]>([]);
const ocrOrderNoOriginal = ref('');
const ocrOrderNoCorrectionMsg = ref('');
const ocrVinCorrectionMsg = ref('');

/** 保存中状态（防重复提交，按钮文案「保存中…」） */
const saving = ref(false);
/** 乐观锁版本号：编辑期间由本地维护（冲突后可先取最新 updatedAt 再重试，不污染 props） */
const currentUpdatedAt = ref('');
// 409 并发修改冲突保护状态
const conflictVisible = ref(false);
const conflictBanner = ref(false);
const conflictServerTime = ref('');
const conflictHandling = ref(false);
const conflictModalStyle = { width: '520px', maxWidth: '94vw' };
const fullWidthStyle = { width: '100%' };
/** 门店部位历史频次：categoryId -> 出现次数（部位下拉按使用量排序） */
const frequencies = ref<Record<string, number>>({});

// 车辆主数据自动填充
const vehicleLookingUp = ref(false);
const vehicleFound = ref<any>(null);
const vehicleMatchedFields = ref<string[]>([]);

const title = computed(() => {
  const titles: Record<NaiveUI.TableOperateType, string> = {
    add: '新建工单',
    edit: '编辑工单'
  };
  return titles[props.operateType];
});

interface OrderItem {
  categoryId: string;
  categoryName?: string;
  quantity: number;
  newPartQuantity: number;
  specialPaintId: string;
  overridePaintCount?: number;
}

interface FormModel {
  orderNo: string;
  shopId: string;
  orderDate: string;
  carModel: string;
  plateNumber: string;
  vin: string;
  brand: string;
  customerName: string;
  phone: string;
  contactPerson: string;
  description: string;
  remark: string;
  status: PaintOrderStatus;
  settlementMonth: string;
  items: OrderItem[];
}

const model: FormModel = reactive(createDefaultModel());
const amountPreview = computed(() => previewItemsAmount(shopPriceConfig.value, model.items, model.carModel));

function createDefaultModel(): FormModel {
  return {
    orderNo: '',
    shopId: '',
    orderDate: '',
    carModel: '',
    plateNumber: '',
    vin: '',
    brand: '',
    customerName: '',
    phone: '',
    contactPerson: '',
    description: '',
    remark: '',
    status: 'PENDING',
    settlementMonth: '',
    items: []
  };
}

const currentShopPriceCfg = computed<Record<string, any>>(() => {
  const raw = (shops.value.find((s: any) => s.id === model.shopId) as any)?.priceRuleConfig;
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
});
const allowVinSuffixPlate = computed(() => Boolean(currentShopPriceCfg.value.allowVinSuffixPlate));
const autoGenerateOrderNo = computed(() => Boolean(currentShopPriceCfg.value.autoGenerateOrderNo));

type RuleKey = Extract<keyof FormModel, 'shopId' | 'plateNumber' | 'vin' | 'phone'>;

// 校验正则统一维护在 utils/validators（车牌/手机号/车架号）

const rules: Record<RuleKey, App.Global.FormRule> = {
  shopId: defaultRequiredRule,
  plateNumber: {
    required: true,
    validator: (_rule, value) => {
      if (!value || !value.trim())
        return new Error(allowVinSuffixPlate.value ? '请输入车牌号或车架尾号' : '请输入车牌号');
      const v = value.trim().toUpperCase();
      if (plateNumberRegex.test(v)) return true;
      if (allowVinSuffixPlate.value && VIN_SUFFIX_PLATE_RE.test(v)) return true;
      return new Error(
        allowVinSuffixPlate.value
          ? '车牌格式不正确；若填车架尾号请输 6~8 位字母数字（不带省份汉字）'
          : '车牌号格式不正确（普通7位/新能源8位/旧6位，临牌以"临"结尾）'
      );
    }
  },
  vin: {
    validator: (_rule, value) => {
      if (!value || !value.trim()) return true; // 非必填
      if (!vinRegex.test(value.trim().toUpperCase())) {
        return new Error('车架号应为17位字母数字（不含I、O、Q）');
      }
      return true;
    }
  },
  phone: {
    validator: (_rule, value) => {
      if (!value || !value.trim()) return true; // 非必填
      if (!phoneRegex.test(value.trim())) {
        return new Error('手机号应为11位数字，以1开头');
      }
      return true;
    }
  }
};

/** 按车辆主数据仅填充空字段（车型以更完整的主数据为准），返回已填充字段标签 */
function applyVehicleFields(data: any): string[] {
  const fieldMap: Array<{ key: keyof FormModel; vehicleKey: string; label: string }> = [
    { key: 'vin', vehicleKey: 'vin', label: '车架号' },
    { key: 'carModel', vehicleKey: 'carModel', label: '车型' },
    { key: 'brand', vehicleKey: 'brand', label: '品牌' },
    { key: 'customerName', vehicleKey: 'customerName', label: '客户名称' },
    { key: 'phone', vehicleKey: 'phone', label: '电话' },
    { key: 'contactPerson', vehicleKey: 'contactPerson', label: '联系人' }
  ];
  const filled: string[] = [];
  for (const { key, vehicleKey, label } of fieldMap) {
    const currentValue = ((model[key] as string) || '').trim();
    const vehicleValue = (((data as any)[vehicleKey] as string) || '').trim();
    // 车型以车辆主数据为准：主数据更完整（更长）或表单为空时覆盖，避免"宋"不更新为"宋PLUS DM-i"
    // 其余字段（车架号/客户/电话等）仅填空，避免误覆盖用户已填值
    const canFill = key === 'carModel' ? !currentValue || vehicleValue.length > currentValue.length : !currentValue;
    if (vehicleValue && canFill) {
      (model as any)[key] = vehicleValue;
      filled.push(label);
    }
  }
  return filled;
}

const orderNoValidation = computed(() => {
  if (!model.orderNo || orderNoRules.value.length === 0)
    return { valid: true, message: '', candidates: [] as string[] };
  const upper = model.orderNo.trim().toUpperCase();
  for (const rule of orderNoRules.value) {
    try {
      const regex = new RegExp(`^${rule.pattern}$`);
      if (regex.test(upper)) return { valid: true, message: '', candidates: [] as string[] };
    } catch {
      // 跳过非法正则规则，继续校验下一条
    }
  }
  const candidates = generateOrderNoCandidates(upper, orderNoRules.value);
  const errors = analyzeOrderNoErrors(upper, orderNoRules.value);
  const message =
    errors.length > 0
      ? errors.join('；') + (candidates.length > 0 ? '，点击候选值一键修正' : '')
      : `工单号不符合门店规则（长度应为 ${orderNoRules.value.map(r => r.length).join('/')}）`;
  return {
    valid: false,
    message,
    candidates
  };
});

/** 把正则 pattern 解析为逐位标记：字面量位 / 字符类位 */
function parsePatternTokens(pattern: string): Array<{ literal?: string; cls?: string }> {
  const tokens: Array<{ literal?: string; cls?: string }> = [];
  let i = 0;
  while (i < pattern.length) {
    if (pattern[i] === '[') {
      const end = pattern.indexOf(']', i);
      if (end < 0) return tokens;
      tokens.push({ cls: pattern.slice(i, end + 1) });
      i = end + 1;
    } else if (pattern[i] === '\\') {
      tokens.push({ literal: pattern[i + 1] });
      i += 2;
    } else {
      tokens.push({ literal: pattern[i] });
      i += 1;
    }
  }
  return tokens;
}

/** OCR 易混淆字符映射（大写输入 → 可能被误读成的字符） */
const ORDER_NO_CONFUSABLE_MAP: Record<string, string[]> = {
  0: ['O', 'Q', 'D'],
  O: ['0'],
  Q: ['0'],
  D: ['0'],
  1: ['I', 'L'],
  I: ['1', 'L'],
  L: ['1', 'I'],
  2: ['Z'],
  Z: ['2'],
  5: ['S'],
  S: ['5'],
  8: ['B'],
  B: ['8'],
  6: ['G'],
  G: ['6']
};

/** 字符类位解析：输入已符合字符类则原样返回；否则尝试易混淆替换（O→0、S→5 等），无法确定返回 null */
function resolveOrderNoClassChar(ch: string, cls: string): string | null {
  const regex = new RegExp(`^${cls}$`);
  if (regex.test(ch)) return ch;
  return (ORDER_NO_CONFUSABLE_MAP[ch] || []).find(c => regex.test(c)) ?? null;
}

/** 按规则模板逐位对齐输入串，仅修正可确定的 OCR 误读（易混淆字符 + 字符类替换），21 位长工单号也能稳定命中 */
function alignOrderNoToRule(orderNo: string, rule: OrderNoRule): string | null {
  const upper = orderNo.trim().toUpperCase();
  const tokens = parsePatternTokens(rule.pattern);
  if (tokens.length !== upper.length) return null;
  const chars = upper.split('');
  let changes = 0;
  let blindSnaps = 0;
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    const ch = chars[i];
    if (token.literal !== undefined) {
      const expected = token.literal.toUpperCase();
      if (ch !== expected) {
        const confusable = ORDER_NO_CONFUSABLE_MAP[ch]?.includes(expected) ?? false;
        if (!confusable) blindSnaps += 1;
        if (blindSnaps > 2) return null;
        chars[i] = expected;
        changes += 1;
      }
    } else if (token.cls) {
      const resolved = resolveOrderNoClassChar(ch, token.cls);
      if (!resolved) return null;
      if (resolved !== ch) {
        chars[i] = resolved;
        changes += 1;
      }
    }
  }
  if (changes === 0 || changes > 5) return null;
  const candidate = chars.join('');
  return new RegExp(`^${rule.pattern}$`).test(candidate) ? candidate : null;
}

function generateOrderNoCandidates(orderNo: string, ruleList: OrderNoRule[]): string[] {
  const upper = orderNo.trim().toUpperCase();
  if (!upper || ruleList.length === 0) return [];
  const scored: Array<{ value: string; changes: number }> = [];
  const seen = new Set<string>();
  for (const rule of ruleList) {
    const candidate = alignOrderNoToRule(upper, rule);
    if (candidate && !seen.has(candidate)) {
      seen.add(candidate);
      const changes = candidate.split('').filter((c, i) => c !== upper[i]).length;
      scored.push({ value: candidate, changes });
    }
  }
  return scored
    .sort((a, b) => a.changes - b.changes)
    .slice(0, 5)
    .map(item => item.value);
}

async function loadOrderNoRules(shopId: string) {
  if (!shopId) {
    orderNoRules.value = [];
    return;
  }
  const { data } = await fetchOrderNoRules(shopId);
  orderNoRules.value = data || [];
}

// 打开抽屉时确保门店缓存就绪（命中缓存不发请求）
ensureShops();

async function loadSpecialPaints() {
  const { data, error } = await fetchSpecialPaintList(undefined, true);
  if (!error && data) {
    specialPaints.value = data.map((sp: any) => ({ id: sp.id, name: sp.name, multiplier: Number(sp.multiplier) }));
  }
}
loadSpecialPaints();

// 车架尾号匹配：查询系统内完整 VIN 以该尾号结尾的车辆，唯一命中则返回完整车牌
async function resolvePlateByVinSuffix(upper: string): Promise<string | null> {
  if (!upper || !allowVinSuffixPlate.value || !VIN_SUFFIX_PLATE_RE.test(upper)) return null;
  vehicleLookingUp.value = true;
  try {
    const { data } = await fetchPaintVehiclePage({ vin: upper, current: 1, size: 50 });
    const list: any[] = (data as any)?.records || [];
    if ((model.plateNumber || '').trim().toUpperCase() !== upper) return null;
    const plates = new Set<string>();
    for (const v of list) {
      const rawVin = String(v.vin || '')
        .replace(/\*/g, '')
        .toUpperCase();
      const plateOk = plateNumberRegex.test(v.plateNumber);
      const vinOk = v.vin?.includes('*') ? rawVin.endsWith(upper.slice(-6)) : rawVin.endsWith(upper);
      if (plateOk && vinOk) plates.add(v.plateNumber.toUpperCase());
    }
    if (plates.size === 1) return [...plates][0];
    if (plates.size > 1) window.$message?.warning('该尾号匹配到多台车辆，请核对后输入完整车牌');
    return null;
  } finally {
    vehicleLookingUp.value = false;
  }
}

// 车辆主数据：按车牌号查询历史车辆并自动填充空字段
async function lookupVehicle(plate: string) {
  const upper = (plate || '').trim().toUpperCase();
  if (!upper || !plateNumberRegex.test(upper)) {
    const hitPlate = await resolvePlateByVinSuffix(upper);
    if (hitPlate) {
      model.plateNumber = hitPlate;
      window.$message?.success(`已按车架尾号匹配到车辆：${hitPlate}`);
      await lookupVehicle(hitPlate);
      return;
    }
    vehicleFound.value = null;
    vehicleMatchedFields.value = [];
    return;
  }
  // 已匹配到同一车牌则不重复查询
  if (vehicleFound.value?.plateNumber === plate.toUpperCase()) return;
  vehicleLookingUp.value = true;
  try {
    const { data, error } = await fetchVehicleByPlate(plate);
    if (!error && data) {
      vehicleFound.value = data;
      vehicleMatchedFields.value = applyVehicleFields(data);
    } else {
      vehicleFound.value = null;
      vehicleMatchedFields.value = [];
    }
  } finally {
    vehicleLookingUp.value = false;
  }
}

function onPlateNumberBlur() {
  const plate = (model.plateNumber || '').trim().toUpperCase();
  if (!plate) {
    vehicleFound.value = null;
    vehicleMatchedFields.value = [];
    return;
  }
  lookupVehicle(plate);
}

function onPlateNumberInput() {
  // 车牌号被修改时清除匹配状态（下次 blur 时重新查询）
  if (vehicleFound.value) {
    const currentPlate = (model.plateNumber || '').trim().toUpperCase();
    if (vehicleFound.value.plateNumber !== currentPlate) {
      vehicleFound.value = null;
      vehicleMatchedFields.value = [];
    }
  }
}

async function onShopChange(shopId: string, isInit = false) {
  shopIgnoreSpecialPaint.value = false;
  shopPriceConfig.value = null;
  if (shopId && isSuperAdmin()) {
    fetchShopPriceConfig(shopId)
      .then(({ data, error }) => {
        if (!error && data && model.shopId === shopId) shopPriceConfig.value = data;
      })
      .catch(() => {});
  }
  if (!isInit) {
    categories.value = [];
    model.items = [];
    frequencies.value = {};
  }
  if (!shopId) {
    shopHasTemplate.value = true;
    return;
  }

  loadingCategories.value = true;
  const { data, error } = await fetchShopCategoriesWithStandard(shopId);
  // eslint-disable-next-line no-console
  if (!error && data) {
    const items = (data as any[]).filter((s: any) => Number(s.coefficient) > 0 || s.isGift);
    if (items.length === 0 && (data as any[]).length === 0) {
      shopHasTemplate.value = false;
    } else {
      shopHasTemplate.value = true;
    }
    categories.value = items.map((s: any) => ({
      id: s.categoryId || s.category?.id || '',
      name: s.alias || s.category?.name || '',
      alias: s.alias || '',
      paintCount: Number(s.coefficient) || 0,
      newPartAddition: Number(s.newPartAddition) || 0,
      modelCoefficients: Array.isArray(s.modelCoefficients) ? s.modelCoefficients : []
    }));
    shopIgnoreSpecialPaint.value = items.some((s: any) => s.ignoreSpecialPaint);
    if (shopIgnoreSpecialPaint.value) {
      model.items.forEach(item => {
        item.specialPaintId = '';
      });
    }
    // 部位下拉按本店使用频次排序（失败静默，退回模板顺序）
    fetchCategoryFrequency(shopId)
      .then(({ data: freq }) => {
        frequencies.value = freq || {};
      })
      .catch(() => {});
    // eslint-disable-next-line no-console

    // 编辑初始化时：若 categoryId 找不到对应系统部位，但保存了名字，则按名字自动匹配
    if (isInit) {
      model.items.forEach(item => {
        if (item.categoryId && categories.value.some(c => c.id === item.categoryId)) return;
        const nameHint = item.categoryName;
        if (!nameHint) return;
        const match = categories.value.find(c => c.name === nameHint || c.alias === nameHint);
        if (match) item.categoryId = match.id;
      });

      // 清理与自动计算值一致的 overridePaintCount（编辑时暂存了已有 paintCount，
      // 如果它与自动计算值一致，则不需要覆盖标记）
      model.items.forEach(item => {
        if (item.overridePaintCount !== undefined && item.overridePaintCount !== null && item.categoryId) {
          const autoCount = getCategoryPaintCount(item);
          if (Math.abs(item.overridePaintCount - autoCount) < 0.01) {
            item.overridePaintCount = undefined;
          }
        }
      });
    }
  } else {
    shopHasTemplate.value = false;
  }
  loadingCategories.value = false;
  // 初始化阶段会按模板回填/清理覆盖值，完成后再取一次基线，避免误判为「有未保存修改」
  if (isInit) captureBaseline();
}

function addItem(count = 1) {
  for (let i = 0; i < count; i += 1) {
    model.items.push({ categoryId: '', quantity: 1, newPartQuantity: 0, specialPaintId: '' });
  }
}

// 添加部位：单一入口打开同一弹层，弹层内可切换 plain（直接挑选）/ image（对照图片）
const showPartPicker = ref(false);
const partPickerMode = ref<'plain' | 'image'>('plain');
const selectedCategoryIds = computed(() => model.items.map(i => i.categoryId).filter(Boolean) as string[]);

/** 两个入口共用的前置校验 */
function ensurePartPickerReady() {
  if (!model.shopId) {
    window.$message?.warning('请先选择门店');
    return false;
  }
  if (loadingCategories.value) {
    window.$message?.warning('部位加载中，请稍候');
    return false;
  }
  if (!shopHasTemplate.value) {
    window.$message?.warning('该门店未关联幅数标准模板，请先在门店管理中绑定');
    return false;
  }
  return true;
}

function onPartPickerConfirm(selections: PickerSelection[]) {
  let addedCount = 0;
  let addedPaint = 0;
  for (const sel of selections) {
    const cat = categories.value.find(c => c.id === sel.categoryId);
    if (cat) {
      const existing = model.items.find(i => i.categoryId === sel.categoryId);
      if (existing) {
        existing.quantity = Math.min(99, existing.quantity + sel.quantity);
        if (sel.newPartQuantity)
          existing.newPartQuantity = Math.max(existing.newPartQuantity || 0, sel.newPartQuantity);
      } else {
        model.items.push({
          categoryId: sel.categoryId,
          categoryName: cat.name,
          quantity: sel.quantity,
          newPartQuantity: sel.newPartQuantity || 0,
          specialPaintId: '',
          overridePaintCount: undefined
        });
      }
      addedCount += 1;
      addedPaint += sel.quantity * cat.paintCount + (sel.newPartQuantity || 0) * cat.newPartAddition;
    }
  }
  showPartPicker.value = false;
  if (addedCount > 0) {
    window.$message?.success(`已添加 ${addedCount} 个部位，合计 ${formatPaintCount(addedPaint)} 幅`);
  }
}

function getAvailableCategories(currentCategoryId?: string) {
  // 已选部位不再隐藏：同一系统部位可被多条原文共用（数量在行内合并），仅标注「已选」
  const usedIds = new Set(model.items.filter(i => i.categoryId).map(i => i.categoryId));
  const hasFrequency = Object.keys(frequencies.value).length > 0;
  const list = categories.value.map(c => {
    const freq = frequencies.value[c.id] || 0;
    const used = usedIds.has(c.id) && c.id !== currentCategoryId;
    return {
      label: `${c.name} (${(Number(c.paintCount) || 0).toFixed(1)}幅${freq ? `，常用${freq}次` : ''}${used ? '，已选' : ''})`,
      value: c.id
    };
  });
  if (!hasFrequency) return list;
  return [...list].sort((a, b) => (frequencies.value[b.value] || 0) - (frequencies.value[a.value] || 0));
}

function removeItem(index: number) {
  model.items.splice(index, 1);
}

const SPECIAL_PAINT_NONE = '__none__';

const itemSpecialPaintOptions = computed(() => [
  { label: '车漆：无', value: SPECIAL_PAINT_NONE },
  ...specialPaints.value.map(sp => ({ label: `${sp.name} ×${sp.multiplier}`, value: sp.id }))
]);

function onCategoryChange(item: OrderItem, val: string | number | null) {
  item.categoryId = val ? String(val) : '';
}

function onSpecialPaintChange(item: OrderItem, val: string | number | null) {
  item.specialPaintId = val && val !== SPECIAL_PAINT_NONE ? String(val) : '';
}

/** 部位新件加成（每个新件多加的幅数） */
function getCategoryNewPartAddition(categoryId: string) {
  const cat = categories.value.find(c => c.id === categoryId);
  const addition = cat ? Number(cat.newPartAddition) : 0;
  return Number.isNaN(addition) ? 0 : addition;
}

function isOverride(item: OrderItem) {
  return item.overridePaintCount !== undefined && item.overridePaintCount !== null;
}

/** 当前行按模板自动计算的幅数（不含手动覆盖） */
function getItemAutoCount(item: OrderItem) {
  return getCategoryPaintCount({
    ...item,
    newPartQuantity: item.newPartQuantity || 0,
    quantity: item.quantity || 0
  });
}

/** 获取当前车型生效的基础系数与新件加幅（车型专属价格命中时优先） */
function getEffectiveBaseCoefficients(cat: {
  paintCount: number;
  newPartAddition: number;
  modelCoefficients?: { keyword: string; coefficient: number }[];
}) {
  let base = Number(cat.paintCount) || 0;
  let addition = Number(cat.newPartAddition) || 0;
  const cm = String((model as any).carModel || '')
    .replace(/\s+/g, '')
    .toLowerCase();
  if (cm && cat.modelCoefficients?.length) {
    const hit = cat.modelCoefficients.find(
      m => m.keyword && cm.includes(String(m.keyword).replace(/\s+/g, '').toLowerCase())
    );
    if (hit) {
      base = Number(hit.coefficient) || 0;
      addition = 0;
    }
  }
  return { base, addition };
}

/** 幅数算式明细（悬停幅数时展示） */
function getItemDetail(item: OrderItem) {
  const cat = categories.value.find(c => c.id === item.categoryId);
  if (!cat) return '';
  const { base, addition } = getEffectiveBaseCoefficients(cat);
  const qty = Number(item.quantity) || 0;
  const newQty = Math.min(Number(item.newPartQuantity) || 0, qty);
  const parts: string[] = [];
  if (qty - newQty > 0) parts.push(`${qty - newQty}×${formatPaintCount(base)}`);
  if (newQty > 0) parts.push(`${newQty}×${formatPaintCount(base + addition)}`);
  let detail = parts.join(' + ') || '0';
  if (item.specialPaintId && !shopIgnoreSpecialPaint.value) {
    const sp = specialPaints.value.find(s => s.id === item.specialPaintId);
    if (sp && sp.multiplier !== 1) detail = `(${detail})×${formatPaintCount(sp.multiplier)}`;
  }
  return detail;
}

/** 数量 0~99；新件数随数量调小自动夹紧 */
function changeQty(item: OrderItem, delta: number) {
  const next = Math.min(99, Math.max(0, (Number(item.quantity) || 0) + delta));
  item.quantity = next;
  if ((item.newPartQuantity || 0) > next) item.newPartQuantity = next;
}

/** 新件 0~数量 */
function changeNewQty(item: OrderItem, delta: number) {
  const qty = Number(item.quantity) || 0;
  item.newPartQuantity = Math.min(qty, Math.max(0, (Number(item.newPartQuantity) || 0) + delta));
}

function startOverride(item: OrderItem) {
  item.overridePaintCount = Math.round(getItemAutoCount(item) * 100) / 100;
}

function setOverride(item: OrderItem, val: number | null) {
  if (val === null) {
    item.overridePaintCount = undefined;
    return;
  }
  item.overridePaintCount = Math.round(val * 100) / 100;
}

function clearOverride(item: OrderItem) {
  item.overridePaintCount = undefined;
}

const newPartTotalCount = computed(() =>
  model.items.reduce((sum, item) => sum + (item.categoryId ? Number(item.newPartQuantity) || 0 : 0), 0)
);

const specialPaintTotalCount = computed(
  () => model.items.filter(item => item.categoryId && item.specialPaintId).length
);

function getCategoryName(categoryId: string) {
  const cat = categories.value.find(c => c.id === categoryId);
  return cat?.name || '';
}

function getCategoryPaintCount(
  item: Pick<OrderItem, 'categoryId' | 'newPartQuantity' | 'quantity' | 'specialPaintId'>
) {
  const cat = categories.value.find(c => c.id === item.categoryId);
  if (!cat) return 0;
  const { base, addition } = getEffectiveBaseCoefficients(cat);
  // 非新件幅数 + 新件幅数
  const oldCount = item.quantity - item.newPartQuantity;
  let result = base * oldCount + (base + addition) * item.newPartQuantity;
  // 特殊车漆倍数（门店开启忽略特殊车漆时不乘）
  if (item.specialPaintId && !shopIgnoreSpecialPaint.value) {
    const sp = specialPaints.value.find(s => s.id === item.specialPaintId);
    if (sp) result *= sp.multiplier;
  }
  return result;
}

// 幅数显示格式统一走 utils/paint-count 的 formatPaintCount（原先本页与列表/详情各一份）

const totalPaintCount = computed(() => {
  return model.items.reduce((sum, item) => {
    if (item.overridePaintCount !== undefined && item.overridePaintCount !== null) {
      return sum + item.overridePaintCount;
    }
    const count = getCategoryPaintCount(item);
    return sum + count;
  }, 0);
});

// 图片上传相关
interface ImageItem {
  id?: string;
  url: string;
  thumbnailUrl?: string | null;
  imageType: string;
  status: 'finished' | 'uploading' | 'error';
  file?: File;
}

const images = ref<ImageItem[]>([]);
const uploadingImage = ref(false);

/** 等待门店部位加载结束（编辑初始化时部位仍在加载，先等它完成再打开弹层，避免首次点击被吞） */
function waitCategoriesLoaded(): Promise<void> {
  if (!loadingCategories.value) return Promise.resolve();
  return new Promise<void>(resolve => {
    let stop: (() => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = () => {
      if (stop) stop();
      if (timer) clearTimeout(timer);
      resolve();
    };
    stop = watch(loadingCategories, loading => {
      if (!loading) finish();
    });
    // 兜底：极端情况下 loading 未复位，最多等 8 秒后继续走正常校验提示
    timer = setTimeout(finish, 8000);
  });
}

async function openPartPicker() {
  if (!model.shopId) {
    window.$message?.warning('请先选择门店');
    return;
  }
  if (partPickerWaiting.value) return;
  if (loadingCategories.value) {
    partPickerWaiting.value = true;
    try {
      await waitCategoriesLoaded();
    } finally {
      partPickerWaiting.value = false;
    }
  }
  if (!ensurePartPickerReady()) return;
  // 默认直接挑选，有工单图片时可在弹层内切到「对照图片」
  partPickerMode.value = 'plain';
  showPartPicker.value = true;
}

// OCR 相关状态（画布交互与识别调用已抽至 ocr-canvas-modal 子组件）
const showOcrModal = ref(false);
const ocrImageIndex = ref(-1);
/** 快速识别入口：打开弹窗后自动执行全图识别 */
const ocrAutoRecognize = ref(false);

// OCR 填充结果反馈
const ocrFilledFields = ref<string[]>([]);
const ocrFilledVisible = ref(false);
let ocrFilledTimer: ReturnType<typeof setTimeout> | null = null;

// 获取图片的显示URL
// 列表展示用缩略图（加载快），OCR用高清图
function getImageDisplayUrl(img: ImageItem): string {
  if (img.url.startsWith('blob:')) return img.url;
  // 优先使用缩略图展示
  if (img.thumbnailUrl) return resolveUploadUrl(img.thumbnailUrl);
  return resolveUploadUrl(img.url);
}

/** 传给看图选择弹层的图片（大图用于缩放查看，缩略图用于底部切换条） */
const pickerImages = computed<PickerImage[]>(() =>
  images.value
    .filter(img => img.url)
    .map((img, index) => ({
      key: img.id || String(index),
      url: img.url.startsWith('blob:') ? img.url : resolveUploadUrl(img.url),
      thumb: getImageDisplayUrl(img)
    }))
);

// 打开OCR识别弹窗（画布交互与识别调用在子组件内完成）
function openOcrModal(index: number) {
  if (!allowOcr.value) return;
  ocrImageIndex.value = index;
  ocrAutoRecognize.value = false;
  showOcrModal.value = true;
}

// 快速OCR识别：直接对第一张图片进行全图识别，跳过弹窗
function ocrQuickRecognize() {
  if (!allowOcr.value) return;
  if (images.value.length === 0) {
    window.$message?.warning('请先上传工单图片');
    return;
  }
  ocrImageIndex.value = 0;
  ocrAutoRecognize.value = true;
  showOcrModal.value = true;
}

// 将OCR识别结果应用到表单（基础字段统一走 applyOcrFields，仅填充空白字段）
function applyOcrResult(result: Record<string, any>) {
  const { filledMessages, orderNoCorrected, vinCorrected } = applyOcrFields(model as Record<string, any>, result);

  // 记录 OCR 工单号纠正信息
  ocrOrderNoOriginal.value = result.orderNo || '';
  ocrOrderNoCandidates.value = result.orderNoCandidates || [];

  // 工单号自动修正提示（显示在输入框下方）
  if (orderNoCorrected !== null) {
    ocrOrderNoCorrectionMsg.value = `OCR识别工单号格式不正确，已自动修正为「${orderNoCorrected}」，可点击候选值切换`;
  } else {
    ocrOrderNoCorrectionMsg.value = '';
  }

  // VIN 车架号自动修正提示
  if (vinCorrected) {
    ocrVinCorrectionMsg.value = `OCR识别车架号含易混淆字符，已自动修正：「${vinCorrected.original}」→「${vinCorrected.corrected}」`;
  } else {
    ocrVinCorrectionMsg.value = '';
  }

  if (filledMessages.length > 0) {
    // 展示 OCR 填充反馈条
    ocrFilledFields.value = filledMessages;
    ocrFilledVisible.value = true;
    if (ocrFilledTimer) clearTimeout(ocrFilledTimer);
    ocrFilledTimer = setTimeout(() => {
      ocrFilledVisible.value = false;
    }, 5000);
  } else {
    window.$message?.warning('未识别到有效信息或所有字段已填写');
  }

  // OCR 填充完成后，若车牌号有效，触发车辆主数据查询
  const plate = (model.plateNumber || '').trim().toUpperCase();
  if (plate && plateNumberRegex.test(plate)) {
    lookupVehicle(plate);
  }
}

function mapRowItem(it: any): OrderItem {
  const item: OrderItem = {
    categoryId: it.categoryId || it.category?.id || '',
    categoryName: it.category?.name || it.categoryName || '',
    quantity: it.quantity || 1,
    newPartQuantity: it.newPartQuantity || 0,
    specialPaintId: it.specialPaintId || ''
  };
  // 如果已有的 paintCount 与自动计算值不同，标记为手动覆盖
  // 注意：这里无法立即检测，因为 categories 可能还没加载
  // 将 paintCount 暂存到 overridePaintCount，等 categories 加载后对比
  if (it.paintCount !== undefined && it.paintCount !== null) {
    item.overridePaintCount = Number(it.paintCount);
  }
  return item;
}

function mapRowImage(img: any) {
  return {
    id: img.id,
    url: img.url,
    thumbnailUrl: img.thumbnailUrl,
    imageType: img.imageType || 'BEFORE',
    status: 'finished' as const
  };
}

function fillModelFromRow(row: any) {
  Object.assign(model, {
    orderNo: row.orderNo || '',
    shopId: row.shopId || row.shop?.id || '',
    orderDate: row.orderDate ? new Date(row.orderDate).toISOString().split('T')[0] : '',
    carModel: row.carModel || '',
    plateNumber: row.plateNumber || '',
    vin: row.vin || '',
    brand: row.brand || '',
    customerName: row.customerName || '',
    phone: row.phone || '',
    contactPerson: row.contactPerson || '',
    description: row.description || '',
    remark: row.remark || '',
    status: row.status || 'PENDING',
    settlementMonth: row.settlementMonth || '',
    items: (row.items || []).map(mapRowItem)
  });
}

function handleInitModel(source?: any) {
  const row = source || props.rowData;
  Object.assign(model, createDefaultModel());
  images.value = [];
  currentUpdatedAt.value = row?.updatedAt || '';

  if (props.operateType === 'edit' && row) {
    fillModelFromRow(row);
    images.value = (row.images || []).map(mapRowImage);
    if (model.shopId) {
      onShopChange(model.shopId, true);
    }
  }
  ocrFilledVisible.value = false;
  captureBaseline();
}

async function handleUploadImage({ file }: { file: File }) {
  if (!props.rowData?.id && props.operateType !== 'add') return;

  // 生成双图：高清版(OCR+存档) + 缩略版(展示)
  const { hd, thumbnail } = await compressDualImage(file);

  // 新增模式下先保存到本地预览，提交工单后再上传
  if (props.operateType === 'add') {
    const url = URL.createObjectURL(file);
    images.value.push({ url, imageType: 'BEFORE', status: 'finished', file: hd });
  } else {
    // 编辑模式下直接上传
    uploadingImage.value = true;
    const formData = new FormData();
    formData.append('imageType', 'BEFORE');
    formData.append('file', hd);
    formData.append('thumbnail', thumbnail);
    const { data, error } = await uploadWorkOrderImage(props.rowData.id, formData);
    if (!error && data) {
      images.value.push({
        id: data.id,
        url: data.url,
        thumbnailUrl: data.thumbnailUrl,
        imageType: data.imageType || 'BEFORE',
        status: 'finished'
      });
    } else {
      window.$message?.error('图片上传失败');
    }
    uploadingImage.value = false;
  }
}

async function handleRemoveImage(index: number) {
  const img = images.value[index];
  if (img.id) {
    await removeWorkOrderImage(img.id);
  }
  images.value.splice(index, 1);
}

/** 构建提交的 items 数据，包含 overridePaintCount */
function buildItemsData() {
  return model.items
    .filter(it => it.categoryId)
    .map(it => {
      const item: any = {
        categoryId: it.categoryId,
        quantity: it.quantity,
        newPartQuantity: it.newPartQuantity,
        specialPaintId: it.specialPaintId || undefined
      };
      // 如果有手动覆盖幅数，传递给后端
      if (it.overridePaintCount !== undefined && it.overridePaintCount !== null) {
        item.overridePaintCount = it.overridePaintCount;
      }
      return item;
    });
}

// ==================== 未保存离开确认 ====================

/** 表单快照：用于判断是否有未保存修改（字段 / 项目 / 图片） */
function serializeState() {
  return JSON.stringify({
    model,
    images: images.value.map(img => img.id || img.url)
  });
}

let initialSnapshot = '';

/** 记录当前状态为「已保存基线」 */
function captureBaseline() {
  initialSnapshot = serializeState();
}

const isDirty = computed(() => serializeState() !== initialSnapshot);

/** 离开确认：有未保存修改时弹出二次确认，确认放弃才执行 onLeave */
function confirmDiscard(onLeave: () => void) {
  if (!isDirty.value) {
    onLeave();
    return;
  }
  if (!window.$dialog) {
    onLeave();
    return;
  }
  window.$dialog.warning({
    title: '放弃未保存的修改？',
    content: '当前工单有尚未保存的内容，离开后修改将丢失。',
    positiveText: '放弃修改',
    negativeText: '继续编辑',
    maskClosable: false,
    onPositiveClick: () => {
      onLeave();
    }
  });
}

function closeDrawer() {
  confirmDiscard(() => {
    visible.value = false;
  });
}

/** 路由切换 / 关闭当前标签前拦截：有未保存修改时二次确认 */
onBeforeRouteLeave((_to, _from, next) => {
  if (!visible.value || !isDirty.value || !window.$dialog) {
    next();
    return;
  }
  window.$dialog.warning({
    title: '放弃未保存的修改？',
    content: '当前工单有尚未保存的内容，离开后修改将丢失。',
    positiveText: '放弃修改',
    negativeText: '继续编辑',
    maskClosable: false,
    onPositiveClick: () => {
      next();
    },
    onNegativeClick: () => {
      next(false);
    },
    onClose: () => {
      next(false);
    }
  });
});

/** 刷新 / 关闭浏览器标签前拦截 */
function handleBeforeUnload(e: BeforeUnloadEvent) {
  if (visible.value && isDirty.value) {
    e.preventDefault();
    e.returnValue = '';
  }
}

onMounted(() => {
  window.addEventListener('beforeunload', handleBeforeUnload);
});

onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', handleBeforeUnload);
});

function buildCreateOrderPayload() {
  return {
    orderNo: model.orderNo || undefined,
    shopId: model.shopId,
    orderDate: model.orderDate,
    settlementMonth: model.settlementMonth || undefined,
    carModel: model.carModel,
    plateNumber: model.plateNumber,
    vin: model.vin || undefined,
    brand: model.brand || undefined,
    customerName: model.customerName,
    phone: model.phone || undefined,
    contactPerson: model.contactPerson || undefined,
    description: model.description || undefined,
    remark: model.remark || undefined,
    items: buildItemsData()
  };
}

function buildUpdateOrderPayload() {
  return {
    id: props.rowData.id,
    updatedAt: currentUpdatedAt.value || undefined,
    orderNo: model.orderNo || undefined,
    orderDate: model.orderDate || undefined,
    carModel: model.carModel,
    plateNumber: model.plateNumber,
    vin: model.vin || undefined,
    brand: model.brand || undefined,
    customerName: model.customerName,
    phone: model.phone || undefined,
    settlementMonth: model.settlementMonth || undefined,
    remark: model.remark || undefined,
    items: buildItemsData()
  };
}

async function uploadPendingImages(orderId: string) {
  const pending = images.value.filter(img => img.file);
  await Promise.all(
    pending.map(async img => {
      const { hd, thumbnail } = await compressDualImage(img.file!);
      const formData = new FormData();
      formData.append('imageType', img.imageType || 'BEFORE');
      formData.append('file', hd);
      formData.append('thumbnail', thumbnail);
      await uploadWorkOrderImage(orderId, formData);
    })
  );
}

function handleUpdateError(error: any, response?: { status?: number }) {
  if (response?.status === 409 || error?.response?.status === 409) {
    conflictBanner.value = true;
    conflictVisible.value = true;
    probeConflictServerTime();
    return;
  }
  window.$message?.error(error.message || '更新失败');
}

async function handleSubmit() {
  if (!allowSave.value) {
    window.$message?.warning(props.operateType === 'edit' ? '无权限编辑工单' : '无权限新建工单');
    return;
  }
  if (saving.value) return;
  await validate();

  // 工单号规则校验：不符合规则则阻止提交
  if (!orderNoValidation.value.valid) {
    window.$message?.warning(orderNoValidation.value.message);
    return;
  }

  saving.value = true;
  try {
    if (props.operateType === 'add') {
      const { data: orderData, error } = await createWorkOrder(buildCreateOrderPayload());
      if (error) return;

      // 创建工单成功后上传图片
      if (orderData?.id) await uploadPendingImages(orderData.id);
      window.$message?.success('已保存，工单进入待审核');
    } else {
      const { error, response } = await updateWorkOrder(buildUpdateOrderPayload());
      if (error) {
        handleUpdateError(error, response);
        return;
      }
      conflictBanner.value = false;
      conflictVisible.value = false;
      window.$message?.success('已保存工单修改');
    }
    // 已保存：刷新基线后再关闭，避免触发未保存确认
    captureBaseline();
    visible.value = false;
    emit('submitted');
  } finally {
    saving.value = false;
  }
}

function formatConflictClock(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

async function probeConflictServerTime() {
  if (!props.rowData?.id) return;
  const { data, error } = await fetchWorkOrderById(props.rowData.id);
  if (!error && data && conflictBanner.value) {
    conflictServerTime.value = formatConflictClock((data as any).updatedAt);
  }
}

/** 409：加载最新版本（二次确认后拉取详情重置表单、图片与脏检查基线） */
function loadLatestConflictVersion() {
  if (!props.rowData?.id || conflictHandling.value) return;
  const run = async () => {
    conflictHandling.value = true;
    try {
      const { data, error } = await fetchWorkOrderById(props.rowData.id);
      if (error || !data) {
        window.$message?.error('加载最新版本失败，请稍后重试');
        return false;
      }
      handleInitModel(data);
      conflictVisible.value = false;
      conflictBanner.value = false;
      window.$message?.success('已加载最新版本');
      return true;
    } finally {
      conflictHandling.value = false;
    }
  };

  if (!window.$dialog) {
    run();
    return;
  }
  window.$dialog.warning({
    title: '放弃本地修改并加载最新版本？',
    content: '将放弃当前未保存的字段、项目修改和新选图片，重新加载他人刚保存的内容。',
    positiveText: '加载最新版本',
    negativeText: '继续编辑草稿',
    maskClosable: false,
    onPositiveClick: run
  });
}

/** 409：保留我的修改并覆盖（只同步最新 updatedAt，不触碰当前表单与图片） */
function overwriteConflictVersion() {
  if (!props.rowData?.id || conflictHandling.value) return;
  const run = async () => {
    conflictHandling.value = true;
    try {
      const { data, error } = await fetchWorkOrderById(props.rowData.id);
      if (error || !data) {
        window.$message?.error('同步最新版本失败，请稍后重试');
        return false;
      }
      currentUpdatedAt.value = (data as any).updatedAt || currentUpdatedAt.value;
      conflictVisible.value = false;
      // 关闭二次确认弹窗后再走完整表单校验与保存；若再次冲突会重新弹出本窗口
      await handleSubmit();
      return true;
    } finally {
      conflictHandling.value = false;
    }
  };

  if (!window.$dialog) {
    run();
    return;
  }
  window.$dialog.warning({
    title: '保留我的修改并覆盖？',
    content: '将保留你的全部表单与项目修改，覆盖他人刚保存的内容。对方若再次修改，系统仍会拦下并提示。',
    positiveText: '确认覆盖保存',
    negativeText: '取消',
    maskClosable: false,
    onPositiveClick: run
  });
}

watch(
  visible,
  val => {
    if (val) {
      handleInitModel();
      restoreValidation();
    }
  },
  { immediate: true }
);

watch(
  () => model.shopId,
  shopId => {
    if (shopId) loadOrderNoRules(shopId);
    else orderNoRules.value = [];
  }
);

// 用户手动修改工单号时，清空 OCR 纠正候选（避免与实时规则候选重复显示）
watch(
  () => model.orderNo,
  () => {
    ocrOrderNoCandidates.value = [];
    ocrOrderNoOriginal.value = '';
    ocrOrderNoCorrectionMsg.value = '';
  }
);
</script>

<template>
  <div class="wo-editor">
    <div class="wo-editor__head">
      <div class="wo-editor__title-wrap">
        <div class="wo-editor__title">{{ title }}</div>
        <div class="wo-editor__sub">
          保存后回到待审核 · 共
          <b>{{ model.items.length }}</b>
          个项目 · 合计
          <b class="cc-num">{{ formatPaintCount(totalPaintCount) }}</b>
          幅
        </div>
      </div>
      <div class="wo-editor__actions">
        <NButton :disabled="saving" @click="closeDrawer">{{ $t('common.cancel') }}</NButton>
        <NButton type="primary" :loading="saving" :disabled="saving || !allowSave" @click="handleSubmit">
          {{ saving ? '保存中…' : operateType === 'edit' ? '保存修改' : '创建工单' }}
        </NButton>
      </div>
    </div>

    <NAlert v-if="operateType === 'edit' && conflictBanner" type="warning" :bordered="false" class="wo-conflict-alert">
      <div class="wo-conflict-alert__inner">
        <span>工单刚被他人修改，本次保存已被拦下；你的表单内容已保留，尚未丢失。</span>
        <NButton
          size="small"
          type="warning"
          secondary
          :disabled="saving || conflictHandling"
          @click="conflictVisible = true"
        >
          处理冲突
        </NButton>
      </div>
    </NAlert>

    <div class="wo-editor__body">
      <!-- 左：表单 -->
      <NScrollbar class="wo-editor__form">
        <NForm
          ref="formRef"
          :model="model"
          :rules="rules"
          label-placement="top"
          :show-require-mark="false"
          class="wo-form"
        >
          <section class="wo-form-card">
            <div class="wo-form-section-title">基本信息</div>

            <div
              v-if="operateType === 'edit' && images.length > 0 && !model.plateNumber"
              class="is-info wo-inline-hint"
            >
              <SvgIcon icon="mdi:information-outline" class="text-16px" />
              <span>此工单通过快速录入创建，请点击右侧图片上的 OCR 识别按钮确认工单信息。</span>
            </div>

            <div class="wo-grid-4">
              <NFormItem
                label="工单号"
                :validation-status="
                  model.orderNo && !orderNoValidation.valid
                    ? 'warning'
                    : ocrOrderNoCorrectionMsg
                      ? 'warning'
                      : undefined
                "
                :feedback="ocrOrderNoCorrectionMsg || orderNoValidation.message"
              >
                <div class="wo-field-stack">
                  <NInput
                    v-model:value="model.orderNo"
                    :placeholder="autoGenerateOrderNo ? '留空自动生成（按日期+车牌/尾号）' : '不填则自动生成'"
                    @update:value="ocrOrderNoCorrectionMsg = ''"
                  />
                  <div
                    v-if="orderNoValidation.candidates.length > 0 || ocrOrderNoCandidates.length > 0"
                    class="wo-candidates"
                  >
                    <span>候选修正</span>
                    <button
                      v-for="candidate in ocrOrderNoCandidates.length > 0
                        ? ocrOrderNoCandidates
                        : orderNoValidation.candidates"
                      :key="candidate"
                      type="button"
                      class="cc-mark cc-mark--orange wo-candidate-btn"
                      @click="model.orderNo = candidate"
                    >
                      {{ candidate }}
                    </button>
                  </div>
                </div>
              </NFormItem>

              <NFormItem label="门店" path="shopId" required>
                <NSelect
                  v-model:value="model.shopId"
                  :options="
                    shops.map(s => ({
                      label: `${s.name} (${s.brand})${s.standardTemplateId ? '' : ' [未关联模板]'}`,
                      value: s.id
                    }))
                  "
                  placeholder="请选择门店"
                  :disabled="operateType === 'edit'"
                  filterable
                  @update:value="onShopChange"
                />
              </NFormItem>

              <NFormItem label="工单日期" path="orderDate" required>
                <NDatePicker
                  :formatted-value="model.orderDate || undefined"
                  type="date"
                  value-format="yyyy-MM-dd"
                  :style="fullWidthStyle"
                  clearable
                  @update:formatted-value="(val: string | undefined) => (model.orderDate = val || '')"
                />
              </NFormItem>

              <NFormItem label="结算月份">
                <NDatePicker
                  :formatted-value="model.settlementMonth || undefined"
                  type="month"
                  value-format="yyyy-MM"
                  :style="fullWidthStyle"
                  clearable
                  @update:formatted-value="(val: string | undefined) => (model.settlementMonth = val || '')"
                />
              </NFormItem>
            </div>

            <div v-if="!shopHasTemplate && model.shopId" class="wo-inline-hint is-warn">
              <SvgIcon icon="mdi:alert-circle-outline" class="text-16px" />
              <span>该门店尚未关联标准模板，工单幅数将默认为 0。请先到门店管理关联模板。</span>
            </div>

            <div class="wo-grid-4">
              <NFormItem :label="allowVinSuffixPlate ? '车牌/车架尾号' : '车牌号'" path="plateNumber" required>
                <NInput
                  v-model:value="model.plateNumber"
                  :placeholder="allowVinSuffixPlate ? '车牌号 或 车架尾号(6~8位)' : '请输入车牌号'"
                  :loading="vehicleLookingUp"
                  @blur="onPlateNumberBlur"
                  @update:value="onPlateNumberInput"
                >
                  <template v-if="vehicleFound" #suffix>
                    <NTooltip>
                      <template #trigger>
                        <SvgIcon icon="mdi:check-circle" class="wo-match-icon text-18px" />
                      </template>
                      已匹配历史车辆：{{ vehicleFound.customerName || '客户' }} / 累计
                      {{ vehicleFound.totalOrderCount }} 单
                    </NTooltip>
                  </template>
                </NInput>
              </NFormItem>
              <NFormItem label="车型">
                <NInput v-model:value="model.carModel" placeholder="请输入车型" />
              </NFormItem>
              <NFormItem label="品牌">
                <NInput v-model:value="model.brand" placeholder="请输入品牌" />
              </NFormItem>
              <NFormItem label="联系电话" path="phone">
                <NInput v-model:value="model.phone" placeholder="请输入电话" />
              </NFormItem>
            </div>

            <div v-if="vehicleFound" class="wo-match-hint">
              <SvgIcon icon="mdi:check-circle" class="text-16px" />
              <span>
                已匹配历史车辆，
                <template v-if="vehicleMatchedFields.length">
                  已自动填充：{{ vehicleMatchedFields.join('、') }}
                </template>
                <template v-else>所有字段已有值</template>
                · 累计 {{ vehicleFound.totalOrderCount }} 单 / {{ formatPaintCount(vehicleFound.totalPaintCount) }} 幅
              </span>
              <button type="button" class="wo-hint-close" aria-label="关闭提示" @click="vehicleFound = null">
                <SvgIcon icon="mdi:close" class="text-14px" />
              </button>
            </div>

            <div class="wo-grid-4">
              <NFormItem label="客户名称">
                <NInput v-model:value="model.customerName" placeholder="请输入客户名称" />
              </NFormItem>
              <NFormItem label="备注" class="wo-span-2">
                <NInput v-model:value="model.remark" placeholder="请输入备注（低频字段）" />
              </NFormItem>
              <NFormItem
                label="车架号 VIN"
                path="vin"
                :validation-status="ocrVinCorrectionMsg ? 'warning' : undefined"
                :feedback="ocrVinCorrectionMsg"
              >
                <NInput
                  v-model:value="model.vin"
                  placeholder="17 位车架号（选填）"
                  @update:value="ocrVinCorrectionMsg = ''"
                />
              </NFormItem>
            </div>
          </section>

          <section class="wo-form-card">
            <div class="wo-form-section-title">
              <span class="wo-v-title">
                喷漆项目
                <span v-if="model.items.length > 0" class="wo-vcount">共 {{ model.items.length }} 项</span>
              </span>
              <span v-if="model.items.length > 0" class="wo-vhead-hint">悬停幅数看算式；点幅数可手动改</span>
            </div>

            <div class="wo-items-toolbar">
              <button
                type="button"
                class="is-primary wo-add-entry wo-add-single"
                :disabled="!model.shopId || partPickerWaiting"
                @click="openPartPicker"
              >
                <span class="wo-add-entry__ico">
                  <SvgIcon
                    :icon="partPickerWaiting ? 'mdi:loading' : 'mdi:plus'"
                    :class="{ 'wo-spin': partPickerWaiting }"
                  />
                </span>
                <span class="wo-add-entry__txt">
                  <b>{{ partPickerWaiting ? '部位加载中…' : '添加部位' }}</b>
                  <small>弹层内可切换「直接挑选 / 对照图片」</small>
                </span>
              </button>
              <button type="button" class="wo-add-manual" :disabled="!model.shopId" @click="addItem(1)">
                手动加一行
              </button>
              <span v-if="!model.shopId" class="wo-items-toolbar__hint">请先选择门店</span>
              <span v-else-if="!shopHasTemplate" class="wo-items-toolbar__hint is-danger">
                该门店未关联幅数标准模板，请先在门店管理中绑定标准模板
              </span>
            </div>

            <template v-if="model.items.length > 0">
              <div class="wo-vlist">
                <div
                  v-for="(item, index) in model.items"
                  :key="index"
                  class="wo-vrow"
                  :class="{ 'is-empty': !item.categoryId }"
                >
                  <div class="wo-vmain">
                    <template v-if="item.categoryId">
                      <span class="wo-vname">{{ getCategoryName(item.categoryId) }}</span>
                      <span
                        v-if="(item.newPartQuantity || 0) > 0"
                        class="wo-vnew-badge"
                        :title="`每个新件多加 ${formatPaintCount(getCategoryNewPartAddition(item.categoryId))} 幅`"
                      >
                        新件 {{ item.newPartQuantity || 0 }}
                      </span>
                    </template>
                    <NSelect
                      v-else
                      :value="null"
                      :options="getAvailableCategories(item.categoryId)"
                      placeholder="选择部位（可搜索）"
                      :loading="loadingCategories"
                      filterable
                      size="small"
                      class="wo-v-cat-select"
                      @update:value="(val: string | number | null) => onCategoryChange(item, val)"
                    />
                  </div>

                  <template v-if="item.categoryId">
                    <div class="wo-vctl" role="group" aria-label="数量">
                      <button
                        type="button"
                        class="wo-vbtn"
                        :disabled="item.quantity <= 0"
                        aria-label="数量减一"
                        @click="changeQty(item, -1)"
                      >
                        −
                      </button>
                      <span class="wo-vnum">{{ item.quantity }}</span>
                      <button
                        type="button"
                        class="wo-vbtn"
                        :disabled="item.quantity >= 99"
                        aria-label="数量加一"
                        @click="changeQty(item, 1)"
                      >
                        +
                      </button>
                    </div>

                    <div
                      v-if="(item.newPartQuantity || 0) > 0"
                      class="wo-vctl is-new"
                      role="group"
                      aria-label="新件数量"
                      :title="`每个新件多加 ${formatPaintCount(getCategoryNewPartAddition(item.categoryId))} 幅`"
                    >
                      <button type="button" class="wo-vbtn" aria-label="新件减一" @click="changeNewQty(item, -1)">
                        −
                      </button>
                      <span class="wo-vnum">{{ item.newPartQuantity || 0 }}</span>
                      <button
                        type="button"
                        class="wo-vbtn"
                        :disabled="(item.newPartQuantity || 0) >= item.quantity"
                        aria-label="新件加一"
                        @click="changeNewQty(item, 1)"
                      >
                        +
                      </button>
                    </div>
                    <button
                      v-else
                      type="button"
                      class="wo-vnewbtn"
                      :disabled="item.quantity <= 0"
                      :title="`标记新件，每个多算 ${formatPaintCount(getCategoryNewPartAddition(item.categoryId))} 幅`"
                      @click="changeNewQty(item, 1)"
                    >
                      <SvgIcon icon="mdi:plus" class="text-12px" />
                      新件
                    </button>

                    <NSelect
                      v-if="!shopIgnoreSpecialPaint"
                      :value="item.specialPaintId || SPECIAL_PAINT_NONE"
                      :options="itemSpecialPaintOptions"
                      size="small"
                      class="wo-v-sp"
                      :class="{ 'is-on': !!item.specialPaintId }"
                      :consistent-menu-width="false"
                      @update:value="(val: string | number | null) => onSpecialPaintChange(item, val)"
                    />
                  </template>

                  <div class="wo-vres">
                    <span v-if="!item.categoryId" class="is-muted wo-vres-num">—</span>
                    <template v-else-if="isOverride(item)">
                      <NInputNumber
                        :value="item.overridePaintCount ?? null"
                        size="small"
                        :min="-99"
                        :max="99"
                        :step="0.1"
                        :show-button="false"
                        class="wo-v-ov-input"
                        :title="`自动计算 ${formatPaintCount(getItemAutoCount(item))} 幅，已手动覆盖`"
                        @update:value="(val: number | null) => setOverride(item, val)"
                      />
                      <button
                        type="button"
                        class="wo-vrestore"
                        :title="`恢复自动（${formatPaintCount(getItemAutoCount(item))} 幅）`"
                        aria-label="恢复自动"
                        @click="clearOverride(item)"
                      >
                        <SvgIcon icon="mdi:restore" class="text-14px" />
                      </button>
                    </template>
                    <NTooltip v-else>
                      <template #trigger>
                        <button type="button" class="wo-vres-btn" @click="startOverride(item)">
                          <span class="wo-vres-num">{{ formatPaintCount(getItemAutoCount(item)) }}</span>
                          <span class="wo-vres-unit">幅</span>
                        </button>
                      </template>
                      自动计算：{{ getItemDetail(item) }}（点击可手动改幅数）
                    </NTooltip>
                  </div>

                  <NPopconfirm
                    placement="bottom-end"
                    positive-text="删除"
                    negative-text="取消"
                    @positive-click="removeItem(index)"
                  >
                    <template #trigger>
                      <button type="button" class="wo-vdel" aria-label="删除该行" title="删除">
                        <SvgIcon icon="mdi:delete-outline" class="text-15px" />
                      </button>
                    </template>
                    删除「{{ item.categoryId ? getCategoryName(item.categoryId) : '未选部位' }}」这一项？
                  </NPopconfirm>
                </div>
              </div>

              <div class="wo-vtotal">
                <div class="wo-vtotal-left">
                  <span>
                    共
                    <b>{{ model.items.length }}</b>
                    项
                  </span>
                  <template v-if="newPartTotalCount > 0">
                    <i class="dot"></i>
                    <span>
                      新件
                      <b>{{ newPartTotalCount }}</b>
                      件
                    </span>
                  </template>
                  <template v-if="specialPaintTotalCount > 0">
                    <i class="dot"></i>
                    <span>
                      特殊车漆
                      <b>{{ specialPaintTotalCount }}</b>
                      项
                    </span>
                  </template>
                </div>
                <div class="wo-vtotal-right">
                  <span>合计</span>
                  <b>{{ formatPaintCount(totalPaintCount) }}</b>
                  <span class="unit">幅</span>
                  <template v-if="showAmountPreview">
                    <span class="unit" style="margin: 0 4px">·</span>
                    <b>{{ formatMoney(amountPreview) }}</b>
                  </template>
                </div>
              </div>
            </template>
            <EmptyState
              v-else-if="model.shopId"
              title="暂未添加喷漆项目"
              description="点击「添加部位」挑选（可切换对照图片），或点击「手动加一行」录入"
              icon="mdi:format-list-bulleted"
            />
            <div v-else class="wo-items-empty-hint">选择门店后即可添加喷漆项目</div>
          </section>
        </NForm>
      </NScrollbar>

      <!-- 右：图片栏 -->
      <div class="wo-editor__images">
        <NScrollbar class="wo-images-scroll">
          <div class="wo-images-head">
            <span class="wo-images-title">
              工单图片
              <span>{{ images.length }}/9</span>
            </span>
            <NButton v-if="allowOcr && images.length > 0" class="cc-btn-soft" size="small" @click="ocrQuickRecognize">
              <template #icon><SvgIcon icon="mdi:text-recognition" /></template>
              OCR 识别填充
            </NButton>
          </div>

          <!-- OCR 填充结果反馈条 -->
          <Transition name="ocr-filled-fade">
            <div v-if="ocrFilledVisible" class="ocr-filled-bar">
              <SvgIcon icon="mdi:check-circle" class="text-16px" />
              <span>已填充：{{ ocrFilledFields.join('、') }}</span>
            </div>
          </Transition>

          <NUpload
            :max="9"
            accept="image/*"
            :show-file-list="false"
            :custom-request="({ file }) => handleUploadImage({ file: file.file as File })"
          >
            <button type="button" class="wo-upload-box" :disabled="uploadingImage">
              <SvgIcon
                :icon="uploadingImage ? 'mdi:loading' : 'mdi:image-plus-outline'"
                class="text-24px"
                :class="{ 'wo-spin': uploadingImage }"
              />
              <span>{{ uploadingImage ? '正在上传…' : '上传工单图片' }}</span>
              <small>支持多张，最多 9 张 · 上传后自动压缩</small>
            </button>
          </NUpload>

          <div v-if="images.length" class="wo-images-list">
            <div v-for="(img, index) in images" :key="index" class="wo-img-card">
              <NImage
                :src="getImageDisplayUrl(img)"
                :preview-src="img.url.startsWith('blob:') ? img.url : resolveUploadUrl(img.url)"
                object-fit="cover"
                class="wo-img-card__img"
                show-toolbar
              />
              <button
                type="button"
                class="wo-img-btn wo-img-btn--remove"
                aria-label="删除图片"
                title="删除图片"
                @click="handleRemoveImage(index)"
              >
                <SvgIcon icon="mdi:close" class="text-14px" />
              </button>
              <button
                v-if="allowOcr"
                type="button"
                class="wo-img-btn wo-img-btn--ocr"
                aria-label="OCR 识别此图片"
                title="OCR 识别此图片"
                @click="openOcrModal(index)"
              >
                <SvgIcon icon="mdi:magnify" class="text-14px" />
              </button>
            </div>
          </div>
          <div v-else class="wo-images-empty">
            <SvgIcon icon="mdi:image-outline" class="text-24px" />
            <span>还没有工单图片</span>
            <small>上传现场照片后，可用 OCR 识别填充空白字段</small>
          </div>

          <div v-if="allowOcr" class="wo-ocr-tips">
            <div class="wo-ocr-tips__title">识别提示</div>
            <ol>
              <li>OCR 只填充空白字段，已填写的内容不会被覆盖。</li>
              <li>识别结果需人工确认后再保存，尤其是工单号与车牌号。</li>
              <li>点击图片左上角的放大镜可框选局部区域识别。</li>
            </ol>
          </div>

          <div class="wo-images-foot">
            <div>
              <div class="wo-images-foot__label">合计幅数</div>
              <div class="cc-num wo-images-foot__num">
                {{ formatPaintCount(totalPaintCount) }}
                <small>幅</small>
              </div>
            </div>
            <div class="wo-images-foot__hint">保存后回到待审核</div>
          </div>
        </NScrollbar>
      </div>
    </div>

    <!-- 添加部位弹层：选择部位（无图）/ 看图选择（对照工单图片）复用同一选择逻辑 -->
    <PartPickerModal
      v-model:visible="showPartPicker"
      :mode="partPickerMode"
      :images="pickerImages"
      :categories="categories"
      :car-model="model.carModel"
      :selected-ids="selectedCategoryIds"
      :frequencies="frequencies"
      @confirm="onPartPickerConfirm"
    />

    <!-- OCR 识别弹窗（画布交互与识别调用内聚在子组件） -->
    <OcrCanvasModal
      v-model:visible="showOcrModal"
      :image="ocrImageIndex >= 0 ? images[ocrImageIndex] : null"
      :shop-id="model.shopId"
      :auto-recognize="ocrAutoRecognize"
      @recognized="applyOcrResult"
    />

    <!-- 409 并发修改冲突处理弹窗（草稿全程保留） -->
    <NModal
      :show="conflictVisible"
      preset="card"
      title="工单已被他人修改"
      class="wo-conflict-modal"
      :style="conflictModalStyle"
      :closable="!(saving || conflictHandling)"
      :mask-closable="false"
      @update:show="
        (v: boolean) => {
          conflictVisible = v;
        }
      "
    >
      <div class="wo-conflict-body">
        <p>
          同事于
          <b>{{ conflictServerTime || '刚刚' }}</b>
          保存了这个工单（你上次读取的是
          {{ formatConflictClock(currentUpdatedAt) || '初次打开' }}）。为避免互相覆盖，本次保存已被系统拦下。
        </p>
        <div class="wo-conflict-box">
          本地未保存改动共
          <b>{{ model.items.length }}</b>
          个项目及当前表单内容。无论选择哪项，系统都不会静默清空你的草稿。
        </div>
      </div>
      <template #footer>
        <div class="wo-conflict-footer">
          <NButton :disabled="saving || conflictHandling" @click="conflictVisible = false">继续编辑草稿</NButton>
          <NButton
            type="warning"
            secondary
            :loading="conflictHandling"
            :disabled="saving"
            @click="overwriteConflictVersion"
          >
            保留我的修改并覆盖
          </NButton>
          <NButton type="primary" :loading="conflictHandling" :disabled="saving" @click="loadLatestConflictVersion">
            加载最新版本（推荐）
          </NButton>
        </div>
      </template>
    </NModal>
  </div>
</template>

<style scoped>
.wo-editor {
  display: flex;
  flex-direction: column;
  height: calc(100vh - 134px);
  min-height: 540px;
  max-width: 1440px;
  margin: 0 auto;
}

.wo-editor__head {
  display: flex;
  flex-shrink: 0;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 14px;
}

.wo-editor__title {
  color: var(--w-ink);
  font-size: 20px;
  font-weight: 800;
  line-height: 1.3;
}

.wo-editor__sub {
  margin-top: 4px;
  color: var(--w-ink3);
  font-size: 12.5px;
}

.wo-editor__sub b {
  color: var(--w-ink);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.wo-editor__actions {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 8px;
}

.wo-editor__body {
  display: flex;
  flex: 1;
  gap: 14px;
  min-height: 0;
  overflow: hidden;
}

.wo-editor__form {
  flex: 1;
  min-width: 0;
  padding-right: 4px;
}

.wo-form {
  padding-bottom: 8px;
}

.wo-form-card {
  padding: 16px;
  margin-bottom: 12px;
  border: 1px solid var(--w-line);
  border-radius: 14px;
  background: var(--w-surf);
}

.wo-form-section-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 14px;
  color: var(--w-ink);
  font-size: 14px;
  font-weight: 700;
}

.wo-grid-4 {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 0 12px;
}

.wo-span-2 {
  grid-column: span 2;
}

.wo-field-stack {
  width: 100%;
}

.wo-candidates {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  margin-top: 6px;
  color: var(--w-ink4);
  font-size: 11.5px;
}

.wo-candidate-btn {
  border: none;
  cursor: pointer;
}

.wo-candidate-btn:hover {
  filter: brightness(0.96);
}

.wo-inline-hint {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 10px;
  margin-bottom: 12px;
  border-radius: 9px;
  font-size: 12.5px;
  line-height: 1.5;
}

.wo-inline-hint.is-info {
  background: var(--w-blue-50);
  color: var(--w-blue-d);
}

.wo-inline-hint.is-warn {
  background: var(--w-orange-50);
  color: var(--w-orange-t);
}

.wo-match-hint {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 10px;
  margin-bottom: 12px;
  border-radius: 9px;
  background: var(--w-green-50);
  color: var(--w-green-t);
  font-size: 12.5px;
  line-height: 1.5;
}

.wo-hint-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  margin-left: auto;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  cursor: pointer;
}

.wo-hint-close:hover {
  background: rgba(0, 0, 0, 0.06);
}

.wo-match-icon {
  color: var(--w-green);
}

/* 项目表 */
.wo-items-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
}

.wo-add-single {
  box-shadow: none !important;
}

.wo-conflict-alert {
  flex-shrink: 0;
  margin-bottom: 12px;
}

.wo-conflict-alert__inner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  font-size: 13px;
}

.wo-conflict-body {
  color: var(--w-ink2);
  font-size: 13px;
  line-height: 1.7;
}

.wo-conflict-body p {
  margin: 0 0 12px;
}

.wo-conflict-box {
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--w-orange-50);
  color: var(--w-orange-t);
}

.wo-conflict-footer {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 10px;
}

.wo-add-entry {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  min-height: 46px;
  padding: 6px 14px 6px 8px;
  border: 1px solid var(--w-line2);
  border-radius: 11px;
  background: var(--w-surf);
  color: var(--w-ink);
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  transition:
    border-color 0.14s ease-out,
    background 0.14s ease-out,
    box-shadow 0.14s ease-out;

  &:hover:not(:disabled) {
    border-color: var(--w-blue);
    background: color-mix(in srgb, var(--w-blue) 4%, var(--w-surf));
  }

  &:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .wo-add-entry__ico {
    display: inline-flex;
    flex: 0 0 auto;
    align-items: center;
    justify-content: center;
    width: 30px;
    height: 30px;
    border-radius: 8px;
    background: var(--w-blue-50);
    color: var(--w-blue-d);
    font-size: 16px;
  }

  .wo-add-entry__txt {
    display: flex;
    flex-direction: column;
    gap: 1px;
    line-height: 1.3;

    b {
      color: var(--w-ink);
      font-size: 13px;
      font-weight: 700;
      white-space: nowrap;
    }

    small {
      color: var(--w-ink4);
      font-size: 11px;
      white-space: nowrap;
    }
  }

  &.is-primary {
    border-color: var(--w-blue);
    background: var(--w-blue);
    box-shadow: 0 2px 8px color-mix(in srgb, var(--w-blue) 24%, transparent);

    .wo-add-entry__ico {
      background: rgba(255, 255, 255, 0.18);
      color: #fff;
    }

    .wo-add-entry__txt b {
      color: var(--w-on-blue);
    }

    .wo-add-entry__txt small {
      color: rgba(255, 255, 255, 0.78);
    }

    &:hover:not(:disabled) {
      border-color: var(--w-blue-d);
      background: var(--w-blue-d);
    }
  }
}

.wo-add-manual {
  padding: 6px 8px;
  margin-left: auto;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--w-ink3);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;

  &:hover:not(:disabled) {
    background: var(--w-table-head);
    color: var(--w-ink);
  }

  &:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
}

.wo-items-toolbar__hint {
  margin-left: 4px;
  color: var(--w-ink3);
  font-size: 12px;
}

.wo-items-toolbar__hint.is-danger {
  color: var(--w-red-t);
}

/* 喷漆项目：极简单行列表（主行只留控件，系数/算式/加成说明收进选择器与悬停提示） */
.wo-v-title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.wo-vcount {
  padding: 2px 8px;
  border-radius: 99px;
  background: var(--w-tag-bg);
  color: var(--w-ink3);
  font-size: 11.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.wo-vhead-hint {
  color: var(--w-ink4);
  font-size: 12px;
  font-weight: 500;
}

.wo-vlist {
  overflow: hidden;
  border: 1px solid var(--w-line);
  border-radius: 12px;
  background: var(--w-surf);
}

.wo-vrow {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 48px;
  padding: 0 8px 0 14px;
  border-top: 1px solid var(--w-line);
  transition: background 0.12s ease-out;
}

.wo-vrow:first-child {
  border-top: 0;
}

.wo-vrow:hover {
  background: var(--w-table-head);
}

.wo-vmain {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.wo-vname {
  color: var(--w-ink);
  font-size: 14px;
  font-weight: 700;
  letter-spacing: 0.01em;
  white-space: nowrap;
}

.wo-vnew-badge {
  display: inline-flex;
  align-items: center;
  height: 19px;
  padding: 0 6px;
  border-radius: 5px;
  background: var(--w-orange);
  color: #fff;
  font-size: 10.5px;
  font-weight: 700;
  line-height: 1;
  white-space: nowrap;
}

.wo-v-cat-select {
  width: 244px;
  max-width: 100%;
}

.wo-v-cat-select :deep(.n-base-selection) {
  border: 1px dashed var(--w-line2) !important;
  border-radius: 8px;
  background: transparent;
  box-shadow: none !important;
  transition:
    border-color 0.14s ease-out,
    background 0.14s ease-out;
}

.wo-v-cat-select :deep(.n-base-selection:hover),
.wo-v-cat-select :deep(.n-base-selection:focus-within) {
  border-color: var(--w-blue) !important;
  background: var(--w-blue-50);
}

.wo-vctl {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
}

.wo-vctl.is-new {
  border-radius: 8px;
  background: var(--w-orange-50);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--w-orange) 26%, transparent);
}

.wo-vbtn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--w-ink3);
  font-family: inherit;
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
  transition:
    background 0.12s ease-out,
    color 0.12s ease-out;
}

.wo-vbtn:hover:not(:disabled) {
  background: var(--w-tag-bg);
  color: var(--w-ink);
}

.wo-vbtn:disabled {
  opacity: 0.28;
  cursor: not-allowed;
}

.wo-vnum {
  min-width: 22px;
  color: var(--w-ink);
  font-family: var(--w-font-num);
  font-size: 13px;
  font-weight: 700;
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.wo-vctl.is-new .wo-vbtn {
  color: var(--w-orange-t);
}

.wo-vctl.is-new .wo-vbtn:hover:not(:disabled) {
  background: color-mix(in srgb, var(--w-orange) 14%, transparent);
}

.wo-vctl.is-new .wo-vnum {
  color: var(--w-orange-t);
}

.wo-vnewbtn {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 2px;
  height: 28px;
  padding: 0 8px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--w-ink4);
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background 0.12s ease-out,
    color 0.12s ease-out;
}

.wo-vnewbtn:hover:not(:disabled) {
  background: var(--w-orange-50);
  color: var(--w-orange-t);
}

.wo-vnewbtn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}

.wo-v-sp {
  flex: 0 0 auto;
  width: 122px;
}

/* Naive Select 的配色走内联 CSS 变量，这里用直接样式覆盖成「无边框 / 选中蓝色胶囊」 */
.wo-v-sp :deep(.n-base-selection) {
  border-radius: 7px;
  background: transparent;
  box-shadow: none !important;
  color: var(--w-ink4);
  font-size: 12px;
  font-weight: 600;
  transition:
    background 0.14s ease-out,
    color 0.14s ease-out;
}

.wo-v-sp :deep(.n-base-selection:hover) {
  background: var(--w-tag-bg);
  color: var(--w-ink2);
}

.wo-v-sp :deep(.n-base-selection-input),
.wo-v-sp :deep(.n-base-selection-overlay) {
  color: inherit !important;
}

.wo-v-sp.is-on :deep(.n-base-selection) {
  background: var(--w-blue-50);
  color: var(--w-blue-d);
}

.wo-v-sp.is-on :deep(.n-base-selection:hover) {
  background: var(--w-blue-50);
  color: var(--w-blue-d);
}

.wo-vres {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: flex-end;
  gap: 2px;
  min-width: 84px;
}

.wo-vres-btn {
  display: inline-flex;
  align-items: baseline;
  gap: 3px;
  padding: 3px 5px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  font-family: inherit;
  cursor: pointer;
  transition: background 0.12s ease-out;
}

.wo-vres-btn:hover {
  background: var(--w-blue-50);
}

.wo-vres-btn:hover .wo-vres-num {
  color: var(--w-blue-d);
}

.wo-vres-num {
  color: var(--w-ink);
  font-family: var(--w-font-num);
  font-size: 19px;
  font-weight: 700;
  line-height: 1;
  letter-spacing: -0.01em;
  font-variant-numeric: tabular-nums;
}

.wo-vres-num.is-muted {
  color: var(--w-ink4);
}

.wo-vres-unit {
  color: var(--w-ink3);
  font-size: 11px;
  font-weight: 600;
}

.wo-v-ov-input {
  width: 62px;
}

.wo-v-ov-input :deep(.n-input) {
  --n-height: 28px;
  border-radius: 7px;
  background: var(--w-orange-50);
  box-shadow: inset 0 0 0 1px var(--w-orange) !important;
}

.wo-v-ov-input :deep(.n-input.n-input--focus) {
  background: var(--w-orange-50);
  box-shadow:
    inset 0 0 0 1px var(--w-orange),
    0 0 0 2px color-mix(in srgb, var(--w-orange) 22%, transparent) !important;
}

.wo-v-ov-input :deep(.n-input__input-el) {
  color: var(--w-orange-t);
  font-family: var(--w-font-num);
  font-size: 14px;
  font-weight: 700;
  text-align: center;
}

.wo-vrestore {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--w-orange-t);
  cursor: pointer;
}

.wo-vrestore:hover {
  background: var(--w-orange-50);
}

.wo-vdel {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--w-ink4);
  opacity: 0;
  cursor: pointer;
  transition:
    opacity 0.12s ease-out,
    background 0.12s ease-out,
    color 0.12s ease-out;
}

.wo-vrow:hover .wo-vdel,
.wo-vdel:focus-visible {
  opacity: 1;
}

.wo-vdel:hover {
  background: var(--w-red-50);
  color: var(--w-red-t);
}

.wo-vtotal {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 9px 14px;
  margin-top: 10px;
  border: 1px solid var(--w-line);
  border-radius: 11px;
  background: var(--w-table-head);
}

.wo-vtotal-left {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  color: var(--w-ink3);
  font-size: 12px;
}

.wo-vtotal-left b {
  margin: 0 1px;
  color: var(--w-ink2);
  font-family: var(--w-font-num);
  font-size: 13px;
  font-weight: 700;
}

.wo-vtotal-left .dot {
  width: 3px;
  height: 3px;
  margin: 0 3px;
  border-radius: 50%;
  background: var(--w-line2);
}

.wo-vtotal-right {
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
  color: var(--w-ink3);
  font-size: 12px;
  white-space: nowrap;
}

.wo-vtotal-right b {
  color: var(--w-ink);
  font-family: var(--w-font-num);
  font-size: 24px;
  font-weight: 700;
  line-height: 1;
  letter-spacing: -0.01em;
  font-variant-numeric: tabular-nums;
}

.wo-vtotal-right .unit {
  font-weight: 600;
}

.wo-items-empty-hint {
  padding: 22px 12px;
  border: 1px dashed var(--w-line2);
  border-radius: 10px;
  color: var(--w-ink4);
  font-size: 12.5px;
  text-align: center;
}

/* 右栏图片 */
.wo-editor__images {
  flex-shrink: 0;
  width: 368px;
  border: 1px solid var(--w-line);
  border-radius: 14px;
  background: var(--w-surf);
}

.wo-images-scroll {
  height: 100%;
}

.wo-images-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--w-line);
}

.wo-images-title {
  color: var(--w-ink);
  font-size: 14px;
  font-weight: 700;
}

.wo-images-title span {
  margin-left: 4px;
  color: var(--w-ink4);
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.wo-images-scroll :deep(.n-scrollbar-container) {
  padding: 12px 14px 16px;
}

.ocr-filled-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 10px;
  margin-bottom: 10px;
  border: 1px solid rgba(14, 159, 110, 0.3);
  border-radius: 9px;
  background: var(--w-green-50);
  color: var(--w-green-t);
  font-size: 12.5px;
  font-weight: 600;
}

.ocr-filled-fade-enter-active,
.ocr-filled-fade-leave-active {
  transition: opacity 0.2s ease-out;
}

.ocr-filled-fade-enter-from,
.ocr-filled-fade-leave-to {
  opacity: 0;
}

.wo-upload-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  width: 100%;
  padding: 18px 12px;
  border: 1px dashed var(--w-line2);
  border-radius: 12px;
  background: var(--w-table-head);
  color: var(--w-ink2);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition:
    border-color 0.14s ease-out,
    color 0.14s ease-out;
}

.wo-upload-box:hover {
  border-color: var(--w-blue);
  color: var(--w-blue);
}

.wo-upload-box:disabled {
  cursor: not-allowed;
  opacity: 0.7;
}

.wo-upload-box small {
  color: var(--w-ink4);
  font-size: 11.5px;
  font-weight: 400;
}

.wo-images-list {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  margin-top: 12px;
}

.wo-img-card {
  position: relative;
  overflow: hidden;
  border: 1px solid var(--w-line);
  border-radius: 10px;
  background: var(--w-table-head);
}

.wo-img-card__img {
  display: block;
  width: 100%;
}

.wo-img-card__img :deep(img) {
  display: block;
  width: 100%;
  aspect-ratio: 1 / 1;
  object-fit: cover;
}

.wo-img-btn {
  position: absolute;
  top: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: none;
  border-radius: 8px;
  background: rgba(11, 21, 38, 0.72);
  color: var(--w-on-blue);
  cursor: pointer;
}

.wo-img-btn:hover {
  background: rgba(11, 21, 38, 0.9);
}

.wo-img-btn--remove {
  right: 6px;
}

.wo-img-btn--ocr {
  left: 6px;
}

.wo-images-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  margin-top: 12px;
  padding: 22px 12px;
  border: 1px dashed var(--w-line2);
  border-radius: 10px;
  color: var(--w-ink4);
  font-size: 12.5px;
  text-align: center;
}

.wo-images-empty small {
  font-size: 11.5px;
}

.wo-ocr-tips {
  margin-top: 14px;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--w-table-head);
  color: var(--w-ink3);
  font-size: 12px;
  line-height: 1.6;
}

.wo-ocr-tips__title {
  margin-bottom: 4px;
  color: var(--w-ink2);
  font-weight: 700;
}

.wo-ocr-tips ol {
  margin: 0;
  padding-left: 16px;
}

.wo-images-foot {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px;
  margin-top: 16px;
  padding-top: 12px;
  border-top: 1px solid var(--w-line);
}

.wo-images-foot__label {
  color: var(--w-ink3);
  font-size: 11.5px;
}

.wo-images-foot__num {
  color: var(--w-ink);
  font-size: 28px;
  font-weight: 700;
  line-height: 1.1;
}

.wo-images-foot__num small {
  margin-left: 3px;
  color: var(--w-ink3);
  font-size: 12px;
  font-weight: 600;
}

.wo-images-foot__hint {
  color: var(--w-ink4);
  font-size: 12px;
}

.wo-spin {
  animation: wo-spin 1s linear infinite;
}

@keyframes wo-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (max-width: 1180px) {
  .wo-grid-4 {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .wo-editor {
    height: auto;
    min-height: 0;
  }

  .wo-editor__body {
    flex-direction: column;
    overflow: visible;
  }

  .wo-editor__form {
    overflow: visible;
  }

  .wo-editor__images {
    width: 100%;
  }

  .wo-images-scroll {
    height: auto;
  }
}

@media (prefers-reduced-motion: reduce) {
  .wo-spin {
    animation: none;
  }
}
</style>
