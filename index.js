/*
 * ImpoTech Messenger Bot — v17.1 (Complete Modular Build)
 * Uses ./ai-helper.js, ./bot-services.js, and ./bot-instructions.md
 */
'use strict';

const express = require('express');
const axios = require('axios');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Pool } = require('pg');
const aiHelper = require('./ai-helper');
const svc = require('./bot-services');

const {
  normalizeText, bnToEnDigits, toBnDigitsSafe, simpleReply, limitToFiveLines, trimToSentence,
  scoreRecord, extractUrls, isFacebookLink, splitForMessenger, stripMessengerMarkdown, normalizeMessengerLinks,
  extractStructuredObject, salvageStructuredFields,
  detectCategoryKeys, getCategoryLabel, getExplicitProductCategoryIntent, getProductCategoryKey,
  MAX_ORDER_QTY, isExplicitOrderIntent, isHowToOrderQuestion, isYes, isNo,
  extractPhone, stripPhones, looksLikeQuestion, BD_PLACE_RE, cleanAddress, extractAddress,
  isBillingQuestion, extractQuantity, getDeliveryFee, shortProductName, buildSmartBillReply,
  VEHICLE_FITMENT_DATA, findVehicleCompatibility, vehicleVariantSpecified,
  VEHICLE_FITMENT_HANDOFF_REPLY, buildVehicleFitmentReply, isVehicleHeadlightFitmentInquiry,
  findVehicleFamilyHint, extractModelYear, isYearOnlyMessage, vehicleYearInRange, buildVehicleYearReply,
  productFacts, SALES_AND_QUALITY_RULES,
  parseChatCommand, parseDurationMs, formatDuration, buildAdminChatHelp
} = svc;

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '50mb', verify: (req, res, buf) => { req.rawBody = buf; } }));

