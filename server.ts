import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import type { Request, Response } from 'express';
import fs from 'fs';
import nodemailer from 'nodemailer';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { DEFAULT_PRODUCTS, DEFAULT_STORE_SETTINGS } from './src/data/defaultCatalog.ts';
import type {
  CoinAccount,
  CoinTransaction,
  DailyRateSheet,
  FestivalOffer,
  Order,
  OrderItem,
  OrderStatus,
  Product,
  StoreData,
  StoreSettings,
} from './src/types/store.ts';
import {
  getDefaultCustomOption,
  getFilledCustomOptions,
  sanitizeCustomOptions,
} from './src/utils/customOptions.ts';
import {
  applyDailyRateSheetToProducts,
  getTodayDateKey,
  isValidDateKey,
  mergeDailyRatesMaps,
  sanitizeDailyRateSheet,
  sanitizeDailyRatesMap,
  snapshotProductsToDailyRateSheet,
} from './src/utils/dailyRates.ts';
import {
  computeDiscountedPrice,
  doesOfferApplyToProduct,
  isOfferActiveOnDate,
  sanitizeFestivalOffer,
} from './src/utils/festivalOffer.ts';
import {
  getIstShortDateStamp,
  isValidSmallTokriOrderId,
} from './src/utils/orderId.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Render free instances have ephemeral storage. Set STORE_DATA_DIR to a persistent disk path
// (or migrate store data to Firestore) before relying on server-side order history.
const DATA_DIR = path.resolve(process.env.STORE_DATA_DIR || path.join(__dirname, 'data'));
const STORE_FILE = path.join(DATA_DIR, 'store.json');
const OWNER_EMAIL = (process.env.OWNER_EMAIL || '8577959487veeru@gmail.com').trim().toLowerCase();
const SESSION_SIGNING_SECRET =
  process.env.OWNER_SESSION_SECRET || crypto.randomBytes(32).toString('hex');

const FIREBASE_CONFIG = (() => {
  try {
    const cfgPath = path.resolve(__dirname, 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as {
        apiKey?: string;
        projectId?: string;
        firestoreDatabaseId?: string;
      };
      return {
        apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey.trim() : '',
        projectId: typeof parsed.projectId === 'string' ? parsed.projectId.trim() : '',
        databaseId:
          typeof parsed.firestoreDatabaseId === 'string' && parsed.firestoreDatabaseId.trim()
            ? parsed.firestoreDatabaseId.trim()
            : '(default)',
      };
    }
  } catch {
    // ignore missing config
  }
  return { apiKey: '', projectId: '', databaseId: '(default)' };
})();

const FIREBASE_WEB_API_KEY = FIREBASE_CONFIG.apiKey;
const DEFAULT_PRODUCT_ORDER = new Map(DEFAULT_PRODUCTS.map((p, idx) => [p.id, idx]));

let lastLocalCatalogWriteAt = 0;
let lastCloudSyncCheckAt = 0;

function decodeFirestoreValue(val: unknown): unknown {
  if (!val || typeof val !== 'object') return undefined;
  const v = val as Record<string, unknown>;
  if (typeof v.stringValue === 'string') return v.stringValue;
  if (typeof v.booleanValue === 'boolean') return v.booleanValue;
  if (v.integerValue !== undefined) return Number(v.integerValue);
  if (v.doubleValue !== undefined) return Number(v.doubleValue);
  if (typeof v.timestampValue === 'string') return v.timestampValue;
  if (v.nullValue !== undefined) return null;
  if (v.arrayValue && typeof v.arrayValue === 'object') {
    const arr = (v.arrayValue as { values?: unknown[] }).values;
    return Array.isArray(arr) ? arr.map((item) => decodeFirestoreValue(item)).filter((x) => x !== undefined) : [];
  }
  if (v.mapValue && typeof v.mapValue === 'object') {
    const mapFields = (v.mapValue as { fields?: Record<string, unknown> }).fields;
    return decodeFirestoreFields(mapFields);
  }
  return undefined;
}

function decodeFirestoreFields(fields: Record<string, unknown> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!fields) return out;
  for (const [k, rawVal] of Object.entries(fields)) {
    const decoded = decodeFirestoreValue(rawVal);
    if (decoded !== undefined) out[k] = decoded;
  }
  return out;
}

