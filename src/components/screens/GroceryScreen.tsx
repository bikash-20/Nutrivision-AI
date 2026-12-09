import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Check,
  CheckCheck,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Share2,
  ShoppingBag,
  Sparkles,
  Trash,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import { T, MOCK_NUTRITION_DB } from '../../data';
import { useTokens } from '../../theme/useTokens';
import type { GroceryItem, GroceryList, UserProfile } from '../../types/schemas';
import {
  addGroceryItem as apiAddItem,
  addGroceryItemsBatch,
  clearCheckedGroceryItems,
  clearGroceryList,
  generateSmartGroceryPlan,
  getGroceryList,
  getMealHistory,
  refreshGroceryPrices,
  removeGroceryItem as apiRemoveItem,
  resolveDailyGroceryBudget,
  searchGroceryCatalog,
  toggleGroceryItem as apiToggle,
  updateGroceryPrice as apiUpdatePrice,
  type GroceryCatalogItem,
  type SmartGroceryPlan,
} from '../../lib/api';
import { getDynamicTargets } from '../../lib/personalize';
import ConfidenceRing from '../ConfidenceRing';
import SectionLabel from '../SectionLabel';
import { LocalizedContent, useLanguage } from '../../i18n/LanguageContext';
import { toBengaliDigits } from '../../lib/format';
import { resolveMarketPrice } from '../../lib/marketPrices';
import { fetchBatchLivePrices, fetchLivePrice } from '../../lib/priceScraper';
import { triggerHaptic } from '../../lib/haptics';

const container = {
  hidden: {},
  show: { transition: { staggerChildren: 0.05, delayChildren: 0.04 } },
};

const groupVariant: import('framer-motion').Variants = {
  hidden: { opacity: 0, y: 10 },
  show: { opacity: 1, y: 0, transition: { duration: 0.35, ease: [0.22, 1, 0.36, 1] as unknown as 'easeOut' } },
};

type FilterMode = 'all' | 'todo' | 'bought';

function inferLocalCategory(name: string): string {
  const l = name.toLowerCase();
  if (/chicken|beef|mutton|fish|ilish|rui|egg|dim|paneer|tofu|milk|yogurt|shrimp|chingri|ডিম|মাছ|মাংস|দুধ/.test(l)) {
    return 'Protein';
  }
  if (/rice|chal|atta|flour|oats|dal|lentil|chola|chickpea|bread|pasta|oil|ghee|চাল|আটা|ডাল|তেল/.test(l)) {
    return 'Grains & staples';
  }
  return 'Produce';
}

interface DisplayGroup {
  cat: string;
  items: GroceryItem[];
}

interface GroceryScreenProps {
  profile: UserProfile;
}