app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', process.env.CORS_ORIGIN || '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-admin-secret');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// -----------------------------------------------------------------------------
// Configuration
// -----------------------------------------------------------------------------
const PORT = Number(process.env.PORT) || 10000;
const PAGE_ACCESS_TOKEN = process.env.PAGE_ACCESS_TOKEN || process.env.META_ACCESS_TOKEN || '';
const VERIFY_TOKEN = process.env.VERIFY_TOKEN || '';
const APP_SECRET = process.env.APP_SECRET || process.env.META_APP_SECRET || '';
const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY || '';
const GITHUB_TOKEN = process.env.GITHUB_TOKEN || '';
const DATABASE_URL = process.env.DATABASE_URL || process.env.POSTGRES_URL || '';
const GITHUB_REPO = process.env.GITHUB_REPO || 'impotechaibot/Impotech-bot';
const GITHUB_BRANCH = process.env.GITHUB_BRANCH || 'main';
const CATALOG_FILE = process.env.CATALOG_FILE || 'catalog.json';
const ADMIN_SECRET = process.env.ADMIN_SECRET || '';
const GRAPH_API_VERSION = process.env.GRAPH_API_VERSION || 'v18.0';
const REQUIRE_ADMIN_SECRET = process.env.REQUIRE_ADMIN_SECRET !== 'false';
const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const TEXT_MODEL = process.env.TEXT_MODEL || 'xiaomi/mimo-v2.6-flash';
const FALLBACK_TEXT_MODEL = String(process.env.FALLBACK_TEXT_MODEL || '').trim();
const VOICE_MODEL = TEXT_MODEL;
const HELPLINE = process.env.HELPLINE || '+8809611042598';
const WHATSAPP_NUMBER = process.env.WHATSAPP_NUMBER || '01884332067';
const MAX_PRODUCTS_TO_AI = 2;
const MAX_FAQS_TO_AI = 5;
const MAX_OUTPUT_TOKENS = Math.max(Number(process.env.MAX_OUTPUT_TOKENS) || 2048, 800);
const TRANSCRIPTION_MAX_TOKENS = 1500;
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const MAX_MESSENGER_TEXT_LENGTH = 2000;
const MAX_AI_LINES = 5;
const HISTORY_LIMIT = 30;
const MESSAGE_RETENTION_LIMIT = 20000;
const MEMORY_RETENTION_DAYS = 20;
const MEMORY_RETENTION_MS = MEMORY_RETENTION_DAYS * 24 * 60 * 60 * 1000;
const DUPLICATE_WINDOW_MS = 5 * 60 * 1000;
const FOLLOWUP_DELAY_MS = 23 * 60 * 60 * 1000;
const FOLLOWUP_CHECK_INTERVAL_MS = 60 * 1000;
const MAX_VOICE_FAILURES_BEFORE_HANDOVER = 2;
const REPLY_DELAY_MS = (() => {
  const n = Number(process.env.REPLY_DELAY_MS);
  return process.env.REPLY_DELAY_MS !== undefined && Number.isFinite(n) && n >= 0 ? Math.min(n, 30000) : 5000;
})();
const AUTO_HANDOVER_ON_PHONE_ONLY = process.env.AUTO_HANDOVER_ON_PHONE_ONLY === 'true';
const AUTO_TAKEOVER_ON_ADMIN_REPLY = process.env.AUTO_TAKEOVER_ON_ADMIN_REPLY !== 'false';
const HUMAN_REPLY_PAUSE_MS = (() => {
  const n = Number(process.env.HUMAN_REPLY_PAUSE_MINUTES);
  return process.env.HUMAN_REPLY_PAUSE_MINUTES !== undefined && Number.isFinite(n) ? Math.max(0, n) * 60000 : 12 * 60 * 60 * 1000;
})();
const HUMAN_ECHO_IGNORE_NEW_MS = 45 * 1000;
const HUMAN_ECHO_IGNORE_RE = (() => { try { return new RegExp(process.env.HUMAN_ECHO_IGNORE_REGEX || 'আসসালামু আলাইকুম[\\s\\S]{0,60}স্বাগতম', 'i'); } catch (_) { return null; } })();
const BOT_ECHO_METADATA = 'IMPOTECH_BOT_V13';
const ADMIN_ECHO_METADATA = 'IMPOTECH_ADMIN_APP';
const ADMIN_PSIDS = new Set(String(process.env.ADMIN_PSIDS || '').split(/[\s,;]+/).map(x => x.trim()).filter(Boolean));
const ADMIN_CHAT_PASSCODE = String(process.env.ADMIN_CHAT_PASSCODE || '').trim();
const ONE_OFF_PAUSE_MS = (() => { const n = Number(process.env.ONE_OFF_PAUSE_MINUTES); return process.env.ONE_OFF_PAUSE_MINUTES !== undefined && Number.isFinite(n) && n > 0 ? n * 60000 : 60 * 60000; })();
const SALES_QUESTIONS_ENABLED = process.env.SALES_QUESTIONS !== 'false';
const chatControlStats = { echoEvents: 0, lastEchoAt: null, lastEchoRecipientId: null, lastEchoText: null, lastEchoCommand: null, commandsHandled: 0, lastCommand: null, lastCommandAt: null, lastCommandSource: null, lastEchoError: null, webhookSubscription: null };
const loginAttempts = new Map();
const CATALOG_SYNC_MODE = String(process.env.CATALOG_SYNC_MODE || 'replace').toLowerCase() === 'merge' ? 'merge' : 'replace';
const CATALOG_REFRESH_INTERVAL_MS = (() => {
  const raw = process.env.CATALOG_REFRESH_INTERVAL_MS ?? process.env.CATALOG_AUTO_REFRESH_MS;
  const n = Number(raw);
  if (raw === undefined || !Number.isFinite(n)) return 120000;
  return n <= 0 ? 0 : Math.max(n, 30000);
})();
const LOCAL_CATALOG_PATH = path.join(__dirname, 'catalog.json');
const LOCAL_CATALOG_BACKUP_PATH = path.join(__dirname, 'catalog.backup.json');
const LEGACY_DATA_FILE = path.join(__dirname, 'storage_data.json');
const HANDOVER_MARKER = '[HANDOVER_REQUIRED]';
const FOLLOWUP_MESSAGE = 'আপনি কি পণ্যটি সম্পর্কে আরও কিছু জানতে চান? কোনো প্রশ্ন থাকলে জানাবেন, আমরা সাহায্য করতে প্রস্তুত।';
const IMPOTECH_WEBSITE_URL = 'https://www.impotech.shop';
const WEBSITE_ORDER_REPLY = `ধন্যবাদ! 😊 অর্ডার করতে আমাদের ওয়েবসাইটে যান: ${IMPOTECH_WEBSITE_URL}

সেখানে আপনার প্রয়োজনীয় পণ্যটি নির্বাচন করুন, কতটি নিতে চান তা নির্ধারণ করুন এবং Checkout/Place Order থেকে অর্ডারটি সম্পন্ন করুন।

আপনার অর্ডার ও অর্ডার-সংক্রান্ত যাবতীয় তথ্য ওয়েবসাইট থেকেই পরিচালিত হবে। পণ্য বা অন্য কোনো বিষয়ে জানতে চাইলে আমি এখানেই আগের মতো সাহায্য করব।`;

const TWO_STAGE_AI = false;
const STT_PROVIDER = String(process.env.STT_PROVIDER || 'openrouter').toLowerCase();
const OPENAI_API_KEY = process.env.OPENAI_API_KEY || '';
const REDIS_URL = process.env.REDIS_URL || '';
const SENTRY_DSN = process.env.SENTRY_DSN || '';
const ROLLOUT_PERCENT_ENV = (() => { const n = Number(process.env.ROLLOUT_PERCENT); return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 100; })();

