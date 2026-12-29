'use strict';

const axios = require('axios');
const crypto = require('crypto');

// -----------------------------------------------------------------------------
// Text, Bangla Phonetic & Fuzzy Utilities
// -----------------------------------------------------------------------------
function normalizeText(value = '') {
  return String(value ?? '').normalize('NFKC').toLowerCase()
    .replace(/[\u200b-\u200d\u2060\ufeff]/g, '')
    .replace(/[^\p{L}\p{M}\p{N}\s৳$.-]/gu, ' ').replace(/\s+/g, ' ').trim()
    .replace(/ডিলিভারি/g, 'ডেলিভারি');
}

function banglaSkeleton(value = '') {
  return bnToEnDigits(normalizeText(value))
    .replace(/ঞ্জ/g, 'নজ')
    .replace(/ঙ্গ/g, 'নগ')
    .replace(/ঞ্চ/g, 'নচ')
    .replace(/ণ্ড/g, 'নড')
    .replace(/ন্ত/g, 'নত')
    .replace(/ন্ধ/g, 'নধ')
    .replace(/ম্প/g, 'মপ')
    .replace(/ম্ব/g, 'মব')
    .replace(/অ্যা|এ্যা/g, 'এ')
    .replace(/ঈ/g, 'ই').replace(/ঊ/g, 'উ')
    .replace(/[শষ]/g, 'স')
    .replace(/[ড়ঢ়]/g, 'র')
    .replace(/য়/g, 'ই')
    .replace(/ৎ/g, 'ত')
    .replace(/[\u09be-\u09cd\u09bc\u0981-\u0983]/g, '')
    .replace(/\s+/g, ' ').trim();
}

function editDistance(a = '', b = '') {
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  if (Math.abs(m - n) > 3) return Math.abs(m - n);
  const dp = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const tmp = dp[j];
      dp[j] = a[i - 1] === b[j - 1] ? prev : 1 + Math.min(prev, dp[j], dp[j - 1]);
      prev = tmp;
    }
  }
  return dp[n];
}

function tokenFuzzyMatches(token, targetWord) {
  if (!token || !targetWord) return false;
  if (token === targetWord) return true;
  const skA = banglaSkeleton(token), skB = banglaSkeleton(targetWord);
  if (skA.length >= 3 && skA === skB) return true;
  if (token.length >= 4 && targetWord.length >= 4) {
    const maxDist = token.length >= 6 ? 2 : 1;
    if (editDistance(token, targetWord) <= maxDist) return true;
    if (skA.length >= 4 && skB.length >= 4 && editDistance(skA, skB) <= 1) return true;
  }
  return false;
}

const STOPWORDS = new Set([
  'এর','এই','এটা','এটি','ওটা','ওই','সেই','কি','কী','কত','কতো','কেমন','কোন','কোনটা','কিভাবে','কীভাবে','হবে','হয়','হলে','আছে','নেই',
  'আমি','আমার','আমাকে','আপনি','আপনার','আপনাদের','দেন','দিন','দাও','করে','করুন','করেন','করব','করবো','জন্য','থেকে','সাথে','সঙ্গে',
  'আর','নাকি','যে','তো','টা','টি','গুলো','একটু','একটা','বলেন','বলুন','জানতে','চাই','ভাই','ভাইয়া','আপু','স্যার','প্লিজ','হ্যালো','হাই',
  'লাইট','লাইটের','দাম','মূল্য','প্রাইস','মডেল','বাইক','বাইকের','গাড়ি','গাড়ির','price','prise','rate','koto','dam','er','ta','ti','model','bike','car',
  'the','is','are','an','of','to','for','and','in','on','it','this','that','what','how','much','can','you','me','my','do','does','please','hi','hello','ok'
].map(normalizeText));