export default function GroceryScreen({ profile }: GroceryScreenProps) {
  const { theme } = useTokens();
  const isDark = theme === 'dark';
  const { foodName, language } = useLanguage();
  const isBn = language === 'bn';

  const dynamicTargets = useMemo(() => getDynamicTargets(profile), [profile]);
  const servings = Math.max(1, profile.serving || 1);
  const dailyBudget = useMemo(() => resolveDailyGroceryBudget(profile), [profile]);

  const [groups, setGroups] = useState<DisplayGroup[]>([]);
  const [budget, setBudget] = useState<number>(dailyBudget);
  const [filter, setFilter] = useState<FilterMode>('all');
  const [toast, setToast] = useState<string | null>(null);
  const [addingAt, setAddingAt] = useState<number | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [mealCount, setMealCount] = useState<number | null>(null);
  const [planningSmart, setPlanningSmart] = useState(false);
  const [refreshingPrices, setRefreshingPrices] = useState(false);
  const [lastPlan, setLastPlan] = useState<SmartGroceryPlan | null>(null);
  const [liveCountBanner, setLiveCountBanner] = useState<number>(0);
  const [livePriceMap, setLivePriceMap] = useState<Record<string, { live: boolean; source?: string }>>(() => {
    try {
      const raw = localStorage.getItem('nv_grocery_live_badges_v1');
      if (!raw) return {};
      const parsed = JSON.parse(raw) as { ts?: number; map?: Record<string, { live: boolean; source?: string }> };
      if (parsed?.ts && Date.now() - parsed.ts < 30 * 60 * 1000 && parsed.map) {
        return parsed.map;
      }
    } catch {
      // ignore storage errors
    }
    return {};
  });

  // Quick Catalog Search state
  const [searchQuery, setSearchQuery] = useState('');
  const [catalogHits, setCatalogHits] = useState<GroceryCatalogItem[]>([]);
  const [searchingCatalog, setSearchingCatalog] = useState(false);

  const nextIdRef = useRef(100);
  const probedBaseNamesRef = useRef<Set<string>>(new Set());
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const persistLiveBadges = useCallback((nextMap: Record<string, { live: boolean; source?: string }>) => {
    try {
      localStorage.setItem('nv_grocery_live_badges_v1', JSON.stringify({ ts: Date.now(), map: nextMap }));
    } catch {
      // ignore storage quota errors
    }
  }, []);

  const triggerToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 2400);
  }, []);

  const loadData = useCallback(() => {
    getGroceryList(profile).then((list: GroceryList) => {
      setGroups(list.groups.map((g) => ({ cat: g.category, items: g.items })));
      setBudget(list.budget > 0 ? list.budget : dailyBudget);
      setLoading(false);
    });
    getMealHistory().then((h) => {
      setMealCount(h.length);
    });
  }, [profile, dailyBudget]);

  useEffect(() => {
    loadData();
    const handleUpdate = () => loadData();
    window.addEventListener('grocery-updated', handleUpdate);
    window.addEventListener('profile-updated', handleUpdate);
    window.addEventListener('storage', handleUpdate);
    return () => {
      window.removeEventListener('grocery-updated', handleUpdate);
      window.removeEventListener('profile-updated', handleUpdate);
      window.removeEventListener('storage', handleUpdate);
    };
  }, [loadData]);

  useEffect(() => {
    setBudget(dailyBudget);
  }, [dailyBudget]);

  // Progressive, deduplicated batch probe for unprobed grocery items to surface green-dot Live hints
  useEffect(() => {
    const stripQty = (name: string) => name.replace(/\s*\([^)]*\)\s*$/, '').trim() || name;
    const flatItems = groups.flatMap((g) => g.items);
    if (flatItems.length === 0) return;

    // Group items by normalized base name so 41 items with duplicates only probe unique names
    const itemsByBase = new Map<string, GroceryItem[]>();
    const uniqueToProbe: Array<{ base: string; query: string }> = [];

    for (const it of flatItems) {
      const cleanName = stripQty(it.name);
      const base = cleanName.toLowerCase();
      const bucket = itemsByBase.get(base) ?? [];
      bucket.push(it);
      itemsByBase.set(base, bucket);

      if (!probedBaseNamesRef.current.has(base)) {
        probedBaseNamesRef.current.add(base);
        uniqueToProbe.push({ base, query: cleanName });
      }
    }

    if (uniqueToProbe.length === 0) return;

    // Chunk into small batches of 8 unique items so green Live badges stream in within ~1-2s
    const CHUNK_SIZE = 8;
    const runChunks = async () => {
      for (let i = 0; i < uniqueToProbe.length; i += CHUNK_SIZE) {
        if (!isMountedRef.current) return;
        const slice = uniqueToProbe.slice(i, i + CHUNK_SIZE);
        try {
          const resMap = await fetchBatchLivePrices(slice.map((s) => ({ name: s.query })));
          if (!isMountedRef.current) return;

          const batchUpdates: Record<string, { live: boolean; source?: string }> = {};
          let liveHits = 0;

          for (const s of slice) {
            const hit = resMap[s.base];
            if (hit?.is_live_price && hit.price_bdt > 0) {
              const matchedItems = itemsByBase.get(s.base) ?? [];
              for (const item of matchedItems) {
                batchUpdates[item.id] = { live: true, source: hit.source };
                liveHits++;
              }
            }
          }

          if (liveHits > 0) {
            setLivePriceMap((prev) => {
              const merged = { ...prev, ...batchUpdates };
              persistLiveBadges(merged);
              return merged;
            });
            setLiveCountBanner((prev) => prev + liveHits);
          }
        } catch {
          // Graceful fallback — allow retry on manual refresh
        }
      }
    };

    void runChunks();
  }, [groups, persistLiveBadges]);

  // Debounced catalog search
  useEffect(() => {
    const q = searchQuery.trim();
    if (q.length < 2) {
      setCatalogHits([]);
      setSearchingCatalog(false);
      return;
    }
    let cancelled = false;
    setSearchingCatalog(true);
    const t = setTimeout(async () => {
      const hits = await searchGroceryCatalog(q, 8);
      if (!cancelled) {
        if (hits.length > 0) {
          setCatalogHits(hits);
        } else {
          // Local instant fallback match so autocomplete always feels alive even offline
          const local = resolveMarketPrice(q);
          setCatalogHits([
            {
              name: q,
              name_bn: local.name_bn || q,
              category: inferLocalCategory(q),
              unit: local.unitLabel || '1 kg',
              price_bdt: local.unitPrice,
            },
          ]);
        }
        setSearchingCatalog(false);
      }
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [searchQuery]);

  // Clear All confirmation auto-timeout
  useEffect(() => {
    if (!confirmingClear) return;
    const t = setTimeout(() => setConfirmingClear(false), 3000);
    return () => clearTimeout(t);
  }, [confirmingClear]);

  // Computed analytics (Planned vs Spent vs Weekly Cap vs Per-Person)
  const allItems = useMemo(() => groups.flatMap((g) => g.items), [groups]);
  const totalItems = allItems.length;
  const boughtCount = useMemo(() => allItems.filter((i) => i.checked).length, [allItems]);
  const todoCount = totalItems - boughtCount;
  const plannedTotal = useMemo(() => Math.round(allItems.reduce((s, i) => s + i.price, 0)), [allItems]);
  const totalSpent = useMemo(
    () => Math.round(allItems.filter((i) => i.checked).reduce((s, i) => s + i.price, 0)),
    [allItems],
  );
  const weeklyCap = Math.max(1, Math.round(budget * 7));
  const remainingPlanned = Math.max(0, weeklyCap - plannedTotal);
  const perPersonPlanned = Math.round(plannedTotal / servings);
  const spentPct = Math.min(100, Math.round((totalSpent / weeklyCap) * 100));
  const plannedPct = Math.min(100, Math.round((plannedTotal / weeklyCap) * 100));
  const overBudget = plannedTotal > weeklyCap;

  const filteredGroups = useMemo(() => {
    return groups
      .map((g) => ({
        ...g,
        items: g.items.filter((i) => {
          if (filter === 'todo') return !i.checked;
          if (filter === 'bought') return i.checked;
          return true;
        }),
      }))
      .filter((g) => g.items.length > 0 || filter === 'all');
  }, [groups, filter]);

  // Active profile constraints summary pills
  const profileConstraints = useMemo(() => {
    const chips: string[] = [
      `${isBn ? toBengaliDigits(dynamicTargets.kcal) : dynamicTargets.kcal} kcal`,
      `${isBn ? toBengaliDigits(servings) : servings}${isBn ? ' জন' : 'p'}`,
    ];
    if (profile.dietType) chips.push(profile.dietType);
    if (profile.goals.diabetic || profile.medicalConditions?.some((c) => c.includes('diabet'))) {
      chips.push(isBn ? 'কম জিআই' : 'Low-GI');
    }
    if (profile.medicalConditions?.includes('hypertension')) {
      chips.push(isBn ? 'কম সোডিয়াম' : 'Low-Na');
    }
    if (profile.goals.protein) chips.push(isBn ? 'উচ্চ প্রোটিন' : 'High-Protein');
    if (profile.allergens?.length) {
      chips.push(`${isBn ? 'বর্জন: ' : 'No '}${profile.allergens.slice(0, 2).join(', ')}`);
    }
    return chips;
  }, [profile, dynamicTargets.kcal, servings, isBn]);

  const handleSmartPlan = async () => {
    setPlanningSmart(true);
    triggerHaptic('light');
    try {
      const plan = await generateSmartGroceryPlan(profile, {
        apply: true,
        replaceExisting: totalItems === 0,
        useLivePrices: false,
      });
      setLastPlan(plan);
      loadData();
      triggerHaptic('success');
      triggerToast(
        isBn
          ? `প্রোফাইল অনুযায়ী ${toBengaliDigits(plan.items.length)}টি সাপ্তাহিক বাজার উপাদান তৈরি হয়েছে (৳${toBengaliDigits(plan.planned_total_bdt)})`
          : `Built ${plan.items.length}-item weekly plan (৳${plan.planned_total_bdt}) for your profile`,
      );
    } catch {
      triggerHaptic('warning');
      triggerToast(isBn ? 'স্মার্ট পরিকল্পনা তৈরি ব্যর্থ হয়েছে' : 'Failed to build smart plan');
    } finally {
      setPlanningSmart(false);
    }
  };

  const handleRefreshPrices = async () => {
    if (totalItems === 0 || refreshingPrices) return;
    setRefreshingPrices(true);
    probedBaseNamesRef.current.clear();
    triggerHaptic('light');
    try {
      const res = await refreshGroceryPrices();
      let liveCount = res.live_count;
      const nextMap: Record<string, { live: boolean; source?: string }> = {};

      if (res.live_item_ids && res.live_item_ids.length > 0) {
        for (const id of res.live_item_ids) {
          nextMap[id] = { live: true, source: res.price_sources?.[id] };
        }
      } else {
        // Fallback client batch probe (handles local-only or older backend deploys)
        const stripQty = (name: string) => name.replace(/\s*\([^)]*\)\s*$/, '').trim() || name;
        const flat = groups.flatMap((g) => g.items);
        const unique = Array.from(new Set(flat.map((it) => stripQty(it.name))));
        const resMap = await fetchBatchLivePrices(unique.map((name) => ({ name })));
        for (const it of flat) {
          const hit = resMap[stripQty(it.name).toLowerCase()];
          if (hit?.is_live_price && hit.price_bdt > 0) {
            nextMap[it.id] = { live: true, source: hit.source };
            liveCount++;
          }
        }
      }

      setLiveCountBanner(liveCount);
      if (Object.keys(nextMap).length > 0) {
        setLivePriceMap((prev) => {
          const merged = { ...prev, ...nextMap };
          persistLiveBadges(merged);
          return merged;
        });
      }
      loadData();
      triggerHaptic('success');
      triggerToast(
        res.updated_count > 0
          ? (isBn
              ? `${toBengaliDigits(res.updated_count)}টি পণ্যের লাইভ বাজারদর আপডেট হয়েছে`
              : `Updated ${res.updated_count} item prices from live market`)
          : (isBn
              ? 'সব পণ্যের বাজারদর যাচাই সম্পন্ন (TCB/লাইভ)'
              : 'Prices verified against latest market feed'),
      );
    } catch {
      triggerToast(isBn ? 'বাজারদর রিফ্রেশ করা যায়নি' : 'Could not refresh live prices');
    } finally {
      setRefreshingPrices(false);
    }
  };

  const handleClearChecked = async () => {
    if (boughtCount === 0) return;
    triggerHaptic('light');
    const res = await clearCheckedGroceryItems();
    loadData();
    triggerToast(
      isBn
        ? `${toBengaliDigits(res.removed)}টি কেনা উপাদান সরানো হয়েছে`
        : `Cleared ${res.removed} bought item${res.removed !== 1 ? 's' : ''}`,
    );
  };

  const handleQuickAddFromCatalog = async (catItem: GroceryCatalogItem) => {
    triggerHaptic('success');
    const label = `${catItem.name} (1 ${catItem.unit})`;
    setSearchQuery('');
    setCatalogHits([]);
    await apiAddItem(catItem.category || 'Produce', label, Math.round(catItem.price_bdt));
    loadData();
    triggerToast(isBn ? `${catItem.name_bn} তালিকায় যোগ হয়েছে` : `Added ${catItem.name}`);
  };

  const toggle = async (gid: string) => {
    triggerHaptic('toggle');
    setGroups((gs) =>
      gs.map((g) => ({
        ...g,
        items: g.items.map((i) => (i.id === gid ? { ...i, checked: !i.checked } : i)),
      })),
    );
    await apiToggle(gid);
  };

  const remove = async (gid: string) => {
    triggerHaptic('warning');
    setGroups((gs) =>
      gs.map((g) => ({ ...g, items: g.items.filter((i) => i.id !== gid) })),
    );
    await apiRemoveItem(gid);
  };

  const updatePrice = async (gid: string, price: number) => {
    const safePrice = Math.max(0, Math.min(99999, price));
    setGroups((gs) =>
      gs.map((g) => ({
        ...g,
        items: g.items.map((i) => (i.id === gid ? { ...i, price: safePrice } : i)),
      })),
    );
    await apiUpdatePrice(gid, safePrice);
  };

  const addItem = async (gi: number, name: string, price: number) => {
    triggerHaptic('success');
    const localId = `custom-${nextIdRef.current++}`;
    const optimistic: GroceryItem = { id: localId, name, price, checked: false };
    let category = 'Other';
    setGroups((gs) => {
      const target = gs[gi];
      if (target) category = target.cat;
      return gs.map((g, idx) => (idx === gi ? { ...g, items: [...g.items, optimistic] } : g));
    });
    setAddingAt(null);
    triggerToast(isBn ? `${foodName(name)} তালিকায় যোগ করা হয়েছে` : `Added ${name}`);
    await apiAddItem(category, name, price);
    loadData();
  };

  const shareList = () => {
    const header = isBn
      ? `🛒 NutriVision সাপ্তাহিক বাজার তালিকা (${servings} জন · বাজেট ৳${toBengaliDigits(weeklyCap)})`
      : `🛒 NutriVision Weekly Grocery List (${servings} serving${servings > 1 ? 's' : ''} · Cap ৳${weeklyCap})`;
    const body = groups
      .filter((g) => g.items.length > 0)
      .map((g) => {
        const sub = Math.round(g.items.reduce((s, i) => s + i.price, 0));
        const rows = g.items
          .map((i) => `  ${i.checked ? '✅' : '⬜'} ${foodName(i.name)} — ৳${isBn ? toBengaliDigits(i.price) : i.price}`)
          .join('\n');
        return `\n[${foodName(g.cat)} · ৳${isBn ? toBengaliDigits(sub) : sub}]\n${rows}`;
      })
      .join('\n');
    const footer = isBn
      ? `\n\nমোট পরিকল্পিত: ৳${toBengaliDigits(plannedTotal)} | কেনা হয়েছে: ৳${toBengaliDigits(totalSpent)} | জনপ্রতি: ৳${toBengaliDigits(perPersonPlanned)}`
      : `\n\nPlanned: ৳${plannedTotal} | Bought: ৳${totalSpent} | Per person: ৳${perPersonPlanned}`;
    if (navigator?.clipboard) navigator.clipboard.writeText(`${header}${body}${footer}`).catch(() => {});
    triggerToast(isBn ? 'সম্পূর্ণ তালিকা ক্লিপবোর্ডে কপি হয়েছে' : 'Formatted grocery list copied');
  };

  return (
    <LocalizedContent>
      <div style={{ padding: '20px var(--screen-gutter, 24px) 24px' }}>
        {/* Header */}
        <motion.div
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35 }}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            marginBottom: 8,
          }}
        >
          <div style={{ minWidth: 0, flex: 1 }}>
            <h2
              style={{
                fontFamily: 'var(--font-serif)',
                fontSize: 24,
                fontWeight: 600,
                color: isDark ? '#FAF4EC' : '#FFF7EE',
                letterSpacing: '-0.015em',
                margin: 0,
              }}
            >
              {isBn ? 'স্মার্ট বাজার পরিকল্পনা' : 'Smart Grocery Planner'}
            </h2>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
              {profileConstraints.map((c) => (
                <span
                  key={c}
                  style={{
                    fontFamily: 'Inter',
                    fontSize: 11,
                    fontWeight: 700,
                    padding: '3px 10px',
                    borderRadius: 999,
                    background: isDark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(255, 248, 240, 0.22)',
                    border: isDark ? '1px solid rgba(255, 255, 255, 0.20)' : '1px solid rgba(255, 248, 240, 0.42)',
                    color: '#FFF7EE',
                    backdropFilter: 'blur(10px)',
                    WebkitBackdropFilter: 'blur(10px)',
                  }}
                >
                  {c}
                </span>
              ))}
            </div>
          </div>

          <div style={{ flexShrink: 0 }}>
            <ConfidenceRing
              value={plannedPct}
              size={54}
              stroke={4.5}
              color={overBudget ? '#F87171' : '#4ADE80'}
              delay={0.12}
            >
              <span className="tnum" style={{ fontSize: 11, fontFamily: 'Inter', fontWeight: 700, color: '#FFF7EE' }}>
                {isBn ? toBengaliDigits(plannedPct) : plannedPct}%
              </span>
            </ConfidenceRing>
          </div>
        </motion.div>

        {/* Dual Budget Intelligence Card (Planned vs Bought vs Weekly Cap) */}
        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, delay: 0.05 }}
          className="champagne-panel"
          style={{
            borderRadius: 20,
            padding: '14px 16px',
            marginBottom: 14,
            background: isDark ? 'rgba(42, 32, 27, 0.92)' : 'rgba(255, 250, 244, 0.92)',
            border: overBudget
              ? '1.5px solid rgba(220, 38, 38, 0.45)'
              : isDark
              ? '1px solid rgba(255, 255, 255, 0.14)'
              : '1.5px solid rgba(255, 255, 255, 0.92)',
          }}
        >
          <div className="grocery-budget-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8, marginBottom: 10 }}>
            <div>
              <div style={{ fontFamily: 'Inter', fontSize: 10.5, fontWeight: 600, color: isDark ? '#D8C4B6' : '#5C3A27' }}>
                {isBn ? 'পরিকল্পিত মোট' : 'Planned Basket'}
              </div>
              <div className="tnum" style={{ fontFamily: 'var(--font-serif)', fontSize: 18, fontWeight: 700, color: overBudget ? (isDark ? '#FCA5A5' : '#DC2626') : (isDark ? '#FAF4EC' : '#24130A') }}>
                ৳{isBn ? toBengaliDigits(plannedTotal) : plannedTotal}
              </div>
            </div>
            <div>
              <div style={{ fontFamily: 'Inter', fontSize: 10.5, fontWeight: 600, color: isDark ? '#D8C4B6' : '#5C3A27' }}>
                {isBn ? 'কেনা হয়েছে' : 'Bought'}
              </div>
              <div className="tnum" style={{ fontFamily: 'var(--font-serif)', fontSize: 18, fontWeight: 700, color: isDark ? '#86EFAC' : '#166534' }}>
                ৳{isBn ? toBengaliDigits(totalSpent) : totalSpent}
              </div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <div style={{ fontFamily: 'Inter', fontSize: 10.5, fontWeight: 600, color: isDark ? '#D8C4B6' : '#5C3A27' }}>
                {isBn ? 'সাপ্তাহিক সীমা' : 'Weekly Cap'}
              </div>
              <div className="tnum" style={{ fontFamily: 'var(--font-serif)', fontSize: 18, fontWeight: 700, color: isDark ? '#F5B971' : '#A85C16' }}>
                ৳{isBn ? toBengaliDigits(weeklyCap) : weeklyCap}
              </div>
            </div>
          </div>

          {/* Dual Progress Track: Planned (amber) + Bought (green) */}
          <div
            style={{
              height: 8,
              borderRadius: 999,
              background: isDark ? 'rgba(255,255,255,0.1)' : 'rgba(61,39,29,0.1)',
              position: 'relative',
              overflow: 'hidden',
              marginBottom: 8,
            }}
          >
            <div
              style={{
                position: 'absolute',
                inset: 0,
                width: `${plannedPct}%`,
                background: overBudget ? '#EF4444' : 'rgba(200, 116, 40, 0.5)',
                borderRadius: 999,
                transition: 'width 260ms ease',
              }}
            />
            <div
              style={{
                position: 'absolute',
                inset: 0,
                width: `${spentPct}%`,
                background: '#2D6A4F',
                borderRadius: 999,
                transition: 'width 260ms ease',
              }}
            />
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontFamily: 'Inter', fontSize: 11, color: isDark ? '#D8C4B6' : '#5C3A27', flexWrap: 'wrap', gap: 6 }}>
            <span>
              {overBudget
                ? (isBn
                    ? `⚠️ বাজেটের চেয়ে ৳${toBengaliDigits(plannedTotal - weeklyCap)} বেশি`
                    : `⚠️ Over weekly cap by ৳${plannedTotal - weeklyCap}`)
                : (isBn
                    ? `বাজেটে বাকি ৳${toBengaliDigits(remainingPlanned)} · জনপ্রতি ৳${toBengaliDigits(perPersonPlanned)}/সপ্তাহ`
                    : `৳${remainingPlanned} under cap · ৳${perPersonPlanned}/person/wk`)}
            </span>
            <span className="tnum" style={{ fontWeight: 700 }}>
              {isBn
                ? `${toBengaliDigits(boughtCount)}/${toBengaliDigits(totalItems)} কেনা`
                : `${boughtCount}/${totalItems} bought`}
            </span>
          </div>
        </motion.div>

        {/* Quick Market Catalog Search & Instant Add */}
        <div style={{ position: 'relative', marginBottom: 14 }}>
          <div
            className="champagne-panel"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              borderRadius: 16,
              padding: '8px 14px',
              background: isDark ? 'rgba(42, 32, 27, 0.92)' : 'rgba(255, 250, 244, 0.88)',
              border: isDark ? '1px solid rgba(255,255,255,0.14)' : '1.5px solid rgba(255,255,255,0.9)',
            }}
          >
            <Search size={14} color={isDark ? '#E8C49A' : '#8E674F'} />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={isBn ? 'বাজার থেকে খুঁজুন ও যোগ করুন (যেমন: চাল, ডিম, পালং শাক)...' : 'Quick search & add (e.g. rice, eggs, spinach, dal)...'}
              aria-label={isBn ? 'বাজারের পণ্য খুঁজুন' : 'Search market catalog to add item'}
              style={{
                flex: 1,
                border: 'none',
                outline: 'none',
                background: 'transparent',
                fontFamily: 'Inter',
                fontSize: 12.5,
                color: isDark ? '#FAF4EC' : '#24130A',
              }}
            />
            {searchingCatalog && <Loader2 size={13} className="animate-spin" color="#C87428" />}
            {searchQuery && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setCatalogHits([]);
                }}
                aria-label="Clear search"
                style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 2, color: T.inkSoft }}
              >
                <X size={13} />
              </button>
            )}
          </div>

          <AnimatePresence>
            {catalogHits.length > 0 && (
              <motion.div
                initial={{ opacity: 0, y: -4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                style={{
                  position: 'absolute',
                  left: 0,
                  right: 0,
                  top: '100%',
                  marginTop: 6,
                  borderRadius: 16,
                  background: isDark ? '#2A201B' : '#FFFBF5',
                  border: isDark ? '1px solid rgba(255,255,255,0.16)' : '1px solid rgba(92,60,46,0.2)',
                  boxShadow: '0 14px 36px rgba(24, 14, 10, 0.25)',
                  zIndex: 25,
                  maxHeight: 240,
                  overflowY: 'auto',
                  padding: 6,
                }}
              >
                {catalogHits.map((hit) => (
                  <button
                    key={`${hit.name}-${hit.unit}`}
                    type="button"
                    onClick={() => void handleQuickAddFromCatalog(hit)}
                    style={{
                      width: '100%',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      padding: '8px 10px',
                      borderRadius: 10,
                      background: 'transparent',
                      border: 'none',
                      cursor: 'pointer',
                      textAlign: 'left',
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontFamily: 'Inter', fontSize: 12.5, fontWeight: 600, color: isDark ? '#FAF4EC' : '#24130A' }}>
                        {isBn ? hit.name_bn : hit.name}
                      </div>
                      <div style={{ fontFamily: 'Inter', fontSize: 10.5, color: isDark ? '#D8C4B6' : '#5C3A27' }}>
                        {hit.category} · 1 {hit.unit}
                      </div>
                    </div>
                    <span
                      className="tnum"
                      style={{
                        fontFamily: 'Inter',
                        fontSize: 12,
                        fontWeight: 700,
                        color: '#2D6A4F',
                        background: 'rgba(45,106,79,0.12)',
                        padding: '3px 8px',
                        borderRadius: 999,
                        flexShrink: 0,
                      }}
                    >
                      + ৳{isBn ? toBengaliDigits(Math.round(hit.price_bdt)) : Math.round(hit.price_bdt)}
                    </span>
                  </button>
                ))}
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Action Toolbar */}
        <motion.div
          initial={{ opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, delay: 0.08 }}
          className="champagne-panel"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 8,
            marginBottom: 14,
            padding: 10,
            borderRadius: 20,
          }}
        >
          {/* 1. Primary CTA: Profile-Driven Smart Weekly Plan */}
          <motion.button
            type="button"
            disabled={planningSmart}
            onClick={() => void handleSmartPlan()}
            whileHover={{ y: -1, scale: 1.02 }}
            whileTap={{ scale: 0.96 }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '9px 15px',
              borderRadius: 999,
              background: 'linear-gradient(145deg, #42291E 0%, #24140D 100%)',
              border: '1px solid rgba(255, 255, 255, 0.35)',
              fontFamily: 'Inter',
              fontSize: 11.5,
              fontWeight: 700,
              color: '#FAF4EC',
              cursor: planningSmart ? 'wait' : 'pointer',
              boxShadow: '0 6px 18px -3px rgba(36, 20, 13, 0.45)',
            }}
          >
            {planningSmart ? <Loader2 size={13} className="animate-spin" /> : <Wand2 size={13} color="#E8C49A" />}
            {isBn ? 'প্রোফাইল স্মার্ট প্ল্যান' : 'Smart Plan for Profile'}
          </motion.button>

          {/* 2. Generate from Recent Meals */}
          {mealCount !== null && mealCount > 0 && (
            <motion.button
              type="button"
              onClick={async () => {
                const history = await getMealHistory();
                const ingredients = new Set<string>();
                history.forEach((m) => {
                  m.items.forEach((it) => {
                    if (MOCK_NUTRITION_DB[it.name]) {
                      MOCK_NUTRITION_DB[it.name].pairings.forEach((p) => ingredients.add(p));
                    }
                  });
                });
                if (ingredients.size === 0) {
                  triggerToast(isBn ? 'খাবারের ইতিহাসে কোনো উপাদান পাওয়া যায়নি' : 'No pairings found in meal history');
                  return;
                }
                const list = await getGroceryList(profile);
                const existing = new Set(list.groups.flatMap((g) => g.items.map((i) => i.name.toLowerCase())));
                const batch: Array<{ name: string; price: number; category: string }> = [];
                for (const name of ingredients) {
                  if (existing.has(name.toLowerCase())) continue;
                  const priceInfo = resolveMarketPrice(name);
                  batch.push({
                    name,
                    price: priceInfo.matched ? priceInfo.unitPrice : priceInfo.estimatedCost,
                    category: inferLocalCategory(name),
                  });
                }
                if (batch.length > 0) {
                  await addGroceryItemsBatch(batch);
                  loadData();
                  triggerToast(
                    isBn
                      ? `খাবার থেকে ${toBengaliDigits(batch.length)}টি উপাদান যোগ করা হয়েছে`
                      : `Added ${batch.length} item${batch.length !== 1 ? 's' : ''} from meals`,
                  );
                } else {
                  triggerToast(isBn ? 'প্রস্তাবিত সব উপাদান ইতিমধ্যেই তালিকায় রয়েছে' : 'All suggested items already in list');
                }
              }}
              whileHover={{ y: -1 }}
              whileTap={{ scale: 0.96 }}
              className="champagne-pill"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '8px 13px',
                borderRadius: 999,
                fontFamily: 'Inter',
                fontSize: 11.5,
                fontWeight: 700,
                color: isDark ? '#FAF4EC' : '#24130A',
                cursor: 'pointer',
              }}
            >
              <Sparkles size={12} color="#C87428" /> {isBn ? 'খাবার থেকে' : 'From meals'}
            </motion.button>
          )}

          {/* 3. Batched Live Market Price Refresh */}
          {totalItems > 0 && (
            <motion.button
              type="button"
              disabled={refreshingPrices}
              onClick={() => void handleRefreshPrices()}
              whileHover={{ y: -1 }}
              whileTap={{ scale: 0.96 }}
              className="champagne-pill"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '8px 13px',
                borderRadius: 999,
                fontFamily: 'Inter',
                fontSize: 11.5,
                fontWeight: 700,
                color: isDark ? '#4ADE80' : '#15803D',
                cursor: refreshingPrices ? 'wait' : 'pointer',
              }}
            >
              <span
                aria-hidden="true"
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: '50%',
                  background: '#22C55E',
                  boxShadow: '0 0 6px rgba(34, 197, 94, 0.8)',
                  display: 'inline-block',
                  flexShrink: 0,
                }}
              />
              <RefreshCw size={11} className={refreshingPrices ? 'animate-spin' : undefined} />
              {isBn ? 'লাইভ দর আপডেট' : 'Live prices'}
              {liveCountBanner > 0 ? ` (${isBn ? toBengaliDigits(liveCountBanner) : liveCountBanner})` : ''}
            </motion.button>
          )}

          {/* 4. Share formatted list */}
          {totalItems > 0 && (
            <motion.button
              type="button"
              onClick={shareList}
              whileHover={{ y: -1 }}
              whileTap={{ scale: 0.95 }}
              aria-label={isBn ? 'বাজারের তালিকা শেয়ার করুন' : 'Share grocery list'}
              className="champagne-pill"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '8px 13px',
                borderRadius: 999,
                fontFamily: 'Inter',
                fontSize: 11.5,
                fontWeight: 600,
                color: isDark ? '#F9F2E4' : '#24130A',
                cursor: 'pointer',
              }}
            >
              <Share2 size={12} color={isDark ? '#E8C49A' : '#6E4A35'} /> {isBn ? 'শেয়ার' : 'Share'}
            </motion.button>
          )}

          {/* 5. Clear Bought Only */}
          {boughtCount > 0 && (
            <motion.button
              type="button"
              onClick={() => void handleClearChecked()}
              whileHover={{ y: -1 }}
              whileTap={{ scale: 0.95 }}
              className="champagne-pill"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '8px 13px',
                borderRadius: 999,
                fontFamily: 'Inter',
                fontSize: 11.5,
                fontWeight: 700,
                color: isDark ? '#E8C49A' : '#5C3A27',
                cursor: 'pointer',
              }}
            >
              <CheckCheck size={12} /> {isBn ? 'কেনা সরান' : 'Clear bought'}
            </motion.button>
          )}

          {/* 6. Clear All (two-tap safety) */}
          {totalItems > 0 && (
            <motion.button
              type="button"
              onClick={async () => {
                if (!confirmingClear) {
                  setConfirmingClear(true);
                  triggerToast(isBn ? 'সব মুছে ফেলতে আবার চাপুন' : 'Tap again to confirm clearing all');
                  return;
                }
                setConfirmingClear(false);
                setGroups([]);
                setLastPlan(null);
                await clearGroceryList();
                triggerToast(isBn ? 'তালিকা মুছে ফেলা হয়েছে' : 'List cleared');
              }}
              whileHover={{ y: -1 }}
              whileTap={{ scale: 0.96 }}
              className="champagne-pill"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '8px 13px',
                borderRadius: 999,
                background: confirmingClear
                  ? '#A8361A'
                  : isDark
                  ? 'rgba(239, 68, 68, 0.16)'
                  : 'rgba(254, 226, 226, 0.88)',
                border: `1px solid ${confirmingClear ? '#7A2412' : 'rgba(239, 68, 68, 0.42)'}`,
                fontFamily: 'Inter',
                fontSize: 11.5,
                fontWeight: 700,
                color: confirmingClear ? '#FFFFFF' : (isDark ? '#FCA5A5' : '#991B1B'),
                cursor: 'pointer',
              }}
            >
              <Trash size={12} color={confirmingClear ? '#FFFFFF' : (isDark ? '#FCA5A5' : '#DC2626')} />
              {confirmingClear ? (isBn ? 'নিশ্চিত করুন' : 'Confirm clear') : (isBn ? 'সব মুছুন' : 'Clear all')}
            </motion.button>
          )}
        </motion.div>

        {/* Smart Plan Insight Banner (when generated) */}
        <AnimatePresence>
          {lastPlan && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              className="glass-card"
              style={{
                borderRadius: 16,
                padding: '12px 14px',
                marginBottom: 14,
                border: '1px solid rgba(45, 106, 79, 0.35)',
                background: isDark ? 'rgba(45, 106, 79, 0.16)' : 'rgba(240, 253, 244, 0.85)',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                <span style={{ fontFamily: 'Inter', fontSize: 12, fontWeight: 700, color: isDark ? '#86EFAC' : '#166534' }}>
                  ✨ {isBn ? 'আপনার প্রোফাইল অনুযায়ী সাপ্তাহিক পুষ্টি পরিকল্পনা' : 'Profile-Aligned Weekly Nutrition Plan'}
                </span>
                <button
                  type="button"
                  onClick={() => setLastPlan(null)}
                  style={{ background: 'none', border: 'none', cursor: 'pointer', color: T.inkSoft, padding: 2 }}
                >
                  <X size={13} />
                </button>
              </div>
              <div style={{ fontFamily: 'Inter', fontSize: 11, color: isDark ? '#DCFCE7' : '#14532D', lineHeight: 1.45 }}>
                {isBn
                  ? `দৈনিক ${toBengaliDigits(lastPlan.daily_kcal_target)} কিলোক্যালরি, ${toBengaliDigits(lastPlan.daily_protein_g)}g প্রোটিন ও ${toBengaliDigits(lastPlan.daily_fiber_g)}g আঁশের জন্য ${toBengaliDigits(lastPlan.servings)} জনের সাপ্তাহিক বাজার।`
                  : `Tailored for ${lastPlan.daily_kcal_target} kcal/day · ${lastPlan.daily_protein_g}g protein · ${lastPlan.daily_fiber_g}g fiber across ${lastPlan.servings} serving${lastPlan.servings > 1 ? 's' : ''}.`}
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Filter Pills (All / To Buy / Bought) */}
        {totalItems > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 14 }}>
            {(
              [
                { id: 'all', label: isBn ? `সব (${toBengaliDigits(totalItems)})` : `All (${totalItems})` },
                { id: 'todo', label: isBn ? `কিনতে হবে (${toBengaliDigits(todoCount)})` : `To Buy (${todoCount})` },
                { id: 'bought', label: isBn ? `কেনা হয়েছে (${toBengaliDigits(boughtCount)})` : `Bought (${boughtCount})` },
              ] as Array<{ id: FilterMode; label: string }>
            ).map((tab) => {
              const active = filter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id)}
                  style={{
                    fontFamily: 'Inter',
                    fontSize: 11.5,
                    fontWeight: 700,
                    padding: '6px 12px',
                    borderRadius: 999,
                    cursor: 'pointer',
                    border: active
                      ? '1px solid #C87428'
                      : isDark
                      ? '1px solid rgba(255,255,255,0.14)'
                      : '1px solid rgba(92,60,46,0.2)',
                    background: active
                      ? '#24130A'
                      : isDark
                      ? 'rgba(255,255,255,0.06)'
                      : 'rgba(255,250,244,0.8)',
                    color: active ? '#FAF4EC' : (isDark ? '#D8C4B6' : '#5C3A27'),
                  }}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        )}

        {/* Empty State */}
        {!loading && totalItems === 0 && (
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4 }}
            className="glass-card"
            style={{
              borderRadius: 20,
              padding: '28px 22px',
              textAlign: 'center',
              marginTop: 12,
            }}
          >
            <div
              style={{
                width: 54,
                height: 54,
                borderRadius: '50%',
                background: 'rgba(200, 116, 40, 0.12)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                margin: '0 auto 14px',
              }}
            >
              <ShoppingBag size={24} color={isDark ? '#E8C49A' : '#C87428'} />
            </div>
            <div style={{ fontFamily: 'Inter', fontSize: 16, fontWeight: 700, color: isDark ? '#FAF4EC' : '#24130A', marginBottom: 6 }}>
              {isBn ? 'আপনার সাপ্তাহিক বাজার তালিকা খালি' : 'Your weekly grocery basket is empty'}
            </div>
            <div style={{ fontFamily: 'Inter', fontSize: 12.5, color: isDark ? '#D8C4B6' : '#5C3A27', lineHeight: 1.45, marginBottom: 16 }}>
              {isBn
                ? 'এক ট্যাপে আপনার প্রোফাইল, অ্যালার্জি ও বাজেট অনুযায়ী পুরো সপ্তাহের স্বাস্থ্যকর বাজার তালিকা তৈরি করুন।'
                : 'Generate a personalized, allergen-safe, budget-optimized weekly shopping list in one tap.'}
            </div>
            <motion.button
              type="button"
              onClick={() => void handleSmartPlan()}
              whileHover={{ scale: 1.03 }}
              whileTap={{ scale: 0.96 }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 7,
                padding: '10px 18px',
                borderRadius: 999,
                background: 'linear-gradient(145deg, #42291E 0%, #24140D 100%)',
                border: '1px solid rgba(255,255,255,0.3)',
                color: '#FAF4EC',
                fontFamily: 'Inter',
                fontSize: 12.5,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              <Wand2 size={14} color="#E8C49A" />
              {isBn ? 'আমার প্রোফাইলের জন্য স্মার্ট প্ল্যান তৈরি করুন' : 'Build Smart Weekly Plan'}
            </motion.button>
          </motion.div>
        )}

        {/* Skeleton Loader */}
        {loading && (
          <div style={{ marginTop: 8 }}>
            {[0, 1, 2].map((i) => (
              <div key={i} style={{ marginBottom: 18 }}>
                <div className="skeleton" style={{ width: 80, height: 12, marginBottom: 10 }} />
                {[0, 1].map((j) => (
                  <div key={j} className="glass-card" style={{ display: 'flex', alignItems: 'center', gap: 12, borderRadius: 14, padding: '10px 14px', marginBottom: 8 }}>
                    <div className="skeleton" style={{ width: 22, height: 22, borderRadius: 6, flexShrink: 0 }} />
                    <div style={{ flex: 1 }}>
                      <div className="skeleton" style={{ width: `${70 - i * 10 - j * 5}%`, height: 14, marginBottom: 4 }} />
                    </div>
                    <div className="skeleton" style={{ width: 40, height: 14 }} />
                  </div>
                ))}
              </div>
            ))}
          </div>
        )}

        {/* Categorized Grocery Groups with Category Subtotals */}
        <motion.div variants={container} initial="hidden" animate="show" layout>
          {filteredGroups.map((g) => {
            const realGroupIdx = groups.findIndex((orig) => orig.cat === g.cat);
            const catSubtotal = Math.round(g.items.reduce((s, it) => s + it.price, 0));
            return (
              <motion.div key={g.cat} variants={groupVariant} layout style={{ marginBottom: 18 }}>
                <SectionLabel
                  action={addingAt === realGroupIdx ? undefined : (isBn ? '+ যোগ করুন' : '+ Add')}
                  onAction={() => setAddingAt(realGroupIdx)}
                >
                  {`${foodName(g.cat)}${g.items.length > 0 ? ` · ৳${isBn ? toBengaliDigits(catSubtotal) : catSubtotal}` : ''}`}
                </SectionLabel>

                <AnimatePresence initial={false}>
                  {g.items.map((item) => {
                    const isEditing = editingId === item.id;
                    return (
                      <motion.div
                        key={item.id}
                        layout
                        initial={{ opacity: 0, y: 8, scale: 0.98 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, x: -40, scale: 0.96 }}
                        transition={{ type: 'spring', stiffness: 320, damping: 22 }}
                        className="champagne-panel"
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          borderRadius: 18,
                          padding: '12px 16px',
                          marginBottom: 10,
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flex: 1, minWidth: 0 }}>
                          <motion.button
                            type="button"
                            onClick={() => void toggle(item.id)}
                            whileHover={{ scale: 1.08 }}
                            whileTap={{ scale: 0.9 }}
                            transition={{ type: 'spring', stiffness: 400, damping: 18 }}
                            aria-label={
                              item.checked
                                ? (isBn ? `${foodName(item.name)} প্রয়োজন হিসেবে চিহ্নিত করুন` : `Mark ${foodName(item.name)} as needed`)
                                : (isBn ? `${foodName(item.name)} কেনা হয়েছে হিসেবে চিহ্নিত করুন` : `Mark ${foodName(item.name)} as bought`)
                            }
                            aria-pressed={item.checked}
                            style={{
                              width: 22,
                              height: 22,
                              borderRadius: 7,
                              background: item.checked
                                ? 'linear-gradient(145deg, #42291E 0%, #24140D 100%)'
                                : isDark
                                ? 'rgba(255, 255, 255, 0.08)'
                                : 'rgba(255, 250, 244, 0.85)',
                              border: item.checked
                                ? '1px solid rgba(255, 255, 255, 0.4)'
                                : isDark
                                ? '1px solid rgba(255, 255, 255, 0.16)'
                                : '1px solid rgba(92, 60, 46, 0.28)',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              flexShrink: 0,
                              cursor: 'pointer',
                              padding: 0,
                            }}
                          >
                            <AnimatePresence>
                              {item.checked && (
                                <motion.span
                                  key="check"
                                  initial={{ scale: 0, opacity: 0 }}
                                  animate={{ scale: 1, opacity: 1 }}
                                  exit={{ scale: 0, opacity: 0 }}
                                  transition={{ duration: 0.16 }}
                                  style={{ display: 'inline-flex' }}
                                >
                                  <Check size={13} color="#FFFFFF" strokeWidth={3} />
                                </motion.span>
                              )}
                            </AnimatePresence>
                          </motion.button>

                          <span
                            style={{
                              fontFamily: 'Inter',
                              fontSize: 14,
                              color: item.checked
                                ? (isDark ? 'rgba(249, 242, 228, 0.45)' : '#96735B')
                                : (isDark ? '#F9F2E4' : '#24130A'),
                              fontWeight: item.checked ? 500 : 600,
                              textDecoration: item.checked ? 'line-through' : 'none',
                              textDecorationColor: '#96735B',
                              flex: 1,
                              minWidth: 0,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {foodName(item.name)}
                          </span>
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          {isEditing ? (
                            <input
                              autoFocus
                              type="number"
                              value={item.price}
                              onChange={(e) => void updatePrice(item.id, Number(e.target.value || 0))}
                              onBlur={() => setEditingId(null)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === 'Escape') setEditingId(null);
                              }}
                              aria-label={isBn ? `${foodName(item.name)}-এর দাম পরিবর্তন করুন` : `Edit price for ${foodName(item.name)}`}
                              style={{
                                width: 68,
                                fontFamily: "'Inter', sans-serif",
                                fontSize: 12,
                                fontWeight: 600,
                                color: '#2C1A11',
                                background: 'rgba(255, 250, 244, 0.95)',
                                border: '1.5px solid #C87428',
                                borderRadius: 8,
                                padding: '4px 8px',
                                outline: 'none',
                                textAlign: 'right',
                              }}
                            />
                          ) : (
                            <motion.button
                              type="button"
                              onClick={() => setEditingId(item.id)}
                              whileHover={{ scale: 1.05 }}
                              whileTap={{ scale: 0.94 }}
                              aria-label={isBn ? `${foodName(item.name)}-এর দাম পরিবর্তন করুন, বর্তমান দাম ৳${toBengaliDigits(item.price)}` : `Edit price of ${foodName(item.name)}, currently ৳${item.price}`}
                              className="tnum champagne-pill"
                              style={{
                                borderRadius: 8,
                                padding: '4px 8px',
                                fontFamily: "'Inter', sans-serif",
                                fontSize: 13,
                                color: item.checked
                                  ? (isDark ? 'rgba(249, 242, 228, 0.45)' : '#96735B')
                                  : (isDark ? '#F9F2E4' : '#24130A'),
                                fontWeight: 700,
                                cursor: 'pointer',
                                minHeight: 28,
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 5,
                              }}
                            >
                              <span>৳{isBn ? toBengaliDigits(Math.round(item.price)) : Math.round(item.price)}</span>
                              {livePriceMap[item.id]?.live && (
                                <span
                                  title={
                                    livePriceMap[item.id]?.source ||
                                    (isBn ? 'লাইভ বাজারদর' : 'Live market price')
                                  }
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 4,
                                    fontSize: 9.5,
                                    fontWeight: 700,
                                    lineHeight: 1,
                                    color: isDark ? '#86EFAC' : '#15803D',
                                    background: isDark ? 'rgba(34, 197, 94, 0.16)' : 'rgba(34, 197, 94, 0.13)',
                                    border: isDark
                                      ? '1px solid rgba(74, 222, 128, 0.35)'
                                      : '1px solid rgba(34, 197, 94, 0.32)',
                                    padding: '2.5px 6px',
                                    borderRadius: 999,
                                  }}
                                >
                                  <span
                                    aria-hidden="true"
                                    style={{
                                      width: 5.5,
                                      height: 5.5,
                                      borderRadius: '50%',
                                      background: '#22C55E',
                                      boxShadow: '0 0 6px rgba(34, 197, 94, 0.75)',
                                      display: 'inline-block',
                                      flexShrink: 0,
                                    }}
                                  />
                                  {isBn ? 'লাইভ' : 'Live'}
                                </span>
                              )}
                            </motion.button>
                          )}

                          <motion.button
                            type="button"
                            onClick={() => void remove(item.id)}
                            whileHover={{ scale: 1.12 }}
                            whileTap={{ scale: 0.9 }}
                            aria-label={isBn ? `${foodName(item.name)} মুছে ফেলুন` : `Remove ${foodName(item.name)}`}
                            style={{
                              width: 26,
                              height: 26,
                              borderRadius: '50%',
                              background: 'rgba(255, 250, 244, 0.72)',
                              border: '1px solid rgba(255, 255, 255, 0.85)',
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              cursor: 'pointer',
                              padding: 0,
                            }}
                          >
                            <Trash2 size={13} color={isDark ? '#E8D6C8' : '#5C3A27'} strokeWidth={2.1} />
                          </motion.button>
                        </div>
                      </motion.div>
                    );
                  })}
                </AnimatePresence>

                <AnimatePresence>
                  {addingAt === realGroupIdx && (
                    <AddItemForm
                      onSubmit={(name, price) => void addItem(realGroupIdx, name, price)}
                      onCancel={() => setAddingAt(null)}
                    />
                  )}
                </AnimatePresence>
              </motion.div>
            );
          })}
        </motion.div>

        <AnimatePresence>
          {toast && (
            <motion.div
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 10 }}
              transition={{ duration: 0.22 }}
              role="status"
              aria-live="polite"
              style={{
                position: 'fixed',
                left: 24,
                right: 24,
                bottom: 110,
                padding: '10px 14px',
                borderRadius: 14,
                background: overBudget ? T.accentWarn : T.primary,
                color: '#FFFFFF',
                fontFamily: 'Inter',
                fontSize: 12,
                fontWeight: 600,
                textAlign: 'center',
                boxShadow: '0 8px 24px rgba(46, 37, 34, 0.25)',
                zIndex: 90,
              }}
            >
              {toast}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </LocalizedContent>
  );
}

