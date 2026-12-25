import { createApp } from 'vue';
import './plugins/assets';
import { setupAppVersionNotification, setupDayjs, setupIconifyOffline, setupLoading, setupNProgress } from './plugins';
import { setupStore } from './store';
import { setupRouter } from './router';
import { setupI18n } from './locales';
import App from './App.vue';
import { installUploadImageRecovery } from './utils/upload-image-recovery';
import { request } from './service/request';

async function setupApp() {
  setupLoading();

  setupNProgress();

  setupIconifyOffline();

  setupDayjs();

  // 签名图片 30 分钟过期后自动换取新签名 URL 并替换 <img> src（50ms 内多图合并批量续签）
  installUploadImageRecovery(
    async path => {
      try {
        const { data } = await request<{ url: string }>({
          url: '/paint/uploads/resign',
          method: 'post',
          data: { path }
        });
        return data?.url || null;
      } catch {
        return null;
      }
    },
    async paths => {
      try {
        const { data } = await request<{ results?: Array<{ path: string; url?: string }> }>({
          url: '/paint/uploads/resign',
          method: 'post',
          data: { paths }
        });
        const map: Record<string, string | null> = {};
        for (const item of data?.results || []) {
          map[item.path] = item.url || null;
        }
        return map;
      } catch {
        return {};
      }
    }
  );

  const app = createApp(App);

  setupStore(app);

  await setupRouter(app);

  setupI18n(app);

  setupAppVersionNotification();

  app.mount('#app');
}

setupApp();
