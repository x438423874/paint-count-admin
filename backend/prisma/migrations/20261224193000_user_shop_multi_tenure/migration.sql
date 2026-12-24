-- 允许同一用户对同一门店保留多段历史任期（离职再入职不再覆盖旧 startAt）
ALTER TABLE `sys_user_shop` ADD COLUMN `id` VARCHAR(191) NULL FIRST;
UPDATE `sys_user_shop` SET `id` = UUID() WHERE `id` IS NULL OR `id` = '';
ALTER TABLE `sys_user_shop`
  MODIFY COLUMN `id` VARCHAR(191) NOT NULL,
  DROP PRIMARY KEY,
  ADD PRIMARY KEY (`id`),
  ADD INDEX `sys_user_shop_user_id_shop_id_idx` (`user_id`, `shop_id`),
  ADD INDEX `sys_user_shop_user_id_end_at_idx` (`user_id`, `end_at`);
