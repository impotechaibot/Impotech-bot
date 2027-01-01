'use strict';

const fs = require('fs');
const path = require('path');
const axios = require('axios');

const INSTRUCTIONS_PATH = path.join(__dirname, 'bot-instructions.md');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

let cachedInstructions = { mtimeMs: 0, text: '', checkedAt: 0 };

function getCustomBotInstructions() {
  try {
    const now = Date.now();
    if (now - cachedInstructions.checkedAt < 30000 && cachedInstructions.text) {
      return cachedInstructions.text;
    }
    cachedInstructions.checkedAt = now;
    if (!fs.existsSync(INSTRUCTIONS_PATH)) return '';
    const stat = fs.statSync(INSTRUCTIONS_PATH);
    if (stat.mtimeMs !== cachedInstructions.mtimeMs) {
      cachedInstructions.text = fs.readFileSync(INSTRUCTIONS_PATH, 'utf8').trim().slice(0, 4200);
      cachedInstructions.mtimeMs = stat.mtimeMs;
    }
    return cachedInstructions.text;
  } catch (err) {
    console.warn('[INSTRUCTIONS] Failed to read bot-instructions.md:', err.message);
    return '';
  }
}

function defaultNormalize(value = '') {
  return String(value ?? '').normalize('NFKC').toLowerCase()
    .replace(/[\u200b-\u200d\u2060\ufeff]/g, '')
    .replace(/[^\p{L}\p{M}\p{N}\s৳$.-]/gu, ' ').replace(/\s+/g, ' ').trim()
    .replace(/ডিলিভারি/g, 'ডেলিভারি');
}

function toBnDigits(n) {
  return String(n).replace(/\d/g, d => '০১২৩৪৫৬৭৮৯'[Number(d)]);
}

function shortName(p) {
  const n = String(p?.name || '').replace(/[\u200b-\u200d\u2060\ufeff]/g, '').trim();
  const first = n.split(/[,(\/]/)[0].trim();
  return first.length >= 3 ? first : n;
}

function inferCategoryFromProduct(p) {
  if (!p) return null;
  const txt = `${p.name || ''} ${p.id || ''} ${p.category || ''}`.toLowerCase();
  if (/angel|eagle|dana|এঞ্জেল|উইংস|ডানা|ঈগল/.test(txt)) return 'angelwings';
  if (/headlight|head\s*light|হেডলাইট|হেড\s*লাইট|হ্যাড\s*লাইট|\bh\s*4\b/.test(txt)) return 'headlight';
  if (/fog|ফগ|ফোগ|ফক|lens|লেন্স|spotlight|স্পট/.test(txt)) return 'foglight';
  return null;
}

function resolveFreeDeliveryFlag(p, opts = {}) {
  if (!p) return false;
  if (typeof opts.freeDelivery === 'boolean') return opts.freeDelivery;
  if (typeof opts.isFreeDelivery === 'function') return Boolean(opts.isFreeDelivery(p));
  if (p.freeDelivery === false || String(p.freeDelivery).toLowerCase() === 'false') return false;
  if (p.freeDelivery === true || String(p.freeDelivery).toLowerCase() === 'true') return true;
  const freeIds = opts.delivery?.freeDeliveryProductIds;
  if (Array.isArray(freeIds) && freeIds.map(String).includes(String(p.id))) return true;
  return false;
}

function resolveUniversalFlag(p, opts = {}) {
  if (!p) return false;
  if (typeof opts.isUniversal === 'function') return Boolean(opts.isUniversal(p)?.universal);
  if (typeof p.universal === 'boolean') return p.universal;
  const full = [
    p.name, p.shortDescription, p.description,
    ...(Array.isArray(p.specifications) ? p.specifications : []),
    ...(Array.isArray(p.keywords) ? p.keywords : [])
  ].filter(Boolean).join(' ').toLowerCase();
  if (/সকেট\s*টাইপ\s*:\s*h4|h4\s*dedicated\s*plug/i.test(full)) return false;
  return /universal|ইউনিভার্সাল|12v\s*[-–]\s*80v|9v\s*(?:[-–]|থেকে)\s*45v/i.test(full);
}

// -----------------------------------------------------------------------------
// 1. Message Sanitization & Parallel Vision Image Fetching
// -----------------------------------------------------------------------------
function mergeMessageContents(prevContent, nextContent) {
  if (typeof prevContent === 'string' && typeof nextContent === 'string') {
    return `${prevContent}\n${nextContent}`.trim();
  }
  const toParts = c => Array.isArray(c) ? c : (String(c || '').trim() ? [{ type: 'text', text: String(c).trim() }] : []);
  return [...toParts(prevContent), ...toParts(nextContent)];
}

function sanitizeMessagesForOpenRouter(messages = []) {
  const cleaned = [];
  for (const m of messages) {
    if (!m || !m.role) continue;
    const isEmptyStr = typeof m.content === 'string' && !m.content.trim();
    const isEmptyArr = Array.isArray(m.content) && m.content.length === 0;
    if (isEmptyStr || isEmptyArr) continue;

    if (cleaned.length && cleaned[cleaned.length - 1].role === m.role && m.role !== 'system') {
      cleaned[cleaned.length - 1] = {
        role: m.role,
        content: mergeMessageContents(cleaned[cleaned.length - 1].content, m.content)
      };
    } else {
      cleaned.push({ role: m.role, content: m.content });
    }
  }
  return cleaned;
}

function detectImageMimeFromBuffer(buf, headerContentType = '') {
  if (buf && buf.length >= 12) {
    if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return 'image/jpeg';
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) return 'image/png';
    if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
    if (buf.subarray(0, 4).toString('ascii') === 'GIF8') return 'image/gif';
  }
  const ct = String(headerContentType || '').split(';')[0].trim().toLowerCase();
  if (ct.startsWith('image/')) return ct;
  return null;
}

