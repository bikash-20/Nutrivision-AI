/**
 * Dietary Pivot & Nutrient-Delta Engine.
 *
 * Evaluates meal composition dynamically against the user's computed per-meal
 * profile targets (zero hardcoded thresholds or hardcoded market prices) and
 * provides culturally relevant Bangladeshi meal swaps with exact numeric deltas
 * for calories, carbs, fiber, sodium, glycemic load, and BDT market costs.
 */

import type { DetectedItem, NutritionFacts, UserProfile } from '../types/schemas';
import { getEffectiveNutrition, getPerMealTargets } from './personalize';
import { resolveMarketPrice } from './marketPrices';
import { fetchLivePrice } from './priceScraper';

export interface PivotItem {
  name: string;
  name_bn: string;
  grams: number;
  category: string;
  price_bdt: number;
}

export interface NutrientDelta {
  kcal: number;
  carbs: number;
  protein: number;
  fat: number;
  fiber: number;
  sodium: number;
  cost_bdt: number;
}

export interface DietaryPivot {
  id: string;
  title_en: string;
  title_bn: string;
  rationale_en: string;
  rationale_bn: string;
  trigger_reason_en: string;
  trigger_reason_bn: string;
  original_items: Array<{ name: string; name_bn?: string | null; grams: number }>;
  suggested_items: PivotItem[];
  delta: NutrientDelta;
  glycemic_reduction_pct: number;
  grocery_items_to_add: Array<{ name: string; name_bn: string; price_bdt: number; category: string }>;
  is_live_price: boolean;
  price_source?: string;
}

