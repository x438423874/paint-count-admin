import { addColorAlpha, getPaletteColorByNumber } from '@sa/color';
import { useThemeStore } from '@/store/modules/theme';

export interface ChartPalette {
  /** 品牌主色 */
  primary: string;
  success: string;
  warning: string;
  error: string;
  info: string;
  /** 多系列分类色板：品牌主色打头，四信号色次之，末尾为钴蓝单色阶（清漆规范，无装饰色） */
  series: string[];
  /** 坐标轴文字/轴线 */
  axis: string;
  /** 网格分割线 */
  splitLine: string;
  /** 饼图扇区描边 */
  border: string;
  /** 通用文字 */
  text: string;
}

/**
 * 读取品牌设计令牌，生成 ECharts 统一色板。
 *
 * 所有颜色均来源于主题令牌（settings.ts 的 themeColor / otherColor）， 因此「改色只改一处」：调整主色后，所有图表会自动同步。 该函数在图表工厂函数内调用，随暗色模式切换重新求值。
 */
export function getChartPalette(): ChartPalette {
  const themeStore = useThemeStore();
  const { primary, info, success, warning, error } = themeStore.themeColors;
  const dark = themeStore.darkMode;

  const series = [
    primary,
    success,
    warning,
    error,
    info,
    getPaletteColorByNumber(primary, 300),
    getPaletteColorByNumber(primary, 200)
  ];

  return {
    primary,
    success,
    warning,
    error,
    info,
    series,
    axis: dark ? '#93A3B8' : '#5B6B82',
    splitLine: dark ? '#1E2C42' : '#E4EAF2',
    border: dark ? '#111C2E' : '#FFFFFF',
    text: dark ? '#E6EDF7' : '#0B1526'
  };
}

/**
 * 用品牌主色生成纵向渐变（areaStyle / 柱状渐变）
 *
 * @param topAlpha 顶部透明度
 * @param bottomAlpha 底部透明度
 */
export interface LinearGradientOption {
  type: 'linear';
  x: number;
  y: number;
  x2: number;
  y2: number;
  colorStops: { offset: number; color: string }[];
}

export function primaryGradient(topAlpha = 0.4, bottomAlpha = 0.05): LinearGradientOption {
  const { primary } = getChartPalette();

  return {
    type: 'linear' as const,
    x: 0,
    y: 0,
    x2: 0,
    y2: 1,
    colorStops: [
      { offset: 0, color: addColorAlpha(primary, topAlpha) },
      { offset: 1, color: addColorAlpha(primary, bottomAlpha) }
    ]
  };
}
