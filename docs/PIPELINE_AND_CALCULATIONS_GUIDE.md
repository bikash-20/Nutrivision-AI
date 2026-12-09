# NutriVision AI — End-to-End Pipeline & Mathematical Calculation Guide

> **Audience:** Judges, technical evaluators, clinical advisors, and engineers.  
> **Purpose:** Explains **every stage** that runs after a user uploads a meal photo, documents **every mathematical formula** in the codebase with zero hardcoded magic numbers, and walks through a **complete worked example** (18 years old · 40 kg · 5 ft 3 in) verified directly against the live production code.

---

## 1. End-to-End Pipeline Architecture

From the moment a user snaps or uploads a food photo to the moment nutrition totals, clinical alerts, meal swaps, grocery prices, and AI Coach insights appear, the request passes through **9 deterministic & AI-backed stages**:

```mermaid
flowchart TD
    A["1. Image Capture / Upload\n(CaptureScreen.tsx)"] --> B["2. SHA-256 Hash + Hourly Quota\n(POST /api/vision/quota)"]
    B --> C["3. Client Downscale & Compress\n(max 1080px, JPEG 82%)"]
    C --> D["4. Vision Detection Pipeline\n(Local Ollama -> Hosted Gemini/Groq + Vector Cache)"]
    D --> E["5. HF Cross-Validation, Reconcile & Portion Density\n(reconcile.py + portion.py)"]
    E --> F["6. Multi-Tier Nutrition Cascade + Redis Cache\n(BD FCT -> OFF -> USDA -> Fruityvice -> Aliases)"]
    F --> G["7. Profile-Driven Clinical Target Engine\n(targets.py & personalize.ts)"]
    G --> H["8. Explainability, Safety & Pivots\n(SHAP Flags + Diet Conflicts + Dietary Pivots)"]
    H --> I["9. Ecosystem Sync\n(Smart Grocery Planner + Live Scraper + Hybrid RAG Coach)"]
```

### Key Production Guarantees
- **Zero Hardcoded Calculations:** Calories, macros, fiber, sodium, sugar, hydration, per-meal ceilings, SHAP flag thresholds, clinical conflict limits, dietary pivot triggers, and grocery pack quantities are all computed dynamically from `UserProfile`.
- **Multi-Tier Redis Caching (`app/cache/redis_cache.py`):** Distributed Redis caching (`nv:<namespace>:<key>`) with strict `1.5s` socket timeouts, a 30s outage circuit breaker, and automatic thread-safe bounded LRU in-memory fallback (so the app never crashes even without a Redis server).
- **Schema Lockstep Guard (`app/tests/test_schema_drift.py`):** Automated CI test verifying 1:1 structural parity between Python Pydantic schemas (`app/models/schemas.py`) and TypeScript interfaces (`src/types/schemas.ts`).

---

## 2. Stage-by-Stage Technical Breakdown (After Uploading an Image)

### Stage 1 — Client Capture, SHA-256 Fingerprinting & Downscaling
- **Code:** `src/components/screens/CaptureScreen.tsx`, `src/lib/api.ts` (`getPhotoUploadHashFromBytes`, `reservePhotoUpload`)
- The browser computes a **SHA-256 hash** of the raw photo bytes via `crypto.subtle.digest('SHA-256', ...)`.
- Before running inference, the client calls `POST /api/vision/quota` with `(upload_id, image_hash)` to enforce the sliding 1-hour upload quota (`PHOTO_UPLOAD_LIMIT`), with idempotency protection so retrying the same `upload_id` + `image_hash` never double-charges the user.
- Large camera photos are resized client-side onto an HTML5 `<canvas>` to at most **1080 px** on the longest side at **82% JPEG quality** (~150–250 KB payload) for sub-second transmission.

