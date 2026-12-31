<script setup lang="ts">
import {
  createPaintVehicle,
  deletePaintVehicle,
  fetchVehicleById,
  fetchVehicleByPlate,
  updatePaintVehicle,
} from '@/api/paint'
import type { PaintVehicle } from '@/api/types/paint'
import { canManageVehicle, canVehicleDelete, canVehicleUpdate } from '@/utils/permission'
import { phoneRegex, plateNumberRegex, vinRegex } from '@/utils/validators'
import { showNotify } from 'vant'
import { confirmDeleteVehicle } from '@/composables/useConfirm'
import AppActionBar from '@/components/AppActionBar.vue'

const route = useRoute()
const router = useRouter()

/** 返回上一页；直接打开/PWA 冷启动无历史时回车辆列表，避免点击无反应 */
function goBack() {
  if (window.history.state?.back)
    history.back()
  else
    router.replace({ name: 'Vehicle' })
}

const mode = computed(() => route.query.mode === 'edit' ? 'edit' : 'add')
// 权限控制（响应式）：新增 vehicle:create / 编辑 vehicle:update / 删除 vehicle:delete
const allowCreate = computed(() => canManageVehicle())
const allowUpdate = computed(() => canVehicleUpdate())
const allowDelete = computed(() => canVehicleDelete())
// 当前模式是否可保存：新增需 create，编辑需 update
const canSave = computed(() => mode.value === 'add' ? allowCreate.value : allowUpdate.value)
const vehicleId = computed(() => (route.query.id as string) || '')
const loading = ref(false)
const saving = ref(false)
const deleting = ref(false)
const vehicleData = ref<PaintVehicle | null>(null)

// 校验正则统一维护在 utils/validators（车牌/手机号/车架号）

const form = reactive({
  plateNumber: '',
  vin: '',
  carModel: '',
  brand: '',
  customerName: '',
  phone: '',
  contactPerson: '',
  remark: '',
})

const plateError = ref('')
const vinError = ref('')
const phoneError = ref('')
const plateConflict = ref('')

// 加载车辆数据（编辑模式）
async function loadVehicle() {
  if (mode.value !== 'edit' || !vehicleId.value)
    return
  loading.value = true
  try {
    const data = await fetchVehicleById(vehicleId.value)
    vehicleData.value = data as any as PaintVehicle
    if (vehicleData.value) {
      form.plateNumber = vehicleData.value.plateNumber || ''
      form.vin = vehicleData.value.vin || ''
      form.carModel = vehicleData.value.carModel || ''
      form.brand = vehicleData.value.brand || ''
      form.customerName = vehicleData.value.customerName || ''
      form.phone = vehicleData.value.phone || ''
      form.contactPerson = vehicleData.value.contactPerson || ''
      form.remark = vehicleData.value.remark || ''
    }
  }
  catch {
    showNotify({ type: 'danger', message: '加载车辆信息失败' })
  }
  finally {
    loading.value = false
  }
}

// 车牌号校验
function validatePlateNumber(): boolean {
  plateError.value = ''
  const plate = form.plateNumber.trim().toUpperCase()
  if (!plate) {
    plateError.value = '请输入车牌号'
    return false
  }
  if (!plateNumberRegex.test(plate)) {
    plateError.value = '车牌号格式不正确（普通7位/新能源8位/旧6位，临牌以"临"结尾）'
    return false
  }
  return true
}

// VIN 校验
function validateVin(): boolean {
  vinError.value = ''
  if (!form.vin.trim())
    return true
  if (!vinRegex.test(form.vin.trim().toUpperCase())) {
    vinError.value = 'VIN应为17位字母数字（不含I/O/Q）'
    return false
  }
  return true
}

// 手机号校验
function validatePhone(): boolean {
  phoneError.value = ''
  if (!form.phone.trim())
    return true
  if (!phoneRegex.test(form.phone.trim())) {
    phoneError.value = '手机号格式不正确'
    return false
  }
  return true
}

// 新增模式下：车牌号失焦查询是否已存在
async function onPlateNumberBlur() {
  plateConflict.value = ''
  if (mode.value !== 'add')
    return
  const plate = form.plateNumber.trim().toUpperCase()
  if (!plate || !plateNumberRegex.test(plate))
    return
  try {
    const data = await fetchVehicleByPlate(plate)
    if (data) {
      const v = data as any as PaintVehicle
      plateConflict.value = `该车牌已存在（累计 ${v.totalOrderCount} 单），如需修改请前往列表编辑`
    }
  }
  catch { /* ignore */ }
}

