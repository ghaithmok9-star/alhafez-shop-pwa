/**
 * js/cloud.js
 * طبقة المزامنة السحابية الآمنة لربط الفرعين (Firebase Auth + Cloud Firestore Enterprise)
 * تعمل بنظام Offline-First (تخزين محلي دائم في المتصفح + مزامنة تلقائية فورية عند توفر الإنترنت)
 */

import { roundByCurrency } from './db.js';

const FIREBASE_SDK_VERSION = '11.3.1';
const CDN_BASE = `https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}`;

export const OperationType = {
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write'
};

const cloudState = {
  sdkLoaded: false,
  sdkError: null,
  app: null,
  auth: null,
  db: null,
  fs: null,
  authMod: null,
  user: null,
  shopId: null,
  shop: null,
  role: 'none', // 'owner' | 'branch_1' | 'branch_2' | 'none'
  snapshot: {
    products: [],
    parties: [],
    invoices: [],
    invoice_items: [],
    payments: [],
    expenses: []
  },
  unsubscribers: [],
  listenersReady: false,
  onChangeCallback: null
};

export function handleFirestoreError(error, operationType, path) {
  const u = cloudState.auth?.currentUser || null;
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: u?.uid || null,
      email: u?.email || null,
      emailVerified: u?.emailVerified ?? null,
      isAnonymous: u?.isAnonymous ?? null,
      tenantId: u?.tenantId || null,
      providerInfo:
        u?.providerData?.map((p) => ({
          providerId: p.providerId,
          email: p.email
        })) || []
    }
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

function notifyChange() {
  if (typeof cloudState.onChangeCallback === 'function') {
    cloudState.onChangeCallback(getCloudStatus());
  }
}

export function getCloudStatus() {
  return {
    sdkLoaded: cloudState.sdkLoaded,
    sdkError: cloudState.sdkError,
    user: cloudState.user
      ? {
          uid: cloudState.user.uid,
          email: (cloudState.user.email || '').toLowerCase(),
          displayName: cloudState.user.displayName || '',
          emailVerified: Boolean(cloudState.user.emailVerified)
        }
      : null,
    shopId: cloudState.shopId,
    shop: cloudState.shop,
    role: cloudState.role,
    isActive: Boolean(cloudState.user && cloudState.shopId && cloudState.role !== 'none'),
    isOwner: cloudState.role === 'owner',
    lockedBranchId:
      cloudState.role === 'branch_1' || cloudState.role === 'branch_2' ? cloudState.role : null
  };
}

/**
 * استخراج بيانات المحل الكاملة من اللقطة السحابية (بنفس صيغة IndexedDB لتوافق كامل مع reports.js)
 * مع احتساب current_stock بدقة لكل صنف من الفواتير الفعالة
 */
export function getCloudDataset(localSettings) {
  const products = cloudState.snapshot.products.map((p) => ({ ...p }));
  const parties = cloudState.snapshot.parties.map((p) => ({ ...p }));
  const invoices = cloudState.snapshot.invoices.map((inv) => ({ ...inv }));
  const payments = cloudState.snapshot.payments.map((p) => ({ ...p }));
  const expenses = cloudState.snapshot.expenses.map((e) => ({ ...e }));

  // فك عناصر الفواتير المدمجة وإعادة احتساب المخزون بدقة 100%
  const invoice_items = [];
  const stockMap = new Map(products.map((p) => [String(p.id), 0]));

  for (const inv of invoices) {
    const items = Array.isArray(inv.items) ? inv.items : [];
    for (let idx = 0; idx < items.length; idx++) {
      const it = items[idx];
      invoice_items.push({
        id: `${inv.id}_${idx}`,
        invoice_id: inv.id,
        branchId: inv.branchId,
        product_id: it.product_id,
        quantity: Number(it.quantity) || 0,
        unit_price: Number(it.unit_price) || 0,
        buy_price_at_moment: Number(it.buy_price_at_moment) || 0,
        serial_numbers: it.serial_numbers || ''
      });

      if (inv.status === 'active') {
        const key = String(it.product_id);
        const qty = Number(it.quantity) || 0;
        const cur = stockMap.get(key) || 0;
        if (inv.type === 'purchase' || inv.type === 'opening_balance') {
          stockMap.set(key, cur + qty);
        } else if (inv.type === 'sale') {
          stockMap.set(key, cur - qty);
        }
      }
    }
  }

  for (const p of products) {
    p.current_stock = stockMap.get(String(p.id)) || 0;
  }

  const s = cloudState.shop || {};
  const settings = {
    ...localSettings,
    shop_name: s.shopName || localSettings.shop_name || 'محل كهربائيات - وكيل الحافظ',
    shop_phone: s.shopPhone ?? localSettings.shop_phone ?? '',
    default_exchange_rate: Number(s.defaultExchangeRate) || localSettings.default_exchange_rate || 14500,
    low_stock_threshold: Number(s.lowStockThreshold ?? localSettings.low_stock_threshold ?? 2),
    branch1_name: s.branch1Name || 'الفرع الرئيسي',
    branch2_name: s.branch2Name || 'الفرع الثاني',
    hide_profit_for_staff: Boolean(s.hideProfitForStaff ?? true)
  };

  return { products, parties, invoices, invoice_items, payments, expenses, settings };
}

