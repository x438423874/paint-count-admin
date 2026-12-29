<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import {
  bindExcelTemplateShops,
  createExcelTemplate,
  detectExcelTemplateSample,
  fetchPaintCategoryList,
  fetchPaintShopList,
  updateExcelTemplate
} from '@/service/api';
import type {
  PaintExcelColumnKey,
  PaintExcelTemplate,
  PaintExcelTemplateColumn,
  PaintExcelTemplateConfig,
  PaintExcelTemplateLayout
} from '@/service/api';
import { useNaiveForm } from '@/hooks/common/form';

defineOptions({
  name: 'ExcelTemplateOperateDrawer'
});

interface Props {
  operateType: NaiveUI.TableOperateType;
  rowData?: PaintExcelTemplate | null;
}

const props = defineProps<Props>();

interface Emits {
  (e: 'submitted'): void;
}

const emit = defineEmits<Emits>();

const visible = defineModel<boolean>('visible', {
  default: false
});

const { formRef, validate, restoreValidation } = useNaiveForm();

const title = computed(() => {
  const titles: Record<NaiveUI.TableOperateType, string> = {
    add: '新增 Excel 模板',
    edit: '编辑 Excel 模板'
  };
  return titles[props.operateType];
});

/** 列类型选项（与后端 EXCEL_COLUMN_KEY_LABELS 保持一致） */
const COLUMN_KEY_OPTIONS: { label: string; value: PaintExcelColumnKey }[] = [
  { label: '序号', value: 'seq' },
  { label: '日期', value: 'date' },
  { label: '车型', value: 'carModel' },
  { label: '车牌', value: 'plateNumber' },
  { label: '工单号', value: 'orderNo' },
  { label: '服务顾问 SA', value: 'sa' },
  { label: '部位列', value: 'item' },
  { label: '合计部位', value: 'partCount' },
  { label: '合计幅数', value: 'paintCount' },
  { label: '备注', value: 'remark' }
];

const DATE_FORMAT_OPTIONS = [
  { label: '26.12.1（yy.m.d）', value: 'yy.m.d' },
  { label: '2026/12/1（yyyy/m/d）', value: 'yyyy/m/d' }
];

interface FormModel {
  name: string;
  description: string;
  isActive: boolean;
  sourceType: string;
  sampleName: string;
  columns: PaintExcelTemplateColumn[];
  layout: Required<
    Pick<
      PaintExcelTemplateLayout,
      | 'sheetNameTemplate'
      | 'titleTemplate'
      | 'subtitle'
      | 'headerRows'
      | 'mergeHeader'
      | 'totalRow'
      | 'totalLabel'
      | 'dateFormat'
      | 'remarkUnmatched'
    >
  >;
  shopIds: string[];
}

function createDefaultLayout(): FormModel['layout'] {
  return {
    sheetNameTemplate: 'Sheet1',
    titleTemplate: '',
    subtitle: false,
    headerRows: 2,
    mergeHeader: false,
    totalRow: true,
    totalLabel: '合计',
    dateFormat: 'yyyy/m/d',
    remarkUnmatched: false
  };
}

function createDefaultModel(): FormModel {
  return {
    name: '',
    description: '',
    isActive: true,
    sourceType: 'config',
    sampleName: '',
    columns: [],
    layout: createDefaultLayout(),
    shopIds: []
  };
}

const model: FormModel = reactive(createDefaultModel());
const submitting = ref(false);
const detecting = ref(false);
const detectMeta = ref<string>('');
const fileInputRef = ref<HTMLInputElement | null>(null);

const categories = ref<{ id: string; name: string }[]>([]);
const shops = ref<{ id: string; name: string; code?: string }[]>([]);

const categoryOptions = computed(() => categories.value.map(c => ({ label: c.name, value: c.id })));
const shopOptions = computed(() =>
  shops.value.map(s => ({ label: s.code ? `${s.name}（${s.code}）` : s.name, value: s.id }))
);

