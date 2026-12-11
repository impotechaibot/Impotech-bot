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
      cachedInstructions.text = fs.readFileSync(INSTRUCTIONS_PATH, 'utf8').trim().slice(0, 4500);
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

// -----------------------------------------------------------------------------
// 1. Message Sanitization & Vision Image Fetching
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
  const imageParts = [];
  for (let i = 0; i < imageAttachments.length; i++) {
    const imgUrl = imageAttachments[i]?.payload?.url;
    if (!imgUrl) continue;
    try {
      const r = await axios.get(imgUrl, {
        responseType: 'arraybuffer',
        timeout: 20000,
        maxContentLength: maxAttachmentBytes,
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ImpotechBot/1.0)' }
      });
      const buf = Buffer.from(r.data);
      const mime = detectImageMimeFromBuffer(buf, r.headers?.['content-type']);
      if (!mime) {
        console.warn('[VISION] Unknown content-type; passing URL fallback', { index: i, ct: r.headers?.['content-type'] });
        imageParts.push({ type: 'text', text: `বর্তমান মেসেজের গ্রাহকের ছবি ${i + 1}:` });
        imageParts.push({ type: 'image_url', image_url: { url: imgUrl } });
        continue;
      }
      console.log('[VISION] Image downloaded', { index: i, mime, bytes: buf.length });
      imageParts.push({ type: 'text', text: `বর্তমান মেসেজের গ্রাহকের ছবি ${i + 1}:` });
      imageParts.push({ type: 'image_url', image_url: { url: `data:${mime};base64,${buf.toString('base64')}` } });
    } catch (e) {
      console.error('[VISION] Download failed; using URL fallback', { index: i, message: e.response?.status || e.message });
      imageParts.push({ type: 'text', text: `বর্তমান মেসেজের গ্রাহকের ছবি ${i + 1}:` });
      imageParts.push({ type: 'image_url', image_url: { url: imgUrl } });
    }
  }
  return imageParts;
}