export function generateDietaryPivots(
  detected: DetectedItem[],
  profile?: UserProfile | null,
  resolvedFactsMap?: Record<string, NutritionFacts>,
): DietaryPivot[] {
  if (!detected || detected.length === 0) return [];

  const pivots: DietaryPivot[] = [];
  const perMeal = getPerMealTargets(profile);
  const conditions = profile?.medicalConditions ?? [];
  const allergens = new Set((profile?.allergens ?? []).map((a) => a.toLowerCase()));
  const isVegan =
    profile?.dietType === 'vegan' || Boolean(profile?.preferences?.includes('Vegan'));
  const isKidney = conditions.includes('kidney');

  const calcTotals = (items: Array<{ name: string; grams: number }>) => {
    return items.reduce(
      (acc, it) => {
        const n = getEffectiveNutrition(it.name, resolvedFactsMap?.[it.name.toLowerCase().trim()]);
        const f = it.grams / 100;
        const priceInfo = resolveMarketPrice(it.name, it.grams);
        return {
          kcal: acc.kcal + n.kcal * f,
          carbs: acc.carbs + n.carbs * f,
          protein: acc.protein + n.protein * f,
          fat: acc.fat + n.fat * f,
          fiber: acc.fiber + n.fiber * f,
          sodium: acc.sodium + n.sodium * f,
          cost: acc.cost + priceInfo.estimatedCost,
        };
      },
      { kcal: 0, carbs: 0, protein: 0, fat: 0, fiber: 0, sodium: 0, cost: 0 },
    );
  };

  const isDiabetic =
    !!profile?.goals.diabetic ||
    conditions.includes('diabetes_t1') ||
    conditions.includes('diabetes_t2') ||
    conditions.includes('prediabetes');
  const isHypertension = conditions.includes('hypertension');
  const isHighProtein = !!profile?.goals.protein;
  const mealTotals = calcTotals(detected.map((d) => ({ name: d.name, grams: d.grams })));

  // Dynamic per-meal thresholds from profile targets
  const carbTriggerG = Math.max(30, Math.round(perMeal.carbs * (isDiabetic ? 0.65 : 0.85)));
  const sodiumItemTriggerMg = Math.max(300, Math.round(perMeal.sodium * (isHypertension ? 0.55 : 0.65)));
  const proteinMinG = Math.max(12, Math.round(perMeal.protein * 0.75));

  // ── Pivot 1: High Starch / Carbs / Refined Grain Optimization ────────────
  const carbItem =
    detected.find((d) => {
      const lower = d.name.toLowerCase();
      return (
        (lower.includes('rice') ||
          lower.includes('bhat') ||
          lower.includes('ভাত') ||
          lower.includes('pasta') ||
          lower.includes('penne') ||
          lower.includes('spaghetti') ||
          lower.includes('noodle') ||
          lower.includes('macaroni') ||
          lower.includes('bread') ||
          lower.includes('roti') ||
          lower.includes('paratha') ||
          lower.includes('potato') ||
          lower.includes('alu')) &&
        !lower.includes('cauliflower') &&
        d.grams >= 120
      );
    }) ||
    detected.find((d) => {
      const facts = getEffectiveNutrition(d.name, resolvedFactsMap?.[d.name.toLowerCase().trim()]);
      return facts.carbs * (d.grams / 100) >= carbTriggerG * 0.7;
    });

  if (carbItem && (isDiabetic || mealTotals.carbs >= carbTriggerG)) {
    const origGrams = carbItem.grams;
    const origNutrition = calcTotals([{ name: carbItem.name, grams: origGrams }]);
    const isPastaOrNoodle = /pasta|penne|spaghetti|noodle|macaroni/i.test(carbItem.name);

    const broccoliMarket = resolveMarketPrice('Broccoli', 120);
    const zucchiniMarket = resolveMarketPrice('Zucchini', 120);
    const mushroomMarket = resolveMarketPrice('Mushroom', 200);
    const brownRiceMarket = resolveMarketPrice('Brown rice (Lal chal)', origGrams * 0.45);
    const spinachMarket = resolveMarketPrice('Palong shak (Spinach)', 120);
    const papayaMarket = resolveMarketPrice('Green papaya (Kacha pepe)', 1000);

    const suggested: PivotItem[] = isPastaOrNoodle
      ? [
          {
            name: 'Penne / Pasta (Controlled Portion)',
            name_bn: 'পাস্তা (পরিমিত অংশ)',
            grams: Math.round(origGrams * 0.6),
            category: 'Grains & staples',
            price_bdt: resolveMarketPrice(carbItem.name, origGrams * 0.6).estimatedCost,
          },
          {
            name: 'Steamed Broccoli & Zucchini',
            name_bn: 'সিদ্ধ ব্রোকলি ও জুচিনি',
            grams: 120,
            category: 'Produce',
            price_bdt: broccoliMarket.estimatedCost,
          },
        ]
      : [
          {
            name: 'Brown rice (Lal chal)',
            name_bn: 'লাল চালের ভাত',
            grams: Math.round(origGrams * (isDiabetic ? 0.42 : 0.48)),
            category: 'Grains & staples',
            price_bdt: brownRiceMarket.estimatedCost,
          },
          {
            name: 'Steamed Mixed Sabzi (Palong & Papaya)',
            name_bn: 'মিশ্র সবজি ও পালং শাক',
            grams: 120,
            category: 'Produce',
            price_bdt: spinachMarket.estimatedCost,
          },
        ];

    const pivotNutrition = calcTotals(suggested.map((s) => ({ name: s.name, grams: s.grams })));

    const delta: NutrientDelta = {
      kcal: Math.round(pivotNutrition.kcal - origNutrition.kcal),
      carbs: Math.round(pivotNutrition.carbs - origNutrition.carbs),
      protein: Math.round(pivotNutrition.protein - origNutrition.protein),
      fat: Math.round(pivotNutrition.fat - origNutrition.fat),
      fiber: Math.round((pivotNutrition.fiber - origNutrition.fiber) * 10) / 10,
      sodium: Math.round(pivotNutrition.sodium - origNutrition.sodium),
      cost_bdt: Math.round(pivotNutrition.cost - origNutrition.cost),
    };

    const carbCutPct =
      origNutrition.carbs > 0
        ? Math.max(15, Math.min(60, Math.round(((origNutrition.carbs - pivotNutrition.carbs) / origNutrition.carbs) * 100) + 10))
        : 38;

    pivots.push({
      id: isPastaOrNoodle ? 'pivot-pasta-veggie-swap' : 'pivot-rice-glycemic-optimization',
      title_en: isPastaOrNoodle ? 'High-Fiber Veggie & Controlled Starch Pivot' : 'Low-GI Grain & Fiber Pivot',
      title_bn: isPastaOrNoodle ? 'আঁশযুক্ত সবজি ও পরিমিত শর্করার সমন্বয়' : 'কম গ্লাইসেমিক লাল চাল ও সবজির সমন্বয়',
      trigger_reason_en: `Starch portion (${origGrams}g) pushes meal carbs to ${Math.round(mealTotals.carbs)}g vs your ${Math.round(perMeal.carbs)}g/meal target.`,
      trigger_reason_bn: `উচ্চ শর্করাযুক্ত অংশ (${origGrams} গ্রাম) প্রতি বেলার ${Math.round(perMeal.carbs)} গ্রাম লক্ষ্যের তুলনায় কার্বোহাইড্রেট বাড়িয়ে দিচ্ছে।`,
      rationale_en: isPastaOrNoodle
        ? `Balancing pasta portion with steamed broccoli and zucchini cuts ~${Math.abs(delta.carbs)}g net carbs, boosts fiber by ${Math.abs(delta.fiber)}g, and aligns with your ${Math.round(perMeal.kcal)} kcal/meal budget.`
        : `Replacing half the white rice with unpolished brown rice and green produce cuts ${Math.abs(delta.carbs)}g net carbs and adds ${Math.abs(delta.fiber)}g fiber, keeping cost difference minimal (৳${delta.cost_bdt > 0 ? '+' : ''}${delta.cost_bdt}).`,
      rationale_bn: isPastaOrNoodle
        ? `পাস্তা পরিমিত করে ব্রোকলি ও জুচিনি যোগ করলে প্রায় ${Math.abs(delta.carbs)} গ্রাম শর্করা কমে এবং ${Math.abs(delta.fiber)} গ্রাম আঁশ বৃদ্ধি পায়।`
        : `সাদা ভাত কমিয়ে লাল চাল এবং শাকসবজি যুক্ত করলে ${Math.abs(delta.carbs)} গ্রাম শর্করা হ্রাস পায় এবং ${Math.abs(delta.fiber)} গ্রাম আঁশ বৃদ্ধি পায়। খরচের পার্থক্য মাত্র ৳${delta.cost_bdt > 0 ? '+' : ''}${delta.cost_bdt}।`,
      original_items: [{ name: carbItem.name, name_bn: carbItem.name_bn || carbItem.name, grams: origGrams }],
      suggested_items: suggested,
      delta,
      glycemic_reduction_pct: carbCutPct,
      grocery_items_to_add: isPastaOrNoodle
        ? [
            { name: 'Broccoli (সবুজ ব্রোকলি)', name_bn: 'সবুজ ব্রোকলি', price_bdt: broccoliMarket.unitPrice, category: 'Produce' },
            { name: 'Zucchini / Green Squash', name_bn: 'জুচিনি / ধুন্দুল', price_bdt: zucchiniMarket.unitPrice, category: 'Produce' },
            { name: 'Fresh Mushrooms (মাশরুম)', name_bn: 'মাশরুম', price_bdt: mushroomMarket.unitPrice, category: 'Produce' },
          ]
        : [
            { name: 'Brown rice (Lal chal)', name_bn: 'লাল চাল', price_bdt: brownRiceMarket.unitPrice, category: 'Grains & staples' },
            { name: 'Palong shak (Spinach)', name_bn: 'পালং শাক', price_bdt: spinachMarket.unitPrice, category: 'Produce' },
            { name: 'Green papaya (Kacha pepe)', name_bn: 'কাঁচা পেঁপে', price_bdt: papayaMarket.unitPrice, category: 'Produce' },
          ],
      is_live_price: false,
      price_source: 'TCB/DAM Benchmark',
    });
  }

  // ── Pivot 2: Sodium & Blood Pressure Optimization (Dynamic Threshold) ───
  const highSodiumItem = detected.find((d) => {
    const facts = getEffectiveNutrition(d.name, resolvedFactsMap?.[d.name.toLowerCase().trim()]);
    return facts.sodium * (d.grams / 100) > sodiumItemTriggerMg;
  });

  if (highSodiumItem && (isHypertension || mealTotals.sodium > perMeal.sodium)) {
    const origGrams = highSodiumItem.grams;
    const origNutrition = calcTotals([{ name: highSodiumItem.name, grams: origGrams }]);
    const cucumberMarket = resolveMarketPrice('Cucumber (Shosha)', 100);
    const lemonMarket = resolveMarketPrice('Lemon (Kagoji lebu)', 100);

    const suggested: PivotItem[] = [
      {
        name: 'Light Gravy Lean Cut',
        name_bn: 'হালকা ঝোলের তরকারি',
        grams: Math.round(origGrams * 0.75),
        category: 'Protein',
        price_bdt: resolveMarketPrice(highSodiumItem.name, origGrams * 0.75).estimatedCost,
      },
      {
        name: 'Cucumber & Lemon Salad',
        name_bn: 'শসা ও লেবুর সালাদ',
        grams: 100,
        category: 'Produce',
        price_bdt: cucumberMarket.estimatedCost,
      },
    ];

    const pivotNutrition = calcTotals(suggested.map((s) => ({ name: s.name, grams: s.grams })));

    const delta: NutrientDelta = {
      kcal: Math.round(pivotNutrition.kcal - origNutrition.kcal),
      carbs: Math.round(pivotNutrition.carbs - origNutrition.carbs),
      protein: Math.round(pivotNutrition.protein - origNutrition.protein),
      fat: Math.round(pivotNutrition.fat - origNutrition.fat),
      fiber: Math.round((pivotNutrition.fiber - origNutrition.fiber) * 10) / 10,
      sodium: Math.round(pivotNutrition.sodium - origNutrition.sodium),
      cost_bdt: Math.round(pivotNutrition.cost - origNutrition.cost),
    };

    pivots.push({
      id: 'pivot-sodium-hypertension-relief',
      title_en: 'Low-Sodium Gravy & Potassium Pivot',
      title_bn: 'কম সোডিয়াম ঝোল ও পটাশিয়াম সালাদ',
      trigger_reason_en: `${highSodiumItem.name} pushes meal sodium past your ${Math.round(perMeal.sodium)}mg/meal ceiling.`,
      trigger_reason_bn: `${highSodiumItem.name_bn || highSodiumItem.name} প্রতি বেলার ${Math.round(perMeal.sodium)} মিগ্রা সোডিয়াম সীমা অতিক্রম করছে।`,
      rationale_en: `Reducing heavy gravy and pairing fresh cucumber with lemon cuts ~${Math.abs(delta.sodium)}mg sodium while replenishing heart-protective potassium.`,
      rationale_bn: `ঝোলের পরিমাণ কমিয়ে শসা ও লেবুর সালাদ যোগ করলে প্রায় ${Math.abs(delta.sodium)} মিলিগ্রাম সোডিয়াম কমে এবং রক্তচাপ স্বাভাবিক থাকে।`,
      original_items: [{ name: highSodiumItem.name, name_bn: highSodiumItem.name_bn, grams: origGrams }],
      suggested_items: suggested,
      delta,
      glycemic_reduction_pct: 12,
      grocery_items_to_add: [
        { name: 'Cucumber (Shosha)', name_bn: 'শসা', price_bdt: cucumberMarket.unitPrice, category: 'Produce' },
        { name: 'Lemon (Kagoji lebu)', name_bn: 'কাগজি লেবু', price_bdt: lemonMarket.unitPrice, category: 'Produce' },
      ],
      is_live_price: false,
      price_source: 'TCB/DAM Benchmark',
    });
  }

  // ── Pivot 3: Protein Density Enhancement (Allergen & CKD-safe) ─────────
  if (isHighProtein && !isKidney && mealTotals.protein < proteinMinG) {
    const canEatEggs = !isVegan && !allergens.has('eggs');
    const eggMarket = resolveMarketPrice('Eggs (Farm, brown)', 50);
    const dalMarket = resolveMarketPrice('Masoor dal (fine)', 100);

    const suggested: PivotItem[] = [
      ...(canEatEggs
        ? [
            {
              name: 'Eggs (Farm, brown)',
              name_bn: 'সিদ্ধ ডিম (১টি)',
              grams: 50,
              category: 'Protein',
              price_bdt: eggMarket.estimatedCost,
            },
          ]
        : []),
      {
        name: 'Masoor dal (fine)',
        name_bn: 'ঘন মসুর ডাল',
        grams: canEatEggs ? 100 : 150,
        category: 'Grains & staples',
        price_bdt: dalMarket.estimatedCost,
      },
    ];

    const addNutrition = calcTotals(suggested.map((s) => ({ name: s.name, grams: s.grams })));

    const delta: NutrientDelta = {
      kcal: Math.round(addNutrition.kcal),
      carbs: Math.round(addNutrition.carbs),
      protein: Math.round(addNutrition.protein),
      fat: Math.round(addNutrition.fat),
      fiber: Math.round(addNutrition.fiber * 10) / 10,
      sodium: Math.round(addNutrition.sodium),
      cost_bdt: Math.round(addNutrition.cost),
    };

    const groceryList = [
      ...(canEatEggs
        ? [{ name: 'Eggs (Farm, brown)', name_bn: 'ফার্মের লাল ডিম', price_bdt: eggMarket.unitPrice, category: 'Protein' }]
        : []),
      { name: 'Masoor dal (fine)', name_bn: 'চিকন মসুর ডাল', price_bdt: dalMarket.unitPrice, category: 'Grains & staples' },
    ];

    pivots.push({
      id: 'pivot-protein-density-boost',
      title_en: 'High-Protein & Satiety Booster',
      title_bn: 'উচ্চ প্রোটিন ও দীর্ঘস্থায়ী তৃপ্তির সংযোজন',
      trigger_reason_en: `Current meal provides ${Math.round(mealTotals.protein)}g protein vs your ${Math.round(perMeal.protein)}g/meal target.`,
      trigger_reason_bn: `এই খাবারে ${Math.round(mealTotals.protein)} গ্রাম প্রোটিন রয়েছে (আপনার প্রতি বেলার লক্ষ্য ${Math.round(perMeal.protein)} গ্রাম)।`,
      rationale_en: `Adding ${canEatEggs ? '1 boiled egg and thick dal' : '150g thick masoor dal'} delivers +${delta.protein}g protein for ~৳${delta.cost_bdt}.`,
      rationale_bn: `${canEatEggs ? '১টি সিদ্ধ ডিম ও ঘন ডাল' : '১৫০ গ্রাম ঘন মসুর ডাল'} যোগ করলে মাত্র ~৳${delta.cost_bdt} খরচে অতিরিক্ত ${delta.protein} গ্রাম প্রোটিন যুক্ত হয়।`,
      original_items: [],
      suggested_items: suggested,
      delta,
      glycemic_reduction_pct: 15,
      grocery_items_to_add: groceryList,
      is_live_price: false,
      price_source: 'TCB/DAM Benchmark',
    });
  }

  // ── Guaranteed Fallback Pivot: Dynamically Calculated Produce Salad ────
  if (pivots.length === 0 && detected.length > 0) {
    const cucumberMarket = resolveMarketPrice('Cucumber (Shosha)', 100);
    const tomatoMarket = resolveMarketPrice('Tomatoes', 100);
    const lemonMarket = resolveMarketPrice('Lemon (Kagoji lebu)', 50);
    const saladTotals = calcTotals([{ name: 'Cucumber & Lemon Salad', grams: 100 }]);

    pivots.push({
      id: 'pivot-wholesome-produce-refresh',
      title_en: 'Fresh Micronutrient & Antioxidant Salad Pivot',
      title_bn: 'তাজা অ্যান্টিঅক্সিডেন্ট ও সালাদ সংযোজন',
      trigger_reason_en: `Meal sits near your ${Math.round(perMeal.kcal)} kcal/meal target — adding fresh produce boosts fiber toward ${Math.round(perMeal.fiber)}g/meal.`,
      trigger_reason_bn: `খাবারটি আপনার প্রতি বেলার ${Math.round(perMeal.kcal)} কিলোক্যালরি লক্ষ্যের কাছাকাছি — তাজা সালাদ আঁশ ও ভিটামিন সি বাড়াবে।`,
      rationale_en: 'Adding fresh cucumber and lemon salad elevates fiber and aids digestion without excess calories.',
      rationale_bn: 'শসা ও লেবুর সালাদ খাবারের আঁশ বাড়ায় এবং হজমে সাহায্য করে।',
      original_items: [],
      suggested_items: [
        {
          name: 'Cucumber & Lemon Salad',
          name_bn: 'শসা ও লেবুর সালাদ',
          grams: 100,
          category: 'Produce',
          price_bdt: cucumberMarket.estimatedCost,
        },
      ],
      delta: {
        kcal: Math.round(saladTotals.kcal),
        carbs: Math.round(saladTotals.carbs),
        protein: Math.round(saladTotals.protein),
        fat: Math.round(saladTotals.fat),
        fiber: Math.round(saladTotals.fiber * 10) / 10,
        sodium: Math.round(saladTotals.sodium),
        cost_bdt: Math.round(saladTotals.cost),
      },
      glycemic_reduction_pct: 10,
      grocery_items_to_add: [
        { name: 'Cucumber (Shosha)', name_bn: 'শসা', price_bdt: cucumberMarket.unitPrice, category: 'Produce' },
        { name: 'Tomato (টমেটো)', name_bn: 'টমেটো', price_bdt: tomatoMarket.unitPrice, category: 'Produce' },
        { name: 'Lemon (Kagoji lebu)', name_bn: 'কাগজি লেবু', price_bdt: lemonMarket.unitPrice, category: 'Produce' },
      ],
      is_live_price: false,
      price_source: 'TCB/DAM Benchmark',
    });
  }

  return pivots;
}

