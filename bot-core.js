'use strict';

const crypto = require('crypto');
const aiHelper = require('./ai-helper');
const svc = require('./bot-services');

const {
  normalizeText, banglaSkeleton, tokenFuzzyMatches, tokenize, bnToEnDigits, toBnDigitsSafe, limitToFiveLines, scoreRecord,
  isFacebookLink, detectCategoryKeys, getCategoryLabel, getExplicitProductCategoryIntent, isStrongCategorySwitch, getProductCategoryKey,
  detectCustomerTone, buildHeadlightBenefitsSnippet, isCatalogGroundedReply, extractAngelWingsColor,
  MAX_ORDER_QTY, isExplicitOrderIntent, isHowToOrderQuestion, isNo,
  extractPhone, stripPhones, looksLikeQuestion, BD_PLACE_RE, cleanAddress, extractAddress,
  extractQuantity, getDeliveryFee, shortProductName,
  VEHICLE_FITMENT_DATA, findIncompatibleHeadlightBike, buildIncompatibleHeadlightReply,
  compactVehicleText, findVehicleCompatibility, vehicleVariantSpecified,
  VEHICLE_FITMENT_HANDOFF_REPLY, buildVehicleFitmentReply, findVehicleFamilyHint,
  parseChatCommand, parseDurationMs, formatDuration, buildAdminChatHelp
} = svc;

