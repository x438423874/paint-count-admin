# 设计令牌与设计规范（Design Tokens）

> 目的：统一 `paint-count-admin` 两个前端（后台 `frontend` 与移动端 `mobile-h5`）的视觉语言，让「改品牌色只改一处」成为约定。

## 1. 品牌主色（唯一真相源）

统一主色：**`#155EEF`**（清漆 CLEARCOAT 信号蓝，白字对比度 5.4:1，满足 WCAG AA）。

| 端 | 文件 | 字段 | 机制 |
|---|---|---|---|
| 后台 `frontend` | `src/theme/settings.ts` | `themeColor: '#155EEF'` | Naive UI `themeOverrides` 由 `store/modules/theme/shared.ts` 的 `getNaiveTheme` 程序化派生其余色（含 `info` 跟随主色） |
| 移动端 `mobile-h5` | `src/styles/var.less` | `--signal-action: #155eef`（`--color-primary` 别名指向它） | CSS 变量，覆盖 vant 主题 |

> 注：H5 端与 Web 后台（清漆 · 工位台改版后）已统一使用「清漆」令牌，主色均为 `#155EEF`（见 `docs/H5-UI-清漆设计方案.md` 与 `docs/Web-UI-清漆工位台设计方案.md` 第 3 章）。

**约定（必读）**
- ❌ 禁止在业务代码里硬编码品牌色（如 `#1677ff` / `#646cff` / `#4096ff` 等历史值）。
- ✅ 后台一律走 `themeColor` 派生；H5 一律使用 `var(--color-primary)`（渐变中用 `color-mix(in srgb, var(--color-primary) 60%, #fff)` 取主色淡变）。
- 🔁 **要换品牌色，只改上面两处**，两端自动同步。

## 2. 完整令牌表

### 后台 `frontend`（Naive UI + SA Admin 主题）
| 令牌 | 值 |
|---|---|
| 主色 primary | `#155EEF`（由 `themeColor` 派生 50–950 色阶，可用 `rgb(var(--primary-color))` / `var(--primary-50-color)` 等） |
| success / warning / error / info | `#0E9F6E` / `#EA580C` / `#DC2626` / `#155EEF`（`isInfoFollowPrimary=true`，info 与主操作蓝合一） |
| 圆角 radius | `common.borderRadius: 9px`；`Card: 14px`、`Button: 9px`、`Tag: 6px`（`getNaiveTheme` 统一注入） |
| 布局底色 layout | `rgb(242, 245, 249)`（`#F2F5F9`，类 `bg-layout`） |
| 清漆令牌 `--w-*` | `--w-blue/-d/-50`、`--w-orange/-t/-50`、`--w-green/-t/-50`、`--w-red/-t/-50`、`--w-ink..ink4`、`--w-bg/surf/line/line2`、`--w-tag-bg/ink`（`styles/css/global.css`） |
| 桌面密度 | 侧栏 216 / 收起 64、顶栏 56、多标签 38、控件 34、行内按钮 30/28、表格行高 56 |
| 暗色模式 | 支持（入口在头像菜单；底色 `#0B1526` / 卡片 `#111C2E` / 描边 `#1E2C42` / 主文字 `#E6EDF7` / 辅助 `#93A3B8`） |

### 移动端 `mobile-h5`（vant + CSS 变量，清漆令牌）
| 令牌 | 值 |
|---|---|
| 信号主色 `--signal-action` / `-press` / `-bg` | `#155EEF` / `#0F4AD0` / `#EBF2FF` |
| 待处理 `--signal-pending` / `-text` / `-bg` | `#EA580C` / `#C2410C` / `#FFF4EA` |
| 完成 `--signal-done` / `-text` / `-bg` | `#0E9F6E` / `#0A7A54` / `#E7F7F0` |
| 异常 `--signal-danger` / `-text` / `-bg` | `#DC2626` / `#B42318` / `#FDEDED` |
| 纸面 `--color-bg` / `--color-surface` / `--color-border` / `--color-border-strong` | `#F2F5F9` / `#FFFFFF` / `#E4EAF2` / `#CBD5E1` |
| 文字 `--text-primary` / `-regular` / `-secondary` / `-tertiary` | `#0B1526` / `#334155` / `#5B6B82` / `#8A98AD`（tertiary 不承载信息） |
| 中性标签 `--tag-neutral-bg` / `--tag-neutral-text` | `#EEF2F7` / `#475569`（与 Web 标记同值） |
| 圆角 `--radius-sm/md/lg/xl` | `10 / 14 / 20 / 24 px` |
| 间距 `--space-xs/sm/md/lg` | `4 / 8 / 12 / 16 px` |
| 阴影 `--shadow-card` / `--shadow-bar` | `0 6px 16px rgba(11,21,38,.08)` / `0 -2px 10px rgba(11,21,38,.06)` |
| 兼容别名 `--color-primary/info/success/warning/error` 与 `-bg` | 全部指向上述信号色 |
| 暗色模式 | **不支持**（H5 本期只做浅色，已清理 5 处暗色接线，固定 `van-config-provider theme="light"`） |

