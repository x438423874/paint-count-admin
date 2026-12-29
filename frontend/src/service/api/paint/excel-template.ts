import { request } from '../../request';
import type { PaintExcelTemplate, PaintExcelTemplateConfig, PaintExcelTemplateDetectResult } from './types';

// ==================== Excel 模板管理 ====================

export function fetchExcelTemplateList(keyword?: string) {
  return request<PaintExcelTemplate[]>({
    url: '/paint/excel-template/list',
    method: 'get',
    params: keyword ? { keyword } : undefined
  });
}

export function fetchExcelTemplateById(id: string) {
  return request<PaintExcelTemplate>({
    url: `/paint/excel-template/${id}`,
    method: 'get'
  });
}

export function createExcelTemplate(data: {
  name: string;
  description?: string;
  config: PaintExcelTemplateConfig;
  sourceType?: string;
  sampleName?: string;
  isActive?: boolean;
}) {
  return request<PaintExcelTemplate>({
    url: '/paint/excel-template',
    method: 'post',
    data
  });
}

export function updateExcelTemplate(
  id: string,
  data: {
    name?: string;
    description?: string;
    config?: PaintExcelTemplateConfig;
    sourceType?: string;
    sampleName?: string;
    isActive?: boolean;
  }
) {
  return request<PaintExcelTemplate>({
    url: `/paint/excel-template/${id}`,
    method: 'put',
    data
  });
}

export function deleteExcelTemplate(id: string) {
  return request<{ id: string }>({
    url: `/paint/excel-template/${id}`,
    method: 'delete'
  });
}

/** 模板维度绑定门店：所选门店默认模板设为该模板，未选中的原绑定门店解绑 */
export function bindExcelTemplateShops(id: string, shopIds: string[]) {
  return request<PaintExcelTemplate>({
    url: `/paint/excel-template/${id}/shops`,
    method: 'put',
    data: { shopIds }
  });
}

/** 门店维度设置默认模板：templateId 传 null 表示解绑 */
export function setShopExcelTemplate(shopId: string, templateId: string | null) {
  return request<{ shopId: string; excelTemplateId: string | null }>({
    url: `/paint/excel-template/shop/${shopId}`,
    method: 'put',
    data: { templateId }
  });
}

/** 上传样表，自动识别列与版式 */
export function detectExcelTemplateSample(file: File) {
  const formData = new FormData();
  formData.append('file', file);
  return request<PaintExcelTemplateDetectResult>({
    url: '/paint/excel-template/detect',
    method: 'post',
    data: formData,
    headers: { 'Content-Type': null as unknown as string },
    timeout: 60_000
  });
}