### Stage 2 — Hybrid Vision Analysis Cascade (`POST /api/vision/analyze`)
- **Code:** `src/lib/photoAnalysis.ts`, `app/api/vision.py`, `app/services/vision_cascade.py`, `app/cache/vector_cache.py`
- **Routing order:**
  1. **On-device local vision (optional):** If local Ollama vision is configured and reachable, runs locally first.
  2. **Perceptual/Vector Cache (`VectorCache` / ChromaDB):** Checks if this image hash has already been analyzed; cache hits return immediately.
  3. **Hosted Vision Cascade with Circuit Breaker (`CircuitBreaker`):**
     - Primary: **Google Gemini Vision** (`gemini-2.0-flash`)
     - Fallback: **Groq Vision** (`llama-3.2-11b-vision-preview` / configured model)
     - Includes **JSON auto-repair** (`repair_and_parse_json`) to recover cleanly from truncated or fenced LLM JSON outputs.
  4. **Food Safety Gate & Mode Classification:** Classifies the image into `cooked_meal`, `raw_ingredients`, or `restaurant_menu`, and rejects non-food / blurry photos with bilingual explanations (`is_food = false`).

### Stage 3 — Dual-Model Reconciliation & Density-Based Portion Estimation
- **Code:** `app/services/reconcile.py`, `app/services/portion.py`, `app/models/schemas.py` (`DENSITY_TABLE`)
- **Hugging Face Food Validator (`hf_client.py`):** Optionally cross-checks detected dish labels; agreement boosts confidence, while low-confidence items (`< 70%`) are surfaced with tap-to-confirm UI badges.
- **Portion Weight Estimation (`grams`):** Uses food category density (`g/mL`) from `DENSITY_TABLE` (e.g., rice `0.85 g/mL`, chicken `1.05 g/mL`, salad `0.25 g/mL`, vegetable `0.55 g/mL`) and bounding-box area `[x, y, w, h]` to produce realistic gram weights, which the user can freely edit on `ResultsScreen`.

### Stage 4 — Multi-Tier Nutrition Resolution Cascade + Redis Cache (`POST /api/nutrition/resolve`)
- **Code:** `app/api/nutrition.py` (`resolve_with_cascade`), `app/cache/redis_cache.py`
- Each detected item is resolved to **per-100g** `NutritionFacts` (`kcal`, `protein`, `carbs`, `fat`, `fiber`, `sodium`, `sugar`, `glycemic`) via a 6-layer cascade:
  1. Seeded canonical `NUTRITION_DB` (exact/case-insensitive)
  2. Local **Bangladeshi Food Composition Database** (`app/data/bd_food_composition.json`, grounded in INFS/BIRDEM data)
  3. **Open Food Facts** (`OFFClient`, Redis-cached for 24h; converts OFF sodium `g → mg` via `× 1000`)
  4. **USDA FoodData Central** (`USDAClient`, Redis-cached for 24h)
  5. **Fruityvice** (`FruityviceClient` for fresh fruits, Redis-cached for 24h)
  6. **Canonical Aliases** (`app/data/food_aliases.json`) → graceful `estimated` fallback if unseen (plus short 120s negative caching in Redis to prevent external API thundering herds)

### Stage 5 — Per-Meal Nutrient Summation
- **Code:** `src/lib/personalize.ts` (`mealTotals`, `itemAmount`), `app/api/personalize.py` (`_amount`)
- For every food item $i$ with portion weight $g_i$ (in grams) and per-100g nutrient value $n_{i,k}$:

$$\text{Amount}_{i,k} = n_{i,k} \times \frac{g_i}{100}$$

$$\text{Meal Total}_k = \sum_{i=1}^{N} \text{Amount}_{i,k}$$

- **Weighted Meal Glycemic Index & Glycemic Load:**

$$\text{Weighted GI} = \frac{\sum_{i} \text{GI}_i \times (g_i / 100)}{\sum_{i} (g_i / 100)}, \qquad \text{Estimated GL} = \sum_{i=1}^{N} \big(\text{Carbs}_{i} \times \text{glycemic}_i\big)$$

  *(Note: `glycemic` is stored on a `0.0–1.0` scale representing `GI / 100`, so `Carbs_i × glycemic_i` is mathematically identical to $\frac{\text{GI}_i \times \text{Carbs}_i}{100}$.)*