function clearListeners() {
  for (const unsub of cloudState.unsubscribers) {
    try {
      unsub();
    } catch {
      // تجاهل
    }
  }
  cloudState.unsubscribers = [];
  cloudState.listenersReady = false;
}

/**
 * تهيئة Firebase SDK بشكل آمن وغير معطّل للعمل بدون إنترنت
 */
export async function initCloudSync(onChange) {
  cloudState.onChangeCallback = onChange;

  try {
    const resp = await fetch('./firebase-applet-config.json');
    if (!resp.ok) throw new Error('لم يتم العثور على إعدادات Firebase');
    const config = await resp.json();

    const [appMod, authMod, fsMod] = await Promise.all([
      import(`${CDN_BASE}/firebase-app.js`),
      import(`${CDN_BASE}/firebase-auth.js`),
      import(`${CDN_BASE}/firebase-firestore.js`)
    ]);

    const app = appMod.initializeApp(config);
    const auth = authMod.getAuth(app);

    let db;
    try {
      db = fsMod.initializeFirestore(
        app,
        {
          localCache: fsMod.persistentLocalCache({
            tabManager: fsMod.persistentMultipleTabManager()
          })
        },
        config.firestoreDatabaseId
      );
    } catch {
      db = fsMod.getFirestore(app, config.firestoreDatabaseId);
    }

    cloudState.app = app;
    cloudState.auth = auth;
    cloudState.db = db;
    cloudState.authMod = authMod;
    cloudState.fs = fsMod;
    cloudState.sdkLoaded = true;
    cloudState.sdkError = null;

    authMod.onAuthStateChanged(auth, async (user) => {
      clearListeners();
      cloudState.user = user || null;
      cloudState.shopId = null;
      cloudState.shop = null;
      cloudState.role = 'none';
      cloudState.snapshot = {
        products: [],
        parties: [],
        invoices: [],
        invoice_items: [],
        payments: [],
        expenses: []
      };

      if (!user) {
        notifyChange();
        return;
      }

      await resolveUserShopAndSubscribe(user);
    });

    if (window.__pendingNativeTokens) {
      finishNativeSignInWithTokens(
        window.__pendingNativeTokens.idToken,
        window.__pendingNativeTokens.accessToken
      );
    }

    notifyChange();
  } catch (err) {
    cloudState.sdkLoaded = false;
    cloudState.sdkError = err?.message || 'تعذر تحميل مكتبة المزامنة السحابية (يعمل التطبيق محلياً بدون إنترنت)';
    console.warn('Cloud sync unavailable (offline mode active):', err);
    notifyChange();
  }
}

/**
 * تحديد المحل المرتبط بالمستخدم (كمدير أو كموظف فرع 1 أو فرع 2) والاشتراك بالتحديثات الحية
 */
