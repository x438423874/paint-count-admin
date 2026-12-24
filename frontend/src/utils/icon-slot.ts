import { type VNodeChild, h } from 'vue';
import SvgIcon from '@/components/custom/svg-icon.vue';

/** 生成 NButton 的 #icon 插槽，统一表格行内按钮图标尺寸。 */
export function buttonIcon(icon: string, className = 'text-15px'): () => VNodeChild {
  return () => h(SvgIcon, { icon, class: className });
}
