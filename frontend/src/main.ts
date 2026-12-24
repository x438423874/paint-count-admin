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

  // 签名图片 30 分钟过期后自动换取新签名 URL 并替换 <img> src，防止页面长开预览裂图
  installUploadImageRecovery(async path => {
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
  });

  const app = createApp(App);

  setupStore(app);

  await setupRouter(app);

  setupI18n(app);

  setupAppVersionNotification();

  app.mount('#app');
}

setupApp();
