-- 工单样式规则表：识别特征（表头关键词/工单号前缀）→ 字段映射（车型/品牌来源），按店可多条
CREATE TABLE IF NOT EXISTS `paint_ocr_style_rule` (
    `id` VARCHAR(191) NOT NULL,
    `shop_id` VARCHAR(30) NOT NULL,
    `title_keyword` VARCHAR(100) NOT NULL,
    `order_no_prefix` VARCHAR(20) NOT NULL DEFAULT '',
    `car_model_source` VARCHAR(20) NOT NULL DEFAULT 'carModelThenSeries',
    `brand_source` VARCHAR(20) NOT NULL DEFAULT 'auto',
    `fixed_brand` VARCHAR(30) NOT NULL DEFAULT '',
    `remark` VARCHAR(200) NOT NULL DEFAULT '',
    `enabled` BOOLEAN NOT NULL DEFAULT true,
    `hit_count` INT NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`id`),
    INDEX `paint_ocr_style_rule_shop_id_enabled_idx`(`shop_id`, `enabled`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