async function fetchImagePartsForVision(imageAttachments = [], maxAttachmentBytes = 25 * 1024 * 1024) {
  const tasks = imageAttachments.map(async (att, i) => {
    const imgUrl = att?.payload?.url;
    if (!imgUrl) return [];
    try {
      const r = await axios.get(imgUrl, {
        responseType: 'arraybuffer',
        timeout: 12000,
        maxContentLength: maxAttachmentBytes,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; ImpotechBot/1.0)',
          'Accept': 'image/*,*/*;q=0.8'
        }
      });
      const buf = Buffer.from(r.data);
      const mime = buf.length ? detectImageMimeFromBuffer(buf, r.headers?.['content-type']) : null;
      if (!mime) {
        console.warn('[VISION] Downloaded attachment is not a recognized image mime, falling back to URL');
        return [
          { type: 'text', text: `বর্তমান মেসেজের গ্রাহকের ছবি ${i + 1}:` },
          { type: 'image_url', image_url: { url: imgUrl } }
        ];
      }
      return [
        { type: 'text', text: `বর্তমান মেসেজের গ্রাহকের ছবি ${i + 1}:` },
        { type: 'image_url', image_url: { url: `data:${mime};base64,${buf.toString('base64')}` } }
      ];
    } catch (err) {
      console.warn('[VISION] Failed to download image buffer, falling back to URL:', err.message);
      return [
        { type: 'text', text: `বর্তমান মেসেজের গ্রাহকের ছবি ${i + 1}:` },
        { type: 'image_url', image_url: { url: imgUrl } }
      ];
    }
  });
  const nested = await Promise.all(tasks);
  return nested.flat();
}

// -----------------------------------------------------------------------------
// 2. OpenRouter Fast Resilient Caller
// -----------------------------------------------------------------------------
async function callOpenRouterResilient({
  apiKey,
  url,
  model,
  fallbackModel = '',
  messages,
  maxTokens = 900,
  temperature = 0.1,
  timeoutMs = 25000,
  maxAttachmentBytes = 25 * 1024 * 1024,
  reasoning = null,
  omitReasoning = false,
  allowTruncated = false,
  noFallback = false,
  trimToSentence = text => text
}) {
  if (!apiKey) throw new Error('OPENROUTER_API_KEY is not configured');

  const safeMessages = sanitizeMessagesForOpenRouter(messages);
  const hasVisionInput = safeMessages.some(m => Array.isArray(m.content) && m.content.some(p => p?.type === 'image_url'));
  const baseMaxTokens = Math.max(Number(maxTokens) || 900, 500);

  const modelsToTry = [model];
  if (!noFallback) {
    if (hasVisionInput && model === 'xiaomi/mimo-v2.6-flash') {
      modelsToTry.push('xiaomi/mimo-v2.6-flash-mopd');
    }
    if (fallbackModel && !modelsToTry.includes(fallbackModel)) {
      modelsToTry.push(fallbackModel);
    }
  }

  let lastErr = null;
  let lastDetail = '';
  for (const activeModel of modelsToTry) {
    let reasoningMode = omitReasoning ? 'omit' : (reasoning ? 'custom' : 'disabled');
    let currentMaxTokens = baseMaxTokens;

    for (let attempt = 1; attempt <= 3; attempt++) {
      const payload = {
        model: activeModel,
        messages: safeMessages,
        max_tokens: currentMaxTokens,
        temperature
      };
      if (reasoningMode === 'custom') payload.reasoning = reasoning;
      else if (reasoningMode === 'disabled') payload.reasoning = { enabled: false };
      else if (reasoningMode === 'low') payload.reasoning = { effort: 'low' };

      try {
        const r = await axios.post(url, payload, {
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            'HTTP-Referer': 'https://github.com/impotechaibot/Impotech-bot',
            'X-Title': 'ImpoTech Messenger AI Bot'
          },
          timeout: hasVisionInput ? Math.max(timeoutMs, 45000) : timeoutMs,
          maxContentLength: maxAttachmentBytes,
          maxBodyLength: maxAttachmentBytes
        });

        const choice = r.data?.choices?.[0];
        if (!choice) throw new Error('OpenRouter returned no response choices');

        let reply = choice.message?.content;
        if (Array.isArray(reply)) {
          reply = reply.map(x => (typeof x === 'string' ? x : x?.text || '')).join('');
        }
        reply = String(reply || '').normalize('NFKC').trim();

        const hasReasoning = Boolean(
          choice.message?.reasoning ||
          choice.message?.reasoning_content ||
          (Array.isArray(choice.message?.reasoning_details) && choice.message.reasoning_details.length)
        );

        if (!reply && (choice.finish_reason === 'length' || hasReasoning) && attempt < 3) {
          currentMaxTokens = Math.min(Math.max(currentMaxTokens * 2, 2000), 6000);
          reasoningMode = reasoningMode === 'disabled' ? 'low' : 'omit';
          continue;
        }

        if (!reply) throw new Error(`AI response empty (finish_reason=${choice.finish_reason || 'unknown'})`);

        if (choice.finish_reason === 'length' && !allowTruncated) {
          const trimmed = trimToSentence(reply);
          if (trimmed.length >= 15) reply = trimmed;
          else if (attempt < 3) {
            currentMaxTokens = Math.min(Math.max(currentMaxTokens * 2, 2000), 6000);
            continue;
          } else {
            throw new Error('AI response truncated');
          }
        }
        return reply;
      } catch (e) {
        lastErr = e;
        const status = e.response?.status;
        const errMsg = e.response?.data?.error?.message ?? e.response?.data?.message ?? e.message;
        lastDetail = `[${activeModel} HTTP ${status || e.code || 'ERR'}] ${errMsg}`;
        console.error('[OpenRouter] Request failed', { model: activeModel, attempt, status: status ?? null, reasoningMode, message: errMsg });

        if (status === 400 && reasoningMode !== 'omit') {
          if (reasoningMode === 'disabled') {
            reasoningMode = 'low';
            currentMaxTokens = Math.max(currentMaxTokens, 2000);
          } else {
            reasoningMode = 'omit';
            currentMaxTokens = Math.max(currentMaxTokens, 2000);
          }
          continue;
        }

        const transient = status === 429 || (status >= 500 && status <= 599) || ['ECONNABORTED', 'ETIMEDOUT', 'ECONNRESET'].includes(e.code);
        if (transient && attempt < 2) {
          await sleep(800);
          continue;
        }
        break;
      }
    }
  }
  const err = new Error(lastDetail || lastErr?.message || 'OpenRouter request failed');
  err.response = lastErr?.response;
  throw err;
}

