import { request } from '../../request';

// ==================== 门店字段映射配置（车型/品牌来源） ====================

export interface OcrFieldConfig {
  shopId: string;
  shopName: string;
  carModelSource: string;
  brandSource: string;
  fixedBrand: string;
}

export function fetchFieldConfig(shopId: string) {
  return request<OcrFieldConfig>({
    url: '/paint/ocr-alias/field-config',
    method: 'get',
    params: { shopId }
  });
}

export function saveFieldConfig(data: {
  shopId: string;
  carModelSource?: string;
  brandSource?: string;
  fixedBrand?: string;
}) {
  return request<OcrFieldConfig>({
    url: '/paint/ocr-alias/field-config',
    method: 'put',
    data
  });
}

// ==================== 工单样式规则 ====================

export interface OcrStyleRule {
  id: string;
  shopId: string;
  shopName?: string;
  titleKeyword: string;
  orderNoPrefix: string;
  carModelSource: string;
  brandSource: string;
  fixedBrand: string;
  remark: string;
  enabled: boolean;
  hitCount: number;
  updatedAt: string;
}

export function fetchStyleRules(shopId?: string) {
  return request<OcrStyleRule[]>({
    url: '/paint/ocr-alias/style-rules',
    method: 'get',
    params: { shopId }
  });
}

export function upsertStyleRule(data: {
  shopId: string;
  titleKeyword: string;
  orderNoPrefix?: string;
  carModelSource?: string;
  brandSource?: string;
  fixedBrand?: string;
  remark?: string;
}) {
  return request<OcrStyleRule>({
    url: '/paint/ocr-alias/style-rules',
    method: 'post',
    data
  });
}

export function updateStyleRule(
  id: string,
  data: {
    titleKeyword?: string;
    orderNoPrefix?: string;
    carModelSource?: string;
    brandSource?: string;
    fixedBrand?: string;
    remark?: string;
    enabled?: boolean;
  }
) {
  return request<OcrStyleRule>({
    url: `/paint/ocr-alias/style-rules/${id}`,
    method: 'put',
    data
  });
}

export function deleteStyleRule(id: string) {
  return request<null>({
    url: `/paint/ocr-alias/style-rules/${id}`,
    method: 'delete'
  });
}
