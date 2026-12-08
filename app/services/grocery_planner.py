"""Profile-Driven Smart Grocery Planner for NutriVision AI.

Generates genuinely useful, clinically aligned, allergen-safe, budget-respecting
weekly Bangladeshi grocery plans dynamically computed from `UserProfile`:
  - Scales quantities by daily calorie/macro targets (`calculate_targets`) × 7 days × `profile.serving`
  - Enforces diet rules (`halal`, `vegetarian`, `vegan`, `pescatarian`, `gluten-free`, `dairy-free`)
  - Strictly excludes every configured allergen (`Peanuts`, `Dairy`, `Gluten`, `Shellfish`, `Soy`, `Eggs`, `Tree nuts`, `Sesame`)
  - Tailors staples to medical conditions (`diabetes_t1`/`diabetes_t2`/`prediabetes`, `hypertension`, `high_cholesterol`, `kidney`)
  - Fits realistically inside the user's weekly BDT budget (`profile.budget * 7`)
"""

from __future__ import annotations

import math
from typing import Any

from pydantic import BaseModel, Field

from app.models.schemas import UserProfile
from app.services.price_scraper import get_price_scraper
from app.services.targets import calculate_targets


class PlannedGroceryItem(BaseModel):
    name: str
    name_bn: str
    category: str
    quantity_label: str
    packs: int = 1
    unit_price_bdt: float
    total_price_bdt: float
    reason_en: str
    reason_bn: str
    is_live_price: bool = False


class SmartGroceryPlanResponse(BaseModel):
    weekly_budget_bdt: float
    planned_total_bdt: float
    per_person_weekly_bdt: float
    within_budget: bool
    servings: int
    daily_kcal_target: float
    daily_protein_g: float
    daily_fiber_g: float
    active_constraints: list[str] = Field(default_factory=list)
    items: list[PlannedGroceryItem] = Field(default_factory=list)
    applied_to_list: bool = False