module.exports = function initBotCore(ctx) {
  const { config } = ctx;
  const ACTIVE_PRODUCT_FACT_RE = /^বর্তমান আলোচ্য পণ্য:|^আলোচিত পণ্য:/;
  const GENERIC_PRODUCT_IDENTIFIERS = new Set([
    'light','lights','headlight','head light','headlamp','head lamp','fog light','fog lights','fog lamp','fog lamps',
    'bulb','led','projector','angel wings','angle wings','picture','pic','photo','image','video','reel',
    'লাইট','হেডলাইট','হেড লাইট','বাল্ব','প্রজেক্টর','ফগ লাইট','ছবি','ফটো','ভিডিও','দাম','price'
  ].map(normalizeText));
  const AUTO_ALIAS_NOISE = new Set([
    'বাইক','ও','কার','এবং','and','for','motorcycle','bike','car','led','এলইডি','light','lights','লাইট',
    'ফোগ','fog','spotlight','স্পটলাইট','projector','প্রজেক্টর','headlight','হেডলাইট','with','উইথ',
    'এর','the','a','of','universal','mini','মিনি','বাইকের','গাড়ির','গাড়ি','মডেল','model',
    'modification','accessories','waterproof','dustproof','high','brightness','dual','color','beam',
    'projection','super','bright','laser','bulb','new','best','quality','item','product',
    'মডিফিকেশন','এক্সেসরিজ','ওয়াটারপ্রুফ','ওয়াটারপ্রুফ','লাইটিং'
  ].map(normalizeText));
  let autoAliasCache = { key: null, map: new Map() };

  const AUTOMATED_META_ECHO_RE = /^(?:hi\s+[^!]+!\s*please let us know how we can help you\.?|call now for faster service\.?|an audio call prompt was sent\.?|thanks? for (?:messaging|contacting) us\.?|we(?:'ve| have) received your message\.?|আপনার মেসেজের জন্য ধন্যবাদ)/i;

  // ---------------------------------------------------------------------------
  // 1. Product Lookup, Topic & FAQ Search (Strict Topic Lock)
  // ---------------------------------------------------------------------------
  function getProductIdentifiers(p, useAuto = false) {
    const aliases = (Array.isArray(p.aliases) ? p.aliases : []).filter(a => !GENERIC_PRODUCT_IDENTIFIERS.has(normalizeText(a)));
    const list = [p.name, p.id, p.sku, p.model, ...aliases];
    if (useAuto) list.push(...getAutoAliases(p));
    return list.filter(Boolean).map(normalizeText).filter(Boolean);
  }
  function autoAliasUseful(alias) {
    if (!alias || alias.length < 4 || alias.length > 60 || GENERIC_PRODUCT_IDENTIFIERS.has(alias)) return false;
    const nonNoise = alias.split(' ').filter(w => w && !AUTO_ALIAS_NOISE.has(w));
    return nonNoise.length >= 2 || (nonNoise.length === 1 && nonNoise[0].length >= 5);
  }
  function rebuildAutoAliases(key) {
    const perProduct = new Map(), counts = new Map();
    for (const p of ctx.getProducts()) {
      const set = new Set(), add = value => { const a = normalizeText(value); if (autoAliasUseful(a)) set.add(a); };
      const name = String(p.name || '');
      for (const seg of name.split(/[,()\/]/)) add(seg);
      const lens = bnToEnDigits(name).match(/(\d{1,2})\s*(?:লেন্স|lens)/i);
      if (lens) {
        const en = lens[1], bn = String(en).replace(/\d/g, d => '০১২৩৪৫৬৭৮৯'[Number(d)]);
        for (const a of [`${en} lens`, `${en} লেন্স`, `${bn} লেন্স`, `${bn} lens`]) set.add(normalizeText(a));
      }
      for (const kw of [...(Array.isArray(p.keywords) ? p.keywords : []), ...(Array.isArray(p.tags) ? p.tags : [])]) {
        const a = normalizeText(String(kw).replace(/_/g, ' '));
        const meaningfulWords = a.split(' ').filter(w => w && !AUTO_ALIAS_NOISE.has(w));
        if (meaningfulWords.length >= 2 && a.length >= 8) add(a);
      }
      perProduct.set(String(p.id), set);
      for (const a of set) counts.set(a, (counts.get(a) || 0) + 1);
    }
    const map = new Map();
    for (const [id, set] of perProduct) map.set(id, [...set].filter(a => counts.get(a) === 1));
    autoAliasCache = { key, map };
  }
  function getAutoAliases(p) {
    const prods = ctx.getProducts(), meta = ctx.getCatalogMeta();
    const key = `${meta.lastSyncAt}|${prods.length}`;
    if (autoAliasCache.key !== key) rebuildAutoAliases(key);
    return autoAliasCache.map.get(String(p.id)) || [];
  }
  function findExactProduct(query, useAuto = true) {
    const q = normalizeText(query); if (!q) return null;
    const matches = ctx.getProducts().filter(p => getProductIdentifiers(p, useAuto).some(name => name.length >= 3 && (` ${q} `).includes(` ${name} `)));
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) return null;
    if (useAuto) {
      const fuzzy = findBestProductFuzzy(q);
      if (fuzzy) return fuzzy;
    }
    return null;
  }
  function findBestProductFuzzy(query) {
    const qTokens = tokenize(query).filter(t => !AUTO_ALIAS_NOISE.has(t));
    if (!qTokens.length) return null;
    const qSk = banglaSkeleton(query);
    const scored = [];
    for (const p of ctx.getProducts()) {
      const idents = getProductIdentifiers(p, true);
      let best = 0;
      for (const ident of idents) {
        const iSk = banglaSkeleton(ident);
        if (iSk.length >= 5 && qSk.includes(iSk)) { best = Math.max(best, 40); continue; }
        const iWords = ident.split(/\s+/).filter(w => w && !AUTO_ALIAS_NOISE.has(w));
        if (!iWords.length) continue;
        let hits = 0;
        for (const qt of qTokens) {
          if (iWords.some(iw => tokenFuzzyMatches(qt, iw))) hits++;
        }
        if (hits >= 2 || (hits === 1 && iWords.length === 1 && iWords[0].length >= 5 && qTokens.some(t => t.length >= 5))) {
          best = Math.max(best, hits * 15);
        }
      }
      if (best >= 15) scored.push({ p, score: best });
    }
    scored.sort((a, b) => b.score - a.score);
    if (!scored.length) return null;
    if (scored.length > 1 && scored[0].score === scored[1].score) return null;
    return scored[0].p;
  }
  function findProductFromRecentContext(senderId) {
    const active = findActiveProduct(senderId);
    if (active) return active;
    const history = ctx.getHistory(senderId);
    for (let i = history.length - 1; i >= 0; i--) { if (history[i].role !== 'user') continue; const p = findExactProduct(history[i].text, false); if (p) return p; }
    const memory = ctx.getCustomerMemory(senderId);
    for (const fact of [...(memory?.facts || [])].reverse()) { const p = findExactProduct(fact, false); if (p) return p; }
    return null;
  }
  function productScore(query, product) {
    return scoreRecord(query, product, ['id','name','description','shortDescription','category','brand','model','sku','keywords','tags','aliases','specifications']);
  }
  function findRelevantProducts(query) {
    return ctx.getProducts().map(product => ({ product, score: productScore(query, product) }))
      .filter(x => x.score >= 8).sort((a, b) => b.score - a.score).slice(0, config.MAX_PRODUCTS_TO_AI).map(x => x.product);
  }
  function getProductsByExplicitCategory(category) {
    return category ? ctx.getProducts().filter(p => getProductCategoryKey(p) === category) : [];
  }
  function findActiveProduct(senderId) {
    const customer = ctx.getDb().customers[String(senderId || '')] || {};
    const id = customer.activeProductId;
    if (!id || !ctx.isFreshTimestamp(customer.activeProductUpdatedAt)) return null;
    return ctx.getProducts().find(p => String(p.id) === String(id)) || null;
  }
  function getActiveCategory(senderId) {
    const customer = ctx.getDb().customers[String(senderId || '')] || {};
    if (customer.activeProductId) {
      const prod = findActiveProduct(senderId);
      if (prod) {
        const trueCat = getProductCategoryKey(prod);
        if (trueCat) return trueCat;
      }
    }
    return customer.activeCategory && ctx.isFreshTimestamp(customer.activeCategoryUpdatedAt) ? customer.activeCategory : null;
  }
  function rememberActiveProduct(senderId, product) {
    if (!senderId || !product) return;
    const id = String(senderId), c = ctx.ensureCustomer(id), now = new Date().toISOString();
    c.activeProductId = product.id;
    c.activeProductName = product.name || null;
    c.activeProductUpdatedAt = now;
    c.activeCategory = getProductCategoryKey(product) || null;
    c.activeCategoryUpdatedAt = now;
    const memory = ctx.getCustomerMemory(id);
    memory.facts = memory.facts.filter(item => !ACTIVE_PRODUCT_FACT_RE.test(String(item)));
    ctx.addUniqueMemoryItem(memory.facts, `বর্তমান আলোচ্য পণ্য: ${product.name} (ID: ${product.id})`);
    memory.updatedAt = now;
    c.lastMemoryUpdatedAt = now;
    ctx.saveStorage();
  }
  function clearActiveProduct(senderId) {
    const id = String(senderId || ''), c = ctx.ensureCustomer(id);
    delete c.activeProductId; delete c.activeProductName; delete c.activeProductUpdatedAt;
    const memory = ctx.getCustomerMemory(id);
    memory.facts = memory.facts.filter(item => !ACTIVE_PRODUCT_FACT_RE.test(String(item)));
  }
  function setActiveCategory(senderId, category) {
    const c = ctx.ensureCustomer(senderId);
    c.activeCategory = category || null;
    c.activeCategoryUpdatedAt = new Date().toISOString();
    ctx.saveStorage();
  }
  function getCurrentTopic(senderId) {
    const product = findActiveProduct(senderId);
    const category = product ? getProductCategoryKey(product) : getActiveCategory(senderId);
    return { product, category: category || null };
  }
  function faqLinkedProduct(faq) {
    const pid = faq?.productId;
    if (pid === undefined || pid === null || String(pid).trim() === '') return null;
    return ctx.getProducts().find(p => String(p.id) === String(pid)) || null;
  }
  function faqIsForOtherTopic(faq, topic) {
    const linked = faqLinkedProduct(faq);
    if (!linked || !topic) return false;
    if (topic.product) return String(linked.id) !== String(topic.product.id);
    if (topic.category) { const key = getProductCategoryKey(linked); return Boolean(key) && key !== topic.category; }
    return false;
  }
  function faqConflictsWithTopic(faq, senderId) {
    const topic = getCurrentTopic(senderId);
    if (!topic.product && !topic.category) return false;
    if (faqIsForOtherTopic(faq, topic)) return true;
    const answer = String(faq?.answer || '');
    const faqText = [faq?.question, faq?.q, faq?.category, ...(Array.isArray(faq?.keywords) ? faq.keywords : [faq?.keywords]), answer].filter(Boolean).join(' ');
    const namedProduct = findExactProduct(answer, false);
    if (topic.product && namedProduct && String(namedProduct.id) !== String(topic.product.id)) return true;
    const faqCategories = detectCategoryKeys(faqText);
    if (topic.category && faqCategories.length) {
      if (!faqCategories.includes(topic.category) || faqCategories.some(cat => cat !== topic.category)) return true;
    }
    return false;
  }
  function findRelevantFaqs(query, topic = null) {
    return ctx.getFaqs().map(faq => {
        let score = scoreRecord(query, faq, ['question','q','answer','category','keywords']);
        if (topic && faqIsForOtherTopic(faq, topic)) return { faq, score: 0 };
        if (topic?.category) {
          const faqText = [faq?.question, faq?.q, faq?.answer, ...(Array.isArray(faq?.keywords) ? faq.keywords : [])].filter(Boolean).join(' ');
          const faqCats = detectCategoryKeys(faqText);
          if (faqCats.length && (!faqCats.includes(topic.category) || faqCats.some(cat => cat !== topic.category))) {
            return { faq, score: 0 };
          }
        }
        if (topic?.product && score >= 8 && faq?.productId && String(faq.productId) === String(topic.product.id)) score += 10;
        return { faq, score };
      })
      .filter(x => x.score >= 8).sort((a, b) => b.score - a.score).slice(0, config.MAX_FAQS_TO_AI).map(x => x.faq);
  }
  function getFaqIntent(text = '') {
    const t = normalizeText(text);
    if (/ওয়ারেন্টি|গ্যারান্টি|warranty|guarantee|replacement|রিপ্লেস/i.test(t)) return 'warranty';
    if (/(?:^|\s)(?:দাম(?:টা|টি|ের)?|price|prise|prize|cost|rate)(?=$|\s|[?।!])|মূল্য|প্রাইস|কত\s*(?:টাকা|দাম)?|dam\s*koto|koto\s*(?:tk|taka)|price\s*koto|rate\s*koto/i.test(t)) return 'price';
    if (/ডেলিভারি\s*চার্জ|কুরিয়ার\s*চার্জ|delivery\s*charge|courier\s*fee|shipping\s*cost/i.test(t)) return 'delivery';
    if (/ইনস্টল|installation|install|মেকানিক|mechanic/i.test(t)) return 'installation';
    if (/স্টক\s*আছে|পাওয়া\s*যাবে|available|avilable|availability|in\s*stock|stock\s*status/i.test(t)) return 'stock';
    if (/রিটার্ন|ফেরত|return\s*policy|refund|exchange|এক্সচেঞ্জ/i.test(t)) return 'return';
    return null;
  }
  function faqIntentScore(query, faq) {
    const intent = getFaqIntent(query);
    if (!intent) return 0;
    const values = [faq?.question, faq?.q, faq?.category, ...(Array.isArray(faq?.keywords) ? faq.keywords : [faq?.keywords])];
    const fields = normalizeText(values.filter(Boolean).join(' '));
    const patterns = {
      warranty: /ওয়ারেন্টি|গ্যারান্টি|warranty|guarantee|replacement/i,
      price: /দাম|মূল্য|প্রাইস|price|cost|rate|টাকা|price list/i,
      delivery: /ডেলিভারি|কুরিয়ার|delivery|courier|shipping/i,
      installation: /ইনস্টল|installation|install|মেকানিক|mechanic/i,
      stock: /স্টক|available|availability|in stock|পাওয়া যাবে/i,
      return: /রিটার্ন|ফেরত|return|refund|exchange|এক্সচেঞ্জ/i
    };
    return patterns[intent]?.test(fields) ? 30 : 0;
  }
  function faqPriceLooksStale(faq, product) {
    if (!product || product.price === undefined || product.price === null || String(product.price).trim() === '') return false;
    const answerRaw = String(faq?.answer || '');
    const named = findExactProduct(answerRaw, false);
    if (!named || String(named.id) !== String(product.id)) return false;
    const answer = bnToEnDigits(answerRaw).replace(/,/g, '');
    const price = bnToEnDigits(String(product.price)).replace(/,/g, '').trim();
    return Boolean(price) && !answer.includes(price);
  }
  function findBestFaqMatch(query, senderId) {
    const intent = getFaqIntent(query);
    if ((intent === 'price' || intent === 'stock') && findExactProduct(query)) return null;
    const candidates = ctx.getFaqs()
      .filter(faq => String(faq.answer || '').trim())
      .map(faq => {
        const base = scoreRecord(query, faq, ['question', 'q', 'keywords']);
        const boost = faqIntentScore(query, faq);
        return { faq, base, boost, score: base + boost };
      })
      .sort((a, b) => b.score - a.score);
    const topicNow = senderId ? getCurrentTopic(senderId) : { product: null, category: null };
    const namedNow = findExactProduct(query);
    const categoriesNow = detectCategoryKeys(query);
    for (const c of candidates) {
      const confident = c.boost > 0 ? (c.score >= 30 && c.base >= 16) : c.base >= 24;
      if (!confident) continue;
      if (senderId && faqConflictsWithTopic(c.faq, senderId)) continue;
      const linkedProduct = faqLinkedProduct(c.faq);
      if (linkedProduct) {
        const linkedCat = getProductCategoryKey(linkedProduct);
        const allowed = (topicNow.product && String(topicNow.product.id) === String(linkedProduct.id))
          || (namedNow && String(namedNow.id) === String(linkedProduct.id))
          || (!topicNow.product && linkedCat && (topicNow.category === linkedCat || categoriesNow.includes(linkedCat)));
        if (!allowed) continue;
      }
      if (intent === 'price') {
        const topicProduct = getCurrentTopic(senderId).product || findExactProduct(query);
        if (faqPriceLooksStale(c.faq, topicProduct)) continue;
      }
      return c.faq;
    }
    return null;
  }

  const FITMENT_FAQ_NOISE = new Set(['বাইক','বাইকে','মডেল','মডেলের','হবে','কি','কী','এই','প্রজেকশন','প্রজেক্টর','মিনি','লাইট','লাইটটি','হেডলাইট','বাল্ব','বাল্বটা','লাগানো','যাবে','ফিট','করবে','সাপোর্ট','কোনো','সমস্যা','ভার্শন','ভার্সন','পুরোনো','হ্যালোজেন','h4','led','model','bike','biker','light','projector','mini','install','kora','jabe','hoba','hobe','fitting','fit','ki','ei','te','er','ba','kono','jhamela','a','e'].map(normalizeText));
  function findHeadlightFitmentFaq(query) {
    const qTokens = tokenize(bnToEnDigits(query)).filter(t => !FITMENT_FAQ_NOISE.has(t) && t.length >= 2);
    if (!qTokens.length) return null;
    const fitmentFaqs = ctx.getFaqs().filter(f => {
      const cat = normalizeText(f.category || ''), q = normalizeText(f.question || '');
      return cat.includes('h4') || /h4|ফিট|ফিটিং|সকেট|বসবে|লাগানো\s*যাবে|install|support|model/i.test(q);
    });
    const scored = [];
    for (const faq of fitmentFaqs) {
      const fqTokens = tokenize(bnToEnDigits(faq.question || '')).filter(t => !FITMENT_FAQ_NOISE.has(t) && t.length >= 2);
      if (!fqTokens.length) continue;
      let hits = 0;
      for (const qt of qTokens) {
        if (fqTokens.some(ft => ft === qt || tokenFuzzyMatches(qt, ft))) hits++;
      }
      if (hits >= 2 || (hits === 1 && qTokens.some(t => t.length >= 4 && !/^\d+$/.test(t)))) {
        scored.push({ faq, hits, ratio: hits / fqTokens.length });
      }
    }
    scored.sort((a, b) => (b.hits - a.hits) || (b.ratio - a.ratio));
    if (!scored.length) return null;
    if (scored.length > 1 && scored[0].hits === scored[1].hits && Math.abs(scored[0].ratio - scored[1].ratio) < 0.05) return null;
    return scored[0].faq;
  }

  function catalogProductForUrl(url) {
    const canonical = value => { try { const u = new URL(value); return `${u.hostname.toLowerCase().replace(/^www\./, '')}${u.pathname.replace(/\/$/, '')}`; } catch (_) { return ''; } };
    const wanted = canonical(url); if (!wanted) return null;
    const matches = ctx.getProducts().filter(product => {
      const values = [];
      const walk = (obj, key = '') => {
        if (obj == null) return;
        if (typeof obj === 'string') { if (/url|link|website|page|image|video|reel|media/i.test(key) && /^https?:\/\//i.test(obj)) values.push(obj); return; }
        if (Array.isArray(obj)) { for (const item of obj) walk(item, key); return; }
        if (typeof obj === 'object') for (const [k, v] of Object.entries(obj)) walk(v, k);
      };
      walk(product);
      return values.some(value => canonical(value) === wanted);
    });
    return matches.length === 1 ? matches[0] : null;
  }
  function resolveConversationTopic(text, senderId) {
    const id = String(senderId || '');
    const out = (product, categoryProducts = [], category = null, explicit = false) =>
      ({ product: product || null, categoryProducts, category: category || (product ? getProductCategoryKey(product) : null), explicit });

    const active = findActiveProduct(id);
    const activeCat = active ? getProductCategoryKey(active) : getActiveCategory(id);

    // If an active product is already locked, NEVER switch it via loose fuzzy/tag matching!
    // Require either an exact identifier match (useAuto=false) or a strong category switch.
    const named = findExactProduct(text, !active);
    if (named) { rememberActiveProduct(id, named); return out(named, [], null, true); }

    const requested = activeCat ? isStrongCategorySwitch(text, activeCat) : getExplicitProductCategoryIntent(text);
    if (requested) {
      if (active && getProductCategoryKey(active) === requested) { setActiveCategory(id, requested); return out(active, [], requested, true); }
      clearActiveProduct(id);
      setActiveCategory(id, requested);
      const choices = getProductsByExplicitCategory(requested);
      if (choices.length === 1) { rememberActiveProduct(id, choices[0]); return out(choices[0], [], requested, true); }
      return out(null, choices.slice(0, 12), requested, true);
    }

    if (active) return out(active);
    const category = getActiveCategory(id);
    if (category) {
      const choices = getProductsByExplicitCategory(category);
      if (choices.length === 1) { rememberActiveProduct(id, choices[0]); return out(choices[0], [], category); }
      if (choices.length > 1) return out(null, choices.slice(0, 12), category);
    }
    return out(findProductFromRecentContext(id), [], null);
  }
  function syncActiveProductFromReply(senderId, replyText, options = {}) {
    if (!senderId || !String(replyText || '').trim()) return;
    const named = findExactProduct(replyText, false);
    if (!named) return;
    const active = findActiveProduct(senderId);
    if (active && String(active.id) === String(named.id)) return;
    if (active && options.allowSwitch === false) return;
    rememberActiveProduct(senderId, named);
  }

  // ---------------------------------------------------------------------------
  // 2. Media Helpers
  // ---------------------------------------------------------------------------
  function getProductMediaUrls(p, type) {
    const media = p?.media;
    return media && Array.isArray(media[type]) ? media[type].filter(url => typeof url === 'string' && isFacebookLink(url)) : [];
  }
  function getMediaTypes(text = '') { return aiHelper.getMediaTypesV2(text); }
  function mediaLabel(type) { return type === 'images' ? 'ছবি' : 'ভিডিও'; }
  function isLightQualityQuestion(text = '') {
    const t = normalizeText(text);
    return /আলো\s*(?:কেমন|কতটা|কত\s*টুকু|কি\s*রকম|কী\s*রকম|ভালো|কম|বেশি|বেশী|জ্বলে|দেয়|দিবে)|কেমন\s*আলো|আলোর\s*(?:মান|কোয়ালিটি|ব্রাইটনেস|পারফরম্যান্স)|আলোটা\s*কেমন|লাইট(?:ের|টা|টি)?\s*(?:কেমন|কি\s*রকম|কী\s*রকম|জ্বলে|ব্রাইট)|ব্রাইট|উজ্জ্বল|ফোকাস|কাট\s*অফ|cut\s*off|\bbeam\b|brightness|\bbright\b|how\s*(?:bright|good\s+is\s+the\s+(?:light|beam))|light\s*(?:output|quality|performance|test|demo)|\bdemo\b|ডেমো|রাতে\s*(?:আলো|কেমন)|দেখতে\s*কেমন|কেমন\s*দেখ(?:ায়|া\s*যায়|াবে)|লাইট\s*টেস্ট/i.test(t);
  }
  function getProductMediaReply(text, senderId, opts = {}) {
    const implicit = Array.isArray(opts.implicitTypes);
    const types = implicit ? opts.implicitTypes : getMediaTypes(text);
    if (!types.length) return null;
    const topic = resolveConversationTopic(text, senderId);
    const targets = topic.product ? [topic.product] : topic.categoryProducts;
    if (!targets.length) return implicit ? null : 'এই কথোপকথনে কোন পণ্যের কথা হচ্ছে তা শনাক্ত করতে পারিনি। অনুগ্রহ করে পণ্যের নাম/মডেল বা ছবি পাঠান।';
    const single = targets.length === 1, sections = [];
    for (const type of types) {
      const label = mediaLabel(type);
      const found = targets.map(p => ({ p, urls: getProductMediaUrls(p, type) })).filter(x => x.urls.length);
      if (!found.length) continue;
      if (single) {
        const { p, urls } = found[0];
        const head = implicit ? `${p.name}-এর আলো কেমন তা ${type === 'videos' ? 'ভিডিওতে' : 'ছবিতে'} দেখুন:` : `${p.name}-এর ${label} লিংক:`;
        sections.push([head, ...urls.slice(0, 3).map((u, i) => `${i + 1}. ${u}`)].join('\n'));
      } else {
        sections.push([`ক্যাটালগে পাওয়া ${label}:`, ...found.map(x => `${x.p.name}: ${x.urls.slice(0, 2).join(' | ')}`)].join('\n'));
      }
      if (implicit) break;
    }
    if (sections.length) return sections.join('\n');
    if (implicit) return null;
    return single
      ? `${targets[0].name}-এর ${mediaLabel(types[0])} লিংক বর্তমান ক্যাটালগে পাওয়া যাচ্ছে না।`
      : `এই ক্যাটাগরির পণ্যের ${mediaLabel(types[0])} লিংক ক্যাটালগে পাওয়া যাচ্ছে না।`;
  }
  function markServed(senderId, product, types) {
    if (!product || !types || !types.length) return;
    const c = ctx.ensureCustomer(senderId);
    c.servedMedia = c.servedMedia && typeof c.servedMedia === 'object' ? c.servedMedia : {};
    const entry = c.servedMedia[String(product.id)] || {};
    for (const t of types) if (getProductMediaUrls(product, t).length) entry[t === 'videos' ? 'videos' : 'images'] = true;
    c.servedMedia[String(product.id)] = entry;
    ctx.saveStorage();
  }
  function alreadyServedMedia(senderId) {
    const product = resolveConversationTopic('', senderId).product;
    if (!product) return false;
    const s = (ctx.getDb().customers[String(senderId)]?.servedMedia || {})[String(product.id)];
    return Boolean(s && (s.videos || s.images));
  }
  function isMediaOfferLine(line) {
    return /(ভিডিও|ছবি|ফটো|video|photo)/i.test(line) && /(দেখতে\s*চান|চান\s*\?|চান\?|দেখাব|পাঠাব)/i.test(line);
  }
  function customerAskedMediaBefore(senderId) {
    return ctx.getHistory(senderId).filter(h => h.role === 'user').slice(-10)
      .some(h => getMediaTypes(h.text).length || isLightQualityQuestion(h.text));
  }
  async function sendCurrentMedia(senderId, preferredType) {
    const product = resolveConversationTopic('', senderId).product;
    if (!product) return false;
    const types = preferredType ? [preferredType] : ['videos', 'images'];
    const available = types.filter(t => getProductMediaUrls(product, t).length);
    if (!available.length) return false;
    const reply = getProductMediaReply(available[0] === 'videos' ? 'ভিডিও' : 'ছবি', senderId);
    if (!reply) return false;
    await ctx.sendFacebookMessage(senderId, limitToFiveLines(reply, 8));
    markServed(senderId, product, available);
    return true;
  }

  // ---------------------------------------------------------------------------
  // 3. Vehicle Fitment, Live Delivery & Single-Product Sales Helpers
  // ---------------------------------------------------------------------------
  const SALES_CLOSER_RE = /^(?:ধন্যবাদ|থ্যাংকস|থ্যাঙ্ক|thanks?|thank you|ok|okay|ঠিক আছে|আচ্ছা|bye|বাই|আল্লাহ হাফেজ)(?:\s|$)/i;
  const LIGHT_PRODUCT_RE = /লাইট|হেডলাইট|বাল্ব|প্রজেক্টর|ফগ|স্পট|light|lamp|headlight|bulb|projector|led|fog|spot|drl/i;
  const SPLIT_VEHICLE_WINDOW_MS = 3 * 60 * 1000;
  const queuedCustomerTexts = new Map();

  function saveVehicleRow(senderId, row, text = '') {
    if (!row || !senderId) return row;
    const id = String(senderId), customer = ctx.ensureCustomer(id);
    const sameRow = Number(customer.vehicleModelId) === row.id;
    const confirmed = vehicleVariantSpecified(row, text) || (sameRow && customer.vehicleVariantConfirmed === true);
    Object.assign(customer, {
      vehicleModelId: row.id, vehicleModelName: row.model, vehicleBrand: row.brand,
      vehicleModelYears: row.years, vehicleModelUpdatedAt: new Date().toISOString(), vehicleVariantConfirmed: confirmed
    });
    const memory = ctx.getCustomerMemory(id);
    ctx.addUniqueMemoryItem(memory.facts, `গ্রাহকের যানবাহন: ${row.brand} ${row.model}${row.years ? ` (${row.years})` : ''}`);
    memory.updatedAt = new Date().toISOString();
    ctx.saveStorage();
    return row;
  }
  function rememberVehicleModel(senderId, text) {
    const row = findVehicleCompatibility(text);
    return row && senderId ? saveVehicleRow(senderId, row, text) : row;
  }
  function getKnownVehicleCompatibility(senderId, currentText = '', contextText = '') {
    const currentMatch = findVehicleCompatibility(currentText);
    if (currentMatch) return currentMatch;
    const customer = ctx.getDb().customers[String(senderId || '')] || {};
    if (customer.vehicleModelId) {
      const saved = VEHICLE_FITMENT_DATA.find(row => row.id === Number(customer.vehicleModelId));
      if (saved) return saved;
    }
    return findVehicleCompatibility(contextText);
  }
  function savedVehicleRow(customer) {
    const rowId = Number(customer?.vehicleModelId);
    return rowId ? (VEHICLE_FITMENT_DATA.find(row => row.id === rowId) || null) : null;
  }
  function salesAskedBefore(senderId, key) { const c = ctx.getDb().customers[String(senderId || '')]; return Boolean(c && Array.isArray(c.salesAsked) && c.salesAsked.includes(key)); }
  function markSalesAsked(senderId, key) {
    const c = ctx.ensureCustomer(senderId);
    c.salesAsked = [...(Array.isArray(c.salesAsked) ? c.salesAsked : []), key].slice(-12);
    c.lastSalesQuestionAt = new Date().toISOString();
  }
  function setPendingVehicleAsk(senderId, info) { ctx.ensureCustomer(senderId).pendingVehicleAsk = { ...info, at: Date.now() }; }
  function resolvePendingVehicleAnswer(senderId, text) {
    const c = ctx.getDb().customers[String(senderId || '')], p = c && c.pendingVehicleAsk;
    if (!p) return null;
    if (Date.now() - Number(p.at) > 15 * 60 * 1000) { delete c.pendingVehicleAsk; return null; }
    const t = String(text || '').trim();
    if (!t || t.length > 80) return null;
    const incomp = findIncompatibleHeadlightBike(t);
    if (incomp) { delete c.pendingVehicleAsk; return { incompatibleBike: incomp }; }
    let row = findVehicleCompatibility(t), used = t;
    if (!row && p.word) { used = `${p.word} ${t}`; row = findVehicleCompatibility(used); }
    if (!row && p.kind === 'variant') {
      const base = VEHICLE_FITMENT_DATA.find(r => r.id === Number(p.rowId));
      if (base && base.specificRe && t.length <= 40 && base.specificRe.test(normalizeText(bnToEnDigits(t)))) { row = base; used = t; }
    }
    if (row) { delete c.pendingVehicleAsk; saveVehicleRow(senderId, row, used); return { row }; }
    const faq = findHeadlightFitmentFaq(t);
    if (faq) { delete c.pendingVehicleAsk; return { faq }; }
    return null;
  }
  function noteQueuedCustomerText(senderId, text, receivedAt) {
    const id = String(senderId || ''), t = String(text || '').normalize('NFKC').trim();
    if (!id || !t) return;
    const cutoff = Date.now() - 2 * 60 * 1000;
    const list = (queuedCustomerTexts.get(id) || []).filter(x => x.receivedAt >= cutoff);
    list.push({ text: t, receivedAt: Number(receivedAt || Date.now()) });
    queuedCustomerTexts.set(id, list.slice(-6));
  }
  function recentCustomerFragments(senderId, currentText, max = 2) {
    const now = Date.now(), cur = normalizeText(currentText);
    const msgs = ctx.getHistory(senderId).filter(h => h.role === 'user');
    if (msgs.length && normalizeText(msgs[msgs.length - 1].text) === cur) msgs.pop();
    const out = [];
    for (let i = msgs.length - 1; i >= 0 && out.length < max; i--) {
      const m = msgs[i], t = String(m.text || '').trim();
      if (now - Number(m.timestamp || 0) > SPLIT_VEHICLE_WINDOW_MS) break;
      if (!t || t.length > 60 || t.startsWith('[')) break;
      out.unshift(t);
    }
    return out;
  }
  function matchSplitVehicleParts(parts) {
    const clean = (parts || []).map(p => String(p || '').trim()).filter(Boolean);
    if (clean.length < 2) return null;
    const lastCompact = svc.compactVehicleText(clean[clean.length - 1]);
    if (lastCompact.length < 2) return null;
    if (findVehicleCompatibility(clean.slice(0, -1).join(' '))) return null;
    const row = findVehicleCompatibility(clean.join(' '));
    if (!row) return null;
    const aliases = [...row.aliases, row.model, `${row.brand} ${row.model}`].map(svc.compactVehicleText);
    return aliases.some(a => a.includes(lastCompact)) ? row : null;
  }
  function findVehicleFromSplitMessages(senderId, currentText) {
    const cur = String(currentText || '').trim();
    if (!cur || cur.length > 40 || findVehicleCompatibility(cur)) return null;
    const frags = recentCustomerFragments(senderId, cur, 2);
    for (let n = 1; n <= frags.length; n++) {
      const parts = [...frags.slice(frags.length - n), cur];
      const row = matchSplitVehicleParts(parts);
      if (row) return { row, text: parts.join(' ') };
    }
    return null;
  }
  function shouldHoldForSplitVehicleMessage(senderId, text, attachments, receivedAt) {
    try {
      const cur = String(text || '').normalize('NFKC').trim();
      if ((attachments || []).length || !cur || cur.length > 40) return false;
      const later = (queuedCustomerTexts.get(String(senderId)) || [])
        .filter(x => x.receivedAt > Number(receivedAt || 0) && x.text.length <= 40).map(x => x.text).slice(0, 2);
      if (!later.length) return false;
      const before = [...recentCustomerFragments(senderId, cur, 2), cur];
      if (findVehicleCompatibility(before.join(' '))) return false;
      for (let k = 1; k <= later.length; k++) if (matchSplitVehicleParts([...before, ...later.slice(0, k)])) return true;
      return false;
    } catch (_) { return false; }
  }
  function savedRecentVehicleRow(senderId, maxAgeMs = 15 * 60 * 1000) {
    const c = ctx.getDb().customers[String(senderId || '')];
    if (!c || !c.vehicleModelUpdatedAt) return null;
    if (Date.now() - new Date(c.vehicleModelUpdatedAt).getTime() > maxAgeMs) return null;
    return savedVehicleRow(c);
  }
  function productHasMedia(p) { return Boolean(p) && (getProductMediaUrls(p, 'videos').length > 0 || getProductMediaUrls(p, 'images').length > 0); }
  function pickSalesQuestion(senderId, opts = {}) {
    if (!config.SALES_QUESTIONS_ENABLED || opts.skip) return null;
    const c = ctx.ensureCustomer(senderId);
    const text = String(opts.customerText || '').trim();
    if (text && (isNo(text) || (text.length <= 25 && SALES_CLOSER_RE.test(normalizeText(text))))) return null;
    const asked = Array.isArray(c.salesAsked) ? c.salesAsked : [];
    const topic = getCurrentTopic(senderId), product = topic.product;
    const row = opts.vehicleRow || savedVehicleRow(c);
    const lightTopic = product ? LIGHT_PRODUCT_RE.test(`${product.name || ''} ${product.category || ''} ${topic.category || ''}`) : true;
    const confirmed = row && c.vehicleVariantConfirmed === true && Number(c.vehicleModelId) === row.id;
    const cands = [];
    if (row && row.ask && !confirmed && !vehicleVariantSpecified(row, text)) {
      const fam = findVehicleFamilyHint(row.model);
      cands.push({ kind: 'variant', key: `variant:${row.id}`, text: row.ask, pending: { kind: 'variant', rowId: row.id, word: fam ? fam.word : '' } });
    }
    if (!product) cands.push({ kind: 'product', key: 'product', text: 'আপনি ঠিক কোন পণ্যটি দেখছেন? পণ্যের নাম বা ছবি পাঠালে আমি দাম, ফিটিং ও সব তথ্য এখনই জানিয়ে দিচ্ছি 📸' });
    if (!row && lightTopic && topic.category === 'headlight') cands.push({ kind: 'vehicle', key: 'vehicle', text: `আপনার বাইক বা গাড়ির মডেল ও সাল কত? জানালে আমি এখনই মিলিয়ে বলে দিচ্ছি ${product ? 'এই লাইটটি' : 'লাইটটি'} সরাসরি ফিট হবে কি না 🏍️`, pending: { kind: 'vehicle' } });
    if (product && productHasMedia(product) && !alreadyServedMedia(senderId)) cands.push({ kind: 'media', key: `media:${product.id}`, text: 'লাইটের আলো কেমন হয় তা ভিডিও বা ছবিতে দেখতে চান? 🎥' });
    if (product) cands.push({ kind: 'order', key: `order:${product.id}`, repeatable: true, text: 'সব ঠিক থাকলে আপনি কি এটি অর্ডার করতে চাচ্ছেন, নাকি আরও কিছু জানার আছে?' });
    cands.push({ kind: 'more', key: 'more', repeatable: true, text: 'আর কোনো তথ্য লাগলে বলুন, আমি এখনই জানিয়ে দিচ্ছি 😊' });
    const allowed = x => (!opts.only || opts.only.includes(x.kind)) && !(opts.exclude || []).includes(x.kind);
    const usable = cands.filter(allowed);
    return usable.find(x => !asked.includes(x.key)) || usable.find(x => x.repeatable && asked[asked.length - 1] !== x.key) || null;
  }
  function appendSalesQuestion(senderId, reply, opts = {}) {
    try {
      const base = String(reply || '').trim();
      if (!base || !config.SALES_QUESTIONS_ENABLED || opts.skip) return reply;
      if (/[?？]/.test(base.split('\n').slice(-2).join('\n'))) return reply;
      if (base.includes(config.IMPOTECH_WEBSITE_URL)) return reply;
      if (!opts.forceQuestion) return base;
      const pick = pickSalesQuestion(senderId, opts);
      if (!pick) return base;
      markSalesAsked(senderId, pick.key);
      if (pick.pending) setPendingVehicleAsk(senderId, pick.pending);
      return `${base}\n\n${pick.text}`;
    } catch (err) { console.error('[Sales] question skipped:', err.message); return reply; }
  }

  function buildHeadlightConfirmTail() {
    const h4Prod = ctx.getProducts().find(p => getProductCategoryKey(p) === 'headlight');
    const deliv = ctx.getCatalogExtras()?.delivery || {};
    const inside = Number(deliv.insideGazipur ?? 50);
    const outside = Number(deliv.outsideGazipur ?? 100);
    const snippet = buildHeadlightBenefitsSnippet(h4Prod || null);
    if (h4Prod && h4Prod.price !== undefined && h4Prod.price !== null && String(h4Prod.price).trim() !== '') {
      const isFree = isFreeDeliveryProduct(h4Prod);
      const unit = Number(h4Prod.price);
      const delivInfo = isFree
        ? `সারাদেশে ফ্রি হোম ডেলিভারি ✅ (সর্বমোট ${unit} টাকা, হাতে পেয়ে ১২V-এ চেক করে টাকা দেবেন)`
        : `ডেলিভারি গাজীপুরে ${inside} টাকা (মোট ${unit + inside} টাকা) ও বাইরে ${outside} টাকা (মোট ${unit + outside} টাকা), হাতে পেয়ে ১২V-এ চেক করে টাকা দেবেন`;
      return `${snippet}\n${shortProductName(h4Prod)}-এর দাম ${h4Prod.price} টাকা (${delivInfo})।\nআপনি কি এটি অর্ডার করতে চাচ্ছেন, নাকি আরও কিছু জানার আছে?`;
    }
    return `${snippet}\nআপনি কি এটি অর্ডার করতে চাচ্ছেন, নাকি আরও কিছু জানার আছে?`;
  }

  function formatFitmentFaqReply(senderId, faq) {
    const ans = String(faq?.answer || '').trim();
    const isIncompatible = /^\s*না\b/.test(ans);
    if (isIncompatible) {
      if (config.SUGGESTIONS_ENABLED === true) {
        const fogProds = ctx.getProducts().filter(p => getProductCategoryKey(p) === 'foglight' && String(p.stockStatus || '').toUpperCase() !== 'OUT_OF_STOCK');
        if (fogProds.length) {
          return `${ans}\nতবে আপনার বাইকের আলো বাড়াতে চাইলে ইউনিভার্সাল ${fogProds.map(p => `${shortProductName(p)} (${p.price} টাকা)`).join(' বা ')} ফিট করতে পারেন।`;
        }
      }
      return ans;
    }
    const h4Prod = ctx.getProducts().find(p => getProductCategoryKey(p) === 'headlight');
    if (h4Prod) rememberActiveProduct(senderId, h4Prod);
    return `${ans}\n${buildHeadlightConfirmTail()}`;
  }

  function buildFitmentAnswerWithQuestion(senderId, customerText, fitmentContext) {
    const unknownModelReply = `${VEHICLE_FITMENT_HANDOFF_REPLY}\nআপনার বাইক বা গাড়ির পুরো নাম, সাল অথবা বর্তমান হেডলাইট সকেটের একটি ছবি পাঠান — আমরা এখনই মিলিয়ে নিশ্চিত করে জানাব! 📸`;
    const incomp = findIncompatibleHeadlightBike(customerText);
    if (incomp) {
      return buildIncompatibleHeadlightReply(incomp, { allowSuggestions: config.SUGGESTIONS_ENABLED, products: ctx.getProducts() });
    }
    const directRow = findVehicleCompatibility(customerText);
    const family = directRow ? null : findVehicleFamilyHint(customerText);
    if (family) {
      const key = `family:${family.key}`;
      if (salesAskedBefore(senderId, key)) return unknownModelReply;
      markSalesAsked(senderId, key);
      setPendingVehicleAsk(senderId, { kind: 'family', word: family.word });
      return `${family.ask}\nসঠিক মডেলটা জানালে আমি এখনই মিলিয়ে বলে দিচ্ছি H4 হেডলাইটটা আপনার বাইকে সরাসরি ফিট হবে কি না 🏍️`;
    }
    const row = directRow || getKnownVehicleCompatibility(senderId, customerText, fitmentContext);
    if (row) {
      const h4Prod = ctx.getProducts().find(p => getProductCategoryKey(p) === 'headlight');
      if (h4Prod) rememberActiveProduct(senderId, h4Prod);
      return `${buildVehicleFitmentReply(row)}\n${buildHeadlightConfirmTail()}`;
    }
    const faq = findHeadlightFitmentFaq(customerText);
    if (faq) return formatFitmentFaqReply(senderId, faq);
    return unknownModelReply;
  }

  function buildDynamicDeliveryReply(product = null, customerText = '') {
    const extras = ctx.getCatalogExtras() || {};
    const deliv = extras.delivery || {};
    const inside = Number(deliv.insideGazipur ?? 50);
    const outside = Number(deliv.outsideGazipur ?? 100);
    const timeIn = deliv.timeInside || '১-২ কার্যদিবস';
    const timeOut = deliv.timeOutside || '২-৩ কার্যদিবস';
    const allProducts = ctx.getProducts();

    if (product) {
      const free = isFreeDeliveryProduct(product);
      const unit = Number(product.price);
      const hasPrice = Number.isFinite(unit) && unit > 0;
      if (free) {
        return `জ্বি ভাই, ${shortProductName(product)}-এ সারাদেশে ফ্রি হোম ডেলিভারি ✅ (${timeIn} গাজীপুরে ও ${timeOut} সারাদেশে)।${hasPrice ? ` তাই সর্বমোট ${unit} টাকাই পড়বে—কোনো অগ্রিম টাকা ছাড়া ক্যাশ অন ডেলিভারিতে হাতে পেয়ে ১২V লাইনে জ্বালিয়ে চেক করে টাকা দেবেন।` : ''}`;
      }
      const feeInText = hasPrice ? ` (মোট ${unit + inside} টাকা)` : '';
      const feeOutText = hasPrice ? ` (মোট ${unit + outside} টাকা)` : '';
      return `${shortProductName(product)}-এর ডেলিভারি চার্জ গাজীপুরের ভেতরে ${inside} টাকা${feeInText} [${timeIn}] এবং গাজীপুরের বাইরে সারাদেশে ${outside} টাকা${feeOutText} [${timeOut}]। কোনো অগ্রিম টাকা লাগবে না—ক্যাশ অন ডেলিভারিতে প্রোডাক্ট হাতে পেয়ে চেক করে টাকা দেবেন।`;
    }

    const freeProducts = allProducts.filter(p => isFreeDeliveryProduct(p));
    const freeLine = freeProducts.length
      ? `শুধুমাত্র ${freeProducts.map(shortProductName).join(', ')}-এ সারাদেশে ফ্রি হোম ডেলিভারি ✅ রয়েছে।`
      : 'বর্তমানে কোনো পণ্যেই আলাদা ফ্রি ডেলিভারি অফার নেই।';
    return `আমাদের ডেলিভারি চার্জ গাজীপুরের ভেতরে ${inside} টাকা (${timeIn}) এবং গাজীপুরের বাইরে সারাদেশে ${outside} টাকা (${timeOut})।\n${freeLine}\nএকসাথে একাধিক পণ্য নিলেও ডেলিভারি চার্জ একবারই প্রযোজ্য এবং কোনো অগ্রিম টাকা ছাড়াই ক্যাশ অন ডেলিভারিতে হাতে পেয়ে চেক করে টাকা দিতে পারবেন।`;
  }

  // ---------------------------------------------------------------------------
  // 4. Catalog-Grounded Self-Learning Engine (Learns Q&A & Admin Tone/Style)
  // ---------------------------------------------------------------------------
  function learnFromInteraction({ senderId = null, question = '', answer = '', source = 'self_learned_ai', product = null, category = null, tone = null } = {}) {
    try {
      if (typeof ctx.isSelfLearningEnabled === 'function' && !ctx.isSelfLearningEnabled()) return null;
      const q = String(question || '').normalize('NFKC').trim();
      const a = String(answer || '').normalize('NFKC').trim();
      if (!q || q.length < 3 || q.length > 350 || !a) return null;
      if (/^\s*[.\/!#\u0964]/.test(q) || extractPhone(q) || extractAddress(q)) return null;
      if (!isCatalogGroundedReply(a, ctx.getProducts(), ctx.getFaqs(), ctx.getCatalogExtras(), { source, isFreeDelivery: isFreeDeliveryProduct, product })) return null;

      let linkedProduct = product || findExactProduct(a, false) || findExactProduct(q, false) || (senderId ? findActiveProduct(senderId) : null);
      let linkedCategory = linkedProduct ? getProductCategoryKey(linkedProduct) : (category || detectCategoryKeys(`${q} ${a}`)[0] || 'GENERAL');
      const pid = linkedProduct ? String(linkedProduct.id) : null;

      const db = ctx.getDb();
      db.learnedExamples = Array.isArray(db.learnedExamples) ? db.learnedExamples : [];
      const qNorm = normalizeText(q);
      const toneInfo = tone || detectCustomerTone(q);

      const existing = db.learnedExamples.find(e => {
        const sameScope = (e.productId || null) === pid && (e.category || 'GENERAL') === linkedCategory;
        if (!sameScope) return false;
        const eNorm = normalizeText(e.question || '');
        return eNorm === qNorm || scoreRecord(q, { question: e.question }, ['question']) >= 28;
      });

      const nowIso = new Date().toISOString();
      if (existing) {
        if (source === 'admin_reply') {
          existing.answer = a;
          existing.source = 'admin_reply';
          existing.score = Math.min(25, Number(existing.score || 0) + 3);
        } else {
          existing.score = Math.min(25, Number(existing.score || 0) + 1);
          existing.positiveOutcomes = Number(existing.positiveOutcomes || 0) + 1;
        }
        existing.tone = toneInfo.label;
        existing.script = toneInfo.script;
        existing.register = toneInfo.register;
        existing.at = nowIso;
        ctx.saveStorage();
        return existing;
      }

      const entry = {
        id: 'lrn_' + crypto.randomUUID().slice(0, 8),
        question: q,
        answer: a,
        productId: pid,
        category: linkedCategory,
        tone: toneInfo.label,
        script: toneInfo.script,
        register: toneInfo.register,
        source,
        score: source === 'admin_reply' ? 6 : 2,
        uses: 0,
        positiveOutcomes: source === 'self_learned_ai' ? 1 : 0,
        at: nowIso
      };
      db.learnedExamples.push(entry);
      if (db.learnedExamples.length > 300) {
        db.learnedExamples.sort((x, y) => (Number(y.score || 0) - Number(x.score || 0)) || (Date.parse(y.at || 0) - Date.parse(x.at || 0)));
        db.learnedExamples.splice(300);
      }
      ctx.saveStorage();
      return entry;
    } catch (err) {
      console.error('[LEARN] learnFromInteraction failed:', err.message);
      return null;
    }
  }

  function learnFromAdminReply(senderId, adminText) {
    try {
      if (typeof ctx.isSelfLearningEnabled === 'function' && !ctx.isSelfLearningEnabled()) return null;
      const a = String(adminText || '').normalize('NFKC').trim();
      if (!a || a.length < 8 || /^\s*[.\/!#\u0964]/.test(a)) return null;

      const hist = ctx.getHistory(senderId);
      const qParts = [];
      for (let i = hist.length - 1; i >= 0; i--) {
        if (hist[i].role === 'user') {
          const txt = String(hist[i].text || '').trim();
          if (txt && !txt.startsWith('[') && txt.length >= 3 && !extractPhone(txt) && !extractAddress(txt)) {
            qParts.unshift(txt);
            if (qParts.length >= 2) break;
          }
        } else if (qParts.length) {
          break;
        }
      }
      const customerQuestion = qParts.join(' | ').trim();
      if (!customerQuestion) return null;
      const topic = getCurrentTopic(senderId);
      return learnFromInteraction({
        senderId,
        question: customerQuestion,
        answer: a,
        source: 'admin_reply',
        product: topic.product,
        category: topic.category,
        tone: detectCustomerTone(customerQuestion)
      });
    } catch (err) {
      console.error('[LEARN] learnFromAdminReply failed:', err.message);
      return null;
    }
  }

  function selectRelevantLearnedExamples(query = '', topic = null, tone = null, limit = 5) {
    const db = ctx.getDb();
    const list = Array.isArray(db.learnedExamples) ? db.learnedExamples : [];
    if (!list.length) return [];
    const prods = ctx.getProducts(), allFaqs = ctx.getFaqs(), extras = ctx.getCatalogExtras();
    const activePid = topic?.product ? String(topic.product.id) : null;
    const activeCat = topic?.category || null;

    const ranked = [];
    for (const e of list) {
      if (!e?.question || !e?.answer || Number(e.score || 0) <= -2) continue;
      if (e.productId && !prods.some(p => String(p.id) === String(e.productId))) continue;
      const linkedP = e.productId ? prods.find(p => String(p.id) === String(e.productId)) : null;
      if (!isCatalogGroundedReply(e.answer, prods, allFaqs, extras, { source: e.source, isFreeDelivery: isFreeDeliveryProduct, product: linkedP })) continue;

      if (activePid) {
        const matchesProduct = e.productId && String(e.productId) === activePid;
        const matchesGeneral = !e.productId && (!e.category || e.category === 'GENERAL' || e.category === activeCat);
        if (!matchesProduct && !matchesGeneral) continue;
      } else if (activeCat) {
        if (e.category && e.category !== 'GENERAL' && e.category !== activeCat) continue;
      }

      const sim = scoreRecord(query, e, ['question']);
      const toneBonus = (tone?.script && e.script === tone.script ? 4 : 0) + (tone?.register && e.register === tone.register ? 2 : 0);
      const sourceBonus = e.source === 'admin_reply' ? 10 : 2;
      const total = sim + toneBonus + sourceBonus + Math.min(Number(e.score || 0), 12);
      if (sim >= 6 || (e.source === 'admin_reply' && toneBonus >= 4) || (activePid && String(e.productId) === activePid && toneBonus >= 4)) {
        ranked.push({ e, total });
      }
    }
    ranked.sort((a, b) => b.total - a.total);
    return ranked.slice(0, limit).map(x => x.e);
  }

  function getAdminStyleSamples(limit = 3) {
    const list = Array.isArray(ctx.getDb().learnedExamples) ? ctx.getDb().learnedExamples : [];
    const prods = ctx.getProducts(), allFaqs = ctx.getFaqs(), extras = ctx.getCatalogExtras();
    return list
      .filter(e => e?.source === 'admin_reply' && e.question && e.answer && Number(e.score || 0) > 0)
      .filter(e => isCatalogGroundedReply(e.answer, prods, allFaqs, extras, { source: 'admin_reply', isFreeDelivery: isFreeDeliveryProduct }))
      .sort((a, b) => Date.parse(b.at || 0) - Date.parse(a.at || 0))
      .slice(0, limit);
  }

  function recordLearnedOutcome(learnedId, helpful = true) {
    if (!learnedId) return;
    const db = ctx.getDb();
    if (!Array.isArray(db.learnedExamples)) return;
    const idx = db.learnedExamples.findIndex(e => e.id === learnedId);
    if (idx < 0) return;
    const item = db.learnedExamples[idx];
    item.uses = Number(item.uses || 0) + 1;
    if (helpful) {
      item.score = Math.min(25, Number(item.score || 0) + 1);
      item.positiveOutcomes = Number(item.positiveOutcomes || 0) + 1;
    } else {
      item.score = Number(item.score || 0) - 2;
      if (item.score <= -2) db.learnedExamples.splice(idx, 1);
    }
    ctx.saveStorage();
  }

  function pruneStaleLearnedExamples() {
    const db = ctx.getDb();
    if (!Array.isArray(db.learnedExamples) || !db.learnedExamples.length) return 0;
    const prods = ctx.getProducts(), allFaqs = ctx.getFaqs(), extras = ctx.getCatalogExtras();
    const validIds = new Set(prods.map(p => String(p.id)));
    const before = db.learnedExamples.length;
    db.learnedExamples = db.learnedExamples.filter(e => {
      if (!e?.question || !e?.answer) return false;
      if (e.productId && !validIds.has(String(e.productId))) return false;
      const linkedP = e.productId ? prods.find(p => String(p.id) === String(e.productId)) : null;
      return isCatalogGroundedReply(e.answer, prods, allFaqs, extras, { source: e.source, isFreeDelivery: isFreeDeliveryProduct, product: linkedP });
    });
    const removed = before - db.learnedExamples.length;
    if (removed > 0) ctx.saveStorage();
    return removed;
  }

  // ---------------------------------------------------------------------------
  // 5. Orders & Follow-up Scheduler
  // ---------------------------------------------------------------------------
  const ORDER_DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
  function getOrderDraft(senderId) {
    const db = ctx.getDb(), id = String(senderId || ''), d = db.orderDrafts[id];
    if (!d) return null;
    if (!d.stage || Date.now() - Number(d.updatedAt || d.startedAt || 0) > ORDER_DRAFT_TTL_MS) { delete db.orderDrafts[id]; return null; }
    return d;
  }
  function identifyOrderedProduct(senderId, text) {
    const topic = resolveConversationTopic(text, senderId);
    if (topic.product) return topic.product;
    if (topic.categoryProducts.length > 1) return null;
    const matches = findRelevantProducts(text);
    return matches.length === 1 ? matches[0] : null;
  }
  function customerHasOrder(senderId) {
    const id = String(senderId || '');
    return ctx.getDb().orders.some(o => String(o.senderId || o.customerId || '') === id && !['CANCELLED','CANCELED','REJECTED'].includes(String(o.status || '').toUpperCase()));
  }
  function productNeedsVariantChoice(p) {
    const text = [p?.shortDescription, p?.description, ...(Array.isArray(p?.features) ? p.features : []), ...(Array.isArray(p?.specifications) ? p.specifications : [])].join(' ');
    return /কালার|রং|color|colour|ভ্যারিয়েন্ট|variant/i.test(text);
  }
  function paymentNote() {
    const pay = ctx.getCatalogExtras()?.payment;
    if (pay && String(pay.method || '').toUpperCase() === 'CASH_ON_DELIVERY' && pay.advanceRequired === false) return 'পেমেন্ট ক্যাশ অন ডেলিভারি—অগ্রিম কোনো টাকা লাগবে না।';
    return '';
  }
  function isFreeDeliveryProduct(p) {
    if (!p) return false;
    if (p.freeDelivery === false || String(p.freeDelivery).toLowerCase() === 'false') return false;
    if (p.freeDelivery === true || String(p.freeDelivery).toLowerCase() === 'true') return true;
    const freeIds = ctx.getCatalogExtras()?.delivery?.freeDeliveryProductIds;
    if (Array.isArray(freeIds) && freeIds.map(String).includes(String(p.id))) return true;
    return false;
  }
  function createMessengerOrder(senderId, draft, messageId) {
    const db = ctx.getDb(), id = String(senderId || '').trim();
    if (!id) throw new Error('Customer sender ID is required');
    if (messageId) { const existing = db.orders.find(o => o.sourceMessageId === messageId); if (existing) return { order: existing, created: false }; }
    const customer = db.customers[id] || {}, product = draft.product;
    const quantity = Math.min(MAX_ORDER_QTY, Math.max(1, Number(draft.quantity) || 1)), unitPrice = Number(product?.price), hasPrice = product?.price !== undefined && product?.price !== null && String(product.price).trim() !== '' && Number.isFinite(unitPrice) && unitPrice >= 0, subtotal = hasPrice ? unitPrice * quantity : null, deliveryFee = isFreeDeliveryProduct(product) ? 0 : getDeliveryFee(draft.address || customer.address || '', ctx.getCatalogExtras()?.delivery), total = subtotal !== null && deliveryFee !== null ? subtotal + deliveryFee : null;
    const selectedColor = draft.color || (getProductCategoryKey(product) === 'angelwings' ? customer.preferredColor : null) || null;
    const order = { id: 'order_' + crypto.randomUUID(), senderId: id, customerId: id, customerName: customer.name || `Customer ${id.slice(-4)}`, customerPhone: draft.phone || customer.phone || null, customerAddress: draft.address || customer.address || null, productId: product?.id || null, productName: product?.name || null, productPrice: product?.price ?? null, color: selectedColor, quantity, subtotal, deliveryFee, total, billingCurrency: 'BDT', customerMessage: draft.customerMessage || '', source: 'MESSENGER', sourceMessageId: messageId || null, status: 'PENDING_CONFIRMATION', humanTakeover: true, createdAt: new Date().toISOString() };
    db.orders.push(order); ctx.ensureCustomer(id);
    db.customers[id].lastOrderId = order.id; db.customers[id].lastOrderAt = order.createdAt; db.customers[id].phone = order.customerPhone; db.customers[id].address = order.customerAddress;
    cancelFollowup(id); ctx.saveStorage();
    return { order, created: true };
  }
  async function finalizeOrder(id, draft, product, text, messageId) {
    const db = ctx.getDb(), customer = ctx.ensureCustomer(id);
    if (draft.phone) customer.phone = draft.phone;
    if (draft.address) customer.address = draft.address;
    rememberActiveProduct(id, product);
    const selectedColor = draft.color || (getProductCategoryKey(product) === 'angelwings' ? customer.preferredColor : null) || null;
    const { order, created } = createMessengerOrder(id, {
      product, quantity: draft.quantity || 1, phone: draft.phone, address: draft.address, color: selectedColor,
      customerMessage: (draft.notes || []).join(' | ') || text
    }, messageId);
    delete db.orderDrafts[id]; delete db.pendingHandover[id];
    const pauseOpts = config.HUMAN_REPLY_PAUSE_MS > 0 ? { expiresInMs: config.HUMAN_REPLY_PAUSE_MS } : {};
    await ctx.setTakeoverState(id, true, 'Order details received (address + mobile number)', pauseOpts);
    if (!created) return true;
    const fee = order.deliveryFee === 0 ? 'ফ্রি' : (order.deliveryFee === null || order.deliveryFee === undefined ? 'ঠিকানা অনুযায়ী' : `${order.deliveryFee} টাকা`);
    const lines = ['ধন্যবাদ! আপনার অর্ডারের তথ্য পেয়েছি। ✅', `পণ্য: ${shortProductName(product)}${order.color ? ` (${order.color})` : ''} × ${order.quantity}`];
    if (order.subtotal !== null && order.subtotal !== undefined) lines.push(`মূল্য: ${order.subtotal} টাকা | ডেলিভারি: ${fee}${order.total !== null && order.total !== undefined ? ` | সর্বমোট: ${order.total} টাকা` : ''}`);
    lines.push(`ঠিকানা: ${order.customerAddress}`, `মোবাইল: ${order.customerPhone}`, `আমাদের প্রতিনিধি শীঘ্রই যোগাযোগ করে অর্ডারটি নিশ্চিত করবেন। প্রয়োজনে কল করুন: ${config.HELPLINE}`);
    await ctx.sendFacebookMessage(id, lines.join('\n'), { skipQuickFollowup: true });
    return true;
  }
  async function handleOrderFlow(senderId, text, messageId) {
    const db = ctx.getDb(), id = String(senderId || '');
    if (!id) return false;
    const customerText = String(text || '').normalize('NFKC').trim();
    const c = ctx.ensureCustomer(id), now = Date.now();
    c.lastOrderIntentAt = new Date(now).toISOString();
    delete db.pendingHandover[id];
    cancelFollowup(id);
    let draft = getOrderDraft(id);
    if (!draft) draft = db.orderDrafts[id] = { stage: 'choose_product', startedAt: now, updatedAt: now, productId: null, quantity: null, phone: null, address: null, color: c.preferredColor || null, notes: [], prompts: 0, lastPromptAt: 0 };
    draft.updatedAt = now;
    const phoneBefore = Boolean(draft.phone);

    const chosenColor = extractAngelWingsColor(customerText);
    if (chosenColor) { c.preferredColor = chosenColor; draft.color = chosenColor; }

    const topic = resolveConversationTopic(customerText, id);
    const product = topic.product || identifyOrderedProduct(id, customerText) || findActiveProduct(id);
    if (!product) {
      draft.stage = 'choose_product';
      if (draft.prompts >= 3) {
        if (!draft.escalated) { draft.escalated = true; ctx.saveStorage(); await ctx.askHandoverConsent(id, 'Customer wants to order but the product is unclear'); }
        return true;
      }
      draft.prompts += 1; draft.lastPromptAt = now; ctx.saveStorage();
      const choices = (topic.categoryProducts && topic.categoryProducts.length ? topic.categoryProducts : ctx.getProducts()).slice(0, 6);
      const list = choices.map((p, i) => `${toBnDigitsSafe(i + 1)}) ${shortProductName(p)}`).join('\n');
      await ctx.sendFacebookMessage(id, `ধন্যবাদ! 😊 কোন পণ্যটি অর্ডার করতে চান? পণ্যের নাম লিখুন বা পণ্যের ছবি পাঠান:\n${list}`);
      return true;
    }

    draft.productId = String(product.id); draft.stage = 'awaiting_details';
    if (!draft.color && getProductCategoryKey(product) === 'angelwings' && c.preferredColor) draft.color = c.preferredColor;
    const qty = extractQuantity(customerText, product);
    if (qty && qty > MAX_ORDER_QTY) { ctx.saveStorage(); await ctx.sendFacebookMessage(id, `আপনি ${qty}টি লিখেছেন—সংখ্যাটি ঠিক আছে কি? কতটি নিতে চান নিশ্চিত করে জানাবেন (১ থেকে ${MAX_ORDER_QTY}-এর মধ্যে)।`); return true; }
    if (qty) draft.quantity = qty;
    const phone = extractPhone(customerText); if (phone) draft.phone = phone;
    let address = extractAddress(customerText);
    if (!address && phoneBefore && !phone) {
      const free = stripPhones(customerText);
      if (free.length >= 8 && !looksLikeQuestion(free) && !isNo(free) && !isExplicitOrderIntent(free) && !isHowToOrderQuestion(free)) address = cleanAddress(free);
    }
    if (address) draft.address = address;
    if (customerText && customerText.length <= 300) draft.notes = [...(draft.notes || []), customerText.slice(0, 300)].slice(-5);
    ctx.saveStorage();
    if (draft.phone && draft.address) return finalizeOrder(id, draft, product, customerText, messageId);

    if (draft.prompts >= 4) {
      if (!draft.escalated) { draft.escalated = true; ctx.saveStorage(); await ctx.askHandoverConsent(id, 'Order details still incomplete'); }
      return true;
    }
    const first = draft.prompts === 0;
    draft.prompts += 1; draft.lastPromptAt = now; ctx.saveStorage();
    const needAddress = !draft.address, needPhone = !draft.phone;
    if (!first) {
      const need = [needAddress ? 'সম্পূর্ণ ঠিকানা' : '', needPhone ? 'সচল মোবাইল নম্বর' : ''].filter(Boolean).join(' ও ');
      await ctx.sendFacebookMessage(id, `ঠিক আছে! অর্ডারটি সম্পন্ন করতে এখন শুধু ${need} পাঠান। 😊`);
      return true;
    }
    const hasPrice = product.price !== undefined && product.price !== null && String(product.price).trim() !== '';
    const items = [];
    if (needAddress) items.push('সম্পূর্ণ ঠিকানা (জেলা ও থানা/উপজেলাসহ)');
    if (needPhone) items.push('সচল মোবাইল নম্বর');
    const needsColorAsk = productNeedsVariantChoice(product) && !draft.color;
    if (!draft.quantity) items.push(`কতটি নেবেন${needsColorAsk ? ' এবং পছন্দের কালার/ভ্যারিয়েন্ট' : ''} (না জানালে ১টি ধরা হবে)`);
    const lines = [
      `ধন্যবাদ! 😊 আপনি “${shortProductName(product)}${draft.color ? ` (${draft.color})` : ''}”${hasPrice ? ` (দাম ${product.price} টাকা)` : ''} অর্ডার করতে চাচ্ছেন।`,
      'অর্ডার নিশ্চিত করতে এই তথ্যগুলো এক মেসেজে পাঠান:',
      ...items.map((x, i) => `${toBnDigitsSafe(i + 1)}) ${x}`)
    ];
    const pay = paymentNote(); if (pay) lines.push(pay);
    await ctx.sendFacebookMessage(id, lines.join('\n'));
    return true;
  }

  function cancelFollowup(senderId) {
    const db = ctx.getDb(), id = String(senderId || ''), timer = config.followupTimers.get(id);
    if (timer) clearTimeout(timer);
    config.followupTimers.delete(id);
    if (db.scheduledFollowups[id]) { delete db.scheduledFollowups[id]; ctx.saveStorage(); }
  }
  function scheduleFollowup(senderId, lastAt = Date.now()) {
    const db = ctx.getDb(), id = String(senderId || '');
    if (!id) return; cancelFollowup(id); if (ctx.getTakeoverState(id) || customerHasOrder(id)) return;
    const at = new Date(lastAt).getTime(); if (!Number.isFinite(at)) return;
    db.scheduledFollowups[id] = { senderId: id, dueAt: at + config.FOLLOWUP_DELAY_MS, lastCustomerMessageAt: at, lastMessageId: db.customers[id]?.lastMessageId || null, status: 'PENDING' };
    ctx.saveStorage(); armFollowupTimer(id);
  }
  function armFollowupTimer(senderId) {
    const id = String(senderId), task = ctx.getDb().scheduledFollowups[id];
    if (!task || task.status !== 'PENDING') return;
    const old = config.followupTimers.get(id); if (old) clearTimeout(old);
    const timer = setTimeout(() => { config.followupTimers.delete(id); executeFollowup(id).catch(e => console.error('[FOLLOWUP]', e.message)); }, Math.min(Math.max(0, Number(task.dueAt) - Date.now()), 2147483647));
    if (timer.unref) timer.unref();
    config.followupTimers.set(id, timer);
  }
  function buildFollowupText(senderId) {
    const p = findActiveProduct(senderId);
    if (p) return `${shortProductName(p)} সম্পর্কে আপনার কোনো প্রশ্ন থাকলে জানাবেন। ছবি, ভিডিও বা ডেলিভারি সম্পর্কেও জিজ্ঞেস করতে পারেন 😊`;
    return config.FOLLOWUP_MESSAGE;
  }
  async function executeFollowup(senderId) {
    const db = ctx.getDb(), id = String(senderId), task = db.scheduledFollowups[id];
    if (!task || task.status !== 'PENDING') return;
    const c = db.customers[id];
    if (!c || ctx.getTakeoverState(id) || customerHasOrder(id)) { delete db.scheduledFollowups[id]; ctx.saveStorage(); return; }
    if (Date.now() < Number(task.dueAt)) { armFollowupTimer(id); return; }
    const last = new Date(c.lastCustomerMessageAt || c.lastActive || 0).getTime();
    if (!last || Date.now() - last >= 24 * 60 * 60 * 1000) { delete db.scheduledFollowups[id]; ctx.saveStorage(); return; }
    if (last > Number(task.lastCustomerMessageAt || 0)) { scheduleFollowup(id, last); return; }
    const sent = await ctx.sendFacebookMessage(id, buildFollowupText(id));
    task.status = sent ? 'SENT' : 'FAILED'; task.sentAt = new Date().toISOString(); ctx.saveStorage();
  }
  function restoreFollowupTasks() {
    const db = ctx.getDb();
    for (const [id, t] of Object.entries(db.scheduledFollowups)) {
      if (!t || t.status !== 'PENDING') continue;
      if (ctx.getTakeoverState(id) || customerHasOrder(id)) { delete db.scheduledFollowups[id]; continue; }
      armFollowupTimer(id);
    }
    ctx.saveStorage();
  }

  // ---------------------------------------------------------------------------
  // 6. Chat Control & Page Inbox Echo Handling
  // ---------------------------------------------------------------------------
  function noteChatCommand(source, label) {
    config.chatControlStats.commandsHandled++;
    config.chatControlStats.lastCommand = label;
    config.chatControlStats.lastCommandAt = new Date().toISOString();
    config.chatControlStats.lastCommandSource = source;
  }
  function isChatAdmin(senderId) {
    const id = String(senderId || ''), db = ctx.getDb();
    return config.ADMIN_PSIDS.has(id) || (Array.isArray(db.settings?.adminPsids) && db.settings.adminPsids.includes(id));
  }
  async function setGlobalAiPause(on) {
    const db = ctx.getDb();
    db.isGlobalPaused = Boolean(on);
    if (db.isGlobalPaused) for (const id of Object.keys(db.scheduledFollowups)) cancelFollowup(id);
    ctx.saveStorage();
    try { await ctx.getPersistChain(); } catch (err) { console.error('[ChatControl] Global pause persistence failed:', err.message); }
    console.log(`[ChatControl] GLOBAL AI ${db.isGlobalPaused ? 'OFF' : 'ON'}`);
    return db.isGlobalPaused;
  }
  async function applyChatCommandToCustomer(customerId, cmd, source) {
    const db = ctx.getDb(), id = String(customerId), label = `.${cmd.word}`, argMs = cmd.args ? parseDurationMs(cmd.args) : null;
    let note;
    if (cmd.action === 'on') {
      delete db.pendingHandover[id];
      await ctx.setTakeoverState(id, false, `Chat command ${label} (${source})`);
      note = 'AI আবার চালু হয়েছে';
      if (db.isGlobalPaused) note += ' (⚠️ তবে গ্লোবাল AI বন্ধ আছে — সবার জন্য চালু করতে .allon দিন)';
    } else if (cmd.action === 'oneoff') {
      const ms = argMs || config.ONE_OFF_PAUSE_MS;
      await ctx.setTakeoverState(id, true, `Chat command ${label} (${source})`, { expiresInMs: ms });
      note = `শুধু এই কাস্টমারের AI ${formatDuration(ms)} বন্ধ; এরপর নিজে থেকে চালু হবে (আগে চালু করতে .ai)`;
    } else {
      await ctx.setTakeoverState(id, true, `Chat command ${label} (${source})`, argMs ? { expiresInMs: argMs } : {});
      note = argMs ? `AI ${formatDuration(argMs)} বন্ধ; এরপর নিজে থেকে চালু হবে` : 'AI বন্ধ — আবার চালু করতে .ai লিখুন';
    }
    noteChatCommand(source, `${label} → …${id.slice(-4)}`);
    return note;
  }
  function findCustomersByRef(ref) {
    const q = bnToEnDigits(String(ref || '')).trim().toLowerCase();
    const all = Object.values(ctx.getDb().customers).filter(c => c && c.id && !isChatAdmin(c.id) && !String(c.id).startsWith('eval_'));
    const byRecent = list => list.sort((a, b) => Date.parse(b.lastActive || 0) - Date.parse(a.lastActive || 0));
    if (!q || q === 'last' || q === 'latest' || q === 'শেষ') return byRecent(all).slice(0, 1);
    if (/^\d{3,}$/.test(q)) return byRecent(all.filter(c => String(c.id).endsWith(q)));
    return byRecent(all.filter(c => String(c.name || '').toLowerCase().includes(q) || String(c.id).toLowerCase() === q));
  }
  function describeCustomer(c) { return `${c.name || 'Customer'} (…${String(c.id).slice(-4)})`; }

  async function handleAdminChatCommand(senderId, rawText) {
    const id = String(senderId || ''), cmd = parseChatCommand(rawText), db = ctx.getDb();
    if (!cmd) return false;
    const reply = text => ctx.sendFacebookMessage(id, text, { metadata: config.ADMIN_ECHO_METADATA });
    if (cmd.action === 'myid') {
      await reply(`আপনার Messenger ID (PSID): ${id}\n${isChatAdmin(id) ? '✅ আপনি অ্যাডমিন হিসেবে যুক্ত আছেন। .help লিখে কমান্ড দেখুন।' : 'অ্যাডমিন কন্ট্রোল চালু করতে এই ID সার্ভারের ADMIN_PSIDS-এ যোগ করুন (অথবা ADMIN_CHAT_PASSCODE সেট করে .login <পাসকোড> লিখুন)।'}`);
      return true;
    }
    if (cmd.action === 'login') {
      if (!config.ADMIN_CHAT_PASSCODE) return false;
      if (isChatAdmin(id)) { await reply('✅ আপনি আগে থেকেই অ্যাডমিন। .help লিখে কমান্ড দেখুন।'); return true; }
      const rec = config.loginAttempts.get(id), fresh = !rec || Date.now() - rec.windowStart > 3600000;
      if (!fresh && rec.count >= 5) { await reply('অনেকবার ভুল পাসকোড দেওয়া হয়েছে। কিছুক্ষণ পরে চেষ্টা করুন।'); return true; }
      const a = Buffer.from(cmd.args), b = Buffer.from(config.ADMIN_CHAT_PASSCODE);
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
        db.settings = db.settings && typeof db.settings === 'object' ? db.settings : {};
        db.settings.adminPsids = [...new Set([...(Array.isArray(db.settings.adminPsids) ? db.settings.adminPsids : []), id])];
        config.loginAttempts.delete(id); ctx.saveStorage(); noteChatCommand('admin-chat', '.login');
        await reply('✅ অ্যাডমিন হিসেবে যুক্ত হয়েছেন। .help লিখে কমান্ড দেখুন।');
      } else {
        config.loginAttempts.set(id, fresh ? { count: 1, windowStart: Date.now() } : { count: rec.count + 1, windowStart: rec.windowStart });
        await reply('পাসকোড মেলেনি।');
      }
      return true;
    }
    if (!isChatAdmin(id)) return false;
    if (cmd.action === 'logout') {
      if (Array.isArray(db.settings?.adminPsids)) db.settings.adminPsids = db.settings.adminPsids.filter(x => x !== id);
      ctx.saveStorage(); await reply(config.ADMIN_PSIDS.has(id) ? 'আপনি ADMIN_PSIDS-এ আছেন; সার্ভারের environment থেকে সরালে তবেই অ্যাডমিন থাকা বন্ধ হবে।' : 'অ্যাডমিন অ্যাক্সেস সরানো হয়েছে।');
      return true;
    }
    noteChatCommand('admin-chat', `.${cmd.word}${cmd.args ? ' ' + cmd.args : ''}`);
    if (cmd.action === 'help') { await reply(buildAdminChatHelp(config.ONE_OFF_PAUSE_MS)); return true; }
    if (cmd.action === 'all_off' || cmd.action === 'all_on') {
      await setGlobalAiPause(cmd.action === 'all_off');
      await reply(cmd.action === 'all_off' ? '⏸️ সব কাস্টমারের জন্য AI বন্ধ করা হয়েছে। চালু করতে .allon লিখুন।' : '▶️ সব কাস্টমারের জন্য AI চালু করা হয়েছে (যাদের আলাদা করে বন্ধ করা আছে তাদের বাদে)।');
      return true;
    }
    if (cmd.action === 'list') {
      const paused = Object.keys(db.takeovers).filter(cid => ctx.getTakeoverState(cid) && !isChatAdmin(cid));
      const lines = paused.slice(0, 15).map((cid, i) => {
        const t = db.takeovers[cid] || {}, left = t.expiresAt ? ` — ${formatDuration(Number(t.expiresAt) - Date.now())} পরে চালু` : ' — .ai না দেওয়া পর্যন্ত';
        return `${i + 1}) ${describeCustomer(db.customers[cid] || { id: cid })}${left}`;
      });
      await reply(`${db.isGlobalPaused ? '⚠️ গ্লোবাল AI বন্ধ আছে (.allon দিন)।\n' : ''}${lines.length ? `AI বন্ধ আছে (${paused.length} জন):\n${lines.join('\n')}` : 'এই মুহূর্তে কোনো কাস্টমারের AI আলাদা করে বন্ধ নেই।'}`);
      return true;
    }
    if (cmd.action === 'status') {
      const s2 = config.chatControlStats, paused = Object.keys(db.takeovers).filter(cid => ctx.getTakeoverState(cid)).length;
      await reply(`গ্লোবাল AI: ${db.isGlobalPaused ? 'বন্ধ ⏸️' : 'চালু ▶️'}\nAI বন্ধ কাস্টমার: ${paused} জন\nPage Inbox echo: ${s2.echoEvents ? `পাওয়া যাচ্ছে ✅ (সর্বশেষ ${s2.lastEchoAt})` : '⚠️ এখনো কোনো echo আসেনি — Meta App → Webhooks → Page-এ message_echoes সাবস্ক্রাইব করুন'}\nসর্বশেষ কমান্ড: ${s2.lastCommand || '—'}`);
      return true;
    }
    const tokens = cmd.args.split(/\s+/).filter(Boolean);
    let durationArg = '', refTokens = tokens;
    if (cmd.action !== 'on' && tokens.length) {
      const last = tokens[tokens.length - 1];
      const lastIsDuration = parseDurationMs(last) !== null && (tokens.length >= 2 || /[a-zA-Z\u0980-\u09ff]/.test(last) || bnToEnDigits(last).replace(/\D/g, '').length <= 2);
      if (lastIsDuration) { durationArg = last; refTokens = tokens.slice(0, -1); }
    }
    const matches = findCustomersByRef(refTokens.join(' '));
    if (!matches.length) { await reply('কোনো কাস্টমার খুঁজে পাইনি। নামের অংশ বা ID-এর শেষ ৩-৪ ডিজিট লিখুন (যেমন .human 4321)।'); return true; }
    if (matches.length > 1) {
      await reply(`একাধিক কাস্টমার মিলেছে, আরও নির্দিষ্ট করুন:\n${matches.slice(0, 5).map((c, i) => `${i + 1}) ${describeCustomer(c)}`).join('\n')}\nউদাহরণ: .${cmd.word} ${String(matches[0].id).slice(-4)}`);
      return true;
    }
    const note = await applyChatCommandToCustomer(matches[0].id, { ...cmd, args: durationArg }, 'admin-chat');
    await reply(`✅ ${describeCustomer(matches[0])}: ${note}`);
    return true;
  }

  async function handlePageEcho(event, message) {
    try {
      const customerId = String(event?.recipient?.id || ''), db = ctx.getDb();
      if (!customerId || !message) {
        config.chatControlStats.lastEchoError = 'Echo event had no recipient/customer ID';
        return;
      }
      const text = String(message.text || '').normalize('NFKC').replace(/[\u200b-\u200d\u2060\ufeff]/g, '').trim();
      config.chatControlStats.lastEchoRecipientId = customerId;
      config.chatControlStats.lastEchoText = text.slice(0, 160);
      config.chatControlStats.lastEchoError = null;
      const meta = String(message.metadata || '');
      if (meta.startsWith('IMPOTECH_') || (message.mid && ctx.hasBotSentMid(String(message.mid)))) return;

      const cmd = text ? parseChatCommand(text) : null;
      if (cmd) {
        config.chatControlStats.lastEchoCommand = `.${cmd.word}`;
        if (['off', 'oneoff', 'on'].includes(cmd.action)) {
          if (cmd.args && parseDurationMs(cmd.args) === null) return;
          await applyChatCommandToCustomer(customerId, cmd, 'page-inbox');
          return;
        }
        if (cmd.action === 'all_off' || cmd.action === 'all_on') {
          await setGlobalAiPause(cmd.action === 'all_off');
          noteChatCommand('page-inbox', `.${cmd.word}`);
          return;
        }
        if (['list', 'status', 'help', 'myid', 'login', 'logout'].includes(cmd.action)) return;
      }

      if (!config.AUTO_TAKEOVER_ON_ADMIN_REPLY || db.isGlobalPaused) return;
      if (text && (AUTOMATED_META_ECHO_RE.test(text) || (config.HUMAN_ECHO_IGNORE_RE && config.HUMAN_ECHO_IGNORE_RE.test(text)))) return;

      ctx.ensureCustomer(customerId);
      if (typeof ctx.recordAdminEcho === 'function') {
        ctx.recordAdminEcho(customerId, text || '[Admin Media]', message.mid || null);
      }
      const existing = db.takeovers[customerId];
      if (existing?.isPaused && !existing.expiresAt && ctx.getTakeoverState(customerId)) return;
      const pauseOpts = config.HUMAN_REPLY_PAUSE_MS > 0 ? { expiresInMs: config.HUMAN_REPLY_PAUSE_MS } : {};
      await ctx.setTakeoverState(customerId, true, 'Admin messaged customer directly from Page Inbox', pauseOpts);
    } catch (err) {
      config.chatControlStats.lastEchoError = err?.message || String(err);
      console.error('[Takeover] Echo handling failed:', err.message);
    }
  }

  return {
    findExactProduct, findBestProductFuzzy, findRelevantProducts, findRelevantFaqs, findBestFaqMatch, findHeadlightFitmentFaq, catalogProductForUrl,
    findActiveProduct, getActiveCategory, rememberActiveProduct, clearActiveProduct, setActiveCategory, getCurrentTopic,
    resolveConversationTopic, syncActiveProductFromReply,
    getProductMediaUrls, getMediaTypes, isLightQualityQuestion, getProductMediaReply,
    markServed, alreadyServedMedia, isMediaOfferLine, customerAskedMediaBefore, sendCurrentMedia,
    rememberVehicleModel, getKnownVehicleCompatibility,
    setPendingVehicleAsk, resolvePendingVehicleAnswer, noteQueuedCustomerText, findVehicleFromSplitMessages, shouldHoldForSplitVehicleMessage, savedRecentVehicleRow,
    appendSalesQuestion, formatFitmentFaqReply, buildHeadlightConfirmTail, buildFitmentAnswerWithQuestion, buildDynamicDeliveryReply,
    learnFromInteraction, learnFromAdminReply, selectRelevantLearnedExamples, getAdminStyleSamples, recordLearnedOutcome, pruneStaleLearnedExamples,
    getOrderDraft, customerHasOrder, isFreeDeliveryProduct, finalizeOrder, handleOrderFlow,
    cancelFollowup, scheduleFollowup, armFollowupTimer, restoreFollowupTasks,
    setGlobalAiPause, handleAdminChatCommand, handlePageEcho
  };
};
