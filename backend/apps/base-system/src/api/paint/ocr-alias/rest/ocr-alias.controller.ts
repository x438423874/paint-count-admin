import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, Param, Post, Put, Query, Request } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';

import { AuthenticatedRequest } from '@lib/infra/guard/auth-request.type';
import { ApiRes } from '@lib/infra/rest/res.response';

import { PaintOcrLearningService } from '../../service/paint-ocr-learning.service';
import { UserShopService } from '../../service/user-shop.service';

/**
 * 门店 OCR 部位映射管理（学习条目 + 门店专属称呼，如「龙门架→大梁」）。
 * - 超管：查看/管理全部门店；
 * - 门店管理员（ROLE_SHOP_ADMIN）：查看/管理自己有权限门店的映射（最清楚本店叫法）；
 * - 其他角色：仅查看本店映射，不能改动。
 */
@ApiTags('Paint - OcrAlias')
@Controller('paint/ocr-alias')
export class OcrAliasController {
  constructor(
    private readonly learningService: PaintOcrLearningService,
    private readonly userShopService: UserShopService,
  ) {}

  /** 查看权限：超管不限；门店用户限定在自己可访问的门店 */
  private async assertViewAccess(userId: string, shopId?: string) {
    const isSuper = await this.userShopService.isSuperAdmin(userId);
    if (isSuper) return { isSuper: true, accessibleShopIds: null };
    const accessibleShopIds = await this.userShopService.getAccessibleShopIds(userId);
    if (shopId && accessibleShopIds && !accessibleShopIds.includes(shopId)) {
      throw new ForbiddenException('无该门店数据权限');
    }
    return { isSuper: false, accessibleShopIds };
  }

  /** 管理权限：超管或门店管理员，且门店必须在自己的权限范围内 */
  private async assertManageAccess(userId: string, shopId: string) {
    const isSuper = await this.userShopService.isSuperAdmin(userId);
    if (!isSuper) {
      await this.userShopService.assertCanManage(userId);
    }
    await this.userShopService.assertShopAccess(userId, shopId);
  }

  @Get('page')
  @ApiOperation({ summary: '分页查询门店部位映射（超管全店，门店用户限本店）' })
  async page(
    @Query('shopId') shopId: string,
    @Query('keyword') keyword: string,
    @Query('current') current = '1',
    @Query('size') size = '20',
    @Request() req: AuthenticatedRequest,
  ) {
    const { accessibleShopIds } = await this.assertViewAccess(req.user.uid, shopId || undefined);
    const data = await this.learningService.pageAdmin({
      shopId: shopId || undefined,
      keyword: keyword || undefined,
      current: Math.max(1, Number(current) || 1),
      size: Math.min(100, Math.max(1, Number(size) || 20)),
      accessibleShopIds,
    });
    return ApiRes.success(data);
  }

  @Post()
  @ApiOperation({ summary: '新增/覆盖门店映射（超管或本店管理员）' })
  async upsert(
    @Body() body: { shopId?: string, rawText?: string, categoryId?: string },
    @Request() req: AuthenticatedRequest,
  ) {
    if (!body.shopId) throw new BadRequestException('请选择门店');
    if (!body.rawText?.trim()) throw new BadRequestException('请填写图上原文/门店称呼');
    if (!body.categoryId) throw new BadRequestException('请选择系统部位');
    await this.assertManageAccess(req.user.uid, body.shopId);
    const data = await this.learningService.upsertManual(body.shopId, body.rawText, body.categoryId);
    return ApiRes.success(data);
  }

  @Put(':id')
  @ApiOperation({ summary: '更新映射（改原文或改部位）' })
  async update(
    @Param('id') id: string,
    @Body() body: { rawText?: string, categoryId?: string },
    @Request() req: AuthenticatedRequest,
  ) {
    if (body.rawText === undefined && body.categoryId === undefined) {
      throw new BadRequestException('没有需要修改的内容');
    }
    const row = await this.learningService.findById(id);
    if (!row) throw new BadRequestException('映射条目不存在');
    await this.assertManageAccess(req.user.uid, row.shopId);
    const data = await this.learningService.updateOne(id, body);
    return ApiRes.success(data);
  }

  @Delete(':id')
  @ApiOperation({ summary: '删除映射' })
  async remove(@Param('id') id: string, @Request() req: AuthenticatedRequest) {
    const row = await this.learningService.findById(id);
    if (!row) throw new BadRequestException('映射条目不存在');
    await this.assertManageAccess(req.user.uid, row.shopId);
    await this.learningService.removeOne(id);
    return ApiRes.ok();
  }

  // ==================== 工单样式规则（识别特征 → 字段映射） ====================

  @Get('style-rules')
  @ApiOperation({ summary: '查询门店工单样式规则（超管全店，门店用户限本店）' })
  async listStyleRules(@Query('shopId') shopId: string, @Request() req: AuthenticatedRequest) {
    const { accessibleShopIds } = await this.assertViewAccess(req.user.uid, shopId || undefined);
    if (accessibleShopIds) {
      const inScope = shopId && accessibleShopIds.includes(shopId) ? [shopId] : accessibleShopIds;
      const all = [];
      for (const sid of inScope) all.push(...(await this.learningService.listStyleRules(sid)));
      return ApiRes.success(all);
    }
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
    await this.assertManageAccess(req.user.uid, body.shopId);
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
    await this.assertManageAccess(req.user.uid, row.shopId);
    const data = await this.learningService.updateStyleRule(id, body);
    return ApiRes.success(data);
  }

  @Delete('style-rules/:id')
  @ApiOperation({ summary: '删除工单样式规则' })
  async removeStyleRule(@Param('id') id: string, @Request() req: AuthenticatedRequest) {
    const row = await this.learningService.findStyleRuleById(id);
    if (!row) throw new BadRequestException('样式规则不存在');
    await this.assertManageAccess(req.user.uid, row.shopId);
    await this.learningService.removeStyleRule(id);
    return ApiRes.ok();
  }

  // ==================== 门店字段映射配置（车型/品牌来源） ====================

  @Get('field-config')
  @ApiOperation({ summary: '读取门店字段映射配置（车型/品牌来源）' })
  async getFieldConfig(@Query('shopId') shopId: string, @Request() req: AuthenticatedRequest) {
    if (!shopId) throw new BadRequestException('请选择门店');
    await this.assertViewAccess(req.user.uid, shopId);
    return ApiRes.success(await this.learningService.getFieldConfig(shopId));
  }

  @Put('field-config')
  @ApiOperation({ summary: '保存门店字段映射配置（超管或本店管理员）' })
  async saveFieldConfig(
    @Body() body: { shopId?: string, carModelSource?: string, brandSource?: string, fixedBrand?: string },
    @Request() req: AuthenticatedRequest,
  ) {
    if (!body.shopId) throw new BadRequestException('请选择门店');
    await this.assertManageAccess(req.user.uid, body.shopId);
    if (body.carModelSource && !['carModel', 'carSeries', 'carModelThenSeries'].includes(body.carModelSource)) {
      throw new BadRequestException('车型来源参数不合法');
    }
    if (body.brandSource && !['auto', 'fromCarModel', 'fixed', 'none'].includes(body.brandSource)) {
      throw new BadRequestException('品牌来源参数不合法');
    }
    return ApiRes.success(await this.learningService.saveFieldConfig(body.shopId, body));
  }
}