# Curated Bangladeshi grocery candidates with dietary tags, allergen tags, and nutrition roles
_PLANNER_CATALOG: list[dict[str, Any]] = [
    # Grains & Staples
    {
        "query": "Brown rice (Lal chal)",
        "name": "Brown rice (Lal chal)",
        "name_bn": "লাল চাল",
        "category": "Grains & staples",
        "role": "grain_low_gi",
        "unit": "kg",
        "allergens": [],
        "diet_ok": {"omnivore", "halal", "kosher", "pescatarian", "vegetarian", "vegan"},
        "reason_en": "Low-GI unpolished grain for steady blood sugar & fiber",
        "reason_bn": "কম গ্লাইসেমিক লাল চাল — রক্তে শর্করা নিয়ন্ত্রণে সহায়ক",
    },
    {
        "query": "White rice (Miniket)",
        "name": "White rice (Miniket)",
        "name_bn": "মিনিকেট চাল",
        "category": "Grains & staples",
        "role": "grain_standard",
        "unit": "kg",
        "allergens": [],
        "diet_ok": {"omnivore", "halal", "kosher", "pescatarian", "vegetarian", "vegan"},
        "reason_en": "Core energy staple scaled to daily calorie target",
        "reason_bn": "দৈনিক ক্যালরি লক্ষ্য অনুযায়ী প্রধান শর্করা উৎস",
    },
    {
        "query": "Whole wheat atta",
        "name": "Whole wheat atta",
        "name_bn": "লাল আটা",
        "category": "Grains & staples",
        "role": "grain_fiber",
        "unit": "kg",
        "allergens": ["gluten"],
        "diet_ok": {"omnivore", "halal", "kosher", "pescatarian", "vegetarian", "vegan"},
        "reason_en": "High-fiber whole grain for roti & satiety",
        "reason_bn": "আঁশযুক্ত লাল আটা — রুটি ও দীর্ঘস্থায়ী তৃপ্তির জন্য",
    },
    {
        "query": "Rolled oats",
        "name": "Rolled oats",
        "name_bn": "ওটস",
        "category": "Grains & staples",
        "role": "grain_cholesterol",
        "unit": "500g pack",
        "allergens": [],
        "diet_ok": {"omnivore", "halal", "kosher", "pescatarian", "vegetarian", "vegan"},
        "reason_en": "Beta-glucan soluble fiber lowers LDL cholesterol & glucose spikes",
        "reason_bn": "দ্রবণীয় আঁশ কোলেস্টেরল ও রক্তে শর্করা নিয়ন্ত্রণে রাখে",
    },
    {
        "query": "Masoor dal (fine)",
        "name": "Masoor dal (fine)",
        "name_bn": "চিকন মসুর ডাল",
        "category": "Grains & staples",
        "role": "legume_protein",
        "unit": "kg",
        "allergens": [],
        "diet_ok": {"omnivore", "halal", "kosher", "pescatarian", "vegetarian", "vegan"},
        "reason_en": "High-efficiency plant protein + soluble fiber (budget champion)",
        "reason_bn": "সাশ্রয়ী উদ্ভিদ প্রোটিন ও আঁশের অন্যতম সেরা উৎস",
    },
    {
        "query": "Whole chola / Chickpeas",
        "name": "Whole chola / Chickpeas",
        "name_bn": "ছোলা বুট",
        "category": "Grains & staples",
        "role": "legume_snack",
        "unit": "kg",
        "allergens": [],
        "diet_ok": {"omnivore", "halal", "kosher", "pescatarian", "vegetarian", "vegan"},
        "reason_en": "Low-GI evening snack & plant protein powerhouse",
        "reason_bn": "কম গ্লাইসেমিক বিকালের নাস্তা ও প্রোটিন উৎস",
    },
    # Proteins
    {
        "query": "Eggs (Farm, brown)",
        "name": "Eggs (Farm, brown)",
        "name_bn": "ফার্মের লাল ডিম",
        "category": "Protein",
        "role": "protein_egg",
        "unit": "dozen",
        "allergens": ["eggs"],
        "diet_ok": {"omnivore", "halal", "kosher", "pescatarian", "vegetarian"},
        "reason_en": "Complete bioavailable protein (~78g protein/dozen)",
        "reason_bn": "সম্পূর্ণ মানসম্মত প্রোটিন — দৈনিক প্রোটিন পূরণে সাশ্রয়ী",
    },
    {
        "query": "Broiler chicken",
        "name": "Broiler chicken",
        "name_bn": "ব্রয়লার মুরগি",
        "category": "Protein",
        "role": "protein_poultry",
        "unit": "kg",
        "allergens": [],
        "diet_ok": {"omnivore", "halal", "kosher"},
        "reason_en": "Lean, budget-friendly animal protein for muscle retention",
        "reason_bn": "কম চর্বিযুক্ত ও সাশ্রয়ী প্রাণিজ প্রোটিন",
    },
    {
        "query": "Rui fish",
        "name": "Rui fish",
        "name_bn": "রুই মাছ",
        "category": "Protein",
        "role": "protein_fish",
        "unit": "kg",
        "allergens": [],
        "diet_ok": {"omnivore", "halal", "kosher", "pescatarian"},
        "reason_en": "Heart-protective omega-3 lean fish (BIRDEM recommended)",
        "reason_bn": "হৃদযন্ত্রবান্ধব ওমেগা-৩ সমৃদ্ধ মাছ (বারডেম নির্দেশিত)",
    },
    {
        "query": "Milk (Pasteurized)",
        "name": "Pasteurized Cow Milk",
        "name_bn": "পাস্তুরিত দুধ",
        "category": "Protein",
        "role": "protein_dairy",
        "unit": "litre",
        "allergens": ["dairy"],
        "diet_ok": {"omnivore", "halal", "kosher", "pescatarian", "vegetarian"},
        "reason_en": "Calcium + casein protein for bone & recovery support",
        "reason_bn": "ক্যালসিয়াম ও প্রোটিনের প্রাকৃতিক উৎস",
    },
    # Produce (High Fiber, Potassium, Low-GI)
    {
        "query": "Palong shak (Spinach)",
        "name": "Palong shak (Spinach)",
        "name_bn": "পালং শাক",
        "category": "Produce",
        "role": "produce_greens",
        "unit": "bundle",
        "allergens": [],
        "diet_ok": {"omnivore", "halal", "kosher", "pescatarian", "vegetarian", "vegan"},
        "reason_en": "Iron, folate & fiber buffer that slows glucose absorption",
        "reason_bn": "আয়রন ও আঁশে ভরপুর — রক্তে শর্করা শোষণ ধীর করে",
    },
    {
        "query": "Cucumber (Shosha)",
        "name": "Cucumber (Shosha)",
        "name_bn": "শসা",
        "category": "Produce",
        "role": "produce_hydration",
        "unit": "kg",
        "allergens": [],
        "diet_ok": {"omnivore", "halal", "kosher", "pescatarian", "vegetarian", "vegan"},
        "reason_en": "Hydrating, potassium-rich salad base with near-zero sodium",
        "reason_bn": "হাইড্রেশন ও পটাশিয়াম সমৃদ্ধ — রক্তচাপ নিয়ন্ত্রণে সহায়ক",
    },
    {
        "query": "Tomatoes",
        "name": "Tomatoes",
        "name_bn": "টমেটো",
        "category": "Produce",
        "role": "produce_antioxidant",
        "unit": "kg",
        "allergens": [],
        "diet_ok": {"omnivore", "halal", "kosher", "pescatarian", "vegetarian", "vegan"},
        "reason_en": "Lycopene & vitamin C antioxidant for daily salads/curries",
        "reason_bn": "লাইকোপিন ও ভিটামিন সি সমৃদ্ধ অ্যান্টিঅক্সিডেন্ট",
    },
    {
        "query": "Green papaya (Kacha pepe)",
        "name": "Green papaya (Kacha pepe)",
        "name_bn": "কাঁচা পেঁপে",
        "category": "Produce",
        "role": "produce_low_gi",
        "unit": "kg",
        "allergens": [],
        "diet_ok": {"omnivore", "halal", "kosher", "pescatarian", "vegetarian", "vegan"},
        "reason_en": "Low-calorie, digestive enzyme-rich vegetable for light jhol",
        "reason_bn": "হজমসহায়ক ও কম ক্যালরিযুক্ত সবজি — পাতলা ঝোলের জন্য সেরা",
    },
    {
        "query": "Lemon (Kagoji lebu)",
        "name": "Lemon (Kagoji lebu)",
        "name_bn": "কাগজি লেবু",
        "category": "Produce",
        "role": "produce_sodium_swap",
        "unit": "hali (4 pcs)",
        "allergens": [],
        "diet_ok": {"omnivore", "halal", "kosher", "pescatarian", "vegetarian", "vegan"},
        "reason_en": "Natural flavor enhancer that replaces excess table salt",
        "reason_bn": "কাঁচা লবণের প্রাকৃতিক বিকল্প ও ভিটামিন সি উৎস",
    },
    {
        "query": "Mustard oil",
        "name": "Pure Mustard Oil",
        "name_bn": "খাঁটি সরিষার তেল",
        "category": "Grains & staples",
        "role": "healthy_fat",
        "unit": "500 ml",
        "allergens": [],
        "diet_ok": {"omnivore", "halal", "kosher", "pescatarian", "vegetarian", "vegan"},
        "reason_en": "Heart-healthy monounsaturated cooking fat (zero trans fat)",
        "reason_bn": "হৃদযন্ত্রবান্ধব মনো-আনস্যাচুরেটেড রান্নার তেল",
    },
]


