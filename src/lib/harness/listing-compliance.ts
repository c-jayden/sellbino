/** 亚马逊 Listing 常见促销/夸大违禁词黑名单 */
const PROHIBITED_TERMS = [
  'best seller',
  'bestseller',
  '#1',
  'free shipping',
  '100% guarantee',
  'money back',
  'cheap',
  'cheapest',
  'hot sale',
  'promo',
  'fda approved',
];

/** Listing 上架前硬护栏校验：拦截超长标题/五点、亚马逊违禁促销词与竞品商标侵权词 */
export function runListingComplianceCheck(params: {
  newTitle: string;
  bulletPoints: string[];
  blockedBrands?: string[];
}) {
  const violations: string[] = [];
  const fullTextLower = `${params.newTitle} ${params.bulletPoints.join(' ')}`.toLowerCase();

  if (!params.newTitle.trim()) violations.push('请填写商品标题');
  if (params.newTitle.length > 200) {
    violations.push(`标题长度 ${params.newTitle.length} 字符，超出亚马逊 200 字符上限`);
  }

  params.bulletPoints.forEach((bp, idx) => {
    if (bp.length > 500) {
      violations.push(`五点描述第 ${idx + 1} 条长度为 ${bp.length} 字符，超出 500 字符上限`);
    }
  });

  for (const term of PROHIBITED_TERMS) {
    if (fullTextLower.includes(term)) {
      violations.push(`命中亚马逊违禁/夸大词："${term}"`);
    }
  }

  for (const brand of params.blockedBrands ?? []) {
    if (brand.length >= 2 && fullTextLower.includes(brand.toLowerCase())) {
      violations.push(`疑似包含竞品品牌商标词："${brand}"（高侵权封店风险）`);
    }
  }

  return {
    passed: violations.length === 0,
    titleLength: params.newTitle.length,
    violations,
  };
}