async function loadBaseData() {
  const [catRes, shopRes] = await Promise.all([fetchPaintCategoryList(), fetchPaintShopList()]);
  if (!catRes.error && catRes.data) {
    categories.value = (catRes.data as any[])
      .filter((c: any) => !c.shopId)
      .map((c: any) => ({ id: c.id, name: c.name }));
  }
  if (!shopRes.error && shopRes.data) {
    shops.value = (shopRes.data as any[]).map((s: any) => ({ id: s.id, name: s.name, code: s.code }));
  }
}

function handleInitModel() {
  Object.assign(model, createDefaultModel());
  detectMeta.value = '';
  if (props.operateType === 'edit' && props.rowData) {
    const cfg = props.rowData.config;
    Object.assign(model, {
      name: props.rowData.name || '',
      description: props.rowData.description || '',
      isActive: props.rowData.isActive ?? true,
      sourceType: props.rowData.sourceType || 'config',
      sampleName: props.rowData.sampleName || '',
      columns: (cfg?.columns || []).map(c => ({
        key: c.key,
        label: c.label,
        categoryIds: c.categoryIds ? [...c.categoryIds] : undefined,
        coeffLabel: c.coeffLabel || '',
        width: c.width
      })),
      layout: { ...createDefaultLayout(), ...(cfg?.layout || {}) },
      shopIds: (props.rowData.shops || []).map(s => s.id)
    });
  }
}

// ==================== 列配置操作 ====================

function onColumnKeyChange(col: PaintExcelTemplateColumn) {
  if (col.key === 'item') {
    col.categoryIds ||= [];
  } else {
    delete col.categoryIds;
  }
}

function addColumn() {
  model.columns.push({ key: 'item', label: '', categoryIds: [], width: 8 });
}

function removeColumn(index: number) {
  model.columns.splice(index, 1);
}

function moveColumn(index: number, offset: -1 | 1) {
  const target = index + offset;
  if (target < 0 || target >= model.columns.length) return;
  const [item] = model.columns.splice(index, 1);
  model.columns.splice(target, 0, item);
}

// ==================== 样表识别 ====================

function pickSampleFile() {
  if (detecting.value) return;
  fileInputRef.value?.click();
}

async function onFilePicked(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  detecting.value = true;
  try {
    const { data, error } = await detectExcelTemplateSample(file);
    if (error || !data) return;
    const cfg = data.config;
    model.columns = (cfg.columns || []).map(c => ({
      key: c.key,
      label: c.label,
      categoryIds: c.categoryIds ? [...c.categoryIds] : undefined,
      coeffLabel: c.coeffLabel || '',
      width: c.width
    }));
    model.layout = { ...createDefaultLayout(), ...(cfg.layout || {}) };
    model.sourceType = 'sample';
    model.sampleName = data.fileName || file.name;
    const meta = data.meta;
    detectMeta.value = `已识别工作表「${meta.sheetName}」，表头第 ${meta.headerRow + 1} 行，${meta.headerRows === 2 ? '含系数行（2 行表头）' : '单行表头'}，共 ${model.columns.length} 列${meta.totalRow ? '，含合计行' : ''}`;
    window.$message?.success('样表识别完成，请核对列映射与版式');
  } finally {
    detecting.value = false;
  }
}

// ==================== 提交 ====================

function validateColumns() {
  if (model.columns.length === 0) {
    window.$message?.warning('请至少配置一列，或先上传样表自动识别');
    return false;
  }
  if (model.columns.length > 80) {
    window.$message?.warning('列数不能超过 80 列');
    return false;
  }
  const emptyIndex = model.columns.findIndex(c => !String(c.label || '').trim());
  if (emptyIndex >= 0) {
    window.$message?.warning(`第 ${emptyIndex + 1} 列未填写表头名称`);
    return false;
  }
  return true;
}