def infer_grocery_category(name: str, fallback: str = "Produce") -> str:
    """Infer accurate grocery category from an English/Bengali food item name."""
    lower = name.lower().strip()
    if any(
        w in lower
        for w in (
            "chicken", "beef", "mutton", "fish", "ilish", "rui", "egg", "dim",
            "paneer", "tofu", "milk", "yogurt", "doi", "shrimp", "chingri", "meat",
            "মুরগি", "মাংস", "মাছ", "ডিম", "দুধ", "দই",
        )
    ):
        return "Protein"
    if any(
        w in lower
        for w in (
            "rice", "chal", "atta", "flour", "maida", "oats", "dal", "lentil",
            "chola", "chickpea", "bread", "pasta", "oil", "ghee", "suji", "chira", "muri",
            "চাল", "আটা", "ময়দা", "ডাল", "ছোলা", "তেল", "ওটস",
        )
    ):
        return "Grains & staples"
    if any(
        w in lower
        for w in (
            "spinach", "shak", "tomato", "cucumber", "shosha", "onion", "potato", "alu",
            "papaya", "pepe", "broccoli", "lemon", "lebu", "carrot", "cabbage", "cauliflower",
            "okra", "korola", "lau", "banana", "apple", "mango", "chili", "chilli", "garlic", "ginger",
            "শাক", "টমেটো", "শসা", "পেঁয়াজ", "আলু", "পেঁপে", "লেবু", "সবজি",
        )
    ):
        return "Produce"
    return fallback


