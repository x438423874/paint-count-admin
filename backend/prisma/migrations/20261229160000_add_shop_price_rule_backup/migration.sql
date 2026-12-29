-- 首次启用价格换算前的门店系数快照（默认 NULL，不影响存量门店）
ALTER TABLE `paint_shop` ADD COLUMN `price_rule_backup` TEXT NULL;