async function resolveUserShopAndSubscribe(user) {
  const { doc, getDoc, collection, query, where, getDocs, onSnapshot } = cloudState.fs;
  const db = cloudState.db;
  const userEmail = (user.email || '').trim().toLowerCase();

  try {
    // 1. هل المستخدم هو المدير (صاحب المحل)؟
    const ownShopRef = doc(db, 'shops', user.uid);
    const ownSnap = await getDoc(ownShopRef);

    let foundShopId = null;
    let foundShopData = null;
    let foundRole = 'none';

    if (ownSnap.exists()) {
      foundShopId = ownSnap.id;
      foundShopData = ownSnap.data();
      foundRole = 'owner';
    } else if (userEmail) {
      // 2. هل المستخدم موظف فرع مُضاف من قِبل المدير؟
      const q = query(collection(db, 'shops'), where('memberEmails', 'array-contains', userEmail));
      const snap = await getDocs(q);
      if (!snap.empty) {
        const d = snap.docs[0];
        const data = d.data();
        if (data.branch1Email === userEmail) {
          foundShopId = d.id;
          foundShopData = data;
          foundRole = 'branch_1';
        } else if (data.branch2Email === userEmail) {
          foundShopId = d.id;
          foundShopData = data;
          foundRole = 'branch_2';
        }
      }
    }

    cloudState.shopId = foundShopId;
    cloudState.shop = foundShopData;
    cloudState.role = foundRole;

    if (!foundShopId || foundRole === 'none') {
      notifyChange();
      return;
    }

    // الاشتراك الحي ببيانات المحل
    const shopRef = doc(db, 'shops', foundShopId);
    cloudState.unsubscribers.push(
      onSnapshot(
        shopRef,
        (docSnap) => {
          if (docSnap.exists()) {
            const d = docSnap.data();
            cloudState.shop = d;
            // التحقق من بقاء الصلاحية لموظف الفرع في حال ألغاه المدير
            if (foundRole !== 'owner') {
              if (d.branch1Email === userEmail) cloudState.role = 'branch_1';
              else if (d.branch2Email === userEmail) cloudState.role = 'branch_2';
              else {
                clearListeners();
                cloudState.role = 'none';
                cloudState.shopId = null;
              }
            }
            notifyChange();
          }
        },
        (err) => handleFirestoreError(err, OperationType.GET, `shops/${foundShopId}`)
      )
    );

    // الاشتراك الحي بجميع مجموعات المحل (مقيّد بفرع الموظف أو مفتوح للمدير)
    const subCollections = ['products', 'parties', 'invoices', 'payments', 'expenses'];
    for (const colName of subCollections) {
      const colRef = collection(db, 'shops', foundShopId, colName);
      const colQuery =
        foundRole === 'owner' ? colRef : query(colRef, where('branchId', '==', foundRole));

      const unsub = onSnapshot(
        colQuery,
        (snap) => {
          cloudState.snapshot[colName] = snap.docs.map((d) => ({
            id: d.id,
            ...d.data()
          }));
          cloudState.listenersReady = true;
          notifyChange();
        },
        (err) => handleFirestoreError(err, OperationType.LIST, `shops/${foundShopId}/${colName}`)
      );
      cloudState.unsubscribers.push(unsub);
    }

    notifyChange();
  } catch (err) {
    console.error('Shop resolution error:', err);
    notifyChange();
  }
}

let nativeSignInResolve = null;
let nativeSignInReject = null;

async function finishNativeSignInWithTokens(idToken, accessToken = '') {
  if ((!idToken && !accessToken) || !cloudState.sdkLoaded || !cloudState.auth || !cloudState.authMod) {
    window.__pendingNativeTokens = { idToken, accessToken };
    return;
  }
  try {
    const { GoogleAuthProvider, signInWithCredential } = cloudState.authMod;
    const credential = GoogleAuthProvider.credential(idToken || null, accessToken || null);
    const cred = await signInWithCredential(cloudState.auth, credential);
    window.__pendingNativeTokens = null;
    if (nativeSignInResolve) {
      nativeSignInResolve(cred.user);
      nativeSignInResolve = null;
      nativeSignInReject = null;
    }
  } catch (err) {
    console.error('Native Google Sign-In credential error:', err);
    if (nativeSignInReject) {
      nativeSignInReject(err);
      nativeSignInResolve = null;
      nativeSignInReject = null;
    }
  }
}

window.__completeNativeGoogleSignIn = (idToken, accessToken = '') => {
  finishNativeSignInWithTokens(idToken, accessToken);
};

window.__nativeGoogleSignInError = (msg) => {
  if (nativeSignInReject) {
    nativeSignInReject(new Error(msg || 'تم إلغاء تسجيل الدخول بحساب Google'));
    nativeSignInResolve = null;
    nativeSignInReject = null;
  }
};

/**
 * تسجيل الدخول بحساب Google:
 * - داخل تطبيق الـ APK المستقل: يفتح نافذة Google الرسمية الآمنة ويعود تلقائياً بـ idToken إلى signInWithCredential
 * - على المتصفح (الويب): يستخدم signInWithPopup حصراً
 */