---

## 3. Complete Worked Example for Judges

Let's walk through **every single calculation** using the exact user profile requested:

> ### Example User Profile: **Nadia**
> - **Age:** `18 years`
> - **Sex:** `Female` *(Male values also shown side-by-side below)*
> - **Weight:** `40 kg`
> - **Height:** `5 ft 3 in`
> - **Activity Level:** `Moderate` (3–5 days/week exercise)
> - **Primary Goal:** `Gain weight` at `+0.25 kg/week` *(plus `Maintain` and `Lose` floor comparison below)*
> - **Meals per day:** `3 meals/day`
> - **Diet & Allergies:** `Halal`, `Peanut allergy`
> - **Health Goals:** `Budget Conscious` (`৳400/day` grocery budget, `1` serving)

---

### Calculation 1: Unit Normalization (Height & Weight)
- **Code:** `src/lib/units.ts` (`ftInToCm`, `lbToKg`)

$$\text{Height (cm)} = \text{round}\big((5 \times 12 + 3) \times 2.54\big) = \text{round}(63 \times 2.54) = \text{round}(160.02) = \mathbf{160\text{ cm}}$$

- Weight is already normalized in kg: **`40.0 kg`**.

---

### Calculation 2: BMI & Clinical Classification
- **Code:** `app/services/targets.py` (`calculate_bmi`), `src/lib/personalize.ts` (`calculateBmi`)

$$\text{BMI} = \frac{\text{weight\_kg}}{(\text{height\_cm} / 100)^2} = \frac{40.0}{(1.60)^2} = \frac{40.0}{2.56} = \mathbf{15.6\text{ kg/m}^2}$$

- **WHO / South Asian Classification Thresholds:**
  - `< 18.5` → **Underweight** *(Nadia is `15.6` → Underweight, making healthy weight gain clinically appropriate)*
  - `18.5 – 22.9` → **Healthy**
  - `23.0 – 24.9` → **South Asian Overweight Risk** *(ICMR/WHO Asia-Pacific threshold)*
  - `25.0 – 29.9` → **Overweight**
  - `≥ 30.0` → **Obese**

---

### Calculation 3: Basal Metabolic Rate (BMR — Mifflin-St Jeor, 1990)
- **Code:** `app/services/targets.py` (`calculate_bmr`), `src/lib/personalize.ts` (`calculateBiometricsBreakdown`)
- **Citation:** Mifflin MD, St Jeor ST et al., *Am J Clin Nutr* 1990; 51:241–247.

$$\text{BMR} = (10 \times \text{weight\_kg}) + (6.25 \times \text{height\_cm}) - (5 \times \text{age}) + s$$

Where the sex offset $s$ is:
- `male`: $+5$
- `female`: $-161$
- `other`: $-78$

**For Nadia (18y, 40 kg, 160 cm, Female):**

$$\text{BMR}_{\text{female}} = (10 \times 40) + (6.25 \times 160) - (5 \times 18) - 161 = 400 + 1000 - 90 - 161 = \mathbf{1,149.0\text{ kcal/day}}$$

*(For an **18y, 40 kg, 160 cm Male**: $400 + 1000 - 90 + 5 = \mathbf{1,315.0\text{ kcal/day}}$.)*

---

### Calculation 4: Total Daily Energy Expenditure (TDEE — FAO/WHO/UNU)
- **Code:** `app/services/targets.py` (`calculate_tdee`), `app/data/nutrition_standards.json`

| Activity Level | Multiplier |
| :--- | :---: |
| `sedentary` (desk work) | `1.2` |
| `light` (1–2 days/wk) | `1.375` |
| `moderate` (3–5 days/wk) | `1.55` |
| `active` (6–7 days/wk) | `1.725` |
| `very_active` (heavy physical work) | `1.9` |

**For Nadia (Moderate = `1.55`):**