function normalizeColumn(c: PaintExcelTemplateColumn): PaintExcelTemplateColumn {
  const out: PaintExcelTemplateColumn = {
    key: c.key,
    label: String(c.label).trim()
  };
  if (c.key === 'item') out.categoryIds = c.categoryIds || [];
  else if (c.coeffLabel?.trim()) out.coeffLabel = c.coeffLabel.trim();
  if (c.width) out.width = Number(c.width);
  return out;
}

function buildConfig(): PaintExcelTemplateConfig {
  return {
    version: 2,
    columns: model.columns.map(normalizeColumn),
    layout: {
      ...model.layout,
      titleTemplate: model.layout.titleTemplate?.trim() || undefined,
      totalLabel: model.layout.totalLabel?.trim() || undefined,
      mergeHeader: model.layout.headerRows === 2 ? model.layout.mergeHeader : false
    }
  };
}

async function saveTemplate(): Promise<string | undefined> {
  const payload = {
    name: model.name.trim(),
    description: model.description?.trim() || undefined,
    config: buildConfig(),
    sourceType: model.sourceType,
    sampleName: model.sampleName || undefined,
    isActive: model.isActive
  };
  if (props.operateType === 'edit' && props.rowData) {
    const { error } = await updateExcelTemplate(props.rowData.id, payload);
    return error ? undefined : props.rowData.id;
  }
  const { data, error } = await createExcelTemplate(payload);
  return error || !data ? undefined : data.id;
}

async function handleSubmit() {
  await validate();
  if (!validateColumns()) return;

  submitting.value = true;
  try {
    const templateId = await saveTemplate();
    if (!templateId) return;
    const { error } = await bindExcelTemplateShops(templateId, model.shopIds);
    if (error) return;
    window.$message?.success(props.operateType === 'add' ? '创建成功' : '更新成功');
    closeDrawer();
    emit('submitted');
  } finally {
    submitting.value = false;
  }
}

function closeDrawer() {
  visible.value = false;
}

watch(visible, async val => {
  if (val) {
    handleInitModel();
    restoreValidation();
    if (categories.value.length === 0 || shops.value.length === 0) {
      await loadBaseData();
    }
  }
});
</script>