export async function signInWithGoogle() {
  if (!cloudState.sdkLoaded || !cloudState.auth) {
    throw new Error('تعذر الاتصال بخدمة المزامنة السحابية — تأكد من وجود إنترنت عند أول تسجيل دخول');
  }

  // داخل تطبيق الأندرويد المستقل (APK WebView)
  if (window.AndroidBridge && typeof window.AndroidBridge.startGoogleSignIn === 'function') {
    const nonce = `${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
    return new Promise((resolve, reject) => {
      nativeSignInResolve = resolve;
      nativeSignInReject = reject;
      try {
        window.AndroidBridge.startGoogleSignIn(nonce);
      } catch (err) {
        nativeSignInResolve = null;
        nativeSignInReject = null;
        reject(err);
      }
    });
  }

  // تحويل 127.0.0.1 إلى localhost تلقائياً قبل تسجيل الدخول على المتصفح
  const url = new URL(window.location.href);
  if (url.hostname === '127.0.0.1') {
    url.hostname = 'localhost';
    window.location.replace(url.toString());
    return null;
  }

  const { GoogleAuthProvider, signInWithPopup } = cloudState.authMod;
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });

  const cred = await signInWithPopup(cloudState.auth, provider);
  return cred.user;
}

export async function signOutCloud() {
  if (!cloudState.auth) return;
  clearListeners();
  await cloudState.authMod.signOut(cloudState.auth);
}

/**
 * إنشاء مساحة المحل السحابية للمدير (صاحب المحل)
 */
export async function createOwnerShop({
  shopName = 'محل كهربائيات - وكيل الحافظ',
  shopPhone = '',
  branch1Name = 'الفرع الرئيسي',
  branch2Name = 'الفرع الثاني',
  branch1Email = '',
  branch2Email = '',
  hideProfitForStaff = true,
  defaultExchangeRate = 14500,
  lowStockThreshold = 2
} = {}) {
  const user = cloudState.auth?.currentUser;
  if (!user) throw new Error('يرجى تسجيل الدخول بحساب Google أولاً');

  const b1Email = String(branch1Email || '').trim().toLowerCase();
  const b2Email = String(branch2Email || '').trim().toLowerCase();
  const memberEmails = Array.from(new Set([b1Email, b2Email].filter(Boolean)));
  const nowIso = new Date().toISOString();

  const payload = {
    ownerId: user.uid,
    ownerEmail: (user.email || '').trim().toLowerCase(),
    shopName: String(shopName || 'محل كهربائيات - وكيل الحافظ').trim().slice(0, 120),
    shopPhone: String(shopPhone || '').trim().slice(0, 40),
    branch1Name: String(branch1Name || 'الفرع الرئيسي').trim().slice(0, 80),
    branch2Name: String(branch2Name || 'الفرع الثاني').trim().slice(0, 80),
    branch1Email: b1Email,
    branch2Email: b2Email,
    memberEmails,
    hideProfitForStaff: Boolean(hideProfitForStaff),
    defaultExchangeRate: Number(defaultExchangeRate) || 14500,
    lowStockThreshold: Math.max(0, Number(lowStockThreshold) || 0),
    createdAt: nowIso,
    updatedAt: nowIso
  };

  const { doc, setDoc } = cloudState.fs;
  const path = `shops/${user.uid}`;
  try {
    await setDoc(doc(cloudState.db, 'shops', user.uid), payload);
    await resolveUserShopAndSubscribe(user);
    return payload;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

/**
 * تحديث إعدادات المحل والفروع وإيميلات الموظفين (للمدير فقط)
 */
export async function updateShopSettingsCloud(partial) {
  if (cloudState.role !== 'owner' || !cloudState.shopId || !cloudState.shop) {
    throw new Error('تعديل إعدادات الفروع متاح للمدير فقط');
  }

  const cur = cloudState.shop;
  const b1Email = String(partial.branch1Email ?? cur.branch1Email ?? '').trim().toLowerCase();
  const b2Email = String(partial.branch2Email ?? cur.branch2Email ?? '').trim().toLowerCase();
  const memberEmails = Array.from(new Set([b1Email, b2Email].filter(Boolean)));

  const updated = {
    ownerId: cur.ownerId,
    ownerEmail: cur.ownerEmail,
    shopName: String(partial.shopName ?? cur.shopName ?? 'محل كهربائيات - وكيل الحافظ').trim().slice(0, 120),
    shopPhone: String(partial.shopPhone ?? cur.shopPhone ?? '').trim().slice(0, 40),
    branch1Name: String(partial.branch1Name ?? cur.branch1Name ?? 'الفرع الرئيسي').trim().slice(0, 80),
    branch2Name: String(partial.branch2Name ?? cur.branch2Name ?? 'الفرع الثاني').trim().slice(0, 80),
    branch1Email: b1Email,
    branch2Email: b2Email,
    memberEmails,
    hideProfitForStaff: Boolean(partial.hideProfitForStaff ?? cur.hideProfitForStaff ?? true),
    defaultExchangeRate: Number(partial.defaultExchangeRate ?? cur.defaultExchangeRate) || 14500,
    lowStockThreshold: Math.max(0, Number(partial.lowStockThreshold ?? cur.lowStockThreshold ?? 2)),
    createdAt: cur.createdAt,
    updatedAt: new Date().toISOString()
  };

  const { doc, setDoc } = cloudState.fs;
  const path = `shops/${cloudState.shopId}`;
  try {
    await setDoc(doc(cloudState.db, 'shops', cloudState.shopId), updated);
    return updated;
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

function makeDocId(prefix, branchId) {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${branchId}_${Date.now()}_${rand}`;
}

function assertBranchPermission(branchId) {
  if (!cloudState.shopId || cloudState.role === 'none') {
    throw new Error('المزامنة السحابية غير مفعّلة');
  }
  const cleanBranch = branchId === 'branch_2' ? 'branch_2' : 'branch_1';
  if (cloudState.role !== 'owner' && cloudState.role !== cleanBranch) {
    throw new Error('لا تملك صلاحية التعديل على هذا الفرع');
  }
  return cleanBranch;
}

/**
 * حفظ أو تعديل صنف في السحابة (Firestore Offline-First)
 */
export async function cloudSaveProduct(productData, branchId, initialStock = 0) {
  const targetBranch = assertBranchPermission(branchId);
  const { doc, setDoc } = cloudState.fs;
  const uid = cloudState.auth.currentUser.uid;
  const isNew = !productData.id;
  const docId = isNew ? makeDocId('prod', targetBranch) : String(productData.id);
  const existing = !isNew
    ? cloudState.snapshot.products.find((p) => String(p.id) === docId)
    : null;

  const clean = {
    branchId: existing ? existing.branchId : targetBranch,
    name: String(productData.name || '').trim().slice(0, 160),
    model: String(productData.model || '').trim().slice(0, 80),
    category: String(productData.category || 'أخرى').trim().slice(0, 60),
    default_buy_price: Number(productData.default_buy_price) || 0,
    default_sell_price: Number(productData.default_sell_price) || 0,
    currency: productData.currency === 'SYP' ? 'SYP' : 'USD',
    current_stock: existing ? Number(existing.current_stock) || 0 : 0,
    created_at: existing?.created_at || new Date().toISOString(),
    createdBy: existing?.createdBy || uid
  };

  if (!clean.name) throw new Error('يرجى إدخال اسم الصنف');

  const path = `shops/${cloudState.shopId}/products/${docId}`;
  try {
    await setDoc(doc(cloudState.db, 'shops', cloudState.shopId, 'products', docId), clean);
  } catch (err) {
    handleFirestoreError(err, isNew ? OperationType.CREATE : OperationType.UPDATE, path);
  }

  const qty = Number(initialStock) || 0;
  if (isNew && qty > 0) {
    await cloudCreateInvoice(
      {
        type: 'opening_balance',
        party_id: '',
        invoice_date: new Date().toISOString(),
        currency: clean.currency,
        exchange_rate: Number(cloudState.shop?.defaultExchangeRate) || 14500,
        paid_amount: 0,
        notes: `رصيد افتتاحي عند تعريف الصنف: ${clean.name}`,
        items: [
          {
            product_id: docId,
            quantity: qty,
            unit_price: clean.default_buy_price,
            buy_price_at_moment: clean.default_buy_price,
            serial_numbers: ''
          }
        ]
      },
      targetBranch
    );
  }

  return docId;
}

/**
 * حفظ أو تعديل عميل/تاجر في السحابة
 */
export async function cloudSaveParty(partyData, branchId) {
  const targetBranch = assertBranchPermission(branchId);
  const { doc, setDoc } = cloudState.fs;
  const uid = cloudState.auth.currentUser.uid;
  const isNew = !partyData.id;
  const docId = isNew ? makeDocId('party', targetBranch) : String(partyData.id);
  const existing = !isNew
    ? cloudState.snapshot.parties.find((p) => String(p.id) === docId)
    : null;

  const clean = {
    branchId: existing ? existing.branchId : targetBranch,
    name: String(partyData.name || '').trim().slice(0, 140),
    phone: String(partyData.phone || '').trim().slice(0, 40),
    type: partyData.type === 'supplier' ? 'supplier' : 'customer',
    notes: String(partyData.notes || '').trim().slice(0, 500),
    created_at: existing?.created_at || new Date().toISOString(),
    createdBy: existing?.createdBy || uid
  };

  if (!clean.name) throw new Error('يرجى إدخال الاسم');

  const path = `shops/${cloudState.shopId}/parties/${docId}`;
  try {
    await setDoc(doc(cloudState.db, 'shops', cloudState.shopId, 'parties', docId), clean);
    return docId;
  } catch (err) {
    handleFirestoreError(err, isNew ? OperationType.CREATE : OperationType.UPDATE, path);
  }
}

function getNextCloudInvoiceNumber(branchId) {
  let maxNum = branchId === 'branch_2' ? 2000 : 1000;
  for (const inv of cloudState.snapshot.invoices) {
    if (inv.branchId !== branchId) continue;
    const n = Number(inv.invoice_number);
    if (!Number.isNaN(n) && n > maxNum) maxNum = n;
  }
  return maxNum + 1;
}

/**
 * إنشاء فاتورة جديدة في السحابة (تُحفظ أوفلاين فوراً وتُزامن تلقائياً)
 */
export async function cloudCreateInvoice(payload, branchId) {
  const targetBranch = assertBranchPermission(branchId);
  const items = Array.isArray(payload.items) ? payload.items : [];
  if (items.length === 0) throw new Error('يجب إضافة صنف واحد على الأقل للفاتورة');
  if (items.length > 20) throw new Error('الحد الأقصى هو 20 صنفاً في الفاتورة الواحدة');

  const type = ['sale', 'purchase', 'opening_balance'].includes(payload.type) ? payload.type : 'sale';
  const currency = payload.currency === 'SYP' ? 'SYP' : 'USD';
  const exchangeRate = Number(payload.exchange_rate) || 14500;

  let totalAmount = 0;
  const cleanItems = items.map((it) => {
    const quantity = Number(it.quantity) || 0;
    const unitPrice = Number(it.unit_price) || 0;
    const buyPriceAtMoment = Number(it.buy_price_at_moment) || 0;
    if (!it.product_id || quantity <= 0) {
      throw new Error('تأكد من اختيار الصنف وإدخال كمية أكبر من صفر');
    }
    totalAmount += quantity * unitPrice;
    return {
      product_id: String(it.product_id),
      quantity,
      unit_price: roundByCurrency(unitPrice, currency),
      buy_price_at_moment: roundByCurrency(buyPriceAtMoment, currency),
      serial_numbers: String(it.serial_numbers || '').trim().slice(0, 200)
    };
  });

  totalAmount = roundByCurrency(totalAmount, currency);
  const paidAmount =
    type === 'opening_balance'
      ? 0
      : roundByCurrency(Math.max(0, Number(payload.paid_amount) || 0), currency);
  const remainingAmount =
    type === 'opening_balance'
      ? 0
      : roundByCurrency(Math.max(0, totalAmount - paidAmount), currency);

  const user = cloudState.auth.currentUser;
  const docId = makeDocId('inv', targetBranch);
  const invoiceRecord = {
    branchId: targetBranch,
    invoice_number: getNextCloudInvoiceNumber(targetBranch),
    type,
    party_id: payload.party_id ? String(payload.party_id) : '',
    invoice_date: payload.invoice_date || new Date().toISOString(),
    currency,
    exchange_rate: exchangeRate,
    total_amount: totalAmount,
    paid_amount: paidAmount,
    remaining_amount: remainingAmount,
    status: 'active',
    notes: String(payload.notes || '').trim().slice(0, 500),
    items: cleanItems,
    updated_at: '',
    cancelled_at: '',
    cancel_reason: '',
    createdBy: user.uid,
    createdByEmail: (user.email || '').toLowerCase()
  };

  const { doc, setDoc } = cloudState.fs;
  const path = `shops/${cloudState.shopId}/invoices/${docId}`;
  try {
    await setDoc(doc(cloudState.db, 'shops', cloudState.shopId, 'invoices', docId), invoiceRecord);
    return { id: docId, ...invoiceRecord };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

/**
 * تعديل فاتورة فعالة في السحابة (تُمنع إزالة الفاتورة أو تعديل فاتورة ملغاة)
 */
export async function cloudUpdateInvoice(invoiceId, payload) {
  const docId = String(invoiceId);
  const existing = cloudState.snapshot.invoices.find((i) => String(i.id) === docId);
  if (!existing) throw new Error('الفاتورة غير موجودة');
  if (existing.status === 'cancelled') throw new Error('لا يمكن تعديل فاتورة ملغاة');
  assertBranchPermission(existing.branchId);

  const items = Array.isArray(payload.items) ? payload.items : [];
  if (items.length === 0) throw new Error('يجب أن تحتوي الفاتورة على صنف واحد على الأقل');
  if (items.length > 20) throw new Error('الحد الأقصى هو 20 صنفاً في الفاتورة الواحدة');

  const type = existing.type;
  const currency = payload.currency === 'SYP' ? 'SYP' : 'USD';
  const exchangeRate = Number(payload.exchange_rate) || existing.exchange_rate || 14500;

  let totalAmount = 0;
  const cleanItems = items.map((it) => {
    const quantity = Number(it.quantity) || 0;
    const unitPrice = Number(it.unit_price) || 0;
    const buyPriceAtMoment = Number(it.buy_price_at_moment) || 0;
    if (!it.product_id || quantity <= 0) {
      throw new Error('تأكد من اختيار الصنف وإدخال كمية أكبر من صفر');
    }
    totalAmount += quantity * unitPrice;
    return {
      product_id: String(it.product_id),
      quantity,
      unit_price: roundByCurrency(unitPrice, currency),
      buy_price_at_moment: roundByCurrency(buyPriceAtMoment, currency),
      serial_numbers: String(it.serial_numbers || '').trim().slice(0, 200)
    };
  });

  totalAmount = roundByCurrency(totalAmount, currency);
  const paidAmount =
    type === 'opening_balance'
      ? 0
      : roundByCurrency(Math.max(0, Number(payload.paid_amount) || 0), currency);
  const remainingAmount =
    type === 'opening_balance'
      ? 0
      : roundByCurrency(Math.max(0, totalAmount - paidAmount), currency);

  const updated = {
    branchId: existing.branchId,
    invoice_number: existing.invoice_number,
    type: existing.type,
    party_id: payload.party_id ? String(payload.party_id) : '',
    invoice_date: payload.invoice_date || existing.invoice_date,
    currency,
    exchange_rate: exchangeRate,
    total_amount: totalAmount,
    paid_amount: paidAmount,
    remaining_amount: remainingAmount,
    status: 'active',
    notes: String(payload.notes || '').trim().slice(0, 500),
    items: cleanItems,
    updated_at: new Date().toISOString(),
    cancelled_at: '',
    cancel_reason: '',
    createdBy: existing.createdBy,
    createdByEmail: existing.createdByEmail || ''
  };

  const { doc, setDoc } = cloudState.fs;
  const path = `shops/${cloudState.shopId}/invoices/${docId}`;
  try {
    await setDoc(doc(cloudState.db, 'shops', cloudState.shopId, 'invoices', docId), updated);
    return { id: docId, ...updated };
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

/**
 * إلغاء / مرتجع فاتورة في السحابة (القاعدة المحاسبية: لا حذف نهائي إطلاقاً)
 */
export async function cloudCancelInvoice(invoiceId, reason = '') {
  const docId = String(invoiceId);
  const existing = cloudState.snapshot.invoices.find((i) => String(i.id) === docId);
  if (!existing) throw new Error('الفاتورة غير موجودة');
  if (existing.status === 'cancelled') return existing;
  assertBranchPermission(existing.branchId);

  const updated = {
    branchId: existing.branchId,
    invoice_number: existing.invoice_number,
    type: existing.type,
    party_id: existing.party_id || '',
    invoice_date: existing.invoice_date,
    currency: existing.currency,
    exchange_rate: Number(existing.exchange_rate) || 14500,
    total_amount: Number(existing.total_amount) || 0,
    paid_amount: Number(existing.paid_amount) || 0,
    remaining_amount: Number(existing.remaining_amount) || 0,
    status: 'cancelled',
    notes: existing.notes || '',
    items: existing.items || [],
    updated_at: existing.updated_at || '',
    cancelled_at: new Date().toISOString(),
    cancel_reason: String(reason || '').trim().slice(0, 300) || 'إلغاء / مرتجع',
    createdBy: existing.createdBy,
    createdByEmail: existing.createdByEmail || ''
  };

  const { doc, setDoc } = cloudState.fs;
  const path = `shops/${cloudState.shopId}/invoices/${docId}`;
  try {
    await setDoc(doc(cloudState.db, 'shops', cloudState.shopId, 'invoices', docId), updated);
    return { id: docId, ...updated };
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

/**
 * تسجيل سند قبض أو دفع في السحابة (يدعم الدفع بعملة مختلفة)
 */
export async function cloudAddPayment(payload, branchId) {
  const targetBranch = assertBranchPermission(branchId);
  const partyId = String(payload.party_id || '').trim();
  if (!partyId) throw new Error('يرجى اختيار الزبون أو التاجر');

  const direction = payload.direction === 'out' ? 'out' : 'in';
  const currency = payload.currency === 'SYP' ? 'SYP' : 'USD';
  const targetDebtCurrency = payload.target_debt_currency === 'SYP' ? 'SYP' : 'USD';
  const amount = roundByCurrency(Number(payload.amount) || 0, currency);
  if (amount <= 0) throw new Error('يرجى إدخال مبلغ أكبر من صفر');

  const exchangeRate = Number(payload.exchange_rate) || 14500;
  let convertedAmount = amount;
  if (currency !== targetDebtCurrency) {
    if (exchangeRate <= 0) throw new Error('يرجى إدخال سعر صرف صحيح');
    convertedAmount =
      currency === 'SYP' && targetDebtCurrency === 'USD'
        ? roundByCurrency(amount / exchangeRate, 'USD')
        : roundByCurrency(amount * exchangeRate, 'SYP');
  }

  const docId = makeDocId('pay', targetBranch);
  const record = {
    branchId: targetBranch,
    party_id: partyId,
    direction,
    amount,
    currency,
    target_debt_currency: targetDebtCurrency,
    exchange_rate: currency === targetDebtCurrency ? 1 : exchangeRate,
    converted_amount: convertedAmount,
    payment_date: payload.payment_date || new Date().toISOString(),
    notes: String(payload.notes || '').trim().slice(0, 500),
    createdBy: cloudState.auth.currentUser.uid
  };

  const { doc, setDoc } = cloudState.fs;
  const path = `shops/${cloudState.shopId}/payments/${docId}`;
  try {
    await setDoc(doc(cloudState.db, 'shops', cloudState.shopId, 'payments', docId), record);
    return { id: docId, ...record };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

/**
 * تسجيل مصروف يومي في السحابة
 */
export async function cloudSaveExpense(payload, branchId) {
  const targetBranch = assertBranchPermission(branchId);
  const title = String(payload.title || '').trim().slice(0, 200);
  if (!title) throw new Error('يرجى إدخال بيان المصروف');

  const currency = payload.currency === 'SYP' ? 'SYP' : 'USD';
  const amount = roundByCurrency(Number(payload.amount) || 0, currency);
  if (amount <= 0) throw new Error('يرجى إدخال قيمة مصروف أكبر من صفر');

  const docId = makeDocId('exp', targetBranch);
  const record = {
    branchId: targetBranch,
    title,
    amount,
    currency,
    expense_date: payload.expense_date || new Date().toISOString(),
    notes: String(payload.notes || '').trim().slice(0, 500),
    createdBy: cloudState.auth.currentUser.uid
  };

  const { doc, setDoc } = cloudState.fs;
  const path = `shops/${cloudState.shopId}/expenses/${docId}`;
  try {
    await setDoc(doc(cloudState.db, 'shops', cloudState.shopId, 'expenses', docId), record);
    return { id: docId, ...record };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

/**
 * حذف مصروف في السحابة (متاح للمدير فقط وفق قواعد الأمان)
 */
export async function cloudDeleteExpense(expenseId) {
  if (cloudState.role !== 'owner') {
    throw new Error('حذف المصروف متاح للمدير فقط');
  }
  const { doc, deleteDoc } = cloudState.fs;
  const path = `shops/${cloudState.shopId}/expenses/${expenseId}`;
  try {
    await deleteDoc(doc(cloudState.db, 'shops', cloudState.shopId, 'expenses', String(expenseId)));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

/**
 * رفع البيانات المحلية الموجودة على الهاتف إلى السحابة (عند أول ربط للمدير)
 */
export async function uploadLocalDataToCloud(localData, targetBranchId = 'branch_1') {
  if (cloudState.role !== 'owner' || !cloudState.shopId) {
    throw new Error('رفع البيانات المحلية متاح للمدير فقط');
  }
  const branch = targetBranchId === 'branch_2' ? 'branch_2' : 'branch_1';
  const prodIdMap = new Map();
  const partyIdMap = new Map();

  for (const p of localData.products || []) {
    const newId = await cloudSaveProduct(
      {
        name: p.name,
        model: p.model,
        category: p.category,
        default_buy_price: p.default_buy_price,
        default_sell_price: p.default_sell_price,
        currency: p.currency
      },
      branch,
      0
    );
    prodIdMap.set(String(p.id), newId);
  }

  for (const pa of localData.parties || []) {
    const newId = await cloudSaveParty(
      {
        name: pa.name,
        phone: pa.phone,
        type: pa.type,
        notes: pa.notes
      },
      branch
    );
    partyIdMap.set(String(pa.id), newId);
  }

  const itemsByInv = new Map();
  for (const it of localData.invoice_items || []) {
    const k = String(it.invoice_id);
    if (!itemsByInv.has(k)) itemsByInv.set(k, []);
    itemsByInv.get(k).push(it);
  }

  for (const inv of localData.invoices || []) {
    const rawItems = itemsByInv.get(String(inv.id)) || [];
    if (rawItems.length === 0) continue;
    const mappedItems = rawItems
      .map((it) => ({
        product_id: prodIdMap.get(String(it.product_id)) || '',
        quantity: it.quantity,
        unit_price: it.unit_price,
        buy_price_at_moment: it.buy_price_at_moment,
        serial_numbers: it.serial_numbers || ''
      }))
      .filter((it) => it.product_id);

    if (mappedItems.length === 0) continue;
    const savedInv = await cloudCreateInvoice(
      {
        type: inv.type,
        party_id: inv.party_id ? partyIdMap.get(String(inv.party_id)) || '' : '',
        invoice_date: inv.invoice_date,
        currency: inv.currency,
        exchange_rate: inv.exchange_rate,
        paid_amount: inv.paid_amount,
        notes: inv.notes,
        items: mappedItems
      },
      branch
    );
    if (inv.status === 'cancelled') {
      await cloudCancelInvoice(savedInv.id, inv.cancel_reason || 'ملغاة (مستوردة)');
    }
  }

  for (const pay of localData.payments || []) {
    const mappedParty = partyIdMap.get(String(pay.party_id));
    if (!mappedParty) continue;
    await cloudAddPayment(
      {
        party_id: mappedParty,
        direction: pay.direction,
        amount: pay.amount,
        currency: pay.currency,
        target_debt_currency: pay.target_debt_currency,
        exchange_rate: pay.exchange_rate,
        payment_date: pay.payment_date,
        notes: pay.notes
      },
      branch
    );
  }

  for (const exp of localData.expenses || []) {
    await cloudSaveExpense(
      {
        title: exp.title,
        amount: exp.amount,
        currency: exp.currency,
        expense_date: exp.expense_date,
        notes: exp.notes
      },
      branch
    );
  }
}