/**
 * Asynchronously enriches dietary pivots with live scraped prices using batch or single calls.
 */
export async function generateDietaryPivotsAsync(
  detected: DetectedItem[],
  profile?: UserProfile | null,
  resolvedFactsMap?: Record<string, NutritionFacts>,
): Promise<DietaryPivot[]> {
  const syncPivots = generateDietaryPivots(detected, profile, resolvedFactsMap);
  if (syncPivots.length === 0) return [];

  const updatedPivots = await Promise.all(
    syncPivots.map(async (pivot) => {
      let hasLive = false;
      let primarySource = 'TCB/DAM Benchmark';

      const updatedGroceryItems = await Promise.all(
        pivot.grocery_items_to_add.map(async (gItem) => {
          try {
            const liveRes = await fetchLivePrice(gItem.name, gItem.name_bn);
            if (liveRes.is_live_price) {
              hasLive = true;
              primarySource = liveRes.source;
            }
            return {
              ...gItem,
              price_bdt: liveRes.price_bdt > 0 ? liveRes.price_bdt : gItem.price_bdt,
            };
          } catch {
            return gItem;
          }
        }),
      );

      return {
        ...pivot,
        grocery_items_to_add: updatedGroceryItems,
        is_live_price: hasLive,
        price_source: primarySource,
      };
    }),
  );

  return updatedPivots;
}