<template>
  <NDrawer v-model:show="visible" display-directive="show" :width="860">
    <NDrawerContent :title="title" :native-scrollbar="false" closable>
      <NForm ref="formRef" :model="model" label-placement="left" :label-width="92">
        <NFormItem label="模板名称" path="name" :rule="{ required: true, message: '请输入模板名称' }">
          <NInput v-model:value="model.name" placeholder="如：广州元丰·幅数统计表" :maxlength="100" show-count />
        </NFormItem>

        <NFormItem label="描述">
          <NInput v-model:value="model.description" type="textarea" placeholder="模板用途说明（可选）" :rows="2" />
        </NFormItem>

        <NFormItem label="状态">
          <NSpace align="center">
            <NSwitch v-model:value="model.isActive">
              <template #checked>启用</template>
              <template #unchecked>停用</template>
            </NSwitch>
            <span class="et-tip">停用后门店仍绑定该模板，但导出/导入会回退到门店原有配置</span>
          </NSpace>
        </NFormItem>

        <!-- ==================== 样表识别 ==================== -->
        <NDivider title-placement="left">样表识别</NDivider>
        <div class="et-sample">
          <NButton type="primary" dashed :loading="detecting" @click="pickSampleFile">
            <template #icon><SvgIcon icon="mdi:file-excel-outline" /></template>
            上传样表自动识别
          </NButton>
          <input ref="fileInputRef" type="file" accept=".xlsx,.xls" class="et-file-input" @change="onFilePicked" />
          <span v-if="model.sampleName" class="et-sample__name">样表：{{ model.sampleName }}</span>
          <span v-else class="et-tip">上传门店现用台账/统计表，自动识别表头、系数行、合计行与列宽</span>
        </div>
        <p v-if="detectMeta" class="et-detect-meta">{{ detectMeta }}</p>

        <!-- ==================== 列配置 ==================== -->
        <NDivider title-placement="left">
          列配置
          <NTag type="info" size="small" round class="et-divider-tag">{{ model.columns.length }} 列</NTag>
        </NDivider>
        <div class="et-col-head">
          <span class="et-col-key">列类型</span>
          <span class="et-col-label">表头名称</span>
          <span class="et-col-cat">对应系统部位 / 系数行文案</span>
          <span class="et-col-width">列宽</span>
          <span class="et-col-ops">操作</span>
        </div>
        <div v-for="(col, index) in model.columns" :key="index" class="et-col-row">
          <NSelect
            v-model:value="col.key"
            :options="COLUMN_KEY_OPTIONS"
            size="small"
            class="et-col-key"
            @update:value="() => onColumnKeyChange(col)"
          />
          <NInput v-model:value="col.label" size="small" placeholder="表头名称" class="et-col-label" />
          <NSelect
            v-if="col.key === 'item'"
            v-model:value="col.categoryIds"
            :options="categoryOptions"
            multiple
            filterable
            size="small"
            placeholder="对应系统部位（可多选）"
            class="et-col-cat"
          />
          <NInput
            v-else
            v-model:value="col.coeffLabel"
            size="small"
            placeholder="系数行文案（可选）"
            class="et-col-cat"
          />
          <NInputNumber
            v-model:value="col.width"
            size="small"
            :min="3"
            :max="60"
            :precision="0"
            placeholder="宽度"
            class="et-col-width"
          />
          <div class="et-col-ops">
            <NButton size="tiny" quaternary :disabled="index === 0" @click="moveColumn(index, -1)">
              <template #icon><SvgIcon icon="mdi:arrow-up" /></template>
            </NButton>
            <NButton
              size="tiny"
              quaternary
              :disabled="index === model.columns.length - 1"
              @click="moveColumn(index, 1)"
            >
              <template #icon><SvgIcon icon="mdi:arrow-down" /></template>
            </NButton>
            <NButton size="tiny" quaternary type="error" @click="removeColumn(index)">
              <template #icon><SvgIcon icon="mdi:trash-can-outline" /></template>
            </NButton>
          </div>
        </div>
        <NEmpty v-if="model.columns.length === 0" description="暂未配置列，可上传样表自动识别或手动添加" size="small" />
        <NButton type="primary" dashed block class="mt-8px" @click="addColumn">
          <template #icon><SvgIcon icon="mdi:plus" /></template>
          添加列
        </NButton>

        <!-- ==================== 版式设置 ==================== -->
        <NDivider title-placement="left">版式设置</NDivider>
        <NGrid :cols="2" :x-gap="16" :y-gap="4">
          <NGridItem>
            <NFormItem label="工作表名" label-width="96">
              <NInput v-model:value="model.layout.sheetNameTemplate" placeholder="如：{month}月" size="small" />
            </NFormItem>
          </NGridItem>
          <NGridItem>
            <NFormItem label="标题" label-width="96">
              <NInput
                v-model:value="model.layout.titleTemplate"
                placeholder="如：{shop}·幅数统计表（留空不显示）"
                size="small"
              />
            </NFormItem>
          </NGridItem>
          <NGridItem>
            <NFormItem label="表头行数" label-width="96">
              <NRadioGroup v-model:value="model.layout.headerRows" size="small">
                <NRadioButton :value="1">单行表头</NRadioButton>
                <NRadioButton :value="2">表头 + 系数行</NRadioButton>
              </NRadioGroup>
            </NFormItem>
          </NGridItem>
          <NGridItem>
            <NFormItem label="日期格式" label-width="96">
              <NSelect v-model:value="model.layout.dateFormat" :options="DATE_FORMAT_OPTIONS" size="small" />
            </NFormItem>
          </NGridItem>
          <NGridItem>
            <NFormItem label="副标题" label-width="96">
              <NSwitch v-model:value="model.layout.subtitle" size="small">
                <template #checked>显示总件数</template>
                <template #unchecked>不显示</template>
              </NSwitch>
            </NFormItem>
          </NGridItem>
          <NGridItem>
            <NFormItem label="合并表头" label-width="96">
              <NSwitch v-model:value="model.layout.mergeHeader" size="small" :disabled="model.layout.headerRows !== 2">
                <template #checked>纵向合并</template>
                <template #unchecked>不合并</template>
              </NSwitch>
            </NFormItem>
          </NGridItem>
          <NGridItem>
            <NFormItem label="合计行" label-width="96">
              <NSpace align="center" :wrap="false">
                <NSwitch v-model:value="model.layout.totalRow" size="small" />
                <NInput
                  v-if="model.layout.totalRow"
                  v-model:value="model.layout.totalLabel"
                  size="small"
                  placeholder="合计"
                  class="et-total-label"
                />
              </NSpace>
            </NFormItem>
          </NGridItem>
          <NGridItem>
            <NFormItem label="未匹配备注" label-width="96">
              <NSwitch v-model:value="model.layout.remarkUnmatched" size="small">
                <template #checked>备注列记未匹配幅数</template>
                <template #unchecked>关闭</template>
              </NSwitch>
            </NFormItem>
          </NGridItem>
        </NGrid>
        <p class="et-tip et-tip--block">
          可用占位符：{shop} 门店名、{settlementMonth} 结算月（yyyy-MM）、{year} 年、{month} 月、{count} 工单数。
          系数行（0.5 / 1 / 1.1 等）不在模板中维护，导出时自动取门店绑定「标准模板」的系数。
        </p>

        <!-- ==================== 绑定门店 ==================== -->
        <NDivider title-placement="left">
          绑定门店
          <NTag type="success" size="small" round class="et-divider-tag">{{ model.shopIds.length }} 家</NTag>
        </NDivider>
        <NFormItem label="默认模板" label-width="92">
          <NSelect
            v-model:value="model.shopIds"
            :options="shopOptions"
            multiple
            filterable
            clearable
            placeholder="选择使用该模板的门店（每店仅一个默认模板）"
          />
        </NFormItem>
        <p class="et-tip et-tip--block">
          保存后所选门店的默认 Excel 模板即设为当前模板；取消勾选的门店将解绑（回退到门店原有 Excel 配置）。
        </p>
      </NForm>
      <template #footer>
        <NSpace :size="16">
          <NButton @click="closeDrawer">取消</NButton>
          <NButton type="primary" :loading="submitting" @click="handleSubmit">保存</NButton>
        </NSpace>
      </template>
    </NDrawerContent>
  </NDrawer>