// -----------------------------------------------------------------------------
// 3. Sticker, Greeting, Thanks, Stock, Price (Live Catalog Delivery & Total) & Media
// -----------------------------------------------------------------------------
function isStickerAttachment(att) {
  if (!att || att.type !== 'image') return false;
  if (att.payload?.sticker_id) return true;
  const url = String(att.payload?.url || '');
  return /\/stickers\/|fbcdn\.net\/.*(?:sticker|emoji|t39\.1997-6)/i.test(url);
}

function isPureGreeting(text = '', checks = {}) {
  const t = defaultNormalize(text).replace(/[?!।,.~]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t || t.length > 65) return false;
  if (checks.hasProductOrCategory || checks.isPrice || checks.isStock || checks.isBilling || checks.isOrder) return false;
  return /^(?:get\s*started|start|hi+|hii+|hey+|hy+|hello+|helo+|hlw+|halo+|salam|slm|as\s*salamu\s*alaikum|assalamualaikum|assalamualikum|assalamu\s*alaikum|as\s*salamualikum|salamualikum|সালাম|আসসালামু\s*আলাইকুম|আসসালামুআলাইকুম|হ্যালো|হেলো|হাই|কেমন\s*আছেন|kemon\s*(?:achen|asen)|bhai|vai|vaiya|bro|sir)(?:\s+(?:bhai|vai|vaiya|bro|sir|apu|ভাই|ভাইয়া|স্যার|কেমন\s*আছেন|kemon\s*(?:achen|asen)))*$/i.test(t);
}

function buildGreetingReply(text = '', products = [], opts = {}) {
  const hasSalam = /salam|সালাম|আসসালামু/i.test(defaultNormalize(text));
  const opener = hasSalam ? 'ওয়ালাইকুমুস সালাম! 😊 ImpoTech BD-তে স্বাগতম।' : 'হ্যালো! ImpoTech BD-তে স্বাগতম 😊';
  if (opts.allowSuggestions === true) {
    const available = (products || []).filter(p => String(p.stockStatus || '').toUpperCase() !== 'OUT_OF_STOCK');
    const sample = available.slice(0, 4).map(p => `• ${shortName(p)}${p.price ? ` — ${p.price} টাকা` : ''}`).join('\n');
    if (sample) return `${opener} আমাদের কাছে বাইক ও গাড়ির লাইট রয়েছে:\n${sample}\nকোন লাইটটি সম্পর্কে জানতে চান বলুন! 🏍️💡`;
  }
  return `${opener} আপনার বাইক বা গাড়ির জন্য কোন লাইটটি খুঁজছেন নাম লিখুন অথবা ছবি পাঠান—আমি সঠিক তথ্য ও দাম জানিয়ে দিচ্ছি।`;
}

function isPureThanksOrAck(text = '') {
  const t = defaultNormalize(text).replace(/[?!।,.~]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t || t.length > 40) return false;
  return /^(?:thanks?|thank\s*you|tnx|thnx|tq|dhonnobad|ধন্যবাদ|থ্যাংকস|থ্যাঙ্ক|ok|okay|okk|accha|achha|আচ্ছা|ঠিক\s*আছে|thik\s*(?:ache|ase|ace)|bye|good\s*bye|বাই|আল্লাহ\s*হাফেজ|allah\s*hafez)(?:\s+(?:bhai|vai|vaiya|bro|sir|apu|ভাই|ভাইয়া|স্যার))?$/i.test(t);
}

