import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  BookmarkCheck,
  Clock,
  Leaf,
  Lock,
  MapPin,
  Minus,
  Plus,
  QrCode,
  Search,
  Send,
  ShoppingBag,
  Tag,
  Truck,
} from 'lucide-react';
import {
  subscribeToFirestoreCatalog,
  subscribeToFirestoreDailyRates,
  subscribeToFirestoreOffer,
  subscribeToFirestoreSettings,
} from './lib/firebase.ts';
import { CartDrawer } from './components/CartDrawer.tsx';
import { CheckoutModal } from './components/CheckoutModal.tsx';
import { CustomerAccountModal } from './components/CustomerAccountModal.tsx';
import { DailyBhavBoard } from './components/DailyBhavBoard.tsx';
import { DailyRateCalendarModal } from './components/DailyRateCalendarModal.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { OwnerStudio } from './components/OwnerStudio.tsx';
import { PaymentModal } from './components/PaymentModal.tsx';
import { ProduceVisual } from './components/ProduceVisual.tsx';
import {
  DEFAULT_PRODUCTS,
  DEFAULT_STORE_SETTINGS,
  STORE_CATEGORIES,
} from './data/defaultCatalog.ts';
import type {
  CartItem,
  CategoryId,
  CustomerProfile,
  DailyRateSheet,
  FestivalOffer,
  Order,
  Product,
  StoreSettings,
} from './types/store.ts';
import {
  loadDailyRatesFromStorage,
  loadFestivalOfferFromStorage,
  loadMyProfileFromStorage,
  loadSavedProductsFromStorage,
  loadSavedSettingsFromStorage,
  mergeServerProductsWithSavedRates,
  saveDailyRatesToStorage,
  saveFestivalOfferToStorage,
  saveMyProfileToStorage,
  saveProductsToStorage,
  saveSettingsToStorage,
  syncMyOrdersWithServer,
} from './utils/orderStorage.ts';
import {
  getCartItemKey,
  getFilledCustomOptions,
} from './utils/customOptions.ts';
import {
  applyDailyRateSheetToProducts,
  formatSlashDate,
  getTodayDateKey,
  isValidDateKey,
  mergeDailyRatesMaps,
} from './utils/dailyRates.ts';
import {
  isOfferActiveOnDate,
  resolveProductPricing,
  sanitizeFestivalOffer,
} from './utils/festivalOffer.ts';
import { buildWhatsAppOrderMessage, buildWhatsAppUrl } from './utils/whatsapp.ts';

const SMALLTOKRI_LOGO_IMAGE = '/src/assets/images/smalltokri_basket_logo_1797237133013.jpg';
const HERO_BANNER_IMAGE = '/src/assets/images/banner_lush_hero_1797127008227.jpg';
const FARM_HARVEST_BANNER = '/src/assets/images/banner_farm_harvest_1797127007719.jpg';
const FRUITS_ORCHARD_BANNER = '/src/assets/images/cat_indian_fruits_1797054510546.jpg';
const MANDI_QUALITY_BANNER = '/src/assets/images/hero_indian_mandi_1797054509775.jpg';

const CATEGORY_IMAGES: Record<CategoryId, string> = {
  'daily-veg': '/src/assets/images/cat_daily_veg_1797054508647.jpg',
  'leafy-herbs': '/src/assets/images/cat_leafy_herbs_1797054510008.jpg',
  'seasonal-veg': '/src/assets/images/cat_seasonal_veg_1797054509883.jpg',
  'indian-fruits': '/src/assets/images/cat_indian_fruits_1797054510546.jpg',
};

const TOP_FRESH_SHOWCASE: {
  id: string;
  label: string;
  image: string;
  category: 'all' | CategoryId;
  query: string;
}[] = [
  {
    id: 'tazi-sabzi',
    label: 'Tazi Sabzi',
    image: '/src/assets/images/cat_leafy_herbs_1797054510008.jpg',
    category: 'leafy-herbs',
    query: '',
  },
  {
    id: 'tamatar',
    label: 'Tamatar',
    image: '/src/assets/images/products/tomato.jpg',
    category: 'all',
    query: 'Tamatar',
  },
  {
    id: 'aloo',
    label: 'Aloo',
    image: '/src/assets/images/products/potato.jpg',
    category: 'all',
    query: 'Aloo',
  },
  {
    id: 'pyaz',
    label: 'Pyaz',
    image: '/src/assets/images/products/onion.jpg',
    category: 'all',
    query: 'Pyaaz',
  },
  {
    id: 'gajar',
    label: 'Gajar',
    image: '/src/assets/images/products/carrot.jpg',
    category: 'all',
    query: 'Gajar',
  },
  {
    id: 'kela',
    label: 'Kela',
    image: '/src/assets/images/products/banana.jpg',
    category: 'indian-fruits',
    query: 'Kela',
  },
  {
    id: 'seb',
    label: 'Seb',
    image: '/src/assets/images/products/apple.jpg',
    category: 'indian-fruits',
    query: 'Seb',
  },
];

const CART_STORAGE_KEY = 'vervora_fresh_cart_v1';
const DISTANCE_STORAGE_KEY = 'vervora_fresh_distance_v1';

