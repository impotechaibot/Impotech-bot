
/*
 * ImpoTech Messenger Bot — v23.0
 * Features: 30-Day Human Takeover, Admin-Style Self-Learning, Suggestions OFF by Default (Strict Single-Product),
 * Out-of-Catalog Text & Vision Handling, Catalog-Verified Universal vs Non-Universal Fitment, and 6m + 20m Follow-ups.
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
const initRoutesAndCatalog = require('./bot-routes');
const initBotCore = require('./bot-core');

const {
  normalizeText, bnToEnDigits, limitToFiveLines, trimToSentence,
  extractUrls, splitForMessenger, stripMessengerMarkdown, normalizeMessengerLinks,
  extractStructuredObject, salvageStructuredFields,
  detectCategoryKeys, getCategoryLabel, getExplicitProductCategoryIntent, getProductCategoryKey,
  isProductUniversalFitment, buildSmartUniversalCustomizationReply, detectOutOfCatalogProductRequest, buildOutOfCatalogTextReply,
  detectCustomerTone, isShopLocationQuestion, buildShopLocationReply, buildHeadlightBenefitsSnippet, isCatalogGroundedReply,
  isPriceBargainObjection, buildPriceBargainReply, extractVehicleTypePreference, extractAngelWingsColor,
  isUniversal12VFitmentQuestion, buildUniversal12VFitmentReply,
  MAX_ORDER_QTY, isExplicitOrderIntent, isHowToOrderQuestion, isYes, isNo,
  extractPhone, stripPhones, looksLikeQuestion, BD_PLACE_RE, cleanAddress, extractAddress,
  isBillingQuestion, extractQuantity, getDeliveryFee, shortProductName, buildSmartBillReply,
  VEHICLE_FITMENT_DATA, findIncompatibleHeadlightBike, buildIncompatibleHeadlightReply,
  findVehicleCompatibility, buildVehicleFitmentReply, isVehicleHeadlightFitmentInquiry,
  findVehicleFamilyHint, extractModelYear, isYearOnlyMessage, vehicleYearInRange, buildVehicleYearReply,
  productFacts, SALES_AND_QUALITY_RULES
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
const TEXT_MODEL = 'xiaomi/mimo-v2.6-flash';
const VISION_MODEL = process.env.VISION_MODEL || TEXT_MODEL;
const FALLBACK_TEXT_MODEL = String(process.env.FALLBACK_TEXT_MODEL || '').trim();
const VOICE_MODEL = TEXT_MODEL;
const HELPLINE = process.env.HELPLINE || '+8809611042598';
const WHATSAPP_NUMBER = process.env.WHATSAPP_NUMBER || '01884332067';
const MAX_PRODUCTS_TO_AI = 2;
const MAX_FAQS_TO_AI = 4;
const MAX_OUTPUT_TOKENS = Math.max(Number(process.env.MAX_OUTPUT_TOKENS) || 900, 500);
const TRANSCRIPTION_MAX_TOKENS = 1200;
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const MAX_MESSENGER_TEXT_LENGTH = 2000;
const HISTORY_LIMIT = 30;
const MESSAGE_RETENTION_LIMIT = 20000;
const MEMORY_RETENTION_DAYS = 35;
const MEMORY_RETENTION_MS = MEMORY_RETENTION_DAYS * 24 * 60 * 60 * 1000;
const DUPLICATE_WINDOW_MS = 5 * 60 * 1000;
const FOLLOWUP_DELAY_MS = 23 * 60 * 60 * 1000;
const QUICK_FOLLOWUP_DELAY_MS = (() => {
  const n = Number(process.env.QUICK_FOLLOWUP_MINUTES);
  if (process.env.QUICK_FOLLOWUP_MINUTES !== undefined && Number.isFinite(n)) return n <= 0 ? 0 : Math.min(n, 60) * 60000;
  return 6 * 60 * 1000;
})();
const SECOND_FOLLOWUP_DELAY_MS = (() => {
  const n = Number(process.env.SECOND_FOLLOWUP_MINUTES);
  if (process.env.SECOND_FOLLOWUP_MINUTES !== undefined && Number.isFinite(n)) return n <= 0 ? 0 : Math.min(n, 180) * 60000;
  return 20 * 60 * 1000;
})();
const FOLLOWUP_CHECK_INTERVAL_MS = 60 * 1000;
const MAX_VOICE_FAILURES_BEFORE_HANDOVER = 2;
const REPLY_DELAY_MS = (() => {
  const n = Number(process.env.REPLY_DELAY_MS);
  return process.env.REPLY_DELAY_MS !== undefined && Number.isFinite(n) && n >= 0 ? Math.min(n, 30000) : 1500;
})();
const AUTO_REPLY_COMMENTS = process.env.AUTO_REPLY_COMMENTS !== 'false';
const AUTO_HANDOVER_ON_PHONE_ONLY = process.env.AUTO_HANDOVER_ON_PHONE_ONLY === 'true';
const AUTO_TAKEOVER_ON_ADMIN_REPLY = process.env.AUTO_TAKEOVER_ON_ADMIN_REPLY !== 'false';
// Default 30 days (minimum 20-30 days permanence for human takeover)
const HUMAN_REPLY_PAUSE_MS = (() => {
  const days = Number(process.env.HUMAN_REPLY_PAUSE_DAYS);
  if (process.env.HUMAN_REPLY_PAUSE_DAYS !== undefined && Number.isFinite(days)) {
    return days <= 0 ? 0 : Math.max(20, days) * 24 * 60 * 60 * 1000;
  }
  const mins = Number(process.env.HUMAN_REPLY_PAUSE_MINUTES);
  if (process.env.HUMAN_REPLY_PAUSE_MINUTES !== undefined && Number.isFinite(mins)) {
    return mins <= 0 ? 0 : Math.max(mins, 20 * 24 * 60) * 60000;
  }
  return 30 * 24 * 60 * 60 * 1000;
})();
const HUMAN_ECHO_IGNORE_RE = (() => { try { return new RegExp(process.env.HUMAN_ECHO_IGNORE_REGEX || 'আসসালামু আলাইকুম[\\s\\S]{0,60}স্বাগতম', 'i'); } catch (_) { return null; } })();
const BOT_ECHO_METADATA = 'IMPOTECH_BOT_V13';
const ADMIN_ECHO_METADATA = 'IMPOTECH_ADMIN_APP';
const ADMIN_PSIDS = new Set(String(process.env.ADMIN_PSIDS || '').split(/[\s,;]+/).map(x => x.trim()).filter(Boolean));
const ADMIN_CHAT_PASSCODE = String(process.env.ADMIN_CHAT_PASSCODE || '').trim();
const ONE_OFF_PAUSE_MS = (() => { const n = Number(process.env.ONE_OFF_PAUSE_MINUTES); return process.env.ONE_OFF_PAUSE_MINUTES !== undefined && Number.isFinite(n) && n > 0 ? n * 60000 : 60 * 60000; })();
const SUGGESTIONS_ENABLED = process.env.SUGGESTIONS_ENABLED === 'true';
const SALES_QUESTIONS_ENABLED = process.env.SALES_QUESTIONS === 'true';
const chatControlStats = { echoEvents: 0, lastEchoAt: null, lastEchoRecipientId: null, lastEchoText: null, lastEchoCommand: null, commandsHandled: 0, lastCommand: null, lastCommandAt: null, lastCommandSource: null, lastEchoError: null, webhookSubscription: null };
const loginAttempts = new Map();
const postCaptionCache = new Map();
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
const FOLLOWUP_MESSAGE = 'আপনার বাইক বা গাড়ির লাইট ও ডেলিভারি সম্পর্কে আরও কোনো প্রশ্ন থাকলে জানাতে পারেন—আমি সাহায্য করতে আছি 😊';
const IMPOTECH_WEBSITE_URL = 'https://www.impotech.shop';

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
  return kept.length ? (raw.slice(0, q) + '?' + kept.join('&')) : raw.slice(0, q);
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
// State, Memory & PostgreSQL Persistence
// -----------------------------------------------------------------------------
let products = [];
let faqs = [];
let catalogExtras = {};
let catalogMeta = { version: null, updatedAt: null, source: 'local', lastSyncAt: null, lastPullAt: null, lastSyncError: null };
let catalogDirty = false;
let db = {
  isGlobalPaused: false, takeovers: {}, customers: {}, messages: [], orders: [],
  customerMemory: {}, scheduledFollowups: {}, quickFollowups: {}, pendingHandover: {}, orderDrafts: {}
};
const customerHistory = new Map();
const processedMessageIds = new Map();
const botSentMids = new Map();
const customerQueues = new Map();
const followupTimers = new Map();
const quickFollowupTimers = new Map();
let persistChain = Promise.resolve();
let persistQueued = false;
let evalCapture = null;
let sentry = null;
let redisClient = null;
let core;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function ensureStorageShape() {
  if (!db || typeof db !== 'object' || Array.isArray(db)) db = {};
  if (typeof db.isGlobalPaused !== 'boolean') db.isGlobalPaused = false;
  delete db.campaignAttribution;
  for (const key of ['takeovers', 'customers', 'customerMemory', 'scheduledFollowups', 'quickFollowups', 'pendingHandover', 'orderDrafts']) {
    if (!db[key] || typeof db[key] !== 'object' || Array.isArray(db[key])) db[key] = {};
  }
  if (!Array.isArray(db.messages)) db.messages = [];
  if (!Array.isArray(db.orders)) db.orders = [];
}
function insertMessageRow(m) {
  if (!pool) return Promise.resolve();
  return pool.query(
    'INSERT INTO impotech_messages(id,sender_id,sender,text,message_id,ts) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(id) DO NOTHING',
    [m.id, String(m.senderId), String(m.sender), String(m.text ?? ''), m.messageId ? String(m.messageId) : null, m.timestamp || new Date().toISOString()]
  ).catch(err => console.error('[DB] message insert failed:', err.message));
}
async function initMessageTable() {
  db.settings = db.settings && typeof db.settings === 'object' ? db.settings : {};
  if (!pool) return;
  await pool.query('CREATE TABLE IF NOT EXISTS impotech_messages (id TEXT PRIMARY KEY, sender_id TEXT NOT NULL, sender TEXT NOT NULL, text TEXT, message_id TEXT, ts TIMESTAMPTZ NOT NULL DEFAULT NOW())');
  await pool.query('CREATE INDEX IF NOT EXISTS impotech_messages_sender_ts ON impotech_messages(sender_id, ts)');
  const count = await pool.query('SELECT COUNT(*)::int AS n FROM impotech_messages');
  if (count.rows[0].n === 0 && db.messages.length) for (const m of db.messages) await insertMessageRow(m);
  const recent = await pool.query('SELECT id, sender_id, sender, text, message_id, ts FROM impotech_messages ORDER BY ts DESC LIMIT $1', [MESSAGE_RETENTION_LIMIT]);
  db.messages = recent.rows.reverse().map(r => ({ id: r.id, senderId: r.sender_id, sender: r.sender, text: r.text, messageId: r.message_id, timestamp: new Date(r.ts).toISOString() }));
}
function stateForPersist() {
  if (!pool) return db;
  const { messages, ...rest } = db;
  return rest;
}
async function initDatabase() {
  if (!pool) {
    try { if (fs.existsSync(LEGACY_DATA_FILE)) { db = { ...db, ...JSON.parse(fs.readFileSync(LEGACY_DATA_FILE, 'utf8')) }; ensureStorageShape(); } } catch (err) { console.error('[STORAGE] Legacy load failed:', err.message); }
    return;
  }
  await pool.query('CREATE TABLE IF NOT EXISTS impotech_app_state (state_key TEXT PRIMARY KEY, state_json JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())');
  const result = await pool.query('SELECT state_json FROM impotech_app_state WHERE state_key = $1', ['main']);
  if (result.rows[0]?.state_json) {
    db = { ...db, ...result.rows[0].state_json };
    ensureStorageShape();
    console.log('[DB] Restored ' + db.messages.length + ' messages, ' + db.orders.length + ' orders, ' + Object.keys(db.customerMemory).length + ' memories');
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

function repairCustomerTopicsFromCatalog() {
  if (!products.length || !db?.customers) return 0;
  let repaired = 0;
  for (const c of Object.values(db.customers)) {
    if (!c || !c.activeProductId) continue;
    const prod = products.find(p => String(p.id) === String(c.activeProductId));
    if (!prod) continue;
    const trueCat = getProductCategoryKey(prod);
    if (trueCat && c.activeCategory !== trueCat) {
      c.activeCategory = trueCat;
      repaired++;
    }
  }
  if (repaired > 0) saveStorage();
  return repaired;
}

function addStoredMessage(message) {
  db.messages.push(message);
  if (db.messages.length > MESSAGE_RETENTION_LIMIT) db.messages.splice(0, db.messages.length - MESSAGE_RETENTION_LIMIT);
  insertMessageRow(message);
}
function ensureCustomer(senderId) {
  const id = String(senderId || '');
  if (!db.customers[id]) db.customers[id] = { id, name: 'Customer ' + id.slice(-4), messageCount: 0, firstContactAt: Date.now() };
  return db.customers[id];
}
function isFreshTimestamp(iso) {
  if (!iso) return true;
  const t = new Date(iso).getTime();
  return !Number.isFinite(t) || Date.now() - t <= MEMORY_RETENTION_MS;
}
function getCustomerMemory(senderId) {
  const id = String(senderId || ''); if (!id) return null;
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
function getHistory(senderId) {
  const id = String(senderId || ''); if (!id) return [];
  if (customerHistory.has(id)) return customerHistory.get(id);
  const history = [];
  for (const m of db.messages) {
    if (String(m.senderId) !== id) continue;
    let role;
    if (['customer', 'user'].includes(m.sender)) role = 'user';
    else if (['bot', 'assistant', 'admin'].includes(m.sender)) role = 'assistant';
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
function updateCustomerMemory(senderId, customerText) {
  const text = String(customerText || '').trim();
  if (!senderId || !text || text.length > 1000) return;
  const id = String(senderId), memory = getCustomerMemory(id), customer = ensureCustomer(id);
  core.resolveConversationTopic(text, id);
  const activeTopic = core.getCurrentTopic(id);
  if (!activeTopic.category || activeTopic.category === 'headlight') {
    const knownVehicle = core.rememberVehicleModel(id, text);
    if (knownVehicle) customer.vehicleModelName = knownVehicle.model;
  }
  const phone = extractPhone(text);
  if (phone) customer.phone = phone;
  const vehicle = text.match(/(?:আমার|my)\s*(?:বাইক|মোটরসাইকেল|গাড়ি|bike|motorcycle|car)[^।.!?\n]{0,120}/i);
  if (vehicle) addUniqueMemoryItem(memory.preferences, vehicle[0], 20);
  const address = extractAddress(text);
  if (address) { customer.address = address.slice(0, 220); addUniqueMemoryItem(memory.facts, 'ঠিকানা: ' + customer.address); }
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
function buildCustomerMemoryContext(senderId) {
  const id = String(senderId || ''), c = db.customers[id] || {}, m = getCustomerMemory(id), lines = [];
  const topic = core.getCurrentTopic(id);
  if (topic.product) lines.push('বর্তমান আলোচনার পণ্য: ' + topic.product.name + ' (ID ' + topic.product.id + ')');
  else if (topic.category) lines.push('বর্তমান আলোচনার ক্যাটাগরি: ' + getCategoryLabel(topic.category) + ' (নির্দিষ্ট মডেল এখনো ঠিক হয়নি)');
  for (const [pid, s] of Object.entries(c.servedMedia || {})) {
    const p = products.find(x => String(x.id) === pid); if (!p) continue;
    const done = [];
    if (s.videos) done.push('ভিডিও লিংক দেওয়া হয়েছে');
    if (s.images) done.push('ছবি দেওয়া হয়েছে');
    if (done.length) lines.push(p.name + ': ' + done.join(', ') + '। এগুলো আবার জিজ্ঞেস করবেন না।');
  }
  const facts = (m?.facts || []).filter(f => !/^বর্তমান আলোচ্য পণ্য:|^আলোচিত পণ্য:/.test(String(f))).slice(-6);
  if (facts.length) lines.push('তথ্য:\n- ' + facts.join('\n- '));
  if (c.vehicleModelName) lines.push('গ্রাহকের যানবাহন: ' + c.vehicleModelName);
  if (c.vehicleCategory) lines.push('গাড়ির ধরন: ' + (c.vehicleCategory === 'bike_small' ? 'বাইক/ছোট গাড়ি' : c.vehicleCategory === 'car_big' ? 'কার/পিকআপ/বড় গাড়ি' : 'যানবাহন'));
  if (c.preferredColor) lines.push('পছন্দের কালার: ' + c.preferredColor);
  if (c.toneProfile?.label) lines.push('গ্রাহকের ভাষা ও টোন: ' + c.toneProfile.label);
  const recent = (m?.recentQuestions || []).slice(-4);
  if (recent.length) lines.push('গ্রাহকের সাম্প্রতিক বার্তা:\n- ' + recent.join('\n- '));
  return lines.join('\n') || 'কোনো সংরক্ষিত মেমোরি নেই।';
}
function pruneOldMemory() {
  const cutoff = Date.now() - MEMORY_RETENTION_MS; let changed = false;
  for (const [id, m] of Object.entries(db.customerMemory)) {
    const updated = new Date(m.updatedAt || 0).getTime();
    if (!updated || updated < cutoff) { delete db.customerMemory[id]; changed = true; }
  }
  for (const [id, c] of Object.entries(db.customers)) {
    const active = new Date(c.lastActive || 0).getTime();
    if (active && active < cutoff) {
      if (c.activeProductId || c.activeCategory) { delete c.activeProductId; delete c.activeProductName; delete c.activeProductUpdatedAt; delete c.activeCategory; delete c.activeCategoryUpdatedAt; changed = true; }
      customerHistory.delete(id);
    }
  }
  return changed;
}

// -----------------------------------------------------------------------------
// Two-Step Quick Follow-up (Step 1: 6 mins -> Step 2: 20 mins after Step 1)
// -----------------------------------------------------------------------------
function cancelQuickFollowup(senderId) {
  const id = String(senderId || '');
  const t = quickFollowupTimers.get(id);
  if (t) clearTimeout(t);
  quickFollowupTimers.delete(id);
  if (db.quickFollowups?.[id]) { delete db.quickFollowups[id]; saveStorage(); }
}
function armQuickFollowupTimer(senderId) {
  const id = String(senderId || ''), task = db.quickFollowups?.[id];
  if (!task || task.status !== 'PENDING') return;
  const old = quickFollowupTimers.get(id); if (old) clearTimeout(old);
  const waitMs = Math.max(0, Number(task.dueAt) - Date.now());
  const timer = setTimeout(() => {
    quickFollowupTimers.delete(id);
    executeQuickFollowup(id).catch(e => console.error('[QUICK-FOLLOWUP]', e.message));
  }, Math.min(waitMs, 2147483647));
  if (timer.unref) timer.unref();
  quickFollowupTimers.set(id, timer);
}
function scheduleQuickFollowup(senderId, step = 1, customLastCustAt = null) {
  const delayMs = step === 2 ? SECOND_FOLLOWUP_DELAY_MS : QUICK_FOLLOWUP_DELAY_MS;
  if (delayMs <= 0 || evalCapture) return;
  const id = String(senderId || '');
  if (!id || id.startsWith('eval_') || getTakeoverState(id) || core?.customerHasOrder(id)) return;
  const c = db.customers[id];
  if (!c || c.quickFollowupSentForTurn || c.endedConversation) return;
  cancelQuickFollowup(id);
  const lastCustomerMessageAt = customLastCustAt || new Date(c.lastCustomerMessageAt || c.lastActive || 0).getTime();
  db.quickFollowups[id] = {
    senderId: id,
    step,
    dueAt: Date.now() + delayMs,
    lastCustomerMessageAt,
    status: 'PENDING'
  };
  saveStorage();
  armQuickFollowupTimer(id);
}
async function executeQuickFollowup(senderId) {
  const id = String(senderId || ''), task = db.quickFollowups?.[id];
  if (!task || task.status !== 'PENDING') return;
  const step = Number(task.step || 1);
  const c = db.customers[id];
  if (!c || getTakeoverState(id) || core?.customerHasOrder(id) || c.quickFollowupSentForTurn || c.endedConversation) {
    delete db.quickFollowups[id]; saveStorage(); return;
  }
  if (Date.now() < Number(task.dueAt)) { armQuickFollowupTimer(id); return; }
  const lastCust = new Date(c.lastCustomerMessageAt || c.lastActive || 0).getTime();
  if (!lastCust || Date.now() - lastCust >= 24 * 60 * 60 * 1000 || lastCust > Number(task.lastCustomerMessageAt || 0)) {
    delete db.quickFollowups[id]; saveStorage(); return;
  }

  delete db.quickFollowups[id];
  if (step >= 2 || SECOND_FOLLOWUP_DELAY_MS <= 0) {
    c.quickFollowupSentForTurn = true;
  }
  saveStorage();

  const topic = core.getCurrentTopic(id);
  const text = aiHelper.buildQuickFollowupMessage({
    step,
    activeProduct: topic.product,
    activeCategory: topic.category,
    orderDraft: core.getOrderDraft(id),
    customerState: c,
    products,
    allowSuggestions: isSuggestionsEnabled()
  });
  const sent = await sendFacebookMessage(id, text, { isQuickFollowup: true });
  if (sent && step === 1 && SECOND_FOLLOWUP_DELAY_MS > 0 && !getTakeoverState(id) && !core?.customerHasOrder(id) && !c.endedConversation) {
    scheduleQuickFollowup(id, 2, lastCust);
  }
}
function restoreQuickFollowups() {
  for (const [id, t] of Object.entries(db.quickFollowups || {})) {
    if (!t || t.status !== 'PENDING') continue;
    if (getTakeoverState(id) || core?.customerHasOrder(id)) { delete db.quickFollowups[id]; continue; }
    armQuickFollowupTimer(id);
  }
  saveStorage();
}

// -----------------------------------------------------------------------------
// Takeover, Messenger Sending & Helpers
// -----------------------------------------------------------------------------
function getTakeoverState(customerId) {
  if (!customerId) return !!db.isGlobalPaused;
  const id = String(customerId).trim(); if (db.isGlobalPaused) return true;
  const t = db.takeovers[id];
  if (t && typeof t.isPaused === 'boolean') {
    if (t.isPaused && t.expiresAt && Date.now() > Number(t.expiresAt)) {
      const stamp = new Date().toISOString();
      db.takeovers[id] = { isPaused: false, reason: 'Auto-resume: human-reply pause ended', timestamp: stamp };
      if (db.customers[id]) Object.assign(db.customers[id], { isPaused: false, takeover: false, takeoverUpdatedAt: stamp });
      saveStorage(); return false;
    }
    return t.isPaused;
  }
  if (db.customers[id] && typeof db.customers[id].takeover === 'boolean') return db.customers[id].takeover;
  return false;
}
async function setTakeoverState(customerId, enabled, reasonStr, options = {}) {
  if (!customerId) return false;
  const id = String(customerId).trim(), on = Boolean(enabled), timestamp = new Date().toISOString();
  const expiresAt = on && Number(options?.expiresInMs) > 0 ? Date.now() + Number(options.expiresInMs) : null;
  db.takeovers[id] = { isPaused: on, reason: reasonStr || (on ? 'Human takeover' : 'Admin resumed AI'), timestamp, ...(expiresAt ? { expiresAt } : {}) };
  ensureCustomer(id);
  Object.assign(db.customers[id], { isPaused: on, takeover: on, takeoverUpdatedAt: timestamp });
  if (on) { if (core) core.cancelFollowup(id); cancelQuickFollowup(id); }
  saveStorage();
  try { await persistChain; } catch (err) { console.error('[ChatControl] Customer pause persistence failed:', err.message); }
  return on;
}
function rememberSentMid(mid) {
  if (!mid) return;
  botSentMids.set(String(mid), Date.now());
  if (botSentMids.size > 3000) { const cutoff = Date.now() - 3600000; for (const [k, v] of botSentMids) if (v < cutoff) botSentMids.delete(k); }
}
async function sendFacebookMessage(recipientId, text, opts = {}) {
  if (evalCapture) { evalCapture.push({ to: recipientId, text: normalizeMessengerLinks(text) }); return true; }
  if (!PAGE_ACCESS_TOKEN) { console.error('[Messenger] PAGE_ACCESS_TOKEN missing'); return false; }
  const finalText = normalizeMessengerLinks(text); if (!finalText) return false;
  try {
    const url = 'https://graph.facebook.com/' + GRAPH_API_VERSION + '/me/messages?access_token=' + encodeURIComponent(PAGE_ACCESS_TOKEN);
    const recipient = opts.commentId ? { comment_id: opts.commentId } : { id: recipientId };
    for (const part of splitForMessenger(finalText, MAX_MESSENGER_TEXT_LENGTH - 100)) {
      const response = await axios.post(url, { recipient, message: { text: part, metadata: opts.metadata || BOT_ECHO_METADATA }, messaging_type: 'RESPONSE' }, { timeout: 10000 });
      rememberSentMid(response.data?.message_id);
      if (!opts.commentId && recipientId) {
        const isConfusion = /প্রশ্নটা বুঝতে সমস্যা|বুঝতে সমস্যা হচ্ছে|প্রশ্নটি বুঝতে পারিনি|কোন পণ্যের কথা হচ্ছে তা শনাক্ত করতে পারিনি|পণ্যের নাম\/মডেল বা ছবি পাঠান|ছবিটি আমাদের ক্যাটালগের/i.test(String(part));
        if (!isConfusion) {
          appendHistory(recipientId, 'assistant', part);
          addStoredMessage({ id: 'msg_bot_' + crypto.randomUUID(), senderId: recipientId, sender: opts.metadata === ADMIN_ECHO_METADATA ? 'admin' : 'bot', text: part, timestamp: new Date().toISOString(), messageId: response.data?.message_id || null });
        }
      }
    }
    if (!opts.commentId && recipientId && !opts.isQuickFollowup && !opts.skipQuickFollowup && opts.metadata !== ADMIN_ECHO_METADATA) {
      scheduleQuickFollowup(recipientId, 1);
    }
    saveStorage(); return true;
  } catch (err) { console.error('[Messenger] Send error:', err.response?.data?.error?.message || err.message); return false; }
}
async function sendSenderAction(recipientId, action) {
  if (!PAGE_ACCESS_TOKEN || !recipientId) return false;
  try { await axios.post('https://graph.facebook.com/' + GRAPH_API_VERSION + '/me/messages?access_token=' + encodeURIComponent(PAGE_ACCESS_TOKEN), { recipient: { id: recipientId }, sender_action: action }, { timeout: 5000 }); return true; } catch (_) { return false; }
}
async function waitBeforeReply(senderId, receivedAt) {
  const remaining = Number(receivedAt || Date.now()) + REPLY_DELAY_MS - Date.now();
  if (remaining <= 0) return;
  sendSenderAction(senderId, 'typing_on').catch(() => {});
  await sleep(remaining);
}
function enqueueCustomerTask(senderId, fn) {
  const previous = customerQueues.get(senderId) || Promise.resolve();
  const task = previous.catch(() => {}).then(fn);
  customerQueues.set(senderId, task);
  task.catch(e => console.error('[Webhook] Customer task failed:', e.message))
    .finally(() => { if (customerQueues.get(senderId) === task) customerQueues.delete(senderId); });
  return task;
}
async function askHandoverConsent(senderId, reason, extraMessage) {
  db.pendingHandover[String(senderId)] = { reason: reason || 'Customer support request', createdAt: new Date().toISOString(), extraMessage: extraMessage || null };
  saveStorage();
  return sendFacebookMessage(senderId, 'আপনার বিষয়টি আমাদের প্রতিনিধির সাহায্য নিয়ে সমাধান করা ভালো হবে। আমি কি কথোপকথনটি আমাদের প্রতিনিধির কাছে হস্তান্তর করব? সম্মতি দিতে “হ্যাঁ” এবং না চাইলে “না” লিখুন। জরুরি প্রয়োজনে হেল্পলাইন: ' + HELPLINE + '। WhatsApp: ' + WHATSAPP_NUMBER + '।', { skipQuickFollowup: true });
}
async function transferToHuman(senderId, reason, customMessage) {
  const pauseOpts = HUMAN_REPLY_PAUSE_MS > 0 ? { expiresInMs: HUMAN_REPLY_PAUSE_MS } : {};
  await setTakeoverState(senderId, true, reason || 'Customer consented to human handover', pauseOpts);
  delete db.pendingHandover[String(senderId)]; saveStorage();
  return sendFacebookMessage(senderId, customMessage || ('আপনার সম্মতির জন্য ধন্যবাদ। কথোপকথনটি আমাদের প্রতিনিধির কাছে হস্তান্তর করা হয়েছে। আমাদের প্রতিনিধি শীঘ্রই যোগাযোগ করবেন। হেল্পলাইন: ' + HELPLINE + '। WhatsApp: ' + WHATSAPP_NUMBER + '।'), { skipQuickFollowup: true });
}

function isPriceQuestion(text = '') { return aiHelper.isPriceQuestionV2(text); }
function isGenericPriceQuestion(text = '') { return aiHelper.isGenericPriceQuestionV2(text); }
function getPriceReply(p, opts = {}) {
  return aiHelper.getPriceReplyV2(p, {
    delivery: catalogExtras?.delivery || {},
    freeDelivery: core.isFreeDeliveryProduct(p),
    ...opts
  });
}
function isDraftMode() { return evalCapture ? false : (typeof db.settings?.draftMode === 'boolean' ? db.settings.draftMode : process.env.DRAFT_MODE === 'true'); }
function isSelfLearningEnabled() { return typeof db.settings?.selfLearning === 'boolean' ? db.settings.selfLearning : process.env.SELF_LEARNING !== 'false'; }
function isSuggestionsEnabled() { return typeof db.settings?.suggestionsEnabled === 'boolean' ? db.settings.suggestionsEnabled : SUGGESTIONS_ENABLED; }
function getRolloutPercent() { const n = Number(db.settings?.rolloutPercent); return Number.isFinite(n) && db.settings?.rolloutPercent !== undefined ? Math.max(0, Math.min(100, n)) : ROLLOUT_PERCENT_ENV; }
function inRollout(senderId) { const p = getRolloutPercent(); if (p >= 100) return true; const h = crypto.createHash('sha256').update(String(senderId)).digest(); return (h.readUInt32BE(0) % 100) < p; }
function recordFailure(senderId, customerText, reason) {
  db.failedTurns = Array.isArray(db.failedTurns) ? db.failedTurns : [];
  db.failedTurns.push({ senderId: String(senderId), text: String(customerText || '').slice(0, 500), reason: String(reason || '').slice(0, 500), at: new Date().toISOString(), reviewed: false });
  if (db.failedTurns.length > 500) db.failedTurns.splice(0, db.failedTurns.length - 500);
  saveStorage();
}
async function deliverAIReply(id, text) {
  if (isDraftMode()) {
    db.pendingDrafts = Array.isArray(db.pendingDrafts) ? db.pendingDrafts : [];
    db.pendingDrafts.push({ id: 'draft_' + crypto.randomUUID(), senderId: String(id), text: String(text), createdAt: new Date().toISOString(), status: 'PENDING' });
    if (db.pendingDrafts.length > 500) db.pendingDrafts.splice(0, db.pendingDrafts.length - 500);
    saveStorage(); return true;
  }
  return sendFacebookMessage(id, text);
}
function reportError(err, context = {}) {
  console.error('[ERROR]', err?.message || err, JSON.stringify(context).slice(0, 300));
  try { sentry?.captureException(err, { extra: context }); } catch (_) {}
}
async function claimMessageId(messageId) {
  if (redisClient) { try { return (await redisClient.set('mid:' + messageId, '1', 'EX', 600, 'NX')) === 'OK'; } catch (_) {} }
  if (processedMessageIds.has(messageId)) return false;
  processedMessageIds.set(messageId, Date.now());
  return true;
}

// -----------------------------------------------------------------------------
// Post / Ad / Referral Context Extractor
// -----------------------------------------------------------------------------
function extractAttachmentAndReferralContext(event = {}, message = {}) {
  const texts = [], extraImages = [], urls = [], postIds = [];
  const pushRef = ref => {
    if (!ref || typeof ref !== 'object') return;
    if (ref.ads_context_data?.ad_title) texts.push(ref.ads_context_data.ad_title);
    if (ref.ads_context_data?.post_id) {
      urls.push(String(ref.ads_context_data.post_id));
      postIds.push(String(ref.ads_context_data.post_id));
    }
    if (ref.ads_context_data?.photo_url) extraImages.push({ type: 'image', payload: { url: ref.ads_context_data.photo_url } });
    if (ref.ref && typeof ref.ref === 'string' && ref.ref.length > 2) texts.push(ref.ref);
  };
  pushRef(event.referral);
  pushRef(message.referral);
  pushRef(event.postback?.referral);

  for (const att of (message.attachments || [])) {
    if (!att || att.type === 'audio' || att.type === 'image') continue;
    const p = att.payload || {};
    if (att.title) texts.push(att.title);
    if (att.url) urls.push(att.url);
    if (p.title) texts.push(p.title);
    if (p.subtitle) texts.push(p.subtitle);
    if (p.description) texts.push(p.description);
    if (p.text) texts.push(p.text);
    if (p.url) urls.push(p.url);
    if (p.image_url) extraImages.push({ type: 'image', payload: { url: p.image_url } });
    for (const el of (Array.isArray(p.elements) ? p.elements : [])) {
      if (el?.title) texts.push(el.title);
      if (el?.subtitle) texts.push(el.subtitle);
      if (el?.default_action?.url) urls.push(el.default_action.url);
      if (el?.image_url) extraImages.push({ type: 'image', payload: { url: el.image_url } });
    }
  }
  return {
    extraText: [...new Set(texts.map(x => String(x || '').trim()).filter(Boolean))].join('\n'),
    extraImages: extraImages.slice(0, 2),
    urls: [...new Set(urls.filter(Boolean))],
    postIds: [...new Set(postIds.filter(Boolean))]
  };
}

// -----------------------------------------------------------------------------
// Initialize Core
// -----------------------------------------------------------------------------
const sharedConfig = {
  ADMIN_SECRET, REQUIRE_ADMIN_SECRET, GITHUB_TOKEN, GITHUB_REPO, GITHUB_BRANCH, CATALOG_FILE,
  CATALOG_SYNC_MODE, CATALOG_REFRESH_INTERVAL_MS, LOCAL_CATALOG_PATH, LOCAL_CATALOG_BACKUP_PATH,
  PAGE_ACCESS_TOKEN, GRAPH_API_VERSION, HELPLINE, WHATSAPP_NUMBER, TEXT_MODEL, VOICE_MODEL,
  TWO_STAGE_AI, STT_PROVIDER, REPLY_DELAY_MS, HISTORY_LIMIT, MEMORY_RETENTION_DAYS,
  SALES_QUESTIONS_ENABLED, SUGGESTIONS_ENABLED, ADMIN_PSIDS, ADMIN_CHAT_PASSCODE, ONE_OFF_PAUSE_MS,
  VEHICLE_FITMENT_DATA, chatControlStats, loginAttempts, followupTimers,
  MAX_PRODUCTS_TO_AI, MAX_FAQS_TO_AI, FOLLOWUP_DELAY_MS, QUICK_FOLLOWUP_DELAY_MS, SECOND_FOLLOWUP_DELAY_MS,
  IMPOTECH_WEBSITE_URL, FOLLOWUP_MESSAGE,
  ADMIN_ECHO_METADATA, AUTO_TAKEOVER_ON_ADMIN_REPLY, HUMAN_REPLY_PAUSE_MS, HUMAN_ECHO_IGNORE_RE
};

core = initBotCore({
  config: sharedConfig,
  getDb: () => db,
  getProducts: () => products,
  getFaqs: () => faqs,
  getCatalogExtras: () => catalogExtras,
  getCatalogMeta: () => catalogMeta,
  saveStorage,
  getPersistChain: () => persistChain,
  ensureCustomer,
  getCustomerMemory,
  addUniqueMemoryItem,
  isFreshTimestamp,
  getHistory,
  getRecentConversationText,
  getTakeoverState,
  setTakeoverState,
  sendFacebookMessage,
  askHandoverConsent,
  isSelfLearningEnabled,
  hasBotSentMid: mid => botSentMids.has(String(mid)),
  recordAdminEcho: (customerId, echoText, mid) => {
    const id = String(customerId || '');
    if (!id || !echoText) return;
    if (mid && db.messages.some(m => m.messageId === mid)) return;
    const now = new Date().toISOString();
    appendHistory(id, 'assistant', echoText);
    addStoredMessage({ id: 'msg_adm_' + crypto.randomUUID(), senderId: id, sender: 'admin', text: echoText, timestamp: now, messageId: mid || null });
    const c = ensureCustomer(id);
    c.lastActive = now;
    c.lastMessageText = echoText.slice(0, 200);
    if (echoText !== '[Admin Media]') core.learnFromAdminReply(id, echoText);
    saveStorage();
  }
});

// -----------------------------------------------------------------------------
// OpenRouter, Vision & AI Response
// -----------------------------------------------------------------------------
const COMPARISON_RE = /তুলনা|compare|কোনটা\s*ভালো|কোনটি\s*ভালো|কোনটা\s*নিব|অন্য\s*(?:কোন|কি|কী)|আর\s*(?:কি|কী)|কী\s*কী\s*(?:পণ্য|আইটেম|লাইট)|কি\s*কি\s*(?:পণ্য|আইটেম|লাইট)|সব\s*(?:পণ্য|আইটেম|লাইট)|পণ্যের\s*তালিকা|product\s*list|all\s*products|options|অপশন|বিকল্প/i;

async function callOpenRouter(messages, model = TEXT_MODEL, options = {}) {
  return aiHelper.callOpenRouterResilient({
    apiKey: OPENROUTER_API_KEY, url: OPENROUTER_URL, model, fallbackModel: FALLBACK_TEXT_MODEL,
    messages, maxTokens: options.maxTokens || MAX_OUTPUT_TOKENS, temperature: options.temperature ?? 0.1,
    timeoutMs: 25000, maxAttachmentBytes: MAX_ATTACHMENT_BYTES,
    reasoning: options.reasoning || null, omitReasoning: Boolean(options.omitReasoning),
    allowTruncated: Boolean(options.allowTruncated), noFallback: Boolean(options.noFallback), trimToSentence
  });
}

function buildLivePricingPromptBlock() {
  const deliv = catalogExtras?.delivery || {};
  const insideFee = Number(deliv.insideGazipur ?? 50);
  const outsideFee = Number(deliv.outsideGazipur ?? 100);
  const lines = products.map(p => {
    const price = p.price ?? 'অজানা';
    const free = core.isFreeDeliveryProduct(p);
    const fit = isProductUniversalFitment(p, faqs);
    const num = Number(price);
    const stockTag = String(p.stockStatus || '').toUpperCase() === 'OUT_OF_STOCK' ? 'স্টক শেষ' : 'ইন স্টক';
    const fitTag = fit.universal ? ('ইউনিভার্সাল (' + (fit.voltageRange || '12V DC') + ')') : 'নন-ইউনিভার্সাল (H4 সকেট প্রয়োজন)';
    const delivNote = free
      ? 'সারাদেশে ফ্রি হোম ডেলিভারি (সর্বমোট ' + price + ' টাকা)'
      : (Number.isFinite(num)
        ? ('গাজীপুরে ' + insideFee + ' টাকা -> মোট ' + (num + insideFee) + ' টাকা; বাইরে ' + outsideFee + ' টাকা -> মোট ' + (num + outsideFee) + ' টাকা')
        : ('গাজীপুরে ' + insideFee + ' টাকা; বাইরে ' + outsideFee + ' টাকা'));
    return '- ' + shortProductName(p) + ' [ID: ' + p.id + '] (' + stockTag + ', ' + fitTag + '): ' + price + ' টাকা | ডেলিভারি: ' + delivNote;
  });
  return [
    'LIVE ক্যাটালগ দাম, ফিটিং টাইপ ও ডেলিভারি নীতিমালা (সর্বদা এখান থেকেই তথ্য দিন):',
    ...lines,
    '- ডেলিভারি চার্জ (ফ্রি ডেলিভারি না থাকলে): গাজীপুরের ভেতরে ' + insideFee + ' টাকা (' + (deliv.timeInside || '১-২ কার্যদিবস') + '), গাজীপুরের বাইরে ' + outsideFee + ' টাকা (' + (deliv.timeOutside || '২-৩ কার্যদিবস') + ')।',
    '- সব পণ্য ক্যাশ অন ডেলিভারি (অগ্রিম লাগে না, হাতে পেয়ে ১২V-এ টেস্ট করে টাকা দেওয়া যায়)।'
  ].join('\n');
}

function buildSystemPrompt(relevantProducts, relevantFaqs, history, memoryContext, topicContext, query = '', topic = null, tone = null) {
  const deliv = catalogExtras?.delivery || {};
  const productContext = relevantProducts.length
    ? relevantProducts.map((p, i) => {
        const fit = isProductUniversalFitment(p, faqs);
        return [
          '[পণ্য ' + (i + 1) + ']', 'ID: ' + (p.id || 'N/A'), 'নাম: ' + (p.name || 'N/A'),
          'মূল্য: ' + (p.price ?? 'ক্যাটালগে নেই') + ' টাকা',
          'ফ্রি ডেলিভারি: ' + (core.isFreeDeliveryProduct(p) ? 'হ্যাঁ (ফ্রি হোম ডেলিভারি)' : 'না (গাজীপুরে ' + Number(deliv.insideGazipur ?? 50) + ' টাকা, বাইরে ' + Number(deliv.outsideGazipur ?? 100) + ' টাকা)'),
          'ফিটিং ধরন: ' + (fit.universal ? ('ইউনিভার্সাল — সব বাইক, গাড়ি, ভ্যান, অটোতে ১২V ডিসি লাইনে ফিট হয় (' + (fit.voltageRange || '12V DC') + ')') : 'নন-ইউনিভার্সাল — নির্দিষ্ট H4/HS1 সকেট, ৩৭-৪৭ মিমি জায়গা ও DC লাইন প্রয়োজন'),
          'স্টক: ' + (p.stockStatus || (p.inStock === true ? 'IN_STOCK' : 'তথ্য নেই')),
          'বিবরণ: ' + (p.shortDescription || p.description || 'N/A'), 'বৈশিষ্ট্য: ' + (Array.isArray(p.features) ? p.features.join(', ') : 'N/A')
        ].join('\n');
      }).join('\n\n')
    : 'LIVE catalog choices দেখে সঠিক পণ্যটি বেছে নিন।';
  const faqContext = relevantFaqs.length
    ? relevantFaqs.map((f, i) => '[FAQ ' + (i + 1) + '] ' + (f.question || f.q || '') + '\n' + String(f.answer || '').replace(/https?:\/\/(?:www\.)?impotech\.shop[^\s]*/gi, 'এই ইনবক্সে ঠিকানা ও মোবাইল নম্বর পাঠিয়ে')).join('\n\n')
    : 'প্রাসঙ্গিক FAQ নেই।';
  const compactHistory = history.slice(-10);
  const historyContext = compactHistory.length ? compactHistory.map(x => (x.role === 'assistant' ? 'বট/প্রতিনিধি' : 'গ্রাহক') + ': ' + x.text).join('\n') : 'পূর্ববর্তী কথোপকথন নেই।';
  const facts = relevantProducts.length ? '\n\nস্পেসিফিকেশন:\n' + relevantProducts.map(p => '[' + p.name + ']\n' + productFacts(p)).join('\n\n') : '';

  const ex = core.selectRelevantLearnedExamples(query, topic, tone, 5);
  const adminSamples = core.getAdminStyleSamples(3);
  const learnedLines = ex.map(e => 'প্রশ্ন: ' + e.question + '\nউত্তর' + (e.source === 'admin_reply' ? ' (অ্যাডমিন স্টাইল)' : '') + ': ' + e.answer);
  const styleLines = adminSamples
    .filter(s => !ex.some(e => e.id === s.id))
    .map(s => 'গ্রাহক: ' + s.question + '\nঅ্যাডমিনের উত্তর: ' + s.answer);
  const learned = learnedLines.length ? '\n\nঅভিজ্ঞতা ও পূর্বের শেখা সঠিক উত্তর (একই পণ্য ও টোন অনুসরণ করুন):\n' + learnedLines.join('\n\n') : '';
  const styleBlock = styleLines.length ? '\n\nঅ্যাডমিনের কথা বলার ধরন (এভাবেই মার্জিত ও আন্তরিকভাবে উত্তর দিন):\n' + styleLines.join('\n\n') : '';

  const extraInstr = aiHelper.getCustomBotInstructions();
  const inboxSalesRules = SALES_AND_QUALITY_RULES.replace(/ওয়েবসাইটে/g, 'ইনবক্সে সম্পূর্ণ ঠিকানা ও মোবাইল নম্বর দিয়ে');

  const toneHint = tone
    ? ('গ্রাহকের ভাষা ও টোন: ' + (tone.script === 'english' ? 'ইংরেজি (উত্তরও সহজ ও ভদ্র ইংরেজিতে দিন)' : tone.script === 'banglish' ? 'বাংলিশ (সহজ বাংলা/বাংলিশে মিলিয়ে উত্তর দিন)' : 'বাংলা')
      + ' | স্টাইল: ' + (tone.register === 'formal_sir' ? 'সম্মানসূচক স্যার/আপনি টোন' : tone.register === 'short_direct' ? 'সংক্ষিপ্ত ও পয়েন্ট-টু-পয়েন্ট ২-৩ লাইন' : tone.register === 'frustrated' ? 'শান্ত ও সহানুভূতিশীল' : 'আন্তরিক ভাই/বন্ধুসুলভ'))
    : '';

  return [
    'আপনি ImpoTech BD ফেসবুক পেজের একজন দক্ষ ও মার্জিত বিক্রয়কর্মী।',
    'হেল্পলাইন: ' + HELPLINE + '; WhatsApp: ' + WHATSAPP_NUMBER + '; ঠিকানা: ভাওয়াল গড়, ভবানীপুর, জয়দেবপুর, গাজীপুর।',
    toneHint,
    buildLivePricingPromptBlock(),
    'কঠোর নিয়ম:',
    '১) সাজেশন অপশন সম্পূর্ণ বন্ধ — কঠোর একক-পণ্য ফোকাস: গ্রাহক যে পণ্য নিয়ে কথা বলছেন শুধু সেই পণ্য নিয়েই উত্তর দিন। হেডলাইটের গ্রাহককে (বাইক বা গাড়ি যাই হোক) কখনোই ফগ লাইট বা এঞ্জেল উইংস সাজেস্ট করবেন না—সিলড LED থাকায় H4 না বসলেও নিজের থেকে অন্য কোনো লাইট সাজেস্ট করবেন না।',
    '২) ক্যাটালগের বাইরের পণ্য ও ছবি সীমা: ক্যাটালগ ও FAQ-এর বাইরের কোনো পণ্য বা তথ্য তৈরি করবেন না। গ্রাহক ক্যাটালগের বাইরের কোনো পণ্যের ছবি বা নাম দিলে অনুমান না করে ভদ্রভাবে জানান যে ওই পণ্যটি বর্তমানে আমাদের শপে বা ক্যাটালগে নেই। কেবল ছবি অস্পষ্ট হলে পরিষ্কার ছবি বা পণ্যের নাম চান। কোনো ওয়েবসাইট লিংক দেবেন না।',
    '৩) দাম ও ডেলিভারি বলার নিয়ম: দাম বলার সময় অবশ্যই উপরের LIVE ক্যাটালগে থাকা price, freeDelivery (হ্যাঁ হলে ফ্রি ডেলিভারি, না হলে ডেলিভারি চার্জ) ও সর্বমোট টাকা উল্লেখ করুন।',
    '৪) ক্যাটালগ অনুযায়ী ইউনিভার্সাল vs নন-ইউনিভার্সাল ফিটিং নির্দেশনা:',
    '- H4 LED মিনি প্রজেক্টর হেডলাইট (নন-ইউনিভার্সাল): গাড়ি/বাইকে H4 বা HS1 ৩-পিন সকেট, হাউজিংয়ে ৩৭-৪৭ মিমি জায়গা ও DC লাইন প্রয়োজন; সঠিক মডেল নাম্বার ও সাল জেনে ফিটমেন্ট যাচাই করুন।',
    '- ফগ লাইট ও এঞ্জেল উইংস (ইউনিভার্সাল): ক্যাটালগ অনুযায়ী সব বাইক, স্কুটার, ভ্যান, অটো, সিএনজি, কার ও পিকআপে ১২V/২৪V DC-তে ফিট হয়; বক্সের ব্র্যাকেট/নাট-বোল্ট/টেপ ও আলাদা সুইচ ব্যবহারের স্মার্ট কাস্টমাইজেশন বুঝিয়ে বলুন। বাইকের মডেল নাম্বার চাইবেন না।',
    '- দাম কমানোর অনুরোধ: দাম পূর্ব নির্ধারিত (Fixed), সরাসরি চায়না থেকে ইমপোর্ট করি (লোকাল সোর্স নয়), অন্যরা প্রায় দ্বিগুণ দামে বিক্রি করে।',
    '৫) ভাষা ও দৈর্ঘ্য: গ্রাহকের টোন অনুযায়ী সর্বোচ্চ ৪-৫ ছোট লাইনে মার্জিতভাবে উত্তর দিন। অযথা ' + HANDOVER_MARKER + ' লিখবেন না।',
    '',
    'বর্তমান আলোচ্য বিষয়:\n' + topicContext,
    'গ্রাহক মেমোরি:\n' + memoryContext,
    'প্রাসঙ্গিক পণ্য:\n' + productContext,
    'FAQ:\n' + faqContext,
    'কথোপকথন:\n' + historyContext + facts,
    inboxSalesRules + learned + styleBlock + (extraInstr ? ('\n\nঅতিরিক্ত নির্দেশনা:\n' + extraInstr) : '')
  ].filter(Boolean).join('\n');
}

