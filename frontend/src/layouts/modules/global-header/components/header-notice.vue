<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { fetchPendingImageStatusCounts, fetchWorkOrderPage } from '@/service/api';
import { useAuthStore } from '@/store/modules/auth';

defineOptions({
  name: 'HeaderNotice'
});

const router = useRouter();
const authStore = useAuthStore();

const pendingCount = ref(0);
const abnormalCount = ref(0);
const imageCount = ref(0);

const total = computed(() => pendingCount.value + abnormalCount.value + imageCount.value);

const options = computed(() => [
  {
    key: 'pending',
    label: `待审核工单 · ${pendingCount.value} 单`,
    disabled: pendingCount.value === 0
  },
  {
    key: 'abnormal',
    label: `异常工单 · ${abnormalCount.value} 单`,
    disabled: abnormalCount.value === 0
  },
  {
    key: 'image',
    label: `图片池待处理 · ${imageCount.value} 张`,
    disabled: imageCount.value === 0
  }
]);

async function loadCounts() {
  if (!authStore.isLogin) return;

  try {
    const [pending, abnormal, images] = await Promise.all([
      fetchWorkOrderPage({ current: 1, size: 1, status: 'PENDING' }),
      fetchWorkOrderPage({ current: 1, size: 1, status: 'ABNORMAL' }),
      fetchPendingImageStatusCounts()
    ]);
    pendingCount.value = Number((pending as any)?.data?.total ?? 0);
    abnormalCount.value = Number((abnormal as any)?.data?.total ?? 0);
    const counts: any = (images as any)?.data ?? {};
    imageCount.value = Number(counts.NEEDS_REVIEW || 0) + Number(counts.PENDING || 0);
  } catch {
    // 提醒数字为增强信息，接口异常时静默，不阻塞页面
  }
}

function handleSelect(key: string) {
  if (key === 'pending') {
    router.push({ path: '/paint/work-order', query: { status: 'PENDING' } });
  } else if (key === 'abnormal') {
    router.push({ path: '/paint/work-order', query: { status: 'ABNORMAL' } });
  } else if (key === 'image') {
    router.push({ path: '/paint/pending-image', query: { status: 'NEEDS_REVIEW' } });
  }
}

onMounted(loadCounts);
</script>

<template>
  <NDropdown
    placement="bottom-end"
    trigger="click"
    :options="options"
    class="cc-dropdown"
    @select="handleSelect"
  >
    <button class="notice-btn" type="button" aria-label="待办提醒" title="待办提醒">
      <SvgIcon icon="mdi:bell-outline" class="text-18px" />
      <span v-if="total > 0" class="notice-badge">{{ total > 99 ? '99+' : total }}</span>
    </button>
  </NDropdown>
</template>

<style scoped>
.notice-btn {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  margin-right: 2px;
  border: none;
  border-radius: 9px;
  background: transparent;
  color: var(--w-ink3);
  cursor: pointer;
  transition: background-color 0.14s ease-out;
}

.notice-btn:hover {
  background: var(--w-line);
  color: var(--w-ink);
}

.notice-btn:focus-visible {
  outline: none;
  box-shadow: 0 0 0 3px rgba(21, 94, 239, 0.12);
}

.notice-badge {
  position: absolute;
  top: 2px;
  right: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 15px;
  height: 15px;
  padding: 0 3px;
  border-radius: 999px;
  background: var(--w-red);
  color: var(--w-on-blue);
  font-size: 10px;
  font-weight: 700;
  line-height: 1;
  font-variant-numeric: tabular-nums;
}
</style>
