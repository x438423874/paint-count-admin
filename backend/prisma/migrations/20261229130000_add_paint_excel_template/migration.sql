-- Excel 表格模板管理：模板实体 + 门店默认模板绑定
CREATE TABLE `paint_excel_template` (
    `id` VARCHAR(30) NOT NULL,
    `name` VARCHAR(100) NOT NULL,
    `description` TEXT NULL,
    `config` TEXT NOT NULL,
    `source_type` VARCHAR(20) NOT NULL DEFAULT 'config',
    `sample_name` VARCHAR(255) NULL,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `paint_shop`
    ADD COLUMN `excel_template_id` VARCHAR(30) NULL;

CREATE INDEX `paint_shop_excel_template_id_idx` ON `paint_shop`(`excel_template_id`);

ALTER TABLE `paint_shop`
    ADD CONSTRAINT `paint_shop_excel_template_id_fkey`
    FOREIGN KEY (`excel_template_id`) REFERENCES `paint_excel_template`(`id`)
    ON DELETE SET NULL ON UPDATE CASCADE;