## 3. 空状态规范（Empty State）

- **后台**：使用共享组件 `src/components/common/EmptyState.vue`。
  - 基础：`<EmptyState description="暂无数据" />`
  - 带操作：`<EmptyState description="暂无工单数据"><template #action><NButton ...>点击新建</NButton></template></EmptyState>`
  - 所有 `NDataTable` 列表页都应提供统一的空状态（避免裸「暂无数据」纯文本）。
- **移动端**：使用 `van-empty`，描述文案统一为「暂无xxx数据」，与列表数据为空时的条件渲染一致。

## 4. 其他约定
- 表格行 hover 使用主题感知写法：`color-mix(in srgb, rgb(var(--primary-color)) 8%, transparent)`，禁止硬编码 `rgba(100,100,100,.1)`（暗色下会发灰）。
- 设计令牌优先于一次性色值；新增颜色先评估是否应进入令牌表。

## 5. 图表色板（ECharts）

所有 ECharts 图表统一从主题令牌取色，避免硬编码散色。封装在 `frontend/src/utils/chart.ts`：

- `getChartPalette()` —— 返回 `{ primary, success, warning, error, info, series[], axis, splitLine, border, text }`。
  - `series`：多系列分类色板 = 钴蓝主色 + 四信号色（success/warning/error/info）+ 钴蓝单色阶（`#93B4FF` / `#C9DBFF`），**已删除装饰色**（青蓝 / 紫 / 玫红）。
  - `axis / splitLine / border / text`：随暗色模式自适应的坐标/描边/文字色（`#5B6B82` / `#E4EAF2` / `#FFFFFF` / `#0B1526`；暗色 `#93A3B8` / `#1E2C42` / `#111C2E` / `#E6EDF7`）。
- `primaryGradient(topAlpha, bottomAlpha)` —— 用主色生成纵向渐变（areaStyle / 柱状渐变）。

接入范围（改主色即自动同步，无需改图表代码）：
- 工作台：`views/home/index.vue`（结算进度分段条 / 门店对比 / 每日幅数柱状）。
- 统计页：`views/paint/statistics/index.vue`（每日幅数趋势 / 状态构成分段条）。

**约定**：新增图表一律走 `getChartPalette()`，禁止在 option 里硬编码颜色。

## 6. 品牌视觉令牌（圆角 / 阴影 / 间距）

后台 `frontend` 通过 `src/styles/css/global.css` 暴露一组与 H5 `var.less` 对齐的全局令牌（单一真相源见上文第 1 节）：

| 令牌 | 值 | 说明 |
|---|---|---|
| `--brand-radius` | `8px` | 历史兼容；Web 清漆圆角阶梯为 面板 14 / 弹窗抽屉 16 / 输入按钮 9–10 / 标签胶囊 999（H5 为 `--radius-sm/md/lg/xl` = 10/14/20/24px） |
| `--brand-shadow-1/2/3` | `0 2px 8px / 0 4px 16px / 0 8px 24px rgba(0,0,0,.08/.12/.16)` | 三级悬浮阴影（暗色下自动加深至 `.36/.48/.56`） |
| `--brand-spacing-mini/small/middle/large` | `4 / 8 / 16 / 24 px` | 与 H5 `--space-*` 对齐的间距阶梯 |

**约定**：自定义（非 Naive 组件）的卡片 / 容器需要阴影或统一间距时，使用 `--brand-shadow-*` / `--brand-spacing-*`；圆角统一 `8px`。示例中首页看板卡片已接入 `--brand-shadow-1/2`。

## 7. 全局色令牌（语义色 / 中性灰阶）

后台 `frontend` 在 `src/styles/css/global.css` 暴露语义色与中性灰阶 CSS 变量，作为所有业务组件的取色来源（替代散落的 `#18a058` / `#d03050` / `#f0f0f0` 等硬编码）。明暗两套值，切换 `darkMode` 自动生效。

### 语义色（源：`theme/settings.ts` 的 `otherColor` / `themeColor`）
| 令牌 | 浅色 | 暗色 | 用途 |
|---|---|---|---|
| `--color-primary` | `#155eef` | 同 | 主色（=主题主色），按压 `--color-primary-hover: #0F4AD0` |
| `--color-info` | `#155eef` | 同 | 信息蓝（与主操作蓝合一） |
| `--color-success` | `#0e9f6e` | 同 | 完成绿 |
| `--color-warning` | `#ea580c` | 同 | 待处理橙 |
| `--color-error` | `#dc2626` | 同 | 异常红 |
| `--color-success-bg` / `-bg-strong` | `#e7f7f0` / `#d3f0e4` | `rgba(14,159,110,.16)` / `.24` | 成功浅底 / 渐变深绿底 |
| `--color-success-border` | `#b5e3d0` | `rgba(14,159,110,.4)` | 成功边框绿 |
| `--color-success-deep` | `#0a7a54` | `#3ddba8` | 深绿文字 |
| `--color-warning-bg` | `#fff4ea` | `rgba(234,88,12,.18)` | 警告浅底 |
| `--color-error-bg` | `#fdeded` | `rgba(220,38,38,.18)` | 错误浅底 |
| `--color-info-bg` | `#ebf2ff` | `rgba(21,94,239,.2)` | 信息浅底 |
| `--text-strong` | `#333333` | `#e6e6e6` | 标题/强调文字（替代散落 `#333`） |
| `--text-invert` | `#1f1f1f` | 同 | 浅底容器上的反色文字 |