if (!DATABASE_URL) console.warn('[DB] DATABASE_URL/POSTGRES_URL is missing; using in-memory state only.');
function sanitizePgUrl(url) {
  const raw = String(url || ''), q = raw.indexOf('?');
  if (q < 0) return raw;
  const kept = raw.slice(q + 1).split('&').filter(p => p && !/^(?:sslmode|channel_binding)=/i.test(p));
  return kept.length ? `${raw.slice(0, q)}?${kept.join('&')}` : raw.slice(0, q);
}
const PG_URL_SSLMODE = (String(DATABASE_URL).match(/[?&]sslmode=([^&]+)/i) || [])[1] || '';
const PG_SSL_OPTION = (process.env.PGSSLMODE === 'disable' || /^disable$/i.test(PG_URL_SSLMODE))
  ? false
  : { rejectUnauthorized: process.env.PG_SSL_REJECT_UNAUTHORIZED === 'true' };
const pool = DATABASE_URL ? new Pool({
  connectionString: sanitizePgUrl(DATABASE_URL),
  ssl: PG_SSL_OPTION,
  max: Number(process.env.PG_POOL_MAX) || 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000
}) : null;
if (pool) pool.on('error', err => console.error('[DB] Unexpected pool error:', err.message));

// -----------------------------------------------------------------------------
// State & Persistence
// -----------------------------------------------------------------------------
let products = [];
let faqs = [];
let catalogExtras = {};
let catalogMeta = { version: null, updatedAt: null, source: 'local', lastSyncAt: null, lastPullAt: null, lastSyncError: null };
let catalogEtag = null;
let lastCatalogSha = null;
let catalogSyncInProgress = false;
let catalogDirty = false;
let db = {
  isGlobalPaused: false, takeovers: {}, customers: {}, messages: [], orders: [],
  customerMemory: {}, scheduledFollowups: {}, pendingHandover: {}, orderDrafts: {}
};
const customerHistory = new Map();
const processedMessageIds = new Map();
const botSentMids = new Map();
const customerQueues = new Map();
const followupTimers = new Map();
let persistChain = Promise.resolve();
let persistQueued = false;
let evalCapture = null;
let sentry = null;
let redisClient = null;

function ensureStorageShape() {
  if (!db || typeof db !== 'object' || Array.isArray(db)) db = {};
  if (typeof db.isGlobalPaused !== 'boolean') db.isGlobalPaused = false;
  delete db.campaignAttribution;
  for (const key of ['takeovers', 'customers', 'customerMemory', 'scheduledFollowups', 'pendingHandover', 'orderDrafts']) {
    if (!db[key] || typeof db[key] !== 'object' || Array.isArray(db[key])) db[key] = {};
  }
  if (!Array.isArray(db.messages)) db.messages = [];
  if (!Array.isArray(db.orders)) db.orders = [];
}

