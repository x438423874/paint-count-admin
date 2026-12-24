import { onBeforeUnmount, onMounted, ref } from 'vue'
import { onBeforeRouteLeave, useRouter } from 'vue-router'
import { showConfirmDialog, showNotify } from 'vant'

export interface LeaveGuardOptions {
  /** 当前是否存在未保存修改 */
  isDirty: () => boolean
  /** 是否正在保存 / 上传（进行中禁止静默离开） */
  isBusy?: () => boolean
  /** 确认弹窗标题 */
  title?: string
  /** 确认弹窗说明 */
  message?: string
  /** 进行中提示文案 */
  busyMessage?: string
}

/**
 * 未保存修改拦截（V2 P0-3）
 * - 脏检查由调用方提供（字段签名 + 图片队列签名）
 * - 返回 / 取消 / 路由离开统一走本入口，避免按钮弹一次、路由守卫再弹一次
 * - 使用 onBeforeRouteLeave 处理路由内跳转：异步确认期间先取消本次导航，
 *   确认放弃后置 allowLeave 再 replace 到目标位置
 * - 浏览器刷新 / 关闭用 beforeunload，仅在 dirty 或上传中启用
 */
export function useLeaveGuard(options: LeaveGuardOptions) {
  const router = useRouter()
  const allowLeave = ref(false)

  const busyMessage = options.busyMessage || '正在保存或上传，请稍候完成后再离开'

  function busy() {
    return !!options.isBusy?.()
  }

  async function askDiscard(): Promise<boolean> {
    try {
      await showConfirmDialog({
        title: options.title || '放弃未保存的修改？',
        message: options.message || '当前修改尚未保存，离开后将丢失。',
        confirmButtonText: '放弃修改',
        cancelButtonText: '继续编辑',
      })
      return true
    }
    catch {
      return false
    }
  }

  /** 仅确认是否放弃（用于取消编辑等不离开路由的场景） */
  async function confirmDiscard(): Promise<boolean> {
    if (busy()) {
      showNotify({ type: 'warning', message: busyMessage })
      return false
    }
    if (!options.isDirty())
      return true
    return askDiscard()
  }

  /** 统一离开入口：按钮返回 / 取消编辑并离开 */
  async function requestLeave(action: () => void) {
    if (busy()) {
      showNotify({ type: 'warning', message: busyMessage })
      return
    }
    if (!options.isDirty()) {
      action()
      return
    }
    if (await askDiscard()) {
      allowLeave.value = true
      action()
    }
  }

  /** 保存成功后解除拦截 */
  function bypass() {
    allowLeave.value = true
  }

  onBeforeRouteLeave(async (to) => {
    if (allowLeave.value) {
      allowLeave.value = false
      return true
    }
    if (busy()) {
      showNotify({ type: 'warning', message: busyMessage })
      return false
    }
    if (!options.isDirty())
      return true
    if (!(await askDiscard()))
      return false
    allowLeave.value = true
    router.replace(to.fullPath)
    return false
  })

  function onBeforeUnload(e: BeforeUnloadEvent) {
    if (busy() || options.isDirty()) {
      e.preventDefault()
      e.returnValue = ''
    }
  }

  onMounted(() => window.addEventListener('beforeunload', onBeforeUnload))
  onBeforeUnmount(() => window.removeEventListener('beforeunload', onBeforeUnload))

  return { confirmDiscard, requestLeave, bypass, allowLeave }
}
