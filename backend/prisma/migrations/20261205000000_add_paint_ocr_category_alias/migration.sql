-- OCR 部位别名学习表：记录「图上原文 → 系统部位」的人工改判，供下次识别优先命中
CREATE TABLE IF NOT EXISTS `paint_ocr_category_alias` (
    `id` VARCHAR(191) NOT NULL,
    `shop_id` VARCHAR(30) NOT NULL,
    `raw_text` VARCHAR(100) NOT NULL,
    `category_id` VARCHAR(30) NOT NULL,
    `hit_count` INT NOT NULL DEFAULT 1,
    `confirm_count` INT NOT NULL DEFAULT 0,
    `status` VARCHAR(20) NOT NULL DEFAULT 'CONFIRMED',
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`id`),
    UNIQUE INDEX `paint_ocr_category_alias_shop_id_raw_text_key`(`shop_id`, `raw_text`),
    INDEX `paint_ocr_category_alias_shop_id_status_idx`(`shop_id`, `status`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