interface AddItemFormProps {
  onSubmit: (name: string, price: number) => void;
  onCancel: () => void;
}

function AddItemForm({ onSubmit, onCancel }: AddItemFormProps) {
  const { theme } = useTokens();
  const isDark = theme === 'dark';
  const { language } = useLanguage();
  const isBn = language === 'bn';
  const [name, setName] = useState('');
  const [price, setPrice] = useState(60);
  const [error, setError] = useState<string | null>(null);
  const [shake, setShake] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const submit = () => {
    if (!name.trim()) {
      setError(isBn ? 'অনুগ্রহ করে উপাদানের নাম লিখুন' : 'Please enter an item name');
      setShake((n) => n + 1);
      inputRef.current?.focus();
      return;
    }
    setError(null);
    onSubmit(name.trim(), Math.max(0, Math.min(99999, price)));
  };

  return (
    <motion.div
      role="form"
      aria-label={isBn ? 'নিজে উপাদান যোগ করুন' : 'Add custom grocery item'}
      initial={{ opacity: 0, y: 6, scale: 0.98 }}
      animate={
        error
          ? { opacity: 1, y: 0, scale: 1, x: [0, -6, 6, -4, 4, 0] }
          : { opacity: 1, y: 0, scale: 1 }
      }
      key={shake}
      transition={{ type: 'spring', stiffness: 320, damping: 22, x: { duration: 0.35 } }}
      className="glass-card"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        borderRadius: 14,
        padding: '8px 10px',
        marginBottom: 8,
        border: `1px dashed ${error ? T.accentWarn : (isDark ? '#E8C49A' : T.primary)}`,
        flexDirection: 'column',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%' }}>
        <input
          ref={inputRef}
          value={name}
          onChange={(e) => {
            const val = e.target.value;
            setName(val);
            if (error) setError(null);
            const market = resolveMarketPrice(val);
            if (market.matched) {
              setPrice(market.unitPrice);
            }
            if (val.trim().length >= 3) {
              fetchLivePrice(val)
                .then((live) => {
                  if (live.is_live_price && live.price_bdt > 0) {
                    setPrice(live.price_bdt);
                  }
                })
                .catch(() => {});
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit();
            if (e.key === 'Escape') onCancel();
          }}
          placeholder={isBn ? 'উপাদানের নাম' : 'Item name'}
          aria-label={isBn ? 'নতুন উপাদানের নাম' : 'New item name'}
          aria-invalid={!!error}
          aria-describedby={error ? 'add-item-error' : undefined}
          style={{
            flex: 1,
            minWidth: 0,
            fontFamily: 'Inter',
            fontSize: 13,
            color: isDark ? '#FAF4EC' : '#24130A',
            background: 'transparent',
            border: 'none',
            outline: 'none',
            padding: '6px 4px',
          }}
        />
        <input
          type="number"
          value={price}
          onChange={(e) => setPrice(Number(e.target.value || 0))}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit();
            if (e.key === 'Escape') onCancel();
          }}
          aria-label={isBn ? 'টাকায় মূল্য' : 'Price in taka'}
          className="tnum"
          style={{
            width: 64,
            fontFamily: 'Inter',
            fontSize: 12,
            fontWeight: 600,
            color: isDark ? '#FAF4EC' : '#24130A',
            background: isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(255, 255, 255, 0.85)',
            border: isDark ? '1px solid rgba(255, 255, 255, 0.16)' : '1px solid rgba(74, 58, 52, 0.25)',
            borderRadius: 8,
            padding: '4px 6px',
            outline: 'none',
            textAlign: 'right',
          }}
        />
        <motion.button
          type="button"
          onClick={submit}
          whileHover={{ scale: 1.08 }}
          whileTap={{ scale: 0.9 }}
          aria-label={isBn ? 'উপাদান যোগ করুন' : 'Add item'}
          style={{
            width: 30,
            height: 30,
            borderRadius: '50%',
            background: isDark ? '#FAF4EC' : '#24130A',
            border: 'none',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
            padding: 0,
            flexShrink: 0,
          }}
        >
          <Plus size={14} color={isDark ? '#24130A' : '#FFFFFF'} strokeWidth={2.5} />
        </motion.button>
        <motion.button
          type="button"
          onClick={onCancel}
          whileHover={{ scale: 1.1, rotate: 90 }}
          whileTap={{ scale: 0.9 }}
          aria-label={isBn ? 'বাতিল' : 'Cancel'}
          style={{
            width: 28,
            height: 28,
            borderRadius: '50%',
            background: isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(74, 58, 52, 0.08)',
            border: 'none',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
            padding: 0,
            flexShrink: 0,
          }}
        >
          <X size={12} color={isDark ? '#FAF4EC' : '#3D271D'} strokeWidth={2.5} />
        </motion.button>
      </div>
      {error && (
        <div
          id="add-item-error"
          role="alert"
          aria-live="assertive"
          style={{
            fontFamily: 'Inter',
            fontSize: 11,
            fontWeight: 600,
            color: T.accentWarn,
            alignSelf: 'flex-start',
            paddingLeft: 4,
          }}
        >
          {error}
        </div>
      )}
    </motion.div>
  );
}
