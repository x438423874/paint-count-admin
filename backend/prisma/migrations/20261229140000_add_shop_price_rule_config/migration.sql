-- 门店按元价换算幅数标准配置（JSON，默认 NULL 不启用）
ALTER TABLE `paint_shop` ADD COLUMN `price_rule_config` TEXT NULL;

-- 系数精度无损放宽至 4 位小数（整数位上限不变，存量 2 位小数值不变）
ALTER TABLE `paint_standard` MODIFY COLUMN `coefficient` DECIMAL(8, 4) NOT NULL;
ALTER TABLE `paint_standard_template_item` MODIFY COLUMN `coefficient` DECIMAL(8, 4) NOT NULL;
