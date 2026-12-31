import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import process from 'node:process'
import { unheadVueComposablesImports } from '@unhead/vue'
import legacy from '@vitejs/plugin-legacy'
import vue from '@vitejs/plugin-vue'
import UnoCSS from 'unocss/vite'
import AutoImport from 'unplugin-auto-import/vite'
import { VantResolver } from '@vant/auto-import-resolver'
import Components from 'unplugin-vue-components/vite'
import { VueRouterAutoImports } from 'vue-router/unplugin'
import VueRouter from 'vue-router/vite'
import { VitePWA } from 'vite-plugin-pwa'
import Sitemap from 'vite-plugin-sitemap'
import VueDevTools from 'vite-plugin-vue-devtools'
import VueI18nPlugin from '@intlify/unplugin-vue-i18n/vite'
import { loadEnv } from 'vite'
import { createViteVConsole } from './vconsole'

const VUE_COMPONENT_INCLUDE = [/\.vue$/, /\.vue\?vue/]
const AUTO_IMPORT_INCLUDE = [
  /\.[tj]sx?$/,
  /\.vue$/,
  /\.vue\?vue/,
]

export function createVitePlugins(mode: string) {
  const env = loadEnv(mode, process.cwd())

  return [
    VueRouter({
      extensions: ['.vue'],
      routesFolder: 'src/pages',
      dts: 'src/types/route-map.d.ts',
    }),

    vue(),

    // https://github.com/jbaubree/vite-plugin-sitemap
    Sitemap({
      outDir: env.VITE_APP_OUT_DIR || 'dist',
    }),

    // https://github.com/antfu/unplugin-vue-components
    Components({
      extensions: ['vue'],
      resolvers: [VantResolver()],
      include: VUE_COMPONENT_INCLUDE,
      dts: 'src/types/components.d.ts',
    }),

    // https://github.com/antfu/unplugin-auto-import
    AutoImport({
      include: AUTO_IMPORT_INCLUDE,
      imports: [
        'vue',
        '@vueuse/core',
        VueRouterAutoImports,
        {
          'vue-router/auto': ['useLink'],
          vant: [
            'showNotify',
            'showDialog',
            'showConfirmDialog',
            'showLoadingToast',
            'closeToast',
            'showImagePreview',
            'showSuccessToast',
            'showFailToast',
          ],
        },
        unheadVueComposablesImports,
      ],
      dts: 'src/types/auto-imports.d.ts',
      dirs: [
        'src/composables',
      ],
      resolvers: [VantResolver()],
    }),

    // https://github.com/intlify/bundle-tools/tree/main/packages/unplugin-vue-i18n
    VueI18nPlugin({
      // locale messages resource pre-compile option
      include: resolve(dirname(fileURLToPath(import.meta.url)), '../../src/locales/**'),
    }),

    legacy({
      targets: ['defaults', 'not IE 11'],
    }),

    // https://github.com/antfu/unocss
    // see uno.config.ts for config
    UnoCSS(),

    // https://github.com/vadxq/vite-plugin-vconsole
    createViteVConsole(mode),

    // https://github.com/vuejs/devtools-next
    // 默认隐藏调试悬浮标；需要时在 .env 里设 VITE_ENABLE_DEVTOOLS=true
    ...(env.VITE_ENABLE_DEVTOOLS === 'true' ? [VueDevTools()] : []),

    // https://github.com/antfu/vite-plugin-pwa
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg', 'safari-pinned-tab.svg'],
      manifest: {
        name: '漆账本',
        short_name: '漆账本',
        description: '漆账本 PAINTLEDGER - 移动端工作台',
        lang: 'zh-CN',
        theme_color: '#ffffff',
        background_color: '#ffffff',
        // 图标必须用相对路径：manifest 在 /paint/h5/ 下，写 /pwa-*.png 会指向站点根目录导致 404
        // （安卓/鸿蒙 Chrome 安装 PWA 时会因图标加载失败不弹安装提示或显示空白图标）
        icons: [
          {
            src: 'pwa-192x192.png',
            sizes: '192x192',
            type: 'image/png',
          },
          {
            src: 'pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
          },
          {
            src: 'pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any maskable',
          },
        ],
      },
      workbox: {
        // 首访只预缓存应用壳与入口资源，其余页面分包按需走运行时缓存。
        // 同时排除现代浏览器不会加载的 legacy 产物，避免首访后台抢带宽拖慢接口请求。
        globPatterns: [
          'index.html',
          'manifest.webmanifest',
          'favicon.svg',
          'safari-pinned-tab.svg',
          'pwa-*.png',
          'assets/index-*.js',
          'assets/vue-router-*.js',
          'assets/permission-*.js',
          'assets/style-*.css',
        ],
        globIgnores: ['**/*-legacy-*'],
        runtimeCaching: [
          {
            urlPattern: /\/assets\/.*\.(?:js|css|woff2?|png|jpe?g|svg)$/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'paint-h5-assets',
              expiration: { maxEntries: 120, maxAgeSeconds: 30 * 24 * 60 * 60 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
        ],
      },
    }),
  ]
}