$$\text{TDEE}_{\text{female}} = 1,149.0 \times 1.55 = 1,780.95 \approx \mathbf{1,781\text{ kcal/day}}$$

*(Male equivalent: $1,315.0 \times 1.55 = \mathbf{2,038\text{ kcal/day}}$.)*

---

### Calculation 5: Daily Calorie Target + Clinical Safety Floor
- **Code:** `app/services/targets.py` (`calculate_daily_calories`)
- **Physics of body mass change:** $1\text{ kg}$ adipose tissue $\approx 7,700\text{ kcal}$.

$$\text{Daily Delta} = \frac{\text{target\_rate\_kg\_per\_week} \times 7,700}{7}$$

- **Clinical Caps:** Maximum daily deficit capped at **`1,000 kcal/day`**; maximum daily surplus capped at **`750 kcal/day`**.
- **Clinical Safety Floors** (prevents crash dieting / starvation):
  - Pediatric (`age < 12`): **`1,000 kcal/day`**
  - Adult Female: **`1,200 kcal/day`**
  - Adult Male: **`1,500 kcal/day`**
  - Other: **`1,350 kcal/day`**

**Comparing 3 Goal Choices for Nadia (18y, Female, 40 kg, 160 cm, TDEE = `1,781 kcal`):**

| Goal Setting | Delta Calculation | Raw Target | Final Target | Clinical Safety Action |
| :--- | :--- | :---: | :---: | :--- |
| **Gain `0.25 kg/wk`** *(Recommended for BMI 15.6)* | $+(0.25 \times 7700)/7 = +275$ | `2,056 kcal` | **`2,056 kcal`** | Safe lean surplus applied |
| **Maintain** | $0$ | `1,781 kcal` | **`1,781 kcal`** | Matches TDEE |
| **Lose `0.75 kg/wk`** *(Dangerous for 40 kg)* | $-(0.75 \times 7700)/7 = -825$ | `956 kcal` | **`1,200 kcal`** | **Safety floor triggered!** Clamped up from `956` to `1,200 kcal` with user warning |

*(For an 18y **Male**, 40 kg, 160 cm, Moderate, Gain `0.25 kg/wk`: $2,038 + 275 = \mathbf{2,313\text{ kcal/day}}$.)*

---

### Calculation 6: Daily Water / Hydration Target (Dynamic, NOT Hardcoded)
- **Code:** `app/services/targets.py` (`calculate_hydration_ml`), `src/lib/personalize.ts` (`calculateHydrationMl`)
- **Reference:** EFSA / WHO fluid reference values scaled by body mass, age, and activity level.

$$\text{Water (mL)} = \text{round}_{50}\!\Big(\text{clamp}_{[1000,\, 5000]}\big(\text{weight\_kg} \times \text{base\_rate} + \text{activity\_bonus}\big)\Big)$$

- `base_rate` = **`35 mL/kg`** for ages $\ge 14$ (or **`40 mL/kg`** for children $< 14$)
- `activity_bonus`: `sedentary = 0`, `light = +200`, `moderate = +350`, `active = +550`, `very_active = +750` mL

**For Nadia (40 kg, 18y, Moderate):**

$$\text{Water} = (40 \times 35) + 350 = 1,400 + 350 = \mathbf{1,750\text{ mL/day}} \;\; (\mathbf{1.8\text{ L}})$$

*(Notice how for a 70 kg moderate adult it becomes `2,800 mL = 2.8 L`, and for an 85 kg active adult it becomes `3,550 mL = 3.6 L` — never hardcoded to 2 L.)*

---

### Calculation 7: Daily & Per-Meal Macronutrients & Micronutrients
- **Code:** `app/services/targets.py` (`calculate_targets`), `src/lib/personalize.ts` (`getDynamicTargets`, `getPerMealTargets`)
- **AMDR Macro Splits** (dynamically selected from clinical conditions & goals):