function buildVerifiedVisionPriceReply(product, baseReply = '', customerText = '') {
  if (!product) return baseReply;
  const livePriceBlock = getPriceReply(product);
  if (!livePriceBlock) return baseReply;
  const cleanBase = String(baseReply || '').trim();
  const askedPrice = isPriceQuestion(customerText) || !cleanBase || /দাম|মূল্য|price|cost/i.test(customerText);
  const priceEn = bnToEnDigits(String(product.price || '')).trim();
  const replyNums = bnToEnDigits(cleanBase).replace(/,/g, '');
  const hasExactPrice = Boolean(priceEn && replyNums.includes(priceEn));
  const freeNow = core.isFreeDeliveryProduct(product);
  const mentionsFree = /(?:ফ্রি|ফ্রী)\s*(?:হোম\s*)?ডেলিভারি|free\s*(?:home\s*)?delivery/i.test(cleanBase);
  const deliveryMismatch = (mentionsFree && !freeNow) || (!mentionsFree && freeNow && /ডেলিভারি|delivery/i.test(cleanBase));

  if (!askedPrice && hasExactPrice && !deliveryMismatch) return cleanBase;
  const firstSentence = cleanBase.split('\n').find(l => l.trim() && !/টাকা|ডেলিভারি|সর্বমোট|price|delivery/i.test(l)) || '';
  if (firstSentence && firstSentence.length <= 140 && !hasExactPrice) {
    return firstSentence + '\n' + livePriceBlock;
  }
  return livePriceBlock;
}