### 中性灰阶（背景 / 边框 / 次要文字）
| 令牌 | 浅色 | 暗色 |
|---|---|---|
| `--neutral-50` | `#fafafa` | `#1f1f23` |
| `--neutral-100` | `#f5f5f5` | `#26262b` |
| `--neutral-150` | `#f0f0f0` | `#2e2e34` |
| `--neutral-200` | `#e8e8e8` | `#38383f` |
| `--neutral-220` | `#e5e7eb` | `#303038` |
| `--neutral-300` | `#e0e0e0` | `#45454d` |
| `--neutral-350` | `#cdcde6` | `#3a3a42` |
| `--neutral-400` | `#c2c2c2` | `#5a5a64` |

**接入清单（M5 已切换）**
- 布局/通用：`global-search`（search-result / search-modal / search-footer）、`user-shop-bind-drawer`、`dark-mode-container`、首页 `NProgress` 轨道色。
- 统计/对账：`work-order_reconcile`（差值语义色 + 5 类状态浅底）。
- 工单业务：`work-order-operate-drawer`（含 canvas 选区绿框走 `themeStore.themeColors.success`）、`ocr-correct-modal`、`batch-ocr-modal`、`work-order-detail-modal`、`work-order/index.vue`。

**约定**
- ❌ 禁止在业务组件里硬编码 `#18a058` / `#d03050` / `#f0f0f0` 等散色（它们与本主题语义色不一致，属历史错误值）。
- ✅ 状态色用 `--color-*`；浅底用 `--color-*-bg`；灰底/边框用 `--neutral-*`。
- canvas 取色走 `themeStore.themeColors.*`（非 CSS 变量）。

## 8. H5 令牌对齐（mobile-h5）

H5 端 `mobile-h5/src/styles/var.less` 自「清漆 CLEARCOAT」改版起采用「四种信号色 + 一套纸面」令牌体系，完整取值见 `docs/H5-UI-清漆设计方案.md` 3.1 / 3.5 节与上文第 2 节 H5 表。

### 令牌组成
- 信号色：`--signal-action/pending/done/danger` 及 `-text` / `-bg` 派生（深色文字专用于浅底，如 `#C2410C` on `#FFF4EA` = 4.8:1）。
- 兼容别名：`--color-primary/info/success/warning/error` 与 `-bg` 全部指向信号色，历史页面无需一次性改完。
- 纸面：`--color-bg`(#F2F5F9) / `--color-surface`(#fff) / `--color-border`(#E4EAF2) / `--color-border-strong`(#CBD5E1) / `--neutral-100`(#F1F4F9)。
- 文字：`--text-primary`(#0B1526) / `--text-regular`(#334155) / `--text-secondary`(#5B6B82) / `--text-tertiary`(#8A98AD) / `--text-invert`(#fff)。
- 圆角：`--radius-sm/md/lg/xl` = 10/14/20/24；阴影：`--shadow-card` / `--shadow-bar`；间距：`--space-xs/sm/md/lg`。
- 字体：`--font-sans`（中文系统字体栈）、`--font-number`（DIN，用于幅数 / 单号 / 车牌）。
- Vant 4 主题变量：`--van-primary-color` 等全部指向上述令牌，避免 Vant 组件出现第二套颜色。

### 接入清单
- 全部页面统一使用新令牌（P0 令牌阶段已完成基础替换，P1/P2 逐页细化）。
- 状态色统一由 `constants/order-status.ts` 的 `orderStatusTone()` 派生，不再维护十六进制色表。
- 暗色模式已整体移除（`index.html` 内联脚本、`App.vue`、`app.less`、`var.less`、`composables/dark.ts` 五处一起清理）。

### 约定与保留项
- ❌ 禁止硬编码品牌色 / 状态色 / 散落 `#fff`；页面取色一律走令牌。
- ❌ 禁止恢复 `html.dark` 半套暗色；如后续要做暗色需作为独立需求重新设计。
- ✅ 0 渐变、0 毛玻璃；图标线性 `currentColor`。
- ✅ 状态永远三重编码：颜色 + 文字 + 位置（左侧 4px 状态条 / 胶囊 / 页签）。