| Profile Condition / Goal | Carbs % | Protein % | Fat % | Special Clinical Override |
| :--- | :---: | :---: | :---: | :--- |
| **Default (Standard)** | 50% | 20% | 30% | — |
| **Diabetic (`T1`/`T2`)** | 38% | 25% | 37% | Sugar cap `5%` kcal, Fiber `≥ 30g` |
| **Prediabetes** | 40% | 24% | 36% | Sugar cap `5%` kcal, Fiber `≥ 30g` |
| **High Protein** | 40% | 32% | 28% | — |
| **High Cholesterol** | 52% | 23% | 25% | Fiber `≥ 30g` (soluble fiber) |
| **Kidney (CKD)** | *(active split)* | **Capped at `0.8 g/kg`** | *(active split)* | Sodium cap `1,500 mg/day` |
| **Hypertension** | *(active split)* | *(active split)* | *(active split)* | Sodium cap `1,500 mg/day` |

- **Conversion Factors:** Carbs = `4 kcal/g`, Protein = `4 kcal/g`, Fat = `9 kcal/g`, Sugar = `4 kcal/g`.
- **Fiber (IOM/DRI):** `14 g per 1,000 kcal` (pediatric `< 14y`: $\min(\text{age} + 5,\; 14 \times \text{kcal}/1000)$).
- **Sodium (AHA/WHO):** `2,300 mg/day` standard adult (`1,500 mg/day` for hypertension/CKD/age 8–13; `1,200 mg/day` for age `< 8`).
- **Sugar (WHO):** `≤ 10%` of total daily calories (`≤ 5%` for diabetic/prediabetic).

**For Nadia (`2,056 kcal/day`, Standard Split, `3 meals/day`):**

| Nutrient | Formula | Daily Target | Per-Meal Target ($\div 3$) |
| :--- | :--- | :---: | :---: |
| **Calories** | $\text{TDEE} + 275$ | **`2,056 kcal`** | **`685.3 kcal`** |
| **Protein** | $(2056 \times 0.20) / 4$ | **`102.8 g`** | **`34.3 g`** |
| **Carbs** | $(2056 \times 0.50) / 4$ | **`257.0 g`** | **`85.7 g`** |
| **Fat** | $(2056 \times 0.30) / 9$ | **`68.5 g`** | **`22.8 g`** |
| **Fiber** | $(2056 / 1000) \times 14$ | **`28.8 g`** | **`9.6 g`** |
| **Sodium Cap** | AHA adult limit | **`≤ 2,300 mg`** | **`≤ 766.7 mg`** |
| **Sugar Cap** | $(2056 \times 0.10) / 4$ | **`≤ 51.4 g`** | **`≤ 17.1 g`** |

*(If Nadia toggles **High Protein** on, the split shifts to `40% / 32% / 28%` → Protein jumps dynamically to **`164.5 g/day`** (`54.8 g/meal`). If Nadia had **Kidney CKD**, protein is automatically capped at $40 \times 0.8 = \mathbf{32.0\text{ g/day}}$ and sodium at **`1,500 mg/day`**!)*

---

## 4. Worked Meal Upload Walkthrough (What Happens When Nadia Uploads a Lunch Photo)

Suppose Nadia uploads a photo of a classic Bangladeshi lunch plate. The Vision Cascade + Portion Estimator detects:

1. **Steamed white rice (সাদা ভাত)** — `250 g` (`94%` confidence)
2. **Chicken curry (মুরগির তরকারি)** — `150 g` (`91%` confidence)
3. **Masoor dal (মসুর ডাল)** — `120 g` (`88%` confidence)

### Step A — Nutrition Resolution & Gram Scaling (`grams / 100 × per_100g`)

