import { Controller, Get, Post, Put, Delete, Body, Param, Request, ForbiddenException } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';

import { Log } from '@lib/infra/decorators/log.decorator';
import { AuthenticatedRequest } from '@lib/infra/guard/auth-request.type';
import { ApiRes } from '@lib/infra/rest/res.response';

import { PaintStandardService } from '../../service/paint-standard.service';
import { parseShopPriceRuleConfig, type ShopPriceRuleConfig } from '../../service/price-rule-config';
import { UserShopService } from '../../service/user-shop.service';
import { WorkOrderService } from '../../service/work-order.service';

@ApiTags('Paint - Standard')
@Log('涂抹标准')
@Controller('paint/standard')
export class PaintStandardController {
  constructor(
    private readonly standardService: PaintStandardService,
    private readonly userShopService: UserShopService,
    private readonly workOrderService: WorkOrderService,
  ) {}

  @Get('shop/:shopId')
  @ApiOperation({ summary: '获取门店的幅数标准' })
  async findByShopId(@Param('shopId') shopId: string, @Request() req: AuthenticatedRequest) {
    await this.userShopService.assertShopAccess(req.user.uid, shopId);
    const data = await this.standardService.findByShopId(shopId);
    return ApiRes.success(data);
  }

  @Get('shop/:shopId/categories')
  @ApiOperation({ summary: '获取门店可用类别及标准（全局+自定义）' })
  async findShopCategoriesWithStandard(@Param('shopId') shopId: string, @Request() req: AuthenticatedRequest) {
    await this.userShopService.assertShopAccess(req.user.uid, shopId);
    const data = await this.standardService.findShopCategoriesWithStandard(shopId);
    return ApiRes.success(data);
  }

  @Post('shop/:shopId')
  @ApiOperation({ summary: '批量设置门店幅数标准' })
  async setShopStandards(
    @Param('shopId') shopId: string,
    @Body() body: { standards: { categoryId: string; coefficient: number; newPartAddition?: number; alias?: string }[] },
    @Request() req: AuthenticatedRequest,
  ) {
    await this.userShopService.assertShopAccess(req.user.uid, shopId);
    const data = await this.standardService.setShopStandards(shopId, body.standards);
    return ApiRes.success(data);
  }

  @Get('shop/:shopId/price-config')
  @ApiOperation({ summary: '获取门店按元价换算幅数标准配置' })
  async getPriceConfig(@Param('shopId') shopId: string, @Request() req: AuthenticatedRequest) {
    await this.userShopService.assertShopAccess(req.user.uid, shopId);
    const data = await this.standardService.getPriceConfig(shopId);
    return ApiRes.success(data);
  }

  @Put('shop/:shopId/price-config')
  @ApiOperation({ summary: '保存按元价换算配置并重新计算幅数标准（仅超管）' })
  async savePriceConfig(
    @Param('shopId') shopId: string,
    @Body() body: Partial<ShopPriceRuleConfig> & { recalcPendingOrders?: boolean },
    @Request() req: AuthenticatedRequest,
  ) {
    const isSuper = await this.userShopService.isSuperAdmin(req.user.uid);
    if (!isSuper) {
      throw new ForbiddenException('仅超级管理员可修改元价换算配置');
    }

    const recalcPending = Boolean(body?.recalcPendingOrders);
    const oldSnap = recalcPending ? await this.workOrderService.getTemplateAndPriceSnapshot(shopId) : null;

    const { recalcPendingOrders: _ignore, ...configInput } = body || {};
    const config = await this.standardService.savePriceConfigAndRecalc(shopId, configInput);

    let recalculatedOrders = 0;
    let skippedSealedOrders = 0;
    if (recalcPending && oldSnap) {
      const res = await this.workOrderService.recalcUnauditedOrdersByPriceConfig(
        shopId,
        oldSnap.itemMap,
        oldSnap.priceConfig,
      );
      recalculatedOrders = res.recalculatedOrders;
      skippedSealedOrders = res.skippedSealedOrders;
    }

    return ApiRes.success({ ...config, recalculatedOrders, skippedSealedOrders });
  }

  @Post('shop/:shopId/price-config/recalc-preview')
  @ApiOperation({ summary: '预览保存元价配置将影响的未审核工单（仅超管，不写库）' })
  async previewPriceConfigRecalc(
    @Param('shopId') shopId: string,
    @Body() body: Partial<ShopPriceRuleConfig>,
    @Request() req: AuthenticatedRequest,
  ) {
    const isSuper = await this.userShopService.isSuperAdmin(req.user.uid);
    if (!isSuper) {
      throw new ForbiddenException('仅超级管理员可预览重算影响');
    }
    const oldSnap = await this.workOrderService.getTemplateAndPriceSnapshot(shopId);
    const previewConfig = parseShopPriceRuleConfig(JSON.stringify(body || {}));
    const data = await this.workOrderService.previewRecalcUnauditedOrdersByPriceConfig(
      shopId,
      oldSnap.itemMap,
      oldSnap.priceConfig,
      previewConfig,
    );
    return ApiRes.success(data);
  }

  @Post('shop/:shopId/price-config/restore')
  @ApiOperation({ summary: '恢复首次启用价格换算前的门店系数与配置（仅超管）' })
  async restorePriceConfig(@Param('shopId') shopId: string, @Request() req: AuthenticatedRequest) {
    const isSuper = await this.userShopService.isSuperAdmin(req.user.uid);
    if (!isSuper) {
      throw new ForbiddenException('仅超级管理员可恢复启用前系数备份');
    }
    const data = await this.standardService.restorePriceRuleBackup(shopId);
    return ApiRes.success(data);
  }

  @Put(':id')
  @ApiOperation({ summary: '更新单个幅数标准' })
  async updateStandard(@Param('id') id: string, @Body() body: { coefficient?: number; newPartAddition?: number; alias?: string }, @Request() req: AuthenticatedRequest) {
    const shopId = await this.standardService.findShopIdByStandardId(id);
    if (shopId) {
      await this.userShopService.assertShopAccess(req.user.uid, shopId);
    }
    const data = await this.standardService.updateStandard(id, body);
    return ApiRes.success(data);
  }

  @Delete(':id')
  @ApiOperation({ summary: '删除单个幅数标准' })
  async deleteStandard(@Param('id') id: string, @Request() req: AuthenticatedRequest) {
    const shopId = await this.standardService.findShopIdByStandardId(id);
    if (shopId) {
      await this.userShopService.assertShopAccess(req.user.uid, shopId);
    }
    await this.standardService.deleteStandard(id);
    return ApiRes.ok();
  }
}
