import { randomBytes } from 'crypto';
import fs from 'fs/promises';
import path from 'path';

import { BadRequestException, Injectable } from '@nestjs/common';

import { PrismaService } from '@lib/shared/prisma/prisma.service';


import { isValidMonthString } from './paint-calculation';
import { BACKEND_ROOT, UPLOAD_DIR } from './upload-root';

/** 按文件头魔数识别真实图片格式，不信任客户端自报 mimetype 与扩展名 */
function detectImageExt(buffer: Buffer): '.jpg' | '.png' | '.gif' | '.webp' | null {
  if (!buffer || buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return '.jpg';
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return '.png';
  if (buffer.subarray(0, 4).toString('ascii') === 'GIF8') return '.gif';
  if (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') return '.webp';
  return null;
}

/** 解析上传目录内的绝对路径，拒绝任何逃逸出 uploads 目录的路径 */
function resolveInsideUploads(relativePath: string): string {
  const root = path.resolve(UPLOAD_DIR);
  const absolute = path.resolve(BACKEND_ROOT, relativePath);
  if (absolute !== root && !absolute.startsWith(root + path.sep)) {
    throw new BadRequestException('文件存储路径不合法');
  }
  return absolute;
}

@Injectable()
export class PaintImageService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * 获取图片存储的相对路径和绝对目录
   * 结构: uploads/paint/{门店编码}/{结算月份或'未结算'}/
   */
  async getImageStoragePath(shopId: string, settlementMonth?: string | null): Promise<{ relativeDir: string; absoluteDir: string }> {
    const shop = await this.prisma.paintShop.findUnique({ where: { id: shopId } });
    const shopCode = shop?.code || 'unknown';
    const monthDir = settlementMonth || '未结算';
    if (shopCode.includes('..') || /[/\\]/.test(shopCode) || monthDir.includes('..') || /[/\\]/.test(monthDir)) {
      throw new BadRequestException('图片存储目录参数不合法');
    }
    if (monthDir !== '未结算' && !isValidMonthString(monthDir)) {
      throw new BadRequestException('结算月份格式不正确');
    }
    const relativeDir = `uploads/paint/${shopCode}/${monthDir}`;
    const absoluteDir = resolveInsideUploads(relativeDir);
    await fs.mkdir(absoluteDir, { recursive: true });
    return { relativeDir, absoluteDir };
  }

  /**
   * 保存图片文件到指定目录，返回URL
   */
  async saveImageFile(buffer: Buffer, filename: string, shopId: string, settlementMonth?: string | null, mimetype?: string): Promise<string> {
    void filename;
    const ext = detectImageExt(buffer);
    if (!ext) {
      throw new BadRequestException('文件内容不是有效的 JPG/PNG/GIF/WebP 图片');
    }
    const { relativeDir, absoluteDir } = await this.getImageStoragePath(shopId, settlementMonth);
    const uniqueName = `${Date.now()}-${randomBytes(6).toString('hex')}${ext}`;
    const filePath = path.join(absoluteDir, uniqueName);
    await fs.writeFile(filePath, buffer);
    void mimetype;
    return `/${relativeDir}/${uniqueName}`;
  }

  /**
   * 迁移图片文件（结算月份变更时）
   */
  async migrateImages(orderId: string, oldMonth: string | null, newMonth: string | null) {
    const order = await this.prisma.paintWorkOrder.findUnique({
      where: { id: orderId },
      include: { images: true },
    });
    if (!order || !order.images.length) return;

    const { relativeDir: newRelativeDir, absoluteDir: newAbsoluteDir } = await this.getImageStoragePath(order.shopId, newMonth || undefined);

    for (const image of order.images) {
      const urls: { oldUrl: string; field: 'url' | 'thumbnailUrl' }[] = [
        { oldUrl: image.url, field: 'url' },
      ];
      if (image.thumbnailUrl) {
        urls.push({ oldUrl: image.thumbnailUrl, field: 'thumbnailUrl' });
      }

      const updateData: Record<string, string> = {};
      for (const { oldUrl, field } of urls) {
        const oldAbsolutePath = path.join(BACKEND_ROOT, oldUrl.replace(/^\//, ''));
        const filename = path.basename(oldUrl);
        const newAbsolutePath = path.join(newAbsoluteDir, filename);

        try {
          const safeOld = resolveInsideUploads(oldAbsolutePath);
          const safeNew = resolveInsideUploads(newAbsolutePath);
          await fs.access(safeOld);
          await fs.rename(safeOld, safeNew);
          // 仅当物理文件确实移动成功后才更新数据库 URL，避免源文件缺失导致 404
          updateData[field] = `/${newRelativeDir}/${filename}`;
        } catch {
          // 文件不存在或移动失败则保留原 URL
        }
      }

      await this.prisma.paintWorkOrderImage.update({
        where: { id: image.id },
        data: updateData,
      });
    }
  }

  /**
   * 删除单个图片的物理文件（高清图+缩略图）
   */
  async deletePhysicalFiles(url: string, thumbnailUrl?: string | null) {
    for (const fileUrl of [url, thumbnailUrl]) {
      if (!fileUrl) continue;
      try {
        const absolutePath = resolveInsideUploads(fileUrl.replace(/^\//, ''));
        await fs.access(absolutePath);
        await fs.unlink(absolutePath);
      } catch {
        // 文件不存在则跳过
      }
    }
  }

  /**
   * 删除工单关联的所有图片文件（删除工单时调用）
   */
  async deleteOrderImages(orderId: string) {
    const images = await this.prisma.paintWorkOrderImage.findMany({
      where: { orderId },
    });

    for (const image of images) {
      await this.deletePhysicalFiles(image.url, image.thumbnailUrl);
    }
  }

  /**
   * 清理冗余图片：扫描磁盘文件，删除数据库中无记录的文件
   * 返回清理的文件列表
   */
  async cleanOrphanedFiles(): Promise<{ deleted: string[]; errors: string[] }> {
    const deleted: string[] = [];
    const errors: string[] = [];
    const paintDir = path.join(BACKEND_ROOT, 'uploads/paint');

    // 检查目录是否存在
    try {
      await fs.access(paintDir);
    } catch {
      return { deleted, errors };
    }

    // 1. 获取数据库中所有图片URL
    const dbImages = await this.prisma.paintWorkOrderImage.findMany({
      select: { url: true, thumbnailUrl: true },
    });
    const dbUrls = new Set<string>();
    for (const img of dbImages) {
      if (img.url) dbUrls.add(img.url);
      if (img.thumbnailUrl) dbUrls.add(img.thumbnailUrl);
    }

    // 2. 递归扫描磁盘文件
    const diskFiles = await this.scanDirectory(paintDir);

    // 3. 找出冗余文件（磁盘存在但数据库无记录）
    for (const diskFile of diskFiles) {
      // 竞态防御：上传流程是「先写盘、后建记录」，刚写盘的文件尚未入库，
      // 跳过 1 小时内的文件，避免凌晨清理任务误删正在上传的图片
      const stat = await fs.stat(diskFile);
      if (Date.now() - stat.mtimeMs < 60 * 60 * 1000) {
        continue;
      }
      const relativeUrl = `/${path.relative(BACKEND_ROOT, diskFile).replace(/\\/g, '/')}`;
      if (!dbUrls.has(relativeUrl)) {
        try {
          await fs.unlink(diskFile);
          deleted.push(relativeUrl);
        } catch (e: any) {
          errors.push(`${relativeUrl}: ${e.message}`);
        }
      }
    }

    // 4. 清理空目录
    await this.cleanEmptyDirs(paintDir);

    return { deleted, errors };
  }

  /**
   * 递归扫描目录下所有文件
   */
  private async scanDirectory(dir: string): Promise<string[]> {
    const files: string[] = [];
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return files;
    }

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        const subFiles = await this.scanDirectory(fullPath);
        files.push(...subFiles);
      } else if (entry.isFile()) {
        files.push(fullPath);
      }
    }
    return files;
  }

  /**
   * 递归清理空目录（保留根目录）
   */
  private async cleanEmptyDirs(dir: string): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (entry.isDirectory()) {
        const subDir = path.join(dir, entry.name);
        await this.cleanEmptyDirs(subDir);
        // 检查清理后是否为空
        try {
          const remaining = await fs.readdir(subDir);
          if (remaining.length === 0) {
            await fs.rmdir(subDir);
          }
        } catch {
          // 忽略
        }
      }
    }
  }
}