</template>

<style scoped>
.et-tip {
  color: var(--n-text-color-3, #909399);
  font-size: 12px;
}

.et-tip--block {
  margin: 4px 0 8px;
  line-height: 1.6;
}

.et-sample {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.et-sample__name {
  font-size: 13px;
  color: var(--w-ink, #1f2329);
}

.et-file-input {
  display: none;
}

.et-detect-meta {
  margin: 8px 0 0;
  padding: 6px 10px;
  border-radius: 6px;
  font-size: 12px;
  color: var(--w-ink, #1f2329);
  background: var(--neutral-100, #f5f5f5);
}

.et-col-head,
.et-col-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.et-col-head {
  padding: 0 4px 4px;
  font-size: 12px;
  color: var(--n-text-color-3, #909399);
}

.et-col-row {
  padding: 4px;
  border-radius: 6px;
}

.et-col-row:nth-child(even) {
  background: var(--neutral-50, #fafafa);
}

.et-col-key {
  width: 128px;
  flex-shrink: 0;
}

.et-col-label {
  width: 150px;
  flex-shrink: 0;
}

.et-col-cat {
  flex: 1;
  min-width: 160px;
}

.et-col-width {
  width: 82px;
  flex-shrink: 0;
}

.et-col-ops {
  display: flex;
  align-items: center;
  gap: 2px;
  width: 96px;
  flex-shrink: 0;
  justify-content: flex-end;
}

.et-total-label {
  width: 110px;
}

.et-divider-tag {
  margin-left: 8px;
}
</style>