| Detected Item | Grams | Kcal | Protein | Carbs | Fat | Fiber | Sodium | Sugar | GI (`glycemic`) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Steamed white rice** *(per 100g: 130 kcal, 2.6P, 28C, 0.3F, 0.4Fib, 2Na, 0.1Sug)* | `250 g` (`×2.5`) | `325.0` | `6.5 g` | `70.0 g` | `0.8 g` | `1.0 g` | `5.0 mg` | `0.25 g` | `0.73` |
| **Chicken curry** *(per 100g: 155 kcal, 16.5P, 3.5C, 8.5F, 0.5Fib, 290Na, 0.8Sug)* | `150 g` (`×1.5`) | `232.5` | `24.8 g` | `5.25 g` | `12.8 g` | `0.75 g` | `435.0 mg` | `1.2 g` | `0.08` |
| **Masoor dal** *(per 100g: 105 kcal, 6.8P, 14.5C, 2.2F, 4.1Fib, 220Na, 0.5Sug)* | `120 g` (`×1.2`) | `126.0` | `8.2 g` | `17.4 g` | `2.6 g` | `4.92 g` | `264.0 mg` | `0.6 g` | `0.28` |
| **TOTAL MEAL** | **`520 g`** | **`683.5 kcal`** | **`39.4 g`** | **`92.7 g`** | **`16.1 g`** | **`6.7 g`** | **`704.0 mg`** | **`2.1 g`** | **GL = `56.4`** |

- **Glycemic Load calculation:**
  $$\text{GL} = (70.0 \times 0.73) + (5.25 \times 0.08) + (17.4 \times 0.28) = 51.1 + 0.42 + 4.87 = \mathbf{56.4}$$
- **Comparison against Nadia's per-meal targets (`685.3 kcal`, `34.3g P`, `85.7g C`, `22.8g F`, `9.6g Fiber`, `766.7mg Na`):**
  - Calories: `683.5 / 685.3 kcal` (**99.7% — spot on!**)
  - Protein: `39.4 / 34.3 g` (**115% — strong protein hit!**)
  - Carbs: `92.7 / 85.7 g` (**108% — slightly above per-meal carb budget**, triggering the Low-GI Rice Pivot below)
  - Sodium: `704.0 / 766.7 mg` (**92% — safely under her per-meal cap**)
  - Fiber: `6.7 g` vs daily target `28.8 g`

### Step B — SHAP-Style Explainability Contributions (`app/api/personalize.py` & `src/lib/personalize.ts`)
- Active profile focus for Nadia (non-diabetic): `{"sodium", "fiber"}`.
- Dynamic fiber low-threshold = $0.40 \times \text{daily.fiber} = 0.40 \times 28.8 = \mathbf{11.5\text{ g}}$.
- Because meal fiber (`6.7 g`) is below `11.5 g`, the engine computes each item's exact **percentage share** ($\text{amount}_i / 6.67$) and emits per-item transparent reasoning (filtering out trivial items `< 10%`):
  - **Masoor dal:** `4.9 g` (**74%** of meal fiber) — primary fiber hero
  - **Steamed white rice:** `1.0 g` (**15%** of meal fiber)
  - **Chicken curry:** `0.8 g` (**11%** of meal fiber)

### Step C — Clinical & Dietary Conflict Engine (`src/lib/dietConflict.ts`)
- Checks every detected food against Nadia's profile:
  - **Halal check:** Scans for pork/bacon/alcohol/gelatin → **PASS (0 violations)**
  - **Peanut Allergen check:** Scans for peanut/বাদাম keywords → **PASS (0 violations)**
  - **Dynamic Clinical Guardrails:**
    - If Nadia had **Hypertension**, her daily sodium cap would drop to `1,500 mg` → per-meal ceiling = $1500 / 3 = \mathbf{500\text{ mg}}$. This `704 mg` lunch would immediately trigger a **Hypertension Alert** flagging Chicken curry (`435 mg`) and Masoor dal (`264 mg`)!
    - If Nadia had **Type 2 Diabetes**, her per-meal carb cap would drop to ~`65 g` → this `92.7 g` carb / `GL 56.4` meal would immediately trigger a **High Glycemic Load Alert**!