def generate_smart_grocery_plan(
    profile: UserProfile | None,
    *,
    use_live_prices: bool = False,
) -> SmartGroceryPlanResponse:
    """Build a profile-driven, allergen-safe, budget-aware weekly shopping plan."""
    calc = calculate_targets(profile)
    daily = calc["daily"]

    servings = max(1, int(getattr(profile, "serving", 1) or 1))
    # Derive realistic weekly budget from profile.budget or dynamically from calories & servings
    if profile and profile.budget and profile.budget > 0:
        daily_budget = float(profile.budget)
    else:
        # Dynamic baseline BDT/day scaled by energy demand & household size
        daily_budget = round(max(250.0, (daily.kcal / 2000.0) * 420.0 * servings), 0)
    weekly_budget = round(daily_budget * 7.0, 0)

    conditions = {c.lower() for c in (profile.medical_conditions if profile else []) if c and c != "none"}
    allergens = {a.lower() for a in (profile.allergens if profile else [])}
    prefs = {p.lower() for p in (profile.preferences if profile else [])}
    diet = (profile.diet_type or "").lower() if profile else ""

    if not diet:
        if "vegan" in prefs:
            diet = "vegan"
        elif "vegetarian" in prefs:
            diet = "vegetarian"
        elif "pescatarian" in prefs:
            diet = "pescatarian"
        elif "halal" in prefs:
            diet = "halal"
        else:
            diet = "omnivore"

    if "gluten-free" in prefs:
        allergens.add("gluten")
    if "dairy-free" in prefs:
        allergens.add("dairy")

    is_diabetic = bool(
        (profile and profile.goals.diabetic)
        or "diabetes_t1" in conditions
        or "diabetes_t2" in conditions
        or "prediabetes" in conditions
    )
    is_hypertensive = "hypertension" in conditions
    is_cholesterol = "high_cholesterol" in conditions
    is_kidney = "kidney" in conditions
    is_high_protein = bool(profile and profile.goals.protein) and not is_kidney
    is_budget_mode = bool(profile and profile.goals.budget)

    constraints: list[str] = []
    if diet and diet != "omnivore":
        constraints.append(diet.capitalize())
    if is_diabetic:
        constraints.append("Low-GI / Diabetic")
    if is_hypertensive:
        constraints.append("Low-Sodium / DASH")
    if is_cholesterol:
        constraints.append("Heart / Low-LDL")
    if is_kidney:
        constraints.append("Renal Protein Cap")
    if is_high_protein:
        constraints.append("High Protein")
    if is_budget_mode:
        constraints.append("Budget Optimized")
    for al in sorted(allergens):
        constraints.append(f"No {al.capitalize()}")

    # Filter catalog strictly by diet & allergen safety
    safe_items: list[dict[str, Any]] = []
    for item in _PLANNER_CATALOG:
        if diet not in item["diet_ok"]:
            continue
        if any(a in allergens for a in item["allergens"]):
            continue
        safe_items.append(item)

    # Pick tailored roles based on clinical profile
    selected_roles: list[str] = []
    # Grains
    if is_diabetic or is_cholesterol:
        selected_roles.extend(["grain_low_gi", "grain_cholesterol", "grain_fiber"])
    else:
        selected_roles.extend(["grain_standard", "grain_fiber"])

    # Legumes & Proteins
    selected_roles.append("legume_protein")
    if is_high_protein or diet in ("vegetarian", "vegan"):
        selected_roles.append("legume_snack")
    selected_roles.append("protein_egg")
    if not is_budget_mode and not is_kidney:
        selected_roles.append("protein_fish")
    selected_roles.append("protein_poultry")
    if not is_cholesterol and not is_budget_mode:
        selected_roles.append("protein_dairy")

    # Produce & Healthy fat
    selected_roles.extend([
        "produce_greens",
        "produce_hydration",
        "produce_antioxidant",
        "produce_low_gi",
        "produce_sodium_swap",
        "healthy_fat",
    ])

    chosen: list[dict[str, Any]] = []
    seen_names: set[str] = set()
    for role in selected_roles:
        for item in safe_items:
            if item["role"] == role and item["name"] not in seen_names:
                chosen.append(item)
                seen_names.add(item["name"])
                break

    # Resolve market prices (live batch if requested, else fast TCB/DAM benchmark)
    scraper = get_price_scraper()
    live_map = (
        scraper.fetch_batch_prices([(c["query"], c["name_bn"]) for c in chosen])
        if use_live_prices
        else {}
    )

    # Dynamic weekly pack multiplier derived from daily calories & household servings
    energy_factor = (daily.kcal / 2000.0) * servings
    protein_factor = (daily.protein / 75.0) * servings

    planned: list[PlannedGroceryItem] = []
    running_total = 0.0

    for item in chosen:
        price_res = live_map.get(item["query"].lower()) or scraper.get_fallback_price(
            item["query"], item["name_bn"]
        )
        unit_price = round(float(price_res.price_bdt), 0)

        # Calculate realistic pack count for 7 days scaled by profile
        role = item["role"]
        if role.startswith("grain_"):
            packs = max(1, min(6, int(math.ceil(energy_factor * (1.2 if role == "grain_standard" else 0.9)))))
        elif role.startswith("protein_") or role.startswith("legume_"):
            packs = max(1, min(5, int(math.ceil(protein_factor * (0.7 if is_kidney else 0.95)))))
        elif role == "produce_greens":
            packs = max(2, min(8, int(math.ceil(servings * 2.0))))
        elif role.startswith("produce_"):
            packs = max(1, min(5, int(math.ceil(servings * 1.1))))
        else:
            packs = 1

        line_total = round(unit_price * packs, 0)

        # Respect weekly budget ceiling intelligently: trim packs first, then drop non-core extras
        if running_total + line_total > weekly_budget and packs > 1:
            affordable_packs = max(1, int((weekly_budget - running_total) // max(1.0, unit_price)))
            packs = min(packs, affordable_packs)
            line_total = round(unit_price * packs, 0)

        if running_total + line_total > weekly_budget * 1.05 and len(planned) >= 6:
            # Skip optional items once budget cap is reached
            continue

        running_total += line_total
        qty_label = f"{packs} × {item['unit']}" if packs > 1 else f"1 {item['unit']}"

        planned.append(
            PlannedGroceryItem(
                name=f"{item['name']} ({qty_label})",
                name_bn=item["name_bn"],
                category=item["category"],
                quantity_label=qty_label,
                packs=packs,
                unit_price_bdt=unit_price,
                total_price_bdt=line_total,
                reason_en=item["reason_en"],
                reason_bn=item["reason_bn"],
                is_live_price=bool(price_res.is_live_price),
            )
        )

    return SmartGroceryPlanResponse(
        weekly_budget_bdt=weekly_budget,
        planned_total_bdt=round(running_total, 0),
        per_person_weekly_bdt=round(running_total / servings, 0),
        within_budget=running_total <= weekly_budget,
        servings=servings,
        daily_kcal_target=round(daily.kcal, 0),
        daily_protein_g=round(daily.protein, 1),
        daily_fiber_g=round(daily.fiber, 1),
        active_constraints=constraints,
        items=planned,
        applied_to_list=False,
    )