async function generateAIResponse(customerText, attachments = [], senderId, incomingMessageId = null, tone = null) {
  const query = customerText || 'গ্রাহক একটি ছবি/ফাইল পাঠিয়েছেন। ছবিটি দেখে ক্যাটালগের কোনো পণ্যের সাথে নিশ্চিতভাবে মিললে পণ্য শনাক্ত করে লাইভ দাম ও ডেলিভারি তথ্য জানান।';
  let imageAttachments = attachments.filter(x => x.type === 'image' && x.payload?.url && !aiHelper.isStickerAttachment(x)).slice(0, 4);
  const custMem = ensureCustomer(senderId);
  if (!imageAttachments.length && !core.findActiveProduct(senderId) && custMem.lastImageUrl && custMem.lastImageProductId !== 'NONE' && !custMem.lastImageProductId && custMem.lastImageReceivedAt && (Date.now() - Number(custMem.lastImageReceivedAt) < 15 * 60 * 1000) && aiHelper.isShortVisualReference(query)) {
    imageAttachments = [{ type: 'image', payload: { url: custMem.lastImageUrl } }];
  }
  const hasIncomingImages = imageAttachments.length > 0;
  const imageParts = hasIncomingImages ? await aiHelper.fetchImagePartsForVision(imageAttachments, MAX_ATTACHMENT_BYTES) : [];
  const hasImages = imageParts.some(part => part.type === 'image_url');

  let history = getHistory(senderId).slice(-12);
  if (history.length && history[history.length - 1].role === 'user' && history[history.length - 1].text === query) history.pop();
  while (hasIncomingImages && history.length && history[history.length - 1].role === 'user' && /^\[(?:ছবি পাঠানো হয়েছে|Media File)/i.test(history[history.length - 1].text)) history.pop();

  const topic = hasImages ? { product: null, categoryProducts: [], category: null, explicit: true } : core.resolveConversationTopic(query, senderId);
  const isComparing = COMPARISON_RE.test(query);
  let memory = buildCustomerMemoryContext(senderId);
  if (hasImages) memory = memory.replace(/^বর্তমান আলোচনার পণ্য:.*(?:\n|$)/gm, '').replace(/^বর্তমান আলোচনার ক্যাটাগরি:.*(?:\n|$)/gm, '').trim();
  const context = getRecentConversationText(senderId, query);

  const relevantProducts = hasImages ? [] : (topic.product && !isComparing ? [topic.product] : topic.categoryProducts.length ? topic.categoryProducts.slice(0, 12) : core.findRelevantProducts(query));
  if (!hasImages && !relevantProducts.length && !topic.product) relevantProducts.push(...core.findRelevantProducts(context));
  let relevantFaqs = core.findRelevantFaqs(query, topic);
  if (!relevantFaqs.length && !hasImages) relevantFaqs = core.findRelevantFaqs(context, topic);

  const promptHistory = hasImages ? history.filter(item => item.role !== 'assistant' || !products.some(p => { const n = normalizeText(p.name || ''); return n.length >= 5 && normalizeText(item.text).includes(n); })) : history;
  const topicContext = hasImages
    ? 'সর্বশেষ মেসেজে নতুন ছবি এসেছে। শুধুমাত্র ছবিটি দেখেই LIVE catalog থেকে পণ্য শনাক্ত করুন (না মিললে productId: null দিন এবং imageMatchStatus: "NOT_IN_CATALOG" বা "UNCLEAR" দিন)।'
    : topic.product ? ('বর্তমান আলোচ্য পণ্য (লকড): ' + topic.product.name + ' (ID: ' + topic.product.id + ') — শুধু এই পণ্য নিয়েই কথা বলুন।')
    : topic.category ? ('বর্তমান আলোচ্য ক্যাটাগরি: ' + getCategoryLabel(topic.category)) : 'নির্দিষ্ট কোনো পণ্য এখনো শনাক্ত হয়নি।';

  const lockedProd = (!hasImages && !isComparing) ? topic.product : null;
  const lockedCat = (!hasImages && !isComparing) ? topic.category : null;
  const catalogChoicesText = JSON.stringify(aiHelper.buildCatalogChoicesForAI(products, lockedProd, lockedCat, {
    delivery: catalogExtras?.delivery || {},
    isFreeDelivery: core.isFreeDeliveryProduct,
    isUniversal: p => isProductUniversalFitment(p, faqs)
  }));

  const systemBase = buildSystemPrompt(relevantProducts, relevantFaqs, promptHistory, memory, topicContext, query, topic, tone);
  const outputContract = '\n\nআউটপুট শুধু একটি বৈধ JSON object দিন (Markdown নয়): {"reply": "...", "productId": "<ID বা null>", "imageDescription": "...", "imageMatchStatus": "MATCHED | NOT_IN_CATALOG | UNCLEAR", "confidence": 0.9}\nLIVE catalog choices: ' + catalogChoicesText;
  const prior = promptHistory.slice(-8).map(x => ({ role: x.role === 'assistant' ? 'assistant' : 'user', content: x.text }));
  const visionGuide = [
    'বর্তমান গ্রাহক বার্তা: ' + query,
    'ছবি বিশ্লেষণের কঠোর নির্দেশনা:',
    '১) ছবিতে Facebook বিজ্ঞাপন বা স্ক্রিনশট থাকলে তার ভেতরের আসল পণ্যের ছবি ও লেখা ভালোভাবে দেখুন।',
    '২) ক্যাটালগ পার্থক্য: H4 LED মিনি প্রজেক্টর = ১টি H4 ৩-পিন সকেটওয়ালা বাল্ব (সামনে গোল প্রজেক্টর লেন্স, পেছনে ফ্যান); ৫ লেন্স ফগ লাইট = ৫টি গোল লেন্সের বার; ১২ লেন্স ফগ লাইট = ১২টি লেন্সের বড় বার; এঞ্জেল উইংস = ১ জোড়া ছোট ডানার মতো সাইড লাইট।',
    '৩) শুধুমাত্র ছবির পণ্যটি LIVE catalog choices-এর কোনো পণ্যের সাথে স্পষ্টভাবে মিললে (confidence >= 0.7) imageMatchStatus: "MATCHED" ও সঠিক productId দিন এবং ওই পণ্যের LIVE price ও freeDelivery অনুযায়ী দাম বলুন।',
    '৪) যদি ছবিতে এমন কোনো প্রোডাক্ট স্পষ্টভাবে দেখা যায় যা আমাদের ক্যাটালগে নেই (যেমন হর্ন, হেলমেট, ইন্ডিকেটর, H7 বাল্ব, ব্রেক লাইট, অন্য ব্র্যান্ডের আইটেম ইত্যাদি), তবে productId: null, imageMatchStatus: "NOT_IN_CATALOG", confidence: 0 দিন এবং ভদ্রভাবে জানান যে ছবিতে থাকা পণ্যটি ([কী পণ্য তা উল্লেখ করে]) বর্তমানে আমাদের শপে বা ক্যাটালগে নেই। অন্য কোনো পণ্য সাজেস্ট করবেন না।',
    '৫) যদি ছবিটি খুব ঝাপসা, অন্ধকার বা অস্পষ্ট হয় (চেনা যাচ্ছে না), তবে productId: null, imageMatchStatus: "UNCLEAR", confidence: 0 দিন এবং ভদ্রভাবে প্রোডাক্টের পরিষ্কার একটি ছবি বা নাম চান।'
  ].join('\n');
  const userContent = hasImages ? [{ type: 'text', text: visionGuide }, ...imageParts] : query;

  const raw = await callOpenRouter(
    [{ role: 'system', content: systemBase + outputContract }, ...prior, { role: 'user', content: userContent }],
    hasImages ? VISION_MODEL : TEXT_MODEL,
    { maxTokens: MAX_OUTPUT_TOKENS, temperature: 0.1 }
  );
  let parsed = extractStructuredObject(raw) || salvageStructuredFields(raw);
  let replyValue = parsed?.reply;
  if (typeof replyValue === 'string') { const nested = extractStructuredObject(replyValue); if (nested && typeof nested.reply === 'string') replyValue = nested.reply; }
  let reply = stripMessengerMarkdown(String(replyValue || raw).trim());
  if (/^\s*\{\s*["'](?:reply|productId|imageDescription|imageMatchStatus)["']\s*:/i.test(reply)) {
    const rec = salvageStructuredFields(reply);
    reply = rec?.reply ? stripMessengerMarkdown(String(rec.reply).trim()) : '';
  }

  const imageDescription = String(parsed?.imageDescription || '').trim().slice(0, 500);
  const imageMatchStatus = String(parsed?.imageMatchStatus || '').toUpperCase().trim();
  const rawPid = parsed?.productId;
  const explicitNullProduct = parsed && (rawPid === null || rawPid === '' || String(rawPid).toLowerCase() === 'null');
  const parsedConfidence = parsed?.confidence !== undefined && parsed?.confidence !== null ? Number(parsed.confidence) : null;
  const lowConfidence = Number.isFinite(parsedConfidence) && parsedConfidence < 0.7;
  const selectedId = explicitNullProduct ? '' : String(rawPid || '');
  let selectedProduct = selectedId ? products.find(p => String(p.id) === selectedId) : null;
  const previousActive = core.findActiveProduct(senderId);

  if (hasImages && (explicitNullProduct || lowConfidence || imageMatchStatus === 'NOT_IN_CATALOG' || imageMatchStatus === 'UNCLEAR')) {
    selectedProduct = null;
  } else if (hasImages && !selectedProduct && !parsed) {
    const mentioned = core.findExactProduct(reply, false);
    if (mentioned && (!previousActive || String(mentioned.id) !== String(previousActive.id))) selectedProduct = mentioned;
    if (!selectedProduct) {
      const visionHint = (imageDescription + ' ' + reply).trim();
      const visionMatches = core.findRelevantProducts(visionHint);
      if (visionMatches.length === 1) selectedProduct = visionMatches[0];
    }
  }

  if (selectedProduct) {
    if (hasImages || !previousActive) core.rememberActiveProduct(senderId, selectedProduct);
    if (hasImages) reply = buildVerifiedVisionPriceReply(selectedProduct, reply, customerText);
  } else if (!hasImages) {
    const exact = core.findExactProduct(query);
    if (exact) core.rememberActiveProduct(senderId, exact);
  } else {
    core.clearActiveProduct(senderId);
    const c = ensureCustomer(senderId); delete c.activeCategory; delete c.activeCategoryUpdatedAt; saveStorage();
    const mentionsCatalogName = products.some(p => { const n = normalizeText(p.name || ''); return n.length >= 5 && normalizeText(reply).includes(n); });
    if (imageMatchStatus === 'NOT_IN_CATALOG') {
      if (!reply || mentionsCatalogName) {
        reply = buildOutOfCatalogTextReply(imageDescription || '', tone);
      }
    } else if (!reply || mentionsCatalogName) {
      reply = 'দুঃখিত ভাই, আপনার পাঠানো ছবিটি স্পষ্ট বোঝা যাচ্ছে না বা আমাদের ক্যাটালগের কোনো পণ্যের সাথে মিলছে না। অনুগ্রহ করে পণ্যের নাম লিখুন অথবা প্রোডাক্টের পরিষ্কার একটি ছবি পাঠান 😊';
    }
  }

  if (hasImages) {
    const customer = ensureCustomer(senderId);
    customer.lastImageDescription = imageDescription || (selectedProduct ? ('ক্যাটালগে ' + selectedProduct.name + ' পাওয়া গেছে') : 'ছবি বিশ্লেষণ করা হয়েছে (ক্যাটালগের সাথে মেলেনি)');
    customer.lastImageProductId = selectedProduct ? String(selectedProduct.id) : 'NONE';
    customer.lastImageUpdatedAt = new Date().toISOString();
    const mem = getCustomerMemory(senderId);
    addUniqueMemoryItem(mem.facts, 'সর্বশেষ ছবির বর্ণনা: ' + customer.lastImageDescription, 15);
    if (selectedProduct) addUniqueMemoryItem(mem.facts, 'সর্বশেষ ছবিতে শনাক্ত পণ্য: ' + selectedProduct.name + ' (ID: ' + selectedProduct.id + ')', 15);
    mem.updatedAt = new Date().toISOString(); customer.lastMemoryUpdatedAt = mem.updatedAt;
    saveStorage();
  }
  if (!reply && selectedProduct) {
    reply = getPriceReply(selectedProduct) || ('এটি আমাদের ' + selectedProduct.name + '।');
  }
  return limitToFiveLines(reply);
}

function guardSingleProductReply(reply, customerText, senderId) {
  try {
    const keep = core.getCurrentTopic(senderId).product;
    const keepCat = keep ? getProductCategoryKey(keep) : core.getCurrentTopic(senderId).category;
    if (!keep && !keepCat) return reply;
    if (!reply || COMPARISON_RE.test(String(customerText || ''))) return reply;
    const idsOf = p => [p.name, p.id, p.sku, p.model, ...(Array.isArray(p.aliases) ? p.aliases : [])].filter(Boolean).map(normalizeText).filter(x => x.length >= 4);
    const keepIds = keep ? idsOf(keep) : [];
    const others = keep ? products.filter(p => String(p.id) !== String(keep.id)).map(idsOf) : [];

    const kept = String(reply).split('\n').filter(line => {
      const n = ' ' + normalizeText(line) + ' ';
      if (keep && others.some(ids => ids.some(x => n.includes(' ' + x + ' '))) && !keepIds.some(x => n.includes(' ' + x + ' '))) return false;
      if (keepCat === 'headlight' && /(?:ফগ\s*লাইট|৫\s*লেন্স|১২\s*লেন্স|fog\s*light|5\s*lens|12\s*lens|এঞ্জেল\s*উইংস|angel\s*wings|ডানা\s*লাইট)/i.test(line)) return false;
      if (keepCat === 'angelwings' && /(?:ফগ\s*লাইট|৫\s*লেন্স|১২\s*লেন্স|হেডলাইট|h4)/i.test(line)) return false;
      if (keepCat === 'foglight' && /(?:এঞ্জেল\s*উইংস|angel\s*wings|ডানা\s*লাইট|হ্যাড\s*লাইট|হেডলাইট|h4)/i.test(line)) return false;
      return true;
    });
    const cleaned = kept.join('\n').trim();
    if (cleaned.length >= 15) return cleaned;
    if (keep) {
      const fallback = getPriceReply(keep);
      if (keepCat === 'headlight') return fallback + '\n' + buildHeadlightBenefitsSnippet(keep);
      return fallback || reply;
    }
    return reply;
  } catch (_) { return reply; }
}
function isCriticalHandoverQuestion(text = '') {
  return /প্রতারণা|fraud|scam|আইনগত ব্যবস্থা|legal action|মামলা|মারাত্মক দুর্ঘটনা|serious injury|আগুন লেগেছে|fire hazard|ব্যাটারি বিস্ফোরণ|battery exploded|চার্জে আগুন|payment deducted twice|দুইবার টাকা কাটা|ভুল পেমেন্ট|টাকা কেটে নিয়েছে/i.test(String(text || '').normalize('NFKC'));
}

function inferCategoryFromBotText(botText = '') {
  const t = normalizeText(botText);
  if (!t) return null;
  if (/এঞ্জেল\s*উইংস|ঈগল\s*লাইট|ডানা\s*লাইট|angel\s*wings|সাদা,\s*লাল\s*ও\s*নীল/.test(t)) return 'angelwings';
  if (/হেডলাইট|হেড\s*লাইট|\bh4\b|এইচ\s*৪|ফিটমেন্ট\s*চেক|মডেল\s*নাম্বার/.test(t)) return 'headlight';
  if (/ফগ\s*লাইট|৫\s*লেন্স|১২\s*লেন্স|5\s*lens|12\s*lens/.test(t)) return 'foglight';
  return null;
}

function buildDynamicFoglightOptionsReply(vehicleCategory = null, activeFogProduct = null) {
  const deliv = catalogExtras?.delivery || {};
  const inside = Number(deliv.insideGazipur ?? 50);
  const outside = Number(deliv.outsideGazipur ?? 100);
  const fogProds = products.filter(p => getProductCategoryKey(p) === 'foglight' && String(p.stockStatus || '').toUpperCase() !== 'OUT_OF_STOCK');
  if (!fogProds.length) return 'দুঃখিত ভাই, বর্তমানে ফগ লাইট স্টকে নেই।';

  const formatLine = p => {
    const num = Number(p.price);
    const free = core.isFreeDeliveryProduct(p);
    const delivTxt = free
      ? 'সারাদেশে ফ্রি হোম ডেলিভারি ✅'
      : (Number.isFinite(num) ? ('গাজীপুরে ' + inside + ' টাকা -> মোট ' + (num + inside) + ' টাকা, বাইরে ' + outside + ' টাকা -> মোট ' + (num + outside) + ' টাকা') : '');
    return shortProductName(p) + ' — ' + p.price + ' টাকা' + (delivTxt ? ' (' + delivTxt + ')' : '');
  };

  if (activeFogProduct) {
    return buildSmartUniversalCustomizationReply(activeFogProduct, '', {}, {
      faqs, delivery: deliv, isFreeDelivery: core.isFreeDeliveryProduct
    });
  }

  const mountTip = 'বক্সের সাথেই মাউন্টিং ব্র্যাকেট ও নাট-বোল্ট থাকে, তাই মূল তার না কেটে আলাদা সুইচ বা হারনেস দিয়ে সহজেই কাস্টমাইজ করে সেট করা যায়।';
  if (vehicleCategory === 'bike_small') {
    const target = fogProds.find(p => /5|৫/.test(String(p.name || ''))) || fogProds[0];
    return 'জ্বি ভাই, সব বাইক, স্কুটার, ই-বাইক, ভ্যান বা অটোতে (১২V–৮০V DC) ইউনিভার্সাল ফিট হয়। বাইক বা ছোট গাড়ির জন্য আমাদের ' + formatLine(target) + ' বেশ উপযোগী।\n' + mountTip;
  }
  if (vehicleCategory === 'car_big') {
    const target = fogProds.find(p => /12|১২/.test(String(p.name || ''))) || fogProds[fogProds.length - 1];
    return 'জ্বি ভাই, সব ১২V/২৪V গাড়িতে (১২V–৮০V DC) ইউনিভার্সাল ফিট হয়। কার, পিকআপ, ট্রাক বা বড় গাড়ির জন্য আমাদের ' + formatLine(target) + ' উপযোগী।\n' + mountTip;
  }
  const lines = fogProds.map((p, i) => (i + 1) + ') ' + formatLine(p));
  return 'আমাদের ফগ লাইটগুলো সম্পূর্ণ ইউনিভার্সাল (১২V–৮০V DC)—সব বাইক, ভ্যান, অটো, সিএনজি, কার ও পিকআপে ফিট হয়:\n' + lines.join('\n') + '\n' + mountTip + '\nআপনি এটি কোন বাহনের জন্য নিচ্ছেন (বাইক/ছোট গাড়ি নাকি কার/পিকআপ) জানালে সঠিক লেন্সের বিস্তারিত জানিয়ে দেব 😊';
}

// -----------------------------------------------------------------------------
// Main Customer Message Pipeline
// -----------------------------------------------------------------------------
async function processCustomerMessage(senderId, text, attachments = [], messageId = null, extraCtx = {}) {
  const id = String(senderId), customerText = String(text || '').normalize('NFKC').trim();
  if (getTakeoverState(id)) return;
  try {
    let adPostCaption = '';
    if (Array.isArray(extraCtx.postIds) && extraCtx.postIds.length && !extraCtx.extraText) {
      adPostCaption = await fetchPostCaption(extraCtx.postIds[0]);
    }
    const combinedContextSeed = [customerText, extraCtx.extraText || '', adPostCaption].filter(Boolean).join('\n');
    const incomingUrls = [...extractUrls(combinedContextSeed), ...(extraCtx.urls || [])];
    const linkedProducts = [...new Map(incomingUrls.map(url => core.catalogProductForUrl(url)).filter(Boolean).map(p => [String(p.id), p])).values()];
    if (linkedProducts.length === 1) core.rememberActiveProduct(id, linkedProducts[0]);
    else if (extraCtx.extraText || adPostCaption) core.resolveConversationTopic([extraCtx.extraText, adPostCaption].filter(Boolean).join('\n'), id);
    core.resolveConversationTopic(customerText, id);

    const customerRecord = ensureCustomer(id);
    const tone = detectCustomerTone(customerText);
    if (customerText) { customerRecord.toneProfile = tone; saveStorage(); }

    if (db.pendingHandover[id] && !db.pendingHandover[id].orderDraft) {
      if (isYes(customerText)) { await transferToHuman(id, db.pendingHandover[id].reason); return; }
      if (isNo(customerText)) { delete db.pendingHandover[id]; saveStorage(); await sendFacebookMessage(id, 'ঠিক আছে, আপাতত AI সহায়তা চালু থাকছে। কীভাবে সাহায্য করতে পারি? 😊'); return; }
      delete db.pendingHandover[id]; saveStorage();
    }

    const orderDraft = core.getOrderDraft(id);
    if (orderDraft && isNo(customerText)) {
      delete db.orderDrafts[id]; delete db.pendingHandover[id];
      customerRecord.endedConversation = true;
      cancelQuickFollowup(id); saveStorage();
      await sendFacebookMessage(id, 'ঠিক আছে, কোনো সমস্যা নেই। অন্য কোনো তথ্য জানার থাকলে বা পরবর্তীতে অর্ডার করতে চাইলে জানাবেন, সাহায্য করতে প্রস্তুত! 😊', { skipQuickFollowup: true });
      return;
    }
    if (isCriticalHandoverQuestion(customerText)) { await askHandoverConsent(id, 'Critical customer issue'); return; }

    const realIncomingImages = attachments.filter(x => x.type === 'image' && x.payload?.url && !aiHelper.isStickerAttachment(x));
    const hasIncomingImage = realIncomingImages.length > 0;
    if (!customerText && attachments.length > 0 && attachments.every(aiHelper.isStickerAttachment)) {
      await sendFacebookMessage(id, 'ধন্যবাদ! 😊 আমাদের কোন লাইটটি সম্পর্কে জানতে চান? নাম বলুন অথবা ছবি পাঠান!');
      return;
    }

    const lastBotText = [...getHistory(id)].reverse().find(h => h.role === 'assistant')?.text || '';
    const acceptingSoftOrderPrompt = isYes(customerText) && /(?:অর্ডার\s*করতে\s*চাচ্ছেন|অর্ডার\s*করতে\s*চান|অর্ডার\s*করবেন|নিতে\s*চাচ্ছেন|নিতে\s*চান)/i.test(lastBotText);

    const inDraft = Boolean(orderDraft);
    const orderIntent = isExplicitOrderIntent(customerText) || isHowToOrderQuestion(customerText) || acceptingSoftOrderPrompt;
    const draftWantsAddressLine = Boolean(orderDraft && orderDraft.stage === 'awaiting_details' && orderDraft.phone && !orderDraft.address
      && !looksLikeQuestion(customerText) && stripPhones(customerText).length >= 8 && !isNo(customerText));
    const enteringOrderDetails = inDraft && (Boolean(extractPhone(customerText) || extractAddress(customerText)) || draftWantsAddressLine);
    const pickingDraftProduct = Boolean(orderDraft && orderDraft.stage === 'choose_product' && core.findActiveProduct(id));

    if (customerRecord.lastAiTurn && Date.now() - Number(customerRecord.lastAiTurn.at || 0) < 30 * 60 * 1000) {
      const prevTurn = customerRecord.lastAiTurn;
      const isNegativeSignal = /(?:ভুল|এটা না|ওটা না|বলছি না|বুঝিনি|বুঝতে পারিনি|আরেকটা বলছি|একই উত্তর|wrong|not this)/i.test(customerText);
      if (isNegativeSignal) {
        if (prevTurn.learnedId) core.recordLearnedOutcome(prevTurn.learnedId, false);
        delete customerRecord.lastAiTurn;
        saveStorage();
      } else if (orderIntent || enteringOrderDetails || isYes(customerText) || aiHelper.isPureThanksOrAck(customerText) || isBillingQuestion(customerText) || isPriceQuestion(customerText) || findVehicleCompatibility(customerText) || extractAngelWingsColor(customerText)) {
        core.learnFromInteraction({
          senderId: id,
          question: prevTurn.question,
          answer: prevTurn.answer,
          source: 'self_learned_ai',
          product: prevTurn.productId ? products.find(p => String(p.id) === String(prevTurn.productId)) : null,
          category: prevTurn.category,
          tone: prevTurn.tone
        });
        delete customerRecord.lastAiTurn;
        saveStorage();
      }
    }

    // Out-of-catalog text inquiry check (horn, helmet, H7, indicator, etc.)
    if (!hasIncomingImage && !orderIntent && !enteringOrderDetails) {
      const outReq = detectOutOfCatalogProductRequest(customerText, products, faqs);
      if (outReq) {
        await sendFacebookMessage(id, buildOutOfCatalogTextReply(outReq.requestedItem, tone));
        return;
      }
    }

    if (orderIntent || enteringOrderDetails || pickingDraftProduct) {
      if (hasIncomingImage) {
        try { await generateAIResponse(customerText, attachments, id, messageId, tone); } catch (_) {}
        if (customerRecord.lastImageProductId === 'NONE') {
          await sendFacebookMessage(id, 'দুঃখিত ভাই, আপনার পাঠানো ছবিটি আমাদের ক্যাটালগের কোনো পণ্যের সাথে মিলছে না। আমাদের ক্যাটালগে থাকা কোন পণ্যটি অর্ডার করতে চান তার নাম লিখুন বা পরিষ্কার ছবি পাঠান 😊');
          return;
        }
      }
      const orderTarget = core.resolveConversationTopic(customerText, id).product;
      if (orderTarget && String(orderTarget.stockStatus || '').toUpperCase() === 'OUT_OF_STOCK') {
        delete db.orderDrafts[id]; saveStorage();
        await sendFacebookMessage(id, aiHelper.buildProductStockReply(orderTarget, products, {
          delivery: catalogExtras?.delivery || {}, isFreeDelivery: core.isFreeDeliveryProduct, allowSuggestions: isSuggestionsEnabled()
        }));
        return;
      }
      await core.handleOrderFlow(id, customerText, messageId);
      return;
    }

    let topicNow = core.getCurrentTopic(id);
    let activeCat = topicNow.product ? getProductCategoryKey(topicNow.product) : topicNow.category;
    if (!activeCat && !hasIncomingImage) {
      const inferred = inferCategoryFromBotText(lastBotText);
      if (inferred) {
        activeCat = inferred;
        core.setActiveCategory(id, inferred);
        if (inferred === 'headlight') {
          const h4 = products.find(p => getProductCategoryKey(p) === 'headlight');
          if (h4) { core.rememberActiveProduct(id, h4); topicNow = core.getCurrentTopic(id); }
        } else if (inferred === 'angelwings') {
          const aw = products.find(p => getProductCategoryKey(p) === 'angelwings');
          if (aw) { core.rememberActiveProduct(id, aw); topicNow = core.getCurrentTopic(id); }
        }
      }
    }

    let justPickedColor = null;
    if (!hasIncomingImage && (getProductCategoryKey(topicNow.product) === 'angelwings' || activeCat === 'angelwings')) {
      justPickedColor = extractAngelWingsColor(customerText);
      if (justPickedColor) {
        customerRecord.preferredColor = justPickedColor;
        const awProd = products.find(p => getProductCategoryKey(p) === 'angelwings') || topicNow.product;
        if (awProd) core.rememberActiveProduct(id, awProd);
        saveStorage();
      }
    }

    const nudgeOpts = (prod = null, cat = null) => {
      const lockedP = prod || core.findActiveProduct(id);
      return {
        customerText,
        activeProduct: lockedP,
        activeCategory: lockedP ? getProductCategoryKey(lockedP) : (cat || core.getCurrentTopic(id).category || activeCat),
        hasOrderDraft: Boolean(core.getOrderDraft(id)),
        customerState: customerRecord,
        allowSuggestions: isSuggestionsEnabled()
      };
    };

    if (!hasIncomingImage && aiHelper.isPureGreeting(customerText, {
      hasProductOrCategory: Boolean(core.findExactProduct(customerText) || getExplicitProductCategoryIntent(customerText)),
      isPrice: isPriceQuestion(customerText), isStock: aiHelper.isStockQuestion(customerText),
      isBilling: isBillingQuestion(customerText), isOrder: orderIntent
    })) {
      if (customerRecord.lastGreetedAt && Date.now() - Number(customerRecord.lastGreetedAt) < 20000) return;
      customerRecord.lastGreetedAt = Date.now(); saveStorage();
      await sendFacebookMessage(id, aiHelper.buildGreetingReply(customerText, products, { allowSuggestions: isSuggestionsEnabled() }));
      return;
    }

    if (!hasIncomingImage && isShopLocationQuestion(customerText)) {
      await sendFacebookMessage(id, buildShopLocationReply(tone, topicNow.product, activeCat, {
        products, delivery: catalogExtras?.delivery || {}, isFreeDelivery: core.isFreeDeliveryProduct
      }));
      return;
    }

    if (!hasIncomingImage && aiHelper.isStockQuestion(customerText) && !isBillingQuestion(customerText) && !isPriceQuestion(customerText)) {
      const topicStock = core.resolveConversationTopic(customerText, id);
      if (topicStock.product) {
        await sendFacebookMessage(id, aiHelper.buildProductStockReply(topicStock.product, products, {
          delivery: catalogExtras?.delivery || {}, isFreeDelivery: core.isFreeDeliveryProduct, allowSuggestions: isSuggestionsEnabled()
        }));
        return;
      }
      if (!topicStock.category) { await sendFacebookMessage(id, aiHelper.buildCatalogStockOverviewReply(products)); return; }
    }

    if (!hasIncomingImage && core.getMediaTypes(customerText).length) {
      const reply = core.getProductMediaReply(customerText, id);
      if (reply) {
        const mediaProd = core.resolveConversationTopic(customerText, id).product;
        await sendFacebookMessage(id, aiHelper.appendSalesNudge(limitToFiveLines(reply, 8), nudgeOpts(mediaProd)));
        core.markServed(id, mediaProd, core.getMediaTypes(customerText));
        return;
      }
    }
    if (!hasIncomingImage && core.isLightQualityQuestion(customerText) && !core.alreadyServedMedia(id)) {
      const imageFirst = /দেখতে\s*কেমন|কেমন\s*দেখ/.test(normalizeText(customerText));
      const reply = core.getProductMediaReply(customerText, id, { implicitTypes: imageFirst ? ['images', 'videos'] : ['videos', 'images'] });
      if (reply) {
        const mediaProd = core.resolveConversationTopic(customerText, id).product;
        await sendFacebookMessage(id, aiHelper.appendSalesNudge(limitToFiveLines(reply, 8), nudgeOpts(mediaProd)));
        core.markServed(id, mediaProd, ['videos', 'images']);
        return;
      }
    }

    const asksNonFitmentFeatureOrBenefit = /(?:সুবিধা|বৈশিষ্ট্য|ফিচার|বিবরণ|স্পেসিফিকেশন|ভালো|কেন|কাজ|আলো|ওয়ারেন্টি|গ্যারান্টি|ডেলিভারি|দাম|কত|ওয়াট|লুমেন|benefit|advantage|feature|spec|detail|why|good|bright|light|warranty|delivery|price)/i.test(customerText);
    const hasDirectVehicleMention = Boolean(findIncompatibleHeadlightBike(customerText) || findVehicleCompatibility(customerText) || findVehicleFamilyHint(customerText));
    const awaitingModel = Boolean(customerRecord.pendingVehicleAsk) || activeCat === 'headlight' || /(?:মডেল|ফিটমেন্ট\s*চেক)/i.test(lastBotText);

    if (!hasIncomingImage && activeCat !== 'foglight' && activeCat !== 'angelwings' && (!asksNonFitmentFeatureOrBenefit || hasDirectVehicleMention) && !isPriceQuestion(customerText) && !isBillingQuestion(customerText) && !/(?:ডেলিভারি|ডিলিভারি|delivery|ওয়ারেন্টি|warranty)/i.test(customerText)) {
      const pendingAns = core.resolvePendingVehicleAnswer(id, customerText);
      if (pendingAns) {
        if (pendingAns.incompatibleBike) {
          await sendFacebookMessage(id, buildIncompatibleHeadlightReply(pendingAns.incompatibleBike, { allowSuggestions: isSuggestionsEnabled(), products }));
          return;
        }
        if (pendingAns.faq) {
          await sendFacebookMessage(id, core.formatFitmentFaqReply(id, pendingAns.faq));
          return;
        }
        if (pendingAns.row) {
          const h4 = products.find(p => getProductCategoryKey(p) === 'headlight');
          if (h4) core.rememberActiveProduct(id, h4);
          await sendFacebookMessage(id, buildVehicleFitmentReply(pendingAns.row) + '\n' + core.buildHeadlightConfirmTail());
          return;
        }
      }

      if (awaitingModel) {
        const incomp = findIncompatibleHeadlightBike(customerText);
        if (incomp) {
          delete customerRecord.pendingVehicleAsk;
          await sendFacebookMessage(id, buildIncompatibleHeadlightReply(incomp, { allowSuggestions: isSuggestionsEnabled(), products }));
          return;
        }
        const directRow = findVehicleCompatibility(customerText);
        if (directRow) {
          delete customerRecord.pendingVehicleAsk;
          core.rememberVehicleModel(id, customerText);
          const h4 = products.find(p => getProductCategoryKey(p) === 'headlight');
          if (h4) core.rememberActiveProduct(id, h4);
          await sendFacebookMessage(id, buildVehicleFitmentReply(directRow) + '\n' + core.buildHeadlightConfirmTail());
          return;
        }
        const famHint = findVehicleFamilyHint(customerText);
        if (famHint && customerText.length <= 45) {
          core.setPendingVehicleAsk(id, { kind: 'family', word: famHint.word });
          await sendFacebookMessage(id, famHint.ask + '\nসঠিক মডেলটা জানালে আমি এখনই মিলিয়ে বলে দিচ্ছি H4 হেডলাইটটি আপনার বাইকে সরাসরি ফিট হবে কি না 🏍️');
          return;
        }
        const faqFit = core.findHeadlightFitmentFaq(customerText);
        if (faqFit && customerText.length <= 80) {
          delete customerRecord.pendingVehicleAsk;
          await sendFacebookMessage(id, core.formatFitmentFaqReply(id, faqFit));
          return;
        }
      }

      const splitVehicle = (!activeCat || activeCat === 'headlight') ? core.findVehicleFromSplitMessages(id, customerText) : null;
      if (splitVehicle) {
        delete customerRecord.pendingVehicleAsk;
        core.rememberVehicleModel(id, splitVehicle.text);
        const h4 = products.find(p => getProductCategoryKey(p) === 'headlight');
        if (h4) core.rememberActiveProduct(id, h4);
        await sendFacebookMessage(id, buildVehicleFitmentReply(splitVehicle.row) + '\n' + core.buildHeadlightConfirmTail());
        return;
      }

      if (isYearOnlyMessage(customerText)) {
        const yearRow = core.savedRecentVehicleRow(id), modelYear = extractModelYear(customerText);
        if (yearRow && modelYear) {
          delete customerRecord.pendingVehicleAsk;
          const yearReply = buildVehicleYearReply(yearRow, modelYear);
          const outMsg = vehicleYearInRange(yearRow, modelYear) === false
            ? yearReply
            : (yearReply + '\n' + core.buildHeadlightConfirmTail());
          await sendFacebookMessage(id, outMsg);
          return;
        }
      }
    }

    if (!hasIncomingImage && isPriceBargainObjection(customerText)) {
      const priceProd = core.findExactProduct(customerText) || core.findActiveProduct(id);
      const priceLine = (isPriceQuestion(customerText) && priceProd)
        ? (getPriceReply(priceProd, { preferredColor: justPickedColor }) || '')
        : '';
      const bargainMsg = priceLine ? (priceLine + '\n\n' + buildPriceBargainReply(tone)) : buildPriceBargainReply(tone);
      await sendFacebookMessage(id, bargainMsg);
      return;
    }

    if (!hasIncomingImage && justPickedColor && !isPriceQuestion(customerText) && !isBillingQuestion(customerText) && !/(?:ডেলিভারি|delivery|ওয়ারেন্টি|warranty)/i.test(customerText)) {
      const awProd = products.find(p => getProductCategoryKey(p) === 'angelwings') || topicNow.product;
      const priceDelivery = awProd
        ? getPriceReply(awProd, { preferredColor: justPickedColor })
        : (justPickedColor + ' কালারটি আমাদের স্টকে আছে ✅।');
      await sendFacebookMessage(id, priceDelivery + '\nএটি সম্পূর্ণ ওয়াটারপ্রুফ, ৯V–৪৫V DC সব বাইক/স্কুটার/অটোতে সহজেই ফিট হয় ও ৭ দিনের চেক ওয়ারেন্টি রয়েছে।\nআপনি কি এটি অর্ডার করতে চাচ্ছেন, নাকি আর কিছু জানার আছে?');
      return;
    }

    // Catalog-verified Universal Fitment Check (Fog Lights, Angel Wings, or any Universal item)
    if (!hasIncomingImage && isUniversal12VFitmentQuestion(customerText, activeCat) && getProductCategoryKey(topicNow.product) !== 'headlight') {
      if (topicNow.product && isProductUniversalFitment(topicNow.product, faqs).universal) {
        await sendFacebookMessage(id, buildSmartUniversalCustomizationReply(topicNow.product, customerText, tone, {
          faqs, delivery: catalogExtras?.delivery || {}, isFreeDelivery: core.isFreeDeliveryProduct
        }));
        return;
      }
      if (activeCat === 'foglight') {
        const vehPref = extractVehicleTypePreference(customerText);
        if (vehPref === 'bike_small' || vehPref === 'car_big') {
          customerRecord.vehicleCategory = vehPref;
          const fogProds = products.filter(p => getProductCategoryKey(p) === 'foglight' && String(p.stockStatus || '').toUpperCase() !== 'OUT_OF_STOCK');
          const picked = vehPref === 'bike_small'
            ? (fogProds.find(p => /5|৫/.test(String(p.name || ''))) || fogProds[0])
            : (fogProds.find(p => /12|১২/.test(String(p.name || ''))) || fogProds[fogProds.length - 1]);
          if (picked && !topicNow.product) core.rememberActiveProduct(id, picked);
          saveStorage();
          await sendFacebookMessage(id, buildDynamicFoglightOptionsReply(vehPref, picked));
          return;
        }
      }
      await sendFacebookMessage(id, buildUniversal12VFitmentReply(activeCat, customerRecord, {
        products, faqs, activeProduct: topicNow.product, delivery: catalogExtras?.delivery || {}, isFreeDelivery: core.isFreeDeliveryProduct
      }));
      return;
    }

    // Foglight vehicle type reply (within foglight only)
    if (!hasIncomingImage && activeCat === 'foglight' && getProductCategoryKey(topicNow.product) !== 'headlight' && getProductCategoryKey(topicNow.product) !== 'angelwings' && !isPriceQuestion(customerText) && !isBillingQuestion(customerText) && customerText.length <= 120 && !core.getMediaTypes(customerText).length && !core.isLightQualityQuestion(customerText) && !/(?:ডেলিভারি|delivery|ওয়ারেন্টি|warranty)/i.test(customerText)) {
      const vehPref = extractVehicleTypePreference(customerText);
      if (vehPref === 'bike_small' || vehPref === 'car_big') {
        customerRecord.vehicleCategory = vehPref;
        const fogProds = products.filter(p => getProductCategoryKey(p) === 'foglight' && String(p.stockStatus || '').toUpperCase() !== 'OUT_OF_STOCK');
        const picked = vehPref === 'bike_small'
          ? (fogProds.find(p => /5|৫/.test(String(p.name || ''))) || fogProds[0])
          : (fogProds.find(p => /12|১২/.test(String(p.name || ''))) || fogProds[fogProds.length - 1]);
        if (picked && !topicNow.product) core.rememberActiveProduct(id, picked);
        saveStorage();
        await sendFacebookMessage(id, buildDynamicFoglightOptionsReply(vehPref, topicNow.product || picked));
        return;
      }
      if (vehPref === 'generic_vehicle') {
        await sendFacebookMessage(id, buildDynamicFoglightOptionsReply(null, topicNow.product));
        return;
      }
    }

    // Headlight vehicle inquiry (strictly stays on Headlight, NEVER suggests Fog Light)
    if (!hasIncomingImage && activeCat === 'headlight' && !isPriceQuestion(customerText) && !isBillingQuestion(customerText) && !core.getMediaTypes(customerText).length && !core.isLightQualityQuestion(customerText) && !/(?:ডেলিভারি|delivery|ওয়ারেন্টি|warranty)/i.test(customerText) && customerText.length <= 100) {
      const vehPref = extractVehicleTypePreference(customerText);
      if (vehPref && !hasDirectVehicleMention && !asksNonFitmentFeatureOrBenefit) {
        const h4 = topicNow.product || products.find(p => getProductCategoryKey(p) === 'headlight');
        if (h4) core.rememberActiveProduct(id, h4);
        customerRecord.vehicleCategory = vehPref;
        core.setPendingVehicleAsk(id, { kind: 'vehicle' });
        saveStorage();
        const pricePart = h4 ? ('\n' + getPriceReply(h4)) : '';
        await sendFacebookMessage(id, buildHeadlightBenefitsSnippet(h4) + pricePart + '\nআপনার বাইক বা গাড়ির সঠিক মডেল নাম্বার ও সালটা জানালে এটি সরাসরি ফিট হবে কি না এখনই মিলিয়ে বলে দিচ্ছি 😊');
        return;
      }
    }

    // Delivery / Free Delivery Question -> Always answered live from catalog.json
    if (!hasIncomingImage && /(?:ডেলিভারি|ডিলিভারি|কুরিয়ার)\s*(?:চার্জ|খরচ|কত|কতো|আছে|হবে)|ফ্রি\s*(?:হোম\s*)?ডেলিভারি|delivery\s*(?:charge|fee)|free\s*(?:home\s*)?delivery|courier\s*(?:fee|charge)/i.test(customerText) && !isBillingQuestion(customerText)) {
      const activeP = core.findExactProduct(customerText) || core.findActiveProduct(id);
      const delivMsg = core.buildDynamicDeliveryReply(activeP, customerText);
      await sendFacebookMessage(id, aiHelper.appendSalesNudge(delivMsg, nudgeOpts(activeP)));
      return;
    }

    const pureCatalogPrice = isPriceQuestion(customerText) && !/ফিচার|বৈশিষ্ট্য|বিবরণ|স্পেস|পাওয়ার|ওয়াট|লুমেন|ওয়ারেন্টি|গ্যারান্টি|ডেলিভারি|feature|spec|detail|warranty|power|lumen|delivery/i.test(customerText);
    const matchedFaq = (hasIncomingImage || pureCatalogPrice || isBillingQuestion(customerText)) ? null : core.findBestFaqMatch(customerText, id);
    if (matchedFaq && String(matchedFaq.answer || '').trim()) {
      const faqAnswer = String(matchedFaq.answer).replace(/https?:\/\/(?:www\.)?impotech\.shop[^\s]*/gi, 'এই ইনবক্সে ঠিকানা ও মোবাইল নম্বর পাঠিয়ে').trim();
      await sendFacebookMessage(id, aiHelper.appendSalesNudge(faqAnswer, nudgeOpts()));
      core.syncActiveProductFromReply(id, faqAnswer, { allowSwitch: false });
      return;
    }

    const fitmentContext = [getRecentConversationText(id, customerText), extraCtx.extraText || '', adPostCaption, db.customers[id]?.vehicleModelName || '', db.customers[id]?.activeProductName || ''].filter(Boolean).join('\n');
    if (isVehicleHeadlightFitmentInquiry(customerText, fitmentContext, activeCat)) {
      await sendFacebookMessage(id, core.buildFitmentAnswerWithQuestion(id, customerText, fitmentContext));
      return;
    }

    if (!hasIncomingImage && isBillingQuestion(customerText)) {
      const customerContext = [...getHistory(id).filter(x => x.role === 'user').slice(-8).map(x => x.text), customerText].filter(Boolean).join('\n');
      const topic = core.resolveConversationTopic(customerText, id);
      const p = topic.product || core.findExactProduct(customerContext);
      if (p) {
        const askedQuantity = extractQuantity(customerText, p), quantity = askedQuantity || 1;
        const area = extractAddress(customerText) || (BD_PLACE_RE.test(customerText) ? customerText : '') || db.customers[id]?.address || '';
        const free = core.isFreeDeliveryProduct(p);
        const colorForBill = justPickedColor || (getProductCategoryKey(p) === 'angelwings' ? customerRecord.preferredColor : null);
        const billBody = buildSmartBillReply(p, quantity, free ? 0 : getDeliveryFee(area, catalogExtras?.delivery), {
          assumedQuantity: !askedQuantity, preferredColor: colorForBill, delivery: catalogExtras?.delivery || {}
        });
        const prefix = justPickedColor ? (justPickedColor + ' কালারটি আমাদের স্টকে আছে ✅।\n') : '';
        await sendFacebookMessage(id, aiHelper.appendSalesNudge(prefix + limitToFiveLines(billBody, 8), { ...nudgeOpts(p), forceSoftOrderPrompt: Boolean(justPickedColor) }));
        return;
      }
      if (topic.categoryProducts.length) {
        const variants = topic.categoryProducts.slice(0, 6);
        const area = extractAddress(customerText) || (BD_PLACE_RE.test(customerText) ? customerText : '') || '';
        const deliv = catalogExtras?.delivery || {};
        const inside = Number(deliv.insideGazipur ?? 50);
        const outside = Number(deliv.outsideGazipur ?? 100);
        const lines = variants.map((item, idx) => {
          const free = core.isFreeDeliveryProduct(item);
          const fee = free ? 0 : getDeliveryFee(area, deliv);
          const unit = Number(item.price);
          const feeText = free
            ? ('ফ্রি ডেলিভারিসহ সর্বমোট ' + unit + ' টাকা')
            : (fee === null ? ('গাজীপুরে মোট ' + (unit + inside) + ' টাকা, বাইরে মোট ' + (unit + outside) + ' টাকা') : ('ডেলিভারি ' + fee + ' টাকা সহ সর্বমোট ' + (unit + fee) + ' টাকা'));
          return (idx + 1) + '. ' + shortProductName(item) + ' — ' + unit + ' টাকা (' + feeText + ')';
        });
        await sendFacebookMessage(id, lines.join('\n') + '\n\nকোনটি নিতে চাচ্ছেন জানালে বিস্তারিত সাহায্য করতে পারব 😊');
        return;
      }
      await sendFacebookMessage(id, 'মোট বিল জানতে পণ্যের নাম/মডেল এবং আপনার জেলা/এলাকা লিখুন।');
      return;
    }

    if (!hasIncomingImage && isPriceQuestion(customerText)) {
      const topic = core.resolveConversationTopic(customerText, id);
      if (topic.product) {
        const colorForPrice = justPickedColor || (getProductCategoryKey(topic.product) === 'angelwings' ? customerRecord.preferredColor : null);
        const priceMsg = getPriceReply(topic.product, { preferredColor: colorForPrice }) || ('দুঃখিত, ' + topic.product.name + '-এর দাম বর্তমানে ক্যাটালগে উল্লেখ নেই।');
        await sendFacebookMessage(id, aiHelper.appendSalesNudge(priceMsg, nudgeOpts(topic.product, topic.category || activeCat)));
        return;
      }
      if (topic.categoryProducts.length) {
        const variants = topic.categoryProducts.slice(0, 12);
        const lines = variants.map((item, idx) => (idx + 1) + '. ' + (getPriceReply(item) || (item.name + '-এর দাম ক্যাটালগে উল্লেখ নেই।')));
        const suffix = variants.length > 1 ? '\n\nআপনি কোনটি নিতে চাচ্ছেন জানালে বিস্তারিত তথ্য দিতে পারব 😊' : '';
        await sendFacebookMessage(id, lines.join('\n') + suffix);
        return;
      }
      if (customerRecord.lastImageProductId === 'NONE' && isGenericPriceQuestion(customerText)) {
        await sendFacebookMessage(id, 'আগের পাঠানো ছবিটি আমাদের ক্যাটালগের কোনো পণ্যের সাথে মেলেনি। অনুগ্রহ করে পণ্যের নাম লিখুন অথবা স্পষ্ট একটি ছবি পাঠান 😊');
        return;
      }
      if (!customerRecord.lastImageUrl && isGenericPriceQuestion(customerText)) {
        await sendFacebookMessage(id, 'কোন পণ্যের দাম জানতে চান? পণ্যের নাম/মডেল লিখুন বা পণ্যের ছবি পাঠান।');
        return;
      }
    }

    if (isYes(customerText) && /(ভিডিও|ছবি|ফটো|video|photo)/i.test(lastBotText)) {
      if (await core.sendCurrentMedia(id, /ভিডিও|video/i.test(lastBotText) ? 'videos' : 'images')) return;
    }
    if (!hasIncomingImage && aiHelper.isPureThanksOrAck(customerText)) {
      customerRecord.endedConversation = true;
      cancelQuickFollowup(id); saveStorage();
      await sendFacebookMessage(id, 'ধন্যবাদ! 😊 পরবর্তীতে কোনো তথ্য জানতে বা অর্ডার করতে চাইলে মেসেজ দেবেন, আমরা সাহায্য করতে প্রস্তুত।', { skipQuickFollowup: true });
      return;
    }

    const combinedExtra = [extraCtx.extraText, adPostCaption].filter(Boolean).join('\n');
    const aiPromptText = combinedExtra ? (customerText + '\n[পোস্ট/অ্যাড প্রসঙ্গ: ' + combinedExtra + ']') : customerText;
    let reply = await generateAIResponse(aiPromptText, attachments, id, messageId, tone);
    if (!reply) throw new Error('AI returned empty response');
    reply = guardSingleProductReply(reply, customerText, id);
    if (reply.split('\n').some(core.isMediaOfferLine)) {
      if (core.customerAskedMediaBefore(id) && !core.alreadyServedMedia(id) && await core.sendCurrentMedia(id)) return;
      reply = reply.split('\n').filter(l => !core.isMediaOfferLine(l)).join('\n').trim() || 'এই পণ্যের ভিডিও বা ছবির লিংক বর্তমানে ক্যাটালগে নেই।';
    }
    if (reply.includes(HANDOVER_MARKER)) { await askHandoverConsent(id, 'AI requested human assistance', reply.replaceAll(HANDOVER_MARKER, '').trim()); return; }
    const previous = getPreviousAssistantReply(id, customerText);
    if (previous && normalizeText(previous) === normalizeText(reply)) reply = 'আগের উত্তরে বিষয়টি জানিয়েছি। এর বাইরে আর কোনো প্রশ্ন থাকলে নির্দ্বিধায় জিজ্ঞেস করতে পারেন 😊';
    if (!getTakeoverState(id)) {
      const updatedTopic = core.getCurrentTopic(id);
      const shouldSkipNudge = (hasIncomingImage && !updatedTopic.product) || !isSuggestionsEnabled();
      const finalReply = shouldSkipNudge
        ? limitToFiveLines(reply, 5)
        : limitToFiveLines(aiHelper.appendSalesNudge(limitToFiveLines(reply), {
            customerText, activeProduct: updatedTopic.product, activeCategory: updatedTopic.category || activeCat,
            hasOrderDraft: Boolean(core.getOrderDraft(id)), customerState: customerRecord, allowSuggestions: isSuggestionsEnabled()
          }), 7);
      if (!hasIncomingImage && customerText.length >= 4 && isCatalogGroundedReply(finalReply, products, faqs, catalogExtras, { isFreeDelivery: core.isFreeDeliveryProduct, product: updatedTopic.product })) {
        customerRecord.lastAiTurn = {
          question: customerText,
          answer: finalReply,
          productId: updatedTopic.product?.id ? String(updatedTopic.product.id) : null,
          category: updatedTopic.category || activeCat || null,
          tone,
          at: Date.now()
        };
        saveStorage();
      }
      await deliverAIReply(id, finalReply);
      if (!hasIncomingImage) core.syncActiveProductFromReply(id, reply, { allowSwitch: false });
    }
  } catch (err) {
    reportError(err, { senderId: id, stage: 'processCustomerMessage' });
    recordFailure(id, customerText, err.message);
    if (getTakeoverState(id)) return;
    const offlineReply = aiHelper.buildOfflineCatalogFallback({
      text: customerText, products, activeProduct: core.findActiveProduct(id),
      relevantProducts: core.findRelevantProducts(customerText), bestFaq: core.findBestFaqMatch(customerText, id),
      delivery: catalogExtras?.delivery || {}, isFreeDelivery: core.isFreeDeliveryProduct, allowSuggestions: isSuggestionsEnabled()
    });
    if (offlineReply) { await sendFacebookMessage(id, offlineReply); return; }
    await sendFacebookMessage(id, 'আমার প্রশ্নটা বুঝতে সমস্যা হচ্ছে, আমি কি আমাদের প্রতিনিধির কাছে প্রশ্নটা হস্তান্তর করবো? “হ্যাঁ” বা “না” লিখুন। সিদ্ধান্ত নিতে সমস্যা হলে সরাসরি কল করুন: ' + HELPLINE + '। WhatsApp: ' + WHATSAPP_NUMBER + '।', { skipQuickFollowup: true });
    db.pendingHandover[id] = { reason: 'AI failed to answer; awaiting customer consent', createdAt: new Date().toISOString() };
    saveStorage();
  }
}

async function handleAutoContactHandoverOrOrder(senderId, text, phone, address, messageId) {
  const c = ensureCustomer(senderId);
  const completeAddress = String(c.address || '').trim().length >= 10;
  if (core.getOrderDraft(senderId)) return false;
  if (!((c.phone && completeAddress && (phone || address)) || (AUTO_HANDOVER_ON_PHONE_ONLY && phone))) return false;
  const both = Boolean(c.phone && completeAddress);
  const topicProduct = core.findActiveProduct(senderId);
  const recentOrder = c.lastOrderAt && Date.now() - new Date(c.lastOrderAt).getTime() < 10 * 60 * 1000;
  if (both && topicProduct && !recentOrder && String(topicProduct.stockStatus || '').toUpperCase() !== 'OUT_OF_STOCK') {
    const q = extractQuantity(text, topicProduct);
    await core.finalizeOrder(senderId, { phone: c.phone, address: c.address, quantity: (q && q <= MAX_ORDER_QTY) ? q : 1, color: c.preferredColor || null, notes: [text] }, topicProduct, text, messageId || null);
    return true;
  }
  const pauseOpts = HUMAN_REPLY_PAUSE_MS > 0 ? { expiresInMs: HUMAN_REPLY_PAUSE_MS } : {};
  await setTakeoverState(senderId, true, both ? 'Customer provided phone number and full address' : 'Customer provided phone number', pauseOpts);
  await sendFacebookMessage(senderId, 'ধন্যবাদ! আপনার মোবাইল নম্বর ' + (both ? 'ও সম্পূর্ণ ঠিকানা ' : '') + 'পেয়েছি। আমাদের প্রতিনিধি শীঘ্রই আপনার সাথে যোগাযোগ করে অর্ডারটি নিশ্চিত করবেন। প্রয়োজনে কল করুন: ' + HELPLINE, { skipQuickFollowup: true });
  return true;
}

async function handleIncomingMessage({ senderId, text: rawText, attachments, messageId, receivedAt, extraCtx = {}, skipBatchWait = false }) {
  if (messageId && db.messages.some(m => m.messageId === messageId)) return;
  if (rawText && !(attachments || []).length && /^\s*[.\/!#\u0964]/.test(String(rawText))) {
    try { if (await core.handleAdminChatCommand(senderId, rawText)) return; } catch (err) { console.error('[ChatControl] Admin command failed:', err.message); }
  }
  let text = rawText, isVoice = false, voiceFailed = false;
  const audio = (attachments || []).find(a => a.type === 'audio' && a.payload?.url);
  if (audio && !text && !getTakeoverState(senderId)) {
    try {
      const tr = await svc.transcribeAudio(audio.payload.url, { sttProvider: STT_PROVIDER, openAiKey: OPENAI_API_KEY, maxAttachmentBytes: MAX_ATTACHMENT_BYTES, callOpenRouter, voiceModel: VOICE_MODEL, transcriptionMaxTokens: TRANSCRIPTION_MAX_TOKENS });
      if (tr) { text = tr; isVoice = true; } else voiceFailed = true;
    } catch (e) { console.error('[VOICE] Transcription failed:', e.message); voiceFailed = true; }
  }
  const now = new Date().toISOString(), paused = getTakeoverState(senderId);
  appendHistory(senderId, 'user', text || ((attachments || []).some(a => a.type === 'image' && !aiHelper.isStickerAttachment(a)) ? '[ছবি পাঠানো হয়েছে; বর্ণনা অপেক্ষমাণ]' : '[Media File]'));
  addStoredMessage({ id: 'msg_' + crypto.randomUUID(), senderId, sender: 'customer', text: text ? (isVoice ? ('🎤 ' + text) : text) : ('[Media: ' + (attachments?.[0]?.type || 'file') + ']'), timestamp: now, messageId: messageId || null });
  const c = ensureCustomer(senderId);
  c.messageCount = (c.messageCount || 0) + 1; c.lastActive = now; c.lastCustomerMessageAt = now; c.lastMessageId = messageId || null; c.lastMessageText = text || '[Media]';
  c.quickFollowupSentForTurn = false; c.endedConversation = false;
  cancelQuickFollowup(senderId);
  const realImgs = (attachments || []).filter(x => x.type === 'image' && x.payload?.url && !aiHelper.isStickerAttachment(x));
  if (realImgs.length) { c.lastImageUrl = realImgs[0].payload.url; c.lastImageProductId = null; c.lastImageReceivedAt = Date.now(); }
  if (extraCtx.extraText) updateCustomerMemory(senderId, extraCtx.extraText);
  if (text) { c.voiceFailures = 0; updateCustomerMemory(senderId, text); }

  const command = normalizeText(text).replace(/\s+/g, '');
  if (['.human', '.stop', '.pause'].includes(command)) {
    await setTakeoverState(senderId, true, 'Chat command ' + command);
    await sendFacebookMessage(senderId, 'Human takeover চালু হয়েছে। এখন প্রতিনিধি কথোপকথন পরিচালনা করবেন। AI আবার চালু করতে অ্যাডমিন চ্যাট থেকে .ai লিখুন।', { skipQuickFollowup: true });
    return;
  }
  if (['.ai', '.resume'].includes(command)) {
    await sendFacebookMessage(senderId, getTakeoverState(senderId) ? 'এই কথোপকথনে Human takeover চালু আছে। AI চালু করতে আমাদের প্রতিনিধি অ্যাডমিন চ্যাট থেকে .ai কমান্ড দেবেন।' : 'AI চ্যাটবট চালু আছে। কীভাবে সাহায্য করতে পারি?');
    return;
  }
  const phone = extractPhone(text), address = extractAddress(text);
  if (phone) c.phone = phone; if (address) c.address = address;
  if (phone || address) {
    const mem = getCustomerMemory(senderId);
    if (phone) addUniqueMemoryItem(mem.facts, 'ফোন: ' + phone);
    if (address) addUniqueMemoryItem(mem.facts, 'ঠিকানা: ' + address);
    mem.updatedAt = new Date().toISOString();
  }
  if (!paused && !core.customerHasOrder(senderId)) core.scheduleFollowup(senderId, Date.now()); else core.cancelFollowup(senderId);
  saveStorage();
  if (paused || !inRollout(senderId)) return;

  if (!skipBatchWait) await waitBeforeReply(senderId, receivedAt);
  if (getTakeoverState(senderId)) return;
  if (!c.introSent) { c.introSent = true; saveStorage(); }

  if (await handleAutoContactHandoverOrOrder(senderId, text, phone, address, messageId)) return;
  if (voiceFailed) {
    c.voiceFailures = (c.voiceFailures || 0) + 1; saveStorage();
    if (c.voiceFailures >= MAX_VOICE_FAILURES_BEFORE_HANDOVER) { c.voiceFailures = 0; await askHandoverConsent(senderId, 'Voice message could not be understood'); }
    else await sendFacebookMessage(senderId, 'দুঃখিত, আপনার ভয়েস মেসেজটি স্পষ্ট বুঝতে পারিনি। অনুগ্রহ করে আবার পাঠান অথবা লিখে জানান।');
    return;
  }
  if (/(?:আমি\s*কল\s*করছি|কল\s*করতে\s*চাই|call me|calling you|i want to call|কল\s*(?:দিন|দেন|করুন)|ফোন\s*(?:দিন|দেন|করুন))/i.test(text)) {
    const pauseOpts = HUMAN_REPLY_PAUSE_MS > 0 ? { expiresInMs: HUMAN_REPLY_PAUSE_MS } : {};
    await setTakeoverState(senderId, true, 'Customer initiated/asked for a call', pauseOpts);
    await sendFacebookMessage(senderId, 'আপনার জন্য Human takeover চালু করা হয়েছে। দ্রুত সহায়তার জন্য সরাসরি কল করুন: ' + HELPLINE, { skipQuickFollowup: true });
    return;
  }
  if (/^(?:প্রতিনিধি|human|agent|human agent|কাস্টমার কেয়ার|customer care|real person)$/i.test(normalizeText(text)) || /প্রতিনিধি(?:র|কে)?\s*(?:সাথে|সঙ্গে)?\s*(?:কথা|যোগাযোগ)|প্রতিনিধি\s*(?:চাই|দিন|দেন|লাগবে)|(?:talk|speak|connect|chat)\s*(?:to|with)\s*(?:a\s*)?(?:human|agent|representative)/i.test(normalizeText(text))) {
    await transferToHuman(senderId, 'Customer asked for a human representative'); return;
  }
  if (core.shouldHoldForSplitVehicleMessage(senderId, text, attachments, receivedAt)) return;
  await processCustomerMessage(senderId, text, attachments, messageId || null, extraCtx);
}

// -----------------------------------------------------------------------------
// Facebook Post Comment Private Reply Handler
// -----------------------------------------------------------------------------
async function fetchPostCaption(postId) {
  const key = String(postId || '').trim();
  if (!key || !PAGE_ACCESS_TOKEN) return '';
  const cached = postCaptionCache.get(key);
  if (cached && Date.now() - cached.at < 30 * 60 * 1000) return cached.text;
  try {
    const r = await axios.get('https://graph.facebook.com/' + GRAPH_API_VERSION + '/' + encodeURIComponent(key), {
      params: { fields: 'message,story', access_token: PAGE_ACCESS_TOKEN },
      timeout: 2500
    });
    const text = String(r.data?.message || r.data?.story || '').trim().slice(0, 600);
    postCaptionCache.set(key, { text, at: Date.now() });
    return text;
  } catch (_) { return ''; }
}

async function handleFeedComment(pageId, value) {
  if (!AUTO_REPLY_COMMENTS || db.isGlobalPaused) return;
  const commentId = String(value?.comment_id || '').trim();
  const commentText = String(value?.message || '').normalize('NFKC').trim();
  const fromId = String(value?.from?.id || '').trim();
  if (!commentId || !commentText || (pageId && fromId === String(pageId))) return;
  if (!(await claimMessageId('comment_' + commentId))) return;

  const postCaption = value.post_id ? await fetchPostCaption(value.post_id) : '';
  const contextText = [postCaption, commentText].filter(Boolean).join('\n');
  let product = core.findExactProduct(contextText);
  if (!product) {
    const cats = detectCategoryKeys(contextText);
    if (cats.length === 1) {
      const catProds = products.filter(p => getProductCategoryKey(p) === cats[0]);
      if (catProds.length === 1) product = catProds[0];
    }
  }
  const prodCat = product ? getProductCategoryKey(product) : (detectCategoryKeys(contextText)[0] || null);

  let reply = '';
  const outReq = detectOutOfCatalogProductRequest(commentText, products, faqs);
  if (outReq) {
    reply = buildOutOfCatalogTextReply(outReq.requestedItem, detectCustomerTone(commentText));
  } else if (isVehicleHeadlightFitmentInquiry(commentText, contextText, prodCat)) {
    const incomp = findIncompatibleHeadlightBike(commentText);
    if (incomp) {
      reply = buildIncompatibleHeadlightReply(incomp, { allowSuggestions: isSuggestionsEnabled(), products });
    } else {
      const row = findVehicleCompatibility(commentText);
      reply = row ? buildVehicleFitmentReply(row) : svc.VEHICLE_FITMENT_HANDOFF_REPLY;
      if (product) reply += '\n\n' + getPriceReply(product);
    }
  } else if (isPriceBargainObjection(commentText)) {
    reply = buildPriceBargainReply(detectCustomerTone(commentText));
  } else if (/(?:ডেলিভারি|ডিলিভারি|কুরিয়ার)\s*(?:চার্জ|খরচ|কত|কতো)|ফ্রি\s*(?:হোম\s*)?ডেলিভারি|delivery\s*charge|free\s*(?:home\s*)?delivery/i.test(commentText)) {
    reply = core.buildDynamicDeliveryReply(product, commentText);
  } else if (isPriceQuestion(commentText) && product) {
    reply = getPriceReply(product) || (product.name + '-এর দাম ' + product.price + ' টাকা।');
  } else {
    const faq = core.findBestFaqMatch(commentText, null);
    if (faq?.answer) reply = String(faq.answer).replace(/https?:\/\/(?:www\.)?impotech\.shop[^\s]*/gi, 'এই ইনবক্সে').trim();
  }

  if (!reply && OPENROUTER_API_KEY) {
    const catalogChoicesText = JSON.stringify(aiHelper.buildCatalogChoicesForAI(products, product, prodCat, {
      delivery: catalogExtras?.delivery || {}, isFreeDelivery: core.isFreeDeliveryProduct, isUniversal: p => isProductUniversalFitment(p, faqs)
    }));
    const sys = 'আপনি ImpoTech BD-এর সেলস অ্যাসিস্ট্যান্ট। গ্রাহক পোস্টে কমেন্ট করেছেন। উত্তর সর্বোচ্চ ৪টি ছোট লাইনে দিন, কোনো ওয়েবসাইট লিংক দেবেন না। দাম বললে LIVE ক্যাটালগের price ও freeDelivery অনুযায়ী ডেলিভারি চার্জ ও মোট দাম উল্লেখ করবেন। পোস্টের পণ্যের বাইরে অন্য কোনো পণ্য কখনোই সাজেস্ট করবেন না।\n' + buildLivePricingPromptBlock() + '\nপোস্টের লেখা: ' + (postCaption || 'অজানা') + '\nক্যাটালগ: ' + catalogChoicesText;
    try {
      const raw = await callOpenRouter([{ role: 'system', content: sys }, { role: 'user', content: commentText }], TEXT_MODEL, { maxTokens: 500, temperature: 0.1 });
      const parsed = extractStructuredObject(raw);
      reply = stripMessengerMarkdown(String(parsed?.reply || raw).trim());
    } catch (_) {}
  }
  if (!reply && product) {
    reply = getPriceReply(product);
  }
  if (reply) {
    await sendFacebookMessage(null, limitToFiveLines(reply, 6), { commentId, skipQuickFollowup: true });
  }
}

const messageBatcher = aiHelper.createMessageBatcher({
  getDelayMs: () => REPLY_DELAY_MS,
  onTyping: id => { if (!getTakeoverState(id)) sendSenderAction(id, 'typing_on').catch(() => {}); },
  onFlush: (senderId, items) => {
    enqueueCustomerTask(senderId, async () => {
      if (items.length === 1) return handleIncomingMessage({ ...items[0], skipBatchWait: true });
      const processed = [];
      let phoneAny = null, addressAny = null;
      const mergedExtraTexts = [], mergedUrls = [], mergedExtraImgs = [], mergedPostIds = [];
      for (const item of items) {
        let txt = item.text, isVoice = false;
        const audio = (item.attachments || []).find(a => a.type === 'audio' && a.payload?.url);
        if (audio && !txt && !getTakeoverState(senderId)) {
          try { const tr = await svc.transcribeAudio(audio.payload.url, { sttProvider: STT_PROVIDER, openAiKey: OPENAI_API_KEY, maxAttachmentBytes: MAX_ATTACHMENT_BYTES, callOpenRouter, voiceModel: VOICE_MODEL, transcriptionMaxTokens: TRANSCRIPTION_MAX_TOKENS }); if (tr) { txt = tr; isVoice = true; } } catch (_) {}
        }
        const nowIso = new Date().toISOString();
        appendHistory(senderId, 'user', txt || ((item.attachments || []).some(a => a.type === 'image' && !aiHelper.isStickerAttachment(a)) ? '[ছবি পাঠানো হয়েছে; বর্ণনা অপেক্ষমাণ]' : '[Media File]'));
        addStoredMessage({ id: 'msg_' + crypto.randomUUID(), senderId, sender: 'customer', text: txt ? (isVoice ? ('🎤 ' + txt) : txt) : ('[Media: ' + (item.attachments?.[0]?.type || 'file') + ']'), timestamp: nowIso, messageId: item.messageId || null });
        const cust = ensureCustomer(senderId);
        cust.messageCount = (cust.messageCount || 0) + 1; cust.lastActive = nowIso; cust.lastCustomerMessageAt = nowIso;
        cust.lastMessageId = item.messageId || null; cust.lastMessageText = txt || '[Media]';
        cust.quickFollowupSentForTurn = false; cust.endedConversation = false;
        cancelQuickFollowup(senderId);
        if (item.extraCtx?.extraText) { mergedExtraTexts.push(item.extraCtx.extraText); updateCustomerMemory(senderId, item.extraCtx.extraText); }
        if (item.extraCtx?.urls?.length) mergedUrls.push(...item.extraCtx.urls);
        if (item.extraCtx?.postIds?.length) mergedPostIds.push(...item.extraCtx.postIds);
        if (item.extraCtx?.extraImages?.length) mergedExtraImgs.push(...item.extraCtx.extraImages);
        if (txt) {
          cust.voiceFailures = 0; updateCustomerMemory(senderId, txt);
          const p = extractPhone(txt), a = extractAddress(txt);
          if (p) { cust.phone = p; phoneAny = p; }
          if (a) { cust.address = a; addressAny = a; }
        }
        const imgs = (item.attachments || []).filter(x => x.type === 'image' && x.payload?.url && !aiHelper.isStickerAttachment(x));
        if (imgs.length) { cust.lastImageUrl = imgs[0].payload.url; cust.lastImageProductId = null; cust.lastImageReceivedAt = Date.now(); }
        processed.push({ ...item, text: txt });
      }
      saveStorage();
      if (getTakeoverState(senderId) || !inRollout(senderId)) return;
      const combinedText = processed.map(x => x.text).filter(Boolean).join('\n');
      const combinedAttachments = [...processed.flatMap(x => x.attachments || []), ...mergedExtraImgs];
      const lastItem = processed[processed.length - 1];
      if (await handleAutoContactHandoverOrOrder(senderId, combinedText, phoneAny, addressAny, lastItem.messageId || null)) return;
      if (!combinedText && combinedAttachments.some(a => a.type === 'audio')) {
        await sendFacebookMessage(senderId, 'দুঃখিত, আপনার ভয়েস মেসেজটি স্পষ্ট বুঝতে পারিনি। অনুগ্রহ করে আবার পাঠান অথবা লিখে জানান।');
        return;
      }
      await processCustomerMessage(senderId, combinedText, combinedAttachments, lastItem.messageId || null, {
        extraText: [...new Set(mergedExtraTexts)].join('\n'),
        urls: [...new Set(mergedUrls)],
        postIds: [...new Set(mergedPostIds)]
      });
    });
  }
});

// -----------------------------------------------------------------------------
// Webhook & Admin Routes
// -----------------------------------------------------------------------------
function verifyMetaSignature(req) {
  if (!APP_SECRET) return true;
  const sig = String(req.get('x-hub-signature-256') || '');
  if (!sig.startsWith('sha256=') || !req.rawBody) return false;
  const expected = 'sha256=' + crypto.createHmac('sha256', APP_SECRET).update(req.rawBody).digest('hex');
  const a = Buffer.from(sig), b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

app.get('/webhook', (req, res) => {
  const mode = req.query['hub.mode'], token = req.query['hub.verify_token'], challenge = req.query['hub.challenge'];
  if (mode === 'subscribe' && VERIFY_TOKEN && token === VERIFY_TOKEN) return res.status(200).send(challenge);
  return res.sendStatus(403);
});
app.post('/webhook', async (req, res) => {
  if (!verifyMetaSignature(req)) return res.sendStatus(403);
  res.status(200).send('EVENT_RECEIVED');
  try {
    if (req.body?.object !== 'page') return;
    for (const entry of req.body.entry || []) {
      for (const change of entry.changes || []) {
        if (change.field === 'feed' && change.value?.item === 'comment' && change.value?.verb === 'add') {
          handleFeedComment(entry.id, change.value).catch(e => console.error('[Comment] Error:', e.message));
        }
      }
      for (const event of entry.messaging || []) {
        const senderId = event.sender?.id, message = event.message, messageId = message?.mid, receivedAt = Date.now();
        if (message?.is_echo === true || message?.is_echo === 'true') { chatControlStats.echoEvents++; chatControlStats.lastEchoAt = new Date().toISOString(); await core.handlePageEcho(event, message); continue; }
        if (event.call && senderId) {
          const pauseOpts = HUMAN_REPLY_PAUSE_MS > 0 ? { expiresInMs: HUMAN_REPLY_PAUSE_MS } : {};
          await setTakeoverState(senderId, true, 'Incoming Messenger call event', pauseOpts);
          enqueueCustomerTask(senderId, async () => { await waitBeforeReply(senderId, receivedAt); await sendFacebookMessage(senderId, 'আপনার কলের অনুরোধের জন্য Human takeover চালু করা হয়েছে। দ্রুত সহায়তার জন্য সরাসরি কল করুন: ' + HELPLINE, { skipQuickFollowup: true }); });
          continue;
        }
        if (event.referral && !message && senderId) {
          const refCtx = extractAttachmentAndReferralContext(event, {});
          if (refCtx.extraText) updateCustomerMemory(senderId, refCtx.extraText);
          continue;
        }
        if (event.postback && senderId) {
          cancelQuickFollowup(senderId);
          const command = String(event.postback.payload || '').trim().toUpperCase();
          if (command === 'HANDOVER_YES') { enqueueCustomerTask(senderId, async () => { await waitBeforeReply(senderId, receivedAt); await transferToHuman(senderId, 'Customer consented via postback'); }); continue; }
          if (command === 'HANDOVER_NO') { enqueueCustomerTask(senderId, async () => { delete db.pendingHandover[String(senderId)]; saveStorage(); await waitBeforeReply(senderId, receivedAt); await sendFacebookMessage(senderId, 'ঠিক আছে, AI সহায়তা চালু থাকছে।'); }); continue; }
          const refCtx = extractAttachmentAndReferralContext(event, {});
          const buttonText = String(event.postback.title || event.postback.payload || '').normalize('NFKC').trim();
          if (buttonText) messageBatcher.add(senderId, { senderId, text: buttonText, attachments: refCtx.extraImages, messageId: null, receivedAt, extraCtx: refCtx });
          continue;
        }
        if (!message || message.is_echo || !senderId) continue;
        if (messageId && !(await claimMessageId(messageId))) continue;

        const text = String(message.text || message.quick_reply?.payload || '').normalize('NFKC').trim();
        const extraCtx = extractAttachmentAndReferralContext(event, message);
        const rawAttachments = message.attachments || [];
        const hasRealImage = rawAttachments.some(a => a.type === 'image' && a.payload?.url);
        const attachments = (!hasRealImage && extraCtx.extraImages.length) ? [...rawAttachments, ...extraCtx.extraImages] : rawAttachments;

        core.noteQueuedCustomerText(senderId, text, receivedAt);
        if (text && !attachments.length && /^\s*[.\/!#\u0964]/.test(text)) {
          enqueueCustomerTask(senderId, () => handleIncomingMessage({ senderId, text, attachments, messageId, receivedAt, extraCtx, skipBatchWait: true }));
        } else {
          messageBatcher.add(senderId, { senderId, text, attachments, messageId, receivedAt, extraCtx });
        }
      }
    }
  } catch (err) { console.error('[Webhook] Processing error:', err.message); }
});

async function runEvalCases(cases) {
  const results = [];
  for (const c of cases.slice(0, 100)) {
    const id = 'eval_' + crypto.randomUUID().slice(0, 8), turns = Array.isArray(c.turns) ? c.turns.map(String) : [String(c.text || '')], prev = evalCapture;
    evalCapture = [];
    try {
      for (const t of turns) await processCustomerMessage(id, t, [], null);
      const out = evalCapture.map(x => x.text).join('\n');
      results.push({ name: c.name || turns.join(' → '), pass: (c.expectIncludes || []).every(s => out.includes(s)) && (c.expectNotIncludes || []).every(s => !out.includes(s)), reply: out.slice(0, 500) });
    } catch (e) { results.push({ name: c.name || turns.join(' → '), pass: false, reply: 'ERROR: ' + e.message }); }
    finally { evalCapture = prev; delete db.customers[id]; delete db.customerMemory[id]; delete db.orderDrafts[id]; delete db.pendingHandover[id]; customerHistory.delete(id); }
  }
  return results;
}

const routes = initRoutesAndCatalog(app, {
  config: sharedConfig,
  getProducts: () => products, setProducts: v => { products = v; },
  getFaqs: () => faqs, setFaqs: v => { faqs = v; },
  getCatalogExtras: () => catalogExtras, setCatalogExtras: v => { catalogExtras = v; },
  getCatalogMeta: () => catalogMeta, setCatalogMeta: v => { catalogMeta = v; },
  getCatalogDirty: () => catalogDirty, setCatalogDirty: v => { catalogDirty = v; },
  getDb: () => db, getPool: () => pool, saveStorage,
  getTakeoverState, setTakeoverState, setGlobalAiPause: core.setGlobalAiPause,
  cancelFollowup: core.cancelFollowup, customerHasOrder: core.customerHasOrder,
  findActiveProduct: core.findActiveProduct, getActiveCategory: core.getActiveCategory,
  getCurrentTopic: core.getCurrentTopic, getCustomerMemory,
  getProductMediaUrls: core.getProductMediaUrls, getHistory, sendFacebookMessage,
  isDraftMode, isSelfLearningEnabled, isSuggestionsEnabled, getRolloutPercent, runEvalCases,
  repairCustomerTopicsFromCatalog,
  pruneStaleLearnedExamples: core.pruneStaleLearnedExamples,
  learnFromInteraction: core.learnFromInteraction,
  learnFromAdminReply: core.learnFromAdminReply
});
routes.loadLocalCatalog();

// -----------------------------------------------------------------------------
// Startup & Intervals
// -----------------------------------------------------------------------------
async function initOptionalServices() {
  if (SENTRY_DSN) { try { sentry = require('@sentry/node'); sentry.init({ dsn: SENTRY_DSN, tracesSampleRate: 0 }); } catch (_) { sentry = null; } }
  if (REDIS_URL) { try { const Redis = require('ioredis'); redisClient = new Redis(REDIS_URL, { maxRetriesPerRequest: 2, enableOfflineQueue: false }); } catch (_) { redisClient = null; } }
}
async function initDatabaseWithRetry() {
  for (let attempt = 1; ; attempt++) {
    try { await initDatabase(); return; }
    catch (err) { console.error('[DB] Connection attempt ' + attempt + '/3 failed: ' + err.message); if (attempt >= 3) throw err; await sleep(3000 * attempt); }
  }
}
async function startServer() {
  await initDatabaseWithRetry();
  await initOptionalServices();
  chatControlStats.webhookSubscription = await routes.ensureMessengerWebhookSubscriptions();
  routes.loadLocalCatalog();
  await routes.pullCatalogFromGitHub(true);
  const repaired = repairCustomerTopicsFromCatalog();
  const pruned = core.pruneStaleLearnedExamples();
  if (repaired || pruned) console.log(`[SELF-HEAL] Repaired ${repaired} customer topics, pruned ${pruned} stale learned examples`);
  core.restoreFollowupTasks();
  restoreQuickFollowups();
  app.listen(PORT, '0.0.0.0', () => {
    console.log('[SERVER] ImpoTech Master Bot running on port ' + PORT);
    console.log('[CATALOG] ' + products.length + ' products, ' + faqs.length + ' FAQs; humanPauseDays=' + Math.round(HUMAN_REPLY_PAUSE_MS / 86400000) + '; suggestions=' + isSuggestionsEnabled() + '; quickFollowup=' + Math.round(QUICK_FOLLOWUP_DELAY_MS / 60000) + 'm+' + Math.round(SECOND_FOLLOWUP_DELAY_MS / 60000) + 'm');
    routes.startCatalogAutoRefresh();
  });
}
startServer().catch(err => { console.error('[SERVER] Startup error:', err.message); process.exit(1); });
setInterval(() => { const cutoff = Date.now() - DUPLICATE_WINDOW_MS; for (const [id, t] of processedMessageIds) if (t < cutoff) processedMessageIds.delete(id); }, 60000).unref();
setInterval(() => {
  for (const [id, task] of Object.entries(db.scheduledFollowups)) { if (!task || task.status !== 'PENDING') continue; if (getTakeoverState(id) || core.customerHasOrder(id)) { core.cancelFollowup(id); continue; } if (!followupTimers.has(id)) core.armFollowupTimer(id); }
  for (const [id, task] of Object.entries(db.quickFollowups || {})) { if (!task || task.status !== 'PENDING') continue; if (getTakeoverState(id) || core.customerHasOrder(id)) { cancelQuickFollowup(id); continue; } if (!quickFollowupTimers.has(id)) armQuickFollowupTimer(id); }
  if (pruneOldMemory()) saveStorage();
}, FOLLOWUP_CHECK_INTERVAL_MS).unref();
process.on('SIGTERM', async () => { try { await persistChain; if (pool) await pool.end(); } finally { process.exit(0); } });
process.on('SIGINT', async () => { try { await persistChain; if (pool) await pool.end(); } finally { process.exit(0); } });
