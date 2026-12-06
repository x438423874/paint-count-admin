import { request } from '../../request';

// ==================== OCR 部位映射管理（门店专属称呼 / 学习条目） ====================

export interface OcrAliasItem {
  id: string;
  shopId: string;
  shopName: string;
  rawText: string;
  categoryId: string;
  categoryName: string;
  hitCount: number;
  confirmCount: number;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface OcrAliasPageResult {
  records: OcrAliasItem[];
  total: number;
  current: number;
  size: number;
}

export function fetchOcrAliasPage(params: { shopId?: string; keyword?: string; current?: number; size?: number }) {
  return request<OcrAliasPageResult>({
    url: '/paint/ocr-alias/page',
    method: 'get',
    params
  });
}

export function upsertOcrAlias(data: { shopId: string; rawText: string; categoryId: string }) {
  return request<OcrAliasItem>({
    url: '/paint/ocr-alias',
    method: 'post',
    data
  });
}

export function updateOcrAlias(id: string, data: { rawText?: string; categoryId?: string }) {
  return request<OcrAliasItem>({
    url: `/paint/ocr-alias/${id}`,
    method: 'put',
    data
  });
}

export function deleteOcrAlias(id: string) {
  return request<null>({
    url: `/paint/ocr-alias/${id}`,
    method: 'delete'
  });
}