function isPriceQuestionV2(text = '') {
  const t = defaultNormalize(text);
  return /\b(price|prise|priz|prize|pice|cost|how\s*much|rate|pp)\b|(?:^|\s)(?:দাম(?:টা|টি|ের)?|dam(?:ta)?|daam|koto)(?=$|\s|[?।!])|প্রাইস|মূল্য|কত\s*(?:টাকা|দাম)?|কতো\s*(?:টাকা|দাম)?|দাম\s*(?:কত|কতো|কি|কী)|দামটা|কততে|koto\s*(?:tk|taka)|dam\s*(?:koto|ki)|price\s*(?:koto|ki)|prise\s*koto/i.test(t);
}

function isGenericPriceQuestionV2(text = '') {
  return isPriceQuestionV2(text) && /^(?:দাম|দাম কত|দাম কতো|দাম কি|দাম কী|দামটা কত|কতো|কত|প্রাইস|প্রাইস কত|মূল্য|মূল্য কত|কত টাকা|কতো টাকা|কত দাম|price|prise|prize|price please|prise please|pp|price koto|prise koto|dam koto|dam ki|koto|koto tk|koto taka|how much|how much is it|what is the price|aita price koto|eta price koto|eita koto|aita koto|এটার দাম কত|এইটার দাম কত)$/.test(defaultNormalize(text));
}

function formatDeliverySummaryForProduct(p, opts = {}) {
  const unit = Number(p?.price);
  if (!Number.isFinite(unit)) return '';
  const isFree = resolveFreeDeliveryFlag(p, opts);
  const inside = Number(opts.delivery?.insideGazipur ?? 50);
  const outside = Number(opts.delivery?.outsideGazipur ?? 100);
  if (isFree) {
    return `🚚 ডেলিভারি: সারাদেশে ফ্রি হোম ডেলিভারি ✅ (তাই সর্বমোট ${unit} টাকাই পড়বে, ক্যাশ অন ডেলিভারি—হাতে পেয়ে ১২V-এ চেক করে টাকা দেবেন)।`;
  }
  return `🚚 হোম ডেলিভারি চার্জ: গাজীপুরের ভেতরে ${inside} টাকা (মোট ${unit + inside} টাকা) এবং বাইরে সারাদেশে ${outside} টাকা (মোট ${unit + outside} টাকা)—ক্যাশ অন ডেলিভারি, হাতে পেয়ে চেক করে টাকা দেবেন।`;
}

function getPriceReplyV2(p, opts = {}) {
  if (!p || p.price === undefined || p.price === null || String(p.price).trim() === '') return null;
  const out = String(p.stockStatus || '').toUpperCase() === 'OUT_OF_STOCK';
  if (out) return `${shortName(p)}-এর দাম ${p.price} টাকা (তবে এটি বর্তমানে স্টকে নেই)।`;
  const colorPrefix = opts.preferredColor ? `${opts.preferredColor} কালারটি আমাদের স্টকে আছে ✅। ` : '';
  const deliveryLine = formatDeliverySummaryForProduct(p, opts);
  return `${colorPrefix}${shortName(p)}-এর দাম ${p.price} টাকা।\n${deliveryLine}`.trim();
}

function isStockQuestion(text = '') {
  const t = defaultNormalize(text);
  if (/ব্যাটারি|ওয়ারেন্টি|গ্যারান্টি|ডেলিভারি|ফিটিং|ফিট|সকেট|কালার|warranty|delivery|fit/i.test(t)) return false;
  if (!/স্টক|stock/i.test(t) && /ছবি|ছহবি|ফটো|ফোটো|ফটু|পিকচার|পিকস?|ইমেজ|স্ক্রিনশট|ভিডিও|ভিডিয়ো|image|photo|picture|screenshot|\bpics?\b|\bpick\b|pich|chobi|chhobi|shobi|sobi|foto|fotu|video|vdo|\bvid\b|reel|রিল|clip/i.test(t)) {
    return false;
  }
  return /\b(available|avilable|availble|stock|stok|in\s*stock)\b|(?:^|\s)(?:ache|ase|ace|আছে|স্টক|পাবো|পাব)(?=$|\s|[?।!])|পাওয়া\s*যাবে|pawa\s*jabe|stock\s*(?:ache|ase|ace|status)|ki\s*ki\s*(?:light|product|item)?\s*(?:ache|ase|ace)|কী\s*কী\s*(?:লাইট|পণ্য|আইটেম)\s*আছে|কি\s*কি\s*(?:লাইট|পণ্য|আইটেম)\s*আছে/i.test(t);
}