// -----------------------------------------------------------------------------
// 2. OpenRouter Resilient Caller (MiMo-V2.6-Flash Vision & Reasoning safe)
// -----------------------------------------------------------------------------
async function callOpenRouterResilient({
  apiKey,
  url,
  model,
  fallbackModel = '',
  messages,
  maxTokens = 2048,
  temperature = 0.2,
  timeoutMs = 60000,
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
  const baseMaxTokens = Math.max(Number(maxTokens) || 2048, 800);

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

    for (let attempt = 1; attempt <= 4; attempt++) {
      const payload = {
        model: activeModel,
        messages: safeMessages,
        max_tokens: currentMaxTokens,
        temperature
      };
      if (reasoningMode === 'custom') payload.reasoning = reasoning;
      else if (reasoningMode === 'disabled') payload.reasoning = { enabled: false };
      else if (reasoningMode === 'low') payload.reasoning = { effort: 'low' };

      console.log('[OpenRouter] Request started', {
        model: activeModel, attempt, reasoningMode, maxTokens: currentMaxTokens,
        messageCount: safeMessages.length, hasVisionInput
      });

      try {
        const r = await axios.post(url, payload, {
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            'HTTP-Referer': 'https://github.com/impotechaibot/Impotech-bot',
            'X-Title': 'ImpoTech Messenger AI Bot'
          },
          timeout: hasVisionInput ? Math.max(timeoutMs, 60000) : timeoutMs,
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

        if (!reply && (choice.finish_reason === 'length' || hasReasoning) && attempt < 4) {
          console.warn('[OpenRouter] Empty content (reasoning/length consumed tokens); retrying', {
            model: activeModel, attempt, finishReason: choice.finish_reason, hasReasoning
          });
          currentMaxTokens = Math.min(Math.max(currentMaxTokens * 2, 3000), 8000);
          reasoningMode = reasoningMode === 'disabled' ? 'low' : 'omit';
          continue;
        }

        if (!reply) throw new Error(`AI response empty (finish_reason=${choice.finish_reason || 'unknown'})`);

        if (choice.finish_reason === 'length' && !allowTruncated) {
          const trimmed = trimToSentence(reply);
          if (trimmed.length >= 15) {
            reply = trimmed;
          } else if (attempt < 4) {
            currentMaxTokens = Math.min(Math.max(currentMaxTokens * 2, 3000), 8000);
            continue;
          } else {
            throw new Error('AI response truncated');
          }
        }

        console.log('[OpenRouter] Response received', {
          model: activeModel, replyLength: reply.length, finishReason: choice.finish_reason || null
        });
        return reply;
      } catch (e) {
        lastErr = e;
        const status = e.response?.status;
        const errMsg = e.response?.data?.error?.message ?? e.response?.data?.message ?? e.message;
        lastDetail = `[${activeModel} HTTP ${status || e.code || 'ERR'}] ${errMsg}`;
        console.error('[OpenRouter] Request failed', {
          model: activeModel, attempt, status: status ?? null, reasoningMode, hasVisionInput,
          code: e.response?.data?.error?.code ?? e.response?.data?.code ?? e.code ?? null,
          message: errMsg,
          meta: e.response?.data?.error?.metadata || null
        });

        if (status === 400 && reasoningMode !== 'omit') {
          if (reasoningMode === 'disabled') {
            reasoningMode = 'low';
            currentMaxTokens = Math.max(currentMaxTokens, 3000);
          } else {
            reasoningMode = 'omit';
            currentMaxTokens = Math.max(currentMaxTokens, 3000);
          }
          continue;
        }

        const transient = status === 429 || (status >= 500 && status <= 599) || ['ECONNABORTED', 'ETIMEDOUT', 'ECONNRESET'].includes(e.code);
        if (transient && attempt < 3) {
          await sleep(1500 * attempt);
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
// 3. Sticker, Greeting, Thanks, Stock, Banglish Price & Media Detection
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

function buildGreetingReply(text = '', products = []) {
  const hasSalam = /salam|সালাম|আসসালামু/i.test(defaultNormalize(text));
  const opener = hasSalam ? 'ওয়ালাইকুমুস সালাম! 😊' : 'হ্যালো! ImpoTech BD-তে স্বাগতম 😊';
  const available = (products || []).filter(p => String(p.stockStatus || '').toUpperCase() !== 'OUT_OF_STOCK');
  const sample = available.slice(0, 4).map(p => `• ${shortName(p)}${p.price ? ` — ${p.price} টাকা` : ''}`).join('\n');
  if (!sample) return `${opener} আমাদের বাইক ও গাড়ির লাইট সম্পর্কে কী জানতে চান বলুন অথবা ছবি পাঠান!`;
  return `${opener} আমাদের কাছে উন্নত মানের বাইক ও গাড়ির লাইট রয়েছে:\n${sample}\nসবগুলো ক্যাশ অন ডেলিভারিতে (কোনো অগ্রিম ছাড়া) নিতে পারবেন। আপনার বাইকের মডেল বা পছন্দের লাইটটির নাম/ছবি পাঠান, আমি এখনই সাহায্য করছি! 🏍️💡`;
}

function isPureThanksOrAck(text = '') {
  const t = defaultNormalize(text).replace(/[?!।,.~]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t || t.length > 40) return false;
  return /^(?:thanks?|thank\s*you|tnx|thnx|tq|dhonnobad|ধন্যবাদ|থ্যাংকস|থ্যাঙ্ক|ok|okay|okk|accha|achha|আচ্ছা|ঠিক\s*আছে|thik\s*(?:ache|ase|ace)|bye|good\s*bye|বাই|আল্লাহ\s*হাফেজ|allah\s*hafez)(?:\s+(?:bhai|vai|vaiya|bro|sir|apu|ভাই|ভাইয়া|স্যার))?$/i.test(t);
}

function isPriceQuestionV2(text = '') {
  const t = defaultNormalize(text);
  return /\b(price|prise|priz|prize|pice|cost|how\s*much|rate|pp)\b|(?:^|\s)(?:দাম(?:টা|টি|ের)?|dam(?:ta)?|daam|koto)(?=$|\s|[?।!])|প্রাইস|মূল্য|কত\s*(?:টাকা|দাম)?|কতো\s*(?:টাকা|দাম)?|দাম\s*কত|দামটা|কততে|koto\s*(?:tk|taka)|dam\s*koto|price\s*koto|prise\s*koto/i.test(t);
}

function isGenericPriceQuestionV2(text = '') {
  return isPriceQuestionV2(text) && /^(?:দাম|দাম কত|দামটা কত|কতো|কত|প্রাইস|প্রাইস কত|মূল্য|মূল্য কত|কত টাকা|কত দাম|price|prise|prize|price please|prise please|pp|price koto|prise koto|dam koto|koto|koto tk|koto taka|how much|how much is it|what is the price|aita price koto|eta price koto|eita koto|aita koto|এটার দাম কত|এইটার দাম কত)$/.test(defaultNormalize(text));
}

function getPriceReplyV2(p) {
  if (!p || p.price === undefined || p.price === null || String(p.price).trim() === '') return null;
  const out = String(p.stockStatus || '').toUpperCase() === 'OUT_OF_STOCK';
  return out
    ? `${p.name}-এর দাম ${p.price} টাকা (তবে এটি বর্তমানে স্টকে নেই)।`
    : `${p.name}-এর দাম ${p.price} টাকা (ক্যাশ অন ডেলিভারি ও চেক করে নেওয়ার সুবিধা আছে)।`;
}

function isStockQuestion(text = '') {
  const t = defaultNormalize(text);
  if (/ব্যাটারি|ওয়ারেন্টি|গ্যারান্টি|ডেলিভারি|ফিটিং|ফিট|সকেট|কালার|warranty|delivery|fit/i.test(t)) return false;
  return /\b(available|avilable|availble|stock|stok|in\s*stock)\b|(?:^|\s)(?:ache|ase|ace|আছে|স্টক|পাবো|পাব)(?=$|\s|[?।!])|পাওয়া\s*যাবে|pawa\s*jabe|stock\s*(?:ache|ase|ace|status)|ki\s*ki\s*(?:light|product|item)?\s*(?:ache|ase|ace)|কী\s*কী\s*(?:লাইট|পণ্য|আইটেম)\s*আছে|কি\s*কি\s*(?:লাইট|পণ্য|আইটেম)\s*আছে/i.test(t);
}

function buildProductStockReply(p, products = []) {
  if (!p) return null;
  const out = String(p.stockStatus || '').toUpperCase() === 'OUT_OF_STOCK';
  const hasPrice = p.price !== undefined && p.price !== null && String(p.price).trim() !== '';
  if (out) {
    const alt = (products || []).filter(x => String(x.stockStatus || '').toUpperCase() !== 'OUT_OF_STOCK').slice(0, 2);
    const altLine = alt.length ? `\nচাইলে আমাদের স্টকে থাকা ${alt.map(x => `${shortName(x)} (${x.price} টাকা)`).join(' বা ')} নিতে পারেন!` : '';
    return `দুঃখিত, ${p.name} বর্তমানে স্টকে নেই (Stock Out)। 😔${altLine}`;
  }
  return `জ্বি! ${p.name} বর্তমানে স্টকে আছে ✅${hasPrice ? ` (দাম ${p.price} টাকা)` : ''}। অগ্রিম টাকা ছাড়াই অর্ডার করতে আপনার সম্পূর্ণ ঠিকানা ও মোবাইল নম্বর পাঠান।`;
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
  lines.push('কোনটি নিতে চান? পণ্যের নাম বা আপনার সম্পূর্ণ ঠিকানা ও মোবাইল নম্বর পাঠালেই অর্ডার কনফার্ম করে দেব! 😊');
  return lines.join('\n');
}

const CUSTOMER_SENT_MEDIA_RE = /(?:pic|pics|photo|image|video|chobi|ছবি|ফটো|ভিডিও)(?:টা|টি|গুলা|গুলো)?\s*(?:তো\s*)?(?:দিলাম|দিয়েছি|দিছি|পাঠালাম|পাঠিয়েছি|পাঠাইছি|দেখুন|দেখেন|dilam|disi|diyechi|dechi|pathalam|pathaisi|pathiyechi|dekhun|dekhen)|(?:already\s*sent|just\s*sent|i\s*sent|attached)\s*(?:the\s*)?(?:pic|photo|image|video)/i;
const ASKING_FOR_MEDIA_RE = /(?:দেন|দাও|দিন|পাঠান|পাঠাও|দেখান|দেখাও|দেখতে\s*চাই|লাগবে|চাই|দেখব|দেখবো|send|show|give|need|want|please|plz|pls|kothay|ache\s*ki|ase\s*ki|আছে\s*কি)/i;

function getMediaTypesV2(text = '') {
  const v = defaultNormalize(text), types = [];
  if (CUSTOMER_SENT_MEDIA_RE.test(v) && !ASKING_FOR_MEDIA_RE.test(v)) return [];
  if (/ভিডিও|ভিডিয়ো|video|vdo|\bvid\b|reel|রিল|clip|ক্লিপ|অডিও\s*(?:দেন|দাও|দিন)/i.test(v)) types.push('videos');
  if (/ছবি|ফটো|পিকচার|ইমেজ|image|photo|picture|\bpics?\b|chobi/i.test(v)) types.push('images');
  return types;
}

function isShortVisualReference(text = '') {
  const t = defaultNormalize(text).replace(/[.,?!।]+/g, ' ').trim();
  if (!t || t.length > 45) return false;
  if (CUSTOMER_SENT_MEDIA_RE.test(t)) return true;
  return /^(?:aita|eita|eta|ota|oita|seta|এইটা|এটা|ওটা|ওইটা|সেটা|pic|photo|image|ছবি|aita price|eita price|aita koto|price|prise|price koto|prise koto|available)$/.test(t);
}

// -----------------------------------------------------------------------------
// 4. Vision Catalog Payload, Salesman Nudge, 5-7 Min Follow-up & Offline Fallback
// -----------------------------------------------------------------------------
function buildCatalogChoicesForAI(products = []) {
  return products.map(p => ({
    id: String(p.id),
    name: String(p.name || ''),
    category: String(p.category || ''),
    brand: String(p.brand || ''),
    model: String(p.model || ''),
    price: p.price ?? null,
    stockStatus: p.stockStatus || (p.inStock === true ? 'IN_STOCK' : 'UNKNOWN'),
    aliases: Array.isArray(p.aliases) ? p.aliases.slice(0, 12) : [],
    tags: Array.isArray(p.tags) ? p.tags.slice(0, 8) : [],
    keywords: Array.isArray(p.keywords) ? p.keywords.slice(0, 12) : [],
    specifications: Array.isArray(p.specifications) ? p.specifications.slice(0, 10) : [],
    description: String(p.shortDescription || p.description || '').slice(0, 200),
    features: Array.isArray(p.features) ? p.features.slice(0, 5) : []
  }));
}

function buildOfflineCatalogFallback({ text, products, activeProduct, relevantProducts, bestFaq }) {
  if (isPureGreeting(text, {})) return buildGreetingReply(text, products);
  if (isStockQuestion(text)) {
    return activeProduct ? buildProductStockReply(activeProduct, products) : buildCatalogStockOverviewReply(products);
  }
  const target = activeProduct || (relevantProducts && relevantProducts.length === 1 ? relevantProducts[0] : null);
  if (target) {
    const out = String(target.stockStatus || '').toUpperCase() === 'OUT_OF_STOCK';
    const priceLine = target.price ? `দাম: ${target.price} টাকা` : '';
    const stockLine = out ? 'স্টক: বর্তমানে স্টকে নেই' : 'স্টক: ইন স্টক ✅ (ক্যাশ অন ডেলিভারি)';
    const desc = String(target.shortDescription || target.description || '').slice(0, 180);
    const cta = out ? '' : 'অর্ডার কনফার্ম করতে আপনার সম্পূর্ণ ঠিকানা ও সচল মোবাইল নম্বর পাঠান।';
    return [shortName(target), [priceLine, stockLine].filter(Boolean).join(' | '), desc, cta].filter(Boolean).join('\n');
  }
  if (bestFaq && bestFaq.answer) return String(bestFaq.answer).trim();
  return null;
}

function appendSalesNudge(reply, { customerText = '', activeProduct = null, hasOrderDraft = false } = {}) {
  const base = String(reply || '').trim();
  if (!base) return base;
  if (hasOrderDraft) return base;
  if (/[?？]/.test(base.split('\n').slice(-2).join('\n'))) return base;
  if (/(?:ঠিকানা|মোবাইল|অর্ডার\s*কর|অর্ডার\s*দিতে|ইনবক্সে|প্রতিনিধি)/i.test(base)) return base;
  const t = defaultNormalize(customerText);
  if (!t || /^(?:না|no|nah|nope|ধন্যবাদ|thanks?|thank you|ok|okay|ঠিক আছে|আচ্ছা|bye)/i.test(t)) return base;
  if (activeProduct && String(activeProduct.stockStatus || '').toUpperCase() === 'OUT_OF_STOCK') return base;
  const nudge = activeProduct
    ? `অর্ডার করতে চান? শুধু আপনার সম্পূর্ণ ঠিকানা ও মোবাইল নম্বর পাঠালেই ক্যাশ অন ডেলিভারিতে বুক করে দেব! 📦`
    : `আপনার বাইকের মডেল বা কোন লাইটটি দেখতে চাচ্ছেন জানালে আমি এখনই সঠিকটি সাজেস্ট করে দিচ্ছি! 🏍️💡`;
  return `${base}\n\n${nudge}`;
}

function buildQuickFollowupMessage({ activeProduct = null, orderDraft = null } = {}) {
  if (orderDraft) {
    return 'স্যার, আপনার অর্ডারটি কনফার্ম করতে শুধু সম্পূর্ণ ঠিকানা ও সচল মোবাইল নম্বরটি পাঠালেই হয়ে যাবে! 😊 কোনো অগ্রিম টাকা লাগবে না, প্রোডাক্ট হাতে পেয়ে চেক করে টাকা দেবেন।';
  }
  if (activeProduct) {
    const out = String(activeProduct.stockStatus || '').toUpperCase() === 'OUT_OF_STOCK';
    if (out) {
      return `স্যার, ${shortName(activeProduct)} বর্তমানে স্টক আউট থাকায় আমাদের স্টকে থাকা অন্য লাইটগুলো দেখতে চাইলে জানান! 😊`;
    }
    const pricePart = activeProduct.price ? ` (${activeProduct.price} টাকা)` : '';
    return `স্যার, ${shortName(activeProduct)}${pricePart} নিয়ে আর কোনো প্রশ্ন আছে কি? অর্ডার করতে চাইলে শুধু আপনার সম্পূর্ণ ঠিকানা ও সচল মোবাইল নম্বর পাঠান—ডেলিভারিম্যানের সামনে চেক করে নিতে পারবেন! 🏍️💡`;
  }
  return 'স্যার, আপনার বাইক বা গাড়ির মডেলটি জানালে কিংবা কোন লাইটটি খুঁজছেন বললে আমি এখনই সঠিক পরামর্শ ও দাম জানিয়ে দিচ্ছি! 😊';
}

// -----------------------------------------------------------------------------
// 5. Rapid Multi-Message Batcher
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

    const delayMs = Math.max(0, Number(getDelayMs()) || 0);
    const now = Date.now();
    const targetAt = delayMs <= 0
      ? now
      : (batch.items.length === 1
        ? batch.firstAt + delayMs
        : Math.min(batch.firstAt + delayMs + 2500, Math.max(batch.firstAt + delayMs, now + 1800)));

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
  getPriceReplyV2,
  isStockQuestion,
  buildProductStockReply,
  buildCatalogStockOverviewReply,
  getMediaTypesV2,
  isShortVisualReference,
  buildCatalogChoicesForAI,
  buildOfflineCatalogFallback,
  appendSalesNudge,
  buildQuickFollowupMessage,
  createMessageBatcher
};
