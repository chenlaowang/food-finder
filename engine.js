/* 觅食 · 推荐打分引擎（纯函数，浏览器和 Node 都能用） */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FoodEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  // 口味/菜系标签 -> 文本关键词
  const TAG_LEXICON = {
    '川菜': ['川菜', '水煮', '回锅', '鱼香', '麻婆', '宫保', '钵钵鸡'],
    '湘菜': ['湘菜', '小炒', '剁椒', '湖南', '擂辣椒'],
    '粤菜': ['粤菜', '早茶', '点心', '烧腊', '煲仔', '肠粉', '叉烧', '白切鸡'],
    '火锅': ['火锅', '串串', '冒菜', '打边炉', '涮肉', '涮锅'],
    '烧烤': ['烧烤', '烤肉', '炭火', '烤串', '撸串', '烤兔'],
    '日料': ['日料', '寿司', '刺身', '居酒屋', '烧鸟', '天妇罗', '日式', '日本料理', '日本菜'],
    '韩餐': ['韩餐', '韩式', '韩国', '韩国料理', '韩国菜', '部队锅', '泡菜', '炸鸡'],
    '西餐': ['西餐', '牛排', '披萨', '意面', '汉堡', 'brunch', '意大利面'],
    '东南亚': ['东南亚', '泰餐', '泰国菜', '越南', '咖喱', '冬阴功'],
    '西北': ['西北', '兰州', '羊肉泡馍', '大盘鸡', '手抓羊肉', '拉条子'],
    '面食': ['面馆', '拉面', '牛肉面', '拌面', '米线', '螺蛳粉', '粉店', '馄饨', '饺子'],
    '小吃': ['小吃', '夜市', '路边摊', '炸串', '煎饼', '包子', '麻辣烫', '生煎', '臭豆腐'],
    '海鲜': ['海鲜', '生蚝', '大闸蟹', '小龙虾', '鱼生', '虾饺'],
    '素食': ['素食', '素菜', '沙拉', '轻食', '蔬菜', '减脂餐', '鸡胸肉'],
    '咖啡': ['咖啡', '拿铁', '美式', '手冲', '咖啡馆'],
    '甜品': ['甜品', '蛋糕', '奶茶', '糖水', '冰淇淋', '面包', '烘焙', '烘培', '饮品'],
    '辣': ['辣', '麻辣', '香辣', '红油', '藤椒', '椒麻'],
    '清淡': ['清淡', '清爽', '不油腻', '不油', '原味', '养生'],
    '重口': ['重口', '浓郁', '够味', '重油', '咸香', '入味'],
    '甜': ['甜', '甜品', '蛋糕', '糖水'],
    '酸': ['酸', '酸辣', '柠檬', '醋'],
    '鲜': ['鲜', '鲜美', '海鲜', '高汤', '鲜香', '新鲜'],
  };

  // 评价情绪词（按最长匹配优先，避免“不推荐”被算成“推荐”）
  const POS_WORDS = [
    '好吃到', '好吃', '不油腻', '不踩雷', '惊艳', '绝了', '必吃', '强烈推荐', '推荐',
    '宝藏', '正宗', '地道', '新鲜', '很香', '好香', '香喷喷', '满足', '舒服', '回购',
    '性价比高', '性价比', '实惠', '分量足', '量大', '干净', '热情', 'yyds', '爱了',
    '不错', '惊喜', '细腻', '鲜嫩', '很嫩', '酥脆', '过瘾', '上头', '太赞', '一绝',
    '天花板', '值得', '还行', '味道不错', '对胃', '味美价廉',
  ];
  const NEG_WORDS = [
    '没有多好吃', '没那么好吃', '不太好吃', '不好吃', '难吃', '不怎么样', '名不副实', '踩坑',
    '踩雷', '避雷', '失望', '太咸', '太油', '油腻', '一般般', '一般',
    '不推荐', '排队太久', '排队久', '服务差', '不新鲜', '拉肚子', '刺客', '偏贵', '太贵',
    '不划算', '预制菜', '态度差', '不会再', '敷衍', '凉了', '太重口', '太腻', '齁',
    '不干净', '脏', '腥', '柴',
  ];
  const MOOD_TERMS = POS_WORDS.map(w => ({ w, v: 1 }))
    .concat(NEG_WORDS.map(w => ({ w, v: -1 })))
    .sort((a, b) => b.w.length - a.w.length);

  const PLATFORM_WEIGHT = {
    '小红书': 1,
    '抖音': 1,
    '大众点评': 1.2,
    '美团': 1.2,
    'B站视频': 0.9,
    '头条网友': 0.9,
    '朋友推荐': 1.1,
    '综合': 0.8,
    '其他': 0.8,
  };

  function detectTags(text) {
    const low = String(text || '').toLowerCase();
    const tags = [];
    if (!low) return tags;
    for (const tag of Object.keys(TAG_LEXICON)) {
      if (TAG_LEXICON[tag].some(k => low.includes(k.toLowerCase()))) tags.push(tag);
    }
    return tags;
  }

  // 从分享文本 / 链接判断来源平台
  function detectPlatform(text) {
    const s = String(text || '');
    const low = s.toLowerCase();
    if (/xhslink\.com|xiaohongshu\.com/.test(low)) return '小红书';
    if (/douyin\.com|iesdouyin/.test(low)) return '抖音';
    if (/meituan\.com|meituan\.net/.test(low)) return '美团';
    if (/dianping\.com/.test(low)) return '大众点评';
    if (s.includes('小红书') && !s.includes('抖音') && !s.includes('点评') && !s.includes('美团')) return '小红书';
    if (s.includes('抖音')) return '抖音';
    if (s.includes('大众点评') || s.includes('点评')) return '大众点评';
    if (s.includes('美团')) return '美团';
    return '';
  }

  function analyzeText(text) {
    const low = String(text || '').toLowerCase();
    const tags = detectTags(low);
    let mood = 0;
    const pos = [];
    const neg = [];
    let i = 0;
    while (i < low.length) {
      let hit = null;
      for (const term of MOOD_TERMS) {
        if (low.startsWith(term.w, i)) { hit = term; break; }
      }
      if (hit) {
        mood += hit.v;
        (hit.v > 0 ? pos : neg).push(hit.w);
        i += hit.w.length;
      } else {
        i++;
      }
    }
    return { tags, mood, pos, neg };
  }

  // WGS-84（浏览器定位 / 国际坐标）→ GCJ-02（高德等国内地图坐标）
  const PI = Math.PI;
  const GCJ_A = 6378245.0;
  const GCJ_EE = 0.00669342162296594323;
  const outOfChina = (lat, lon) => lon < 72.004 || lon > 137.8347 || lat < 0.8293 || lat > 55.8271;
  function gcjLat(x, y) {
    let r = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
    r += (20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2 / 3;
    r += (20 * Math.sin(y * PI) + 40 * Math.sin(y / 3 * PI)) * 2 / 3;
    r += (160 * Math.sin(y / 12 * PI) + 320 * Math.sin(y * PI / 30)) * 2 / 3;
    return r;
  }
  function gcjLon(x, y) {
    let r = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
    r += (20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2 / 3;
    r += (20 * Math.sin(x * PI) + 40 * Math.sin(x / 3 * PI)) * 2 / 3;
    r += (150 * Math.sin(x / 12 * PI) + 300 * Math.sin(x / 30 * PI)) * 2 / 3;
    return r;
  }
  function wgsToGcj(lat, lon) {
    if (outOfChina(lat, lon)) return { lat, lon };
    let dLat = gcjLat(lon - 105, lat - 35);
    let dLon = gcjLon(lon - 105, lat - 35);
    const radLat = lat / 180 * PI;
    let magic = Math.sin(radLat);
    magic = 1 - GCJ_EE * magic * magic;
    const sqrtMagic = Math.sqrt(magic);
    dLat = (dLat * 180) / ((GCJ_A * (1 - GCJ_EE)) / (magic * sqrtMagic) * PI);
    dLon = (dLon * 180) / (GCJ_A / sqrtMagic * Math.cos(radLat) * PI);
    return { lat: lat + dLat, lon: lon + dLon };
  }

  // poi: { id, name, cuisines: [标签], price?: number }
  // profile: { likedCuisines: [], likedFlavors: [], dislikes: [], budget?: number }
  // reviews: [{ platform, text, url? }]
  // opts: { distance?: meters, radius?: meters }
  function scorePOI(poi, profile, reviews, opts) {
    opts = opts || {};
    const radius = opts.radius || 1500;
    const likedCuisines = (profile && profile.likedCuisines) || [];
    const likedFlavors = (profile && profile.likedFlavors) || [];
    const dislikes = ((profile && profile.dislikes) || []).map(s => String(s).trim()).filter(Boolean);
    const budget = (profile && Number(profile.budget)) || 0;
    reviews = reviews || [];

    const analyses = reviews.map(r => Object.assign({ review: r }, analyzeText(r.text || '')));
    // 高德只提供店名/类型/位置这类候选信息；平台评价文本才是口碑证据。
    const poiTags = new Set(poi.cuisines || []);
    const evTags = new Set();
    analyses.forEach(a => a.tags.forEach(t => evTags.add(t)));
    const allTags = new Set([...poiTags, ...evTags]);

    const poiCuisineHits = likedCuisines.filter(t => poiTags.has(t));
    const poiFlavorHits = likedFlavors.filter(t => poiTags.has(t));
    const evCuisineHits = likedCuisines.filter(t => evTags.has(t) && !poiTags.has(t));
    const evFlavorHits = likedFlavors.filter(t => evTags.has(t) && !poiTags.has(t));
    const cuisineHits = [...new Set([...poiCuisineHits, ...evCuisineHits])];
    const flavorHits = [...new Set([...poiFlavorHits, ...evFlavorHits])];

    const fullText = reviews.map(r => r.text || '').join('\n') + '\n' + (poi.name || '');
    const dislikeHits = dislikes.filter(d => fullText.includes(d));

    let sentSum = 0, posReviews = 0, negReviews = 0;
    const platforms = new Set();
    analyses.forEach(a => {
      const w = PLATFORM_WEIGHT[a.review.platform] || 0.8;
      const m = a.mood;
      const s = m === 0 ? 0 : Math.sign(m) * Math.min(1, 0.4 + 0.22 * Math.abs(m));
      sentSum += s * w;
      if (s > 0) posReviews++;
      if (s < 0) negReviews++;
      if (a.review.platform) platforms.add(a.review.platform);
    });

    const reasons = [];
    if (cuisineHits.length) reasons.push({ kind: 'good', text: '口味匹配：' + cuisineHits.join('、') });
    if (flavorHits.length) reasons.push({ kind: 'good', text: '风味匹配：' + flavorHits.join('、') });
    if (reviews.length) {
      const pfs = [...platforms].join('/') || '平台';
      if (posReviews > negReviews) reasons.push({ kind: 'good', text: `${pfs} 评价偏正面（${posReviews} 条）` });
      else if (negReviews > posReviews) reasons.push({ kind: 'warn', text: `${pfs} 有 ${negReviews} 条负面评价` });
      else if (posReviews && negReviews) reasons.push({ kind: 'warn', text: '平台评价褒贬不一' });
      else reasons.push({ kind: 'plain', text: `已有 ${reviews.length} 条平台评价` });
    } else {
      reasons.push({ kind: 'warn', text: '暂无小红书/抖音/点评评价，仅按店名和类型预估' });
    }
    let priceAdj = 0;
    if (typeof poi.price === 'number' && poi.price > 0) {
      if (budget > 0) {
        const over = poi.price > budget;
        priceAdj = over ? -15 : 6;
        reasons.push({ kind: over ? 'warn' : 'good', text: over ? `参考人均 ¥${poi.price}，超出预算` : `参考人均 ¥${poi.price}，在预算内` });
      } else {
        reasons.push({ kind: 'plain', text: `参考人均 ¥${poi.price}` });
      }
    }
    dislikeHits.forEach(d => reasons.push({ kind: 'warn', text: '避雷词：' + d }));

    // 口味标签（来自店名/类型）只给预估分；平台评价里提到口味/菜系的加分更高
    const tasteAdj = Math.min(24, poiCuisineHits.length * 8)
      + Math.min(12, poiFlavorHits.length * 6)
      + Math.min(24, evCuisineHits.length * 10)
      + Math.min(18, evFlavorHits.length * 6)
      - Math.min(50, dislikeHits.length * 25);
    const reviewAdj = clamp(sentSum * 16, -34, 34);
    const diversity = platforms.size >= 2 ? 4 : 0;
    const distScore = opts.distance == null ? 0 : 20 * Math.max(0, 1 - opts.distance / radius);

    // 没有任何平台评价的候选最多 62 分（橙色）：只有平台口碑才能送进绿色区间
    let raw = 34 + tasteAdj + reviewAdj + diversity + distScore + priceAdj;
    if (reviews.length === 0) raw = Math.min(raw, 62);
    const score = clamp(Math.round(raw), 0, 100);
    return {
      score,
      reasons,
      tags: [...allTags],
      reviewCount: reviews.length,
      posReviews,
      negReviews,
      mood: Math.round(sentSum * 100) / 100,
    };
  }

  // 汇总一组评价的关键词与正负面词（卡片上的“口碑摘要”）
  function summarize(reviews) {
    const pos = {}, neg = {}, tags = {};
    let posTotal = 0, negTotal = 0;
    const platforms = new Set();
    (reviews || []).forEach(r => {
      const a = analyzeText(r.text || '');
      a.pos.forEach(w => { pos[w] = (pos[w] || 0) + 1; posTotal++; });
      a.neg.forEach(w => { neg[w] = (neg[w] || 0) + 1; negTotal++; });
      a.tags.forEach(t => { tags[t] = (tags[t] || 0) + 1; });
      if (r.platform) platforms.add(r.platform);
    });
    const top = (obj, n) => Object.entries(obj).sort((x, y) => y[1] - x[1]).slice(0, n).map(e => e[0]);
    const keywords = [...top(tags, 4), ...top(pos, 3)];
    return {
      keywords: [...new Set(keywords)].slice(0, 6),
      warnings: top(neg, 4),
      posTotal,
      negTotal,
      platforms: [...platforms],
    };
  }

  return {
    TAG_LEXICON,
    POS_WORDS,
    NEG_WORDS,
    detectTags,
    detectPlatform,
    analyzeText,
    summarize,
    wgsToGcj,
    scorePOI,
  };
});