function tokenize(value = '') {
  return normalizeText(value).split(/\s+/).filter(word => word.length >= 2 && !STOPWORDS.has(word));
}
function bnToEnDigits(value = '') {
  return String(value ?? '').replace(/[০-৯]/g, d => String('০১২৩৪৫৬৭৮৯'.indexOf(d)));
}
function toBnDigitsSafe(n) {
  return String(n).replace(/\d/g, d => '০১২৩৪৫৬৭৮৯'[Number(d)]);
}
function simpleReply(text = '') {
  return normalizeText(text).replace(/[.\-]+$/g, '').trim();
}
function limitToFiveLines(text, max = 5) {
  const lines = String(text || '').replace(/\r/g, '').split('\n').map(x => x.trim()).filter(Boolean);
  return lines.slice(0, max).join('\n');
}
function trimToSentence(text) {
  const idx = Math.max(text.lastIndexOf('।'), text.lastIndexOf('.'), text.lastIndexOf('?'), text.lastIndexOf('!'), text.lastIndexOf('\n'));
  return idx > 20 ? text.slice(0, idx + 1).trim() : text;
}
function scoreRecord(query, record, fields) {
  const q = normalizeText(query), tokens = tokenize(q);
  if (!tokens.length) return 0;
  let score = 0;
  for (const field of fields) {
    const raw = record?.[field];
    const value = normalizeText(Array.isArray(raw) ? raw.join(' ') : raw || '');
    if (!value) continue;
    if (q.length >= 4 && value === q) score += 50;
    else if (q.length >= 4 && value.includes(q)) score += 20;
    const words = value.split(' ');
    const wordSet = new Set(words);
    for (const token of tokens) {
      if (value === token) score += 12;
      else if (wordSet.has(token)) score += 8;
      else if (token.length >= 3 && value.includes(token)) score += 4;
      else if (words.some(w => tokenFuzzyMatches(token, w))) score += 6;
    }
  }
  return score;
}
function extractUrls(text = '') {
  return [...String(text || '').matchAll(/https?:\/\/[^\s<>"']+/gi)].map(m => m[0].replace(/[),.!?;]+$/g, ''));
}
function isFacebookLink(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && (u.hostname === 'facebook.com' || u.hostname.endsWith('.facebook.com') || u.hostname === 'fb.watch');
  } catch (_) { return false; }
}
function splitForMessenger(text, limit) {
  const parts = []; let rest = String(text);
  while (rest.length > limit) {
    let cut = rest.lastIndexOf('\n', limit);
    if (cut < limit * 0.5) cut = rest.lastIndexOf(' ', limit);
    if (cut < limit * 0.5) cut = limit;
    parts.push(rest.slice(0, cut).trim()); rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}
function stripMessengerMarkdown(text = '') {
  return String(text || '')
    .replace(/\*\*([^*\n]+?)\*\*/g, '$1')
    .replace(/(^|\s)__([^_\n]+?)__(?=\s|$|[.,!?।])/g, '$1$2')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\*\*/g, '');
}
function normalizeMessengerLinks(text = '') {
  return stripMessengerMarkdown(String(text || ''))
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/gi, (match, label, url) => {
      const cleanLabel = String(label || '').trim(), cleanUrl = String(url || '').trim();
      if (!cleanLabel || cleanLabel === cleanUrl) return cleanUrl;
      return `${cleanLabel}: ${cleanUrl}`;
    })
    .replace(/^\s*[-*]\s+(https?:\/\/\S+)\s*$/gim, '$1')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
function extractStructuredObject(raw) {
  const source = String(raw || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  try { const direct = JSON.parse(source); if (direct && typeof direct === 'object') return direct; } catch (_) {}
  const start = source.indexOf('{');
  if (start < 0) return null;
  let depth = 0, inString = false, escaped = false;
  for (let i = start; i < source.length; i++) {
    const ch = source[i];
    if (inString) { if (escaped) escaped = false; else if (ch === '\\') escaped = true; else if (ch === '"') inString = false; continue; }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) {
      try { const value = JSON.parse(source.slice(start, i + 1)); return value && typeof value === 'object' ? value : null; } catch (_) { return null; }
    }
  }
  return null;
}
function salvageStructuredFields(raw) {
  const s = String(raw || '');
  const grab = key => {
    const m = s.match(new RegExp('"' + key + '"\\s*:\\s*("(?:[^"\\\\]|\\\\.)*"|null|[0-9.]+)', 'i'));
    if (!m) return undefined;
    try { return JSON.parse(m[1]); } catch (_) { return undefined; }
  };
  const reply = grab('reply'), productId = grab('productId'), imageDescription = grab('imageDescription'), confidence = grab('confidence'), imageMatchStatus = grab('imageMatchStatus');
  if (reply === undefined && productId === undefined && imageMatchStatus === undefined) return null;
  return { reply, productId, imageDescription, confidence, imageMatchStatus };
}

// -----------------------------------------------------------------------------
// Product Categories (Headlight-Safe Order & Strict Switch Detection)
// -----------------------------------------------------------------------------
const PRODUCT_CATEGORY_RULES = [
  {
    key: 'angelwings',
    label: 'Angel Wings',
    pattern: /(?:angel\s*(?:s\s*)?wings?|angle\s*wings?|wings?\s*light|eagle\s*light|dana\s*light|এঞ্জেল\s*উইংস?|এনেজল\s*উইংস?|এন্জেল\s*উইংস?|এনজেল\s*উইংস?|এঙ্গেল\s*উইংস?|অ্যাঞ্জেল\s*উইংস?|এঞ্জল\s*উইংস?|এঞ্জেলউইং|এনেজল|ডানা\s*লাইট|ঈগল\s*লাইট|ইগল\s*লাইট)/i
  },
  {
    key: 'headlight',
    label: 'Headlight',
    pattern: /(?:head\s*(?:lights?|lamps?)|headlights?|headlamps?|হেড\s*(?:লাইট|ল্যাম্প)|হ্যাড\s*লাইট|হেডলাইট|হেল্ডলাইট|\bh\s*4\b|এইচ\s*[৪4]|প্রজেক্টর\s*হেড|প্রজেকশন\s*(?:লাইট|হেড)|t9\s*h4)/i
  },
  {
    key: 'foglight',
    label: 'Fog Light',
    pattern: /(?:fog\s*(?:lights?|lamps?)|foglights?|foglamps?|ফগ\s*(?:লাইট|ল্যাম্প)|ফোগ\s*(?:লাইট|ল্যাম্প)|ফক\s*(?:লাইট|ল্যাম্প)|ফগলাইট|স্পট\s*লাইট|স্পটলাইট|spotlight|(?:5|৫|12|১২)\s*(?:lens|লেন্স))/i
  }
];
const STRICT_FOGLIGHT_RE = /(?:fog\s*(?:lights?|lamps?)|foglights?|foglamps?|ফগ\s*(?:লাইট|ল্যাম্প)?|ফোগ\s*(?:লাইট|ল্যাম্প)?|ফক\s*(?:লাইট|ল্যাম্প)|ফগলাইট|(?:5|৫|12|১২)\s*(?:lens|লেন্স))/i;

function detectCategoryKeys(text = '') {
  const t = normalizeText(text);
  const keys = PRODUCT_CATEGORY_RULES.filter(rule => rule.pattern.test(t)).map(rule => rule.key);
  if (keys.length) return keys;
  const sk = banglaSkeleton(t);
  if (/(?:এনজল|উইঙস|ডন লইট|ইগল লইট)/.test(sk)) return ['angelwings'];
  if (/(?:হডলইট|হড লইট|পরজকটর|পরজকসন)/.test(sk)) return ['headlight'];
  if (/(?:ফগ লইট|সপটলইট|(?:5|12)\s*লনস)/.test(sk)) return ['foglight'];
  return [];
}
function getCategoryLabel(key) { return PRODUCT_CATEGORY_RULES.find(r => r.key === key)?.label || key; }
function getExplicitProductCategoryIntent(text = '') { return detectCategoryKeys(text)[0] || null; }

function isStrongCategorySwitch(text = '', currentCategory = null) {
  const t = normalizeText(text);
  if (!t) return null;
  if (PRODUCT_CATEGORY_RULES[0].pattern.test(t)) return currentCategory === 'angelwings' ? null : 'angelwings';
  if (PRODUCT_CATEGORY_RULES[1].pattern.test(t)) return currentCategory === 'headlight' ? null : 'headlight';
  if (STRICT_FOGLIGHT_RE.test(t)) return currentCategory === 'foglight' ? null : 'foglight';
  return null;
}

function getProductCategoryKey(product) {
  if (!product) return null;
  const primaryText = [product.name, product.category, product.model].filter(Boolean).join(' ');
  const primaryKeys = detectCategoryKeys(primaryText);
  if (primaryKeys.length) return primaryKeys[0];
  const secondaryText = [
    product.brand,
    ...(Array.isArray(product.aliases) ? product.aliases : []),
    ...(Array.isArray(product.tags) ? product.tags : []),
    ...(Array.isArray(product.keywords) ? product.keywords : [])
  ].filter(Boolean).join(' ');
  return detectCategoryKeys(secondaryText)[0] || null;
}

// -----------------------------------------------------------------------------
// Catalog-Verified Universal vs Non-Universal Fitment & Out-of-Catalog Detection
// -----------------------------------------------------------------------------
function isProductUniversalFitment(product, faqs = []) {
  if (!product) return { universal: false, reason: 'No product', voltageRange: null, hasBracket: false, hasTape: false, noSwitchInBox: false };
  const specsText = (Array.isArray(product.specifications) ? product.specifications : [])
    .map(s => (s && typeof s === 'object') ? Object.values(s).join(' ') : String(s || '')).join(' ');
  const featuresText = (Array.isArray(product.features) ? product.features : []).join(' ');
  const kwText = [...(Array.isArray(product.keywords) ? product.keywords : []), ...(Array.isArray(product.tags) ? product.tags : [])].join(' ');
  const linkedFaqText = (faqs || [])
    .filter(f => String(f?.productId || '') === String(product.id))
    .map(f => `${f.question || ''} ${f.answer || ''}`).join(' ');
  const fullText = [product.name, product.shortDescription, product.description, specsText, featuresText, kwText, linkedFaqText].filter(Boolean).join(' ');
  const norm = bnToEnDigits(fullText).toLowerCase();

  const voltageMatch = norm.match(/(\d{1,2}\s*v\s*[-–—]\s*\d{2}\s*v\s*(?:dc)?|\d{1,2}\s*ভোল্ট\s*থেকে\s*\d{2}\s*ভোল্ট)/i);
  const voltageRange = voltageMatch ? voltageMatch[1].toUpperCase() : null;
  const hasBracket = /ব্র্যাকেট|bracket|নাট|বল্ট|বোল্ট|nut|bolt|ক্ল্যাম্প|clamp/i.test(fullText);
  const hasTape = /ডাবল\s*সাইডেড\s*টেপ|double\s*sided\s*tape/i.test(fullText);
  const noSwitchInBox = /সুইচ\s*থাকবে\s*না|আলাদা\s*সুইচ\s*থাকে\s*না/i.test(fullText);

  if (typeof product.universal === 'boolean') {
    return {
      universal: product.universal,
      reason: product.universal ? 'Catalog marked universal' : 'Catalog marked socket/model specific',
      voltageRange, hasBracket, hasTape, noSwitchInBox
    };
  }

  const requiresDedicatedSocket = /(?:সকেট\s*টাইপ\s*:\s*h4|h4\s*dedicated\s*plug|hs1|হ্যালোজেন\s*সকেটে|বিল্ট-ইন\s*সিলড)/i.test(norm);
  const hasUniversalClaim = /(?:universal|ইউনিভার্সাল|সব\s*(?:মোটরসাইকেল|বাইক|ধরনের\s*মোটরসাইকেল)|প্রায়\s*সব\s*ধরণের\s*মোটরসাইকেল|12v\s*[-–]\s*80v|9v\s*(?:[-–]|থেকে)\s*45v)/i.test(norm);

  const universal = !requiresDedicatedSocket && hasUniversalClaim;
  return {
    universal,
    reason: universal ? 'Universal DC fitment in catalog specs' : (requiresDedicatedSocket ? 'Requires H4/HS1 socket' : 'Check model compatibility'),
    voltageRange, hasBracket, hasTape, noSwitchInBox
  };
}

function buildSmartUniversalCustomizationReply(product, vehicleText = '', tone = {}, opts = {}) {
  const isEnglish = tone?.script === 'english';
  const fit = isProductUniversalFitment(product, opts.faqs || []);
  const name = shortProductName(product);
  const volt = fit.voltageRange || (getProductCategoryKey(product) === 'angelwings' ? '9V–45V DC' : '12V–80V DC');
  const unit = Number(product?.price);
  const hasPrice = Number.isFinite(unit) && unit > 0;
  const delivery = opts.delivery || {};
  const isFree = typeof opts.isFreeDelivery === 'function' ? opts.isFreeDelivery(product) : (product?.freeDelivery === true);
  const inside = Number(delivery.insideGazipur ?? 50);
  const outside = Number(delivery.outsideGazipur ?? 100);

  if (isEnglish) {
    const mount = fit.hasTape
      ? 'It comes with mounting brackets/screws and double-sided tape so you can mount it on the handle, bumper, or frame easily.'
      : (fit.hasBracket ? 'It includes a mounting bracket with nuts & bolts so you can install it cleanly without cutting main wiring.' : '');
    const pricePart = hasPrice
      ? (isFree ? `Price: ${unit} BDT (Free nationwide home delivery).` : `Price: ${unit} BDT (Delivery: ${inside} BDT inside Gazipur -> total ${unit + inside} BDT, ${outside} BDT outside -> total ${unit + outside} BDT).`)
      : '';
    return `Yes! ${name} is completely Universal (${volt}), so it fits almost any bike, scooter, e-bike, van, auto, CNG, car, or pickup with a 12V/24V DC battery supply.\n${mount} (Note: No separate on/off switch is included in the box; connecting via a switch/harness keeps wiring safe.)\n${pricePart}`.trim();
  }

  const mountTip = fit.hasTape
    ? 'বক্সের সাথেই ফিটিংয়ের জন্য নাট-বোল্ট, ক্ল্যাম্প ও ডাবল সাইডেড টেপ দেওয়া থাকে—তাই মূল তার না কেটে হ্যান্ডেল, বাম্পার বা বডির সুবিধাজনক জায়গায় সহজেই কাস্টমাইজ করে সেট করতে পারবেন।'
    : (fit.hasBracket
      ? 'বক্সের সাথেই মাউন্টিং ব্র্যাকেট, নাট ও বোল্ট দেওয়া থাকে—মূল ওয়্যারিং না কেটে আলাদা অন-অফ সুইচ বা হারনেস দিয়ে বাইক, ভ্যান বা গাড়ির সুবিধাজনক জায়গায় সহজেই ফিটিং করতে পারবেন (বক্সের সাথে আলাদা সুইচ থাকে না)।'
      : 'এটি ১২V ব্যাটারি সংযোগে সহজেই কাস্টমাইজ করে সেট করা যায়।');

  const priceBlock = hasPrice
    ? (isFree
      ? `মূল্য: ${unit} টাকা (সারাদেশে ফ্রি হোম ডেলিভারি ✅, ক্যাশ অন ডেলিভারি)।`
      : `মূল্য: ${unit} টাকা | ডেলিভারি: গাজীপুরে ${inside} টাকা (মোট ${unit + inside} টাকা), বাইরে ${outside} টাকা (মোট ${unit + outside} টাকা)—ক্যাশ অন ডেলিভারি।`)
    : '';

  return [
    `জ্বি ভাই, ${name} সম্পূর্ণ ইউনিভার্সাল (${volt})—যেহেতু আপনার বাহনে ১২V/২৪V ডিসি ব্যাটারি লাইন আছে, তাই যেকোনো বাইক, স্কুটার, ই-বাইক, ভ্যান, অটো, সিএনজি, কার বা পিকআপে অনায়াসে ফিট হবে।`,
    mountTip,
    priceBlock
  ].filter(Boolean).join('\n');
}

const OUT_OF_CATALOG_PATTERNS = [
  { label: 'হর্ন (Horn)', re: /(?:^|\s)(?:horn|হর্ন|হর্ণ|প্যাঁপু|বাঁশি)(?=$|\s|[.,?!।])/i },
  { label: 'হেলমেট (Helmet)', re: /(?:^|\s)(?:helmet|হেলমেট)(?=$|\s|[.,?!।])/i },
  { label: 'ইন্ডিকেটর / সিগন্যাল লাইট', re: /(?:indicator|ইন্ডিকেটর|সিগন্যাল\s*লাইট|ব্লিঙ্কার|blinker)/i },
  { label: 'টেইল / ব্রেক লাইট', re: /(?:tail\s*light|brake\s*light|back\s*light|টেইল\s*লাইট|ব্রেক\s*লাইট|ব্যাক\s*লাইট)/i },
  { label: 'H7 / H1 / H11 / BA20D বাল্ব', re: /\b(?:h1|h3|h7|h8|h9|h11|hb3|hb4|9005|9006|ba20d|p15d|hs5)\b|এইচ\s*[১৩৭৮৯]|বিএ\s*২০/i },
  { label: 'ভিন্ন লেন্সের ফগ লাইট (যেমন ২/৩/৪/৬/৯ লেন্স)', re: /(?:2|3|4|6|7|8|9|10|16|২|৩|৪|৬|৭|৮|৯|১০|১৬)\s*(?:lens|লেন্স)/i },
  { label: 'টায়ার / রিম লাইট', re: /(?:tyre|tire|rim\s*light|টায়ার|টায়ার|রিম\s*লাইট|চাকার\s*লাইট)/i },
  { label: 'চেইন / লুব / ইঞ্জিন অয়েল', re: /(?:chain\s*lube|engine\s*oil|মবিল|ইঞ্জিন\s*অয়েল|ইঞ্জিন\s*অয়েল|চেইন\s*স্প্রে)/i },
  { label: 'আলাদা সুইচ / রিলে / হোল্ডার / লক / মিটার / লুকিং গ্লাস', re: /(?:looking\s*glass|side\s*mirror|লুকিং\s*গ্লাস|সাইড\s*মিরর|ডিস্ক\s*লক|disc\s*lock|gps\s*tracker|জিপিএস\s*ট্র্যাকার|ব্যাটারি\s*চার্জার|battery\s*charger)/i }
];

function detectOutOfCatalogProductRequest(text = '', products = [], faqs = []) {
  const t = normalizeText(bnToEnDigits(text));
  if (!t) return null;
  if (detectCategoryKeys(t).length > 0) return null;
  for (const rule of OUT_OF_CATALOG_PATTERNS) {
    if (rule.re.test(t)) {
      const matchedCatalog = (products || []).some(p => scoreRecord(t, p, ['name', 'aliases', 'keywords', 'tags']) >= 18);
      if (!matchedCatalog) return { outOfCatalog: true, requestedItem: rule.label };
    }
  }
  return null;
}

function buildOutOfCatalogTextReply(requestedItem = '', tone = {}) {
  const isEnglish = tone?.script === 'english';
  if (isEnglish) {
    return `Sorry, ${requestedItem || 'this item'} is currently not available in our shop/catalog. We only supply the automobile & bike LED lighting items listed in our catalog. Let us know if you need info on any of those!`;
  }
  const itemText = requestedItem ? `${requestedItem} ` : 'এই পণ্যটি ';
  return `দুঃখিত ভাই, ${itemText}বর্তমানে আমাদের শপে বা ক্যাটালগে নেই। আমরা শুধুমাত্র আমাদের ক্যাটালগে থাকা নির্দিষ্ট বাইক ও গাড়ির এলইডি লাইটগুলোই সরবরাহ করি। ক্যাটালগের কোনো লাইট সম্পর্কে জানতে চাইলে নাম লিখে জানাতে পারেন 😊`;
}

// -----------------------------------------------------------------------------
// Customer Tone, Language & Shop Location Helpers (Catalog-Driven)
// -----------------------------------------------------------------------------
function detectCustomerTone(text = '') {
  const raw = String(text || '').normalize('NFKC').trim();
  const hasBangla = /[\u0980-\u09ff]/.test(raw);
  const hasLatin = /[a-zA-Z]/.test(raw);
  const t = normalizeText(raw);

  let script = 'bangla';
  if (hasBangla) {
    script = 'bangla';
  } else if (hasLatin) {
    const banglishHits = /\b(?:vai|bhai|vaiya|bhaijan|koto|dam|daam|prise|taka|tk|lagbe|lagbo|hobe|hoba|nibo|nebo|kinbo|kinte|nite|ache|ase|ace|kothay|kivabe|kibhabe|kemne|aita|eita|eta|ota|chobi|sob|shob|gadi|gari|bhalo|valo|kom|korbo|koren|kora|korte|din|den|dao|chai|cai|cacchi|dhonnobad|accha|thik|soho|shoho|er|ta|ti|te|amar|amader|apnar|apnara|kono|jabe|lagano|bosbe|parbo|parbe|nai|ji|jii|ekta|akta|duita|lagte|pare|keno|ki|na)\b/i.test(t);
    script = banglishHits ? 'banglish' : 'english';
  }

  let register = 'friendly_bhai';
  if (/বাজে|প্রতারণা|ফালতু|বিরক্ত|মিথ্যা|কেন\s*এত\s*দেরি|হুদায়|ফাউ|scam|fraud|fake|worst|useless|angry/i.test(t)) {
    register = 'frustrated';
  } else if (/\bsir\b|স্যার|আপনারা\s*কি|আপনাদের\s*(?:শপ|দোকান|পণ্য)|অনুগ্রহ/i.test(t)) {
    register = 'formal_sir';
  } else if (raw.length <= 24 && !/[?？].{15,}/.test(raw)) {
    register = 'short_direct';
  } else if (raw.length >= 45 || /ওয়াট|লুমেন|ভোল্ট|সকেট|কুলিং|ফ্যান|ফিটিং|কনভার্ট|AC|DC|warranty|spec|lumen|watt/i.test(raw)) {
    register = 'detailed_curious';
  }

  const label = `${script}/${register}`;
  return { script, register, label };
}

function isShopLocationQuestion(text = '') {
  const t = normalizeText(text);
  if (!t || extractAddress(text) || extractPhone(text)) return false;
  if (/^(?:আমার\s*ঠিকানা|ঠিকানা\s*:|address\s*:)/i.test(t)) return false;
  return /(?:where\s+(?:are\s+you|is\s+(?:your|the)\s+(?:shop|store|office|showroom|location))|your\s+location|shop\s+location|store\s+location|pickup\s+location|(?:শপ|দোকান|শোরুম|অফিস|লোকেশন|ঠিকানা)(?:টা|টি)?\s*(?:কোথায়|কই|কোন\s*জায়গায়)|কোথায়\s*(?:অবস্থিত|আপনাদের\s*(?:শপ|দোকান|অফিস)|এসে\s*(?:নিতে|নেওয়া|দেখা))|shop\s*kothay|kothay\s*(?:ace|ase|ache)|location\s*(?:kothay|koi|please|plz)?|সরাসরি\s*এসে\s*(?:নিতে|নেওয়া)\s*পারব)/i.test(t);
}

function buildShopLocationReply(tone = {}, activeProduct = null, activeCategory = null, opts = {}) {
  const isEnglish = tone?.script === 'english';
  const products = Array.isArray(opts.products) ? opts.products : [];
  const delivery = opts.delivery || {};
  const inside = Number(delivery.insideGazipur ?? 50);
  const outside = Number(delivery.outsideGazipur ?? 100);
  const checkFree = typeof opts.isFreeDelivery === 'function' ? opts.isFreeDelivery : (p => Boolean(p?.freeDelivery));

  const targetProd = activeProduct || (activeCategory ? products.find(p => getProductCategoryKey(p) === activeCategory) : null);
  const prodName = targetProd ? shortProductName(targetProd) : null;
  const prodPrice = targetProd?.price;
  const isFree = targetProd ? checkFree(targetProd) : false;

  if (isEnglish) {
    let tail = 'Let me know if you need any further details!';
    if (activeCategory === 'headlight' || getProductCategoryKey(targetProd) === 'headlight') {
      const delivEn = isFree ? 'FREE nationwide home delivery' : `home delivery (${inside} BDT inside Gazipur / ${outside} BDT nationwide)`;
      tail = `For ${prodName || 'our H4 LED Mini Projector Headlight'}${prodPrice ? ` (${prodPrice} BDT with ${delivEn})` : ''}, let me know your bike or car model so I can check exact H4 fitment for you! 🏍️`;
    } else if (activeCategory === 'foglight') {
      tail = 'For our universal fog lights, let me know if it is for a bike/small vehicle or a car/pickup if you want help choosing the lens!';
    } else if (activeCategory === 'angelwings') {
      const awProd = targetProd || products.find(p => getProductCategoryKey(p) === 'angelwings');
      const awPrice = awProd?.price ? ` (${awProd.price} BDT/pair)` : '';
      tail = `For Angel Wings${awPrice}, we have White, Red, and Blue in stock—let me know which color you prefer!`;
    }
    return `We are located in Bhabanipur, Joydebpur, Gazipur. Since we operate online, we offer Cash on Delivery home delivery all across Bangladesh (you can also pick up directly after confirming with us).\n\n${tail}`;
  }

  let tail = 'আর কোনো তথ্য জানার থাকলে জিজ্ঞেস করতে পারেন 😊';
  if (activeCategory === 'headlight' || getProductCategoryKey(targetProd) === 'headlight') {
    const delivBn = isFree
      ? 'সারাদেশে ফ্রি হোম ডেলিভারি ✅'
      : `ডেলিভারি গাজীপুরে ${inside} টাকা ও বাইরে ${outside} টাকা`;
    tail = `${prodName || 'H4 LED মিনি প্রজেক্টর হেডলাইট'}${prodPrice ? `-এর দাম ${prodPrice} টাকা (${delivBn})` : ''}। আপনার বাইক বা গাড়ির মডেল নাম্বারটা জানালে সরাসরি ফিট হবে কি না এখনই চেক করে দিতে পারি 🏍️`;
  } else if (activeCategory === 'foglight') {
    tail = 'আমাদের ফগ লাইটগুলো ইউনিভার্সাল (১২V–৮০V DC)—কিসের জন্য নেবেন জানালে সঠিক লেন্সের তথ্য দিতে পারি 😊';
  } else if (activeCategory === 'angelwings') {
    const awProd = targetProd || products.find(p => getProductCategoryKey(p) === 'angelwings');
    const awPrice = awProd?.price ? ` (${awProd.price} টাকা জোড়া)` : '';
    tail = `এঞ্জেল উইংস${awPrice}-এর সাদা, লাল ও নীল কালার স্টকে আছে—আপনি কোন কালারটি নিতে চাচ্ছেন?`;
  }
  return `আমাদের ঠিকানা: ভাওয়াল গড়, ভবানীপুর, জয়দেবপুর, গাজীপুর। আমরা সারাদেশে ক্যাশ অন ডেলিভারিতে হোম ডেলিভারি দিয়ে থাকি (অগ্রিম লাগে না, চাইলে গাজীপুর লোকেশনে এসেও নিতে পারবেন)।\n\n${tail}`;
}

// -----------------------------------------------------------------------------
// Consultative Sales Helpers (Catalog-Driven Prices & Free Delivery)
// -----------------------------------------------------------------------------
function buildHeadlightBenefitsSnippet(product = null) {
  if (product) {
    const specs = Array.isArray(product.specifications) ? product.specifications : [];
    const watt = specs.find(s => /watt|পাওয়ার/i.test(String(s))) || '60W';
    const lumen = specs.find(s => /lumen|ব্রাইটনেস/i.test(String(s))) || '8000 Lumens';
    const feats = Array.isArray(product.features) && product.features.length ? product.features.slice(0, 3).join(', ') : '';
    if (feats) return `${shortProductName(product)} (${watt}, ${lumen})—${feats}।`;
  }
  return 'এই H4 মিনি প্রজেক্টর হেডলাইটে লেজার স্পটলাইট প্রজেক্টর লেন্স থাকায় আলো না ছড়িয়ে সামনের রাস্তায় নিখুঁত ফোকাস দেয়—বিপরীত ড্রাইভারের চোখে ধাঁধা লাগে না। সাথে আছে সাইলেন্ট কুলিং ফ্যান, ওয়াটারপ্রুফ অ্যালুমিনিয়াম বডি ও ৪০০ দিনের রিপ্লেসমেন্ট ওয়ারেন্টি।';
}

function isPriceBargainObjection(text = '') {
  const t = normalizeText(text);
  return /(?:দাম|টাকা|প্রাইস|price|rate)\s*(?:কি\s*)?(?:একটু\s*)?(?:কমানো|কম\s*রাখা|কম\s*হবে|কমাতে|কমায়ে|কমিয়ে|কমাবেন|বেশি|বেশী)|(?:একটু|কিছু)\s*(?:কম\s*(?:রাখা|রাখেন|হবে|হবেনা|নেওয়া)|ডিসকাউন্ট|ছাড়|ছাড়)|ডিসকাউন্ট\s*(?:আছে|হবে|পাওয়া|পাব|দিবেন)|দাম\s*ফিক্সড|দাম(?:টা)?\s*অনেক\s*বেশি|komano\s*jabe|kom\s*(?:hobe|rakha|rakhben)|discount|last\s*price|fixed\s*price/i.test(t);
}

function buildPriceBargainReply(tone = {}) {
  if (tone?.script === 'english') {
    return 'Sir, our price is fixed from the beginning so we cannot lower it. We import directly from China (never source locally), while other sellers sell the same item at almost double the price. You also get replacement warranty and can test it on a 12V line in front of the deliveryman before paying.';
  }
  return 'ভাইজান, আমাদের দাম পূর্ব থেকেই নির্ধারিত (Fixed), তাই কমানো সম্ভব না। আমরা সরাসরি চায়না থেকে নিজেরাই ইমপোর্ট করি—লোকাল মার্কেট থেকে কোনো মাল সোর্স করি না।\nঅন্যান্য সেলাররা এই একই মানের লাইট প্রায় দ্বিগুণ দামে বিক্রি করে, কিন্তু আমরা সরাসরি ইমপোর্টার হওয়ায় একদম সর্বনিম্ন দামে দিচ্ছি। সাথে পাচ্ছেন রিপ্লেসমেন্ট ওয়ারেন্টি ও ডেলিভারিম্যানের সামনে ১২V লাইনে জ্বালিয়ে চেক করে নেওয়ার সুবিধা।';
}

function extractVehicleTypePreference(text = '') {
  const t = normalizeText(text);
  if (!t) return null;
  if (/\b(?:car|private\s*car|pickup|truck|bus|jeep|suv|microbus|hiace)\b|প্রাইভেট\s*কার|প্রাইভেটকার|পিকআপ|ট্রাক|জিপ|মাইক্রোবাস|বড়\s*গাড়ি|বড়\s*গাড়ী|চার\s*চাকা|(?:^|\s)(?:কার|বাস)(?:ের|ে|টা|টি|গুলো)?(?=$|\s|[.,?!।])/i.test(t)) {
    return 'car_big';
  }
  if (/\b(?:bike|motorbike|motorcycle|scooter|ebike|e-bike|cng|auto|rickshaw|van)\b|বাইক(?:ের|ে|টা|টি|গুলো)?|মোটরসাইকেল|মটরসাইকেল|স্কুটার|ই-?বাইক|সিএনজি|অটো(?:\s*রিক্সা|\s*রিকশা)?|মিশুক|ভ্যান|ইজিবাইক|ছোট\s*গাড়ি|ছোট\s*গাড়ি/i.test(t)) {
    return 'bike_small';
  }
  if (/(?:^|\s)(?:গাড়ি|গাড়ী|গাড়ি|vehicle)(?:র|তে|টা|টি|ের|ে)?(?=$|\s|[.,?!।])/i.test(t)) {
    return 'generic_vehicle';
  }
  return null;
}

function extractAngelWingsColor(text = '') {
  const t = normalizeText(text);
  if (!t) return null;
  const hasWhite = /\bwhite\b|সাদা|হোয়াইট|হোয়াইট/i.test(t);
  const hasRed = /\bred\b|লাল|রেড/i.test(t);
  const hasBlue = /\bblue\b|নীল|ব্লু/i.test(t);
  const count = [hasWhite, hasRed, hasBlue].filter(Boolean).length;
  if (count !== 1) return null;
  if (hasWhite) return 'সাদা (White)';
  if (hasRed) return 'লাল (Red)';
  return 'নীল (Blue)';
}

function isUniversal12VFitmentQuestion(text = '', activeCategory = null) {
  if (!['foglight', 'angelwings'].includes(activeCategory)) return false;
  const t = normalizeText(text);
  if (/(?:দাম|মূল্য|price|কত\s*টাকা|কতো|বিল|bill|delivery|ডেলিভারি)/i.test(t)) return false;
  return /(?:ফিট|ফিটিং|লাগবে|লাগানো\s*যাবে|লাগাতে\s*পারব|চলবে|সাপোর্ট|সেট\s*হবে|বসবে|সব\s*(?:বাইক|গাড়ি|গাড়িতে|ভ্যান|অটো)|১২\s*ভোল্ট|12\s*v|fit|universal|support|compatible|হবে\s*কি|হবে\s*না|যাবে\s*কি)/i.test(t)
    || Boolean(activeCategory === 'angelwings' && extractVehicleTypePreference(t));
}

function formatProductShortPriceAndDelivery(p, delivery = {}, isFreeFn = null) {
  if (!p) return '';
  const unit = Number(p.price);
  if (!Number.isFinite(unit)) return shortProductName(p);
  const isFree = typeof isFreeFn === 'function' ? isFreeFn(p) : (p.freeDelivery === true);
  const inside = Number(delivery?.insideGazipur ?? 50);
  const outside = Number(delivery?.outsideGazipur ?? 100);
  if (isFree) return `${shortProductName(p)} (${unit} টাকা, সারাদেশে ফ্রি হোম ডেলিভারি ✅)`;
  return `${shortProductName(p)} (${unit} টাকা, ডেলিভারি গাজীপুরে ${inside} টাকা -> মোট ${unit + inside} টাকা ও বাইরে ${outside} টাকা -> মোট ${unit + outside} টাকা)`;
}

function buildUniversal12VFitmentReply(activeCategory, customerState = {}, opts = {}) {
  const products = Array.isArray(opts.products) ? opts.products : [];
  const faqs = Array.isArray(opts.faqs) ? opts.faqs : [];
  const delivery = opts.delivery || {};
  const isFreeFn = opts.isFreeDelivery || (p => Boolean(p?.freeDelivery));

  if (activeCategory === 'angelwings') {
    const aw = products.find(p => getProductCategoryKey(p) === 'angelwings');
    const smart = aw ? buildSmartUniversalCustomizationReply(aw, '', {}, { faqs, delivery, isFreeDelivery: isFreeFn }) : '';
    const colorQ = customerState?.preferredColor
      ? `\nআপনার পছন্দের ${customerState.preferredColor} কালারটি স্টকে আছে।`
      : `\nএতে সাদা, লাল ও নীল—এই ৩টি কালার আছে। আপনার কোন কালারটি পছন্দ?`;
    return `${smart || 'জ্বি ভাই, এঞ্জেল উইংস লাইটটি সম্পূর্ণ ইউনিভার্সাল (৯V–৪৫V DC)—সব বাইক, স্কুটার, ই-বাইক, সিএনজি ও অটোতে সহজেই ফিট হয়।'}${colorQ}`;
  }

  const activeFog = opts.activeProduct && getProductCategoryKey(opts.activeProduct) === 'foglight' ? opts.activeProduct : null;
  if (activeFog) {
    return buildSmartUniversalCustomizationReply(activeFog, '', {}, { faqs, delivery, isFreeDelivery: isFreeFn });
  }

  const fogProds = products.filter(p => getProductCategoryKey(p) === 'foglight' && String(p.stockStatus || '').toUpperCase() !== 'OUT_OF_STOCK');
  const fogSummary = fogProds.map(p => formatProductShortPriceAndDelivery(p, delivery, isFreeFn)).join('\n• ');
  const vehQ = customerState?.vehicleCategory
    ? ''
    : '\nআপনি এটি বাইক/ছোট গাড়ি নাকি কার/পিকআপের জন্য নিতে চাচ্ছেন জানালে সঠিক লেন্সের বিস্তারিত জানিয়ে দেব।';
  return `জ্বি ভাই, ক্যাটালগ অনুযায়ী আমাদের ফগ লাইটগুলো সম্পূর্ণ ইউনিভার্সাল (১২V–৮০V DC)—বাইক, স্কুটার, ই-বাইক, ভ্যান, অটো, সিএনজি, কার বা পিকআপ যেখানেই ১২V/২৪V ডিসি ব্যাটারি লাইন আছে সব গাড়িতেই সহজে ফিট হয়। বক্সের সাথেই মাউন্টিং ব্র্যাকেট ও নাট-বোল্ট থাকে, তাই মূল তার না কেটে আলাদা সুইচ/হারনেস দিয়ে সহজেই ইনস্টল করা যায় (বক্সের সাথে আলাদা সুইচ থাকে না)।${fogSummary ? '\n• ' + fogSummary : ''}${vehQ}`;
}

// -----------------------------------------------------------------------------
// Catalog Grounding Validator (Checks Live Prices AND Free-Delivery Status)
// -----------------------------------------------------------------------------
function isCatalogGroundedReply(replyText = '', products = [], faqs = [], catalogExtras = {}, options = {}) {
  const raw = String(replyText || '').normalize('NFKC').trim();
  const minLen = options.source === 'admin_reply' ? 8 : 15;
  if (!raw || raw.length < minLen || raw.length > 900) return false;
  if (/\[HANDOVER_REQUIRED\]|বুঝতে সমস্যা হচ্ছে|প্রশ্নটা বুঝতে|শনাক্ত করতে পারিনি|প্রতিনিধির কাছে হস্তান্তর|অর্ডারের তথ্য পেয়েছি|প্রতিনিধি শীঘ্রই যোগাযোগ করবেন/i.test(raw)) {
    return false;
  }

  const digitsPhones = bnToEnDigits(raw).match(/(?:\+?88[\s-]?)?01[3-9](?:[\s-]?\d){8}/g) || [];
  for (const ph of digitsPhones) {
    const clean = ph.replace(/\D/g, '').slice(-11);
    if (clean !== '01884332067' && clean !== '09611042598') return false;
  }

  const allowedUrls = new Set();
  for (const p of products || []) {
    for (const u of [...(p?.media?.images || []), ...(p?.media?.videos || [])]) allowedUrls.add(String(u).trim());
  }
  for (const u of extractUrls(raw)) {
    if (!allowedUrls.has(u) && !isFacebookLink(u)) return false;
  }

  const delivIn = Number(catalogExtras?.delivery?.insideGazipur ?? 50);
  const delivOut = Number(catalogExtras?.delivery?.outsideGazipur ?? 100);
  const validPrices = new Set([0, delivIn, delivOut]);
  for (const p of products || []) {
    const pr = Number(p?.price);
    if (!Number.isFinite(pr) || pr <= 0) continue;
    for (let q = 1; q <= 5; q++) {
      validPrices.add(pr * q);
      validPrices.add(pr * q + delivIn);
      validPrices.add(pr * q + delivOut);
    }
  }

  const normalizedNums = bnToEnDigits(raw).replace(/,/g, '');
  const moneyMatches = [
    ...normalizedNums.matchAll(/(\d{2,6})\s*(?:টাকা|tk\b|taka\b|bdt\b|৳)/gi),
    ...normalizedNums.matchAll(/(?:৳|bdt|tk)\s*(\d{2,6})/gi)
  ];
  for (const m of moneyMatches) {
    const val = Number(m[1]);
    if (!validPrices.has(val)) return false;
  }

  const claimsFreeDelivery = /(?:ফ্রি|ফ্রী)\s*(?:হোম\s*)?ডেলিভারি|free\s*(?:home\s*)?delivery/i.test(raw)
    && !/(?:ফ্রি|ফ্রী)\s*(?:হোম\s*)?ডেলিভারি\s*(?:নেই|না|নয়|নয়)|কোনো\s*ফ্রি\s*ডেলিভারি\s*নেই|free\s*delivery\s*(?:is\s*)?not\s*available/i.test(raw);
  if (claimsFreeDelivery) {
    const checkFree = typeof options.isFreeDelivery === 'function'
      ? options.isFreeDelivery
      : (p => p?.freeDelivery === true);
    if (options.product) {
      if (!checkFree(options.product)) return false;
    } else if (!(products || []).some(checkFree)) {
      return false;
    }
  }

  return true;
}

// -----------------------------------------------------------------------------
// Orders, Billing, Phone & Address Parsing
// -----------------------------------------------------------------------------
const MAX_ORDER_QTY = 50;
const BANGLISH_ORDER_RE = /\border\s*(?:korte|korbo|kori|dibo|dite|nibo|nite|chai|cai|cacchi|chacchi|chacci|chaichi|korchi|dilam)\b|\b(?:nibo|nebo|kinbo|kinte\s*chai|kinte\s*cai|nite\s*chai|nite\s*cai|nite\s*cacchi|kinte\s*cacchi)\b|অর্ডার\s*(?:করতে\s*)?(?:চাচ্ছি|চাইছি)|(?:নিতে|কিনতে)\s*(?:চাচ্ছি|চাইছি)|অর্ডার\s*(?:দিব|দিবো|দেব|দিচ্ছি)/i;
const HOWTO_WORDS_RE = /(?:কিভাবে|কীভাবে|কিভাবেই|কোথায়|কোথা\s*থেকে|kivabe|kibhabe|ki\s*vabe|kemne|kemon\s*kore|how\s+(?:to|can|do|should)|where\s+(?:can|to|do))/i;
const ORDER_WORDS_RE = /(?:অর্ডার|order|ordar|কিনতে|কিনব|কিনবো|কিনি|কেনা|kinbo|kinte|নিতে|নিব|নিবো|buy|purchase)/i;
const EXPLICIT_ORDER_WORD_RE = /অর্ডার|\border\b|\bordar\b/i;
const VEHICLE_TYPE_RESPONSE_RE = /(?:বাইক|মোটরসাইকেল|মটরসাইকেল|গাড়ি|গাড়ি|গাড়ী|কার|প্রাইভেট\s*কার|পিকআপ|ট্রাক|বাস|জিপ|স্কুটার|সিএনজি|অটো|ভ্যান|ই-?বাইক|মিশুক|bike|motorcycle|motorbike|car|pickup|truck|bus|jeep|scooter|cng|auto|van)(?:ের|র|ে|তে|টা|টি)?\s*(?:জন্য|জন্যে)\s*(?:নিব|নেব|নিবো|নিতে\s*চাই|নিতে\s*চাচ্ছি|কিনব|কিনতে\s*চাই|লাগবে)?/i;
const COLOR_ONLY_RESPONSE_RE = /^(?:ভাই(?:জান)?\s*)?(?:সাদা|লাল|নীল|white|red|blue)(?:\s*(?:কালার|রং|color|টা|টি))?(?:\s*(?:নিব|নেব|নিবো|নিতে\s*চাই|নিতে\s*চাচ্ছি|পছন্দ|লাগবে|দেন|দিন))?$/i;

function isExplicitOrderIntent(text = '') {
  const t = normalizeText(text);
  if (/\b(?:korbo|nibo|nebo|kinbo|dibo)\s*na\b|\bna\s*(?:korbo|nibo|nebo)\b/i.test(t)) return false;
  if (/(?:করব|করবো|কিনব|কিনবো|নেব|নিব|নিতে)\s*না|অর্ডার\s*(?:করব|করবো)?\s*না|not\s+(?:buy|order)|don't\s+(?:buy|order)|do not\s+(?:buy|order)/i.test(t)) return false;
  if (/কিভাবে|কীভাবে|কোথায়|কোথা\s*থেকে|how\s+(?:to|can|do)|where\s+(?:can|to|do)/i.test(t) && !/(?:করতে\s*চাই|করে\s*দিন|কনফার্ম|পাঠিয়ে\s*দিন)/i.test(t)) return false;
  if (!EXPLICIT_ORDER_WORD_RE.test(t)) {
    if (VEHICLE_TYPE_RESPONSE_RE.test(t) || COLOR_ONLY_RESPONSE_RE.test(t) || looksLikeQuestion(t) || BD_PLACE_RE.test(t)) return false;
  }
  return BANGLISH_ORDER_RE.test(t) || /\b(i want to order|place my order|order this|i will buy|i want to buy|confirm my order|i want this|send it to me)\b|অর্ডার\s*করতে\s*চাই|অর্ডার\s*করব|অর্ডার\s*করবো|অর্ডার\s*দিন|পাঠিয়ে\s*দিন|অর্ডার\s*করে\s*দিন|অর্ডার\s*দিতে\s*চাই|অর্ডার\s*কনফার্ম|কিনতে\s*চাই|কিনব|কিনবো|নিতে\s*চাই|নিব|নেব|কিনে\s*নেব|কিনে\s*নিব/i.test(t);
}
function isHowToOrderQuestion(text = '') {
  const t = normalizeText(text);
  return HOWTO_WORDS_RE.test(t) && ORDER_WORDS_RE.test(t);
}
function isYes(text = '') { return /^(?:জি\s*)?(?:হ্যাঁ|হ্যা|হা|জি|জ্বি|রাজি|সম্মতি|সম্মতি দিচ্ছি|ঠিক আছে|করুন|দেন|অবশ্যই|yes|yeah|yep|y|ok|okay|sure|i agree|agree)(?:\s*(?:জি|ভাই|করুন|দেন|please))?$/i.test(simpleReply(text)); }
function isNo(text = '') { return /^(?:না|nah|nope|no|n|থাক|রাজি নই|সম্মতি নেই|করবেন না|করব না|করবো না|নিবো না|নেব না|কিনব না|কিনবো না|অর্ডার করব না|অর্ডার করবো না|লাগবে না|দরকার নেই|no thanks|not now|don't|do not)(?:\s|$)/i.test(simpleReply(text)); }

const PHONE_RE = /(?<!\d)(?:\+?88[\s-]?(?:0[\s-]?)?|0)1[3-9](?:[\s-]?\d){8}(?!\d)/;
function extractPhone(text = '') {
  const m = bnToEnDigits(String(text || '').normalize('NFKC')).match(PHONE_RE);
  if (!m) return null;
  const digits = m[0].replace(/\D/g, '');
  const local = digits.startsWith('88') ? digits.slice(2) : digits;
  return /^01[3-9]\d{8}$/.test(local) ? local : null;
}
function stripPhones(text = '') {
  const original = String(text || '').normalize('NFKC'), converted = bnToEnDigits(original);
  const globalRe = new RegExp(PHONE_RE.source, 'g');
  let out = '', last = 0;
  for (const m of converted.matchAll(globalRe)) { out += original.slice(last, m.index) + ' '; last = m.index + m[0].length; }
  return (out + original.slice(last)).replace(/\s+/g, ' ').trim();
}
function looksLikeQuestion(text = '') {
  const t = normalizeText(text);
  if (/[?？]/.test(String(text))) return true;
  if (/(?:^|\s)(?:কি|কী|কত|কতো|কেমন|কীভাবে|কিভাবে|কোথায়|কখন|কেন|কোন|কোনটা|where|what|how|why|when|which)(?:\s|$)/.test(t)) return true;
  return /মোট\s*বিল|বিল\s*(?:কত|কতো)|ডেলিভারি\s*চার্জ|দাম\s*(?:কত|কতো)|(?:কত|কতো)\s*টাকা|(?:কত|কতো)\s*(?:হবে|পড়বে|পরবে)|\bprice\b|\bbill\b|delivery\s*charge|how\s*much|total\s*cost|পাওয়া\s*যাবে|হবে\s*কি|যাবে\s*কি|আছে\s*কি|ফিট\s*হবে|লাগবে\s*কি/i.test(t);
}
const BD_PLACES_BN = ['ঢাকা','গাজীপুর','নারায়ণগঞ্জ','নরসিংদী','মানিকগঞ্জ','মুন্সিগঞ্জ','মুন্সীগঞ্জ','কিশোরগঞ্জ','টাঙ্গাইল','ফরিদপুর','গোপালগঞ্জ','মাদারীপুর','শরীয়তপুর','রাজবাড়ী','চট্টগ্রাম','কক্সবাজার','কুমিল্লা','ব্রাহ্মণবাড়িয়া','চাঁদপুর','ফেনী','নোয়াখালী','লক্ষ্মীপুর','খাগড়াছড়ি','রাঙ্গামাটি','রাঙামাটি','বান্দরবান','রাজশাহী','নাটোর','নওগাঁ','চাঁপাইনবাবগঞ্জ','পাবনা','সিরাজগঞ্জ','বগুড়া','বগুড়া','জয়পুরহাট','খুলনা','বাগেরহাট','সাতক্ষীরা','যশোর','ঝিনাইদহ','মাগুরা','নড়াইল','কুষ্টিয়া','চুয়াডাঙ্গা','মেহেরপুর','বরিশাল','ভোলা','পটুয়াখালী','পিরোজপুর','ঝালকাঠি','বরগুনা','সিলেট','মৌলভীবাজার','হবিগঞ্জ','সুনামগঞ্জ','রংপুর','দিনাজপুর','গাইবান্ধা','কুড়িগ্রাম','লালমনিরহাট','নীলফামারী','ঠাকুরগাঁও','পঞ্চগড়','ময়মনসিংহ','জামালপুর','নেত্রকোণা','শেরপুর','মিরপুর','উত্তরা','ধানমন্ডি','সাভার','টঙ্গী','আশুলিয়া','মোহাম্মদপুর','বাড্ডা','যাত্রাবাড়ী','গুলশান','বনানী','মতিঝিল','রামপুরা','খিলগাঁও','বসুন্ধরা','কেরানীগঞ্জ','ভবানীপুর','জয়দেবপুর','কোনাবাড়ি','শ্রীপুর','কালিয়াকৈর'];
const BD_PLACES_EN = ['dhaka','gazipur','narayanganj','narsingdi','tangail','chattogram','chittagong','sylhet','rajshahi','khulna','barisal','barishal','rangpur','mymensingh','comilla','cumilla','bogra','bogura','jessore','jashore','cox\'s bazar','mirpur','uttara','dhanmondi','savar','tongi','ashulia','mohammadpur','badda','jatrabari','gulshan','banani','motijheel'];
const BD_PLACE_RE = new RegExp(`${BD_PLACES_BN.join('|')}|\\b(?:${BD_PLACES_EN.join('|')})\\b`, 'i');
const ADDRESS_LANDMARK_RE = /(উপজেলা|থানা|গ্রাম|রোড|\broad\b|বাসা|বাড়ি|বাড়ী|ওয়ার্ড|\bward\b|লেন|\blane\b|মহল্লা|বাজার|হাউজ|\bhouse\b|ব্লক|\bblock\b|সেক্টর|\bsector\b|পোস্ট\s*অফিস|ইউনিয়ন|\bunion\b|ডাকঘর|মোড়|পাড়া|সড়ক|এভিনিউ|\bavenue\b|ফ্ল্যাট|\bflat\b|এলাকা|স্টেশন|চৌরাস্তা)/i;

function cleanAddress(value) {
  return String(value || '').trim()
    .replace(/[\s,،:;-]*(?:মোবাইল(?:\s*(?:নম্বর|নাম্বার|নং))?|ফোন(?:\s*(?:নম্বর|নাম্বার|নং))?|নম্বর|নাম্বার|mobile(?:\s*(?:number|no\.?))?|phone(?:\s*(?:number|no\.?))?|number|cell)[\s:：-]*$/i, '')
    .replace(/[।.!?,]+$/, '').trim().slice(0, 220);
}
function extractAddress(text = '') {
  const original = String(text || '').normalize('NFKC').trim();
  if (!original) return null;
  const hadPhone = Boolean(extractPhone(original));
  const t = stripPhones(original);
  if (t.length < 5) return null;
  const strong = t.match(/(?:ঠিকানা|address)\s*[:：-]?\s*(.{5,220})/i);
  if (strong) return cleanAddress(strong[1]);
  if (looksLikeQuestion(t)) return null;
  const weak = t.match(/(?:বাসা|বাড়ি|বাড়ী|গ্রাম|রোড|থানা|উপজেলা|জেলা|এলাকা|এলাকার নাম)\s*[:：-]\s*(.{5,220})/i);
  if (weak) return cleanAddress(weak[1]);
  const parts = t.split(/[,،\n]/).map(x => x.trim()).filter(Boolean);
  const hasPlace = BD_PLACE_RE.test(t), hasLandmark = ADDRESS_LANDMARK_RE.test(t);
  if (t.length >= 10 && hasPlace && (hasLandmark || parts.length >= 2 || hadPhone || /[0-9০-৯]/.test(t))) return cleanAddress(t);
  if (t.length >= 12 && hasLandmark && (parts.length >= 2 || /[0-9০-৯]/.test(t))) return cleanAddress(t);
  return null;
}
function isBillingQuestion(text = '') {
  const t = normalizeText(bnToEnDigits(text));
  if (/মোট|সর্বমোট|বিল(?:িং)?(?:\s|$)|invoice|\bbill\b|\btotal\b|grand total|সব মিলিয়ে|quantity|পরিমাণ|(?:কত|কতো)\s*(?:টাকা\s*)?(?:পড়বে|পরবে|আসবে)|টি\s*কিনলে|(?:\d+|এক|দুই|তিন|চার|পাঁচ)\s*(?:পিস|টা|টি|pcs|pieces)\s*(?:নিলে|কিনলে|লাগলে)|মিলাই|মিলিয়ে|মিলায়ে|(?:ডেলিভারি|কুরিয়ার)\s*(?:চার্জ|খরচ)?\s*(?:সহ|সাথে|যোগ|ধরে)|(?:সহ|সাথে)\s*(?:ডেলিভারি|কুরিয়ার)|delivery\s*(?:charge\s*)?(?:soho|shoho|include|included|including|with)/i.test(t)) return true;
  if (BD_PLACE_RE.test(t) && /(?:দাম|কত|কতো|নিব|নিবো|নিতে|পাঠালে|ডেলিভারি|price|cost|bill)/i.test(t)) return true;
  return false;
}
const WORD_NUMBERS = {
  'এক': 1, 'একটা': 1, 'একটি': 1, 'one': 1, 'single': 1,
  'দুই': 2, 'দুইটা': 2, 'দুইটি': 2, 'দুটি': 2, 'দুটো': 2, 'two': 2,
  'তিন': 3, 'তিনটা': 3, 'তিনটি': 3, 'three': 3,
  'চার': 4, 'চারটা': 4, 'চারটি': 4, 'four': 4,
  'পাঁচ': 5, 'পাচ': 5, 'পাঁচটা': 5, 'পাঁচটি': 5, 'five': 5,
  'ছয়': 6, 'ছয়টা': 6, 'six': 6
};
function extractQuantity(text = '', product = null) {
  const t = bnToEnDigits(String(text || '').normalize('NFKC'));
  const unit = '(?:পিস|পিছ|টি|টা|খানা|সেট|pcs?|pieces?|sets?)(?![\\p{L}\\p{M}])';
  const patterns = [
    new RegExp('(?:পরিমাণ|quantity|qty)\\s*[:=]?\\s*(\\d{1,3})(?!\\d)'.normalize('NFKC'), 'iu'),
    new RegExp(('(?<![\\d.,])(\\d{1,3})\\s*' + unit).normalize('NFKC'), 'iu')
  ];
  for (const re of patterns) {
    const m = t.match(re);
    if (m) { const n = Number(m[1]); if (Number.isInteger(n) && n >= 1 && n <= 999) return n; }
  }
  const pairMatch = t.match(/(?<![\d.,])(\d{1,2})\s*(?:জোড়া|জোড়|pairs?)(?![\p{L}\p{M}])/iu);
  if (pairMatch) {
    const pairs = Number(pairMatch[1]);
    if (Number.isInteger(pairs) && pairs >= 1 && pairs <= 50) {
      const soldAsPair = product && /১\s*জোড়া|জোড়া|pair/i.test(`${product.name || ''} ${product.shortDescription || ''}`);
      return soldAsPair ? pairs : pairs * 2;
    }
  }
  const wordMatch = t.match(/(?:^|\s)(একটা|একটি|দুইটা|দুইটি|দুটি|দুটো|তিনটা|তিনটি|চারটা|চারটি|পাঁচটা|পাঁচটি|ছয়টা|one|two|three|four|five|six|single)(?=$|\s|[.,!?।])|(?:^|\s)(এক|দুই|তিন|চার|পাঁচ|পাচ|ছয়)\s*(?:পিস|পিছ|টি|টা|খানা|সেট|জোড়া)/iu);
  if (wordMatch) {
    const w = (wordMatch[1] || wordMatch[2] || '').toLowerCase();
    if (/জোড়া/.test(wordMatch[0]) && WORD_NUMBERS[w]) {
      const soldAsPair = product && /১\s*জোড়া|জোড়া|pair/i.test(`${product.name || ''} ${product.shortDescription || ''}`);
      return soldAsPair ? WORD_NUMBERS[w] : WORD_NUMBERS[w] * 2;
    }
    if (WORD_NUMBERS[w]) return WORD_NUMBERS[w];
  }
  return null;
}
function getDeliveryFee(addressOrText = '', deliveryConfig = null) {
  const inside = Number(deliveryConfig?.insideGazipur ?? 50);
  const outside = Number(deliveryConfig?.outsideGazipur ?? 100);
  const t = normalizeText(addressOrText);
  if (!t) return null;
  if (/গাজীপুর|gazipur|ভবানীপুর|জয়দেবপুর|টঙ্গী|কোনাবাড়ি|শ্রীপুর|কালিয়াকৈর/.test(t)) return inside;
  return outside;
}
function shortProductName(p) {
  const n = String(p?.name || '').replace(/[\u200b-\u200d\u2060\ufeff]/g, '').trim();
  const first = n.split(/[,(\/]/)[0].trim();
  return first.length >= 3 ? first : n;
}
function buildSmartBillReply(product, quantity, deliveryFee, opts = {}) {
  const unit = Number(product?.price), name = shortProductName(product);
  if (!product || !Number.isFinite(unit) || unit < 0 || String(product.price ?? '').trim() === '') return `দুঃখিত, ${name || 'এই পণ্য'}-এর নির্ভরযোগ্য মূল্য ক্যাটালগে নেই, তাই সঠিক বিল হিসাব করা যাচ্ছে না।`;
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_ORDER_QTY) return `কতটি নিতে চান, সংখ্যাটি নিশ্চিত করে জানাবেন? (১ থেকে ${MAX_ORDER_QTY}-এর মধ্যে)`;
  const subtotal = unit * quantity;
  const lines = [
    `পণ্য: ${name}${opts.preferredColor ? ` (${opts.preferredColor})` : ''}`,
    quantity === 1 ? `মূল্য: ${unit} টাকা` : `মূল্য: ${unit} টাকা × ${quantity} = ${subtotal} টাকা`
  ];
  if (deliveryFee === null) {
    const inside = Number(opts.delivery?.insideGazipur ?? 50);
    const outside = Number(opts.delivery?.outsideGazipur ?? 100);
    lines.push(`হোম ডেলিভারি চার্জ: গাজীপুরের ভেতরে ${inside} টাকা, বাইরে সারাদেশে ${outside} টাকা`);
    lines.push(`সর্বমোট: ${subtotal + inside} টাকা (গাজীপুরের ভেতরে) / ${subtotal + outside} টাকা (বাইরে)`);
  } else if (deliveryFee === 0) {
    lines.push('হোম ডেলিভারি চার্জ: ফ্রি ✅');
    lines.push(`সর্বমোট: ${subtotal} টাকা`);
  } else {
    lines.push(`হোম ডেলিভারি চার্জ: ${deliveryFee} টাকা`);
    lines.push(`সর্বমোট: ${subtotal + deliveryFee} টাকা`);
  }
  lines.push('(ক্যাশ অন ডেলিভারি—অগ্রিম কোনো টাকা লাগবে না, হাতে পেয়ে চেক করে টাকা দেবেন)');
  if (opts.assumedQuantity && quantity > 1) lines.push(`(পরিমাণ ${quantity}টি ধরা হয়েছে)`);
  return lines.join('\n');
}

// -----------------------------------------------------------------------------
// Vehicle Fitment Database & Matching (Headlight H4 Specific)
// -----------------------------------------------------------------------------
const VEHICLE_FITMENT_DATA = String.raw`BAJAJ~Pulsar 150 (Single Disc / Twin-Dual Disc / Neon / SD / 2021 / 2023)~Pulsar 150;Bajaj Pulsar 150;Pulsar 150 SD;Pulsar 150 Neon;Pulsar 150 Single Disc;Pulsar 150 Twin Disc;Pulsar 150 Dual Disc;Pulsar 150 2021;Pulsar 150 2023;পালসার 150~2001-2026~149 CC~H4 / HS1~Direct Plug-and-Play (DC Conversion Required)~আপনার Pulsar 150-টি কি V1 (পুরোনো), Single Disc, Twin (Dual) Disc নাকি ২০২১/২০২৩ মডেল? সঠিক ভার্সনটা জানালে আরও নিশ্চিত হয়ে বলতে পারব~\b(?:v1|single|twin|dual|neon|sd|2021|2023)\b
BAJAJ~Pulsar 125 / Pulsar NS125~Pulsar 125;Pulsar NS125;NS 125;পালসার 125~2019-2026~124.4 CC~H4 / HS1~Direct Plug-and-Play
BAJAJ~Pulsar 135 LS~Pulsar 135;Pulsar 135 LS;পালসার 135~2010-2018~135 CC~H4~Direct Plug-and-Play
BAJAJ~Pulsar 180 / 180 Neon / 220 / 220F (All Models / 2021 / 2023)~Pulsar 180;Bajaj Pulsar 180;Pulsar 180 Neon;Pulsar 220;Bajaj Pulsar 220;Pulsar 220F;220F Halogen;Pulsar 180 2021;Pulsar 180 2023;Pulsar 220 2021;Pulsar 220 2023;Pulsar 220F 2021;Pulsar 220F 2023;পালসার 180;পালসার 220~2002-2023~178.6-220 CC~H4~Direct Plug-and-Play~আপনার Pulsar-টি কত সালের মডেল — ২০২১, ২০২৩ নাকি অন্য কোনো সাল? সালটা জানালে ফিটমেন্ট আরও নিশ্চিত করে বলতে পারব~\b(?:19|20)\d\d\b
BAJAJ~Discover 100 / 100M / 100T~Discover 100;Discover 100M;Discover 100T;ডিসকভার 100;ডিসকভার 100m;ডিসকভার 100t~2009-2020~94.3-102 CC~HS1 / H4~Direct Fit (DC Conversion Required)
BAJAJ~Discover 110~Discover 110;ডিসকভার 110~2018-2022~115.5 CC~HS1 / H4~Direct Plug-and-Play
BAJAJ~Discover 125 / 125 ST / Disc~Discover 125;Discover 125 ST;Discover 125 Disc;ডিসকভার 125~2004-2026~124.5 CC~HS1 / H4~Direct Plug-and-Play
BAJAJ~Discover 135 Disc~Discover 135;Discover 135 Disc;ডিসকভার 135~2007-2012~134.2 CC~H4~Direct Plug-and-Play
BAJAJ~Discover 150 / 150F / 150S~Discover 150;Discover 150F;Discover 150S;ডিসকভার 150~2010-2016~144.8 CC~H4~Direct Plug-and-Play
BAJAJ~Platina 100 / ES / Comfortec~Platina 100;Platina ES;Platina Comfortec;প্লাটিনা 100~2006-2026~99.3 CC~HS1 / H4~Direct Fit (DC Conversion Required)
BAJAJ~Platina 110 H-Gear / ES~Platina 110;Platina 110 H-Gear;Platina 110 ES;প্লাটিনা 110~2019-2026~115.4 CC~HS1 / H4~Direct Plug-and-Play
BAJAJ~CT 100 / CT 100 ES / CT 110~CT 100;CT 100 ES;CT 110;বাজাজ CT 100~2003-2026~99.3-115 CC~HS1 / H4~Direct Fit (DC Conversion Required)
BAJAJ~Avenger 150 / 160 / 220 Street~Avenger 150;Avenger 160;Avenger 160 Street;Avenger 220;Bajaj Avenger 220;অ্যাভেঞ্জার 150;অ্যাভেঞ্জার 220~2016-2026~150-220 CC~H4~Direct Plug-and-Play
BAJAJ~V15 / V12~Bajaj V15;Bajaj V12;V15;V12~2016-2020~124.5-149.5 CC~H4~Direct Plug-and-Play
YAMAHA~FZ V1 / FZ-S V1~Yamaha FZ V1;FZ V1;FZ-S V1;FZS V1;ইয়ামাহা FZ V1;এফজেডএস ভি১~2008-2015~153 CC~H4~Direct Plug-and-Play (DC Conversion Required)
YAMAHA~FZ V2 / FZ-S V2 / FZS V2 / FZER V2~Yamaha FZ V2;Yamaha FZS V2;Yamaha FZ-S V2;FZ V2;FZ-S V2;FZS V2;FZS Version 2;FZ-S Version 2;FZER V2;FZ ER V2;ইয়ামাহা FZ V2;ইয়ামাহা FZS V2;এফজেডএস ভি২~2014-2021~149 CC~H4~Direct Plug-and-Play
YAMAHA~FAZER V1 / FAZER V2~Yamaha Fazer V1;Fazer V1;Fazer V2;FAZER V1;FAZER V2;ফেজার V1;ফেজার V2~2009-2020~149-153 CC~H4 (Dual)~Direct Plug-and-Play
YAMAHA~SZ-R 153 / SZ-RR V2~Yamaha SZ-R 153;SZ-R 153;SZ-RR V2;SZRR V2~2011-2021~149-153 CC~H4~Direct Plug-and-Play
YAMAHA~Saluto 125 / Disc~Yamaha Saluto 125;Saluto 125;Saluto;Saluto Disc~2016-2022~125 CC~H4 / HS1~Direct Plug-and-Play
YAMAHA~YBR 125 / Custom / YBX~Yamaha YBR 125;YBR 125;YBR Custom;YBX;Yamaha YBX~2011-2017~124 CC~H4~Direct Plug-and-Play
YAMAHA~Crux 106~Yamaha Crux 106;Crux 106;ক্রুক্স 106~2003-2014~106 CC~H4 / HS1~Direct Fit (DC Conversion Required)
YAMAHA~RayZR 113 / Alpha (Halogen Trim)~Yamaha RayZR 113;RayZR 113;RayZR;Ray ZR 113;Yamaha Alpha;Alpha Halogen~2016-2020~113 CC~HS1 / H4~Direct Plug-and-Play
TVS~Apache RTR 150 / Hyper Edge~TVS Apache RTR 150;Apache RTR 150;Apache Hyper Edge;Hyper Edge~2007-2012~149.7 CC~HS1 / H4~Direct Plug-and-Play
TVS~Apache RTR 160 2V (Single / Twin Disc)~TVS Apache RTR 160 2V;Apache RTR 160 2V;Apache 160 2V;Apache RTR 160 Single Disc;Apache RTR 160 Twin Disc;এপাচি ১৬০;অ্যাপাচি ১৬০ ২ভি~2008-2026~159.7 CC~H4 / HS1~Direct Plug-and-Play
TVS~Apache RTR 180 2V~TVS Apache RTR 180;Apache RTR 180 2V;Apache 180 2V;অ্যাপাচি ১৮০ ২ভি~2011-2019~177.4 CC~H4~Direct Plug-and-Play
TVS~Apache RTR 160 4V (Carb Halogen Trim)~Apache RTR 160 4V;TVS Apache 160 4V Carb;Apache 160 4V Halogen~2018-2020~159.7 CC~H4~Direct Fit
TVS~Metro 100 / KLS / ELS~TVS Metro 100;Metro 100;Metro KLS;Metro ELS;TVS Metro~2009-2026~99.7 CC~HS1 / H4~Direct Fit (DC Conversion Required)
TVS~Metro Plus 110 / RE~TVS Metro Plus 110;Metro Plus 110;TVS Metro Plus;Metro Plus;TVS Metro+ 110;Metro+ 110;Metro RE;মেট্রো প্লাস 110;টিভিএস মেট্রো প্লাস~2014-2026~109.7 CC~H4 / HS1~Direct Plug-and-Play (DC Recommended)
TVS~Stryker 125~TVS Stryker 125;Stryker 125~2016-2022~124.53 CC~H4~Direct Plug-and-Play
TVS~Radeon 110~TVS Radeon 110;Radeon 110~2019-2026~109.7 CC~H4~Direct Plug-and-Play
TVS~Star City / Star City Plus~TVS Star City;Star City Plus;TVS Star City Plus~2005-2020~99.7-109.7 CC~HS1 / H4~Direct Fit (DC Conversion Required)
TVS~Victor 110~TVS Victor 110;Victor 110~2016-2020~109.7 CC~H4 / HS1~Direct Plug-and-Play
TVS~XL 100 / Heavy Duty / i-Touch~TVS XL 100;XL 100 Heavy Duty;XL 100 i-Touch;XL100~2017-2026~99.7 CC~HS1 / H4~Direct Fit (DC Conversion Required)
TVS~Jupiter 110 / Wego 110~TVS Jupiter 110;Jupiter 110;Jupiter;TVS Wego 110;Wego 110;Wego;TVS Wego~2013-2022~109.7 CC~HS1 / H4~Direct Plug-and-Play
HONDA~CB Shine 125 / Shine SP~Honda CB Shine 125;CB Shine 125;Shine 125;Shine;Honda Shine SP;Shine SP;হোন্ডা শাইন 125~2012-2026~124.73 CC~H4~Direct Plug-and-Play
HONDA~CB Unicorn 150 / Unicorn 160~Honda CB Unicorn 150;CB Unicorn 150;Honda Unicorn 160;Unicorn 160;ইউনিকর্ন 150~2010-2021~149.2-162.7 CC~H4~Direct Plug-and-Play
HONDA~CB Trigger 150~Honda CB Trigger 150;CB Trigger 150;Honda Trigger 150~2013-2018~149.1 CC~H4~Direct Plug-and-Play
HONDA~CB Hornet 160R (Halogen Version)~Honda CB Hornet 160R;CB Hornet 160R;Hornet 160R;Hornet 160R Halogen;হোন্ডা হর্নেট ১৬০আর~2016-2019~162.7 CC~H4~Direct Plug-and-Play (DC Conversion Required)
HONDA~Livo 110 / Disc~Honda Livo 110;Livo 110;Honda Livo Disc;Livo Disc~2015-2026~109.19 CC~H4~Direct Plug-and-Play
HONDA~Dream Neo 110 / Dream 110 / CD 110~Honda Dream Neo 110;Dream Neo 110;Honda Dream 110;Dream 110;Honda CD 110;CD 110~2014-2026~109.19 CC~H4~Direct Plug-and-Play
HONDA~Dio 110 / Activa (Halogen Trim)~Honda Dio 110;Dio 110;Dio;Honda Activa;Activa;Activa Halogen;Honda Activa Halogen~2015-2020~109.2 CC~HS1 / H4~Direct Plug-and-Play
SUZUKI~Gixxer 150 / 155 / Monotone / SF (Halogen Carb)~Suzuki Gixxer 155;Suzuki Gixxer 150;Gixxer 155;Gixxer 150;Gixxer Monotone;Gixxer SF Halogen;Gixxer SF Carb;Gixxer SF;জিক্সার ১৫০;জিক্সার মনোটোন~2015-2019~154.9 CC~H4~Direct Plug-and-Play
SUZUKI~GSX 125~Suzuki GSX 125;GSX125~2020-2026~125 CC~H4~Direct Plug-and-Play
SUZUKI~GS150R~Suzuki GS150R;GS 150 R~2010-2016~149.5 CC~H4~Direct Plug-and-Play
SUZUKI~Hayate 110 / Hayate EP~Suzuki Hayate 110;Hayate 110;Hayate EP~2015-2022~113 CC~H4~Direct Plug-and-Play
SUZUKI~Slingshot 125~Suzuki Slingshot 125;Slingshot 125~2011-2015~124 CC~H4~Direct Plug-and-Play
SUZUKI~Access 125 / Let’s 110~Suzuki Access 125;Access 125;Suzuki Lets 110;Suzuki Let’s 110;Lets 110;Let’s 110~2014-2020~112.8-124 CC~HS1 / H4~Direct Plug-and-Play
HERO~Hero Hunk (150 / Matt Edition / DD / 2022)~Hero Hunk;Hunk;Hero Hunk 150;Hunk 150;Hunk Matt Edition;Hunk Matt;Hunk DD;Hunk 2022;হিরো হাঙ্ক;হিরো হান্ক;হাঙ্ক~2008-2026~149.2 CC~H4~Direct Plug-and-Play (DC Conversion Required if AC)~আপনার Hunk-টি কি ২০১০ সালের Hero Honda Hunk, নাকি পরের মডেল (Hero Hunk 150 / Matt Edition / DD)?~\b(?:honda|2010|150|matt|dd|2022)\b
HERO~Glamour 125 / BS4 / i3S~Hero Glamour 125;Glamour 125;Glamour BS4;Glamour i3S;হিরো গ্লামার~2006-2026~124.7 CC~H4 / HS1~Direct Plug-and-Play (DC Conversion Required)
HERO~Passion Pro / Passion XPro / XTec~Hero Passion Pro;Passion Pro;Passion XPro;Passion XTec;Passion Xtec~2010-2026~97.2-109.1 CC~H4 / HS1~Direct Plug-and-Play
HERO~Hero Splendor (Plus / Pro / xTec)~Hero Splendor;Splendor;Hero Splendor Plus;Splendor Plus;Hero Splendor Pro;Splendor Pro;Hero Splendor xTec;Splendor xTec;Splendor Plus xTec;Hero Splendor Plus xTec;হিরো স্প্লেন্ডার;স্প্লেন্ডার~2004-2026~97.2-109.1 CC~HS1 / H4~Direct Fit (DC Conversion Required)~আপনার Splendor-টি কোনটি — Plus, Pro, xTec নাকি iSmart 110 (i3S)? আর কত সালের মডেল?~\b(?:plus|pro|xtec|ismart|i3s)\b
HERO~HF Deluxe / Dawn~Hero HF Deluxe;HF Deluxe;Hero Dawn;Hero HF Dawn~2012-2026~97.2 CC~HS1 / H4~Direct Fit (DC Conversion Required)
HERO~Xtreme 150 / Xtreme Sports~Hero Xtreme 150;Xtreme 150;Hero Xtreme Sports;Xtreme Sports~2011-2019~149.2 CC~H4~Direct Plug-and-Play
HERO~Achiever 150~Hero Achiever 150;Achiever 150~2012-2019~149.1 CC~H4~Direct Plug-and-Play
HERO~Ignitor 125~Hero Ignitor 125;Ignitor 125~2018-2023~124.7 CC~H4~Direct Plug-and-Play
HERO~Pleasure 100 / Maestro Edge 110 (Halogen)~Hero Pleasure 100;Pleasure 100;Pleasure;Hero Maestro Edge 110;Maestro Edge 110;Maestro Edge 110 Halogen;Maestro Edge Halogen~2012-2020~102-110 CC~HS1 / H4~Direct Plug-and-Play
KTM~Duke 200 / Duke 390 (Halogen Model)~KTM Duke 200;Duke 200;KTM Duke 390;Duke 390;ডিউক ২০০;ডিউক ৩৯০~2012-2019~200-373 CC~H4~Direct Fit (Dust Cap Trim Needed)
RUNNER / OTHER~Turbo 125~Runner Turbo 125;Turbo 125;রানার টার্বো 125~2013-2026~124.8 CC~H4~Direct Plug-and-Play
RUNNER / OTHER~Knight Rider 150~Runner Knight Rider 150;Knight Rider 150~2017-2023~150 CC~H4~Direct Plug-and-Play
RUNNER / OTHER~Royal 110 / Cheeta 100~Runner Royal 110;Royal 110;Runner Cheeta 100;Cheeta 100;Runner Cheetah 100~2012-2026~100-110 CC~HS1 / H4~Direct Fit (DC Conversion Required)
RUNNER / OTHER~Bullet 100 / V2~Runner Bullet 100;Bullet 100;Runner Bullet V2;Bullet V2~2013-2026~100 CC~HS1 / H4~Direct Fit (DC Conversion Required)
RUNNER / OTHER~Skymate 110 / AD80S~Runner Skymate 110;Skymate 110;Runner AD80S;AD80S~2010-2026~85-110 CC~HS1 / H4~Direct Fit (DC Conversion Required)
RUNNER / OTHER~Keeway RKS 125 / RKS 150 / CBS~Keeway RKS 125;RKS 125;Keeway RKS 150;RKS 150;Keeway RKS CBS;RKS CBS~2015-2023~124.8-148 CC~H4~Direct Plug-and-Play
RUNNER / OTHER~Keeway Superlight 150 / K-Light 150/200~Keeway Superlight 150;Superlight 150;Keeway K-Light 150;K-Light 150;Keeway K-Light 200;K-Light 200~2016-2026~149.3-197 CC~H4~Direct Plug-and-Play
RUNNER / OTHER~Keeway Magnet 100~Keeway Magnet 100;Magnet 100~2016-2022~99 CC~HS1 / H4~Direct Plug-and-Play
RUNNER / OTHER~Lifan KPR 150 / KPR 165 (Halogen Carb)~Lifan KPR 150;KPR 150;Lifan KPR 165;KPR 165 Halogen;KPR 165 Carb~2015-2026~149-165 CC~H4~Direct Plug-and-Play
RUNNER / OTHER~Lifan Victor R 100 / KP Mini 150~Lifan Victor R 100;Victor R 100;Lifan KP Mini 150;KP Mini 150~2016-2024~100-150 CC~H4 / HS1~Direct Plug-and-Play
RUNNER / OTHER~Speeder Countryman 165~Speeder Countryman 165;Countryman 165~2018-2026~163.7 CC~H4~Direct Plug-and-Play
RUNNER / OTHER~Speeder FX 150~Speeder FX 150;FX 150~2017-2023~150 CC~H4~Direct Plug-and-Play
TOYOTA~Corolla X / G (E120 Chassis)~Toyota Corolla X;Corolla X;Corolla;Corolla X E120;Toyota Corolla G;Corolla G;Corolla G E120;Corolla E120~2000-2006~1500 CC~H4 Dual Filament~Direct Plug-and-Play
TOYOTA~Axio X-Grade (E140 & E160)~Toyota Axio X Grade;Axio X Grade;Axio E140;Axio E160;Axio;Toyota Axio~2006-2020~1500 CC~H4 Halogen~Direct Plug-and-Play
TOYOTA~Probox / Succeed~Toyota Probox;Probox;Toyota Succeed;Succeed~2002-2026~1300-1500 CC~H4 Halogen~Direct Plug-and-Play
TOYOTA~Premio / Allion (NZT240 Halogen Grade)~Toyota Premio;Premio;Premio NZT240;Toyota Allion;Allion;Allion NZT240~2001-2007~1500-1800 CC~H4 Halogen~Direct Mountable
TOYOTA~Vitz / Yaris (XP10 / XP90 Halogen)~Toyota Vitz;Vitz;Vitz XP10;Vitz XP90;Toyota Yaris;Yaris;Yaris XP10;Yaris XP90~1999-2010~1000-1300 CC~H4 Halogen~Direct Plug-and-Play
TOYOTA~TownAce / LiteAce Van~Toyota TownAce;TownAce;TownAce Van;Toyota LiteAce;LiteAce;LiteAce Van~2008-2026~1500 CC~H4 Halogen~Direct Fit
TOYOTA~HiAce Van (H200 Halogen Trim)~Toyota HiAce;HiAce;Toyota HiAce H200;HiAce H200 Halogen;HiAce Van~2004-2019~2000-2700 CC~H4 Halogen~Direct Plug-and-Play
SUZUKI~Alto (BD & Japanese HA25/HA36)~Suzuki Alto;Alto;Alto BD;Alto HA25;Alto HA36;Suzuki Alto HA25;Suzuki Alto HA36~2000-2026~660-1000 CC~H4 Halogen~Direct Plug-and-Play
SUZUKI~Wagon R (FX Trim)~Suzuki Wagon R;Wagon R;Wagon R FX;Wagon R FX Trim~2010-2026~660-1000 CC~H4 Halogen~Direct Plug-and-Play
SUZUKI~Swift (Halogen Trim)~Suzuki Swift;Swift;Swift Halogen~2005-2017~1200-1300 CC~H4 Halogen~Direct Plug-and-Play
HYUNDAI~Grand i10 / i10~Hyundai Grand i10;Grand i10;Hyundai i10;i10~2008-2020~1000-1200 CC~H4 Halogen~Direct Fit
HYUNDAI~Eon~Hyundai Eon;Eon~2012-2019~800-1000 CC~H4 Halogen~Direct Fit
NISSAN~Sunny / Sun FB15~Nissan Sunny;Sunny FB15;Nissan Sun FB15;Sun FB15~1998-2004~1300-1500 CC~H4 Halogen~Direct Fit
NISSAN~AD Van / NV150 AD~Nissan AD Van;AD Van;Nissan NV150 AD;NV150 AD~2006-2021~1200-1500 CC~H4 Halogen~Direct Plug-and-Play
TATA~Ace EX2 / Super Ace / Intra Pickup~Tata Ex2;Tata Ace Ex2;Ace Ex2;Tata Ace;Super Ace Ex2;Tata Ex2 Pickup;টাটা Ex2;টাটা এক্স২;টাটা পিকআপ;Ex2 পিকআপ~2010-2026~700-1400 CC (12V)~H4 Halogen~Direct Plug-and-Play
BAJAJ~Pulsar 150 V1 (Dual Disc / Single Disc)~Pulsar 150 V1;Bajaj Pulsar 150 V1;Pulsar V1;Pulsar 150 V1 Dual Disc;Pulsar 150 V1 Twin Disc;Pulsar 150 V1 Single Disc;Pulsar V1 Dual Disc;Pulsar V1 Single Disc;পালসার 150 V1;পালসার V1~~149 CC~H4 / HS1~Direct Plug-and-Play (DC Conversion Required)~~
HERO~Hero Honda Hunk (2010 Model)~Hero Honda Hunk;Hero Honda Hunk 2010;Hero Honda Hunk 2010 Model;Honda Hunk;Hunk 2010;Hunk 2010 Model;হিরো হোন্ডা হাঙ্ক;হিরো হোন্ডা হান্ক~2010~149.2 CC~H4~Direct Plug-and-Play~~
HERO~Hero Splendor iSmart 110 (i3S)~Hero Splendor iSmart 110;Splendor iSmart 110;Hero Splendor iSmart;Splendor iSmart;Hero iSmart 110;iSmart 110;Splendor i3S;Hero Splendor i3S;Splendor iSmart i3S;Splendor iSmart 110 i3S;হিরো স্প্লেন্ডার আইস্মার্ট;স্প্লেন্ডার আইস্মার্ট~2004-2026~97.2-109.1 CC~HS1 / H4~Direct Fit (DC Conversion Required)~~`.trim().split(/\r?\n/).map((line, index) => {
  const [brand, model, aliases, years, cc, socket, fitment, ask, specific] = line.split('~');
  let specificRe = null;
  if (specific && specific.trim()) { try { specificRe = new RegExp(specific.trim(), 'i'); } catch (_) { specificRe = null; } }
  return { id: index + 1, brand, model, aliases: String(aliases || '').split(';').filter(Boolean), years: String(years || '').trim(), cc: String(cc || '').trim(), socket: String(socket || '').trim(), fitment: String(fitment || '').trim(), ask: String(ask || '').trim(), specificRe };
});

const INCOMPATIBLE_HEADLIGHT_BIKES = [
  { name: 'Suzuki Gixxer FI ABS / Gixxer SF FI', re: /(?:gixxer|জিক্সার).*(?:fi|abs|250)|(?:fi|abs).*(?:gixxer|জিক্সার)/i },
  { name: 'Honda XBlade 160 / V2', re: /x\s*-?\s*blade|এক্স\s*ব্লেড|এক্সব্লেড/i },
  { name: 'Yamaha R15 V3 / V4 / R15M', re: /\br\s*15\s*(?:v\s*[34]|m)|আর\s*১৫\s*(?:ভি\s*[৩৪]|এম)/i },
  { name: 'Yamaha MT-15', re: /\bmt\s*-?\s*15\b|এমটি\s*১৫/i },
  { name: 'Yamaha FZ-S V3 / V4 / FZ-X', re: /\bfz\s*-?\s*s?\s*(?:v\s*[34]|fi\s*v\s*[34]|x)\b|এফজেড(?:এস)?\s*ভি\s*[৩৪]/i },
  { name: 'Bajaj Pulsar N160 / N250 / F250', re: /pulsar\s*[nf]\s*(?:160|250)|পালসার\s*[এনএফ]\s*(?:১৬০|২৫০)|\bn\s*160\b|\bn\s*250\b/i },
  { name: 'Hero Xtreme 160R / Thriller 160R / Hunk 150R', re: /(?:xtreme|thriller|এক্সট্রিম|থ্রিলার)\s*160|hunk\s*150\s*r/i },
  { name: 'Honda Hornet 2.0 / SP 160 / CBR 150R', re: /hornet\s*2\.?0|sp\s*160|cbr\s*150|cb\s*150\s*r/i },
  { name: 'TVS Apache RTR 160 4V (LED) / 200 4V (LED)', re: /apache.*(?:160\s*4v.*(?:led|bs6|fi|202[1-6])|200\s*4v)/i },
  { name: 'Lifan KPR 165 FI / KPR 165R FI (Projector LED)', re: /(?:lifan\s*)?kpr\s*165\s*r?\s*(?:e?fi|led)|লিফান\s*কেপিআর\s*১৬৫\s*এফআই/i }
];

function findIncompatibleHeadlightBike(text = '') {
  const t = bnToEnDigits(normalizeText(text));
  if (!t) return null;
  const hit = INCOMPATIBLE_HEADLIGHT_BIKES.find(item => item.re.test(t));
  return hit ? hit.name : null;
}

function buildIncompatibleHeadlightReply(bikeName, options = {}) {
  const base = `দুঃখিত ভাই, ${bikeName} বাইকটিতে কোম্পানি থেকে স্টক অবস্থায় বিল্ট-ইন সিলড LED হেডলাইট ইউনিট থাকে এবং এতে আলাদা কোনো H4 বাল্ব সকেট নেই—তাই আমাদের H4 LED মিনি প্রজেক্টর হেডলাইটটি সরাসরি লাগানো যাবে না।`;
  if (options && options.allowSuggestions === true && Array.isArray(options.products)) {
    const fogProds = options.products.filter(p => getProductCategoryKey(p) === 'foglight' && String(p.stockStatus || '').toUpperCase() !== 'OUT_OF_STOCK');
    if (fogProds.length) {
      return `${base}\nতবে আপনার বাইকের আলো বাড়াতে চাইলে ইউনিভার্সাল ${fogProds.map(p => `${shortProductName(p)} (${p.price} টাকা)`).join(' বা ')} ফিট করতে পারেন।`;
    }
  }
  return base;
}

function compactVehicleText(value = '') {
  return normalizeText(bnToEnDigits(value)).replace(/[^\p{L}\p{M}\p{N}]/gu, '');
}
function findVehicleCompatibility(text = '') {
  if (findIncompatibleHeadlightBike(text)) return null;
  const query = compactVehicleText(text);
  if (!query) return null;
  const hits = [];
  for (const row of VEHICLE_FITMENT_DATA) {
    const aliases = [...row.aliases, row.model, `${row.brand} ${row.model}`]
      .map(compactVehicleText).filter(alias => alias.length >= 4);
    const matched = aliases.filter(alias => query.includes(alias)).sort((a, b) => b.length - a.length)[0];
    if (matched) hits.push({ row, score: matched.length, matched });
  }
  hits.sort((a, b) => b.score - a.score);
  if (!hits.length) return null;
  if (hits.length > 1 && hits[0].score === hits[1].score && hits[0].row.id !== hits[1].row.id) return null;
  return hits[0].row;
}
function vehicleVariantSpecified(row, text) {
  if (!row || !row.specificRe) return true;
  return row.specificRe.test(normalizeText(bnToEnDigits(String(text || ''))));
}
const VEHICLE_FITMENT_HANDOFF_REPLY = 'আমাদের H4 LED মিনি প্রজেক্টর হেডলাইটটি ইউনিভার্সাল নয়—এটি যেকোনো 12V–24V (10V–80V) বাইক, গাড়ি বা পিকআপে লাগানো যাবে যদি গাড়িতে H4 / HS1 ৩-পিন সকেট থাকে এবং হেডলাইট হাউজিংয়ের ভেতরে ৩৭–৪৭ মিমি জায়গা থাকে (AC লাইন হলে মেকানিক দিয়ে DC করে নিলে সহজেই কাস্টমাইজ করে সেট করা যায়)।';
function describeVehicle(row, year) {
  const extra = year ? `${year} মডেল` : [row.years, row.cc].filter(Boolean).join(', ');
  return `${row.brand} ${row.model}${extra ? ` (${extra})` : ''}`;
}
function buildVehicleFitmentReply(row, year) {
  if (!row) return VEHICLE_FITMENT_HANDOFF_REPLY;
  const name = describeVehicle(row, year);
  const socket = row.socket ? `Socket: ${row.socket}` : '';
  if (/DC Conversion Required/i.test(row.fitment)) {
    const connection = /Direct Plug-and-Play/i.test(row.fitment) ? 'কনভার্সনের পরে Direct Plug-and-Play (তার কাটা ছাড়াই)' : 'Direct Fit';
    return `✅ আপনার ${name}-এর জন্য ${socket ? socket + '; ' : ''}${connection} ফিট হবে।\n⚠️ শুধু একটি বিষয়: লাইট লাগানোর আগে বাইকের AC লাইনকে DC-তে কনভার্ট করে নিতে হবে, এতে আলো একদম স্টেবল ও দীর্ঘস্থায়ী হবে।`;
  }
  if (/Dust Cap Trim/i.test(row.fitment)) {
    return `✅ আপনার ${name}-এ H4 সকেটে ফিট হবে (${socket ? socket + '; ' : ''}Direct Fit, বাইক DC হওয়ায় সরাসরি জ্বলবে)। শুধু পেছনে মিনি ফ্যানের কারণে রাবার ডাস্ট ক্যাপটি সামান্য কেটে অ্যাডজাস্ট করে নিতে হতে পারে।`;
  }
  if (/Direct Plug-and-Play/i.test(row.fitment)) return `✅ দারুণ! আপনার ${name}-এ আমাদের H4 হেডলাইট সরাসরি ফিট হবে (${socket ? socket + ', ' : ''}Direct Plug-and-Play; কোনো তার কাটা লাগবে না) 😊`;
  return `আপনার ${name} সম্পর্কে আমাদের তালিকায় ${socket ? socket + ' এবং ' : ''}fitment: ${row.fitment} উল্লেখ আছে।`;
}
function isVehicleHeadlightFitmentInquiry(currentText = '', recentContext = '', activeCategory = null) {
  if (activeCategory && activeCategory !== 'headlight') return false;
  const current = String(currentText || '').normalize('NFKC').trim();
  const context = `${String(recentContext || '').normalize('NFKC')}\n${current}`;
  const asksFitOrMatch = /(?:fit(?:s|ment)?|ফিট(?:িং)?|compatible|compatibility|will\s+it\s+fit|does\s+it\s+fit|match(?:es|ing)?|ম্যাচ|মিলবে|মিলে\s*কি|মিলবে\s*কি|হবে\s*কি|ফিট\s*হবে|লাগবে\s*কি|লাগানো\s*(?:যাবে|যায়|হবে)|বসবে|বসানো\s*যাবে|সেট\s*(?:হবে|করা\s*যাবে)|চলবে\s*(?:কি|না)|সাপোর্ট\s*(?:করবে|করে)|support\s*(?:it|my)|কাজ\s*করবে\s*কি|ব্যবহার\s*করা\s*যাবে)/i.test(current);
  const genericFitmentFollowup = /(?:এটা|এটি|ওটা|ওইটা|এইটা|সেটা|লাইটটা|হেডলাইটটা)\s*(?:(?:কি|কী)\s*)?(?:হবে|লাগবে|ফিট\s*হবে|মিলবে|লাগানো\s*যাবে)|(?:ফিট\s*হবে|হবে\s*কি|লাগবে\s*কি|মিলবে\s*কি|লাগানো\s*যাবে)/i.test(current)
    && !/(?:দাম|মূল্য|price|কত\s*টাকা|কতো|খরচ|বিল|bill|delivery|ডেলিভারি|quantity|পরিমাণ)/i.test(current);
  const mentionsPlugOrSocket = /(?:plug|প্লাগ|socket|সকেট|h\s*-?\s*4|hs\s*-?\s*1|3\s*-?\s*pin|৩\s*পিন|তিন\s*পিন)/i.test(current);
  const asksPlugMatch = mentionsPlugOrSocket && /(?:মিলবে|মিলে|ম্যাচ|match|fit|ফিট|হবে|লাগবে|সাপোর্ট|support|compatible|লাগানো)/i.test(current);
  const vehicleMentioned = /(?:বাইক|মোটরসাইকেল|bike|motorcycle|motorbike|গাড়ি|কার|\bcar\b|cng|সিএনজি|বাস|\bbus\b|ট্রাক|truck|ভ্যান|\bvan\b|পিকআপ|pickup|যানবাহন|vehicle|মডেল|\bmodel\b|discover|ডিসকভার|pulsar|পালসার|apache|অ্যাপাচি|yamaha|bajaj|\btvs\b|hero|honda|suzuki|gixxer|xblade|splendor|fz\s*\d*|r15|mt15|corolla|allion|premio|hiace|civic|alto|wagon\s*r|swift|nissan|toyota|mahindra|\btata\b|টাটা|ex2|ace|mitsubishi|duke|avenger|অ্যাভেঞ্জার|lifan|kpr)/i.test(context);
  const headlightContext = /(?:হেড\s*লাইট|হেডলাইট|head\s*light|headlight|headlamp|head\s*lamp|বাল্ব|bulb|projector|প্রজেক্টর|প্রজেকশন|plug|প্লাগ|socket|সকেট|h\s*-?\s*4|hs\s*-?\s*1|3\s*-?\s*pin|৩\s*পিন|তিন\s*পিন|ফিটমেন্ট)/i.test(context);
  const knownModelInContext = Boolean(findIncompatibleHeadlightBike(current) || findVehicleCompatibility(current) || findVehicleCompatibility(context));
  return (vehicleMentioned || knownModelInContext) && (headlightContext || knownModelInContext) && (asksFitOrMatch || asksPlugMatch || genericFitmentFollowup);
}
const VEHICLE_FAMILY_HINTS = [
  { key: 'pulsar', word: 'Pulsar', re: /pulsar|পালসার/i, ask: 'আপনার Pulsar-টি কোনটি — 125, 135, 150 (V1 / Single Disc / Twin Disc), N160, 180 নাকি 220? আর কত সালের মডেল?' },
  { key: 'splendor', word: 'Splendor', re: /splendor|স্প্লেন্ডার/i, ask: 'আপনার Splendor-টি কোনটি — Plus, Pro, xTec নাকি iSmart 110 (i3S)? আর কত সালের মডেল?' },
  { key: 'hunk', word: 'Hunk', re: /hunk|হাঙ্ক|হান্ক/i, ask: 'আপনার Hunk-টি কি ২০১০ সালের Hero Honda Hunk, নাকি পরের মডেল (Hero Hunk 150 / Matt Edition / DD)?' },
  { key: 'fz', word: 'FZ', re: /\bfz(?:s|er)?\b|fazer|ফেজার/i, ask: 'আপনার Yamaha FZ-টি কোনটি — FZ V1, FZ-S V2, FZ-S V3/V4 নাকি Fazer?' },
  { key: 'metro', word: 'Metro', re: /metro|মেট্রো/i, ask: 'আপনার TVS Metro-টি কোনটি — Metro 100 নাকি Metro Plus 110?' }
];
function findVehicleFamilyHint(text = '') {
  const t = String(text || '').normalize('NFKC');
  return VEHICLE_FAMILY_HINTS.find(h => h.re.test(t)) || null;
}
const MODEL_YEAR_RE = /(?<!\d)(19[89]\d|20[0-3]\d)(?!\d)/;
function extractModelYear(text = '') {
  const m = bnToEnDigits(String(text || '').normalize('NFKC')).match(MODEL_YEAR_RE);
  return m ? Number(m[1]) : null;
}
function isYearOnlyMessage(text = '') {
  const t = bnToEnDigits(normalizeText(text));
  if (!MODEL_YEAR_RE.test(t)) return false;
  return t.replace(MODEL_YEAR_RE, ' ').replace(/model|year|made|saal|sal|মডেল(?:ের|ে)?|সাল(?:ের|ে|র)?|বছর(?:ের)?|ইং|এর/gi, ' ').replace(/[\s.-]+/g, ' ').trim() === '';
}
function vehicleYearInRange(row, year) {
  const m = String(row?.years || '').match(/(\d{4})\s*-\s*(\d{4})|(\d{4})/);
  if (!m) return null;
  const from = Number(m[1] || m[3]), to = Number(m[2] || m[3]);
  return year >= from && year <= to;
}
function buildVehicleYearReply(row, year) {
  if (vehicleYearInRange(row, year) === false) {
    return `${VEHICLE_FITMENT_HANDOFF_REPLY}\nআমাদের তালিকায় ${row.brand} ${row.model}-এর জন্য ${row.years} সালের তথ্য আছে; আপনার ${year} সালের মডেলটি তার বাইরে—তাই সকেটের ছবি পাঠালে নিশ্চিত করে বলে দেব।`;
  }
  return buildVehicleFitmentReply(row, year);
}

// -----------------------------------------------------------------------------
// AI Prompt Facts & Sales Rules (No Unsolicited Suggestions, Catalog-Driven)
// -----------------------------------------------------------------------------
const FACT_SKIP = new Set(['id','name','media','aliases','keywords','tags','description','shortDescription','features','stockStatus','price','inStock','sku','freeDelivery']);
function productFacts(p) {
  const lines = [];
  if (Array.isArray(p?.specifications) && p.specifications.length) {
    lines.push('স্পেসিফিকেশন:');
    for (const s of p.specifications.slice(0, 15)) {
      const text = (s && typeof s === 'object') ? Object.entries(s).map(([k, v]) => `${k}: ${v}`).join(', ') : String(s ?? '').trim();
      if (text) lines.push(`- ${text}`);
    }
  }
  if (p?.shortDescription && p?.description && String(p.description).trim() !== String(p.shortDescription).trim()) {
    lines.push(`বিস্তারিত বিবরণ: ${String(p.description).replace(/\s+/g, ' ').trim().slice(0, 350)}`);
  }
  for (const [k, v] of Object.entries(p || {})) {
    if (FACT_SKIP.has(k) || k === 'specifications' || v === null || v === undefined || v === '' || typeof v === 'object') continue;
    lines.push(`${k}: ${v}`);
  }
  return lines.slice(0, 25).join('\n') || 'অতিরিক্ত স্পেসিফিকেশন ক্যাটালগে নেই';
}
const SALES_AND_QUALITY_RULES = `
৯) সঠিক ও মার্জিত তথ্য প্রদান: গ্রাহকের প্রশ্নের সঠিক, ভদ্র ও পরিষ্কার উত্তর দিন। দাম বলার সময় অবশ্যই LIVE ক্যাটালগে থাকা price, freeDelivery (true হলে ফ্রি, false হলে delivery চার্জ) ও সর্বমোট টাকা উল্লেখ করুন। কথায় কথায় ঠিকানা ও মোবাইল নম্বর চাইবেন না।
১০) আপত্তি মোকাবিলা (দাম কমানো): দাম বেশি বা কমানো যাবে কি না বললে ভদ্রভাবে জানান দাম পূর্ব নির্ধারিত (Fixed); আমরা সরাসরি ইমপোর্টার, লোকাল থেকে সোর্স করি না—অন্যরা প্রায় দ্বিগুণ দামে বিক্রি করে; আর সাথে ওয়ারেন্টি ও টেস্ট করে নেওয়ার সুবিধা রয়েছে।
১১) মেজাজ ও টোন: গ্রাহক যেভাবে কথা বলবেন (বাংলা, Banglish, English; ভাই/স্যার; সংক্ষিপ্ত বা বিস্তারিত), সেই টোনেই ও অ্যাডমিনের শেখা স্টাইলে উত্তর দিন। গ্রাহক বিরক্ত বা রাগী হলে শান্ত ও আন্তরিকভাবে উত্তর দিন।
১২) কঠোর ক্যাটালগ ও ছবি সীমা (বাইরের পণ্যের উত্তর): ক্যাটালগ বা FAQ-এ না থাকা কোনো তথ্য অনুমান করবেন না। গ্রাহক এমন কোনো পণ্যের ছবি বা নাম দিলে যা আমাদের ক্যাটালগে নেই, ভদ্রভাবে জানান যে ওই পণ্যটি আমাদের শপে বা ক্যাটালগে নেই। কেবল ছবি অস্পষ্ট হলে পরিষ্কার ছবি/নাম চান।
১৩) সাজেশন বন্ধ — কঠোর একক-পণ্য ফোকাস: গ্রাহক যে পণ্য নিয়ে কথা বলছেন শুধু সেই পণ্য নিয়েই কথা বলুন। নিজের থেকে অন্য কোনো পণ্য (যেমন হেডলাইটের কাস্টমারকে ফগ লাইট বা এঞ্জেল উইংস) কখনোই সাজেস্ট করবেন না—সিলড LED থাকায় H4 না বসলেও নিজের থেকে ফগ লাইট সাজেস্ট করবেন না।
১৪) ইউনিভার্সাল vs নন-ইউনিভার্সাল যাচাই: ক্যাটালগ ও FAQ দেখে বুঝে নিন কোন পণ্যটি ইউনিভার্সাল (বাইক, গাড়ি, ভ্যান, অটোতে ১২V-এ ফিট ও কাস্টমাইজযোগ্য) এবং কোনটি নয় (যেমন H4 হেডলাইটের জন্য H4 সকেট ও জায়গা প্রয়োজন), এবং গ্রাহককে স্মার্ট ও সহজভাবে ফিটিং বুঝিয়ে বলুন।
১৫) সাধারণ টেক্সট: Messenger-এ Markdown দেখায় না; ** বা # ব্যবহার করবেন না।`;

// -----------------------------------------------------------------------------
// Voice Transcription
// -----------------------------------------------------------------------------
function detectAudioFormat(buffer, contentType = '', url = '') {
  const head = buffer.subarray(0, 12), ascii = head.toString('latin1');
  if (ascii.slice(4, 8) === 'ftyp') return 'm4a';
  if (ascii.startsWith('OggS')) return 'ogg';
  if (ascii.startsWith('RIFF')) return 'wav';
  if (ascii.startsWith('fLaC')) return 'flac';
  if (ascii.startsWith('ID3')) return 'mp3';
  if (head[0] === 0xFF && (head[1] & 0xE0) === 0xE0) return (head[1] & 0x06) === 0 ? 'aac' : 'mp3';
  const mime = String(contentType).split(';')[0].trim().toLowerCase();
  const byMime = { 'audio/mpeg':'mp3','audio/mp3':'mp3','audio/mp4':'m4a','audio/x-m4a':'m4a','audio/m4a':'m4a','video/mp4':'m4a','audio/aac':'aac','audio/x-aac':'aac','audio/ogg':'ogg','audio/opus':'ogg','audio/wav':'wav','audio/x-wav':'wav','audio/flac':'flac','audio/aiff':'aiff' };
  if (byMime[mime]) return byMime[mime];
  const ext = ((String(url).split('?')[0].match(/\.([a-z0-9]{2,4})$/i) || [])[1] || '').toLowerCase();
  if (['mp3','wav','aac','ogg','flac','m4a','aiff'].includes(ext)) return ext;
  return 'm4a';
}
function cleanTranscript(raw) {
  const t = String(raw || '').normalize('NFKC').replace(/^["“”'`]+|["“”'`]+$/g, '').trim();
  if (!t || t.length < 2 || /UNINTELLIGIBLE/i.test(t)) return null;
  return t.slice(0, 900);
}
async function transcribeAudioOpenAI(buffer, filename, mime, openAiKey, maxAttachmentBytes) {
  const boundary = '----impotech' + crypto.randomBytes(8).toString('hex');
  const parts = [];
  const field = (name, value) => parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
  field('model', 'whisper-1');
  field('language', 'bn');
  field('response_format', 'text');
  field('prompt', 'বাংলা ভয়েস মেসেজ। পণ্য: হেডলাইট, ফগ লাইট, অ্যাঞ্জেল উইংস, H4, HS1, DC, AC।');
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n`));
  parts.push(buffer);
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`));
  const r = await axios.post('https://api.openai.com/v1/audio/transcriptions', Buffer.concat(parts), {
    headers: { Authorization: `Bearer ${openAiKey}`, 'Content-Type': `multipart/form-data; boundary=${boundary}` },
    timeout: 45000, maxBodyLength: maxAttachmentBytes, responseType: 'text', transformResponse: x => x
  });
  return cleanTranscript(String(r.data || ''));
}
async function transcribeAudioOpenRouter(url, { callOpenRouter, voiceModel, transcriptionMaxTokens, maxAttachmentBytes }) {
  const r = await axios.get(url, { responseType: 'arraybuffer', timeout: 20000, maxContentLength: maxAttachmentBytes });
  const buffer = Buffer.from(r.data);
  if (!buffer.length) throw new Error('Empty audio file');
  const base64 = buffer.toString('base64');
  const detected = detectAudioFormat(buffer, r.headers?.['content-type'], url);
  const formats = [detected, ...['m4a', 'mp3', 'aac', 'wav'].filter(f => f !== detected)].slice(0, 3);
  let lastError;
  for (const format of formats) {
    try {
      const raw = await callOpenRouter([
        { role: 'system', content: 'You are an accurate speech-to-text transcriber for customers in Bangladesh. The audio is usually Bangla (Bengali), sometimes English or mixed Banglish. Write exactly what the speaker says, in Bangla script (keep English product names and model numbers in English letters; write numbers and phone digits as digits). Output ONLY the transcript, with no explanation and no answer. If the audio is silent or impossible to understand, output exactly: UNINTELLIGIBLE' },
        { role: 'user', content: [{ type: 'text', text: 'এই ভয়েস মেসেজটি হুবহু লিখে দিন।' }, { type: 'input_audio', input_audio: { data: base64, format } }] }
      ], voiceModel, { maxTokens: transcriptionMaxTokens, temperature: 0, allowTruncated: true });
      return cleanTranscript(raw);
    } catch (e) {
      lastError = e;
      const status = e.response?.status;
      if (status !== 400 && status !== 415 && status !== 422) break;
    }
  }
  throw lastError || new Error('Voice transcription failed');
}
async function transcribeAudio(url, deps) {
  if (deps.sttProvider === 'openai' && deps.openAiKey) {
    try {
      const r = await axios.get(url, { responseType: 'arraybuffer', timeout: 20000, maxContentLength: deps.maxAttachmentBytes });
      const buffer = Buffer.from(r.data);
      if (buffer.length) {
        const format = detectAudioFormat(buffer, r.headers?.['content-type'], url);
        const mimeMap = { m4a: 'audio/mp4', mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', flac: 'audio/flac', aac: 'audio/aac', aiff: 'audio/aiff' };
        const text = await transcribeAudioOpenAI(buffer, `voice.${format}`, mimeMap[format] || 'application/octet-stream', deps.openAiKey, deps.maxAttachmentBytes);
        if (text) return text;
      }
    } catch (e) { console.error('[STT] OpenAI failed, using OpenRouter fallback:', e.response?.status || e.message); }
  }
  return transcribeAudioOpenRouter(url, deps);
}

// -----------------------------------------------------------------------------
// Chat Control Parser
// -----------------------------------------------------------------------------
const CHAT_COMMAND_WORDS = {
  off: ['human', 'stop', 'pause', 'off', 'hold', 'হিউম্যান', 'থামো', 'বন্ধ'],
  oneoff: ['1off', '1-off', 'oneoff', 'one-off', 'once', 'একবার'],
  on: ['ai', 'on', 'resume', 'start', 'auto', 'এআই', 'চালু'],
  all_off: ['alloff', 'all-off', 'allstop', 'সবঅফ'],
  all_on: ['allon', 'all-on', 'allstart', 'সবচালু'],
  list: ['list', 'paused', 'লিস্ট'],
  status: ['status', 'স্ট্যাটাস'],
  help: ['help', 'commands', 'cmd', 'হেল্প'],
  myid: ['myid', 'psid', 'id'],
  login: ['login', 'admin'],
  logout: ['logout']
};
function parseChatCommand(rawText) {
  const t = String(rawText || '').normalize('NFKC').replace(/[\u200b-\u200d\u2060\ufeff]/g, '').trim().toLowerCase();
  const m = t.match(/^[.\/!#\u0964]\s*([^\s.\/!#\u0964]+)\s*(.*)$/u);
  if (!m) return null;
  const word = m[1];
  const action = Object.keys(CHAT_COMMAND_WORDS).find(a => CHAT_COMMAND_WORDS[a].includes(word));
  if (!action) return null;
  const args = (action === 'login' ? String(rawText || '').normalize('NFKC').trim().replace(/^[.\/!#\u0964]\s*\S+\s*/u, '') : m[2]).replace(/[.!?\u0964\s]+$/u, '').trim();
  return { action, word, args };
}
function parseDurationMs(value) {
  const t = bnToEnDigits(String(value || '')).toLowerCase().replace(/\s+/g, '');
  const m = t.match(/^(\d+(?:\.\d+)?)(m|min|mins|minute|minutes|মিনিট|h|hr|hrs|hour|hours|ঘণ্টা|ঘন্টা|d|day|days|দিন)?$/);
  if (!m) return null;
  const unit = m[2] || 'm';
  const mult = /^(?:h|hr|hrs|hour|hours|ঘণ্টা|ঘন্টা)$/.test(unit) ? 3600000 : /^(?:d|day|days|দিন)$/.test(unit) ? 86400000 : 60000;
  const ms = Number(m[1]) * mult;
  return ms > 0 && ms <= 30 * 86400000 ? ms : null;
}
function formatDuration(ms) {
  const mins = Math.max(1, Math.round(ms / 60000));
  if (mins < 60) return `${mins} মিনিট`;
  if (mins < 1440) return `${Math.round(mins / 60 * 10) / 10} ঘণ্টা`;
  return `${Math.round(mins / 1440 * 10) / 10} দিন`;
}
function buildAdminChatHelp(oneOffPauseMs) {
  return `🛠️ অ্যাডমিন কমান্ড
.list — যাদের AI বন্ধ আছে
.human [কাস্টমার] — ওই কাস্টমারের AI বন্ধ (.ai না দেওয়া পর্যন্ত)
.1off [কাস্টমার] [মিনিট] — শুধু ওই এক কাস্টমারের AI সাময়িক বন্ধ (ডিফল্ট ${Math.round(oneOffPauseMs / 60000)} মিনিট, পরে নিজে চালু)
.ai [কাস্টমার] — ওই কাস্টমারের AI চালু
.alloff / .allon — সবার জন্য AI বন্ধ / চালু
.status — বর্তমান অবস্থা
[কাস্টমার] = নামের অংশ বা ID-এর শেষ ৩-৪ ডিজিট। না দিলে সর্বশেষ মেসেজ দেওয়া কাস্টমার।
কাস্টমারের থ্রেডে সরাসরি .human / .1off / .ai লিখলেও কাজ করবে (Page Inbox / Business Suite)।`;
}

module.exports = {
  normalizeText, banglaSkeleton, editDistance, tokenFuzzyMatches, STOPWORDS, tokenize, bnToEnDigits, toBnDigitsSafe, simpleReply, limitToFiveLines, trimToSentence,
  scoreRecord, extractUrls, isFacebookLink, splitForMessenger, stripMessengerMarkdown, normalizeMessengerLinks,
  extractStructuredObject, salvageStructuredFields,
  PRODUCT_CATEGORY_RULES, detectCategoryKeys, getCategoryLabel, getExplicitProductCategoryIntent, isStrongCategorySwitch, getProductCategoryKey,
  isProductUniversalFitment, buildSmartUniversalCustomizationReply, detectOutOfCatalogProductRequest, buildOutOfCatalogTextReply,
  detectCustomerTone, isShopLocationQuestion, buildShopLocationReply, buildHeadlightBenefitsSnippet, isCatalogGroundedReply,
  isPriceBargainObjection, buildPriceBargainReply, extractVehicleTypePreference, extractAngelWingsColor,
  isUniversal12VFitmentQuestion, buildUniversal12VFitmentReply,
  MAX_ORDER_QTY, BANGLISH_ORDER_RE, HOWTO_WORDS_RE, ORDER_WORDS_RE, isExplicitOrderIntent, isHowToOrderQuestion, isYes, isNo,
  PHONE_RE, extractPhone, stripPhones, looksLikeQuestion, BD_PLACE_RE, cleanAddress, extractAddress,
  isBillingQuestion, extractQuantity, getDeliveryFee, shortProductName, buildSmartBillReply,
  VEHICLE_FITMENT_DATA, findIncompatibleHeadlightBike, buildIncompatibleHeadlightReply,
  compactVehicleText, findVehicleCompatibility, vehicleVariantSpecified,
  VEHICLE_FITMENT_HANDOFF_REPLY, describeVehicle, buildVehicleFitmentReply, isVehicleHeadlightFitmentInquiry,
  VEHICLE_FAMILY_HINTS, findVehicleFamilyHint, MODEL_YEAR_RE, extractModelYear, isYearOnlyMessage,
  vehicleYearInRange, buildVehicleYearReply,
  productFacts, SALES_AND_QUALITY_RULES,
  transcribeAudio,
  CHAT_COMMAND_WORDS, parseChatCommand, parseDurationMs, formatDuration, buildAdminChatHelp
};
