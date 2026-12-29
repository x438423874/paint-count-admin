import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  Query,
  Request,
  ForbiddenException,
  BadRequestException,
  Req,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { FastifyRequest } from 'fastify';

import { Log } from '@lib/infra/decorators/log.decorator';
import { AuthenticatedRequest } from '@lib/infra/guard/auth-request.type';
import { ApiRes } from '@lib/infra/rest/res.response';

import { PaintExcelTemplateService, SaveExcelTemplateDto } from '../../service/paint-excel-template.service';
import { UserShopService } from '../../service/user-shop.service';

@ApiTags('Paint - ExcelTemplate')
@Log('Excel模板')
@Controller('paint/excel-template')
export class PaintExcelTemplateController {
  constructor(
    private readonly templateService: PaintExcelTemplateService,
    private readonly userShopService: UserShopService,
  ) {}

  private async assertSuperAdmin(userId: string) {
    const isSuperAdmin = await this.userShopService.isSuperAdmin(userId);
    if (!isSuperAdmin) {
      throw new ForbiddenException('仅超级管理员可维护 Excel 模板');
    }
  }

  @Get('list')
  @ApiOperation({ summary: '获取 Excel 模板列表（含绑定门店）' })
  async list(@Query('keyword') keyword?: string) {
    const data = await this.templateService.list(keyword);
    return ApiRes.success(data);
  }

  @Get(':id')
  @ApiOperation({ summary: '获取 Excel 模板详情' })
  async detail(@Param('id') id: string) {
    const data = await this.templateService.detail(id);
    return ApiRes.success(data);
  }

  @Post()
  @ApiOperation({ summary: '新建 Excel 模板' })
  async create(@Body() body: SaveExcelTemplateDto, @Request() req: AuthenticatedRequest) {
    await this.assertSuperAdmin(req.user.uid);
    const data = await this.templateService.create(body);
    return ApiRes.success(data);
  }

  @Put(':id')
  @ApiOperation({ summary: '更新 Excel 模板' })
  async update(@Param('id') id: string, @Body() body: Partial<SaveExcelTemplateDto>, @Request() req: AuthenticatedRequest) {
    await this.assertSuperAdmin(req.user.uid);
    const data = await this.templateService.update(id, body);
    return ApiRes.success(data);
  }

  @Delete(':id')
  @ApiOperation({ summary: '删除 Excel 模板（绑定门店自动解绑）' })
  async remove(@Param('id') id: string, @Request() req: AuthenticatedRequest) {
    await this.assertSuperAdmin(req.user.uid);
    const data = await this.templateService.remove(id);
    return ApiRes.success(data);
  }

  @Put(':id/shops')
  @ApiOperation({ summary: '绑定门店（设置门店默认模板）' })
  async bindShops(@Param('id') id: string, @Body() body: { shopIds: string[] }, @Request() req: AuthenticatedRequest) {
    await this.assertSuperAdmin(req.user.uid);
    if (!Array.isArray(body?.shopIds)) throw new BadRequestException('shopIds 必须是数组');
    const data = await this.templateService.bindShops(id, body.shopIds);
    return ApiRes.success(data);
  }

  @Put('shop/:shopId')
  @ApiOperation({ summary: '设置门店默认 Excel 模板（templateId 传 null 解绑）' })
  async setShopTemplate(
    @Param('shopId') shopId: string,
    @Body() body: { templateId: string | null },
    @Request() req: AuthenticatedRequest,
  ) {
    await this.assertSuperAdmin(req.user.uid);
    const data = await this.templateService.setShopTemplate(shopId, body?.templateId || null);
    return ApiRes.success(data);
  }

  @Post('detect')
  @ApiOperation({ summary: '上传 Excel 样表，自动识别模板列与版式' })
  async detect(@Req() request: FastifyRequest, @Request() req: AuthenticatedRequest) {
    await this.assertSuperAdmin(req.user.uid);
    const parts = (request as any).parts();
    let fileBuffer: Buffer | null = null;
    let fileName = '';

    for await (const part of parts) {
      if (part.type === 'file') {
        fileBuffer = await part.toBuffer();
        fileName = part.filename || '';
        if ((part as any).file?.truncated) {
          throw new BadRequestException('文件大小不能超过20MB');
        }
      }
    }

    if (!fileBuffer) throw new BadRequestException('请选择 Excel 文件');
    const result = await this.templateService.detectFromSample(fileBuffer);
    return ApiRes.success({ ...result, fileName });
  }
}
