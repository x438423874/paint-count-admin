/**
 * 广州元丰「按元价换算幅数标准（165 元/幅）」初始化脚本
 *
 * 特点：
 * - 部位 100% 复用 paint_item_category 已有全局部位（按 code 精确匹配），绝不新建部位
 * - 不创建任何 PaintSpecialPaint，并设置 ignoreSpecialPaint=true 隐藏特殊车漆
 * - 创建/复用元丰专属标准模板「广州元丰幅数标准模板」（引用原系统部位 ID），不影响其他门店模板
 * - 同步写入 PaintShop.priceRuleConfig、PaintStandard（门店系数）、模板项系数（4 位小数）
 * - 可重复执行（upsert）；通过 --shopCode / --shopId / --shopName 指定门店，找不到门店直接报错退出
 *
 * 执行方式（需先执行数据库迁移并 prisma generate）：
 *   cd backend && npx ts-node -r tsconfig-paths/register prisma/seeds/seed-yuanfeng-price-config.ts -- --shopName=广州元丰
 *   或按编码：--shopCode=YF
 */

import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

const BASE_PAINT_PRICE = 165;

interface ItemSpec {
  code: string;
  fallbackName?: string;
  price: number;
  isGift?: boolean;
}

const ITEM_SPECS: ItemSpec[] = [
  { code: 'FRONT_HOOD', fallbackName: '机盖', price: 180 },
  { code: 'ROOF', fallbackName: '车顶', price: 290 },
  { code: 'ROOF_SKYLIGHT', fallbackName: '车顶(有天窗)', price: 290 },
  { code: 'ROOF_NO_SKYLIGHT', fallbackName: '车顶(无天窗)', price: 290 },
  { code: 'REAR_LID', fallbackName: '后盖', price: 180 },
  { code: 'BUMPER', fallbackName: '前后杠', price: 165 },
  { code: 'BUMPER_NEW', fallbackName: '前后杠(新)', price: 165 },
  { code: 'DOOR', fallbackName: '车门', price: 165 },
  { code: 'FENDER', fallbackName: '叶子板', price: 165 },
  { code: 'RIM_RENOVATION', fallbackName: '钢圈翻新', price: 40 },
  { code: 'skirt_only', fallbackName: '下裙', price: 80 },
  { code: 'SKIRT_SIMPLE', fallbackName: '下裙', price: 80 },
  { code: 'PILLAR', fallbackName: 'A/B/C/车顶柱', price: 40 },
  { code: 'DOOR_IN', fallbackName: '车门内侧', price: 85 },
  { code: 'INSIDE_THE_HOOD', fallbackName: '机盖内侧', price: 85 },
  { code: 'RADIATOR_SUPPORT', fallbackName: '龙门架', price: 85 },
  { code: 'REAR_PANEL', fallbackName: '后围板', price: 85 },
  { code: 'MUDGUARD', fallbackName: '挡泥板', price: 0, isGift: true },
  { code: 'MIRROR', fallbackName: '倒车镜', price: 0, isGift: true },
  { code: 'mirror_only', fallbackName: '倒车镜', price: 0, isGift: true },
  { code: 'door_trim', fallbackName: '门饰条', price: 0, isGift: true },
  { code: 'bumper_trim', fallbackName: '杠饰条', price: 0, isGift: true },
  // 全车外表默认按凯美瑞档 2100 兜底；具体车型由 modelRules 优先匹配
  { code: 'FULL_EXT', fallbackName: '全车外表', price: 2100 },
];

const MODEL_RULE_SPECS = [
  { categoryCode: 'FULL_EXT', keyword: '汉兰达', price: 2200 },
  { categoryCode: 'FULL_EXT', keyword: '凯美瑞', price: 2100 },
  { categoryCode: 'FULL_EXT', keyword: '雷凌', price: 2000 },
  { categoryCode: 'FULL_EXT', keyword: '雅力士', price: 1800 },
];

const ALIAS_SPECS: Array<{ alias: string; code: string }> = [
  { alias: '头盖', code: 'FRONT_HOOD' },
  { alias: '尾盖', code: 'REAR_LID' },
  { alias: '保险杠', code: 'BUMPER' },
  { alias: '轮毂', code: 'RIM_RENOVATION' },
  { alias: '新门内侧', code: 'DOOR_IN' },
  { alias: '新前盖内侧', code: 'INSIDE_THE_HOOD' },
  { alias: '后围板内侧', code: 'REAR_PANEL' },
  { alias: 'A/B柱', code: 'PILLAR' },
  { alias: '全车喷漆', code: 'FULL_EXT' },
];

