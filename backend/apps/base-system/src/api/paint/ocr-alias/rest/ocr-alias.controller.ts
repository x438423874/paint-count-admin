import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, Param, Post, Put, Query, Request } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';

import { AuthenticatedRequest } from '@lib/infra/guard/auth-request.type';
import { ApiRes } from '@lib/infra/rest/res.response';

import { PaintOcrLearningService } from '../../service/paint-ocr-learning.service';
import { UserShopService } from '../../service/user-shop.service';

/**
 * 门店 OCR 配置管理（工单样式规则、字段映射配置）。
 * 仅超级管理员（ROLE_SUPER / R_SUPER）可查看与管理，全部接口统一按超管校验。
 */
@ApiTags('Paint - OcrAlias')
@Controller('paint/ocr-alias')
export class OcrAliasController {
  constructor(
    private readonly learningService: PaintOcrLearningService,
    private readonly userShopService: UserShopService,
  ) {}

  /** OCR 配置功能仅超级管理员可用 */
  private async assertSuperAdmin(userId: string) {
    const ok = await this.userShopService.hasAnyRole(userId, ['ROLE_SUPER', 'R_SUPER']);
    if (!ok) {
      throw new ForbiddenException('仅超级管理员可使用 OCR 配置');
    }
  }

  // ==================== 工单样式规则（识别特征 → 字段映射） ====================

  @Get('style-rules')
  @ApiOperation({ summary: '查询门店工单样式规则（超管全店，门店用户限本店）' })
  async listStyleRules(@Query('shopId') shopId: string, @Request() req: AuthenticatedRequest) {
    await this.assertSuperAdmin(req.user.uid);
    return ApiRes.success(await this.learningService.listStyleRules(shopId || ''));
  }

  @Post('style-rules')
  @ApiOperation({ summary: '新增工单样式规则' })
  async createStyleRule(
    @Body() body: {
      shopId?: string, titleKeyword?: string, orderNoPrefix?: string,
      carModelSource?: string, brandSource?: string, fixedBrand?: string, remark?: string,
    },
    @Request() req: AuthenticatedRequest,
  ) {
    if (!body.shopId) throw new BadRequestException('请选择门店');
    if (!body.titleKeyword?.trim()) throw new BadRequestException('请填写表头关键词');
    await this.assertSuperAdmin(req.user.uid);
    const data = await this.learningService.createStyleRule({
      shopId: body.shopId,
      titleKeyword: body.titleKeyword.trim(),
      orderNoPrefix: body.orderNoPrefix || '',
      carModelSource: body.carModelSource,
      brandSource: body.brandSource,
      fixedBrand: body.fixedBrand || '',
      remark: body.remark || '',
    });
    return ApiRes.success(data);
  }

  @Put('style-rules/:id')
  @ApiOperation({ summary: '更新工单样式规则' })
  async updateStyleRule(
    @Param('id') id: string,
    @Body() body: {
      titleKeyword?: string, orderNoPrefix?: string,
      carModelSource?: string, brandSource?: string, fixedBrand?: string,
      remark?: string, enabled?: boolean,
    },
    @Request() req: AuthenticatedRequest,
  ) {
    const row = await this.learningService.findStyleRuleById(id);
    if (!row) throw new BadRequestException('样式规则不存在');
    await this.assertSuperAdmin(req.user.uid);
    const data = await this.learningService.updateStyleRule(id, body);
    return ApiRes.success(data);
  }

  @Delete('style-rules/:id')
  @ApiOperation({ summary: '删除工单样式规则' })
  async removeStyleRule(@Param('id') id: string, @Request() req: AuthenticatedRequest) {
    const row = await this.learningService.findStyleRuleById(id);
    if (!row) throw new BadRequestException('样式规则不存在');
    await this.assertSuperAdmin(req.user.uid);
    await this.learningService.removeStyleRule(id);
    return ApiRes.ok();
  }

  // ==================== 门店字段映射配置（车型/品牌来源） ====================

  @Get('field-config')
  @ApiOperation({ summary: '读取门店字段映射配置（车型/品牌来源）' })
  async getFieldConfig(@Query('shopId') shopId: string, @Request() req: AuthenticatedRequest) {
    if (!shopId) throw new BadRequestException('请选择门店');
    await this.assertSuperAdmin(req.user.uid);
    return ApiRes.success(await this.learningService.getFieldConfig(shopId));
  }

  @Put('field-config')
  @ApiOperation({ summary: '保存门店字段映射配置（超管或本店管理员）' })
  async saveFieldConfig(
    @Body() body: { shopId?: string, carModelSource?: string, brandSource?: string, fixedBrand?: string },
    @Request() req: AuthenticatedRequest,
  ) {
    if (!body.shopId) throw new BadRequestException('请选择门店');
    await this.assertSuperAdmin(req.user.uid);
    if (body.carModelSource && !['carModel', 'carSeries', 'carModelThenSeries'].includes(body.carModelSource)) {
      throw new BadRequestException('车型来源参数不合法');
    }
    if (body.brandSource && !['auto', 'fromCarModel', 'fixed', 'none'].includes(body.brandSource)) {
      throw new BadRequestException('品牌来源参数不合法');
    }
    return ApiRes.success(await this.learningService.saveFieldConfig(body.shopId, body));
  }
}