// 保存
async function handleSave() {
  if (saving.value || deleting.value)
    return
  if (!canSave.value) {
    showNotify({ type: 'warning', message: mode.value === 'add' ? '无新增车辆权限' : '无编辑车辆权限' })
    return
  }
  const plateValid = validatePlateNumber()
  const vinValid = validateVin()
  const phoneValid = validatePhone()
  if (!plateValid || !vinValid || !phoneValid)
    return
  if (plateConflict.value) {
    showNotify({ type: 'warning', message: plateConflict.value })
    return
  }

  const payload = {
    plateNumber: form.plateNumber.trim().toUpperCase(),
    vin: form.vin.trim() || undefined,
    carModel: form.carModel.trim() || undefined,
    brand: form.brand.trim() || undefined,
    customerName: form.customerName.trim() || undefined,
    phone: form.phone.trim() || undefined,
    contactPerson: form.contactPerson.trim() || undefined,
    remark: form.remark.trim() || undefined,
  }

  saving.value = true
  try {
    if (mode.value === 'add') {
      await createPaintVehicle(payload)
      showNotify({ type: 'success', message: '新增成功' })
    }
    else {
      await updatePaintVehicle({ id: vehicleId.value, ...payload })
      showNotify({ type: 'success', message: '保存成功' })
    }
    sessionStorage.setItem('vehicle-list-need-refresh', '1')
    goBack()
  }
  catch (e: any) {
    showNotify({ type: 'danger', message: e?.message || '保存失败' })
  }
  finally {
    saving.value = false
  }
}

// 删除
async function handleDelete() {
  if (saving.value || deleting.value)
    return
  if (!allowDelete.value) {
    showNotify({ type: 'warning', message: '无删除车辆权限' })
    return
  }
  try {
    await confirmDeleteVehicle()
    deleting.value = true
    await deletePaintVehicle(vehicleId.value)
    showNotify({ type: 'success', message: '删除成功' })
    sessionStorage.setItem('vehicle-list-need-refresh', '1')
    goBack()
  }
  catch {
    // 用户取消或删除失败
  }
  finally {
    deleting.value = false
  }
}

// 跳转历史工单
function goHistory() {
  if (!vehicleId.value)
    return
  router.push({
    name: '/work-order/vehicle-history',
    query: { id: vehicleId.value, plate: form.plateNumber },
  })
}

onMounted(() => {
  loadVehicle()
})
</script>

<template>
  <div class="vehicle-edit-page">
    <van-nav-bar
      class="cc-navbar"
      :title="mode === 'add' ? '新增车辆' : '编辑车辆'"
      left-arrow
      safe-area-inset-top
      @click-left="goBack()"
    >
      <template v-if="mode === 'edit' && vehicleId" #right>
        <button
          type="button"
          class="cc-icon-btn nav-history-btn"
          aria-label="查看历史工单"
          @click="goHistory"
        >
          <van-icon name="orders-o" size="20" />
        </button>
      </template>
    </van-nav-bar>

    <AppLoading v-if="loading" />

    <div v-else class="form-wrap">
      <div v-if="!canSave" class="cc-hint-strip readonly-tip">
        <van-icon name="info-o" class="cc-info-ico" size="15" />
        <span>{{ mode === 'add' ? '当前账号无新增车辆权限，仅可查看' : '当前账号无编辑车辆权限，仅可查看' }}</span>
      </div>
      <!-- 车辆信息 -->
      <section class="cc-card form-group">
        <h2 class="group-title">
          车辆信息
        </h2>
        <label class="ef">
          <span class="ef-label">车牌号<i class="cc-req">*</i></span>
          <input
            v-model="form.plateNumber"
            class="ef-input" :disabled="!canSave"
            placeholder="如：粤B12345"
            autocapitalize="characters"
            autocomplete="off"
            @input="plateError = ''"
            @blur="onPlateNumberBlur"
          >
          <p v-if="plateError" class="ef-err">
            {{ plateError }}
          </p>
        </label>
        <label class="ef">
          <span class="ef-label">车架号</span>
          <input
            v-model="form.vin"
            class="ef-input" :disabled="!canSave"
            placeholder="17 位 VIN（选填）"
            autocapitalize="characters"
            autocomplete="off"
            @input="vinError = ''"
          >
          <p v-if="vinError" class="ef-err">
            {{ vinError }}
          </p>
        </label>
        <div class="ef-row">
          <label class="ef">
            <span class="ef-label">车型</span>
            <input v-model="form.carModel" class="ef-input" :disabled="!canSave" placeholder="如：别克英朗" autocomplete="off">
          </label>
          <label class="ef">
            <span class="ef-label">品牌</span>
            <input v-model="form.brand" class="ef-input" :disabled="!canSave" placeholder="如：别克" autocomplete="off">
          </label>
        </div>
      </section>

      <!-- 客户信息 -->
      <section class="cc-card form-group">
        <h2 class="group-title">
          客户信息
        </h2>
        <label class="ef">
          <span class="ef-label">客户名称</span>
          <input v-model="form.customerName" class="ef-input" :disabled="!canSave" placeholder="客户名称" autocomplete="off">
        </label>
        <label class="ef">
          <span class="ef-label">电话</span>
          <input
            v-model="form.phone"
            class="ef-input" :disabled="!canSave"
            placeholder="联系电话"
            type="tel"
            inputmode="tel"
            autocomplete="off"
            @input="phoneError = ''"
          >
          <p v-if="phoneError" class="ef-err">
            {{ phoneError }}
          </p>
        </label>
        <label class="ef">
          <span class="ef-label">联系人</span>
          <input v-model="form.contactPerson" class="ef-input" :disabled="!canSave" placeholder="联系人" autocomplete="off">
        </label>
      </section>

      <!-- 备注 -->
      <section class="cc-card form-group">
        <h2 class="group-title">
          备注
        </h2>
        <label class="ef">
          <span class="ef-label">备注</span>
          <textarea
            v-model="form.remark"
            class="ef-textarea"
            :disabled="!canSave"
            rows="3"
            placeholder="备注信息（选填）"
          />
        </label>
      </section>

      <!-- 车牌查重提示 -->
      <div v-if="plateConflict" class="cc-hint-strip conflict-tip">
        <van-icon name="warning-o" class="cc-info-ico" size="15" />
        <span>{{ plateConflict }}</span>
      </div>

      <!-- 统计信息（编辑模式） -->
      <section v-if="mode === 'edit' && vehicleData" class="cc-card form-group">
        <h2 class="group-title">
          车辆统计
        </h2>
        <div class="stat-grid">
          <div class="stat-cell">
            <span>累计工单</span>
            <b class="cc-num">{{ vehicleData.totalOrderCount }}<small>单</small></b>
          </div>
          <div class="stat-cell">
            <span>累计幅数</span>
            <b class="cc-num">{{ Number(vehicleData.totalPaintCount).toFixed(1) }}<small>幅</small></b>
          </div>
          <div class="stat-cell">
            <span>最近进店</span>
            <b class="stat-text">{{ vehicleData.lastOrderAt ? vehicleData.lastOrderAt.slice(0, 10) : '-' }}</b>
          </div>
          <div class="stat-cell">
            <span>最近门店</span>
            <b class="stat-text">{{ vehicleData.lastShopName || '-' }}</b>
          </div>
        </div>
      </section>
    </div>

    <!-- 底部操作栏 -->
    <AppActionBar v-if="!loading && (canSave || (mode === 'edit' && allowDelete))" :show-total="false">
      <button
        v-if="mode === 'edit' && allowDelete"
        type="button"
        class="cc-btn danger-text delete-btn"
        :disabled="deleting || saving"
        @click="handleDelete"
      >
        {{ deleting ? '删除中…' : '删除车辆' }}
      </button>
      <button
        v-if="canSave"
        type="button"
        class="cc-btn grow"
        :disabled="saving || deleting"
        @click="handleSave"
      >
        {{ saving ? '保存中…' : '保存' }}
      </button>
    </AppActionBar>
  </div>