function roundHalfUp(value: number, decimals = 2): number {
  const f = 10 ** decimals;
  const scaled = value * f;
  const rounded = scaled >= 0 ? Math.round(scaled) : -Math.round(-scaled);
  return rounded / f;
}

function getArg(name: string): string | undefined {
  const prefix = `--${name}=`;
  const hit = process.argv.find(a => a.startsWith(prefix));
  if (hit) return hit.slice(prefix.length).trim() || undefined;
  const idx = process.argv.indexOf(`--${name}`);
  if (idx >= 0 && process.argv[idx + 1]) return process.argv[idx + 1].trim();
  return undefined;
}

async function main() {
  const shopCode = getArg('shopCode') || process.env.YF_SHOP_CODE;
  const shopId = getArg('shopId');
  const shopName = getArg('shopName');

  let shop = shopId
    ? await prisma.paintShop.findUnique({ where: { id: shopId } })
    : shopCode
      ? await prisma.paintShop.findUnique({ where: { code: shopCode } })
      : shopName
        ? await prisma.paintShop.findFirst({ where: { name: { contains: shopName } } })
        : await prisma.paintShop.findFirst({ where: { name: { contains: '广州元丰' } } });

  if (!shop) {
    const shops = await prisma.paintShop.findMany({ select: { id: true, name: true, code: true } });
    console.error('未找到目标门店！请先在门店管理中创建广州元丰，或通过 --shopCode / --shopId / --shopName 指定。');
    console.error('当前库中门店：', JSON.stringify(shops));
    process.exitCode = 1;
    return;
  }

  console.log(`目标门店：${shop.name}（code=${shop.code}, id=${shop.id}）`);

  // 解析全部原系统部位（严格按 code，兜底名称仅限全局部位），缺失则报错不自动建
  const allCats = await prisma.paintItemCategory.findMany({ where: { shopId: null } });
  const byCode = new Map(allCats.map(c => [c.code, c]));
  const byName = new Map(allCats.map(c => [c.name, c]));

  const resolvedItems = ITEM_SPECS.map(spec => {
    const cat = byCode.get(spec.code) || (spec.fallbackName ? byName.get(spec.fallbackName) : undefined);
    if (!cat) {
      throw new Error(`数据库缺少原系统部位 code=${spec.code}（名称=${spec.fallbackName || ''}），请先确认部位数据，脚本不会自动新建部位。`);
    }
    return { ...spec, categoryId: cat.id, name: cat.name };
  });

  const fullExtCat = resolvedItems.find(i => i.code === 'FULL_EXT')!;
  const modelRules = MODEL_RULE_SPECS.map(m => ({
    categoryId: fullExtCat.categoryId,
    keyword: m.keyword,
    price: m.price,
  }));

  // 若门店已有 priceRuleConfig，保留用户已填写的 finalCoefficient（最终幅数）不被重跑覆盖
  const oldFinalByCat = new Map<string, number | null>();
  const oldFinalByModel = new Map<string, number | null>();
  if (shop.priceRuleConfig) {
    try {
      const oldCfg = JSON.parse(shop.priceRuleConfig);
      for (const it of oldCfg.items || []) {
        if (it?.categoryId && it.finalCoefficient !== undefined) oldFinalByCat.set(it.categoryId, it.finalCoefficient ?? null);
      }
      for (const r of oldCfg.modelRules || []) {
        if (r?.categoryId && r?.keyword) oldFinalByModel.set(`${r.categoryId}::${r.keyword}`, r.finalCoefficient ?? null);
      }
    } catch {
      // 忽略旧配置解析异常
    }
  }

  let savedBasePrice = BASE_PAINT_PRICE;
  if (shop.priceRuleConfig) {
    try {
      const parsedBase = Number(JSON.parse(shop.priceRuleConfig)?.basePaintPrice);
      if (Number.isFinite(parsedBase) && parsedBase > 0) savedBasePrice = parsedBase;
    } catch {
      // 使用默认基准价
    }
  }

  let savedAutoNo = true;
  let savedAllowSuffix = true;
  if (shop.priceRuleConfig) {
    try {
      const oldCfg = JSON.parse(shop.priceRuleConfig);
      if (oldCfg.autoGenerateOrderNo !== undefined) savedAutoNo = Boolean(oldCfg.autoGenerateOrderNo);
      if (oldCfg.allowVinSuffixPlate !== undefined) savedAllowSuffix = Boolean(oldCfg.allowVinSuffixPlate);
    } catch {
      // 保持默认
    }
  }

  const priceConfig = {
    enabled: true,
    basePaintPrice: savedBasePrice,
    ignoreSpecialPaint: true,
    autoGenerateOrderNo: savedAutoNo,
    allowVinSuffixPlate: savedAllowSuffix,
    items: resolvedItems.map(it => ({
      categoryId: it.categoryId,
      price: it.price,
      isGift: Boolean(it.isGift),
      finalCoefficient: oldFinalByCat.get(it.categoryId) ?? null,
    })),
    modelRules: modelRules.map(r => ({
      ...r,
      finalCoefficient: oldFinalByModel.get(`${r.categoryId}::${r.keyword}`) ?? null,
    })),
  };

  // 与 computeEffectiveCoefficient 口径一致：已填最终幅数优先，否则按当前默认金额换算
  const coefficientOf = (item: { categoryId?: string; price: number; isGift?: boolean }) => {
    const finalC = item.categoryId ? oldFinalByCat.get(item.categoryId) : undefined;
    if (finalC !== undefined && finalC !== null && finalC !== '') {
      const n = Number(finalC);
      if (Number.isFinite(n) && n >= 0) return roundHalfUp(n, 4);
    }
    return item.isGift || item.price <= 0 ? 0 : roundHalfUp(item.price / savedBasePrice, 4);
  };

  // 合并门店别名（不动其他已有映射）
  let aliasMap: Record<string, string[]> = {};
  if (shop.categoryAliasMap) {
    try {
      const parsed = JSON.parse(shop.categoryAliasMap);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        aliasMap = Object.fromEntries(
          Object.entries(parsed).map(([k, v]) => [k, Array.isArray(v) ? v.map(String) : [String(v)]]),
        );
      }
    } catch {
      aliasMap = {};
    }
  }
  const codeToCatId = new Map(resolvedItems.map(i => [i.code, i.categoryId]));
  for (const a of ALIAS_SPECS) {
    const catId = codeToCatId.get(a.code);
    if (!catId) continue;
    const existing = aliasMap[a.alias] || [];
    aliasMap[a.alias] = [...new Set([...existing, catId])];
  }

  await prisma.$transaction(async tx => {
    // 价格换算模式直接写入门店自己的幅数标准表 PaintStandard，不创建、不绑定标准模板
    for (const it of resolvedItems) {
      const coefficient = coefficientOf(it);
      await tx.paintStandard.upsert({
        where: { shopId_categoryId: { shopId: shop!.id, categoryId: it.categoryId } },
        update: { coefficient, newPartAddition: 0 },
        create: { shopId: shop!.id, categoryId: it.categoryId, coefficient, newPartAddition: 0, unit: '幅' },
      });
    }

    await tx.paintShop.update({
      where: { id: shop!.id },
      data: {
        priceRuleConfig: JSON.stringify(priceConfig),
        categoryAliasMap: JSON.stringify(aliasMap),
      },
    });
  });

  console.log(`\n初始化完成！默认金额 ${BASE_PAINT_PRICE} 元/幅，已忽略特殊车漆，幅数标准已直接写入门店系数表（无需绑定模板）。`);
  console.table(
    resolvedItems.map(it => ({
      部位: `${it.name} (${it.code})`,
      元价: it.isGift ? '赠送' : it.price,
      系数: coefficientOf(it).toFixed(4),
      单件幅数: coefficientOf(it).toFixed(2),
    })),
  );
  console.table(
    modelRules.map(r => ({
      车型关键词: r.keyword,
      元价: r.price,
      系数: coefficientOf(r.price).toFixed(4),
      单台幅数: coefficientOf(r.price).toFixed(2),
    })),
  );
}

main()
  .catch(e => {
    console.error('初始化失败：', e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