### Step D — Dynamic Dietary Pivot Engine (`app/services/pivot_engine.py` & `src/lib/pivotEngine.ts`)
- Nadia's `250 g` white rice exceeds her dynamic rice portion threshold (derived from her `85.7 g/meal` carb budget).
- The Pivot Engine computes an exact gram-scaled swap — **replacing `250 g` White Rice with `125 g` Brown Rice (Lal Chal) + `112 g` Palong Shak (Spinach)**:
  - **Calories delta:** `-159 kcal`
  - **Carbs delta:** `-37.1 g`
  - **Fiber delta:** `+3.7 g`
  - **Glycemic Load reduction:** `~63%`
  - **Market Cost delta:** `+৳2` (resolved dynamically from `bd_market_prices.json` + live Chaldal scraper!)
  - **1-Tap Grocery Sync:** Lets Nadia add `Brown rice (Lal chal)` and `Palong shak (Spinach)` directly to her Grocery List.

---

## 5. Downstream Ecosystem Pipelines

### A. Hybrid RAG Pipeline (`app/services/rag_service.py` & `app/api/rag.py`)
1. **5 Curated Collections:** `bd_recipes_and_hidden_ingredients`, `clinical_nutrition_guidelines`, `bd_market_and_seasonal_produce`, `packaged_food_facts_bd`, and **`system_pipeline_and_methodology`** (10 zero-drift chunks generated dynamically from live `STANDARDS` & hydration constants in `app/services/targets.py`).
2. **Bilingual Intent Router (`classify_query_intent`):** Scores English and Bengali signals to isolate `system_pipeline_and_methodology` from normal meal/diet coaching (zero noise leak into food advice) while prioritizing it (`1.35×`) whenever a user or judge asks how calories, BMR/TDEE, water, SHAP, or the 9-stage photo pipeline are calculated.
3. **Bilingual BN↔EN Query Expansion:** Maps Bengali queries (`ডায়াবেটিস`, `ভাত`, `রক্তচাপ`, `ইলিশ`, `কিডনি`, `কিভাবে হিসাব`, `পানির পরিমাণ`, `সূত্র`, `পাইপলাইন`) to English clinical & methodology terms and vice versa.
4. **Hybrid Dense + BM25 Retrieval + RRF + MMR Diversity:** Runs **ChromaDB cosine vector search** + **Unicode/Bengali Okapi BM25 lexical search** in parallel, fuses with Reciprocal Rank Fusion (RRF), applies `1.25×` clinical profile-tag boosting, and deduplicates candidates using **Maximal Marginal Relevance (MMR, λ = 0.78)**:

$$\text{RRF}(d) = \frac{w_{\text{dense}}}{30 + \text{rank}_{\text{dense}}(d)} + \frac{w_{\text{bm25}}}{30 + \text{rank}_{\text{bm25}}(d)}$$

   Results are cached in **Redis** (`nv:rag_query:*`), tracked with live retrieval telemetry (`queries_total`, `cache_hit_rate_pct`, `methodology_routed`, `avg_latency_ms` on `GET /api/rag/health`), and auto-invalidated when admins ingest new documents via `POST /api/rag/ingest`.

### B. Resilient Multi-Source Market Scraper (`app/services/price_scraper.py` & `app/api/market.py`)
- Enforces a strict **3.0s monotonic deadline**, **per-domain circuit breaker** (opens for 45s after 2 consecutive failures), **SSRF host allowlist**, rotating browser User-Agents, outlier price sanity filter (`৳5–৳15,000`), and normalized `BDT/kg` pricing.
- **4-Stage Extraction Cascade:** Chaldal Catalog JSON API → Chaldal HTML (`JSON-LD` / `__NEXT_DATA__` / OpenGraph / BeautifulSoup CSS / regex) → Secondary Shwapno HTML → Fuzzy-matched TCB/DAM benchmark (`app/data/bd_market_prices.json`).
- **Batch API (`POST /api/market/prices/batch`):** Deduplicates items, serves **Redis cache** hits (`15 min` TTL for live, `90s` for fallback), and scrapes misses concurrently with `ThreadPoolExecutor`. Live-verified prices display a glowing green **`● Live` / `● লাইভ`** badge on the Grocery screen.