function buildProductStockReply(p, products = [], opts = {}) {
  if (!p) return null;
  const out = String(p.stockStatus || '').toUpperCase() === 'OUT_OF_STOCK';
  const hasPrice = p.price !== undefined && p.price !== null && String(p.price).trim() !== '';
  if (out) {
    if (opts.allowSuggestions === true) {
      const alt = (products || []).filter(x => String(x.stockStatus || '').toUpperCase() !== 'OUT_OF_STOCK').slice(0, 2);
      const altLine = alt.length ? `\nচাইলে স্টকে থাকা ${alt.map(x => `${shortName(x)} (${x.price} টাকা)`).join(' বা ')} নিতে পারেন!` : '';
      return `দুঃখিত, ${p.name} বর্তমানে স্টকে নেই (Stock Out)। 😔${altLine}`;
    }
    return `দুঃখিত ভাই, ${shortName(p)} বর্তমানে স্টকে নেই (Stock Out)। 😔`;
  }
  const cat = inferCategoryFromProduct(p);
  const deliveryLine = hasPrice ? formatDeliverySummaryForProduct(p, opts) : '';
  const follow = cat === 'headlight'
    ? 'আপনি এটি কোন বাইক বা গাড়ির জন্য নিচ্ছেন মডেল নাম্বার বললে H4 ফিটমেন্ট চেক করে দিতে পারি 😊'
    : cat === 'angelwings'
      ? 'এতে সাদা, লাল ও নীল কালার আছে—আপনার কোন কালারটি পছন্দ?'
      : 'এই পণ্য সম্পর্কে আর কোনো কিছু জানার থাকলে জিজ্ঞেস করতে পারেন 😊';
  return [`জ্বি! ${shortName(p)} বর্তমানে স্টকে আছে ✅${hasPrice ? ` (দাম ${p.price} টাকা)` : ''}।`, deliveryLine, follow].filter(Boolean).join('\n');
}

function buildCatalogStockOverviewReply(products = []) {
  const inStock = products.filter(p => String(p.stockStatus || '').toUpperCase() !== 'OUT_OF_STOCK');
  const outStock = products.filter(p => String(p.stockStatus || '').toUpperCase() === 'OUT_OF_STOCK');
  if (!inStock.length) return 'দুঃখিত, বর্তমানে কোনো পণ্য স্টকে নেই।';
  const lines = ['আমাদের বর্তমানে স্টকে থাকা পণ্যগুলো: ✅'];
  inStock.forEach((p, i) => {
    lines.push(`${toBnDigits(i + 1)}) ${shortName(p)}${p.price ? ` — ${p.price} টাকা` : ''}`);
  });
  if (outStock.length) lines.push(`(স্টক শেষ: ${outStock.map(shortName).join(', ')})`);
  lines.push('আপনি কোনটি সম্পর্কে বিস্তারিত জানতে চান বলুন! 😊');
  return lines.join('\n');
}

const CUSTOMER_SENT_MEDIA_RE = /(?:pic|pics|pick|pich|photo|foto|fotu|image|video|chobi|chhobi|shobi|sobi|ছবি|ছহবি|ফটো|ফোটো|ফটু|পিক|ভিডিও)(?:টা|টি|গুলা|গুলো)?\s*(?:তো\s*)?(?:দিলাম|দিয়েছি|দিছি|পাঠালাম|পাঠিয়েছি|পাঠাইছি|দেখুন|দেখেন|dilam|disi|diyechi|dechi|pathalam|pathaisi|pathiyechi|dekhun|dekhen)|(?:already\s*sent|just\s*sent|i\s*sent|attached)\s*(?:the\s*)?(?:pic|photo|image|video)/i;
const ASKING_FOR_MEDIA_RE = /(?:দেন|দাও|দিন|দিবেন|দিয়েন|দিয়েন|পাঠান|পাঠাও|পাঠাবেন|দেখান|দেখাও|দেখাবেন|দেখতে|দেখব|দেখবো|দেখা\s*যাবে|লাগবে|চাই|হবে|আছে|den|dao|din|diben|diyen|pathan|pathao|pathaben|dekhan|dekhao|dekhaben|dekhte|dekhbo|lagbe|chai|hobe|ache|ase|ace|send|show|give|need|want|please|plz|pls|kothay)/i;

function getMediaTypesV2(text = '') {
  const v = defaultNormalize(text), types = [];
  if (CUSTOMER_SENT_MEDIA_RE.test(v) && !ASKING_FOR_MEDIA_RE.test(v)) return [];
  if (/ভিডিও|ভিডিয়ো|video|vdo|\bvid\b|reel|রিল|clip|ক্লিপ|অডিও\s*(?:দেন|দাও|দিন)/i.test(v)) types.push('videos');
  if (/ছবি|ছহবি|ফটো|ফোটো|ফটু|পিকচার|পিকস?|ইমেজ|স্ক্রিনশট|image|photo|picture|screenshot|\bpics?\b|\bpick\b|pich|chobi|chhobi|shobi|sobi|foto|fotu/i.test(v)) types.push('images');
  return types;
}

function isShortVisualReference(text = '') {
  const t = defaultNormalize(text).replace(/[.,?!।]+/g, ' ').trim();
  if (!t || t.length > 45) return false;
  if (CUSTOMER_SENT_MEDIA_RE.test(t)) return true;
  return /^(?:aita|eita|eta|ota|oita|seta|এইটা|এটা|ওটা|ওইটা|সেটা|pic|photo|image|ছবি|aita price|eita price|aita koto|price|prise|price koto|prise koto|available)$/.test(t);
}

