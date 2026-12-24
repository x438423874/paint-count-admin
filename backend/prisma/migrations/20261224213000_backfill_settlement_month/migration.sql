-- 存量工单结算月份兜底回填：settlement_month 为空或空串时按 COALESCE(order_date, created_at) 推导 YYYY-MM。
-- 幂等 SQL：重复执行不会影响已回填或非空的数据。
UPDATE `paint_work_order`
SET `settlement_month` = DATE_FORMAT(COALESCE(`order_date`, `created_at`), '%Y-%m')
WHERE `settlement_month` IS NULL OR `settlement_month` = '';