async function syncStoreWithFirestore(force = false): Promise<void> {
  if (!FIREBASE_CONFIG.projectId || !FIREBASE_CONFIG.apiKey) return;
  const now = Date.now();
  if (!force && now - lastCloudSyncCheckAt < 4000) return;
  lastCloudSyncCheckAt = now;

  const baseUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    FIREBASE_CONFIG.projectId
  )}/databases/${encodeURIComponent(FIREBASE_CONFIG.databaseId)}/documents`;
  const keyParam = `key=${encodeURIComponent(FIREBASE_CONFIG.apiKey)}`;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    const [prodRes, setRes, dailyRes, offerRes] = await Promise.all([
      fetch(`${baseUrl}/products?pageSize=300&${keyParam}`, { signal: controller.signal }),
      fetch(`${baseUrl}/store/settings?${keyParam}`, { signal: controller.signal }),
      fetch(`${baseUrl}/dailyRates?pageSize=120&${keyParam}`, { signal: controller.signal }),
      fetch(`${baseUrl}/offers/active?${keyParam}`, { signal: controller.signal }),
    ]);
    clearTimeout(timer);

    const store = ensureStoreData();
    let changed = false;

    if (prodRes.ok) {
      const prodJson = (await prodRes.json()) as {
        documents?: Array<{ name?: string; fields?: Record<string, unknown> }>;
      };
      const docs = Array.isArray(prodJson.documents) ? prodJson.documents : [];
      if (docs.length > 0) {
        let maxUpdatedMs = 0;
        const parsedProducts: Product[] = [];
        for (const d of docs) {
          const docId = typeof d.name === 'string' ? d.name.split('/').pop() || '' : '';
          const raw = decodeFirestoreFields(d.fields);
          const name = typeof raw.name === 'string' ? raw.name.trim() : '';
          if (!name) continue;
          if (typeof raw.updatedAt === 'string') {
            const ts = Date.parse(raw.updatedAt);
            if (!Number.isNaN(ts) && ts > maxUpdatedMs) maxUpdatedMs = ts;
          }
          const cat = String(raw.category || 'daily-veg');
          const category: Product['category'] =
            cat === 'daily-veg' ||
            cat === 'leafy-herbs' ||
            cat === 'seasonal-veg' ||
            cat === 'indian-fruits'
              ? cat
              : 'daily-veg';
          const customOptions = sanitizeCustomOptions(raw.customOptions);
          parsedProducts.push({
            id: typeof raw.id === 'string' && raw.id ? raw.id : docId,
            name: name.slice(0, 120),
            hindiName: typeof raw.hindiName === 'string' ? raw.hindiName.slice(0, 120) : '',
            category,
            unit: typeof raw.unit === 'string' && raw.unit ? raw.unit.slice(0, 40) : '500 g',
            price: Math.max(1, Math.min(1000000, Math.round(Number(raw.price) || 10))),
            mrp: Math.max(1, Math.min(1000000, Math.round(Number(raw.mrp) || Number(raw.price) || 10))),
            coins: Math.max(0, Math.round(Number(raw.coins) || 0)),
            inStock: Boolean(raw.inStock),
            codEnabled: raw.codEnabled !== false,
            illustrationKey:
              typeof raw.illustrationKey === 'string' && raw.illustrationKey
                ? raw.illustrationKey.slice(0, 64)
                : 'tomato',
            customImage:
              typeof raw.customImage === 'string' && raw.customImage.length > 0
                ? raw.customImage.slice(0, 350000)
                : undefined,
            customOptions: customOptions.length > 0 ? customOptions : undefined,
          });
        }
        if (
          parsedProducts.length > 0 &&
          (lastLocalCatalogWriteAt === 0 || maxUpdatedMs > lastLocalCatalogWriteAt)
        ) {
          parsedProducts.sort((a, b) => {
            const idxA = DEFAULT_PRODUCT_ORDER.get(a.id);
            const idxB = DEFAULT_PRODUCT_ORDER.get(b.id);
            if (idxA !== undefined && idxB !== undefined) return idxA - idxB;
            if (idxA !== undefined) return 1;
            if (idxB !== undefined) return -1;
            return a.name.localeCompare(b.name);
          });
          store.products = parsedProducts;
          changed = true;
        }
      }
    }

    if (setRes.ok) {
      const setJson = (await setRes.json()) as { fields?: Record<string, unknown> };
      const raw = decodeFirestoreFields(setJson.fields);
      const settingsUpdatedMs =
        typeof raw.updatedAt === 'string' ? Date.parse(raw.updatedAt) : 0;
      if (
        typeof raw.storeName === 'string' &&
        (lastLocalCatalogWriteAt === 0 ||
          (!Number.isNaN(settingsUpdatedMs) && settingsUpdatedMs > lastLocalCatalogWriteAt))
      ) {
        const incomingStoreName = String(raw.storeName || store.settings.storeName).trim();
        const lowerIncomingName = incomingStoreName.toLowerCase();
        store.settings = {
          ...store.settings,
          storeName:
            lowerIncomingName.includes('vervora') || lowerIncomingName.includes('tazvyro')
              ? 'SmallTokri'
              : incomingStoreName.slice(0, 60),
          tagline: typeof raw.tagline === 'string' ? raw.tagline.slice(0, 160) : store.settings.tagline,
          bannerMessage:
            typeof raw.bannerMessage === 'string'
              ? raw.bannerMessage.slice(0, 220)
              : store.settings.bannerMessage,
          deliveryHub:
            typeof raw.deliveryHub === 'string'
              ? raw.deliveryHub.slice(0, 80)
              : store.settings.deliveryHub,
          maxRadiusKm:
            typeof raw.maxRadiusKm === 'number' ? raw.maxRadiusKm : store.settings.maxRadiusKm,
          freeDeliveryThreshold:
            typeof raw.freeDeliveryThreshold === 'number'
              ? raw.freeDeliveryThreshold
              : store.settings.freeDeliveryThreshold,
          deliveryChargeBelowThreshold:
            typeof raw.deliveryChargeBelowThreshold === 'number'
              ? raw.deliveryChargeBelowThreshold
              : store.settings.deliveryChargeBelowThreshold,
          whatsappNumber:
            typeof raw.whatsappNumber === 'string'
              ? raw.whatsappNumber.slice(0, 15)
              : store.settings.whatsappNumber,
          upiId: typeof raw.upiId === 'string' ? raw.upiId.slice(0, 80) : store.settings.upiId,
          storeOpen:
            typeof raw.storeOpen === 'boolean' ? raw.storeOpen : store.settings.storeOpen,
          codEnabled:
            typeof raw.codEnabled === 'boolean' ? raw.codEnabled : store.settings.codEnabled,
          merchantUpiLock:
            typeof raw.merchantUpiLock === 'boolean'
              ? raw.merchantUpiLock
              : store.settings.merchantUpiLock,
          customQrImage:
            typeof raw.customQrImage === 'string'
              ? raw.customQrImage.slice(0, 350000)
              : undefined,
          ownerPin: '',
        };
        changed = true;
      }
    }

    if (dailyRes.ok) {
      const dailyJson = (await dailyRes.json()) as {
        documents?: Array<{ name?: string; fields?: Record<string, unknown> }>;
      };
      const docs = Array.isArray(dailyJson.documents) ? dailyJson.documents : [];
      if (docs.length > 0) {
        const cloudDailyRates: Record<string, DailyRateSheet> = {};
        let maxDailyMs = 0;
        for (const d of docs) {
          const docId = typeof d.name === 'string' ? d.name.split('/').pop() || '' : '';
          const raw = decodeFirestoreFields(d.fields);
          const sheet = sanitizeDailyRateSheet(raw, docId);
          if (sheet) {
            cloudDailyRates[sheet.date] = sheet;
            const ts = Date.parse(sheet.updatedAt);
            if (!Number.isNaN(ts) && ts > maxDailyMs) maxDailyMs = ts;
          }
        }
        if (
          Object.keys(cloudDailyRates).length > 0 &&
          (lastLocalCatalogWriteAt === 0 || maxDailyMs > lastLocalCatalogWriteAt)
        ) {
          store.dailyRates = mergeDailyRatesMaps(store.dailyRates, cloudDailyRates);
          changed = true;
        }
      }
    }

    if (offerRes.ok) {
      const offerJson = (await offerRes.json()) as { fields?: Record<string, unknown> };
      const rawOffer = decodeFirestoreFields(offerJson.fields);
      const offerUpdatedMs =
        typeof rawOffer.updatedAt === 'string' ? Date.parse(rawOffer.updatedAt) : 0;
      if (
        lastLocalCatalogWriteAt === 0 ||
        (!Number.isNaN(offerUpdatedMs) && offerUpdatedMs > lastLocalCatalogWriteAt)
      ) {
        const sanitizedOffer = sanitizeFestivalOffer(rawOffer);
        if (sanitizedOffer) {
          store.festivalOffer = sanitizedOffer;
          changed = true;
        }
      }
    }

    if (changed) {
      saveStoreData(store);
    }
  } catch {
    // Offline or empty Firestore — keep local store.json safely
  }
}

function getEffectiveProductsForToday(store: StoreData, todayKey: string): Product[] {
  const todaySheet = store.dailyRates?.[todayKey];
  if (!todaySheet) return store.products;
  return applyDailyRateSheetToProducts(store.products, todaySheet);
}

function withServerPin(settings: StoreSettings): StoreSettings {
  return {
    ...settings,
    ownerPin: '',
  };
}

function ensureStoreData(): StoreData {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(STORE_FILE)) {
    const initial: StoreData = {
      products: DEFAULT_PRODUCTS.map((p) => ({
        ...p,
        codEnabled: p.codEnabled !== false,
        coins: Math.max(0, Math.round(Number(p.coins) || 0)),
      })),
      settings: withServerPin(DEFAULT_STORE_SETTINGS),
      orders: [],
      customers: [],
      coinAccounts: {},
      deletedOrderIds: [],
      lastOrderSeq: 1000,
      usedOrderIds: [],
      dailyRates: {},
      festivalOffer: null,
    };
    fs.writeFileSync(STORE_FILE, JSON.stringify(initial, null, 2), 'utf-8');
    return initial;
  }
  try {
    const raw = fs.readFileSync(STORE_FILE, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<StoreData>;
    const mergedSettings: StoreSettings = withServerPin(
      parsed.settings
        ? { ...DEFAULT_STORE_SETTINGS, ...parsed.settings }
        : DEFAULT_STORE_SETTINGS
    );
    const lowerName = mergedSettings.storeName.trim().toLowerCase();
    if (lowerName.includes('tazvyro') || lowerName.includes('vervora')) {
      mergedSettings.storeName = 'SmallTokri';
    }
    const existingOrders = Array.isArray(parsed.orders) ? parsed.orders : [];
    const existingDeletedIds = Array.isArray(parsed.deletedOrderIds)
      ? parsed.deletedOrderIds
      : [];
    const existingUsedIds = Array.isArray(parsed.usedOrderIds) ? parsed.usedOrderIds : [];
    const combinedUsedIds = Array.from(
      new Set([
        ...existingUsedIds,
        ...existingOrders.map((o) => o?.id).filter((id): id is string => typeof id === 'string' && id.length > 0),
        ...existingDeletedIds.filter((id): id is string => typeof id === 'string' && id.length > 0),
      ])
    ).slice(0, 10000);
    return {
      products:
        Array.isArray(parsed.products) && parsed.products.length > 0
          ? parsed.products.map((p) => ({
              ...p,
              codEnabled: p.codEnabled !== false,
              coins: Math.max(0, Math.round(Number(p.coins) || 0)),
            }))
          : DEFAULT_PRODUCTS.map((p) => ({
              ...p,
              codEnabled: p.codEnabled !== false,
              coins: Math.max(0, Math.round(Number(p.coins) || 0)),
            })),
      settings: mergedSettings,
      orders: existingOrders,
      customers: Array.isArray(parsed.customers) ? parsed.customers : [],
      coinAccounts:
        parsed.coinAccounts && typeof parsed.coinAccounts === 'object'
          ? parsed.coinAccounts
          : {},
      deletedOrderIds: existingDeletedIds,
      lastOrderSeq:
        typeof parsed.lastOrderSeq === 'number' && Number.isFinite(parsed.lastOrderSeq)
          ? Math.max(1000, Math.floor(parsed.lastOrderSeq))
          : 1000 + existingOrders.length,
      usedOrderIds: combinedUsedIds,
      dailyRates: sanitizeDailyRatesMap(parsed.dailyRates),
      festivalOffer: sanitizeFestivalOffer(parsed.festivalOffer),
    };
  } catch {
    return {
      products: DEFAULT_PRODUCTS.map((p) => ({
        ...p,
        codEnabled: p.codEnabled !== false,
        coins: Math.max(0, Math.round(Number(p.coins) || 0)),
      })),
      settings: withServerPin(DEFAULT_STORE_SETTINGS),
      orders: [],
      customers: [],
      coinAccounts: {},
      deletedOrderIds: [],
      lastOrderSeq: 1000,
      usedOrderIds: [],
      dailyRates: {},
      festivalOffer: null,
    };
  }
}

function saveStoreData(data: StoreData): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  fs.writeFileSync(STORE_FILE, JSON.stringify(data, null, 2), 'utf-8');
}

function allocateUniqueServerOrderId(store: StoreData, preferredClientOrderId?: unknown): string {
  const usedSet = new Set<string>();
  for (const id of store.usedOrderIds || []) {
    if (typeof id === 'string' && id.trim()) usedSet.add(id.trim().toUpperCase());
  }
  for (const ord of store.orders || []) {
    if (ord && typeof ord.id === 'string' && ord.id.trim()) {
      usedSet.add(ord.id.trim().toUpperCase());
    }
  }
  for (const id of store.deletedOrderIds || []) {
    if (typeof id === 'string' && id.trim()) usedSet.add(id.trim().toUpperCase());
  }

  let seq = Math.max(1000, Math.floor(Number(store.lastOrderSeq) || 1000), 1000 + usedSet.size);
  seq += 1;
  store.lastOrderSeq = seq;

  if (isValidSmallTokriOrderId(preferredClientOrderId)) {
    const cleanClient = preferredClientOrderId.trim().toUpperCase();
    if (!usedSet.has(cleanClient)) {
      store.usedOrderIds = [cleanClient, ...(store.usedOrderIds || [])].slice(0, 10000);
      return cleanClient;
    }
  }

  const dateStamp = getIstShortDateStamp();
  let candidate = '';
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const rand3 = String(crypto.randomInt(100, 1000));
    candidate = `ST-${dateStamp}-${seq}${rand3}`;
    if (!usedSet.has(candidate.toUpperCase())) {
      break;
    }
    seq += 1;
    store.lastOrderSeq = seq;
  }
  if (!candidate || usedSet.has(candidate.toUpperCase())) {
    candidate = `ST-${dateStamp}-${seq}${crypto.randomInt(1000, 9999)}`;
  }

  store.usedOrderIds = [candidate, ...(store.usedOrderIds || [])].slice(0, 10000);
  return candidate;
}

function constantTimeMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

interface PendingOtpState {
  email: string;
  otpHash: string;
  salt: string;
  expiresAt: number;
  requestedAt: number;
  attempts: number;
}

let pendingOwnerOtp: PendingOtpState | null = null;

function hashOtp(salt: string, otp: string): string {
  return crypto.createHash('sha256').update(`${salt}:${otp}`).digest('hex');
}

function createOwnerSessionToken(email: string): string {
  const payloadObj = {
    email: email.toLowerCase(),
    exp: Date.now() + 12 * 60 * 60 * 1000, // 12 hours
    nonce: crypto.randomBytes(8).toString('hex'),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SIGNING_SECRET)
    .update(payloadB64)
    .digest('base64url');
  return `vfo.${payloadB64}.${sig}`;
}

function verifyOwnerSessionToken(token: string): boolean {
  if (!token.startsWith('vfo.')) return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const payloadB64 = parts[1];
  const sig = parts[2];
  const expectedSig = crypto
    .createHmac('sha256', SESSION_SIGNING_SECRET)
    .update(payloadB64)
    .digest('base64url');
  if (!constantTimeMatch(sig, expectedSig)) return false;
  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf-8')) as {
      email?: string;
      exp?: number;
    };
    if (!parsed || typeof parsed.email !== 'string' || typeof parsed.exp !== 'number') {
      return false;
    }
    if (Date.now() > parsed.exp) return false;
    return parsed.email.toLowerCase() === OWNER_EMAIL;
  } catch {
    return false;
  }
}

async function verifyFirebaseOwnerIdToken(idToken: string): Promise<{ ok: boolean; email?: string }> {
  if (!idToken || !FIREBASE_WEB_API_KEY) return { ok: false };
  try {
    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(FIREBASE_WEB_API_KEY)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      }
    );
    if (!res.ok) return { ok: false };
    const data = (await res.json()) as {
      users?: Array<{ email?: string; emailVerified?: boolean }>;
    };
    const user = Array.isArray(data.users) ? data.users[0] : undefined;
    const email = typeof user?.email === 'string' ? user.email.trim().toLowerCase() : '';
    if (email === OWNER_EMAIL && user?.emailVerified === true) {
      return { ok: true, email };
    }
    return { ok: false };
  } catch {
    return { ok: false };
  }
}

async function verifyOwnerRequest(req: Request): Promise<boolean> {
  const authHeader = req.header('authorization') || '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!bearer) return false;
  if (verifyOwnerSessionToken(bearer)) return true;
  if (bearer.split('.').length === 3) {
    const fb = await verifyFirebaseOwnerIdToken(bearer);
    return fb.ok;
  }
  return false;
}

function isEmailOtpTransportConfigured(): boolean {
  return Boolean(process.env.OWNER_SMTP_PASS?.trim() || process.env.RESEND_API_KEY?.trim());
}

async function sendOwnerOtpEmail(toEmail: string, otpCode: string): Promise<void> {
  const subject = `SmallTokri Owner Login OTP: ${otpCode}`;
  const textBody = `Aapka SmallTokri Owner Login OTP hai: ${otpCode}\n\nYe OTP 5 minute tak valid rahega. Kisi ke saath share na karein.`;
  const htmlBody = `<div style="font-family:sans-serif;padding:16px;border:1px solid #d4dbd0;border-radius:10px;max-width:420px;">
    <h2 style="color:#0b4725;margin:0 0 8px;">SmallTokri · Owner Login OTP</h2>
    <p style="font-size:14px;color:#141a15;">Owner Dashboard kholne aur rate badalne ke liye neeche diya 6-ank ka OTP daalein:</p>
    <div style="font-size:28px;font-weight:bold;letter-spacing:6px;color:#0b4725;background:#ecf8ee;padding:12px 16px;border-radius:8px;text-align:center;margin:12px 0;">${otpCode}</div>
    <p style="font-size:12px;color:#536055;">Ye OTP 5 minute me expire ho jayega. Kripya ise kisi grahak ko na batayein.</p>
  </div>`;

  const smtpPass = process.env.OWNER_SMTP_PASS?.trim();
  const smtpUser = (process.env.OWNER_SMTP_USER || OWNER_EMAIL).trim();
  if (smtpPass) {
    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: {
        user: smtpUser,
        pass: smtpPass,
      },
    });
    await transporter.sendMail({
      from: `SmallTokri <${smtpUser}>`,
      to: toEmail,
      subject,
      text: textBody,
      html: htmlBody,
    });
    return;
  }

  const resendKey = process.env.RESEND_API_KEY?.trim();
  if (resendKey) {
    const resp = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: 'SmallTokri <onboarding@resend.dev>',
        to: [toEmail],
        subject,
        text: textBody,
        html: htmlBody,
      }),
    });
    if (!resp.ok) {
      throw new Error(`Resend API error ${resp.status}`);
    }
    return;
  }

  throw new Error('No email OTP transport configured');
}

function normalizePhone(input: string): string {
  const digits = input.replace(/\D/g, '');
  if (digits.length > 10 && digits.startsWith('91')) {
    return digits.slice(-10);
  }
  return digits.slice(0, 10);
}

function getOrCreateCoinAccount(store: StoreData, phone: string): CoinAccount {
  if (!store.coinAccounts || typeof store.coinAccounts !== 'object') {
    store.coinAccounts = {};
  }
  const existing = store.coinAccounts[phone];
  if (existing) {
    if (!existing.coinToken) {
      existing.coinToken = crypto.randomBytes(16).toString('hex');
    }
    if (!Array.isArray(existing.transactions)) {
      existing.transactions = [];
    }
    return existing;
  }
  const created: CoinAccount = {
    phone,
    coinToken: crypto.randomBytes(16).toString('hex'),
    balance: 0,
    totalEarned: 0,
    totalUsed: 0,
    transactions: [],
    updatedAt: new Date().toISOString(),
  };
  store.coinAccounts[phone] = created;
  return created;
}

function verifyCustomerCoinAccess(
  store: StoreData,
  phone: string,
  coinToken: string,
  orderChecks: unknown
): boolean {
  const account = store.coinAccounts?.[phone];
  if (account?.coinToken && coinToken && constantTimeMatch(coinToken, account.coinToken)) {
    return true;
  }
  if (!Array.isArray(orderChecks)) return false;
  const orderMap = new Map(store.orders.map((o) => [o.id, o]));
  for (const chk of orderChecks.slice(0, 25)) {
    const c = chk as { id?: unknown; customerToken?: unknown };
    const id = typeof c?.id === 'string' ? c.id.trim() : '';
    const token = typeof c?.customerToken === 'string' ? c.customerToken.trim() : '';
    if (!id || !token) continue;
    const ord = orderMap.get(id);
    if (
      ord &&
      ord.customerPhone === phone &&
      ord.customerToken &&
      constantTimeMatch(token, ord.customerToken)
    ) {
      return true;
    }
  }
  return false;
}

function reverseOrderCoinsOnStore(store: StoreData, order: Order): void {
  if (order.coinsReversed) return;
  const used = Math.max(0, Math.round(Number(order.coinsUsed) || 0));
  const earned = Math.max(0, Math.round(Number(order.coinsEarned) || 0));
  if (used === 0 && earned === 0) {
    order.coinsReversed = true;
    return;
  }
  const acc = getOrCreateCoinAccount(store, order.customerPhone);
  const now = new Date().toISOString();
  if (used > 0) {
    acc.balance += used;
    acc.totalUsed = Math.max(0, acc.totalUsed - used);
    const refundTx: CoinTransaction = {
      id: `tx-refuse-${order.id}-${Date.now()}`,
      date: now,
      orderId: order.id,
      type: 'refunded',
      coins: used,
      note: `Order #${order.id} cancel hone par ${used} Coins wapas jama hue`,
    };
    acc.transactions = [refundTx, ...acc.transactions].slice(0, 100);
  }
  if (earned > 0) {
    acc.balance = Math.max(0, acc.balance - earned);
    acc.totalEarned = Math.max(0, acc.totalEarned - earned);
    const revTx: CoinTransaction = {
      id: `tx-revearn-${order.id}-${Date.now()}`,
      date: now,
      orderId: order.id,
      type: 'refunded',
      coins: earned,
      note: `Order #${order.id} cancel hone par ${earned} mile Coins wapas liye gaye`,
    };
    acc.transactions = [revTx, ...acc.transactions].slice(0, 100);
  }
  acc.updatedAt = now;
  order.coinsReversed = true;
}