// -----------------------------------------------------------------------------
// 4. Strict Catalog Scoping, Suggestions Toggle, 2-Step & 1-Min Media Return Follow-up
// -----------------------------------------------------------------------------
function buildCatalogChoicesForAI(products = [], lockedProduct = null, lockedCategory = null, opts = {}) {
  let scoped = products;
  if (lockedProduct) {
    scoped = products.filter(p => String(p.id) === String(lockedProduct.id));
  } else if (lockedCategory) {
    const byCat = products.filter(p => inferCategoryFromProduct(p) === lockedCategory);
    if (byCat.length) scoped = byCat;
  }
  const insideGazipur = Number(opts.delivery?.insideGazipur ?? 50);
  const outsideGazipur = Number(opts.delivery?.outsideGazipur ?? 100);
  const validHttps = arr => Array.isArray(arr) ? arr.filter(u => typeof u === 'string' && /^https:\/\//i.test(u)).slice(0, 3) : [];
  return scoped.map(p => {
    const free = resolveFreeDeliveryFlag(p, opts);
    const universal = resolveUniversalFlag(p, opts);
    const price = p.price ?? null;
    const numPrice = Number(price);
    return {
      id: String(p.id),
      name: String(p.name || ''),
      category: String(p.category || ''),
      price,
      freeDelivery: free,
      universal,
      totalInsideGazipur: Number.isFinite(numPrice) ? (free ? numPrice : numPrice + insideGazipur) : null,
      totalOutsideGazipur: Number.isFinite(numPrice) ? (free ? numPrice : numPrice + outsideGazipur) : null,
      stockStatus: p.stockStatus || (p.inStock === true ? 'IN_STOCK' : 'UNKNOWN'),
      media: {
        images: validHttps(p?.media?.images),
        videos: validHttps(p?.media?.videos)
      },
      keywords: Array.isArray(p.keywords) ? p.keywords.slice(0, 8) : [],
      features: Array.isArray(p.features) ? p.features.slice(0, 6) : [],
      specifications: Array.isArray(p.specifications) ? p.specifications.slice(0, 10) : [],
      description: String(p.shortDescription || p.description || '').slice(0, 260)
    };
  });
}

function buildOfflineCatalogFallback({ text, products, activeProduct, relevantProducts, bestFaq, delivery, isFreeDelivery, allowSuggestions = false }) {
  if (isPureGreeting(text, {})) return buildGreetingReply(text, products, { allowSuggestions });
  if (isStockQuestion(text)) {
    return activeProduct
      ? buildProductStockReply(activeProduct, products, { delivery, isFreeDelivery, allowSuggestions })
      : buildCatalogStockOverviewReply(products);
  }
  const target = activeProduct || (relevantProducts && relevantProducts.length === 1 ? relevantProducts[0] : null);
  if (target) {
    const out = String(target.stockStatus || '').toUpperCase() === 'OUT_OF_STOCK';
    const priceLine = target.price ? `দাম: ${target.price} টাকা` : '';
    const stockLine = out ? 'স্টক: বর্তমানে স্টকে নেই' : 'স্টক: ইন স্টক ✅';
    const deliveryLine = (!out && target.price) ? formatDeliverySummaryForProduct(target, { delivery, isFreeDelivery }) : '';
    const desc = String(target.shortDescription || target.description || '').slice(0, 180);
    const cat = inferCategoryFromProduct(target);
    const nudge = out ? '' : (
      cat === 'headlight' ? 'আপনার বাইক বা গাড়ির মডেল নাম্বার জানালে এটি ফিট হবে কি না বলে দিতে পারি।'
      : cat === 'angelwings' ? 'এতে সাদা, লাল ও নীল কালার আছে—কোন কালারটি নিতে চাচ্ছেন জানাবেন।'
      : 'এটি সম্পর্কে আরও কিছু জানার থাকলে জিজ্ঞেস করতে পারেন।'
    );
    return [shortName(target), [priceLine, stockLine].filter(Boolean).join(' | '), deliveryLine, desc, nudge].filter(Boolean).join('\n');
  }
  if (bestFaq && bestFaq.answer) return String(bestFaq.answer).trim();
  return null;
}

function appendSalesNudge(reply, {
  customerText = '',
  activeProduct = null,
  activeCategory = null,
  hasOrderDraft = false,
  customerState = null,
  forceSoftOrderPrompt = false,
  allowSuggestions = false
} = {}) {
  const base = String(reply || '').trim();
  if (!base || hasOrderDraft) return base;
  if (allowSuggestions !== true && !forceSoftOrderPrompt) return base;
  if (/[?？]/.test(base.split('\n').slice(-2).join('\n'))) return base;
  if (/(?:ঠিকানা|মোবাইল|অর্ডার\s*কর|অর্ডার\s*দিতে|মডেল\s*(?:নাম্বার|জানান|বলুন)|কোন\s*কালার|কিসের\s*জন্য|পরিষ্কার\s*ছবি|পণ্যের\s*নাম)/i.test(base)) return base;

  const t = defaultNormalize(customerText);
  if (!t || /^(?:না|no|nah|nope|ধন্যবাদ|thanks?|thank you|ok|okay|ঠিক আছে|আচ্ছা|bye)/i.test(t)) return base;
  if (activeProduct && String(activeProduct.stockStatus || '').toUpperCase() === 'OUT_OF_STOCK') return base;

  const category = inferCategoryFromProduct(activeProduct) || activeCategory;
  const msgCount = Number(customerState?.messageCount || 0);
  let nudge = '';

  if (category === 'headlight') {
    if (!customerState?.vehicleModelName) {
      nudge = 'আপনার বাইক বা গাড়ির মডেল নাম্বারটা জানালে এটি সরাসরি ফিট হবে কি না এখনই চেক করে দিতে পারি 🏍️';
    } else if (forceSoftOrderPrompt || msgCount >= 2) {
      nudge = 'আপনার আর কোনো কিছু জানার আছে, নাকি এটি অর্ডার করতে চাচ্ছেন?';
    }
  } else if (category === 'foglight') {
    if (forceSoftOrderPrompt || msgCount >= 2) {
      nudge = 'আপনার আর কিছু জানার আছে, নাকি এটি অর্ডার করতে চাচ্ছেন?';
    }
  } else if (category === 'angelwings') {
    if (!customerState?.preferredColor) {
      nudge = 'এতে সাদা, লাল ও নীল—এই ৩টি কালার আছে। আপনার কোন কালারটি পছন্দ? 😊';
    } else if (forceSoftOrderPrompt || msgCount >= 2) {
      nudge = 'আপনার আর কোনো প্রশ্ন আছে, নাকি এটি অর্ডার করতে চাচ্ছেন?';
    }
  }

  return nudge ? `${base}\n\n${nudge}` : base;
}

function buildMediaReturnFollowupMessage({
  mediaKind = 'images',
  activeProduct = null,
  activeCategory = null,
  customerState = null
} = {}) {
  const isEnglish = customerState?.toneProfile?.script === 'english';
  const cat = inferCategoryFromProduct(activeProduct) || activeCategory;
  const prodName = activeProduct ? shortName(activeProduct) : null;
  const itemWordBn = mediaKind === 'videos' ? 'ভিডিওটা' : 'ছবিটা';
  const itemWordEn = mediaKind === 'videos' ? 'video' : 'photo';

  if (isEnglish) {
    if (cat === 'headlight') {
      return `Hi! Did you get a chance to check the ${itemWordEn} of ${prodName || 'our H4 Projector Headlight'}? 😊 Let me know your bike or car model if you'd like me to verify H4 fitment or share order details!`;
    }
    if (cat === 'angelwings') {
      return customerState?.preferredColor
        ? `Hi! Did you check the ${itemWordEn} of Angel Wings (${customerState.preferredColor})? 😊 Let me know if you have any questions or want to order!`
        : `Hi! Did you check the ${itemWordEn} of our Angel Wings? 😊 We have White, Red, and Blue—let me know which color you prefer!`;
    }
    return `Hi! Did you get a chance to check the ${itemWordEn}${prodName ? ` of ${prodName}` : ''}? 😊 Let me know if you have any questions about fitment, price, or ordering!`;
  }

  if (cat === 'headlight') {
    if (!customerState?.vehicleModelName) {
      return `ভাই, ${prodName || 'H4 মিনি প্রজেক্টর হেডলাইট'}-এর ${itemWordBn} দেখেছেন কি? 😊 আপনার বাইক বা গাড়ির মডেল নাম্বারটা জানালে সরাসরি ফিট হবে কি না এখনই চেক করে দিতে পারি!`;
    }
    return `ভাই, ${prodName || 'H4 মিনি প্রজেক্টর হেডলাইট'}-এর ${itemWordBn} কেমন লাগল? 😊 আলো, ওয়ারেন্টি বা অর্ডার নিয়ে কোনো প্রশ্ন থাকলে জানাতে পারেন!`;
  }
  if (cat === 'angelwings') {
    if (!customerState?.preferredColor) {
      return `ভাই, এঞ্জেল উইংসের ${itemWordBn} দেখেছেন কি? 😊 সাদা, লাল ও নীল—এই ৩টি কালারের মধ্যে কোনটি আপনার পছন্দ জানাবেন!`;
    }
    return `ভাই, এঞ্জেল উইংস (${customerState.preferredColor})-এর ${itemWordBn} কেমন লাগল? 😊 ফিটিং বা অর্ডার নিয়ে কোনো প্রশ্ন থাকলে জানাতে পারেন!`;
  }
  if (cat === 'foglight') {
    return `ভাই, ${prodName || 'ফগ লাইট'}-এর ${itemWordBn} দেখেছেন কি? 😊 আলো, ফিটিং বা অর্ডার নিয়ে কোনো প্রশ্ন থাকলে মেসেজ দিন!`;
  }
  return `ভাই, লাইটের ${itemWordBn} দেখেছেন কি? 😊 কোনটি পছন্দ হলো বা কোনো প্রশ্ন থাকলে জানাতে পারেন!`;
}

function buildQuickFollowupMessage({
  step = 1,
  activeProduct = null,
  activeCategory = null,
  orderDraft = null,
  customerState = null
} = {}) {
  const cat = inferCategoryFromProduct(activeProduct) || activeCategory;
  const prodName = activeProduct ? shortName(activeProduct) : null;

  if (step === 2) {
    if (orderDraft) {
      return 'ভাই, আপনার অর্ডারটি নিশ্চিত করতে কি কোনো সাহায্য লাগবে, নাকি ঠিকানা ও মোবাইল নম্বর পাঠাতে কোনো সমস্যা হচ্ছে? জানালে সাহায্য করছি 😊';
    }
    if (cat === 'headlight') {
      return `ভাই, ${prodName || 'H4 মিনি প্রজেক্টর হেডলাইট'} ডেলিভারির সময় ডেলিভারিম্যানের সামনেই ১২V লাইনে জ্বালিয়ে চেক করে টাকা দিতে পারবেন—এই বিষয়ে বা ফিটিং নিয়ে কি আর কোনো প্রশ্ন আছে?`;
    }
    if (cat === 'foglight') {
      return `ভাই, ${prodName || 'ফগ লাইট'}টির ওয়ারেন্টি, ওয়াটারপ্রুফ সুবিধা বা ক্যাশ অন ডেলিভারিতে চেক করে নেওয়ার বিষয়ে কি আপনার আর কোনো কিছু জানার আছে?`;
    }
    if (cat === 'angelwings') {
      return `ভাই, ${prodName || 'এঞ্জেল উইংস'}${customerState?.preferredColor ? ` (${customerState.preferredColor})` : ''} বাইকে লাগানোর নিয়ম বা ক্যাশ অন ডেলিভারি নিয়ে কি আর কোনো প্রশ্ন আছে?`;
    }
    return 'ভাই, আপনি যে পণ্যটি সম্পর্কে জানতে চেয়েছিলেন সেটির দাম, ফিটিং বা ক্যাশ অন ডেলিভারি নিয়ে কি আর কোনো প্রশ্ন আছে?';
  }

  if (orderDraft) {
    return 'ভাই, আপনার অর্ডারটি কনফার্ম করতে চাইলে যখন সুবিধা হয় বাকি তথ্যটুকু (ঠিকানা/মোবাইল নম্বর) পাঠালেই হবে 😊 কোনো অগ্রিম টাকা লাগবে না।';
  }
  if (cat === 'headlight') {
    if (!customerState?.vehicleModelName) {
      return `ভাই, আপনার বাইক বা গাড়ির মডেল নাম্বারটা জানালে ${prodName || 'H4 হেডলাইট'}টি সরাসরি ফিট হবে কি না এখনই চেক করে দিতে পারতাম 😊`;
    }
    return `ভাই, ${prodName || 'H4 প্রজেক্টর হেডলাইট'} সম্পর্কে আর কিছু জানার থাকলে নির্দ্বিধায় জিজ্ঞেস করতে পারেন 😊`;
  }
  if (cat === 'foglight') {
    return `ভাই, ${prodName || 'ফগ লাইট'}টির ফিটিং, আলো বা ডেলিভারি সম্পর্কে আর কোনো প্রশ্ন থাকলে জানাতে পারেন 😊`;
  }
  if (cat === 'angelwings') {
    if (!customerState?.preferredColor) {
      return 'ভাই, এঞ্জেল উইংসের সাদা, লাল ও নীল—এই ৩টি কালারের মধ্যে কোনটি আপনার পছন্দ জানাবেন? 😊';
    }
    return `ভাই, এঞ্জেল উইংস (${customerState.preferredColor}) সম্পর্কে আর কোনো প্রশ্ন থাকলে জানাতে পারেন 😊`;
  }
  return 'ভাই, আপনার পছন্দের লাইট ও ডেলিভারি সম্পর্কে আর কোনো প্রশ্ন থাকলে জানাতে পারেন—আমি সাহায্য করতে আছি 😊';
}

// -----------------------------------------------------------------------------
// 5. Fast Multi-Message Batcher
// -----------------------------------------------------------------------------
function createMessageBatcher({ getDelayMs, onTyping, onFlush }) {
  const batches = new Map();

  function add(senderId, item) {
    const id = String(senderId || '');
    if (!id) return;
    let batch = batches.get(id);
    if (!batch) {
      batch = { items: [], timer: null, firstAt: Number(item.receivedAt || Date.now()) };
      batches.set(id, batch);
    }
    batch.items.push(item);
    if (batch.timer) clearTimeout(batch.timer);
    if (typeof onTyping === 'function') onTyping(id);

    const baseDelayMs = Math.max(0, Number(getDelayMs()) || 0);
    const shortMsgBonus = (batch.items.length === 1 && String(item.text || '').trim().length > 0 && String(item.text || '').trim().length <= 15) ? 700 : 0;
    const delayMs = baseDelayMs > 0 ? baseDelayMs + shortMsgBonus : 0;
    const now = Date.now();
    const targetAt = delayMs <= 0
      ? now
      : (batch.items.length === 1
        ? batch.firstAt + delayMs
        : Math.min(batch.firstAt + delayMs + 1200, Math.max(batch.firstAt + delayMs, now + 900)));

    const waitMs = Math.max(0, targetAt - now);
    batch.timer = setTimeout(() => {
      batches.delete(id);
      onFlush(id, batch.items);
    }, waitMs);
    if (batch.timer.unref) batch.timer.unref();
  }

  return { add };
}

module.exports = {
  getCustomBotInstructions,
  sanitizeMessagesForOpenRouter,
  fetchImagePartsForVision,
  callOpenRouterResilient,
  isStickerAttachment,
  isPureGreeting,
  buildGreetingReply,
  isPureThanksOrAck,
  isPriceQuestionV2,
  isGenericPriceQuestionV2,
  formatDeliverySummaryForProduct,
  getPriceReplyV2,
  isStockQuestion,
  buildProductStockReply,
  buildCatalogStockOverviewReply,
  getMediaTypesV2,
  isShortVisualReference,
  buildCatalogChoicesForAI,
  buildOfflineCatalogFallback,
  appendSalesNudge,
  buildMediaReturnFollowupMessage,
  buildQuickFollowupMessage,
  createMessageBatcher
};