</template>

<route lang="json5">
{
  name: 'VehicleEdit',
  meta: {
    hideNavBar: true
  }
}
</route>

<style lang="less" scoped>
.vehicle-edit-page {
  min-height: 100vh;
  background: var(--color-bg);
  padding-bottom: calc(84px + env(safe-area-inset-bottom));
}

.nav-history-btn {
  width: 44px;
  height: 44px;
  color: var(--text-primary);
}

.form-wrap {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 8px 14px 16px;
}

.form-group {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px;
}

.group-title {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  color: var(--text-primary);
  line-height: 1.3;
}

.ef {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.ef-row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.ef-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
}

.ef-input {
  width: 100%;
  height: 48px;
  padding: 0 12px;
  border: 1px solid var(--color-border);
  border-radius: 12px;
  background: var(--color-surface);
  font-family: inherit;
  font-size: 14px;
  font-weight: 500;
  color: var(--text-primary);
  outline: 0;

  &:focus {
    border-color: var(--signal-action);
    box-shadow: 0 0 0 3px var(--signal-action-bg);
  }

  &::placeholder {
    color: var(--text-tertiary);
    font-weight: 400;
  }
}

.ef-textarea {
  width: 100%;
  min-height: 84px;
  padding: 10px 12px;
  border: 1px solid var(--color-border);
  border-radius: 12px;
  background: var(--color-surface);
  font-family: inherit;
  font-size: 14px;
  line-height: 1.5;
  color: var(--text-primary);
  outline: 0;
  resize: none;

  &:focus {
    border-color: var(--signal-action);
    box-shadow: 0 0 0 3px var(--signal-action-bg);
  }

  &::placeholder {
    color: var(--text-tertiary);
  }
}

.ef-err {
  margin: 0;
  font-size: 12px;
  line-height: 1.45;
  color: var(--signal-danger-text);
}

.conflict-tip {
  background: var(--signal-pending-bg);
  color: var(--signal-pending-text);

  .cc-info-ico {
    color: var(--signal-pending);
  }
}

.stat-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.stat-cell {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 12px;
  border-radius: 12px;
  background: var(--neutral-100);

  span {
    font-size: 12px;
    color: var(--text-secondary);
  }

  b {
    font-weight: 700;
    color: var(--text-primary);
  }

  .cc-num {
    font-family: var(--font-number);
    font-size: 20px;
    line-height: 1.1;
    font-variant-numeric: tabular-nums;

    small {
      margin-left: 2px;
      font-family: var(--font-sans);
      font-size: 11px;
      font-weight: 500;
      color: var(--text-secondary);
    }
  }

  .stat-text {
    font-size: 13px;
    font-weight: 600;
    line-height: 1.45;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}

.delete-btn {
  flex: none;
  padding: 0 14px;
}
</style>