### C. Profile-Driven Smart Weekly Grocery Planner (`app/services/grocery_planner.py` & `app/api/grocery.py`)
- **For Nadia (`2,056 kcal/day`, `৳400/day = ৳2,800/week`, `1 serving`, Halal, Peanut-free):**
  - Strictly filters out non-Halal items and all peanut allergens.
  - Scales pack quantities dynamically by `energy_factor = (daily_kcal / 2000) × servings` and `protein_factor = (daily_protein / 75) × servings`.
  - Automatically trims pack sizes and optional items so the entire 7-day basket stays inside her **`৳2,800/week`** cap (e.g., **12 balanced Bangladeshi staples totaling `৳2,763`** — under budget by `৳37`!).
  - On `GroceryScreen.tsx`, tracks **Planned Basket Total**, **Bought/Spent Total**, **Remaining Cap**, and **Per-Person Weekly Cost (`÷ serving`)** in real time.

### D. Multi-Agent AI Coach (`app/services/coach_service.py`)
- Two specialized personas: **Dr. Susmit** (Culinary & Clinical Nutrition Scientist with KaTeX math) and **Behavioral & Habit Coach** (CBT / Bangladeshi social eating habits).
- Injects the user's **full live computed targets** (`[ACTIVE USER DATABASE SNAPSHOT]`), exact intermediate step-by-step math (`[LIVE CALCULATION AUDIT TRAIL]` — activity factor, hydration formula breakdown, and safety-floor audit notes), and **Intent-Routed 5-Collection Hybrid RAG citations** (`retrieve_for_coach`) into the system prompt — so users or judges can directly ask the Coach *"How did you calculate my calories and water?"* or *"Walk me through the 9-stage photo pipeline"* and get exact KaTeX math grounded in live profile data (in English or Bengali).
- **4-Tier Provider Cascade:** Gemini 2.0 Flash → OpenRouter auto-discovered active model cascade (Redis-cached 30 min) → Groq → Profile- & RAG-grounded local synthesizer (with full KaTeX calculation walkthroughs even offline).
- **Privacy & Photo Isolation:** Meal photos uploaded in the Capture tab are **never** auto-injected into the Coach chat; the Coach only inspects photos explicitly attached inside the chat by the user.

---

## 6. Quick Reference Q&A for Judges

1. **Are any nutrition targets or meal limits hardcoded?**  
   No. Every target (calories, macros, fiber, sodium, sugar, hydration, per-meal ceilings, SHAP thresholds, diet-conflict caps, pivot deltas, and grocery quantities) is computed dynamically from `UserProfile` using clinical formulas shared across `app/services/targets.py` and `src/lib/personalize.ts`.
2. **What happens if a 40 kg user tries to set an extreme weight-loss goal?**  
   The clinical safety floor in `calculate_daily_calories` blocks starvation targets and clamps them to `1,200 kcal` (adult female), `1,500 kcal` (adult male), or `1,000 kcal` (pediatric `< 12y`), surfacing an explicit clinical explanation.
3. **How is water intake calculated?**  
   `weight_kg × 35 mL` (`40 mL/kg` for `< 14y`) + activity bonus (`0` to `+750 mL`), clamped to `[1000, 5000] mL` and rounded to the nearest `50 mL`. For a 40 kg moderate adult: `40 × 35 + 350 = 1,750 mL` (`1.8 L`).
4. **What happens if Redis, Chaldal, Gemini, or ChromaDB fails in production?**  
   Every external dependency has a circuit breaker + graceful fallback: Redis → bounded in-memory LRU cache; Chaldal → JSON-LD/HTML → Shwapno → TCB/DAM benchmark; Gemini → OpenRouter → Groq → local profile-grounded synthesizer; ChromaDB dense query → BM25 lexical retrieval.
5. **How do you prevent frontend/backend contract bugs as the app evolves?**  
   `app/tests/test_schema_drift.py` parses `src/types/schemas.ts` via AST and compares every interface, field, and literal union against `app/models/schemas.py` on every test run.
