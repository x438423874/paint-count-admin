import { createApp } from 'vue'
import { createHead } from '@unhead/vue/client'
import App from '@/App.vue'
import router from '@/router'
import pinia from '@/stores'
import 'virtual:uno.css'
import '@/styles/app.less'
import '@/styles/var.less'
import '@/styles/ui.less'
import { i18n } from '@/utils/i18n'
import request from '@/utils/request'
import { installUploadImageRecovery } from '@/utils/image-recovery'

// Vant 桌面端适配
import '@vant/touch-emulator'

/* --------------------------------
Vant 中有个别组件是以函数的形式提供的，
包括 Toast，Dialog，Notify 和 ImagePreview 组件。
在使用函数组件时，unplugin-vue-components
无法自动引入对应的样式，因此需要手动引入样式。
------------------------------------- */
import 'vant/es/toast/style'
import 'vant/es/dialog/style'
import 'vant/es/notify/style'
import 'vant/es/image-preview/style'

const app = createApp(App)
const head = createHead()

app.use(head)
app.use(router)
app.use(pinia)
app.use(i18n)

// 签名图片 30 分钟过期后自动续签（覆盖缩略图与 Vant ImagePreview 大图；50ms 内多图合并批量续签）
installUploadImageRecovery(
  async (path) => {
    try {
      const res = await request.post<{ url?: string }>('/paint/uploads/resign', { path })
      return res?.url || null
    }
    catch {
      return null
    }
  },
  async (paths) => {
    try {
      const res = await request.post<{ results?: Array<{ path: string, url?: string }> }>('/paint/uploads/resign', { paths })
      const map: Record<string, string | null> = {}
      for (const item of res?.results || []) {
        map[item.path] = item.url || null
      }
      return map
    }
    catch {
      return {}
    }
  },
)

app.mount('#app')