function reapplyOrderCoinsOnStore(store: StoreData, order: Order): void {
  if (!order.coinsReversed) return;
  const used = Math.max(0, Math.round(Number(order.coinsUsed) || 0));
  const earned = Math.max(0, Math.round(Number(order.coinsEarned) || 0));
  const acc = getOrCreateCoinAccount(store, order.customerPhone);
  const now = new Date().toISOString();
  if (used > 0) {
    acc.balance = Math.max(0, acc.balance - used);
    acc.totalUsed += used;
  }
  if (earned > 0) {
    acc.balance += earned;
    acc.totalEarned += earned;
  }
  acc.updatedAt = now;
  order.coinsReversed = false;
}

async function startServer(): Promise<void> {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  app.use(express.json({ limit: '10mb' }));

  await syncStoreWithFirestore(true);

  // Public store catalog + non-sensitive settings + date-keyed Daily Rates
  app.get('/api/store', async (_req: Request, res: Response) => {
    await syncStoreWithFirestore(false);
    const store = ensureStoreData();
    const todayDateKey = getTodayDateKey();
    const effectiveProducts = getEffectiveProductsForToday(store, todayDateKey);
    const { ownerPin: _pin, ...publicSettings } = store.settings;
    res.json({
      products: effectiveProducts,
      settings: publicSettings,
      dailyRates: store.dailyRates || {},
      todayDateKey,
      festivalOffer: store.festivalOffer || null,
    });
  });

  // Public read of Daily Rate Sheets for Calendar
  app.get('/api/daily-rates', async (_req: Request, res: Response) => {
    await syncStoreWithFirestore(false);
    const store = ensureStoreData();
    res.json({
      ok: true,
      todayDateKey: getTodayDateKey(),
      dailyRates: store.dailyRates || {},
    });
  });

  // Save/update a specific date's Daily Rate Sheet (owner only; updates live products too if date == today)
  app.put('/api/daily-rates/:date', async (req: Request, res: Response) => {
    const authorized = await verifyOwnerRequest(req);
    if (!authorized) {
      res.status(401).json({ error: 'Unauthorized: Owner email verification required' });
      return;
    }
    const dateKey = String(req.params.date || '').trim();
    if (!isValidDateKey(dateKey)) {
      res.status(400).json({ error: 'Invalid date format (expected YYYY-MM-DD)' });
      return;
    }

    const store = ensureStoreData();
    const incomingSheet = req.body?.sheet ?? req.body;
    const sanitized = sanitizeDailyRateSheet(
      {
        ...(incomingSheet && typeof incomingSheet === 'object' ? incomingSheet : {}),
        date: dateKey,
        updatedAt: new Date().toISOString(),
      },
      dateKey
    );
    if (!sanitized) {
      res.status(400).json({ error: 'Invalid daily rate sheet items' });
      return;
    }

    if (!store.dailyRates || typeof store.dailyRates !== 'object') {
      store.dailyRates = {};
    }
    store.dailyRates[dateKey] = sanitized;

    const todayKey = getTodayDateKey();
    if (dateKey === todayKey) {
      store.products = applyDailyRateSheetToProducts(store.products, sanitized);
    }

    lastLocalCatalogWriteAt = Date.now();
    saveStoreData(store);
    res.json({
      ok: true,
      date: dateKey,
      todayDateKey: todayKey,
      sheet: sanitized,
      products: getEffectiveProductsForToday(store, todayKey),
      dailyRates: store.dailyRates,
    });
  });

  // Owner-only: fetch all customer orders (requires verified Owner session / Firebase ID token)
  app.get('/api/owner/orders', async (req: Request, res: Response) => {
    const authorized = await verifyOwnerRequest(req);
    if (!authorized) {
      res.status(401).json({ error: 'Unauthorized: Owner verification required' });
      return;
    }
    const store = ensureStoreData();
    res.json({
      ok: true,
      orders: store.orders,
      deletedOrderIds: store.deletedOrderIds || [],
    });
  });

  // Owner Auth Option 1: Request 6-digit OTP to Owner Email (8577959487veeru@gmail.com ONLY)
  app.post('/api/owner/email-otp/request', async (req: Request, res: Response) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (!email || email !== OWNER_EMAIL) {
      res.status(403).json({
        ok: false,
        error: `Sirf Owner Email (${OWNER_EMAIL}) par hi OTP bheja ja sakta hai. Grahak login nahi kar sakte!`,
      });
      return;
    }

    if (!isEmailOtpTransportConfigured()) {
      res.status(503).json({
        ok: false,
        emailNotConfigured: true,
        error:
          'Direct Email OTP ke liye Secrets me OWNER_SMTP_PASS (Gmail App Password) set nahi hai. Aap neeche Google Button se 8577959487veeru@gmail.com verify karke turant login kar sakte hain!',
      });
      return;
    }

    const now = Date.now();
    if (pendingOwnerOtp && now - pendingOwnerOtp.requestedAt < 20_000) {
      res.status(429).json({
        ok: false,
        error: 'Kripya 20 second baad naya OTP mangwayein.',
      });
      return;
    }

    const otpCode = String(crypto.randomInt(100000, 1000000));
    const salt = crypto.randomBytes(12).toString('hex');
    pendingOwnerOtp = {
      email: OWNER_EMAIL,
      otpHash: hashOtp(salt, otpCode),
      salt,
      expiresAt: now + 5 * 60 * 1000,
      requestedAt: now,
      attempts: 0,
    };

    try {
      await sendOwnerOtpEmail(OWNER_EMAIL, otpCode);
      res.json({
        ok: true,
        message: `6-ank ka OTP aapki email ${OWNER_EMAIL} par bhej diya gaya hai.`,
      });
    } catch {
      pendingOwnerOtp = null;
      res.status(500).json({
        ok: false,
        error:
          'Email OTP bhejne me dikkat aayi. Gmail App Password check karein ya Google Account button se login karein.',
      });
    }
  });

  // Owner Auth Option 1b: Verify 6-digit Email OTP and issue signed Owner session token
  app.post('/api/owner/email-otp/verify', (req: Request, res: Response) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const otp = typeof req.body?.otp === 'string' ? req.body.otp.replace(/\D/g, '').trim() : '';

    if (email !== OWNER_EMAIL) {
      res.status(403).json({
        ok: false,
        error: `Sirf Owner Email (${OWNER_EMAIL}) hi login kar sakte hain.`,
      });
      return;
    }
    if (!pendingOwnerOtp || Date.now() > pendingOwnerOtp.expiresAt) {
      pendingOwnerOtp = null;
      res.status(401).json({
        ok: false,
        error: 'OTP expire ho gaya hai ya bheja nahi gaya. Dobara OTP mangwayein.',
      });
      return;
    }
    if (pendingOwnerOtp.attempts >= 5) {
      pendingOwnerOtp = null;
      res.status(429).json({
        ok: false,
        error: 'Bahut zyada galat OTP daale gaye. Dobara naya OTP mangwayein.',
      });
      return;
    }
    pendingOwnerOtp.attempts += 1;

    const candidateHash = hashOtp(pendingOwnerOtp.salt, otp);
    if (otp.length !== 6 || !constantTimeMatch(candidateHash, pendingOwnerOtp.otpHash)) {
      res.status(401).json({
        ok: false,
        error: 'Galat OTP! Kripya apni email check karke sahi 6-ank ka OTP daalein.',
      });
      return;
    }

    pendingOwnerOtp = null;
    const ownerSessionToken = createOwnerSessionToken(OWNER_EMAIL);
    const store = ensureStoreData();
    const { ownerPin: _pin, ...publicSettings } = store.settings;
    res.json({
      ok: true,
      email: OWNER_EMAIL,
      ownerSessionToken,
      settings: publicSettings,
      orders: store.orders,
      deletedOrderIds: store.deletedOrderIds || [],
    });
  });

  // Owner Auth Option 2: Verify Firebase Auth ID Token (Google Sign-In with 8577959487veeru@gmail.com)
  app.post('/api/owner/firebase-verify', async (req: Request, res: Response) => {
    const idToken = typeof req.body?.idToken === 'string' ? req.body.idToken.trim() : '';
    const verified = await verifyFirebaseOwnerIdToken(idToken);
    if (!verified.ok || verified.email !== OWNER_EMAIL) {
      res.status(403).json({
        ok: false,
        error: `Access Denied! Sirf Owner email (${OWNER_EMAIL}) hi login kar sakte hain. Grahak Owner login nahi kar sakte.`,
      });
      return;
    }

    const ownerSessionToken = createOwnerSessionToken(OWNER_EMAIL);
    const store = ensureStoreData();
    const { ownerPin: _pin, ...publicSettings } = store.settings;
    res.json({
      ok: true,
      email: OWNER_EMAIL,
      ownerSessionToken,
      settings: publicSettings,
      orders: store.orders,
      deletedOrderIds: store.deletedOrderIds || [],
    });
  });

  // Update products (owner only)
  app.put('/api/store/products', async (req: Request, res: Response) => {
    const authorized = await verifyOwnerRequest(req);
    if (!authorized) {
      res.status(401).json({ error: 'Unauthorized: Owner email verification required' });
      return;
    }
    const store = ensureStoreData();
    const incomingProducts = req.body?.products;
    if (!Array.isArray(incomingProducts)) {
      res.status(400).json({ error: 'Invalid products payload' });
      return;
    }
    const sanitized: Product[] = incomingProducts
      .filter((p) => p && typeof p.name === 'string' && p.name.trim().length > 0)
      .map((p) => {
        const customOptions = sanitizeCustomOptions(p.customOptions);
        return {
          id: String(p.id || `item-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`),
          name: String(p.name).trim().slice(0, 120),
          hindiName: String(p.hindiName || '').trim().slice(0, 120),
          category:
            p.category === 'daily-veg' ||
            p.category === 'leafy-herbs' ||
            p.category === 'seasonal-veg' ||
            p.category === 'indian-fruits'
              ? p.category
              : 'daily-veg',
          unit: String(p.unit || '500 g').trim().slice(0, 40),
          price: Math.max(1, Math.min(1000000, Math.round(Number(p.price) || 10))),
          mrp: Math.max(1, Math.min(1000000, Math.round(Number(p.mrp) || Number(p.price) || 10))),
          coins: Math.max(0, Math.round(Number(p.coins) || 0)),
          inStock: Boolean(p.inStock),
          codEnabled: p.codEnabled !== false,
          illustrationKey: String(p.illustrationKey || 'tomato'),
          customImage:
            typeof p.customImage === 'string' &&
            (p.customImage.startsWith('data:image/') ||
              p.customImage.startsWith('/src/') ||
              p.customImage.startsWith('https://'))
              ? p.customImage.slice(0, 350000)
              : undefined,
          customOptions: customOptions.length > 0 ? customOptions : undefined,
          featured: Boolean(p.featured),
        };
      });

    store.products = sanitized;
    const todayKey = getTodayDateKey();
    if (store.dailyRates?.[todayKey]) {
      store.dailyRates[todayKey] = snapshotProductsToDailyRateSheet(
        todayKey,
        sanitized,
        store.dailyRates[todayKey].note
      );
    }
    lastLocalCatalogWriteAt = Date.now();
    saveStoreData(store);
    res.json({
      ok: true,
      products: store.products,
      dailyRates: store.dailyRates || {},
    });
  });

  // Update store settings (owner only)
  app.put('/api/store/settings', async (req: Request, res: Response) => {
    const authorized = await verifyOwnerRequest(req);
    if (!authorized) {
      res.status(401).json({ error: 'Unauthorized: Owner email verification required' });
      return;
    }
    const store = ensureStoreData();
    const incoming = req.body?.settings as Partial<StoreSettings> | undefined;
    if (!incoming || typeof incoming !== 'object') {
      res.status(400).json({ error: 'Invalid settings payload' });
      return;
    }
    const updated: StoreSettings = {
      storeName: String(incoming.storeName || store.settings.storeName).trim().slice(0, 60),
      tagline: String(incoming.tagline || store.settings.tagline).trim().slice(0, 160),
      bannerMessage: String(incoming.bannerMessage || store.settings.bannerMessage)
        .trim()
        .slice(0, 220),
      deliveryHub: String(incoming.deliveryHub || store.settings.deliveryHub)
        .trim()
        .slice(0, 80),
      maxRadiusKm: Math.max(1, Math.min(50, Number(incoming.maxRadiusKm) || 5)),
      freeDeliveryThreshold: Math.max(0, Math.round(Number(incoming.freeDeliveryThreshold) ?? 200)),
      deliveryChargeBelowThreshold: Math.max(
        0,
        Math.round(Number(incoming.deliveryChargeBelowThreshold) ?? 20)
      ),
      whatsappNumber: String(incoming.whatsappNumber || store.settings.whatsappNumber)
        .replace(/\D/g, '')
        .slice(0, 15),
      upiId: String(incoming.upiId || store.settings.upiId).trim().slice(0, 80),
      customQrImage:
        typeof incoming.customQrImage === 'string' &&
        (incoming.customQrImage.startsWith('data:image/') ||
          incoming.customQrImage.startsWith('/src/') ||
          incoming.customQrImage.startsWith('https://'))
          ? incoming.customQrImage.slice(0, 350000)
          : incoming.customQrImage === ''
            ? undefined
            : store.settings.customQrImage,
      merchantUpiLock:
        typeof incoming.merchantUpiLock === 'boolean'
          ? incoming.merchantUpiLock
          : Boolean(store.settings.merchantUpiLock),
      storeOpen:
        typeof incoming.storeOpen === 'boolean' ? incoming.storeOpen : store.settings.storeOpen,
      codEnabled:
        typeof incoming.codEnabled === 'boolean' ? incoming.codEnabled : store.settings.codEnabled,
      ownerPin: '',
    };

    store.settings = updated;
    lastLocalCatalogWriteAt = Date.now();
    saveStoreData(store);
    const { ownerPin: _pin, ...publicSettings } = updated;
    res.json({ ok: true, settings: publicSettings, fullSettings: publicSettings });
  });

  // Update or clear Festival Offer (owner only)
  app.put('/api/store/offer', async (req: Request, res: Response) => {
    const authorized = await verifyOwnerRequest(req);
    if (!authorized) {
      res.status(401).json({ error: 'Unauthorized: Owner email verification required' });
      return;
    }
    const store = ensureStoreData();
    const rawOffer = req.body?.offer;
    if (rawOffer === null) {
      store.festivalOffer = null;
      lastLocalCatalogWriteAt = Date.now();
      saveStoreData(store);
      res.json({ ok: true, festivalOffer: null });
      return;
    }

    const sanitized = sanitizeFestivalOffer({
      ...(rawOffer && typeof rawOffer === 'object' ? rawOffer : {}),
      updatedAt: new Date().toISOString(),
    });
    if (!sanitized) {
      res.status(400).json({ error: 'Invalid festival offer details (check Name, %, Dates).' });
      return;
    }

    store.festivalOffer = sanitized;
    lastLocalCatalogWriteAt = Date.now();
    saveStoreData(store);
    res.json({ ok: true, festivalOffer: sanitized });
  });

  // Privacy-safe per-customer Coin Account lookup (strictly verifies coinToken or customer's order token)
  app.post('/api/coins/my-account', (req: Request, res: Response) => {
    const store = ensureStoreData();
    const phone = normalizePhone(String(req.body?.phone || ''));
    const coinToken = typeof req.body?.coinToken === 'string' ? req.body.coinToken.trim() : '';
    const orderChecks = req.body?.orderChecks;

    if (phone.length < 10) {
      res.status(400).json({ ok: false, error: 'Valid 10-digit phone required' });
      return;
    }

    const account = store.coinAccounts?.[phone];
    if (!account) {
      res.json({ ok: true, account: null });
      return;
    }

    if (!verifyCustomerCoinAccess(store, phone, coinToken, orderChecks)) {
      res.json({ ok: true, account: null });
      return;
    }

    res.json({ ok: true, account });
  });

  // Place customer order (public)
  app.post('/api/orders', async (req: Request, res: Response) => {
    await syncStoreWithFirestore(false);
    const store = ensureStoreData();
    if (!store.settings.storeOpen) {
      res.status(400).json({ error: 'Store is currently closed for new orders.' });
      return;
    }

    const body = req.body || {};
    const customerName = String(body.customerName || '').trim();
    const customerPhone = normalizePhone(String(body.customerPhone || ''));
    const address = String(body.address || '').trim();
    const landmark = String(body.landmark || '').trim();
    const locationUrl =
      typeof body.locationUrl === 'string' && body.locationUrl.startsWith('https://')
        ? body.locationUrl.trim().slice(0, 220)
        : '';
    const distanceKm = Number(body.distanceKm);
    const requestedPayment = body.paymentMethod === 'UPI' ? 'UPI' : 'COD';
    const upiRef = typeof body.upiRef === 'string' ? body.upiRef.trim().slice(0, 60) : '';
    const requestedItems = Array.isArray(body.items) ? body.items : [];
    const requestedCoinsToUse = Math.max(0, Math.floor(Number(body.coinsToUse) || 0));
    const coinToken = typeof body.coinToken === 'string' ? body.coinToken.trim() : '';
    const orderChecks = body.orderChecks;

    if (!customerName || customerPhone.length < 10 || !address) {
      res.status(400).json({ error: 'Please fill Name, 10-digit Phone, and Delivery Address.' });
      return;
    }

    if (Number.isNaN(distanceKm) || distanceKm < 0 || distanceKm > store.settings.maxRadiusKm) {
      res.status(400).json({
        error: `Delivery is only available within ${store.settings.maxRadiusKm} km of ${store.settings.deliveryHub}.`,
      });
      return;
    }

    // Recompute prices and coins server-side from today's active catalog/bhav, custom option & active festival offer
    const todayKey = getTodayDateKey();
    const todayProducts = getEffectiveProductsForToday(store, todayKey);
    const activeOffer: FestivalOffer | null = isOfferActiveOnDate(store.festivalOffer, todayKey)
      ? store.festivalOffer
      : null;
    const catalogMap = new Map(todayProducts.map((p) => [p.id, p]));
    const verifiedItems: OrderItem[] = requestedItems
      .map((item: { productId?: string; quantity?: number; optionLabel?: string }): OrderItem | null => {
        const prod = item.productId ? catalogMap.get(item.productId) : undefined;
        const qty = Math.max(1, Math.min(99, Math.round(Number(item.quantity) || 0)));
        if (!prod || !prod.inStock || qty <= 0) return null;

        const customOptions = getFilledCustomOptions(prod);
        let unit = prod.unit;
        let price = prod.price;
        if (customOptions.length > 0) {
          const requestedLabel = typeof item.optionLabel === 'string' ? item.optionLabel.trim() : '';
          if (requestedLabel) {
            const matched = customOptions.find((o) => o.label === requestedLabel);
            if (!matched) return null;
            unit = matched.label;
            price = matched.price;
          } else {
            const lowestOpt = getDefaultCustomOption(customOptions) || customOptions[0];
            unit = lowestOpt.label;
            price = lowestOpt.price;
          }
        }

        if (activeOffer && doesOfferApplyToProduct(activeOffer, prod.id, todayKey)) {
          price = computeDiscountedPrice(price, activeOffer.discountPercent);
        }

        const coinsPerUnit = Math.max(0, Math.round(Number(prod.coins) || 0));
        return {
          productId: prod.id,
          name: prod.name,
          unit,
          price,
          quantity: qty,
          coinsPerUnit,
          earnedCoins: coinsPerUnit * qty,
        };
      })
      .filter((x: OrderItem | null): x is OrderItem => x !== null);

    if (verifiedItems.length === 0) {
      res.status(400).json({ error: 'Cart is empty or items are unavailable.' });
      return;
    }

    const hasCodDisabledItem = verifiedItems.some(
      (vi) => catalogMap.get(vi.productId)?.codEnabled === false
    );
    const effectiveCodAllowed = store.settings.codEnabled !== false && !hasCodDisabledItem;
    if (!effectiveCodAllowed && requestedPayment === 'COD') {
      res.status(400).json({
        error: hasCodDisabledItem
          ? 'Basket me kuch items par Cash on Delivery OFF hai. Kripya UPI se payment karein.'
          : 'Cash on Delivery abhi band hai. Kripya UPI se payment karein.',
      });
      return;
    }
    const paymentMethod = effectiveCodAllowed ? requestedPayment : 'UPI';
    const cleanUtr = upiRef.replace(/\D/g, '').slice(0, 12);

    const subtotal = verifiedItems.reduce(
      (sum: number, item: OrderItem) => sum + item.price * item.quantity,
      0
    );
    const deliveryFee =
      subtotal >= store.settings.freeDeliveryThreshold
        ? 0
        : store.settings.deliveryChargeBelowThreshold;
    const preDiscountTotal = subtotal + deliveryFee;

    const coinAccount = getOrCreateCoinAccount(store, customerPhone);
    let coinsUsed = 0;
    if (requestedCoinsToUse > 0) {
      const canSpendCoins = verifyCustomerCoinAccess(store, customerPhone, coinToken, orderChecks);
      if (!canSpendCoins) {
        res.status(403).json({
          error: 'Coins verify nahi ho paye. Kripya apne device se dubara try karein.',
        });
        return;
      }
      coinsUsed = Math.min(coinAccount.balance, preDiscountTotal, requestedCoinsToUse);
    }

    const coinDiscount = coinsUsed; // 1 Coin = ₹1 discount
    const total = Math.max(0, preDiscountTotal - coinDiscount);
    const coinsEarned = verifiedItems.reduce(
      (sum: number, item: OrderItem) => sum + Math.max(0, Number(item.earnedCoins) || 0),
      0
    );

    const now = new Date().toISOString();
    const orderId = allocateUniqueServerOrderId(store, body.clientOrderId);

    if (coinsUsed > 0) {
      coinAccount.balance = Math.max(0, coinAccount.balance - coinsUsed);
      coinAccount.totalUsed += coinsUsed;
      coinAccount.transactions = [
        {
          id: `tx-use-${orderId}`,
          date: now,
          orderId,
          type: 'used' as const,
          coins: coinsUsed,
          note: `Order #${orderId} me ₹${coinDiscount} discount ke liye use hue`,
        },
        ...coinAccount.transactions,
      ].slice(0, 100);
    }

    if (coinsEarned > 0) {
      coinAccount.balance += coinsEarned;
      coinAccount.totalEarned += coinsEarned;
      coinAccount.transactions = [
        {
          id: `tx-earn-${orderId}`,
          date: now,
          orderId,
          type: 'earned' as const,
          coins: coinsEarned,
          note: `Order #${orderId} par ${coinsEarned} Coins mile`,
        },
        ...coinAccount.transactions,
      ].slice(0, 100);
    }
    coinAccount.updatedAt = now;

    const newOrder: Order = {
      id: orderId,
      createdAt: now,
      customerName: customerName.slice(0, 80),
      customerPhone,
      address: address.slice(0, 220),
      landmark: landmark.slice(0, 120),
      locationUrl: locationUrl || undefined,
      distanceKm: Math.round(distanceKm * 10) / 10,
      paymentMethod,
      upiRef: paymentMethod === 'UPI' && cleanUtr ? cleanUtr : undefined,
      items: verifiedItems,
      subtotal,
      deliveryFee,
      coinsUsed,
      coinDiscount,
      coinsEarned,
      total,
      status: 'Pending',
      customerToken: crypto.randomBytes(12).toString('hex'),
    };

    store.orders = [newOrder, ...store.orders].slice(0, 1000);
    saveStoreData(store);

    res.status(201).json({ ok: true, order: newOrder, coinAccount });
  });

  // Privacy-safe sync for a customer's own orders ONLY (requires matching Order ID + Phone or customerToken)
  app.post('/api/orders/my-statuses', (req: Request, res: Response) => {
    const store = ensureStoreData();
    const checks = Array.isArray(req.body?.checks) ? req.body.checks.slice(0, 50) : [];
    const orderMap = new Map(store.orders.map((o) => [o.id, o]));
    const deletedSet = new Set(store.deletedOrderIds || []);
    const deletedIds: string[] = [];

    const statuses = checks
      .map((c: { id?: unknown; phone?: unknown; customerToken?: unknown }) => {
        const id = typeof c?.id === 'string' ? c.id.trim() : '';
        const phone = typeof c?.phone === 'string' ? normalizePhone(c.phone) : '';
        const token = typeof c?.customerToken === 'string' ? c.customerToken.trim() : '';
        if (!id) return null;
        if (deletedSet.has(id)) {
          deletedIds.push(id);
          return null;
        }
        const match = orderMap.get(id);
        if (!match) return null;
        const tokenMatch =
          Boolean(match.customerToken) &&
          Boolean(token) &&
          constantTimeMatch(token, match.customerToken!);
        const phoneMatch = phone.length === 10 && match.customerPhone === phone;
        if (!tokenMatch && !phoneMatch) return null;

        const { customerToken: _hidden, ...safeOrder } = match;
        return { id: match.id, status: match.status, order: safeOrder };
      })
      .filter(
        (
          x: { id: string; status: OrderStatus; order: Omit<Order, 'customerToken'> } | null
        ): x is { id: string; status: OrderStatus; order: Omit<Order, 'customerToken'> } =>
          x !== null
      );

    res.json({ ok: true, statuses, deletedIds });
  });

  // Update order status (owner only)
  app.patch('/api/orders/:id', async (req: Request, res: Response) => {
    const authorized = await verifyOwnerRequest(req);
    if (!authorized) {
      res.status(401).json({ error: 'Unauthorized: Owner email verification required' });
      return;
    }
    const store = ensureStoreData();
    const orderId = req.params.id;
    const status = req.body?.status as OrderStatus;
    const validStatuses: OrderStatus[] = [
      'Pending',
      'Confirmed',
      'Packing',
      'Out for Delivery',
      'Delivered',
      'Cancelled',
    ];
    if (!validStatuses.includes(status)) {
      res.status(400).json({ error: 'Invalid order status' });
      return;
    }
    const idx = store.orders.findIndex((o) => o.id === orderId);
    if (idx === -1) {
      res.status(404).json({ error: 'Order not found' });
      return;
    }
    const prevStatus = store.orders[idx].status;
    store.orders[idx] = { ...store.orders[idx], status };
    if (status === 'Cancelled' && prevStatus !== 'Cancelled') {
      reverseOrderCoinsOnStore(store, store.orders[idx]);
    } else if (status !== 'Cancelled' && prevStatus === 'Cancelled') {
      reapplyOrderCoinsOnStore(store, store.orders[idx]);
    }
    saveStoreData(store);
    res.json({ ok: true, order: store.orders[idx] });
  });

  // Full order edit (owner only): Naam, Mobile, Address, Items, Paisa (deliveryFee/total), Status
  app.put('/api/orders/:id', async (req: Request, res: Response) => {
    const authorized = await verifyOwnerRequest(req);
    if (!authorized) {
      res.status(401).json({ error: 'Unauthorized: Owner email verification required' });
      return;
    }
    const store = ensureStoreData();
    const orderId = req.params.id;
    const idx = store.orders.findIndex((o) => o.id === orderId);
    if (idx === -1) {
      res.status(404).json({ error: 'Order not found' });
      return;
    }
    const existing = store.orders[idx];
    const body = (req.body?.order || req.body || {}) as Partial<Order>;

    const customerName =
      typeof body.customerName === 'string' && body.customerName.trim()
        ? body.customerName.trim().slice(0, 80)
        : existing.customerName;
    const parsedPhone =
      typeof body.customerPhone === 'string' ? normalizePhone(body.customerPhone) : '';
    const customerPhone = parsedPhone.length >= 10 ? parsedPhone : existing.customerPhone;
    const address =
      typeof body.address === 'string' && body.address.trim()
        ? body.address.trim().slice(0, 220)
        : existing.address;
    const landmark =
      typeof body.landmark === 'string' ? body.landmark.trim().slice(0, 120) : existing.landmark;
    const distanceKm =
      typeof body.distanceKm === 'number' && Number.isFinite(body.distanceKm) && body.distanceKm >= 0
        ? Math.round(body.distanceKm * 10) / 10
        : existing.distanceKm;
    const paymentMethod: 'UPI' | 'COD' =
      body.paymentMethod === 'COD' || body.paymentMethod === 'UPI'
        ? body.paymentMethod
        : existing.paymentMethod;
    const upiRef =
      typeof body.upiRef === 'string' ? body.upiRef.trim().slice(0, 60) || undefined : existing.upiRef;

    const validStatuses: OrderStatus[] = [
      'Pending',
      'Confirmed',
      'Packing',
      'Out for Delivery',
      'Delivered',
      'Cancelled',
    ];
    const status: OrderStatus =
      body.status && validStatuses.includes(body.status) ? body.status : existing.status;

    const incomingItems = Array.isArray(body.items) ? body.items : existing.items;
    const items: OrderItem[] = incomingItems
      .filter((it) => it && typeof it.name === 'string' && it.name.trim().length > 0)
      .map((it, i) => ({
        productId: String(it.productId || `custom-item-${i}`),
        name: String(it.name).trim().slice(0, 120),
        unit: String(it.unit || '1 pc').trim().slice(0, 40),
        price: Math.max(0, Math.round(Number(it.price) || 0)),
        quantity: Math.max(1, Math.min(99, Math.round(Number(it.quantity) || 1))),
        coinsPerUnit: it.coinsPerUnit,
        earnedCoins: it.earnedCoins,
      }));

    if (items.length === 0) {
      res.status(400).json({ error: 'Order me kam se kam 1 item hona zaroori hai.' });
      return;
    }

    const subtotal = items.reduce((sum, it) => sum + it.price * it.quantity, 0);
    const deliveryFee =
      typeof body.deliveryFee === 'number' && Number.isFinite(body.deliveryFee) && body.deliveryFee >= 0
        ? Math.round(body.deliveryFee)
        : existing.deliveryFee;
    const coinDiscount = Math.max(0, Math.round(Number(existing.coinDiscount) || 0));
    const total =
      typeof body.total === 'number' && Number.isFinite(body.total) && body.total >= 0
        ? Math.round(body.total)
        : Math.max(0, subtotal + deliveryFee - coinDiscount);

    const updatedOrder: Order = {
      ...existing,
      customerName,
      customerPhone,
      address,
      landmark,
      distanceKm,
      paymentMethod,
      upiRef,
      items,
      subtotal,
      deliveryFee,
      total,
      status,
    };

    if (status === 'Cancelled' && existing.status !== 'Cancelled') {
      reverseOrderCoinsOnStore(store, updatedOrder);
    } else if (status !== 'Cancelled' && existing.status === 'Cancelled') {
      reapplyOrderCoinsOnStore(store, updatedOrder);
    }

    store.orders[idx] = updatedOrder;
    saveStoreData(store);
    res.json({ ok: true, order: updatedOrder });
  });

  // Permanently delete order (owner only) — removes forever from web & client caches
  app.delete('/api/orders/:id', async (req: Request, res: Response) => {
    const authorized = await verifyOwnerRequest(req);
    if (!authorized) {
      res.status(401).json({ error: 'Unauthorized: Owner email verification required' });
      return;
    }
    const store = ensureStoreData();
    const orderId = req.params.id;
    const existingOrder = store.orders.find((o) => o.id === orderId);
    const exists = Boolean(existingOrder);
    if (existingOrder) {
      reverseOrderCoinsOnStore(store, existingOrder);
    }
    store.orders = store.orders.filter((o) => o.id !== orderId);
    const nextDeleted = [
      orderId,
      ...(store.deletedOrderIds || []).filter((id) => id !== orderId),
    ].slice(0, 500);
    store.deletedOrderIds = nextDeleted;
    saveStoreData(store);
    res.json({ ok: true, deletedId: orderId, existed: exists });
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`SmallTokri running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
