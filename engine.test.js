const assert = require('node:assert/strict');
const E = require('./engine.js');

// 文本分析：标签 + 情绪（含否定词不被误判）
const good = E.analyzeText('这家火锅麻辣鲜香，毛肚很新鲜，强烈推荐！');
assert.ok(good.tags.includes('火锅'), '应识别出火锅');
assert.ok(good.tags.includes('辣'), '应识别出辣');
assert.ok(good.mood > 0, '好评 mood 应为正');

const bad = E.analyzeText('踩雷了，太油太咸，不推荐');
assert.ok(bad.mood < 0, '差评 mood 应为负');
assert.ok(bad.neg.includes('不推荐'), '不推荐不应被算成正向');

const negated = E.analyzeText('清爽不油腻，味道清淡');
assert.ok(negated.mood > 0, '“不油腻”应算正向');

// 个性化打分：喜欢的口味 + 好评 > 不喜欢 + 差评
const profile = { likedCuisines: ['火锅'], likedFlavors: ['辣'], dislikes: ['香菜'], budget: 100 };
const hotpot = { id: 'a', name: '老火锅', cuisines: ['火锅'], price: 80 };
const salad = { id: 'b', name: '轻食沙拉', cuisines: ['素食'], price: 50 };
const s1 = E.scorePOI(hotpot, profile, [{ platform: '小红书', text: '麻辣火锅绝了，强烈推荐，不踩雷' }], { distance: 200, radius: 1500 });
const s2 = E.scorePOI(salad, profile, [{ platform: '抖音', text: '难吃，踩雷了，太油，不推荐' }], { distance: 1200, radius: 1500 });
assert.ok(s1.score > s2.score, `火锅应排在前面: ${s1.score} vs ${s2.score}`);
assert.ok(s1.reasons.some(r => r.kind === 'good' && r.text.includes('火锅')), '应给出匹配理由');
assert.ok(s2.reasons.some(r => r.kind === 'warn'), '差评应给出警示');

// 避雷词惩罚
const clean = E.scorePOI(hotpot, profile, [{ platform: '小红书', text: '火锅好吃，强烈推荐' }], { distance: 200, radius: 1500 });
const cilantro = E.scorePOI(hotpot, profile, [{ platform: '小红书', text: '火锅好吃，强烈推荐，就是香菜太多了' }], { distance: 200, radius: 1500 });
assert.ok(cilantro.score <= clean.score, '命中避雷词不应更高');
assert.ok(cilantro.reasons.some(r => r.kind === 'warn' && r.text.includes('香菜')), '应提示避雷词');

// 预算
const cheap = { id: 'c', name: '小面', cuisines: [], price: 20 };
const pricey = { id: 'd', name: '大餐', cuisines: [], price: 300 };
const p1 = E.scorePOI(cheap, profile, [], { distance: 100, radius: 1500 });
const p2 = E.scorePOI(pricey, profile, [], { distance: 100, radius: 1500 });
assert.ok(p1.score > p2.score, '预算内应加分、超预算应扣分');

// 多平台加成分
const one = E.scorePOI(hotpot, profile, [{ platform: '小红书', text: '好吃' }], { distance: 200, radius: 1500 });
const two = E.scorePOI(hotpot, profile, [{ platform: '小红书', text: '好吃' }, { platform: '抖音', text: '好吃' }], { distance: 200, radius: 1500 });
assert.ok(two.score > one.score, '多平台评价应略加分');

// 高德 POI 类型字符串 → 口味标签
const hd = E.detectTags('餐饮服务;中餐厅;四川菜(川菜) 蜀大侠火锅');
assert.ok(hd.includes('川菜') && hd.includes('火锅'), '类型/店名应识别出川菜、火锅');
assert.ok(E.detectTags('餐饮服务;中餐厅;火锅店;火锅店').includes('火锅'), '高德火锅类型应识别');
assert.ok(E.detectTags('餐饮服务;中餐厅;日本料理').includes('日料'), '日本料理应识别为日料');
assert.ok(E.detectTags('餐饮服务;咖啡厅;咖啡厅').includes('咖啡'), '咖啡厅应识别为咖啡');

// WGS-84 → GCJ-02（国内偏移几百米，国外不变）
const gcj = E.wgsToGcj(30.6586, 104.0648);
assert.ok(Math.abs(gcj.lat - 30.6586) > 0.0005 && Math.abs(gcj.lon - 104.0648) > 0.0005, '国内坐标应有 GCJ 偏移');
assert.ok(Math.abs(gcj.lat - 30.6586) < 0.01 && Math.abs(gcj.lon - 104.0648) < 0.01, '偏移量应在合理范围');
const tokyo = E.wgsToGcj(35.68, 139.76);
assert.equal(tokyo.lat, 35.68);
assert.equal(tokyo.lon, 139.76);

// 平台识别（从分享文本/链接）
assert.equal(E.detectPlatform('xx发布了一篇小红书笔记 http://xhslink.com/aBc'), '小红书');
assert.equal(E.detectPlatform('5.28 复制打开抖音 https://v.douyin.com/xyz/'), '抖音');
assert.equal(E.detectPlatform('【陶德砂锅】 https://www.dianping.com/shop/123'), '大众点评');
assert.equal(E.detectPlatform('超值套餐 https://www.meituan.com/meishi/123/'), '美团');
assert.equal(E.detectPlatform('美团上买的券'), '美团');
assert.equal(E.detectPlatform('今天吃了火锅'), '');

// 高德只提供候选信息：没有平台评价不应拿高分，有平台好评应显著拉分
const bare = E.scorePOI(hotpot, profile, [], { distance: 200, radius: 1500 });
const backed = E.scorePOI(hotpot, profile, [{ platform: '大众点评', text: '锅底香辣过瘾，牛肉很新鲜，强烈推荐' }], { distance: 200, radius: 1500 });
assert.ok(bare.score <= 62, '只有高德候选信息最多 62 分（橙色档，不能进绿色）: ' + bare.score);
assert.ok(bare.score >= 40, '匹配口味且距离近的候选应落在黄/橙档而不是灰档: ' + bare.score);
assert.ok(backed.score - bare.score >= 20, `平台证据应显著拉分: ${bare.score} vs ${backed.score}`);
assert.ok(backed.score >= 70, '有平台好评应能进绿色档: ' + backed.score);
assert.ok(bare.reasons.some(r => r.kind === 'warn' && r.text.includes('暂无')), '无平台评价应提示');
assert.ok(backed.reasons.some(r => r.kind === 'good' && r.text.includes('大众点评')), '有评价应标注平台');

// “没有多好吃 / 还行” 这类表达
const meh = E.analyzeText('超火的火锅，还行，没有多好吃');
assert.ok(meh.mood <= 0, '“还行，没有多好吃”不应判成明显好评: ' + meh.mood);

// 口碑摘要：关键词 + 正负面词统计
const sum = E.summarize([
  { platform: '头条网友', text: '味道不错，砂锅很香，就是排队太久' },
  { platform: '小红书', text: '强烈推荐，味道不错，环境干净' },
]);
assert.ok(sum.keywords.length > 0, '应有关键词');
assert.ok(sum.keywords.includes('味道不错'), '正面词应进入关键词: ' + sum.keywords.join(','));
assert.ok(sum.warnings.includes('排队太久'), '差评词应进入 warnings');
assert.ok(sum.platforms.includes('小红书') && sum.platforms.includes('头条网友'), '应统计平台');

console.log('engine tests passed ✔');
