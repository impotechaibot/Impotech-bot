'use strict';

const axios = require('axios');
const fs = require('fs');
const crypto = require('crypto');
const svc = require('./bot-services');

const { normalizeText } = svc;

module.exports = function initRoutesAndCatalog(app, ctx) {
  const { config } = ctx;
  let catalogEtag = null;
  let lastCatalogSha = null;
  let catalogSyncInProgress = false;
  const adminFailures = new Map();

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

  function faqKey(f) {
    return String(f?.id ?? f?.question ?? f?.q ?? '').trim().toLowerCase();
  }

  function getCatalogSnapshot() {
    const meta = ctx.getCatalogMeta();
    return {
      ...ctx.getCatalogExtras(),
      version: meta.version,
      updatedAt: meta.updatedAt,
      products: ctx.getProducts(),
      faqs: ctx.getFaqs()
    };
  }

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
    const replaceMode = explicitReplace || (config.CATALOG_SYNC_MODE === 'replace' && incoming.replaceAll !== false && !looksPartial);

    let mergedProducts;
    if (replaceMode) {
      mergedProducts = incomingProducts.map(p => ({ ...p, id: String(p.id) }));
    } else {
      const productMap = new Map(oldProducts.map(p => [String(p.id), { ...p }]));
      for (const p of incomingProducts) {
        const id = String(p.id);
        productMap.set(id, productMap.has(id) ? { ...productMap.get(id), ...p, id } : { ...p, id });
      }
      mergedProducts = Array.from(productMap.values());
    }
    if (deleteIds.length) mergedProducts = mergedProducts.filter(p => !deleteIds.includes(String(p.id)));

    let mergedFaqs;
    const incomingFaqs = Array.isArray(incoming.faqs) ? incoming.faqs : null;
    if (incomingFaqs === null) mergedFaqs = oldFaqs.map(f => ({ ...f }));
    else if (explicitReplace || (replaceMode && !(oldFaqs.length && incomingFaqs.length === 0))) mergedFaqs = incomingFaqs.map(f => ({ ...f }));
    else {
      const faqMap = new Map(oldFaqs.map((f, i) => [faqKey(f) || `__old_${i}`, { ...f }]));
      for (const f of incomingFaqs) {
        const key = faqKey(f) || `__new_${crypto.randomUUID()}`;
        faqMap.set(key, faqMap.has(key) ? { ...faqMap.get(key), ...f } : { ...f });
      }
      mergedFaqs = Array.from(faqMap.values());
    }
    const result = { ...current, ...incoming, products: mergedProducts, faqs: mergedFaqs, version: incoming.version ?? Date.now(), updatedAt: incoming.updatedAt ?? new Date().toISOString() };
    delete result.deleteProductIds; delete result.replaceAll; delete result.fullSync;
    return result;
  }

  function getCatalogQualityWarnings(catalogProducts = ctx.getProducts(), catalogFaqs = ctx.getFaqs()) {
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
    ctx.setProducts(data.products.map(p => ({ ...p })));
    ctx.setFaqs(Array.isArray(data.faqs) ? data.faqs.map(f => ({ ...f })) : []);
    const extras = { ...data };
    delete extras.products; delete extras.faqs; delete extras.version; delete extras.updatedAt;
    ctx.setCatalogExtras(extras);
    ctx.setCatalogMeta({
      ...ctx.getCatalogMeta(),
      version: data.version ?? null,
      updatedAt: data.updatedAt ?? null,
      source,
      lastSyncAt: new Date().toISOString(),
      lastSyncError: null
    });
    if (typeof ctx.repairCustomerTopicsFromCatalog === 'function') ctx.repairCustomerTopicsFromCatalog();
    if (typeof ctx.pruneStaleLearnedExamples === 'function') ctx.pruneStaleLearnedExamples();
  }

  function loadLocalCatalog() {
    try {
      if (!fs.existsSync(config.LOCAL_CATALOG_PATH)) return getCatalogSnapshot();
      const data = JSON.parse(fs.readFileSync(config.LOCAL_CATALOG_PATH, 'utf8'));
      validateCatalogShape(data);
      applyCatalog(data, 'local');
      return data;
    } catch (err) {
      console.error('[CATALOG] Local load error:', err.message);
      ctx.setCatalogMeta({ ...ctx.getCatalogMeta(), lastSyncError: err.message });
      return getCatalogSnapshot();
    }
  }

  function saveLocalCatalog(data, source = 'local') {
    validateCatalogShape(data);
    try { if (fs.existsSync(config.LOCAL_CATALOG_PATH)) fs.copyFileSync(config.LOCAL_CATALOG_PATH, config.LOCAL_CATALOG_BACKUP_PATH); } catch (_) {}
    const temp = config.LOCAL_CATALOG_PATH + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(temp, config.LOCAL_CATALOG_PATH);
    applyCatalog(data, source);
  }

  function replaceCatalogAtomically(data, source = 'admin', options = {}) {
    const current = getCatalogSnapshot();
    let normalized;
    if (options.exact) {
      validateCatalogShape(data);
      if (!data.products.length && current.products.length && data.replaceAll !== true) throw new Error('Refusing to replace the catalog with an empty product list');
      normalized = { ...data, faqs: Array.isArray(data.faqs) ? data.faqs : current.faqs, version: data.version ?? Date.now(), updatedAt: data.updatedAt ?? new Date().toISOString() };
      delete normalized.replaceAll; delete normalized.deleteProductIds; delete normalized.fullSync;
    } else {
      normalized = mergeCatalogData(current, data);
    }
    saveLocalCatalog(normalized, source);
    return normalized;
  }

  async function withCatalogLock(fn) {
    catalogSyncInProgress = true;
    try { return await fn(); } finally { catalogSyncInProgress = false; }
  }

  async function pullCatalogFromGitHub(force = false) {
    if (!config.GITHUB_TOKEN) {
      ctx.setCatalogMeta({ ...ctx.getCatalogMeta(), lastSyncError: 'GITHUB_TOKEN is not configured' });
      return false;
    }
    if (!force && catalogSyncInProgress) return true;
    try {
      const url = `https://api.github.com/repos/${config.GITHUB_REPO}/contents/${config.CATALOG_FILE}?ref=${encodeURIComponent(config.GITHUB_BRANCH)}`;
      const baseHeaders = { Authorization: `Bearer ${config.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json', 'User-Agent': 'Impotech-Admin-Server' };
      const headers = { ...baseHeaders };
      if (!force && catalogEtag) headers['If-None-Match'] = catalogEtag;
      const r = await axios.get(url, { headers, timeout: 15000, validateStatus: s => (s >= 200 && s < 300) || s === 304 });
      ctx.setCatalogMeta({ ...ctx.getCatalogMeta(), lastPullAt: new Date().toISOString() });
      if (r.status === 304) { ctx.setCatalogMeta({ ...ctx.getCatalogMeta(), lastSyncError: null }); return true; }
      if (!force && r.data?.sha && r.data.sha === lastCatalogSha) { catalogEtag = r.headers?.etag || catalogEtag; ctx.setCatalogMeta({ ...ctx.getCatalogMeta(), lastSyncError: null }); return true; }
      let text = r.data?.content ? Buffer.from(r.data.content, 'base64').toString('utf8') : null;
      if (!text) {
        const raw = await axios.get(url, { headers: { ...baseHeaders, Accept: 'application/vnd.github.raw+json' }, timeout: 20000, responseType: 'text', transformResponse: x => x });
        text = typeof raw.data === 'string' ? raw.data : JSON.stringify(raw.data);
      }
      if (!text) throw new Error('GitHub response contains no file content');
      const parsed = JSON.parse(text);
      replaceCatalogAtomically(parsed, 'github', { exact: true });
      lastCatalogSha = r.data?.sha || null;
      catalogEtag = r.headers?.etag || null;
      ctx.setCatalogMeta({ ...ctx.getCatalogMeta(), lastSyncError: null });
      console.log(`[CATALOG] Updated from GitHub: ${ctx.getProducts().length} products, ${ctx.getFaqs().length} FAQs`);
      return true;
    } catch (err) {
      const msg = err.response?.data?.message || err.message;
      ctx.setCatalogMeta({ ...ctx.getCatalogMeta(), lastSyncError: msg });
      console.error('[GITHUB] Pull failed:', msg);
      return false;
    }
  }

  async function pushCatalogToGitHub(data, customToken, customRepo, customBranch, customPath, options = {}) {
    const token = customToken || config.GITHUB_TOKEN, repo = customRepo || config.GITHUB_REPO, branch = customBranch || config.GITHUB_BRANCH, filePath = customPath || config.CATALOG_FILE;
    if (!token) return { synced: false, message: 'GitHub Token is not configured' };
    let safeData;
    try {
      if (options.exact) { validateCatalogShape(data); safeData = { ...data }; }
      else { safeData = mergeCatalogData(getCatalogSnapshot(), data); validateCatalogShape(safeData); }
    } catch (e) { return { synced: false, error: e.message }; }
    const url = `https://api.github.com/repos/${repo}/contents/${filePath}`;
    const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'Impotech-Admin-Server' };
    let sha = null;
    try { const r = await axios.get(`${url}?ref=${encodeURIComponent(branch)}`, { headers, timeout: 10000 }); sha = r.data?.sha || null; }
    catch (e) { if (e.response?.status !== 404) return { synced: false, error: e.response?.data?.message || e.message }; }
    const payload = { message: `Update Impotech catalog ${safeData.version || Date.now()}`, content: Buffer.from(JSON.stringify(safeData, null, 2), 'utf8').toString('base64'), branch };
    if (sha) payload.sha = sha;
    try {
      const r = await axios.put(url, payload, { headers, timeout: 20000 });
      replaceCatalogAtomically(safeData, 'github', { exact: true });
      if (repo === config.GITHUB_REPO && branch === config.GITHUB_BRANCH && filePath === config.CATALOG_FILE) {
        lastCatalogSha = r.data?.content?.sha || lastCatalogSha;
        catalogEtag = null;
      }
      return { synced: true, commit: r.data?.commit?.sha || 'synced', totalProducts: ctx.getProducts().length, totalFaqs: ctx.getFaqs().length };
    } catch (e) { return { synced: false, error: e.response?.data?.message || e.message }; }
  }

  async function commitCatalogChange(nextCatalog) {
    return withCatalogLock(async () => {
      const next = { ...nextCatalog, version: Date.now(), updatedAt: new Date().toISOString() };
      validateCatalogShape(next);
      saveLocalCatalog(next, 'admin');
      let gh = { synced: false };
      if (config.GITHUB_TOKEN) {
        gh = await pushCatalogToGitHub(next, undefined, undefined, undefined, undefined, { exact: true });
        ctx.setCatalogDirty(!gh.synced);
      }
      return gh;
    });
  }

  function startCatalogAutoRefresh() {
    if (!config.GITHUB_TOKEN || config.CATALOG_REFRESH_INTERVAL_MS <= 0) { console.log('[CATALOG] Auto refresh disabled'); return; }
    const timer = setInterval(async () => {
      if (catalogSyncInProgress) return;
      try {
        if (ctx.getCatalogDirty()) {
          const gh = await withCatalogLock(() => pushCatalogToGitHub(getCatalogSnapshot(), undefined, undefined, undefined, undefined, { exact: true }));
          if (gh.synced) ctx.setCatalogDirty(false);
          return;
        }
        await pullCatalogFromGitHub(false);
      } catch (e) { console.error('[CATALOG] Auto refresh failed:', e.message); }
    }, config.CATALOG_REFRESH_INTERVAL_MS);
    if (timer.unref) timer.unref();
    console.log(`[CATALOG] Auto refresh every ${Math.round(config.CATALOG_REFRESH_INTERVAL_MS / 1000)}s (mode: ${config.CATALOG_SYNC_MODE})`);
  }

  async function ensureMessengerWebhookSubscriptions() {
    if (!config.PAGE_ACCESS_TOKEN) return { success: false, skipped: true, reason: 'PAGE_ACCESS_TOKEN missing' };
    const base = `https://graph.facebook.com/${config.GRAPH_API_VERSION}/me/subscribed_apps`;
    const required = ['messages', 'message_echoes', 'messaging_postbacks', 'messaging_referrals', 'message_deliveries', 'message_reads'];
    try {
      let existing = [];
      try {
        const current = await axios.get(base, { params: { access_token: config.PAGE_ACCESS_TOKEN }, timeout: 12000 });
        for (const appInfo of (Array.isArray(current.data?.data) ? current.data.data : [])) {
          if (Array.isArray(appInfo.subscribed_fields)) existing.push(...appInfo.subscribed_fields);
        }
      } catch (readErr) {
        console.warn('[CHAT-CONTROL] Could not read current Page webhook subscriptions:', readErr.response?.data?.error?.message || readErr.message);
      }
      const fields = [...new Set([...existing, ...required])];
      const body = new URLSearchParams({ subscribed_fields: fields.join(',') });
      body.set('access_token', config.PAGE_ACCESS_TOKEN);
      const result = await axios.post(base, body.toString(), {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 15000
      });
      const ok = result.data?.success === true;
      if (ok && !fields.includes('feed')) {
        try {
          const feedBody = new URLSearchParams({ subscribed_fields: [...fields, 'feed'].join(',') });
          feedBody.set('access_token', config.PAGE_ACCESS_TOKEN);
          await axios.post(base, feedBody.toString(), { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 10000 });
        } catch (_) {}
      }
      return { success: ok, fields, response: result.data };
    } catch (err) {
      const detail = err.response?.data?.error?.message || err.message;
      console.warn('[CHAT-CONTROL] Could not subscribe Page webhook fields automatically:', detail);
      return { success: false, reason: detail };
    }
  }

  function auditAppend(entry) {
    const db = ctx.getDb();
    db.auditLog = Array.isArray(db.auditLog) ? db.auditLog : [];
    db.auditLog.push({ ...entry, at: new Date().toISOString() });
    if (db.auditLog.length > 2000) db.auditLog.splice(0, db.auditLog.length - 2000);
    ctx.saveStorage();
  }

  function buildDailyReport(dateStr) {
    const db = ctx.getDb();
    const day = dateStr || new Date().toISOString().slice(0, 10);
    const inDay = t => String(t || '').slice(0, 10) === day;
    const msgs = db.messages.filter(m => inDay(m.timestamp));
    const customerMsgs = msgs.filter(m => m.sender === 'customer');
    return {
      date: day,
      activeCustomers: new Set(customerMsgs.map(m => String(m.senderId))).size,
      customerMessages: customerMsgs.length,
      botReplies: msgs.filter(m => m.sender === 'bot').length,
      ordersCreated: db.orders.filter(o => inDay(o.createdAt)).length,
      handoversActive: Object.values(db.takeovers).filter(t => t && t.isPaused && inDay(t.timestamp)).length,
      failedTurns: (db.failedTurns || []).filter(f => inDay(f.at)).length,
      pendingDrafts: (db.pendingDrafts || []).filter(d => d.status === 'PENDING').length,
      learnedExamples: (db.learnedExamples || []).length
    };
  }

  function requireAdmin(req, res, next) {
    if (!config.REQUIRE_ADMIN_SECRET) return next();
    if (!config.ADMIN_SECRET) return res.status(503).json({ success: false, message: 'ADMIN_SECRET is not configured' });
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const rec = adminFailures.get(ip);
    if (rec && Date.now() - rec.windowStart < 10 * 60 * 1000 && rec.count >= 20) return res.status(429).json({ success: false, message: 'Too many failed attempts. Try again later.' });
    const supplied = String(req.get('x-admin-secret') || req.get('authorization')?.replace(/^Bearer\s+/i, '') || '');
    const a = Buffer.from(supplied), b = Buffer.from(config.ADMIN_SECRET);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      const fresh = !rec || Date.now() - rec.windowStart >= 10 * 60 * 1000;
      adminFailures.set(ip, fresh ? { count: 1, windowStart: Date.now() } : { count: rec.count + 1, windowStart: rec.windowStart });
      return res.status(401).json({ success: false, message: 'Unauthorized' });
    }
    adminFailures.delete(ip);
    next();
  }

  app.use('/api', (req, res, next) => ['/health', '/status'].includes(req.path) ? next() : requireAdmin(req, res, next));
  app.use('/api', (req, res, next) => {
    if (req.method === 'GET') return next();
    res.on('finish', () => auditAppend({ method: req.method, path: req.originalUrl.split('?')[0], status: res.statusCode, ip: req.ip || req.socket?.remoteAddress || null, fields: Object.keys(req.body || {}).slice(0, 20) }));
    next();
  });

  // Catalog APIs
  app.get('/api/catalog', (req, res) => {
    const catalog = getCatalogSnapshot();
    res.json({ success: true, catalog, products: catalog.products || [], faqs: catalog.faqs || [], meta: { ...ctx.getCatalogMeta(), catalogDirty: ctx.getCatalogDirty(), syncMode: config.CATALOG_SYNC_MODE } });
  });
  app.post('/api/catalog/sync', async (req, res) => {
    try {
      const data = req.body;
      validateCatalogShape(data);
      const gh = await withCatalogLock(async () => {
        replaceCatalogAtomically(data, 'admin');
        let result = { synced: false };
        if (config.GITHUB_TOKEN) {
          result = await pushCatalogToGitHub(getCatalogSnapshot(), undefined, undefined, undefined, undefined, { exact: true });
          ctx.setCatalogDirty(!result.synced);
        }
        return result;
      });
      res.json({ success: true, message: `Catalog updated: ${ctx.getProducts().length} products, ${ctx.getFaqs().length} FAQs.`, totalProducts: ctx.getProducts().length, totalFaqs: ctx.getFaqs().length, githubSynced: gh.synced, githubError: gh.error || null, meta: ctx.getCatalogMeta() });
    } catch (e) { res.status(400).json({ success: false, message: e.message }); }
  });
  app.post('/api/github/upload', async (req, res) => {
    try {
      const { catalog: payload, githubRepo, githubBranch, githubToken, githubFilePath } = req.body;
      const result = await withCatalogLock(() => pushCatalogToGitHub(payload || getCatalogSnapshot(), githubToken || config.GITHUB_TOKEN, githubRepo || config.GITHUB_REPO, githubBranch || config.GITHUB_BRANCH, githubFilePath || config.CATALOG_FILE));
      if (!result.synced) return res.status(400).json({ success: false, message: result.error || result.message });
      ctx.setCatalogDirty(false);
      res.json({ success: true, message: `Catalog uploaded to ${githubRepo || config.GITHUB_REPO}@${githubBranch || config.GITHUB_BRANCH}`, totalProducts: result.totalProducts, totalFaqs: result.totalFaqs, commit: result.commit });
    } catch (e) { res.status(400).json({ success: false, message: e.message }); }
  });
  app.post('/api/catalog/refresh', async (req, res) => {
    const synced = await pullCatalogFromGitHub(true);
    res.status(synced ? 200 : 503).json({ success: synced, totalProducts: ctx.getProducts().length, totalFaqs: ctx.getFaqs().length, meta: ctx.getCatalogMeta() });
  });
  function catalogChangeResponse(res, gh, message) {
    return res.json({ success: true, message, totalProducts: ctx.getProducts().length, totalFaqs: ctx.getFaqs().length, githubSynced: gh.synced, githubError: gh.error || null });
  }
  app.put('/api/catalog/products/:id', async (req, res) => {
    try {
      const id = String(req.params.id || '').trim();
      if (!id) throw new Error('Product id is required');
      const product = { ...(req.body?.product || req.body || {}), id };
      const list = ctx.getProducts().map(p => ({ ...p }));
      const idx = list.findIndex(p => String(p.id) === id);
      if (idx >= 0) list[idx] = product; else list.push(product);
      const gh = await commitCatalogChange({ ...getCatalogSnapshot(), products: list });
      catalogChangeResponse(res, gh, `Product ${id} saved`);
    } catch (e) { res.status(400).json({ success: false, message: e.message }); }
  });
  app.delete('/api/catalog/products/:id', async (req, res) => {
    try {
      const id = String(req.params.id || '').trim();
      const prods = ctx.getProducts();
      const list = prods.filter(p => String(p.id) !== id);
      if (list.length === prods.length) return res.status(404).json({ success: false, message: 'Product not found' });
      const gh = await commitCatalogChange({ ...getCatalogSnapshot(), products: list });
      catalogChangeResponse(res, gh, `Product ${id} deleted`);
    } catch (e) { res.status(400).json({ success: false, message: e.message }); }
  });
  app.put('/api/catalog/faqs/:id', async (req, res) => {
    try {
      const param = String(req.params.id || '').trim();
      if (!param) throw new Error('FAQ id is required');
      const faq = { ...(req.body?.faq || req.body || {}) };
      if (faq.id === undefined && !faq.question && !faq.q) faq.id = param;
      const keys = new Set([param.toLowerCase(), faqKey(faq)].filter(Boolean));
      const list = ctx.getFaqs().map(f => ({ ...f }));
      const idx = list.findIndex(f => keys.has(faqKey(f)));
      if (idx >= 0) list[idx] = faq; else list.push(faq);
      const gh = await commitCatalogChange({ ...getCatalogSnapshot(), faqs: list });
      catalogChangeResponse(res, gh, 'FAQ saved');
    } catch (e) { res.status(400).json({ success: false, message: e.message }); }
  });
  app.delete('/api/catalog/faqs/:id', async (req, res) => {
    try {
      const key = String(req.params.id || '').trim().toLowerCase();
      const cur = ctx.getFaqs();
      const list = cur.filter(f => faqKey(f) !== key);
      if (list.length === cur.length) return res.status(404).json({ success: false, message: 'FAQ not found' });
      const gh = await commitCatalogChange({ ...getCatalogSnapshot(), faqs: list });
      catalogChangeResponse(res, gh, 'FAQ deleted');
    } catch (e) { res.status(400).json({ success: false, message: e.message }); }
  });

  // Status, Takeover & Customer APIs
  app.get('/api/bot-status', (req, res) => {
    const db = ctx.getDb();
    res.json({ success: true, isGlobalPaused: !!db.isGlobalPaused, botEnabled: !db.isGlobalPaused, reason: db.isGlobalPaused ? 'Global AI pause active' : 'AI bot active', totalPausedCustomers: Object.keys(db.takeovers).filter(id => ctx.getTakeoverState(id)).length });
  });
  app.post('/api/toggle-bot', async (req, res) => {
    const raw = req.body?.isPaused ?? req.body?.enabled;
    if (typeof raw !== 'boolean') return res.status(400).json({ success: false, message: 'isPaused (boolean) is required' });
    await ctx.setGlobalAiPause(raw);
    const db = ctx.getDb();
    res.json({ success: true, isGlobalPaused: !!db.isGlobalPaused, botEnabled: !db.isGlobalPaused, totalPausedCustomers: Object.keys(db.takeovers).filter(id => ctx.getTakeoverState(id)).length });
  });
  app.post('/api/customers/:senderId/takeover', async (req, res) => {
    const { senderId } = req.params;
    const on = req.body.isPaused !== undefined ? !!req.body.isPaused : req.body.takeover !== undefined ? !!req.body.takeover : true;
    await ctx.setTakeoverState(senderId, on, req.body.reason);
    res.json({ success: true, senderId, isPaused: on, takeover: on, message: on ? 'Human takeover enabled.' : 'AI resumed for this customer.' });
  });
  app.get('/api/customers/:senderId/status', (req, res) => {
    const db = ctx.getDb(), id = String(req.params.senderId), on = ctx.getTakeoverState(id);
    res.json({ success: true, senderId: id, isPaused: on, takeover: on, reason: db.takeovers[id]?.reason || null, updatedAt: db.takeovers[id]?.timestamp || null, expiresAt: db.takeovers[id]?.expiresAt || null });
  });
  app.post('/api/customers/:senderId/takeover/enable', async (req, res) => { await ctx.setTakeoverState(req.params.senderId, true, req.body?.reason || 'Enabled from admin chat'); res.json({ success: true, senderId: req.params.senderId, takeover: true, isPaused: true }); });
  app.post('/api/customers/:senderId/takeover/disable', async (req, res) => { await ctx.setTakeoverState(req.params.senderId, false, req.body?.reason || 'Disabled from admin chat'); res.json({ success: true, senderId: req.params.senderId, takeover: false, isPaused: false }); });
  app.get('/api/customers', (req, res) => {
    const db = ctx.getDb();
    const list = Object.values(db.customers).map(c => ({ senderId: c.id, displayName: c.name || `Customer ${String(c.id).slice(-4)}`, phone: c.phone || null, address: c.address || null, lastMessageText: c.lastMessageText || null, lastMessageAt: c.lastActive || null, messageCount: c.messageCount || 0, lastOrderId: c.lastOrderId || null, lastOrderAt: c.lastOrderAt || null, takeover: ctx.getTakeoverState(c.id), isPaused: ctx.getTakeoverState(c.id), takeoverReason: db.takeovers[c.id]?.reason || null, takeoverUpdatedAt: db.takeovers[c.id]?.timestamp || null, takeoverExpiresAt: db.takeovers[c.id]?.expiresAt || null, memoryUpdatedAt: c.lastMemoryUpdatedAt || null, activeProductName: ctx.findActiveProduct(c.id)?.name || null, activeCategory: ctx.getActiveCategory(c.id), toneProfile: c.toneProfile?.label || null }));
    res.json({ success: true, total: list.length, data: list });
  });
  app.get('/api/customers/:senderId/memory', (req, res) => res.json({ success: true, senderId: String(req.params.senderId), memory: ctx.getDb().customerMemory[String(req.params.senderId)] || null }));
  app.put('/api/customers/:senderId/memory', (req, res) => {
    const id = String(req.params.senderId), body = req.body || {}, m = ctx.getCustomerMemory(id);
    if (Array.isArray(body.facts)) m.facts = body.facts.filter(x => typeof x === 'string').map(x => x.trim()).filter(Boolean).slice(-30);
    if (Array.isArray(body.preferences)) m.preferences = body.preferences.filter(x => typeof x === 'string').map(x => x.trim()).filter(Boolean).slice(-20);
    if (typeof body.summary === 'string') m.summary = body.summary.slice(0, 3000);
    m.updatedAt = new Date().toISOString(); ctx.saveStorage();
    res.json({ success: true, senderId: id, memory: m });
  });
  app.get('/api/messages', (req, res) => {
    const id = req.query.senderId ? String(req.query.senderId) : null, limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 1000);
    let list = ctx.getDb().messages;
    if (id) list = list.filter(m => String(m.senderId) === id);
    res.json({ success: true, total: list.length, data: list.slice(-limit) });
  });
  app.get('/api/orders', (req, res) => {
    const status = req.query.status ? String(req.query.status) : null, id = req.query.senderId ? String(req.query.senderId) : null;
    let list = ctx.getDb().orders;
    if (status) list = list.filter(o => String(o.status) === status);
    if (id) list = list.filter(o => String(o.senderId || o.customerId) === id);
    res.json({ success: true, total: list.length, data: list.slice().reverse() });
  });
  app.post('/api/orders', (req, res) => {
    const o = req.body || {}, id = String(o.senderId || o.customerId || '').trim(), db = ctx.getDb();
    if (!id) return res.status(400).json({ success: false, message: 'senderId or customerId is required' });
    if (o.sourceMessageId) { const old = db.orders.find(x => x.sourceMessageId === o.sourceMessageId); if (old) return res.json({ success: true, duplicate: true, order: old }); }
    const order = { ...o, senderId: id, customerId: id, id: o.id || 'order_' + crypto.randomUUID(), status: o.status || 'PENDING', createdAt: o.createdAt || new Date().toISOString() };
    db.orders.push(order); ctx.saveStorage(); ctx.cancelFollowup(id);
    res.status(201).json({ success: true, order });
  });
  app.get('/api/orders/:orderId', (req, res) => { const o = ctx.getDb().orders.find(x => String(x.id) === String(req.params.orderId)); if (!o) return res.status(404).json({ success: false, message: 'Order not found' }); res.json({ success: true, order: o }); });
  app.put('/api/orders/:orderId', (req, res) => { const db = ctx.getDb(), i = db.orders.findIndex(x => String(x.id) === String(req.params.orderId)); if (i < 0) return res.status(404).json({ success: false, message: 'Order not found' }); const old = db.orders[i]; db.orders[i] = { ...old, ...req.body, id: old.id, updatedAt: new Date().toISOString() }; ctx.saveStorage(); if (ctx.customerHasOrder(old.senderId || old.customerId)) ctx.cancelFollowup(old.senderId || old.customerId); res.json({ success: true, order: db.orders[i] }); });
  app.delete('/api/orders/:orderId', (req, res) => { const db = ctx.getDb(), i = db.orders.findIndex(x => String(x.id) === String(req.params.orderId)); if (i < 0) return res.status(404).json({ success: false, message: 'Order not found' }); const o = db.orders.splice(i, 1)[0]; ctx.saveStorage(); res.json({ success: true, deleted: o.id }); });

  // Direct Admin Send -> Enables 30-day Human Takeover & teaches Self-Learning
  app.post('/api/customers/:senderId/send', async (req, res) => {
    const text = String(req.body?.text || '').trim();
    if (!text) return res.status(400).json({ success: false, message: 'Text required' });
    const enableTakeover = req.body?.enableTakeover !== false;
    if (enableTakeover) {
      const pauseOpts = config.HUMAN_REPLY_PAUSE_MS > 0 ? { expiresInMs: config.HUMAN_REPLY_PAUSE_MS } : {};
      await ctx.setTakeoverState(req.params.senderId, true, 'Admin sent direct message', pauseOpts);
    }
    const sent = await ctx.sendFacebookMessage(req.params.senderId, text, { metadata: config.ADMIN_ECHO_METADATA, skipQuickFollowup: true });
    if (!sent) return res.status(500).json({ success: false, message: 'Message sending failed' });
    if (typeof ctx.learnFromAdminReply === 'function') ctx.learnFromAdminReply(req.params.senderId, text);
    res.json({ success: true, takeover: enableTakeover || ctx.getTakeoverState(req.params.senderId), message: 'Message sent' });
  });

  // Health & Status APIs
  app.get('/health', (req, res) => res.status(200).json({ success: true, status: 'ok', storage: ctx.getPool() ? 'postgresql' : 'memory-only' }));
  app.get('/api/health', (req, res) => res.status(200).json({ success: true, status: 'LIVE_PRODUCTION', storage: ctx.getPool() ? 'postgresql' : 'memory-only', isGlobalPaused: !!ctx.getDb().isGlobalPaused }));
  app.get('/api/status', (req, res) => {
    const db = ctx.getDb();
    res.json({
      success: true, status: 'LIVE_PRODUCTION', storage: ctx.getPool() ? 'postgresql' : 'memory-only',
      catalogProducts: ctx.getProducts().length, catalogFaqs: ctx.getFaqs().length, catalogQualityWarnings: getCatalogQualityWarnings(),
      catalogFile: config.CATALOG_FILE, githubRepo: config.GITHUB_REPO, githubBranch: config.GITHUB_BRANCH,
      catalogMeta: ctx.getCatalogMeta(), catalogSyncMode: config.CATALOG_SYNC_MODE,
      catalogAutoRefreshSeconds: Math.round(config.CATALOG_REFRESH_INTERVAL_MS / 1000), catalogDirty: ctx.getCatalogDirty(),
      replyDelayMs: config.REPLY_DELAY_MS, globalBotPaused: !!db.isGlobalPaused, helpline: config.HELPLINE, whatsapp: config.WHATSAPP_NUMBER,
      aiModel: config.TEXT_MODEL, voiceModel: config.VOICE_MODEL, vehicleFitmentEntries: config.VEHICLE_FITMENT_DATA.length,
      salesQuestions: config.SALES_QUESTIONS_ENABLED,
      suggestionsEnabled: typeof ctx.isSuggestionsEnabled === 'function' ? ctx.isSuggestionsEnabled() : !!config.SUGGESTIONS_ENABLED,
      selfLearning: typeof ctx.isSelfLearningEnabled === 'function' ? ctx.isSelfLearningEnabled() : true,
      humanReplyPauseDays: Math.round((config.HUMAN_REPLY_PAUSE_MS || 0) / 86400000),
      quickFollowupMinutes: Math.round((config.QUICK_FOLLOWUP_DELAY_MS || 0) / 60000),
      secondFollowupMinutes: Math.round((config.SECOND_FOLLOWUP_DELAY_MS || 0) / 60000),
      learnedExamples: (db.learnedExamples || []).length,
      chatControl: { adminPsidsConfigured: config.ADMIN_PSIDS.size, adminsRegisteredByLogin: (db.settings?.adminPsids || []).length, passcodeLoginEnabled: Boolean(config.ADMIN_CHAT_PASSCODE), oneOffPauseMinutes: Math.round(config.ONE_OFF_PAUSE_MS / 60000), requiredPageWebhookFields: ['messages', 'message_echoes', 'messaging_referrals', 'feed'], ...config.chatControlStats },
      historyLimit: config.HISTORY_LIMIT, memoryRetentionDays: config.MEMORY_RETENTION_DAYS,
      customers: Object.keys(db.customers).length, messages: db.messages.length, orders: db.orders.length,
      customerMemories: Object.keys(db.customerMemory).length, pendingFollowups: Object.values(db.scheduledFollowups).filter(x => x && x.status === 'PENDING').length,
      pendingQuickFollowups: Object.values(db.quickFollowups || {}).filter(x => x && x.status === 'PENDING').length,
      timestamp: new Date().toISOString()
    });
  });
  app.get('/api/catalog/media-status', (req, res) => res.json({ success: true, products: ctx.getProducts().map(p => ({ id: p.id, name: p.name, images: ctx.getProductMediaUrls(p, 'images').length, videos: ctx.getProductMediaUrls(p, 'videos').length })) }));
  app.get('/api/settings', (req, res) => res.json({
    success: true,
    settings: {
      draftMode: ctx.isDraftMode(),
      rolloutPercent: ctx.getRolloutPercent(),
      twoStageAi: config.TWO_STAGE_AI,
      sttProvider: config.STT_PROVIDER,
      selfLearning: typeof ctx.isSelfLearningEnabled === 'function' ? ctx.isSelfLearningEnabled() : true,
      suggestionsEnabled: typeof ctx.isSuggestionsEnabled === 'function' ? ctx.isSuggestionsEnabled() : !!config.SUGGESTIONS_ENABLED
    }
  }));
  app.put('/api/settings', (req, res) => {
    const db = ctx.getDb(); db.settings = db.settings && typeof db.settings === 'object' ? db.settings : {};
    if (typeof req.body?.draftMode === 'boolean') db.settings.draftMode = req.body.draftMode;
    if (typeof req.body?.selfLearning === 'boolean') db.settings.selfLearning = req.body.selfLearning;
    if (typeof req.body?.suggestionsEnabled === 'boolean') db.settings.suggestionsEnabled = req.body.suggestionsEnabled;
    if (req.body?.rolloutPercent !== undefined) {
      const n = Number(req.body.rolloutPercent);
      if (!Number.isFinite(n) || n < 0 || n > 100) return res.status(400).json({ success: false, message: 'rolloutPercent must be 0-100' });
      db.settings.rolloutPercent = n;
    }
    ctx.saveStorage();
    res.json({
      success: true,
      settings: {
        draftMode: ctx.isDraftMode(),
        rolloutPercent: ctx.getRolloutPercent(),
        selfLearning: typeof ctx.isSelfLearningEnabled === 'function' ? ctx.isSelfLearningEnabled() : true,
        suggestionsEnabled: typeof ctx.isSuggestionsEnabled === 'function' ? ctx.isSuggestionsEnabled() : !!config.SUGGESTIONS_ENABLED
      }
    });
  });
  app.get('/api/drafts', (req, res) => { const s = req.query.status ? String(req.query.status) : 'PENDING'; const list = (ctx.getDb().pendingDrafts || []).filter(d => d.status === s); res.json({ success: true, total: list.length, data: list }); });
  app.post('/api/drafts/:id/approve', async (req, res) => {
    const db = ctx.getDb(), d = (db.pendingDrafts || []).find(x => x.id === req.params.id);
    if (!d || d.status !== 'PENDING') return res.status(404).json({ success: false, message: 'Draft not found or already handled' });
    const finalText = String(req.body?.text || d.text).trim();
    if (!(await ctx.sendFacebookMessage(d.senderId, finalText))) return res.status(500).json({ success: false, message: 'Send failed' });
    d.status = 'SENT'; d.sentText = finalText;
    if (req.body?.learn === true) {
      const lastQuestion = [...ctx.getHistory(d.senderId)].reverse().find(h => h.role === 'user')?.text || '';
      if (typeof ctx.learnFromInteraction === 'function') {
        ctx.learnFromInteraction({ senderId: d.senderId, question: lastQuestion, answer: finalText, source: 'admin_reply' });
      }
    }
    ctx.saveStorage(); res.json({ success: true });
  });
  app.post('/api/drafts/:id/reject', (req, res) => { const d = (ctx.getDb().pendingDrafts || []).find(x => x.id === req.params.id); if (!d || d.status !== 'PENDING') return res.status(404).json({ success: false, message: 'Draft not found' }); d.status = 'REJECTED'; ctx.saveStorage(); res.json({ success: true }); });
  app.get('/api/learned', (req, res) => { const list = ctx.getDb().learnedExamples || []; res.json({ success: true, total: list.length, selfLearning: typeof ctx.isSelfLearningEnabled === 'function' ? ctx.isSelfLearningEnabled() : true, data: list }); });
  app.post('/api/learned', (req, res) => {
    const q = String(req.body?.question || '').trim(), a = String(req.body?.answer || '').trim();
    if (!q || !a) return res.status(400).json({ success: false, message: 'question and answer are required' });
    if (typeof ctx.learnFromInteraction === 'function') {
      const saved = ctx.learnFromInteraction({ question: q, answer: a, source: 'manual', product: req.body?.productId ? ctx.getProducts().find(p => String(p.id) === String(req.body.productId)) : null, category: req.body?.category || null });
      if (!saved) return res.status(400).json({ success: false, message: 'Answer must be grounded in current catalog products/FAQs' });
      return res.status(201).json({ success: true, entry: saved });
    }
    const db = ctx.getDb();
    db.learnedExamples = Array.isArray(db.learnedExamples) ? db.learnedExamples : [];
    db.learnedExamples.push({ question: q, answer: a, at: new Date().toISOString() });
    if (db.learnedExamples.length > 250) db.learnedExamples.splice(0, db.learnedExamples.length - 250);
    ctx.saveStorage(); res.status(201).json({ success: true });
  });
  app.delete('/api/learned/:index', (req, res) => { const db = ctx.getDb(), i = Number(req.params.index); if (!Array.isArray(db.learnedExamples) || !Number.isInteger(i) || i < 0 || i >= db.learnedExamples.length) return res.status(404).json({ success: false, message: 'Not found' }); db.learnedExamples.splice(i, 1); ctx.saveStorage(); res.json({ success: true }); });
  app.get('/api/conversations/:senderId', (req, res) => {
    const id = String(req.params.senderId), since = req.query.since ? new Date(String(req.query.since)).getTime() : 0, limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500), db = ctx.getDb();
    const list = db.messages.filter(m => String(m.senderId) === id && new Date(m.timestamp).getTime() > since).slice(-limit);
    const topic = ctx.getCurrentTopic(id);
    res.json({ success: true, senderId: id, takeover: ctx.getTakeoverState(id), activeProduct: topic.product ? topic.product.name : null, activeCategory: topic.category, pendingDrafts: (db.pendingDrafts || []).filter(d => d.senderId === id && d.status === 'PENDING'), messages: list });
  });
  app.get('/api/reports/daily', (req, res) => res.json({ success: true, report: buildDailyReport(req.query.date ? String(req.query.date) : null) }));
  app.get('/api/failures', (req, res) => { const list = (ctx.getDb().failedTurns || []).filter(f => !f.reviewed); res.json({ success: true, total: list.length, data: list }); });
  app.post('/api/failures/mark-reviewed', (req, res) => { for (const f of ctx.getDb().failedTurns || []) f.reviewed = true; ctx.saveStorage(); res.json({ success: true }); });
  app.get('/api/audit', (req, res) => { const limit = Math.min(Math.max(Number(req.query.limit) || 200, 1), 2000); res.json({ success: true, data: (ctx.getDb().auditLog || []).slice(-limit).reverse() }); });
  app.post('/api/eval/run', async (req, res) => {
    const cases = Array.isArray(req.body?.cases) ? req.body.cases : [];
    if (!cases.length) return res.status(400).json({ success: false, message: 'cases array is required' });
    const results = await ctx.runEvalCases(cases);
    const passed = results.filter(r => r.pass).length;
    res.json({ success: true, total: results.length, passed, failed: results.length - passed, results });
  });

  return { loadLocalCatalog, pullCatalogFromGitHub, startCatalogAutoRefresh, ensureMessengerWebhookSubscriptions, auditAppend };
};