export default function App() {
  const [products, setProducts] = useState<Product[]>(() =>
    loadSavedProductsFromStorage(DEFAULT_PRODUCTS)
  );
  const [settings, setSettings] = useState<StoreSettings>(() =>
    loadSavedSettingsFromStorage(DEFAULT_STORE_SETTINGS)
  );
  const [dailyRates, setDailyRates] = useState<Record<string, DailyRateSheet>>(() =>
    loadDailyRatesFromStorage()
  );
  const [festivalOffer, setFestivalOffer] = useState<FestivalOffer | null>(() =>
    loadFestivalOfferFromStorage()
  );
  const [todayDateKey, setTodayDateKey] = useState<string>(() => getTodayDateKey());
  const [loadingStore, setLoadingStore] = useState(true);

  const [viewMode, setViewMode] = useState<'store' | 'admin'>('store');
  const [activeCategory, setActiveCategory] = useState<'all' | CategoryId>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [cartOpen, setCartOpen] = useState(false);
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [paymentModalOpen, setPaymentModalOpen] = useState(false);
  const [customerModalOpen, setCustomerModalOpen] = useState(false);
  const [calendarModalOpen, setCalendarModalOpen] = useState(false);
  const [customer, setCustomer] = useState<CustomerProfile | null>(null);
  const [selectedOptions, setSelectedOptions] = useState<Record<string, string>>({});

  const [cart, setCart] = useState<CartItem[]>(() => {
    try {
      const saved = localStorage.getItem(CART_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // ignore storage errors
    }
    return [];
  });

  const [distanceKm, setDistanceKm] = useState<number>(() => {
    try {
      const saved = localStorage.getItem(DISTANCE_STORAGE_KEY);
      if (saved) {
        const num = Number(saved);
        if (!Number.isNaN(num) && num >= 0.5 && num <= 8) return num;
      }
    } catch {
      // ignore storage errors
    }
    return 2.0;
  });

  const handleCustomerChange = (next: CustomerProfile | null) => {
    setCustomer(next);
    saveMyProfileToStorage(next);
  };

  useEffect(() => {
    let active = true;
    let firestoreCatalogLoaded = false;
    let firestoreSettingsLoaded = false;

    const unsubCatalog = subscribeToFirestoreCatalog((cloudProducts) => {
      if (!active || cloudProducts.length === 0) return;
      firestoreCatalogLoaded = true;
      setProducts(cloudProducts);
      saveProductsToStorage(cloudProducts, false);
      setLoadingStore(false);
    });

    const unsubSettings = subscribeToFirestoreSettings((cloudSettings) => {
      if (!active) return;
      firestoreSettingsLoaded = true;
      setSettings((prev) => {
        const next = { ...prev, ...cloudSettings };
        saveSettingsToStorage(next, false);
        return next;
      });
    });

    let firestoreOfferLoaded = false;

    const unsubDailyRates = subscribeToFirestoreDailyRates((cloudDailyRates) => {
      if (!active || Object.keys(cloudDailyRates).length === 0) return;
      setDailyRates((prev) => {
        const merged = mergeDailyRatesMaps(prev, cloudDailyRates);
        saveDailyRatesToStorage(merged);
        return merged;
      });
    });

    const unsubOffer = subscribeToFirestoreOffer((cloudOffer) => {
      if (!active) return;
      if (cloudOffer) {
        firestoreOfferLoaded = true;
        setFestivalOffer(cloudOffer);
        saveFestivalOfferToStorage(cloudOffer);
      } else if (firestoreOfferLoaded) {
        setFestivalOffer(null);
        saveFestivalOfferToStorage(null);
      }
    });

    fetch('/api/store')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data) return;
        if (isValidDateKey(data.todayDateKey)) {
          setTodayDateKey(data.todayDateKey);
        }
        if (data.dailyRates && typeof data.dailyRates === 'object') {
          setDailyRates((prev) => {
            const merged = mergeDailyRatesMaps(prev, data.dailyRates);
            saveDailyRatesToStorage(merged);
            return merged;
          });
        }
        if (!firestoreOfferLoaded && 'festivalOffer' in data) {
          const cleanOffer = sanitizeFestivalOffer(data.festivalOffer);
          setFestivalOffer(cleanOffer);
          saveFestivalOfferToStorage(cleanOffer);
        }
        if (!firestoreCatalogLoaded && Array.isArray(data.products) && data.products.length > 0) {
          const merged = mergeServerProductsWithSavedRates(data.products);
          setProducts(merged);
          saveProductsToStorage(merged, false);
        }
        if (!firestoreSettingsLoaded && data.settings) {
          setSettings((prev) => {
            const next = { ...prev, ...data.settings };
            saveSettingsToStorage(next, false);
            return next;
          });
        }
      })
      .catch(() => {
        // fallback to default/cached catalog already in state
      })
      .finally(() => {
        if (active) setLoadingStore(false);
      });

    const localProfile = loadMyProfileFromStorage();
    if (localProfile) {
      setCustomer(localProfile);
    }
    void syncMyOrdersWithServer();

    // Auto-rollover IST date when midnight passes so old rate & expired offers roll over automatically
    const dateCheckInterval = window.setInterval(() => {
      const latestKey = getTodayDateKey();
      setTodayDateKey((prev) => (prev === latestKey ? prev : latestKey));
    }, 30_000);

    return () => {
      active = false;
      window.clearInterval(dateCheckInterval);
      unsubCatalog();
      unsubSettings();
      unsubDailyRates();
      unsubOffer();
    };
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(cart));
    } catch {
      // ignore storage errors
    }
  }, [cart]);

  useEffect(() => {
    try {
      localStorage.setItem(DISTANCE_STORAGE_KEY, String(distanceKm));
    } catch {
      // ignore storage errors
    }
  }, [distanceKm]);

  useEffect(() => {
    const brandName = settings.storeName?.trim() || 'SmallTokri';
    document.title = `${brandName} — Fresh Indian Vegetables & Fruits`;
  }, [settings.storeName]);

  const cartQtyMap = useMemo(() => {
    const map = new Map<string, number>();
    cart.forEach((c) => {
      const key = getCartItemKey(c.productId, c.optionLabel);
      map.set(key, (map.get(key) || 0) + c.quantity);
    });
    return map;
  }, [cart]);

  const activeFestivalOffer = useMemo(
    () => (isOfferActiveOnDate(festivalOffer, todayDateKey) ? festivalOffer : null),
    [festivalOffer, todayDateKey]
  );

  const effectiveProducts = useMemo(
    () => applyDailyRateSheetToProducts(products, dailyRates[todayDateKey]),
    [products, dailyRates, todayDateKey]
  );

  const productMap = useMemo(
    () => new Map(effectiveProducts.map((p) => [p.id, p])),
    [effectiveProducts]
  );

  const totalItemsInCart = useMemo(
    () => cart.reduce((sum, c) => sum + c.quantity, 0),
    [cart]
  );

  const cartSubtotal = useMemo(
    () =>
      cart.reduce((sum, c) => {
        const prod = productMap.get(c.productId);
        if (!prod) return sum;
        const pricing = resolveProductPricing(prod, c.optionLabel, activeFestivalOffer, todayDateKey);
        return sum + pricing.finalPrice * c.quantity;
      }, 0),
    [cart, productMap, activeFestivalOffer, todayDateKey]
  );

  const cartDeliveryFee =
    cartSubtotal === 0
      ? 0
      : cartSubtotal >= settings.freeDeliveryThreshold
        ? 0
        : settings.deliveryChargeBelowThreshold;
  const cartGrandTotal = cartSubtotal + cartDeliveryFee;

  const directWhatsappOrderUrl = useMemo(() => {
    const items = cart
      .map((c) => {
        const prod = productMap.get(c.productId);
        if (!prod) return null;
        const pricing = resolveProductPricing(prod, c.optionLabel, activeFestivalOffer, todayDateKey);
        return {
          productId: prod.id,
          name: prod.name,
          unit: pricing.unit,
          price: pricing.finalPrice,
          quantity: c.quantity,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    if (items.length === 0) {
      return buildWhatsAppUrl(
        settings.whatsappNumber,
        `Namaste ${settings.storeName}, mujhe sabzi/fal order karne hain.`
      );
    }

    const defaultAddress = customer?.addresses?.[0];
    const draftOrder: Order = {
      id: 'NEW',
      createdAt: new Date().toISOString(),
      customerName: customer?.name || 'Customer',
      customerPhone: customer?.phone || 'From Website',
      address: defaultAddress
        ? `${defaultAddress.houseNo}, ${defaultAddress.areaName}`
        : `Within ${distanceKm} km of ${settings.deliveryHub}`,
      landmark: defaultAddress?.landmark || '',
      distanceKm: defaultAddress?.distanceKm ?? distanceKm,
      locationUrl: defaultAddress?.locationUrl,
      paymentMethod: 'UPI',
      items,
      subtotal: cartSubtotal,
      deliveryFee: cartDeliveryFee,
      total: cartGrandTotal,
      status: 'Pending',
    };
    return buildWhatsAppUrl(
      settings.whatsappNumber,
      buildWhatsAppOrderMessage(draftOrder, settings)
    );
  }, [cart, productMap, activeFestivalOffer, todayDateKey, settings, distanceKm, cartSubtotal, cartDeliveryFee, cartGrandTotal, customer]);

  const updateCartQty = (
    productId: string,
    delta: number,
    optionLabel?: string,
    optionPrice?: number
  ) => {
    const cleanLabel =
      typeof optionLabel === 'string' && optionLabel.trim().length > 0
        ? optionLabel.trim()
        : undefined;
    const targetKey = getCartItemKey(productId, cleanLabel);
    setCart((prev) => {
      const existing = prev.find(
        (c) => getCartItemKey(c.productId, c.optionLabel) === targetKey
      );
      if (!existing) {
        if (delta <= 0) return prev;
        return [
          ...prev,
          {
            productId,
            quantity: delta,
            ...(cleanLabel ? { optionLabel: cleanLabel } : {}),
            ...(typeof optionPrice === 'number' && optionPrice >= 1 ? { optionPrice } : {}),
          },
        ];
      }
      const nextQty = existing.quantity + delta;
      if (nextQty <= 0) {
        return prev.filter((c) => getCartItemKey(c.productId, c.optionLabel) !== targetKey);
      }
      return prev.map((c) =>
        getCartItemKey(c.productId, c.optionLabel) === targetKey
          ? {
              ...c,
              quantity: Math.min(99, nextQty),
              ...(typeof optionPrice === 'number' && optionPrice >= 1 ? { optionPrice } : {}),
            }
          : c
      );
    });
  };

  const clearCart = () => setCart([]);

  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return effectiveProducts.filter((p) => {
      if (activeCategory !== 'all' && p.category !== activeCategory) return false;
      if (!q) return true;
      const customOpts = getFilledCustomOptions(p);
      return (
        p.name.toLowerCase().includes(q) ||
        p.hindiName.toLowerCase().includes(q) ||
        p.unit.toLowerCase().includes(q) ||
        customOpts.some((o) => o.label.toLowerCase().includes(q))
      );
    });
  }, [effectiveProducts, activeCategory, searchQuery]);

  const categoryLabelMap = useMemo(() => {
    const map = new Map<CategoryId, string>();
    STORE_CATEGORIES.forEach((c) => map.set(c.id, c.label));
    return map;
  }, []);

  const navigateToSection = (category: 'all' | CategoryId, sectionId: string) => {
    setViewMode('store');
    setActiveCategory(category);
    setTimeout(() => {
      document.getElementById(sectionId)?.scrollIntoView({ behavior: 'smooth' });
    }, 50);
  };

  const isWithinZone = distanceKm <= settings.maxRadiusKm;

  return (
    <div id="top" className="min-h-screen flex flex-col bg-[#ECF8EE] text-[#102617]">
      {/* Slim Always-Visible Hindi Return Policy Strip on Every Page */}
      <div className="bg-[#0B3B20] text-white px-3 py-2 text-center text-[11px] sm:text-xs font-medium leading-snug">
        <span>
          Agar Sabzi / Fal Kharab Nikle Ya Badla Hua Ho To Turant Return Hoga - 2 Ghante Ke Andar Photo Bheje, Paisa Wapas Ya Nayi Sabzi Milegi
        </span>
      </div>

      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="sticky top-0 z-30 border-b border-[#B8DFC2] bg-[#F5FDF6]/95 backdrop-blur-sm">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-2.5 sm:gap-6 px-3.5 py-3 sm:px-6 sm:py-3.5">
          {/* Zone 1: SmallTokri Circular Basket Icon + Wordmark + Welcome Greeting */}
          <div className="flex items-center gap-2 sm:gap-3.5 min-w-0">
            <a
              href="#top"
              onClick={(e) => {
                e.preventDefault();
                setViewMode('store');
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              className="inline-flex items-center gap-2 sm:gap-2.5 font-display text-base sm:text-xl font-bold tracking-tight text-[#0C4A27] whitespace-nowrap shrink-0"
            >
              <img
                src={SMALLTOKRI_LOGO_IMAGE}
                alt="SmallTokri Hari Sabzi aur Fal Tokri Logo"
                className="h-9 w-9 sm:h-11 sm:w-11 rounded-full object-cover border-2 border-[#0B4725] shadow-sm bg-emerald-50"
                referrerPolicy="no-referrer"
              />
              <span>{settings.storeName}</span>
            </a>

            <div
              translate="no"
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/80 bg-gradient-to-r from-[#FFF7ED] via-[#FEF3C7] to-[#ECFDF5] px-2.5 py-1 sm:px-3 sm:py-1.5 shadow-sm"
            >
              <span aria-hidden="true" className="text-sm sm:text-base leading-none shrink-0">
                🙏
              </span>
              <span className="text-[10px] sm:text-xs font-extrabold leading-tight bg-gradient-to-r from-[#B91C1C] via-[#C2410C] to-[#047857] bg-clip-text text-transparent">
                हमारी वेबसाइट पर आपका स्वागत है
              </span>
            </div>
          </div>

          {/* Zone 2: 4 concise single-line nav links */}
          <nav
            aria-label="Primary Navigation"
            className="hidden md:flex items-center gap-4 lg:gap-6 text-sm font-semibold text-[#1E5631]"
          >
            <button
              type="button"
              onClick={() => navigateToSection('daily-veg', 'catalog-grid')}
              className="hover:text-[#141A15] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Vegetables
            </button>
            <button
              type="button"
              onClick={() => navigateToSection('indian-fruits', 'catalog-grid')}
              className="hover:text-[#141A15] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Fruits
            </button>
            <button
              type="button"
              onClick={() => navigateToSection('all', 'delivery-zone')}
              className="hover:text-[#141A15] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Delivery Zone
            </button>
          </nav>

          {/* Zone 3: 1 primary action */}
          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={() => setCartOpen(true)}
              className="inline-flex items-center gap-1.5 sm:gap-2 rounded-lg bg-emerald-700 px-3 sm:px-4 py-2 text-xs sm:text-sm font-semibold text-white hover:bg-emerald-800 transition-colors whitespace-nowrap shrink-0"
            >
              <ShoppingBag className="h-4 w-4" />
              <span
                key={`basket-${totalItemsInCart}-${cartSubtotal}`}
                className="tabular-nums"
              >
                {totalItemsInCart > 0
                  ? `Basket · ${totalItemsInCart} (₹${cartSubtotal})`
                  : 'Basket · 0'}
              </span>
            </button>
          </div>
        </div>
      </header>

      {viewMode === 'admin' ? (
        <main key="main-admin" className="flex-1">
          <ErrorBoundary onReset={() => setViewMode('store')}>
            <OwnerStudio
              products={effectiveProducts}
              settings={settings}
              dailyRates={dailyRates}
              todayDateKey={todayDateKey}
              festivalOffer={festivalOffer}
              onProductsUpdated={(updated) => {
                setProducts(updated);
                saveProductsToStorage(updated, true);
              }}
              onSettingsUpdated={(updated) => {
                setSettings((prev) => {
                  const next = { ...prev, ...updated };
                  saveSettingsToStorage(next, true);
                  return next;
                });
              }}
              onDailyRateUpdated={(dateKey, sheet, updatedTodayProducts) => {
                setDailyRates((prev) => {
                  const next = mergeDailyRatesMaps(prev, { [dateKey]: sheet });
                  saveDailyRatesToStorage(next);
                  return next;
                });
                if (updatedTodayProducts) {
                  setProducts(updatedTodayProducts);
                  saveProductsToStorage(updatedTodayProducts, true);
                }
              }}
              onDailyRatesMerged={(mergedRates) => {
                setDailyRates((prev) => {
                  const next = mergeDailyRatesMaps(prev, mergedRates);
                  saveDailyRatesToStorage(next);
                  return next;
                });
              }}
              onFestivalOfferUpdated={(updatedOffer) => {
                setFestivalOffer(updatedOffer);
                saveFestivalOfferToStorage(updatedOffer);
              }}
              onBackToStore={() => setViewMode('store')}
            />
          </ErrorBoundary>
        </main>
      ) : (
        <main key="main-store" className="flex-1">
          {/* Mobile Quick Jump Links */}
          <div className="flex md:hidden items-center justify-between gap-2 border-b border-[#B8DFC2] bg-[#F5FDF6] px-4 py-2 text-xs font-semibold text-[#1E5631] overflow-x-auto">
            <button
              type="button"
              onClick={() => navigateToSection('daily-veg', 'catalog-grid')}
              className="whitespace-nowrap shrink-0 px-2 py-1 hover:text-[#0B3B20]"
            >
              Vegetables
            </button>
            <button
              type="button"
              onClick={() => navigateToSection('indian-fruits', 'catalog-grid')}
              className="whitespace-nowrap shrink-0 px-2 py-1 hover:text-[#0B3B20]"
            >
              Fruits
            </button>
            <button
              type="button"
              onClick={() => setCalendarModalOpen(true)}
              className="whitespace-nowrap shrink-0 px-2 py-1 text-[#0B4725] font-bold hover:text-[#08381D]"
            >
              Rate Calendar
            </button>
            <button
              type="button"
              onClick={() => navigateToSection('all', 'delivery-zone')}
              className="whitespace-nowrap shrink-0 px-2 py-1 hover:text-[#0B3B20]"
            >
              Delivery Zone
            </button>
          </div>

          {/* Top Lal / Peele Festival Offer Banner (auto-hides when expired) */}
          {activeFestivalOffer && (
            <section
              aria-label={`${activeFestivalOffer.name} - ${activeFestivalOffer.discountPercent}% OFF`}
              className="bg-gradient-to-r from-[#B91C1C] via-[#DC2626] to-[#FACC15] text-white border-b-2 border-[#7F1D1D] shadow-sm"
            >
              <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 px-4 py-3 sm:px-6">
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="inline-flex items-center gap-1 rounded-md bg-[#FACC15] px-2.5 py-1 text-xs font-extrabold uppercase tracking-wide text-[#7F1D1D] shadow-sm">
                    <Tag className="h-3.5 w-3.5" />
                    <span>{activeFestivalOffer.discountPercent}% OFF</span>
                  </span>
                  <h2 className="font-display text-base sm:text-xl font-extrabold tracking-tight text-white">
                    {activeFestivalOffer.name} - {activeFestivalOffer.discountPercent}% OFF
                  </h2>
                </div>
                <p className="text-xs font-bold text-[#FEF08A] tabular-nums">
                  {activeFestivalOffer.applyTo === 'all'
                    ? 'Sabhi Sabzi & Fal Par Chhoot'
                    : `${activeFestivalOffer.productIds.length} Chune Hue Items Par`}{' '}
                  · {formatSlashDate(activeFestivalOffer.startDate)} - {formatSlashDate(activeFestivalOffer.endDate)}
                </p>
              </div>
            </section>
          )}

          {/* Sabse Upar Bada Board: Aaj Ka Taza Bhav + Interactive Calendar Link */}
          <DailyBhavBoard
            todayDateKey={todayDateKey}
            todaySheet={dailyRates[todayDateKey]}
            products={effectiveProducts}
            savedDateCount={Object.keys(dailyRates).length}
            festivalOffer={activeFestivalOffer}
            onOpenCalendar={() => setCalendarModalOpen(true)}
            onSelectItemForOrder={(itemName) => {
              setActiveCategory('all');
              setSearchQuery(itemName);
              document
                .getElementById('catalog-grid')
                ?.scrollIntoView({ behavior: 'smooth' });
            }}
          />

          {/* Requirement #4: Prominent Top Order & Delivery Time Banner */}
          <section className="bg-gradient-to-r from-[#0B4725] via-[#126837] to-[#178246] text-white border-b-2 border-[#08381D]">
            <div className="mx-auto max-w-6xl px-4 py-4 sm:px-6 sm:py-5">
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <div className="flex items-center gap-3.5 rounded-xl border border-white/25 bg-white/10 px-4 py-3">
                  <Clock className="h-6 w-6 shrink-0 text-emerald-100" />
                  <p className="text-base sm:text-xl font-bold tracking-tight leading-snug text-white">
                    Order Time - Shaam 3 Baje se Raat 9 Baje Tak
                  </p>
                </div>
                <div className="flex items-center gap-3.5 rounded-xl border border-white/25 bg-white/10 px-4 py-3">
                  <Truck className="h-6 w-6 shrink-0 text-emerald-100" />
                  <p className="text-base sm:text-xl font-bold tracking-tight leading-snug text-white">
                    Delivery Time - Agle Subah 9 Baje se Shaam 3 Baje Tak
                  </p>
                </div>
              </div>
            </div>
          </section>

          {/* Section 1: Premium Full-Bleed Lush Green Hero Banner + 7 Produce Showcase */}
          <section className="mx-auto max-w-6xl px-4 pt-5 pb-6 sm:px-6 sm:pt-7">
            <div className="relative overflow-hidden rounded-2xl border border-[#146B39] bg-[#0B4725] text-white shadow-md">
              <img
                src={HERO_BANNER_IMAGE}
                alt="Tazi hari sabziyan aur fal tokriyon mein saje hue"
                className="absolute inset-0 h-full w-full object-cover object-right"
                referrerPolicy="no-referrer"
              />
              <div className="relative z-10 bg-gradient-to-r from-[#062C17]/95 via-[#0B4725]/88 to-[#0B4725]/35 px-6 py-8 sm:px-10 sm:py-12 lg:py-14">
                <div className="max-w-2xl">
                  <p className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-semibold tracking-wide text-emerald-100">
                    <Leaf className="h-4 w-4 shrink-0" />
                    <span>{settings.deliveryHub} · {settings.maxRadiusKm} km Express Fresh Delivery</span>
                  </p>
                  <h1 className="mt-2.5 text-3xl sm:text-4xl lg:text-[2.75rem] font-bold leading-[1.12] tracking-tight text-white text-balance">
                    Tazi Hari Sabziyan &amp; Taaze Fal Seedha Aapke Ghar Tak
                  </h1>
                  <p className="mt-3.5 max-w-xl text-sm sm:text-base leading-relaxed text-emerald-50">
                    {settings.tagline}. Free delivery on orders ₹{settings.freeDeliveryThreshold} and above; just ₹{settings.deliveryChargeBelowThreshold} below ₹{settings.freeDeliveryThreshold}.
                  </p>

                  <div className="mt-6 flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={() =>
                        document
                          .getElementById('catalog-grid')
                          ?.scrollIntoView({ behavior: 'smooth' })
                      }
                      className="inline-flex items-center gap-2 rounded-lg bg-white px-5 py-3 text-sm font-bold text-[#0B4725] hover:bg-emerald-50 transition-colors whitespace-nowrap shrink-0 shadow-sm"
                    >
                      <span>Shop Fresh Produce</span>
                      <ArrowRight className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setCustomerModalOpen(true)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-white/40 bg-[#07341B]/70 backdrop-blur-sm px-4 py-3 text-sm font-semibold text-white hover:bg-[#0B4725] transition-colors whitespace-nowrap shrink-0 tabular-nums"
                    >
                      <BookmarkCheck className="h-4 w-4 text-emerald-200" />
                      <span key={customer ? 'cust-logged' : 'cust-guest'}>
                        {customer
                          ? `${customer.name} · Orders & Coins`
                          : 'Mere Orders & Coins'}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setPaymentModalOpen(true)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-white/40 bg-[#07341B]/70 backdrop-blur-sm px-4 py-3 text-sm font-semibold text-white hover:bg-[#0B4725] transition-colors whitespace-nowrap shrink-0"
                    >
                      <QrCode className="h-4 w-4 text-emerald-200" />
                      Payment (UPI QR)
                    </button>
                  </div>

                  <div className="mt-6 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-white/25 pt-4 text-xs text-emerald-100 tabular-nums">
                    <span>100% Khet Ki Tazi Sabzi</span>
                    <span aria-hidden="true">·</span>
                    <span>UPI: {settings.upiId}</span>
                    <span aria-hidden="true">·</span>
                    <span>WhatsApp: {settings.whatsappNumber}</span>
                  </div>
                </div>
              </div>
            </div>

            {/* Requirement #3: Top 7 Fresh Produce Photo Strip (Tazi Sabzi, Tamatar, Aloo, Pyaz, Gajar, Kela, Seb) */}
            <div className="mt-6 rounded-2xl border border-[#A6D6B3] bg-[#D9F3DF] p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3.5">
                <h2 className="text-sm sm:text-base font-bold text-[#0B4725] flex items-center gap-2">
                  <Leaf className="h-4 w-4 text-emerald-700" />
                  <span>Aaj Ki Tazi Sabziyan aur Taaze Fal</span>
                </h2>
                <span className="text-xs font-semibold text-[#1E5631]">
                  Click karke turant rate dekhein
                </span>
              </div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
                {TOP_FRESH_SHOWCASE.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveCategory(item.category);
                      setSearchQuery(item.query);
                      document
                        .getElementById('catalog-grid')
                        ?.scrollIntoView({ behavior: 'smooth' });
                    }}
                    className="group rounded-xl border border-[#9CD1AA] bg-white overflow-hidden text-center transition-transform duration-150 hover:-translate-y-0.5 hover:border-emerald-700"
                  >
                    <div className="aspect-[4/3] w-full overflow-hidden bg-[#EAF6ED]">
                      <img
                        src={item.image}
                        alt={item.label}
                        className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-105"
                        referrerPolicy="no-referrer"
                      />
                    </div>
                    <p className="bg-[#EFFAF1] px-2 py-2 text-xs sm:text-sm font-bold text-[#0C4A27] truncate">
                      {item.label}
                    </p>
                  </button>
                ))}
              </div>
            </div>

            {/* Dual Premium Lush Green Promotional Campaign Banners */}
            <div className="mt-6 grid grid-cols-1 gap-4 lg:grid-cols-12">
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  navigateToSection('leafy-herbs', 'catalog-grid');
                }}
                className="group lg:col-span-6 relative min-h-[220px] sm:min-h-[250px] overflow-hidden rounded-2xl border border-[#146B39] bg-[#0B4725] text-left shadow-sm"
              >
                <img
                  src={FARM_HARVEST_BANNER}
                  alt="Khet se seedha subah ki taazi hari sabziyan"
                  className="absolute inset-0 h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                  referrerPolicy="no-referrer"
                />
                <div className="relative z-10 flex h-full min-h-[220px] sm:min-h-[250px] flex-col justify-end bg-gradient-to-t from-[#062C17]/95 via-[#08381D]/65 to-transparent p-5 sm:p-6">
                  <p className="text-xs font-semibold uppercase tracking-wide text-emerald-200">
                    Subah Ki Taaza Harvest
                  </p>
                  <h3 className="mt-1 font-display text-xl sm:text-2xl font-bold text-white text-balance">
                    Khet Se Seedha Taazi Hari Sabziyan
                  </h3>
                  <p className="mt-1 text-xs sm:text-sm text-emerald-50">
                    Palak, Dhaniya, Bhindi, Lauki aur Matar — bina store kiye turant delivery
                  </p>
                  <span className="mt-3 inline-flex w-fit items-center gap-1.5 rounded-lg bg-white px-3.5 py-2 text-xs font-bold text-[#0B4725] group-hover:bg-emerald-50 transition-colors">
                    <span>Hari Sabziyan Dekhein</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </span>
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  navigateToSection('indian-fruits', 'catalog-grid');
                }}
                className="group lg:col-span-6 relative min-h-[220px] sm:min-h-[250px] overflow-hidden rounded-2xl border border-[#146B39] bg-[#0B4725] text-left shadow-sm"
              >
                <img
                  src={FRUITS_ORCHARD_BANNER}
                  alt="Taaze aur meethe Bharatiya fal"
                  className="absolute inset-0 h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                  referrerPolicy="no-referrer"
                />
                <div className="relative z-10 flex h-full min-h-[220px] sm:min-h-[250px] flex-col justify-end bg-gradient-to-t from-[#062C17]/95 via-[#08381D]/65 to-transparent p-5 sm:p-6">
                  <p className="text-xs font-semibold uppercase tracking-wide text-emerald-200">
                    Bharatiya Taaze Fal
                  </p>
                  <h3 className="mt-1 font-display text-xl sm:text-2xl font-bold text-white text-balance">
                    Meethe Fal &amp; Family Fruit Basket
                  </h3>
                  <p className="mt-1 text-xs sm:text-sm text-emerald-50">
                    Kashmiri Seb, Pakka Kela, Dasheri Aam aur Taaza Anar — chuninda quality
                  </p>
                  <span className="mt-3 inline-flex w-fit items-center gap-1.5 rounded-lg bg-white px-3.5 py-2 text-xs font-bold text-[#0B4725] group-hover:bg-emerald-50 transition-colors">
                    <span>Taaze Fal Dekhein</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </span>
                </div>
              </button>
            </div>
          </section>

          {/* Section 2: Category Quick-Select + Search + Product Grid */}
          <section id="catalog-grid" className="mx-auto max-w-6xl px-4 pb-12 sm:px-6">
            {/* 4-Card Category Strip */}
            <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4 mb-7">
              {STORE_CATEGORIES.map((cat) => {
                const active = activeCategory === cat.id;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() =>
                      setActiveCategory(active ? 'all' : cat.id)
                    }
                    className={`group text-left rounded-xl border overflow-hidden transition-all duration-150 ${
                      active
                        ? 'border-emerald-700 bg-white ring-2 ring-emerald-700'
                        : 'border-[#B8DFC2] bg-white hover:border-emerald-600'
                    }`}
                  >
                    <div className="aspect-[4/3] w-full overflow-hidden bg-[#EAF6ED]">
                      <img
                        src={CATEGORY_IMAGES[cat.id]}
                        alt={cat.label}
                        className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
                        referrerPolicy="no-referrer"
                      />
                    </div>
                    <div className="bg-[#F6FCF7] p-3">
                      <p className="text-sm font-bold text-[#0C4A27] truncate">{cat.label}</p>
                      <p className="mt-0.5 text-xs text-[#2D623E] truncate">{cat.hindiLabel}</p>
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Blinkit-Style Search & Filter Toolbar */}
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-y border-[#B8DFC2] py-4 mb-6">
              <div className="relative w-full sm:max-w-sm">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#2D623E]" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search aloo, tamatar, bhindi, aam, kela..."
                  className="w-full rounded-lg border border-[#A6D6B3] bg-white pl-9 pr-3 py-2.5 text-sm text-[#102617] placeholder:text-[#577B61] focus:border-emerald-700 focus:outline-none"
                />
              </div>

              <div className="flex items-center gap-1.5 overflow-x-auto pb-1 sm:pb-0">
                <button
                  type="button"
                  onClick={() => setActiveCategory('all')}
                  className={`rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                    activeCategory === 'all'
                      ? 'bg-emerald-700 text-white'
                      : 'bg-[#D7F0DC] text-[#0E4826] hover:bg-[#C3E8CB]'
                  }`}
                >
                  All Produce ({effectiveProducts.length})
                </button>
                {STORE_CATEGORIES.map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setActiveCategory(cat.id)}
                    className={`rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                      activeCategory === cat.id
                        ? 'bg-emerald-700 text-white'
                        : 'bg-[#D7F0DC] text-[#0E4826] hover:bg-[#C3E8CB]'
                    }`}
                  >
                    {cat.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Product Grid */}
            {loadingStore ? (
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
                {Array.from({ length: 8 }).map((_, idx) => (
                  <div
                    key={idx}
                    className="h-64 rounded-xl border border-[#B8DFC2] bg-white animate-pulse"
                  />
                ))}
              </div>
            ) : filteredProducts.length === 0 ? (
              <div className="rounded-xl border border-[#B8DFC2] bg-white p-12 text-center">
                <p className="text-base font-semibold text-[#102617]">
                  No vegetables or fruits matched "{searchQuery}"
                </p>
                <p className="mt-1 text-sm text-[#2D623E]">
                  Try searching another name or reset the category filter.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setActiveCategory('all');
                  }}
                  className="mt-4 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800"
                >
                  Show All Produce
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 lg:grid-cols-4 sm:gap-5">
                {filteredProducts.map((product) => {
                  const customOptions = getFilledCustomOptions(product);
                  const pricing = resolveProductPricing(
                    product,
                    selectedOptions[product.id],
                    activeFestivalOffer,
                    todayDateKey
                  );
                  const activeUnit = pricing.unit;
                  const activePrice = pricing.finalPrice;
                  const activeOptionLabel = pricing.optionLabel;
                  const cartKey = getCartItemKey(product.id, activeOptionLabel);
                  const qty = cartQtyMap.get(cartKey) || 0;
                  const showMrpStrike =
                    !pricing.hasOffer && !pricing.isCustomOption && product.mrp > activePrice;

                  return (
                    <article
                      key={product.id}
                      className="group flex flex-col rounded-xl border border-[#B8DFC2] bg-white overflow-hidden transition-transform duration-150 hover:-translate-y-0.5 hover:border-emerald-600 hover:shadow-sm"
                    >
                      {/* Visual Zone (~65% height) */}
                      <div className="relative aspect-[4/3] w-full overflow-hidden bg-[#EAF6ED]">
                        <ProduceVisual
                          illustrationKey={product.illustrationKey}
                          customImage={product.customImage}
                          name={product.name}
                        />
                        {pricing.hasOffer && (
                          <span className="absolute top-2 left-2 rounded-md bg-[#DC2626] px-2 py-0.5 text-[10px] font-extrabold tracking-wide text-[#FEF08A] shadow-sm tabular-nums">
                            {pricing.discountPercent}% OFF
                          </span>
                        )}
                        {!product.inStock && (
                          <div className="absolute inset-0 flex items-center justify-center bg-white/75">
                            <span className="text-xs font-bold uppercase tracking-wide text-red-700">
                              Out of Stock
                            </span>
                          </div>
                        )}
                      </div>

                      {/* Details Zone */}
                      <div className="flex flex-1 flex-col justify-between p-3.5">
                        <div>
                          <div className="flex items-center gap-1.5 text-[11px] text-[#536055] truncate">
                            <span>{categoryLabelMap.get(product.category)}</span>
                            <span aria-hidden="true">·</span>
                            <span
                              key={`${product.id}-unit-${activeUnit}`}
                              className="tabular-nums font-medium"
                            >
                              {activeUnit}
                            </span>
                            {(product.coins || 0) > 0 && (
                              <span
                                key="item-coins"
                                className="font-semibold text-emerald-800 tabular-nums"
                              >
                                · +{product.coins} Coins
                              </span>
                            )}
                            {product.codEnabled === false && (
                              <span key="upi-only" className="font-semibold text-amber-800">
                                · Sirf UPI
                              </span>
                            )}
                          </div>
                          <h3 className="mt-1 text-sm sm:text-[15px] font-semibold leading-snug text-[#141A15] line-clamp-1">
                            {product.name}
                          </h3>
                          {product.hindiName && (
                            <p className="text-xs text-[#536055] truncate">
                              {product.hindiName}
                            </p>
                          )}

                          {customOptions.length > 0 && (
                            <div
                              className="mt-2.5 flex flex-wrap gap-1.5 sm:gap-2"
                              role="group"
                              aria-label={`${product.name} custom options`}
                            >
                              {customOptions.map((opt) => {
                                const isSelected = activeOptionLabel === opt.label;
                                return (
                                  <button
                                    key={opt.label}
                                    type="button"
                                    aria-pressed={isSelected}
                                    onClick={() =>
                                      setSelectedOptions((prev) => ({
                                        ...prev,
                                        [product.id]: opt.label,
                                      }))
                                    }
                                    className={`min-h-[34px] flex-1 min-w-[calc(50%-0.25rem)] rounded-lg border-2 px-2 py-1 text-[11px] sm:text-xs font-bold leading-tight transition-colors tabular-nums ${
                                      isSelected
                                        ? 'border-emerald-700 bg-emerald-700 text-white shadow-sm'
                                        : 'border-[#A6D6B3] bg-[#F5FDF6] text-[#0C4A27] hover:border-emerald-600 hover:bg-[#DFF4E3]'
                                    }`}
                                  >
                                    {opt.label}
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>

                        <div className="mt-3 flex items-center justify-between gap-2">
                          <div
                            key={`${product.id}-price-${activeUnit}-${activePrice}-${pricing.basePrice}-${pricing.hasOffer ? 'offer' : 'std'}`}
                            className="flex items-baseline gap-1.5 tabular-nums"
                          >
                            {pricing.hasOffer ? (
                              <>
                                <span className="text-[11px] text-[#7A867B] line-through">
                                  {pricing.basePrice} Rs
                                </span>
                                <span className="text-xs sm:text-sm font-bold text-[#B91C1C]">
                                  {activePrice} Rs
                                </span>
                              </>
                            ) : (
                              <>
                                <span className="text-xs sm:text-[13px] font-bold text-[#141A15]">
                                  {activePrice} Rs
                                </span>
                                {showMrpStrike && (
                                  <span className="text-[11px] text-[#7A867B] line-through">
                                    {product.mrp} Rs
                                  </span>
                                )}
                              </>
                            )}
                          </div>

                          {!product.inStock || !settings.storeOpen ? (
                            <button
                              key="btn-disabled"
                              type="button"
                              disabled
                              className="rounded-lg border border-[#E2E7DD] bg-[#F7F8F5] px-3 py-1.5 text-xs font-semibold text-[#7A867B] cursor-not-allowed whitespace-nowrap shrink-0"
                            >
                              <span key={settings.storeOpen ? 'sold-out' : 'closed'}>
                                {settings.storeOpen ? 'Sold Out' : 'Closed'}
                              </span>
                            </button>
                          ) : qty === 0 ? (
                            <button
                              key={`btn-add-${cartKey}`}
                              type="button"
                              onClick={() =>
                                updateCartQty(product.id, 1, activeOptionLabel, activePrice)
                              }
                              className="rounded-lg border border-emerald-700 bg-emerald-50/70 px-3.5 py-1.5 text-xs font-bold text-emerald-800 hover:bg-emerald-700 hover:text-white transition-colors whitespace-nowrap shrink-0"
                            >
                              ADD
                            </button>
                          ) : (
                            <div
                              key={`btn-qty-${cartKey}`}
                              className="flex items-center gap-1 rounded-lg bg-emerald-700 px-1 py-0.5 text-white shrink-0"
                            >
                              <button
                                type="button"
                                onClick={() =>
                                  updateCartQty(product.id, -1, activeOptionLabel, activePrice)
                                }
                                className="flex h-7 w-7 items-center justify-center rounded hover:bg-emerald-800"
                                aria-label={`Remove one ${product.name}`}
                              >
                                <Minus className="h-3.5 w-3.5" />
                              </button>
                              <span
                                key={`qty-${cartKey}-${qty}`}
                                className="min-w-[1.25rem] text-center text-xs font-bold tabular-nums"
                              >
                                {qty}
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  updateCartQty(product.id, 1, activeOptionLabel, activePrice)
                                }
                                className="flex h-7 w-7 items-center justify-center rounded hover:bg-emerald-800"
                                aria-label={`Add one ${product.name}`}
                              >
                                <Plus className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>

          {/* Panoramic Mandi Quality & Free Delivery Trust Banner */}
          <section className="mx-auto max-w-6xl px-4 pb-10 sm:px-6">
            <div className="relative overflow-hidden rounded-2xl border border-[#146B39] bg-[#0B4725] text-white shadow-sm">
              <img
                src={MANDI_QUALITY_BANNER}
                alt="Taazi mandi quality sabzi aur fal"
                className="absolute inset-0 h-full w-full object-cover"
                referrerPolicy="no-referrer"
              />
              <div className="relative z-10 flex flex-col gap-5 bg-gradient-to-r from-[#062C17]/95 via-[#0B4725]/88 to-[#0B4725]/60 px-6 py-7 sm:flex-row sm:items-center sm:justify-between sm:px-9 sm:py-8">
                <div className="max-w-xl">
                  <p className="text-xs font-semibold uppercase tracking-wide text-emerald-200">
                    SmallTokri Quality Promise
                  </p>
                  <h2 className="mt-1 font-display text-2xl sm:text-3xl font-bold text-white text-balance">
                    ₹{settings.freeDeliveryThreshold}+ Par Free Delivery · 100% Taazi Quality Guarantee
                  </h2>
                  <p className="mt-1.5 text-sm text-emerald-50">
                    Shaam ko aaram se order karein, agle subah khet se aayi taazi sabzi seedhe aapke darwaze par pahunchegi.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-3 shrink-0">
                  <button
                    type="button"
                    onClick={() => setPaymentModalOpen(true)}
                    className="inline-flex items-center gap-2 rounded-lg bg-white px-4 py-2.5 text-xs sm:text-sm font-bold text-[#0B4725] hover:bg-emerald-50 transition-colors whitespace-nowrap"
                  >
                    <QrCode className="h-4 w-4" />
                    <span>UPI QR Dekhein</span>
                  </button>
                  <a
                    href={directWhatsappOrderUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-2 rounded-lg border border-white/40 bg-[#07341B]/75 px-4 py-2.5 text-xs sm:text-sm font-semibold text-white hover:bg-[#0B4725] transition-colors whitespace-nowrap"
                  >
                    <Send className="h-4 w-4" />
                    <span>WhatsApp Order</span>
                  </a>
                </div>
              </div>
            </div>
          </section>

          {/* Section 3: Delivery Zone & Payment Terms */}
          <section
            id="delivery-zone"
            className="border-t border-[#B8DFC2] bg-[#DFF4E3] py-12"
          >
            <div className="mx-auto max-w-6xl px-4 sm:px-6">
              <div className="grid grid-cols-1 gap-8 lg:grid-cols-12 items-start">
                <div className="lg:col-span-5">
                  <p className="text-xs font-semibold uppercase tracking-wide text-emerald-800">
                    Local Delivery Policy
                  </p>
                  <h2 className="mt-2 text-2xl sm:text-3xl font-bold text-[#0C4A27]">
                    {settings.deliveryHub} Delivery Area
                  </h2>
                  <p className="mt-2.5 text-sm leading-relaxed text-[#1E5631]">
                    We deliver freshly hand-picked Indian vegetables and fruits within{' '}
                    <strong className="text-[#0C4A27]">{settings.maxRadiusKm} km</strong> of{' '}
                    {settings.deliveryHub}. Orders of ₹{settings.freeDeliveryThreshold} or more ship free; orders below ₹{settings.freeDeliveryThreshold} carry a flat ₹{settings.deliveryChargeBelowThreshold} delivery fee.
                  </p>
                </div>

                <div className="lg:col-span-7 grid grid-cols-1 gap-4 sm:grid-cols-2">
                  {/* Interactive Distance Check */}
                  <div className="rounded-xl border border-[#B8DFC2] bg-white p-5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[#0C4A27]">
                        <MapPin className="h-4 w-4 text-emerald-700" />
                        Check Your Distance
                      </span>
                      <span className="text-sm font-bold tabular-nums text-[#0C4A27]">
                        {distanceKm.toFixed(1)} km
                      </span>
                    </div>
                    <input
                      type="range"
                      min="0.5"
                      max="8"
                      step="0.5"
                      value={distanceKm}
                      onChange={(e) => setDistanceKm(Number(e.target.value))}
                      aria-label="Distance from Nooruddinpur Toll Plaza in kilometers"
                      className="mt-3 w-full accent-emerald-700"
                    />
                    <p
                      className={`mt-2.5 text-xs font-medium ${
                        isWithinZone ? 'text-emerald-800' : 'text-red-700'
                      }`}
                    >
                      {isWithinZone
                        ? `Eligible for delivery (${distanceKm.toFixed(1)} km ≤ ${settings.maxRadiusKm} km limit).`
                        : `Outside ${settings.maxRadiusKm} km delivery zone from ${settings.deliveryHub}.`}
                    </p>
                  </div>

                  {/* Payment & Direct WhatsApp */}
                  <div className="rounded-xl border border-[#B8DFC2] bg-white p-5 space-y-3 text-xs">
                    <p className="text-sm font-bold text-[#0C4A27]">
                      Fast UPI &amp; WhatsApp Ordering
                    </p>
                    <p className="text-[#1E5631]">
                      UPI ID:{' '}
                      <span className="font-semibold text-[#0C4A27]">{settings.upiId}</span>
                    </p>
                    <p className="text-[#1E5631]">
                      WhatsApp:{' '}
                      <span className="font-semibold tabular-nums text-[#0C4A27]">
                        {settings.whatsappNumber}
                      </span>
                    </p>
                    <p className="text-[#1E5631] tabular-nums">
                      Free Delivery ≥ ₹{settings.freeDeliveryThreshold} · Under ₹{settings.freeDeliveryThreshold}: ₹{settings.deliveryChargeBelowThreshold}
                    </p>
                    <div className="flex flex-wrap gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setPaymentModalOpen(true)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B4725] px-3 py-2 text-xs font-semibold text-white hover:bg-[#08381D] transition-colors"
                      >
                        <QrCode className="h-3.5 w-3.5" />
                        Payment (UPI QR)
                      </button>
                      <a
                        href={directWhatsappOrderUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-800 transition-colors"
                      >
                        <Send className="h-3.5 w-3.5" />
                        Order on WhatsApp
                      </a>
                      <button
                        type="button"
                        onClick={() => setCustomerModalOpen(true)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[#A6D6B3] bg-[#F5FDF6] px-3 py-2 text-xs font-semibold text-[#0C4A27] hover:bg-[#DFF4E3] transition-colors"
                      >
                        <BookmarkCheck className="h-3.5 w-3.5 text-emerald-700" />
                        <span>Mere Orders, Coins &amp; Address</span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </section>
        </main>
      )}

      {/* Requirement #5: Bottom Tagline Banner + Lush Green Footer */}
      <footer className="border-t border-[#156B39] bg-[#0B3B20] text-white">
        <div className="border-b border-white/15 bg-gradient-to-r from-[#0F542D] via-[#15713D] to-[#0F542D] px-4 py-5 text-center sm:px-6">
          <p className="font-display text-base sm:text-xl font-bold tracking-tight text-white">
            Shaam ko Order, Subah Tazi Fresh Sabziyan Seedha Khet Se Ghar Tak
          </p>
        </div>

        <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-7 sm:flex-row sm:items-center sm:justify-between sm:px-6 text-xs text-emerald-100">
          <div className="space-y-1">
            <p className="inline-flex items-center gap-2 font-display text-sm font-bold text-white">
              <img
                src={SMALLTOKRI_LOGO_IMAGE}
                alt="SmallTokri Logo"
                className="h-7 w-7 rounded-full object-cover border border-emerald-300/70 bg-white"
                referrerPolicy="no-referrer"
              />
              <span>{settings.storeName}</span>
            </p>
            <p>
              Within {settings.maxRadiusKm} km of {settings.deliveryHub} · WhatsApp{' '}
              <span className="tabular-nums">{settings.whatsappNumber}</span> · UPI{' '}
              {settings.upiId}
            </p>
          </div>
          <div className="flex items-center gap-5">
            <button
              type="button"
              onClick={() => navigateToSection('all', 'catalog-grid')}
              className="hover:text-white hover:underline underline-offset-4"
            >
              Catalog
            </button>
            <button
              type="button"
              onClick={() => setCustomerModalOpen(true)}
              className="hover:text-white hover:underline underline-offset-4"
            >
              Mere Orders
            </button>
            <button
              type="button"
              onClick={() => navigateToSection('all', 'delivery-zone')}
              className="hover:text-white hover:underline underline-offset-4"
            >
              Delivery Rules
            </button>
            <button
              type="button"
              onClick={() => {
                setViewMode('admin');
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              aria-label="Owner Login"
              title="Owner Access"
              className="ml-2 inline-flex h-6 w-6 items-center justify-center rounded text-emerald-200/40 hover:text-emerald-100 transition-colors"
            >
              <Lock className="h-3 w-3" />
            </button>
          </div>
        </div>
      </footer>

      {/* Compact Bottom Basket Bar when items are in basket */}
      {viewMode === 'store' &&
        totalItemsInCart > 0 &&
        !cartOpen &&
        !checkoutOpen &&
        !paymentModalOpen &&
        !customerModalOpen && (
        <div className="sticky bottom-3 z-30 mx-auto w-full max-w-2xl px-4 pb-1">
          <div className="flex items-center justify-between gap-3 rounded-xl border border-emerald-800/20 bg-[#141A15] px-4 py-2.5 text-white shadow-xl">
            <button
              type="button"
              onClick={() => setCartOpen(true)}
              className="text-left min-w-0"
            >
              <p className="text-xs font-semibold tabular-nums">
                {totalItemsInCart} {totalItemsInCart === 1 ? 'item' : 'items'} · ₹{cartGrandTotal}
              </p>
              <p className="text-[11px] text-white/75 truncate tabular-nums">
                {cartDeliveryFee === 0
                  ? 'Free delivery unlocked'
                  : `Includes ₹${cartDeliveryFee} delivery`}
              </p>
            </button>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setPaymentModalOpen(true)}
                className="inline-flex items-center gap-1 rounded-lg border border-white/25 bg-white/10 px-3 py-2 text-xs font-semibold text-white hover:bg-white/20 transition-colors whitespace-nowrap"
              >
                <QrCode className="h-3.5 w-3.5" />
                <span>Payment</span>
              </button>
              <button
                type="button"
                onClick={() => setCheckoutOpen(true)}
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-500 transition-colors whitespace-nowrap"
              >
                <Send className="h-3.5 w-3.5" />
                <span>Abhi Order Kare</span>
              </button>
            </div>
          </div>
        </div>
      )}

      <ErrorBoundary onReset={() => setCartOpen(false)}>
        <CartDrawer
          isOpen={cartOpen}
          onClose={() => setCartOpen(false)}
          cart={cart}
          products={effectiveProducts}
          settings={settings}
          festivalOffer={activeFestivalOffer}
          todayDateKey={todayDateKey}
          onUpdateQty={updateCartQty}
          onClearCart={clearCart}
          onOpenPayment={() => {
            setCartOpen(false);
            setPaymentModalOpen(true);
          }}
          onCheckout={() => {
            setCartOpen(false);
            setCheckoutOpen(true);
          }}
        />
      </ErrorBoundary>

      <ErrorBoundary onReset={() => setCheckoutOpen(false)}>
        <CheckoutModal
          isOpen={checkoutOpen}
          onClose={() => setCheckoutOpen(false)}
          cart={cart}
          products={effectiveProducts}
          settings={settings}
          festivalOffer={activeFestivalOffer}
          todayDateKey={todayDateKey}
          selectedDistanceKm={distanceKm}
          onDistanceChange={setDistanceKm}
          onClearCart={clearCart}
          customer={customer}
          onCustomerChange={handleCustomerChange}
        />
      </ErrorBoundary>

      <ErrorBoundary onReset={() => setCustomerModalOpen(false)}>
        <CustomerAccountModal
          isOpen={customerModalOpen}
          onClose={() => setCustomerModalOpen(false)}
          settings={settings}
          customer={customer}
          onCustomerChange={handleCustomerChange}
        />
      </ErrorBoundary>

      <ErrorBoundary onReset={() => setPaymentModalOpen(false)}>
        <PaymentModal
          isOpen={paymentModalOpen}
          onClose={() => setPaymentModalOpen(false)}
          settings={settings}
          amount={cartGrandTotal}
        />
      </ErrorBoundary>

      <ErrorBoundary onReset={() => setCalendarModalOpen(false)}>
        <DailyRateCalendarModal
          isOpen={calendarModalOpen}
          onClose={() => setCalendarModalOpen(false)}
          todayDateKey={todayDateKey}
          dailyRates={dailyRates}
          liveProducts={effectiveProducts}
        />
      </ErrorBoundary>
    </div>
  );
}
