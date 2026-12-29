-- 工单产值金额与单价快照（仅启用价格换算的门店使用；可空，历史工单与普通门店保持 NULL）
ALTER TABLE `paint_work_order` ADD COLUMN `total_amount` DECIMAL(12, 2) NULL;
ALTER TABLE `paint_work_order_item` ADD COLUMN `unit_price` DECIMAL(10, 2) NULL, ADD COLUMN `amount` DECIMAL(10, 2) NULL;