async function initDatabase() {
  if (!pool) {
    try {
      if (fs.existsSync(LEGACY_DATA_FILE)) {
        db = { ...db, ...JSON.parse(fs.readFileSync(LEGACY_DATA_FILE, 'utf8')) };
        ensureStorageShape();
      }
    } catch (err) { console.error('[STORAGE] Legacy load failed:', err.message); }
    return;
  }
  await pool.query(`CREATE TABLE IF NOT EXISTS impotech_app_state (
    state_key TEXT PRIMARY KEY,
    state_json JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  const result = await pool.query('SELECT state_json FROM impotech_app_state WHERE state_key = $1', ['main']);
  if (result.rows[0]?.state_json) {
    db = { ...db, ...result.rows[0].state_json };
    ensureStorageShape();
    console.log(`[DB] Restored ${db.messages.length} messages, ${db.orders.length} orders, ${Object.keys(db.customerMemory).length} memories`);
  } else {
    try {
      if (fs.existsSync(LEGACY_DATA_FILE)) {
        db = { ...db, ...JSON.parse(fs.readFileSync(LEGACY_DATA_FILE, 'utf8')) };
        ensureStorageShape();
        await pool.query('INSERT INTO impotech_app_state(state_key,state_json) VALUES($1,$2::jsonb) ON CONFLICT(state_key) DO NOTHING', ['main', JSON.stringify(stateForPersist())]);
      }
    } catch (err) { console.error('[DB] Legacy migration failed:', err.message); }
  }
  ensureStorageShape();
  await initMessageTable();
}

function saveStorage() {
  ensureStorageShape();
  if (!pool) return true;
  if (persistQueued) return true;
  persistQueued = true;
  persistChain = persistChain.then(async () => {
    persistQueued = false;
    try {
      await pool.query(
        'INSERT INTO impotech_app_state(state_key,state_json,updated_at) VALUES($1,$2::jsonb,NOW()) ON CONFLICT(state_key) DO UPDATE SET state_json=EXCLUDED.state_json, updated_at=NOW()',
        ['main', JSON.stringify(stateForPersist())]
      );
    } catch (err) { console.error('[DB] State persistence failed:', err.message); }
  });
  return true;
}

function addStoredMessage(message) {
  db.messages.push(message);
  if (db.messages.length > MESSAGE_RETENTION_LIMIT) db.messages.splice(0, db.messages.length - MESSAGE_RETENTION_LIMIT);
  insertMessageRow(message);
}
function ensureCustomer(senderId) {
  const id = String(senderId || '');
  if (!db.customers[id]) db.customers[id] = { id, name: `Customer ${id.slice(-4)}`, messageCount: 0, firstContactAt: Date.now() };
  return db.customers[id];
}
function isFreshTimestamp(iso) {
  if (!iso) return true;
  const t = new Date(iso).getTime();
  return !Number.isFinite(t) || Date.now() - t <= MEMORY_RETENTION_MS;
}

// -----------------------------------------------------------------------------
// Customer Memory, Scoring & Topic Resolution
// -----------------------------------------------------------------------------
function getCustomerMemory(senderId) {
  const id = String(senderId || '');
  if (!id) return null;
  if (!db.customerMemory[id]) db.customerMemory[id] = { senderId: id, facts: [], preferences: [], summary: '', updatedAt: null };
  const m = db.customerMemory[id];
  if (!Array.isArray(m.facts)) m.facts = [];
  if (!Array.isArray(m.preferences)) m.preferences = [];
  if (typeof m.summary !== 'string') m.summary = '';
  return m;
}
function addUniqueMemoryItem(list, value, maxItems = 30) {
  const text = String(value || '').trim();
  if (!text || text.length > 220) return list;
  const key = normalizeText(text);
  if (key && !list.some(item => normalizeText(item) === key)) list.push(text);
  if (list.length > maxItems) list.splice(0, list.length - maxItems);
  return list;
}

function productScore(query, product) {
  return scoreRecord(query, product, ['id','name','description','shortDescription','category','brand','model','sku','keywords','tags','aliases','specifications']);
}
function findRelevantProducts(query) {
  return products.map(product => ({ product, score: productScore(query, product) }))
    .filter(x => x.score >= 8).sort((a,b) => b.score-a.score).slice(0, MAX_PRODUCTS_TO_AI).map(x => x.product);
}
function findRelevantFaqs(query, topic = null) {
  return faqs.map(faq => {
      let score = scoreRecord(query, faq, ['question','q','answer','category','keywords']);
      if (topic && faqIsForOtherTopic(faq, topic)) return { faq, score: 0 };
      if (topic?.product && score >= 8 && faq?.productId && String(faq.productId) === String(topic.product.id)) score += 10;
      return { faq, score };
    })
    .filter(x => x.score >= 8).sort((a,b) => b.score-a.score).slice(0, MAX_FAQS_TO_AI).map(x => x.faq);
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
function findBestFaqMatch(query, senderId) {
  const intent = getFaqIntent(query);
  if ((intent === 'price' || intent === 'stock') && findExactProduct(query)) return null;
  const candidates = faqs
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
function faqPriceLooksStale(faq, product) {
  if (!product || product.price === undefined || product.price === null || String(product.price).trim() === '') return false;
  const answerRaw = String(faq?.answer || '');
  const named = findExactProduct(answerRaw, false);
  if (!named || String(named.id) !== String(product.id)) return false;
  const answer = bnToEnDigits(answerRaw).replace(/,/g, '');
  const price = bnToEnDigits(String(product.price)).replace(/,/g, '').trim();
  return Boolean(price) && !answer.includes(price);
}
function catalogProductForUrl(url) {
  const canonical = value => { try { const u = new URL(value); return `${u.hostname.toLowerCase().replace(/^www\./, '')}${u.pathname.replace(/\/$/, '')}`; } catch (_) { return ''; } };
  const wanted = canonical(url); if (!wanted) return null;
  const matches = products.filter(product => {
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
function getProductsByExplicitCategory(category) {
  return category ? products.filter(p => getProductCategoryKey(p) === category) : [];
}
const ACTIVE_PRODUCT_FACT_RE = /^বর্তমান আলোচ্য পণ্য:|^আলোচিত পণ্য:/;

function findActiveProduct(senderId) {
  const customer = db.customers[String(senderId || '')] || {};
  const id = customer.activeProductId;
  if (!id || !isFreshTimestamp(customer.activeProductUpdatedAt)) return null;
  return products.find(p => String(p.id) === String(id)) || null;
}
function getActiveCategory(senderId) {
  const customer = db.customers[String(senderId || '')] || {};
  return customer.activeCategory && isFreshTimestamp(customer.activeCategoryUpdatedAt) ? customer.activeCategory : null;
}
function rememberActiveProduct(senderId, product) {
  if (!senderId || !product) return;
  const id = String(senderId), c = ensureCustomer(id), now = new Date().toISOString();
  c.activeProductId = product.id;
  c.activeProductName = product.name || null;
  c.activeProductUpdatedAt = now;
  c.activeCategory = getProductCategoryKey(product) || null;
  c.activeCategoryUpdatedAt = now;
  const memory = getCustomerMemory(id);
  memory.facts = memory.facts.filter(item => !ACTIVE_PRODUCT_FACT_RE.test(String(item)));
  addUniqueMemoryItem(memory.facts, `বর্তমান আলোচ্য পণ্য: ${product.name} (ID: ${product.id})`);
  memory.updatedAt = now;
  c.lastMemoryUpdatedAt = now;
  saveStorage();
}
function clearActiveProduct(senderId) {
  const id = String(senderId || ''), c = ensureCustomer(id);
  delete c.activeProductId; delete c.activeProductName; delete c.activeProductUpdatedAt;
  const memory = getCustomerMemory(id);
  memory.facts = memory.facts.filter(item => !ACTIVE_PRODUCT_FACT_RE.test(String(item)));
}
function setActiveCategory(senderId, category) {
  const c = ensureCustomer(senderId);
  c.activeCategory = category || null;
  c.activeCategoryUpdatedAt = new Date().toISOString();
  saveStorage();
}
function getCurrentTopic(senderId) {
  const product = findActiveProduct(senderId);
  const category = product ? getProductCategoryKey(product) : getActiveCategory(senderId);
  return { product, category: category || null };
}
function faqLinkedProduct(faq) {
  const pid = faq?.productId;
  if (pid === undefined || pid === null || String(pid).trim() === '') return null;
  return products.find(p => String(p.id) === String(pid)) || null;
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
  if (topic.category && faqCategories.length && !faqCategories.includes(topic.category)) return true;
  return false;
}
function resolveConversationTopic(text, senderId) {
  const id = String(senderId || '');
  const out = (product, categoryProducts = [], category = null, explicit = false) =>
    ({ product: product || null, categoryProducts, category: category || (product ? getProductCategoryKey(product) : null), explicit });
  const named = findExactProduct(text);
  if (named) { rememberActiveProduct(id, named); return out(named, [], null, true); }
  const requested = getExplicitProductCategoryIntent(text);
  if (requested) {
    const active = findActiveProduct(id);
    if (active && getProductCategoryKey(active) === requested) { setActiveCategory(id, requested); return out(active, [], requested, true); }
    clearActiveProduct(id);
    setActiveCategory(id, requested);
    const choices = getProductsByExplicitCategory(requested);
    if (choices.length === 1) { rememberActiveProduct(id, choices[0]); return out(choices[0], [], requested, true); }
    return out(null, choices.slice(0, 12), requested, true);
  }
  const active = findActiveProduct(id);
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

function getHistory(senderId) {
  const id = String(senderId || '');
  if (!id) return [];
  if (customerHistory.has(id)) return customerHistory.get(id);
  const history = [];
  for (const m of db.messages) {
    if (String(m.senderId) !== id) continue;
    let role;
    if (['customer','user'].includes(m.sender)) role = 'user';
    else if (['bot','assistant','admin'].includes(m.sender)) role = 'assistant';
    else continue;
    history.push({ role, text: String(m.text || ''), timestamp: new Date(m.timestamp || Date.now()).getTime() });
  }
  const limited = history.slice(-HISTORY_LIMIT);
  customerHistory.set(id, limited);
  return limited;
}
function appendHistory(senderId, role, text) {
  if (!senderId || !text) return;
  const id = String(senderId), history = getHistory(id);
  history.push({ role, text: String(text).trim(), timestamp: Date.now() });
  if (history.length > HISTORY_LIMIT) history.splice(0, history.length - HISTORY_LIMIT);
  customerHistory.set(id, history);
}
function getRecentConversationText(senderId, additionalText = '') {
  return [...getHistory(senderId).slice(-HISTORY_LIMIT).map(x => x.text), additionalText].filter(Boolean).join('\n');
}
function getPreviousAssistantReply(senderId, userText) {
  const history = getHistory(senderId), normalized = normalizeText(userText);
  for (let i = history.length - 2; i >= 0; i--) if (history[i].role === 'user' && normalizeText(history[i].text) === normalized) {
    for (let j = i + 1; j < history.length; j++) if (history[j].role === 'assistant') return history[j].text;
  }
  return null;
}
function saveVehicleRow(senderId, row, text = '') {
  if (!row || !senderId) return row;
  const id = String(senderId), customer = ensureCustomer(id);
  const sameRow = Number(customer.vehicleModelId) === row.id;
  const confirmed = vehicleVariantSpecified(row, text) || (sameRow && customer.vehicleVariantConfirmed === true);
  Object.assign(customer, {
    vehicleModelId: row.id, vehicleModelName: row.model, vehicleBrand: row.brand,
    vehicleModelYears: row.years, vehicleModelUpdatedAt: new Date().toISOString(), vehicleVariantConfirmed: confirmed
  });
  const memory = getCustomerMemory(id);
  addUniqueMemoryItem(memory.facts, `গ্রাহকের যানবাহন: ${row.brand} ${row.model}${row.years ? ` (${row.years})` : ''}`);
  memory.updatedAt = new Date().toISOString();
  saveStorage();
  return row;
}
function rememberVehicleModel(senderId, text) {
  const row = findVehicleCompatibility(text);
  return row && senderId ? saveVehicleRow(senderId, row, text) : row;
}
function getKnownVehicleCompatibility(senderId, currentText = '', contextText = '') {
  const currentMatch = findVehicleCompatibility(currentText);
  if (currentMatch) return currentMatch;
  const customer = db.customers[String(senderId || '')] || {};
  if (customer.vehicleModelId) {
    const saved = VEHICLE_FITMENT_DATA.find(row => row.id === Number(customer.vehicleModelId));
    if (saved) return saved;
  }
  return findVehicleCompatibility(contextText);
}
function updateCustomerMemory(senderId, customerText) {
  const text = String(customerText || '').trim();
  if (!senderId || !text || text.length > 1000) return;
  const id = String(senderId), memory = getCustomerMemory(id), customer = ensureCustomer(id);
  resolveConversationTopic(text, id);
  const knownVehicle = rememberVehicleModel(id, text);
  if (knownVehicle) customer.vehicleModelName = knownVehicle.model;
  const phone = extractPhone(text);
  if (phone) customer.phone = phone;
  const vehicle = text.match(/(?:আমার|my)\s*(?:বাইক|মোটরসাইকেল|গাড়ি|bike|motorcycle|car)[^।.!?\n]{0,120}/i);
  if (vehicle) addUniqueMemoryItem(memory.preferences, vehicle[0], 20);
  const address = extractAddress(text);
  if (address) { customer.address = address.slice(0, 220); addUniqueMemoryItem(memory.facts, `ঠিকানা: ${customer.address}`); }
  const preference = text.match(/(?:আমার পছন্দ|আমার বাজেট|বাজেট|ডেলিভারি|রং|কালার)[^।.!?\n]{0,120}/i);
  if (preference) addUniqueMemoryItem(memory.preferences, preference[0], 20);
  if (text.length >= 2 && text.length <= 300) {
    memory.recentQuestions = Array.isArray(memory.recentQuestions) ? memory.recentQuestions : [];
    memory.recentQuestions.push(text.slice(0, 200));
    if (memory.recentQuestions.length > 10) memory.recentQuestions.splice(0, memory.recentQuestions.length - 10);
  }
  memory.updatedAt = new Date().toISOString(); customer.lastMemoryUpdatedAt = memory.updatedAt;
  saveStorage();
}
function pruneOldMemory() {
  const cutoff = Date.now() - MEMORY_RETENTION_MS;
  let changed = false;
  for (const [id, m] of Object.entries(db.customerMemory)) {
    const updated = new Date(m.updatedAt || 0).getTime();
    if (!updated || updated < cutoff) { delete db.customerMemory[id]; changed = true; }
  }
  for (const [id, c] of Object.entries(db.customers)) {
    const active = new Date(c.lastActive || 0).getTime();
    if (active && active < cutoff) {
      if (c.activeProductId || c.activeCategory) {
        delete c.activeProductId; delete c.activeProductName; delete c.activeProductUpdatedAt;
        delete c.activeCategory; delete c.activeCategoryUpdatedAt; changed = true;
      }
      customerHistory.delete(id);
    }
  }
  return changed;
}

// -----------------------------------------------------------------------------
// Catalog Management & GitHub Sync
// -----------------------------------------------------------------------------
function validateCatalogShape(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Catalog must be a JSON object');
  if (!Array.isArray(data.products)) throw new Error('Catalog must contain a products array');
  const ids = new Set();
  for (const p of data.products) {
    if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error('Every product must be an object');
    const id = String(p.id ?? '').trim();
    if (!id) throw new Error('Every product must have an ID');
    if (ids.has(id)) throw new Error('Duplicate product ID: ' + id);
    ids.add(id);
  }
  if (data.faqs !== undefined && !Array.isArray(data.faqs)) throw new Error('Catalog FAQs must be an array');
  return true;
}
function faqKey(f) { return String(f?.id ?? f?.question ?? f?.q ?? '').trim().toLowerCase(); }
function getCatalogSnapshot() { return { ...catalogExtras, version: catalogMeta.version, updatedAt: catalogMeta.updatedAt, products, faqs }; }
function mergeCatalogData(current, incoming) {
  validateCatalogShape(incoming);
  const oldProducts = Array.isArray(current?.products) ? current.products : [];
  const oldFaqs = Array.isArray(current?.faqs) ? current.faqs : [];
  const incomingProducts = incoming.products;
  const deleteIds = Array.isArray(incoming.deleteProductIds) ? incoming.deleteProductIds.map(String) : [];
  const explicitReplace = incoming.replaceAll === true || incoming.fullSync === true;
  if (oldProducts.length && incomingProducts.length === 0 && !explicitReplace && !deleteIds.length) {
    throw new Error('Refusing empty product catalog update because it would risk deleting existing products.');
  }
  const looksPartial = oldProducts.length >= 4 && incomingProducts.length < oldProducts.length * 0.5;
  const replaceMode = explicitReplace || (CATALOG_SYNC_MODE === 'replace' && incoming.replaceAll !== false && !looksPartial);
  let mergedProducts;
  if (replaceMode) mergedProducts = incomingProducts.map(p => ({ ...p, id: String(p.id) }));
  else {
    const productMap = new Map(oldProducts.map(p => [String(p.id), { ...p }]));
    for (const p of incomingProducts) { const id = String(p.id); productMap.set(id, productMap.has(id) ? { ...productMap.get(id), ...p, id } : { ...p, id }); }
    mergedProducts = Array.from(productMap.values());
  }
  if (deleteIds.length) mergedProducts = mergedProducts.filter(p => !deleteIds.includes(String(p.id)));
  let mergedFaqs;
  const incomingFaqs = Array.isArray(incoming.faqs) ? incoming.faqs : null;
  if (incomingFaqs === null) mergedFaqs = oldFaqs.map(f => ({ ...f }));
  else if (explicitReplace || (replaceMode && !(oldFaqs.length && incomingFaqs.length === 0))) mergedFaqs = incomingFaqs.map(f => ({ ...f }));
  else {
    const faqMap = new Map(oldFaqs.map((f, i) => [faqKey(f) || `__old_${i}`, { ...f }]));
    for (const f of incomingFaqs) { const key = faqKey(f) || `__new_${crypto.randomUUID()}`; faqMap.set(key, faqMap.has(key) ? { ...faqMap.get(key), ...f } : { ...f }); }
    mergedFaqs = Array.from(faqMap.values());
  }
  const result = { ...current, ...incoming, products: mergedProducts, faqs: mergedFaqs, version: incoming.version ?? Date.now(), updatedAt: incoming.updatedAt ?? new Date().toISOString() };
  delete result.deleteProductIds; delete result.replaceAll; delete result.fullSync;
  return result;
}
function getCatalogQualityWarnings(catalogProducts = products, catalogFaqs = faqs) {
  const warnings = [], ids = new Set();
  for (const p of catalogProducts) {
    const id = String(p?.id ?? '').trim(), name = String(p?.name ?? '').trim();
    if (!name) warnings.push({ type: 'missing_name', productId: id || null, message: 'Product is missing name' });
    if (!id) warnings.push({ type: 'missing_id', productName: name || null, message: 'Product is missing ID' });
    if (id && ids.has(id)) warnings.push({ type: 'duplicate_id', productId: id, message: 'Duplicate product ID' });
    if (id) ids.add(id);
    if (p?.price === undefined || p?.price === null || String(p.price).trim() === '') warnings.push({ type: 'missing_price', productId: id || null, productName: name || null, message: 'Product price is missing' });
    const aliases = Array.isArray(p?.aliases) ? p.aliases : [];
    if (name && aliases.some(a => normalizeText(a) === normalizeText(name))) warnings.push({ type: 'redundant_alias', productId: id || null, message: 'Alias duplicates product name' });
    if (!p?.description && !p?.shortDescription) warnings.push({ type: 'missing_description', productId: id || null, productName: name || null, message: 'Product description is missing' });
  }
  for (const f of catalogFaqs) if (!String(f?.answer || '').trim()) warnings.push({ type: 'missing_faq_answer', faq: String(f?.question || f?.q || f?.id || '').slice(0, 100), message: 'FAQ answer is missing' });
  return warnings.slice(0, 500);
}
function applyCatalog(data, source = 'local') {
  validateCatalogShape(data);
  products = data.products.map(p => ({ ...p }));
  faqs = Array.isArray(data.faqs) ? data.faqs.map(f => ({ ...f })) : [];
  catalogExtras = { ...data };
  delete catalogExtras.products; delete catalogExtras.faqs; delete catalogExtras.version; delete catalogExtras.updatedAt;
  catalogMeta = { ...catalogMeta, version: data.version ?? null, updatedAt: data.updatedAt ?? null, source, lastSyncAt: new Date().toISOString(), lastSyncError: null };
}
function loadLocalCatalog() {
  try {
    if (!fs.existsSync(LOCAL_CATALOG_PATH)) return getCatalogSnapshot();
    const data = JSON.parse(fs.readFileSync(LOCAL_CATALOG_PATH, 'utf8'));
    validateCatalogShape(data);
    applyCatalog(data, 'local');
    return data;
  } catch (err) { console.error('[CATALOG] Local load error:', err.message); catalogMeta.lastSyncError = err.message; return getCatalogSnapshot(); }
}
function saveLocalCatalog(data, source = 'local') {
  validateCatalogShape(data);
  try { if (fs.existsSync(LOCAL_CATALOG_PATH)) fs.copyFileSync(LOCAL_CATALOG_PATH, LOCAL_CATALOG_BACKUP_PATH); } catch (_) {}
  const temp = LOCAL_CATALOG_PATH + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(temp, LOCAL_CATALOG_PATH);
  applyCatalog(data, source);
}
loadLocalCatalog();

// -----------------------------------------------------------------------------
// Admin Authentication & Audit
// -----------------------------------------------------------------------------
const adminFailures = new Map();
function requireAdmin(req, res, next) {
  if (!REQUIRE_ADMIN_SECRET) return next();
  if (!ADMIN_SECRET) return res.status(503).json({ success: false, message: 'ADMIN_SECRET is not configured' });
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  const rec = adminFailures.get(ip);
  if (rec && Date.now() - rec.windowStart < 10 * 60 * 1000 && rec.count >= 20) return res.status(429).json({ success: false, message: 'Too many failed attempts. Try again later.' });
  const supplied = String(req.get('x-admin-secret') || req.get('authorization')?.replace(/^Bearer\s+/i, '') || '');
  const a = Buffer.from(supplied), b = Buffer.from(ADMIN_SECRET);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    const fresh = !rec || Date.now() - rec.windowStart >= 10 * 60 * 1000;
    adminFailures.set(ip, fresh ? { count: 1, windowStart: Date.now() } : { count: rec.count + 1, windowStart: rec.windowStart });
    return res.status(401).json({ success: false, message: 'Unauthorized' });
  }
  adminFailures.delete(ip);
  next();
}
app.use('/api', (req, res, next) => ['/health','/status'].includes(req.path) ? next() : requireAdmin(req, res, next));
app.use('/api', (req, res, next) => {
  if (req.method === 'GET') return next();
  res.on('finish', () => auditAppend({ method: req.method, path: req.originalUrl.split('?')[0], status: res.statusCode, ip: req.ip || req.socket?.remoteAddress || null, fields: Object.keys(req.body || {}).slice(0, 20) }));
  next();
});

// -----------------------------------------------------------------------------
// Product Lookup, Media, Salesman & Order Helpers
// -----------------------------------------------------------------------------
const GENERIC_PRODUCT_IDENTIFIERS = new Set([
  'light','lights','headlight','head light','headlamp','head lamp','fog light','fog lights','fog lamp','fog lamps',
  'bulb','led','projector','angel wings','angle wings','picture','pic','photo','image','video','reel',
  'লাইট','হেডলাইট','হেড লাইট','বাল্ব','প্রজেক্টর','ফগ লাইট','ছবি','ফটো','ভিডিও','দাম','price'
].map(normalizeText));
function getProductIdentifiers(p, useAuto = false) {
  const aliases = (Array.isArray(p.aliases) ? p.aliases : []).filter(alias => !GENERIC_PRODUCT_IDENTIFIERS.has(normalizeText(alias)));
  const list = [p.name, p.id, p.sku, p.model, ...aliases];
  if (useAuto) list.push(...getAutoAliases(p));
  return list.filter(Boolean).map(normalizeText).filter(Boolean);
}
const AUTO_ALIAS_NOISE = new Set(['বাইক','ও','কার','এবং','and','for','motorcycle','bike','car','led','এলইডি','light','lights','লাইট','ফোগ','fog','spotlight','স্পটলাইট','projector','প্রজেক্টর','headlight','হেডলাইট','with','উইথ','এর','the','a','of','universal','mini','মিনি','বাইকের','গাড়ির'].map(normalizeText));
let autoAliasCache = { key: null, map: new Map() };
function autoAliasUseful(alias) {
  if (!alias || alias.length < 4 || alias.length > 60 || GENERIC_PRODUCT_IDENTIFIERS.has(alias)) return false;
  return alias.split(' ').filter(w => w && !AUTO_ALIAS_NOISE.has(w)).join('').length >= 3;
}
function rebuildAutoAliases(key) {
  const perProduct = new Map(), counts = new Map();
  for (const p of products) {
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
      if (a.includes(' ') && a.length >= 8) add(a);
    }
    perProduct.set(String(p.id), set);
    for (const a of set) counts.set(a, (counts.get(a) || 0) + 1);
  }
  const map = new Map();
  for (const [id, set] of perProduct) map.set(id, [...set].filter(a => counts.get(a) === 1));
  autoAliasCache = { key, map };
}
function getAutoAliases(p) {
  const key = `${catalogMeta.lastSyncAt}|${products.length}`;
  if (autoAliasCache.key !== key) rebuildAutoAliases(key);
  return autoAliasCache.map.get(String(p.id)) || [];
}
function findExactProduct(query, useAuto = true) {
  const q = normalizeText(query); if (!q) return null;
  const matches = products.filter(p => getProductIdentifiers(p, useAuto).some(name => name.length >= 3 && (` ${q} `).includes(` ${name} `)));
  return matches.length === 1 ? matches[0] : null;
}
function findProductFromRecentContext(senderId) {
  const active = findActiveProduct(senderId);
  if (active) return active;
  const history = getHistory(senderId);
  for (let i = history.length - 1; i >= 0; i--) { if (history[i].role !== 'user') continue; const p = findExactProduct(history[i].text); if (p) return p; }
  const memory = getCustomerMemory(senderId);
  for (const fact of [...(memory?.facts || [])].reverse()) { const p = findExactProduct(fact); if (p) return p; }
  return null;
}
function isPriceQuestion(text='') { return aiHelper.isPriceQuestionV2(text); }
function isGenericPriceQuestion(text='') { return aiHelper.isGenericPriceQuestionV2(text); }
function getPriceReply(p) { return aiHelper.getPriceReplyV2(p); }
function getCustomerOnlyText(senderId, additionalText = '') {
  return [...getHistory(senderId).filter(x => x.role === 'user').slice(-8).map(x => x.text), additionalText].filter(Boolean).join('\n');
}
function getProductMediaUrls(p, type) { const media = p?.media; return media && Array.isArray(media[type]) ? media[type].filter(url => typeof url === 'string' && isFacebookLink(url)) : []; }
