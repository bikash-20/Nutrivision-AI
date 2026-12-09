import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Droplets, Edit3, LogOut, RotateCcw, Sparkles, Zap } from 'lucide-react';
import { T } from '../../data';
import { useTokens } from '../../theme/useTokens';
import type {
  ActivityLevel,
  Allergen,
  AuthSession,
  DietType,
  DietaryPreference,
  GoalType,
  HealthGoals,
  HeightUnit,
  MedicalCondition,
  Sex,
  UserProfile,
  UserStats,
  WeightUnit,
} from '../../types/schemas';
import { DEFAULT_PROFILE, updateProfile, getUserStats } from '../../lib/api';
import { logout } from '../../lib/auth';
import { LocalizedContent, useLanguage } from '../../i18n/LanguageContext';
import { cmToFtIn, ftInToCm, kgToLb, lbToKg } from '../../lib/units';
import { toBengaliDigits } from '../../lib/format';
import { calculateBiometricsBreakdown, getDynamicTargets, getPerMealTargets } from '../../lib/personalize';
import Pill from '../Pill';
import Chip from '../Chip';
import SectionLabel from '../SectionLabel';
import ThemeToggle from '../ThemeToggle';

/** Convert Bengali digits (০-৯) to ASCII digits so users can type naturally in either script. */
function parseLocalizedNumber(raw: string): number | null {
  const bnDigits = '০১২৩৪৫৬৭৮৯';
  const normalized = raw
    .trim()
    .replace(/[০-৯]/g, (ch) => String(bnDigits.indexOf(ch)))
    .replace(/,/g, '');
  if (!normalized) return null;
  const num = Number(normalized);
  return Number.isFinite(num) ? num : null;
}

interface UnifiedDietRule {
  key: DietType;
  label: string;
  labelBn: string;
  prefKey: DietaryPreference;
}

const UNIFIED_DIET_RULES: UnifiedDietRule[] = [
  { key: 'halal', label: 'Halal', labelBn: 'হালাল', prefKey: 'Halal' },
  { key: 'vegetarian', label: 'Vegetarian', labelBn: 'নিরামিষভোজী', prefKey: 'Vegetarian' },
  { key: 'vegan', label: 'Vegan', labelBn: 'ভেগান', prefKey: 'Vegan' },
  { key: 'pescatarian', label: 'Pescatarian', labelBn: 'মাছসহ নিরামিষভোজী', prefKey: 'Pescatarian' },
];

const UNIFIED_CLINICAL_GOALS = [
  {
    id: 'diabetic',
    label: 'Diabetic Friendly',
    labelBn: 'ডায়াবেটিস নিয়ন্ত্রণ',
    isActive: (g: HealthGoals, c: MedicalCondition[]) =>
      !!g.diabetic || c.includes('diabetes_t2') || c.includes('diabetes_t1') || c.includes('prediabetes'),
    toggle: (
      setG: React.Dispatch<React.SetStateAction<HealthGoals>>,
      setC: React.Dispatch<React.SetStateAction<MedicalCondition[]>>,
    ) => {
      setG((prev) => ({ ...prev, diabetic: !prev.diabetic }));
      setC((prev) => {
        const without = prev.filter((x) => x !== 'diabetes_t2' && x !== 'prediabetes' && x !== 'none');
        if (prev.includes('diabetes_t2') || prev.includes('prediabetes')) {
          return without.length === 0 ? ['none'] : without;
        }
        return [...without, 'diabetes_t2'];
      });
    },
  },
  {
    id: 'hypertension',
    label: 'Hypertension / Low Sodium',
    labelBn: 'উচ্চ রক্তচাপ নিয়ন্ত্রণ',
    isActive: (_g: HealthGoals, c: MedicalCondition[]) => c.includes('hypertension'),
    toggle: (
      _setG: React.Dispatch<React.SetStateAction<HealthGoals>>,
      setC: React.Dispatch<React.SetStateAction<MedicalCondition[]>>,
    ) => {
      setC((prev) => {
        const without = prev.filter((x) => x !== 'hypertension' && x !== 'none');
        if (prev.includes('hypertension')) {
          return without.length === 0 ? ['none'] : without;
        }
        return [...without, 'hypertension'];
      });
    },
  },
  {
    id: 'high_cholesterol',
    label: 'Cholesterol Watch',
    labelBn: 'কোলেস্টেরল নিয়ন্ত্রণ',
    isActive: (_g: HealthGoals, c: MedicalCondition[]) => c.includes('high_cholesterol'),
    toggle: (
      _setG: React.Dispatch<React.SetStateAction<HealthGoals>>,
      setC: React.Dispatch<React.SetStateAction<MedicalCondition[]>>,
    ) => {
      setC((prev) => {
        const without = prev.filter((x) => x !== 'high_cholesterol' && x !== 'none');
        if (prev.includes('high_cholesterol')) {
          return without.length === 0 ? ['none'] : without;
        }
        return [...without, 'high_cholesterol'];
      });
    },
  },
  {
    id: 'kidney',
    label: 'Renal / Kidney Care',
    labelBn: 'কিডনি সুরক্ষা',
    isActive: (_g: HealthGoals, c: MedicalCondition[]) => c.includes('kidney'),
    toggle: (
      _setG: React.Dispatch<React.SetStateAction<HealthGoals>>,
      setC: React.Dispatch<React.SetStateAction<MedicalCondition[]>>,
    ) => {
      setC((prev) => {
        const without = prev.filter((x) => x !== 'kidney' && x !== 'none');
        if (prev.includes('kidney')) {
          return without.length === 0 ? ['none'] : without;
        }
        return [...without, 'kidney'];
      });
    },
  },
  {
    id: 'protein',
    label: 'High Protein',
    labelBn: 'উচ্চ প্রোটিন',
    isActive: (g: HealthGoals) => !!g.protein,
    toggle: (setG: React.Dispatch<React.SetStateAction<HealthGoals>>) => {
      setG((prev) => ({ ...prev, protein: !prev.protein }));
    },
  },
  {
    id: 'budget',
    label: 'Budget Conscious',
    labelBn: 'সাশ্রয়ী বাজেট',
    isActive: (g: HealthGoals) => !!g.budget,
    toggle: (setG: React.Dispatch<React.SetStateAction<HealthGoals>>) => {
      setG((prev) => ({ ...prev, budget: !prev.budget }));
    },
  },
];

const UNIFIED_ALLERGENS: Array<{ key: Allergen; label: string; labelBn: string }> = [
  { key: 'Peanuts', label: 'Peanuts', labelBn: 'চিনাবাদাম' },
  { key: 'Dairy', label: 'Dairy', labelBn: 'দুগ্ধজাত খাবার' },
  { key: 'Gluten', label: 'Gluten', labelBn: 'গ্লুটেন' },
  { key: 'Shellfish', label: 'Shellfish', labelBn: 'শেলফিশ' },
  { key: 'Soy', label: 'Soy', labelBn: 'সয়া' },
  { key: 'Eggs', label: 'Eggs', labelBn: 'ডিম' },
];

const PREFS: Array<{ key: DietaryPreference; label: string; labelBn: string }> = [
  { key: 'Halal', label: 'Halal', labelBn: 'হালাল' },
  { key: 'Vegetarian', label: 'Vegetarian', labelBn: 'নিরামিষভোজী' },
  { key: 'Vegan', label: 'Vegan', labelBn: 'ভেগান' },
  { key: 'Pescatarian', label: 'Pescatarian', labelBn: 'মাছসহ নিরামিষভোজী' },
  { key: 'Gluten-free', label: 'Gluten-free', labelBn: 'গ্লুটেনমুক্ত' },
  { key: 'Dairy-free', label: 'Dairy-free', labelBn: 'দুগ্ধজাত খাবারমুক্ত' },
  { key: 'Kosher', label: 'Kosher', labelBn: 'কোশার' },
];

const ALLERGENS = UNIFIED_ALLERGENS;

const SEX_OPTIONS: Array<{ key: Sex; label: string; labelBn: string }> = [
  { key: 'male', label: 'Male', labelBn: 'পুরুষ' },
  { key: 'female', label: 'Female', labelBn: 'নারী' },
  { key: 'other', label: 'Other', labelBn: 'অন্যান্য' },
];

const ACTIVITY_LEVELS: Array<{ key: ActivityLevel; label: string; labelBn: string; desc: string }> = [
  { key: 'sedentary', label: 'Sedentary', labelBn: 'বসে কাজ (কম পরিশ্রম)', desc: '1.2×' },
  { key: 'light', label: 'Light', labelBn: 'হালকা ব্যায়াম (১-২ দিন/সপ্তাহ)', desc: '1.375×' },
  { key: 'moderate', label: 'Moderate', labelBn: 'মাঝারি ব্যায়াম (৩-৫ দিন/সপ্তাহ)', desc: '1.55×' },
  { key: 'active', label: 'Active', labelBn: 'খুব সক্রিয় (৬-৭ দিন/সপ্তাহ)', desc: '1.725×' },
  { key: 'very_active', label: 'Very active', labelBn: 'অতিরিক্ত সক্রিয় (ভারী পরিশ্রম)', desc: '1.9×' },
];

const PRIMARY_GOALS: Array<{ key: GoalType; label: string; labelBn: string }> = [
  { key: 'maintain', label: 'Maintain weight', labelBn: 'বর্তমান ওজন বজায় রাখা' },
  { key: 'lose', label: 'Lose weight', labelBn: 'ওজন কমানো' },
  { key: 'gain', label: 'Gain weight', labelBn: 'ওজন বৃদ্ধি' },
];

const TARGET_RATES = [
  { value: 0.25, label: '0.25 kg/wk', labelBn: '০.২৫ কেজি/সপ্তাহ' },
  { value: 0.5, label: '0.5 kg/wk', labelBn: '০.৫ কেজি/সপ্তাহ (প্রস্তাবিত)' },
  { value: 0.75, label: '0.75 kg/wk', labelBn: '০.৭৫ কেজি/সপ্তাহ' },
  { value: 1.0, label: '1.0 kg/wk', labelBn: '১.০ কেজি/সপ্তাহ (সর্বোচ্চ)' },
];

const BMI_LABELS: Record<string, { en: string; bn: string; color: string }> = {
  underweight: { en: 'Underweight', bn: 'কম ওজন', color: '#D97706' },
  normal: { en: 'Healthy', bn: 'স্বাভাবিক', color: '#16A34A' },
  overweight_risk: { en: 'S. Asian Risk', bn: 'ঝুঁকিপূর্ণ ওজন', color: '#D97706' },
  overweight: { en: 'Overweight', bn: 'অতিরিক্ত ওজন', color: '#EA580C' },
  obese: { en: 'Obese', bn: 'স্থূলতা', color: '#DC2626' },
};

const toggleIn = (setState: React.Dispatch<React.SetStateAction<Record<string, boolean>>>) =>
  (k: string) => setState((s) => ({ ...s, [k]: !s[k] }));

interface ProfileScreenProps {
  profile: UserProfile;
  onProfileChange?: (p: UserProfile) => void;
  session?: AuthSession;
  onSignOut?: () => void;
}

export default function ProfileScreen({ profile, onProfileChange, session, onSignOut }: ProfileScreenProps) {
  const { theme } = useTokens();
  const isDark = theme === 'dark';
  const { language } = useLanguage();
  const isBn = language === 'bn';

  // Biometrics & demographics state
  const [sex, setSex] = useState<Sex>(profile.sex ?? 'male');
  const [age, setAge] = useState<number>(profile.age ?? 28);
  const [heightCm, setHeightCm] = useState<number>(profile.heightCm ?? 172);
  const [weightKg, setWeightKg] = useState<number>(profile.weightKg ?? 70);
  const [heightUnit, setHeightUnit] = useState<HeightUnit>(profile.heightUnit ?? 'cm');
  const [weightUnit, setWeightUnit] = useState<WeightUnit>(profile.weightUnit ?? 'kg');
  const [activityLevel, setActivityLevel] = useState<ActivityLevel>(profile.activityLevel ?? 'moderate');
  const [goal, setGoal] = useState<GoalType>(profile.goal ?? 'maintain');
  const [targetRate, setTargetRate] = useState<number>(profile.targetRateKgPerWeek ?? 0.5);
  const [dietType, setDietType] = useState<DietType | null>(profile.dietType ?? null);
  const [medicalConditions, setMedicalConditions] = useState<MedicalCondition[]>(
    profile.medicalConditions && profile.medicalConditions.length > 0 ? profile.medicalConditions : ['none'],
  );
  const [mealsPerDay, setMealsPerDay] = useState<number>(profile.mealsPerDay ?? 3);

  // Health goals & preferences
  const [goals, setGoals] = useState<HealthGoals>(profile.goals);
  const [prefs, setPrefs] = useState<Record<string, boolean>>(
    Object.fromEntries(profile.preferences.map((p) => [p, true])),
  );
  const [allergens, setAllergens] = useState<Record<string, boolean>>(
    Object.fromEntries(
      profile.allergens.map((allergen) => [
        allergen === 'Shell shellfish' ? 'Shellfish' : allergen,
        true,
      ]),
    ),
  );
  const [budget, setBudget] = useState<number | null>(profile.budget ?? null);
  const [serving, setServing] = useState(profile.serving || 1);

  const initialBreakdown = useMemo(
    () =>
      calculateBiometricsBreakdown(
        {
          age: profile.age ?? 28,
          sex: profile.sex ?? 'male',
          heightCm: profile.heightCm ?? 172,
          weightKg: profile.weightKg ?? 70,
          activityLevel: profile.activityLevel ?? 'moderate',
          goal: profile.goal ?? 'maintain',
          targetRateKgPerWeek: profile.targetRateKgPerWeek ?? 0.5,
        },
        language,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const [manualKcalOverride, setManualKcalOverride] = useState<boolean>(() => {
    if (typeof profile.dailyKcalTarget !== 'number' || profile.dailyKcalTarget <= 500) return false;
    return Math.abs(profile.dailyKcalTarget - initialBreakdown.recommendedKcal) > 25;
  });
  const [dailyKcalTarget, setDailyKcalTarget] = useState<number>(
    typeof profile.dailyKcalTarget === 'number' && profile.dailyKcalTarget > 500
      ? profile.dailyKcalTarget
      : initialBreakdown.recommendedKcal,
  );

  const [toast, setToast] = useState<string | null>(null);
  const [editingName, setEditingName] = useState(false);
  const [name, setName] = useState(profile.name);
  const [stats, setStats] = useState<UserStats | null>(null);
  const [statsLoading, setStatsLoading] = useState(true);

  const lastCommittedJsonRef = useRef<string>(JSON.stringify(profile));

  // Dynamic BMR, TDEE, BMI, hydration, and safe recommendation breakdown
  const breakdown = useMemo(() => {
    return calculateBiometricsBreakdown(
      {
        age,
        sex,
        heightCm,
        weightKg,
        activityLevel,
        goal,
        targetRateKgPerWeek: targetRate,
      },
      language,
    );
  }, [age, sex, heightCm, weightKg, activityLevel, goal, targetRate, language]);

  // Keep daily target strictly synchronized with Mifflin-St Jeor recommendation
  // unless user explicitly chooses Custom mode.
  useEffect(() => {
    if (!manualKcalOverride && breakdown.recommendedKcal > 500) {
      setDailyKcalTarget(breakdown.recommendedKcal);
    }
  }, [breakdown.recommendedKcal, manualKcalOverride]);

  // Live dynamic nutrition targets preview constructed from the current profile form state
  const liveProfileDraft: UserProfile = useMemo(
    () => ({
      name,
      age,
      sex,
      heightCm,
      weightKg,
      heightUnit,
      weightUnit,
      activityLevel,
      goal,
      targetRateKgPerWeek: targetRate,
      dietType,
      medicalConditions,
      mealsPerDay,
      goals,
      preferences: PREFS.map((p) => p.key).filter((p) => prefs[p]),
      allergens: ALLERGENS.map((a) => a.key).filter((a) => allergens[a]),
      budget,
      serving,
      dailyKcalTarget,
    }),
    [
      name, age, sex, heightCm, weightKg, heightUnit, weightUnit,
      activityLevel, goal, targetRate, dietType, medicalConditions,
      mealsPerDay, goals, prefs, allergens, budget, serving, dailyKcalTarget,
    ],
  );

  const liveDailyTargets = useMemo(() => getDynamicTargets(liveProfileDraft), [liveProfileDraft]);
  const livePerMealTargets = useMemo(() => getPerMealTargets(liveProfileDraft), [liveProfileDraft]);

  // Synchronize local states ONLY when an actual external profile change arrives
  useEffect(() => {
    const incomingJson = JSON.stringify(profile);
    if (incomingJson === lastCommittedJsonRef.current) {
      return;
    }
    lastCommittedJsonRef.current = incomingJson;
    setGoals(profile.goals);
    setBudget(profile.budget ?? null);
    setServing(profile.serving || 1);
    setName(profile.name);
    if (profile.sex) setSex(profile.sex);
    if (typeof profile.age === 'number') setAge(profile.age);
    if (typeof profile.heightCm === 'number') setHeightCm(profile.heightCm);
    if (typeof profile.weightKg === 'number') setWeightKg(profile.weightKg);
    if (profile.heightUnit) setHeightUnit(profile.heightUnit);
    if (profile.weightUnit) setWeightUnit(profile.weightUnit);
    if (profile.activityLevel) setActivityLevel(profile.activityLevel);
    if (profile.goal) setGoal(profile.goal);
    if (typeof profile.targetRateKgPerWeek === 'number') setTargetRate(profile.targetRateKgPerWeek);
    setDietType(profile.dietType ?? null);
    if (profile.medicalConditions && profile.medicalConditions.length > 0) {
      setMedicalConditions(profile.medicalConditions);
    } else {
      setMedicalConditions(['none']);
    }
    if (typeof profile.mealsPerDay === 'number') setMealsPerDay(profile.mealsPerDay);
    if (profile.preferences) {
      setPrefs(Object.fromEntries(profile.preferences.map((p) => [p, true])));
    }
    if (profile.allergens) {
      setAllergens(
        Object.fromEntries(
          profile.allergens.map((allergen) => [
            allergen === 'Shell shellfish' ? 'Shellfish' : allergen,
            true,
          ]),
        ),
      );
    }
    if (typeof profile.dailyKcalTarget === 'number' && profile.dailyKcalTarget > 500) {
      setDailyKcalTarget(profile.dailyKcalTarget);
    }
  }, [profile]);

  const fetchStats = useCallback(() => {
    setStatsLoading(true);
    getUserStats()
      .then((s) => {
        setStats({
          totalMeals: Number(s?.totalMeals ?? 0),
          totalDaysActive: Number(s?.totalDaysActive ?? 0),
          avgDailyKcal: Number(s?.avgDailyKcal ?? 0),
          streakDays: Number(s?.streakDays ?? 0),
        });
      })
      .catch(() => {
        setStats({ totalMeals: 0, totalDaysActive: 0, avgDailyKcal: 0, streakDays: 0 });
      })
      .finally(() => {
        setStatsLoading(false);
      });
  }, []);

  useEffect(() => {
    fetchStats();
    const handleMealUpdate = () => fetchStats();
    window.addEventListener('meal-history-updated', handleMealUpdate);
    return () => {
      window.removeEventListener('meal-history-updated', handleMealUpdate);
    };
  }, [fetchStats]);

  const triggerToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 2000);
  };

  const resetAll = async () => {
    const fresh = structuredClone(DEFAULT_PROFILE);
    const defaultBreakdown = calculateBiometricsBreakdown(
      { age: 28, sex: 'male', heightCm: 172, weightKg: 70, activityLevel: 'moderate', goal: 'maintain', targetRateKgPerWeek: 0.5 },
      language,
    );
    setGoals(fresh.goals);
    setBudget(fresh.budget ?? null);
    setServing(fresh.serving);
    setName(fresh.name);
    setManualKcalOverride(false);
    setDailyKcalTarget(defaultBreakdown.recommendedKcal);
    setPrefs({});
    setAllergens({});
    setSex(fresh.sex ?? 'male');
    setAge(fresh.age ?? 28);
    setHeightCm(fresh.heightCm ?? 172);
    setWeightKg(fresh.weightKg ?? 70);
    setHeightUnit(fresh.heightUnit ?? 'cm');
    setWeightUnit(fresh.weightUnit ?? 'kg');
    setActivityLevel(fresh.activityLevel ?? 'moderate');
    setGoal(fresh.goal ?? 'maintain');
    setTargetRate(fresh.targetRateKgPerWeek ?? 0.5);
    setDietType(fresh.dietType ?? null);
    setMedicalConditions(fresh.medicalConditions?.length ? fresh.medicalConditions : ['none']);
    setMealsPerDay(fresh.mealsPerDay ?? 3);
    lastCommittedJsonRef.current = JSON.stringify(fresh);
    await updateProfile(fresh);
    onProfileChange?.(fresh);
    triggerToast(isBn ? 'প্রোফাইল ডিফল্ট সেটিংসে ফিরিয়ে নেওয়া হয়েছে' : 'Profile reset to defaults');
  };

  // Persist all fields to storage/API (debounced to prevent rapid fire)
  const persistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isInitialMount = useRef(true);

  useEffect(() => {
    if (isInitialMount.current) {
      isInitialMount.current = false;
      return;
    }

    const nextJson = JSON.stringify(liveProfileDraft);
    if (nextJson === lastCommittedJsonRef.current) {
      return;
    }

    if (persistTimerRef.current) clearTimeout(persistTimerRef.current);
    persistTimerRef.current = setTimeout(() => {
      lastCommittedJsonRef.current = nextJson;
      updateProfile(liveProfileDraft).then((saved) => {
        lastCommittedJsonRef.current = JSON.stringify(saved);
        onProfileChange?.(saved);
      });
    }, 250);

    return () => {
      if (persistTimerRef.current) clearTimeout(persistTimerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveProfileDraft]);

  const commitName = () => {
    setEditingName(false);
    if (name.trim() && name !== profile.name) {
      triggerToast(isBn ? `স্বাগতম, ${name}` : `Welcome, ${name}`);
    }
  };

  const handleSignOut = () => {
    logout();
    onSignOut?.();
  };

  const { feet: heightFeet, inches: heightInches } = cmToFtIn(heightCm);
  const displayWeightVal = weightUnit === 'kg' ? Math.round(weightKg * 10) / 10 : Math.round(kgToLb(weightKg) * 10) / 10;
  const bmiInfo = BMI_LABELS[breakdown.bmiCategory] ?? BMI_LABELS.normal;

  return (
    <LocalizedContent>
      <div className="profile-screen" style={{ padding: '20px var(--screen-gutter, 24px) 24px' }}>
        {session && (
          <motion.div
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.3 }}
            className="glass-soft profile-signed-in"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '5px 10px',
              borderRadius: 999,
              marginBottom: 10,
              fontFamily: 'Inter',
              fontSize: 11,
              fontWeight: 600,
              color: T.inkSoft,
            }}
          >
            <span
              aria-hidden="true"
              style={{
                width: 6,
                height: 6,
                borderRadius: '50%',
                background: T.accentGood,
              }}
            />
            {isBn ? `সাইন ইন করেছেন: ${session.email}` : `Signed in as ${session.email}`}
          </motion.div>
        )}

        <motion.div
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35 }}
          className="profile-heading-row"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
          }}
        >
          <h2
            style={{
              fontFamily: 'var(--font-serif)',
              fontSize: 24,
              fontWeight: 600,
              color: isDark ? '#FAF4EC' : '#FFF7EE',
              letterSpacing: '-0.015em',
            }}
          >
            {isBn ? 'আপনার স্বাস্থ্য প্রোফাইল' : 'Your health profile'}
          </h2>
          <div className="profile-heading-actions" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <ThemeToggle />
            <motion.button
              type="button"
              onClick={resetAll}
              whileHover={{ y: -1, scale: 1.04 }}
              whileTap={{ scale: 0.96 }}
              transition={{ type: 'spring', stiffness: 380, damping: 22 }}
              aria-label={isBn ? 'প্রোফাইলের ডিফল্ট সেটিংস ফিরিয়ে আনুন' : 'Reset profile to defaults'}
              className="champagne-pill"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '6px 12px',
                borderRadius: 999,
                background: isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(255, 250, 244, 0.75)',
                border: isDark ? '1px solid rgba(255, 255, 255, 0.16)' : '1px solid rgba(255, 255, 255, 0.85)',
                boxShadow: 'inset 0 1px 1px rgba(255, 255, 255, 0.8)',
                fontFamily: 'Inter',
                fontSize: 11,
                fontWeight: 700,
                color: isDark ? '#FAF4EC' : '#3D271D',
                cursor: 'pointer',
                minHeight: 28,
              }}
            >
              <RotateCcw size={12} strokeWidth={2.5} /> {isBn ? 'রিসেট' : 'Reset'}
            </motion.button>
            {onSignOut && (
              <motion.button
                type="button"
                onClick={handleSignOut}
                whileHover={{ y: -1, scale: 1.04 }}
                whileTap={{ scale: 0.96 }}
                transition={{ type: 'spring', stiffness: 380, damping: 22 }}
                aria-label={isBn ? 'নিউট্রিভিশন থেকে সাইন আউট করুন' : 'Sign out of NutriVision'}
                className="champagne-pill"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  padding: '6px 12px',
                  borderRadius: 999,
                  background: 'rgba(254, 226, 226, 0.75)',
                  border: '1px solid rgba(239, 68, 68, 0.35)',
                  color: '#991B1B',
                  fontFamily: 'Inter',
                  fontSize: 11,
                  fontWeight: 700,
                  cursor: 'pointer',
                  minHeight: 28,
                  boxShadow: 'inset 0 1px 1px rgba(255, 255, 255, 0.8)',
                }}
              >
                <LogOut size={12} strokeWidth={2.5} /> {isBn ? 'সাইন আউট' : 'Sign out'}
              </motion.button>
            )}
          </div>
        </motion.div>

        <p
          style={{
            fontFamily: 'Inter',
            fontSize: 13.5,
            color: isDark ? '#E8D6C8' : 'rgba(255, 242, 229, 0.92)',
            margin: '6px 0 16px',
            lineHeight: 1.45,
            fontWeight: 500,
          }}
        >
          {isBn
            ? `হ্যালো ${name || 'বন্ধু'} — প্রতিটি ক্যালরি, ম্যাক্রো, বাজার ও সতর্কতা সরাসরি আপনার এই তথ্য থেকে হিসাব হয়।`
            : `Hi ${name || 'there'} — every calorie, macro, alert, and grocery plan is dynamically calculated from your profile.`}
        </p>

        {/* Profile Header Card */}
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, delay: 0.05 }}
          className="champagne-panel"
          style={{
            borderRadius: 22,
            padding: '16px 18px',
            marginBottom: 22,
            background: isDark ? 'rgba(42, 32, 27, 0.92)' : 'rgba(255, 248, 240, 0.72)',
            border: isDark ? '1px solid rgba(255, 255, 255, 0.14)' : '1.5px solid rgba(255, 255, 255, 0.85)',
            boxShadow: isDark
              ? '0 8px 32px rgba(0,0,0,0.4)'
              : 'inset 0 1.5px 2px rgba(255, 255, 255, 0.85), 0 16px 40px -10px rgba(61, 39, 29, 0.16)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            {session?.avatarUrl ? (
              <img
                src={session.avatarUrl}
                alt={name || session.name || 'User'}
                referrerPolicy="no-referrer"
                style={{
                  width: 40,
                  height: 40,
                  borderRadius: '50%',
                  objectFit: 'cover',
                  border: `2px solid ${T.primary}`,
                  flexShrink: 0,
                }}
              />
            ) : (
              <motion.button
                type="button"
                onClick={() => setEditingName((v) => !v)}
                whileHover={{ scale: 1.05 }}
                whileTap={{ scale: 0.92 }}
                transition={{ type: 'spring', stiffness: 380, damping: 22 }}
                aria-label={isBn ? 'প্রোফাইলের নাম সম্পাদনা করুন' : 'Edit profile name'}
                style={{
                  width: 40,
                  height: 40,
                  borderRadius: '50%',
                  background: T.primary,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  boxShadow:
                    '0 6px 14px -4px rgba(46, 37, 34, 0.45), inset 0 1.5px 0 rgba(255,255,255,0.35)',
                  fontFamily: 'Inter',
                  fontWeight: 700,
                  fontSize: 14,
                  color: '#FFFFFF',
                  cursor: 'pointer',
                  border: 'none',
                  flexShrink: 0,
                  padding: 0,
                }}
              >
                {(name || session?.name || session?.email || 'U')
                  .split(' ')
                  .map((p) => p[0])
                  .join('')
                  .slice(0, 2)
                  .toUpperCase()}
              </motion.button>
            )}

            <div style={{ flex: 1, minWidth: 0 }}>
              <AnimatePresence mode="wait" initial={false}>
                {editingName ? (
                  <motion.input
                    key="edit"
                    initial={{ opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -4 }}
                    transition={{ duration: 0.2 }}
                    autoFocus
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    onBlur={commitName}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') commitName();
                      if (e.key === 'Escape') {
                        setName(profile.name);
                        setEditingName(false);
                      }
                    }}
                    aria-label={isBn ? 'প্রোফাইলের নাম' : 'Profile name'}
                    style={{
                      width: '100%',
                      fontFamily: 'Inter',
                      fontSize: 14,
                      fontWeight: 600,
                      color: T.ink,
                      background: T.cardBg,
                      border: `1px solid ${T.primary}`,
                      borderRadius: 8,
                      padding: '4px 8px',
                      outline: 'none',
                    }}
                  />
                ) : (
                  <motion.button
                    key="text"
                    type="button"
                    onClick={() => setEditingName(true)}
                    initial={{ opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -4 }}
                    transition={{ duration: 0.2 }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      fontFamily: 'Inter',
                      fontWeight: 600,
                      fontSize: 14,
                      color: T.ink,
                      background: 'none',
                      border: 'none',
                      padding: 0,
                      cursor: 'pointer',
                    }}
                  >
                    <span>{name || session?.name || 'User'}</span>
                    <Edit3 size={11} color={T.inkSoft} style={{ opacity: 0.6 }} aria-hidden="true" />
                  </motion.button>
                )}
              </AnimatePresence>
              <div
                style={{
                  fontFamily: 'Inter',
                  fontSize: 12,
                  color: T.inkSoft,
                  marginTop: 2,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  flexWrap: 'wrap',
                }}
              >
                {session?.email ? (
                  <span style={{ fontWeight: 500, color: T.ink }}>{session.email}</span>
                ) : null}
                <span>·</span>
                <span>
                  {isBn
                    ? `টানা ${toBengaliDigits(stats?.streakDays ?? 0)} দিনের ধারা`
                    : `${stats?.streakDays ?? 0}-day streak`}
                </span>
              </div>
            </div>
          </div>
        </motion.div>

        {/* User Stats Card */}
        <SectionLabel>{isBn ? 'আপনার পরিসংখ্যান' : 'Your Stats'}</SectionLabel>
        {statsLoading ? (
          <div
            className="glass-card skeleton"
            style={{ borderRadius: 18, height: 72, marginBottom: 22 }}
          />
        ) : (
          <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4, delay: 0.08 }}
            className="champagne-panel profile-stats-grid"
            style={{
              borderRadius: 22,
              padding: '16px 18px',
              marginBottom: 22,
              display: 'flex',
              gap: 12,
              background: isDark ? 'rgba(42, 32, 27, 0.92)' : 'rgba(255, 250, 244, 0.90)',
              backdropFilter: 'blur(20px)',
              WebkitBackdropFilter: 'blur(20px)',
              border: isDark ? '1px solid rgba(255, 255, 255, 0.14)' : '1.5px solid rgba(255, 255, 255, 0.92)',
              boxShadow: isDark
                ? '0 8px 32px rgba(0,0,0,0.4)'
                : 'inset 0 1.5px 2px rgba(255, 255, 255, 0.92), 0 16px 40px -10px rgba(61, 39, 29, 0.16)',
            }}
          >
            <div style={{ flex: 1, textAlign: 'center', minWidth: 0 }}>
              <div className="tnum" style={{ fontFamily: 'var(--font-serif)', fontSize: 20, fontWeight: 700, color: isDark ? '#FAF4EC' : '#24130A' }}>
                {isBn ? toBengaliDigits(stats?.totalMeals ?? 0) : (stats?.totalMeals ?? 0)}
              </div>
              <div style={{ fontFamily: 'Inter', fontSize: 10.5, fontWeight: 600, color: isDark ? '#D8C4B6' : '#5C3A27', marginTop: 2 }}>
                {isBn ? 'নথিভুক্ত খাবার' : 'meals logged'}
              </div>
            </div>
            <div className="profile-stats-divider" style={{ width: 1, background: isDark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(92, 60, 46, 0.18)', alignSelf: 'stretch' }} />
            <div style={{ flex: 1, textAlign: 'center', minWidth: 0 }}>
              <div className="tnum" style={{ fontFamily: 'var(--font-serif)', fontSize: 20, fontWeight: 700, color: isDark ? '#FAF4EC' : '#24130A' }}>
                {isBn ? toBengaliDigits(stats?.totalDaysActive ?? 0) : (stats?.totalDaysActive ?? 0)}
              </div>
              <div style={{ fontFamily: 'Inter', fontSize: 10.5, fontWeight: 600, color: isDark ? '#D8C4B6' : '#5C3A27', marginTop: 2 }}>
                {isBn ? 'সক্রিয় দিন' : 'days active'}
              </div>
            </div>
            <div className="profile-stats-divider" style={{ width: 1, background: isDark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(92, 60, 46, 0.18)', alignSelf: 'stretch' }} />
            <div style={{ flex: 1, textAlign: 'center', minWidth: 0 }}>
              <div className="tnum" style={{ fontFamily: 'var(--font-serif)', fontSize: 20, fontWeight: 700, color: isDark ? '#E8C49A' : '#A85C16' }}>
                {isBn ? toBengaliDigits(stats?.streakDays ?? 0) : (stats?.streakDays ?? 0)}
              </div>
              <div style={{ fontFamily: 'Inter', fontSize: 10.5, fontWeight: 600, color: isDark ? '#D8C4B6' : '#5C3A27', marginTop: 2 }}>
                {isBn ? 'টানা ধারা (দিন)' : 'streak days'}
              </div>
            </div>
            <div className="profile-stats-divider" style={{ width: 1, background: isDark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(92, 60, 46, 0.18)', alignSelf: 'stretch' }} />
            <div style={{ flex: 1, textAlign: 'center', minWidth: 0 }}>
              <div className="tnum" style={{ fontFamily: 'var(--font-serif)', fontSize: 20, fontWeight: 700, color: isDark ? '#D0AE92' : '#24130A' }}>
                {isBn ? toBengaliDigits(stats?.avgDailyKcal ?? 0) : (stats?.avgDailyKcal ?? 0)}
              </div>
              <div style={{ fontFamily: 'Inter', fontSize: 10.5, fontWeight: 600, color: isDark ? '#D8C4B6' : '#5C3A27', marginTop: 2 }}>
                {isBn ? 'গড় ক্যালরি/দিন' : 'avg kcal/day'}
              </div>
            </div>
          </motion.div>
        )}

        {/* ── 1. Biological Sex ─────────────────────────────────── */}
        <SectionLabel>{isBn ? 'জৈবিক লিঙ্গ' : 'Biological Sex'}</SectionLabel>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 16 }}>
          {SEX_OPTIONS.map((opt) => (
            <Pill
              key={opt.key}
              active={sex === opt.key}
              onClick={() => setSex(opt.key)}
              ariaLabel={`Select ${opt.label}`}
            >
              {isBn ? opt.labelBn : opt.label}
            </Pill>
          ))}
        </div>

        {/* ── 2. Age (Direct User Choice Input) ─────────────────── */}
        <SectionLabel>{isBn ? 'বয়স' : 'Age'}</SectionLabel>
        <NumericInputCard
          id="profile-age-input"
          value={age}
          min={1}
          max={110}
          integerOnly
          unit={isBn ? 'বছর' : 'years'}
          placeholder="28"
          ariaLabel={isBn ? 'বয়স (বছর)' : 'Age in years'}
          onCommit={(val) => setAge(Math.round(val))}
          hint={
            isBn
              ? 'সরাসরি আপনার বয়স লিখুন — বিএমআর এবং শিশু পুষ্টি সুরক্ষায় ব্যবহৃত হয়'
              : 'Type your exact age — drives Mifflin-St Jeor BMR and age-specific clinical rules'
          }
        />

        {/* ── 3. Height (cm or ft/in Direct User Choice Input) ──── */}
        <div style={{ marginTop: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
            <SectionLabel>{isBn ? 'উচ্চতা' : 'Height'}</SectionLabel>
            <div style={{ display: 'inline-flex', gap: 4 }}>
              <UnitToggleButton active={heightUnit === 'cm'} isDark={isDark} onClick={() => setHeightUnit('cm')}>
                {isBn ? 'সেমি' : 'cm'}
              </UnitToggleButton>
              <UnitToggleButton active={heightUnit === 'ft_in'} isDark={isDark} onClick={() => setHeightUnit('ft_in')}>
                {isBn ? 'ফুট · ইঞ্চি' : 'ft · in'}
              </UnitToggleButton>
            </div>
          </div>

          {heightUnit === 'cm' ? (
            <NumericInputCard
              id="profile-height-cm-input"
              value={Math.round(heightCm * 10) / 10}
              min={50}
              max={250}
              unit={isBn ? 'সেমি' : 'cm'}
              placeholder="172"
              ariaLabel={isBn ? 'উচ্চতা (সেমি)' : 'Height in centimeters'}
              onCommit={(val) => setHeightCm(Math.round(val * 10) / 10)}
              hint={
                isBn
                  ? `সমান্তরাল মান: ${toBengaliDigits(heightFeet)} ফুট ${toBengaliDigits(heightInches)} ইঞ্চি`
                  : `Equivalent: ${heightFeet} ft ${heightInches} in — used for BMR & BMI`
              }
            />
          ) : (
            <DualHeightInputCard
              feet={heightFeet}
              inches={heightInches}
              heightCm={heightCm}
              isBn={isBn}
              isDark={isDark}
              onChangeCm={(cm) => setHeightCm(Math.min(250, Math.max(50, cm)))}
            />
          )}
        </div>

        {/* ── 4. Weight (kg or lb Direct User Choice Input) ─────── */}
        <div style={{ marginTop: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
            <SectionLabel>{isBn ? 'ওজন' : 'Weight'}</SectionLabel>
            <div style={{ display: 'inline-flex', gap: 4 }}>
              <UnitToggleButton active={weightUnit === 'kg'} isDark={isDark} onClick={() => setWeightUnit('kg')}>
                {isBn ? 'কেজি' : 'kg'}
              </UnitToggleButton>
              <UnitToggleButton active={weightUnit === 'lb'} isDark={isDark} onClick={() => setWeightUnit('lb')}>
                {isBn ? 'পাউন্ড' : 'lb'}
              </UnitToggleButton>
            </div>
          </div>
          <NumericInputCard
            id="profile-weight-input"
            value={displayWeightVal}
            min={weightUnit === 'kg' ? 10 : 22}
            max={weightUnit === 'kg' ? 300 : 660}
            unit={weightUnit === 'kg' ? (isBn ? 'কেজি' : 'kg') : (isBn ? 'পাউন্ড' : 'lb')}
            placeholder={weightUnit === 'kg' ? '70' : '154'}
            ariaLabel={isBn ? 'ওজন' : 'Weight'}
            onCommit={(val) => {
              const nextKg = weightUnit === 'kg' ? val : lbToKg(val);
              setWeightKg(Math.round(Math.min(300, Math.max(10, nextKg)) * 10) / 10);
            }}
            hint={
              isBn
                ? `স্বাভাবিক ওজন: ${toBengaliDigits(weightKg.toFixed(1))} কেজি — ক্যালরি, প্রোটিন ও পানির লক্ষ্য নির্ধারণ করে`
                : `Normalized: ${weightKg.toFixed(1)} kg — powers calorie burn, renal limits & hydration`
            }
          />
        </div>

        {/* ── 5. Activity Level ─────────────────────────────────── */}
        <div style={{ marginTop: 16 }}>
          <SectionLabel>{isBn ? 'দৈনিক শারীরিক সক্রিয়তা' : 'Activity Level'}</SectionLabel>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 16 }}>
            {ACTIVITY_LEVELS.map((act) => (
              <Pill
                key={act.key}
                active={activityLevel === act.key}
                onClick={() => setActivityLevel(act.key)}
                ariaLabel={`Select ${act.label} activity level`}
              >
                {isBn ? act.labelBn : `${act.label} (${act.desc})`}
              </Pill>
            ))}
          </div>
        </div>

        {/* ── 6. Primary Goal ───────────────────────────────────── */}
        <div style={{ marginTop: 16 }}>
          <SectionLabel>{isBn ? 'প্রধান স্বাস্থ্য লক্ষ্য' : 'Primary Goal'}</SectionLabel>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
            {PRIMARY_GOALS.map((g) => (
              <Pill
                key={g.key}
                active={goal === g.key}
                onClick={() => setGoal(g.key)}
                ariaLabel={`Select ${g.label}`}
              >
                {isBn ? g.labelBn : g.label}
              </Pill>
            ))}
          </div>

          {goal !== 'maintain' && (
            <div style={{ marginBottom: 16 }}>
              <div style={{ fontFamily: 'Inter', fontSize: 11, fontWeight: 600, color: isDark ? '#D8C4B6' : '#FFF0E2', marginBottom: 6 }}>
                {isBn ? 'সাপ্তাহিক পরিবর্তনের হার (কেজি/সপ্তাহ)' : 'Target pace (kg/week)'}
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {TARGET_RATES.map((rate) => (
                  <button
                    key={rate.value}
                    type="button"
                    onClick={() => setTargetRate(rate.value)}
                    style={{
                      fontSize: 11,
                      fontFamily: 'Inter',
                      fontWeight: 700,
                      padding: '5px 10px',
                      borderRadius: 8,
                      border: targetRate === rate.value
                        ? (isDark ? '1px solid rgba(255, 255, 255, 0.45)' : '1px solid rgba(255, 255, 255, 0.65)')
                        : (isDark ? '1px solid rgba(255, 255, 255, 0.12)' : '1px solid rgba(255, 255, 255, 0.35)'),
                      background: targetRate === rate.value
                        ? (isDark ? '#FAF4EC' : '#24130A')
                        : (isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(255, 245, 235, 0.22)'),
                      color: targetRate === rate.value
                        ? (isDark ? '#1F1008' : '#FFFFFF')
                        : (isDark ? '#D8C4B6' : '#FFF0E2'),
                      cursor: 'pointer',
                    }}
                  >
                    {isBn ? rate.labelBn : rate.label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* ── 7. Live Metabolic & Nutrition Targets Dashboard Card ── */}
        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, delay: 0.14 }}
          className="champagne-panel"
          style={{
            borderRadius: 20,
            padding: '16px',
            marginTop: 18,
            marginBottom: 24,
            background: isDark
              ? 'linear-gradient(145deg, rgba(46, 26, 17, 0.88) 0%, rgba(28, 15, 9, 0.94) 100%)'
              : 'linear-gradient(145deg, rgba(255, 250, 244, 0.96) 0%, rgba(246, 235, 222, 0.94) 100%)',
            border: isDark ? '1px solid rgba(255, 255, 255, 0.12)' : '1.5px solid rgba(255, 255, 255, 0.85)',
            boxShadow: isDark
              ? '0 6px 20px rgba(0, 0, 0, 0.4)'
              : 'inset 0 1.5px 2px rgba(255, 255, 255, 0.85), 0 8px 24px -8px rgba(61, 39, 29, 0.15)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12, gap: 8 }}>
            <span style={{ fontFamily: 'var(--font-serif)', fontSize: 14, fontWeight: 700, color: isDark ? '#FAF4EC' : '#24130A', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <Sparkles size={13} color="#C87428" />
              {isBn ? 'লাইভ পুষ্টি ও বিপাকীয় হিসাব' : 'Live Profile-Computed Targets'}
            </span>
            <span
              style={{
                fontFamily: 'Inter',
                fontSize: 10.5,
                fontWeight: 700,
                padding: '3px 8px',
                borderRadius: 999,
                background: `${bmiInfo.color}1F`,
                color: bmiInfo.color,
                border: `1px solid ${bmiInfo.color}44`,
              }}
            >
              BMI {isBn ? toBengaliDigits(breakdown.bmi) : breakdown.bmi} · {isBn ? bmiInfo.bn : bmiInfo.en}
            </span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 8, marginBottom: 12 }}>
            {[
              { label: isBn ? 'বিএমআর' : 'BMR', val: `${isBn ? toBengaliDigits(breakdown.bmr) : breakdown.bmr}`, sub: 'kcal', color: isDark ? '#FAF4EC' : '#24130A' },
              { label: isBn ? 'টিডিইই' : 'TDEE', val: `${isBn ? toBengaliDigits(breakdown.tdee) : breakdown.tdee}`, sub: 'kcal', color: '#C87428' },
              { label: isBn ? 'দৈনিক লক্ষ্য' : 'Target', val: `${isBn ? toBengaliDigits(liveDailyTargets.kcal) : liveDailyTargets.kcal}`, sub: 'kcal', color: isDark ? '#4ADE80' : '#1C6635' },
              { label: isBn ? 'পানি' : 'Water', val: `${isBn ? toBengaliDigits((breakdown.hydrationMl / 1000).toFixed(1)) : (breakdown.hydrationMl / 1000).toFixed(1)}L`, sub: `${breakdown.hydrationMl}mL`, color: isDark ? '#60A5FA' : '#1D4ED8' },
            ].map((tile) => (
              <div
                key={tile.label}
                style={{
                  textAlign: 'center',
                  padding: '9px 4px',
                  borderRadius: 12,
                  background: isDark ? 'rgba(255, 255, 255, 0.06)' : 'rgba(255, 255, 255, 0.78)',
                  border: isDark ? '1px solid rgba(255, 255, 255, 0.1)' : '1px solid rgba(210, 185, 160, 0.35)',
                }}
              >
                <div className="tnum" style={{ fontFamily: 'var(--font-serif)', fontSize: 16, fontWeight: 700, color: tile.color }}>
                  {tile.val}
                </div>
                <div style={{ fontFamily: 'Inter', fontSize: 9.5, fontWeight: 700, color: isDark ? '#D8C4B6' : '#5C3A27', marginTop: 1 }}>
                  {tile.label}
                </div>
              </div>
            ))}
          </div>

          {/* Live Daily & Per-Meal Macro Breakdown */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
              gap: 6,
              padding: '10px',
              borderRadius: 12,
              background: isDark ? 'rgba(255, 255, 255, 0.04)' : 'rgba(61, 39, 29, 0.04)',
              marginBottom: 10,
              fontFamily: 'Inter',
              fontSize: 11,
            }}
          >
            <div style={{ color: isDark ? '#FAF4EC' : '#24130A' }}>
              <span style={{ color: isDark ? '#D8C4B6' : '#6E4A35', fontWeight: 600 }}>{isBn ? 'প্রোটিন: ' : 'Protein: '}</span>
              <strong className="tnum">{isBn ? toBengaliDigits(liveDailyTargets.protein) : liveDailyTargets.protein}g</strong>
            </div>
            <div style={{ color: isDark ? '#FAF4EC' : '#24130A' }}>
              <span style={{ color: isDark ? '#D8C4B6' : '#6E4A35', fontWeight: 600 }}>{isBn ? 'কার্বস: ' : 'Carbs: '}</span>
              <strong className="tnum">{isBn ? toBengaliDigits(liveDailyTargets.carbs) : liveDailyTargets.carbs}g</strong>
            </div>
            <div style={{ color: isDark ? '#FAF4EC' : '#24130A' }}>
              <span style={{ color: isDark ? '#D8C4B6' : '#6E4A35', fontWeight: 600 }}>{isBn ? 'ফ্যাট: ' : 'Fat: '}</span>
              <strong className="tnum">{isBn ? toBengaliDigits(liveDailyTargets.fat) : liveDailyTargets.fat}g</strong>
            </div>
            <div style={{ color: isDark ? '#FAF4EC' : '#24130A' }}>
              <span style={{ color: isDark ? '#D8C4B6' : '#6E4A35', fontWeight: 600 }}>{isBn ? 'আঁশ: ' : 'Fiber: '}</span>
              <strong className="tnum">{isBn ? toBengaliDigits(liveDailyTargets.fiber) : liveDailyTargets.fiber}g</strong>
            </div>
            <div style={{ color: isDark ? '#FAF4EC' : '#24130A' }}>
              <span style={{ color: isDark ? '#D8C4B6' : '#6E4A35', fontWeight: 600 }}>{isBn ? 'সোডিয়াম: ' : 'Sodium: '}</span>
              <strong className="tnum">≤{isBn ? toBengaliDigits(liveDailyTargets.sodium) : liveDailyTargets.sodium}mg</strong>
            </div>
            <div style={{ color: isDark ? '#FAF4EC' : '#24130A' }}>
              <span style={{ color: isDark ? '#D8C4B6' : '#6E4A35', fontWeight: 600 }}>{isBn ? 'চিনি: ' : 'Sugar: '}</span>
              <strong className="tnum">≤{isBn ? toBengaliDigits(liveDailyTargets.sugar) : liveDailyTargets.sugar}g</strong>
            </div>
          </div>

          <div style={{ fontFamily: 'Inter', fontSize: 11, color: isDark ? 'rgba(250, 244, 236, 0.85)' : '#42281A', lineHeight: 1.45, display: 'flex', alignItems: 'center', gap: 6 }}>
            <Droplets size={12} color={isDark ? '#60A5FA' : '#2563EB'} style={{ flexShrink: 0 }} />
            <span>
              {breakdown.explanation}{' '}
              {isBn
                ? `প্রতি বেলা (${toBengaliDigits(mealsPerDay)} বেলা): ~${toBengaliDigits(livePerMealTargets.kcal)} কিলোক্যালরি।`
                : `Per meal (${mealsPerDay}/day): ~${livePerMealTargets.kcal} kcal.`}
            </span>
          </div>
        </motion.div>

        {/* ── 8. Consolidated Dietary Rules, Clinical Goals & Allergens ── */}
        <div style={{ marginTop: 22, marginBottom: 20 }}>
          <SectionLabel>{isBn ? 'খাদ্যাভ্যাস, ক্লিনিক্যাল লক্ষ্য ও অ্যালার্জি' : 'Dietary, Clinical Goals & Allergens'}</SectionLabel>

          {/* Subgroup A: Dietary Rules */}
          <div style={{ marginBottom: 14 }}>
            <div style={{ fontFamily: 'Inter', fontSize: 12, fontWeight: 600, color: isDark ? '#D8C4B6' : '#FFF0E2', marginBottom: 8 }}>
              {isBn ? 'খাদ্যাভ্যাসের বিধি (Dietary Rules)' : 'Dietary Rules'}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {UNIFIED_DIET_RULES.map((rule) => (
                <Pill
                  key={rule.key}
                  active={dietType === rule.key}
                  onClick={() => {
                    if (dietType === rule.key) {
                      setDietType(null);
                    } else {
                      setDietType(rule.key);
                      setPrefs((prev) => ({ ...prev, [rule.prefKey]: true }));
                    }
                  }}
                  ariaLabel={`Select ${rule.label} diet`}
                >
                  {isBn ? rule.labelBn : rule.label}
                </Pill>
              ))}
            </div>
          </div>

          {/* Subgroup B: Clinical / Health Goals */}
          <div style={{ marginBottom: 14 }}>
            <div style={{ fontFamily: 'Inter', fontSize: 12, fontWeight: 600, color: isDark ? '#D8C4B6' : '#FFF0E2', marginBottom: 8 }}>
              {isBn ? 'ক্লিনিক্যাল ও স্বাস্থ্য লক্ষ্য (Clinical & Health Goals)' : 'Clinical & Health Goals'}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {UNIFIED_CLINICAL_GOALS.map((g) => {
                const active = g.isActive(goals, medicalConditions);
                return (
                  <Chip
                    key={g.id}
                    label={isBn ? g.labelBn : g.label}
                    active={active}
                    onClick={() => g.toggle(setGoals, setMedicalConditions)}
                  />
                );
              })}
            </div>
          </div>

          {/* Subgroup C: Allergens to Avoid */}
          <div style={{ marginBottom: 10 }}>
            <div style={{ fontFamily: 'Inter', fontSize: 12, fontWeight: 600, color: isDark ? '#D8C4B6' : '#FFF0E2', marginBottom: 8 }}>
              {isBn ? 'যেসব অ্যালার্জি এড়াবেন (Allergens to Avoid)' : 'Allergens to Avoid'}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {UNIFIED_ALLERGENS.map((a) => (
                <Chip
                  key={a.key}
                  label={isBn ? a.labelBn : a.label}
                  active={!!allergens[a.key]}
                  onClick={() => toggleIn(setAllergens)(a.key)}
                />
              ))}
            </div>
          </div>
        </div>

        {/* ── 9. Meals per day (Direct Input + Quick Choices) ───── */}
        <SectionLabel>{isBn ? 'দৈনিক খাবারের সংখ্যা' : 'Meals per day'}</SectionLabel>
        <NumericInputCard
          id="profile-meals-input"
          value={mealsPerDay}
          min={1}
          max={8}
          integerOnly
          unit={isBn ? 'বেলা/দিন' : 'meals/day'}
          placeholder="3"
          ariaLabel={isBn ? 'দৈনিক খাবারের সংখ্যা' : 'Meals per day'}
          presets={[2, 3, 4, 5]}
          onCommit={(val) => setMealsPerDay(Math.round(val))}
          hint={
            isBn
              ? `দৈনিক ক্যালরি ও সোডিয়াম সীমা প্রতি বেলার (~${toBengaliDigits(livePerMealTargets.kcal)} কিলোক্যালরি) হিসেবে ভাগ করে`
              : `Divides daily calories & sodium into per-meal guardrails (~${livePerMealTargets.kcal} kcal/meal)`
          }
        />

        {/* ── 10. Daily kcal target (Auto vs Custom Choice) ─────── */}
        <div style={{ marginTop: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
            <SectionLabel>{isBn ? 'দৈনিক ক্যালরি লক্ষ্য' : 'Daily kcal target'}</SectionLabel>
            <div style={{ display: 'inline-flex', gap: 4 }}>
              <UnitToggleButton
                active={!manualKcalOverride}
                isDark={isDark}
                onClick={() => {
                  setManualKcalOverride(false);
                  setDailyKcalTarget(breakdown.recommendedKcal);
                  triggerToast(
                    isBn
                      ? `স্বয়ংক্রিয় লক্ষ্য সক্রিয়: ${toBengaliDigits(breakdown.recommendedKcal)} কিলোক্যালরি`
                      : `Auto target synced: ${breakdown.recommendedKcal} kcal`,
                  );
                }}
              >
                <Zap size={10} style={{ display: 'inline', marginRight: 3 }} />
                {isBn ? 'স্বয়ংক্রিয়' : 'Auto'}
              </UnitToggleButton>
              <UnitToggleButton
                active={manualKcalOverride}
                isDark={isDark}
                onClick={() => setManualKcalOverride(true)}
              >
                {isBn ? 'নিজের পছন্দ' : 'Custom'}
              </UnitToggleButton>
            </div>
          </div>

          <NumericInputCard
            id="profile-kcal-input"
            value={Math.round(dailyKcalTarget)}
            min={800}
            max={6000}
            integerOnly
            unit={isBn ? 'কিলোক্যালরি' : 'kcal/day'}
            placeholder={String(breakdown.recommendedKcal)}
            ariaLabel={isBn ? 'দৈনিক ক্যালরি লক্ষ্য' : 'Daily calorie target'}
            onCommit={(val) => {
              const rounded = Math.round(val);
              setManualKcalOverride(Math.abs(rounded - breakdown.recommendedKcal) > 5);
              setDailyKcalTarget(rounded);
            }}
            hint={
              manualKcalOverride
                ? (isBn
                    ? `কাস্টম লক্ষ্য সক্রিয় (প্রস্তাবিত: ${toBengaliDigits(breakdown.recommendedKcal)} কিলোক্যালরি)`
                    : `Custom override active (profile-calculated recommendation: ${breakdown.recommendedKcal} kcal)`)
                : (isBn
                    ? 'আপনার বয়স, উচ্চতা, ওজন ও সক্রিয়তা থেকে স্বয়ংক্রিয়ভাবে আপডেট হয়'
                    : 'Auto-synced with your biometrics — type any number to set a custom target')
            }
          />
        </div>

        {/* ── 11. Daily grocery budget (Direct Input + Presets) ─── */}
        <div style={{ marginTop: 16 }}>
          <SectionLabel>{isBn ? 'দৈনিক বাজারের বাজেট' : 'Daily grocery budget'}</SectionLabel>
          <NumericInputCard
            id="profile-budget-input"
            value={budget ?? ''}
            min={50}
            max={20000}
            integerOnly
            prefix="৳"
            unit={isBn ? 'টাকা/দিন' : 'BDT/day'}
            placeholder="500"
            ariaLabel={isBn ? 'দৈনিক বাজারের বাজেট (টাকা)' : 'Daily grocery budget in BDT'}
            presets={[300, 500, 800, 1200]}
            onCommit={(val) => setBudget(Math.round(val))}
            hint={
              budget != null && budget > 0
                ? (isBn
                    ? `সাপ্তাহিক বাজারের বাজেট সীমা: ৳${toBengaliDigits(budget * 7)} (৳${toBengaliDigits(budget)} × ৭ দিন)`
                    : `Weekly grocery budget cap: ৳${budget * 7} (৳${budget}/day × 7 days)`)
                : (isBn
                    ? 'আপনার দৈনিক খাদ্য বাজেট লিখুন — স্মার্ট বাজার পরিকল্পনা এতে সমন্বয় হবে'
                    : 'Enter your daily food budget — Smart Grocery Planning automatically optimizes within this cap')
            }
          />
        </div>

        {/* ── 12. Household / Plate Servings (Direct Input + Presets) ── */}
        <div style={{ marginTop: 16 }}>
          <SectionLabel>{isBn ? 'পরিবারের সদস্য / পরিবেশন সংখ্যা' : 'Household / plate servings'}</SectionLabel>
          <NumericInputCard
            id="profile-serving-input"
            value={serving}
            min={1}
            max={15}
            integerOnly
            unit={isBn ? 'জন' : 'people'}
            placeholder="1"
            ariaLabel={isBn ? 'পরিবেশন সংখ্যা' : 'Number of servings or household members'}
            presets={[1, 2, 3, 4, 6]}
            onCommit={(val) => setServing(Math.round(val))}
            hint={
              isBn
                ? 'স্মার্ট বাজার তালিকা ও খাবারের পরিমাণ পরিবারের সদস্য অনুযায়ী স্কেল করে'
                : 'Scales your Smart Grocery quantities and per-person budget across the app'
            }
          />
        </div>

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
                background: T.primary,
                color: '#FFFFFF',
                fontFamily: 'Inter',
                fontSize: 12,
                fontWeight: 600,
                textAlign: 'center',
                boxShadow: '0 8px 24px rgba(46, 37, 34, 0.25)',
                zIndex: 99,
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

// ── Reusable User-Choice Input Components ────────────────────────────────

function UnitToggleButton({
  active,
  isDark,
  onClick,
  children,
}: {
  active: boolean;
  isDark: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      style={{
        fontSize: 11,
        fontFamily: 'Inter',
        fontWeight: 700,
        padding: '4px 10px',
        borderRadius: 8,
        border: isDark ? '1px solid rgba(255, 255, 255, 0.12)' : '1px solid rgba(255, 255, 255, 0.45)',
        cursor: 'pointer',
        background: active
          ? (isDark ? '#FAF4EC' : '#24130A')
          : (isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(255, 245, 235, 0.22)'),
        color: active
          ? (isDark ? '#1F1008' : '#FFFFFF')
          : (isDark ? '#D8C4B6' : '#FFF0E2'),
        boxShadow: active ? '0 2px 8px rgba(0, 0, 0, 0.3)' : 'none',
      }}
    >
      {children}
    </button>
  );
}

interface NumericInputCardProps {
  id: string;
  value: number | '';
  min: number;
  max: number;
  integerOnly?: boolean;
  prefix?: string;
  unit: string;
  placeholder?: string;
  ariaLabel: string;
  presets?: number[];
  hint: string;
  onCommit: (val: number) => void;
}

function NumericInputCard({
  id,
  value,
  min,
  max,
  integerOnly = false,
  prefix,
  unit,
  placeholder,
  ariaLabel,
  presets,
  hint,
  onCommit,
}: NumericInputCardProps) {
  const { theme } = useTokens();
  const isDark = theme === 'dark';
  const { language } = useLanguage();
  const isBn = language === 'bn';

  const [draft, setDraft] = useState<string>(value === '' ? '' : String(value));
  const [focused, setFocused] = useState(false);

  // Sync external updates (e.g., unit switch, reset, auto target) when not actively typing
  useEffect(() => {
    if (!focused) {
      setDraft(value === '' ? '' : String(value));
    }
  }, [value, focused]);

  const commitDraft = () => {
    const parsed = parseLocalizedNumber(draft);
    if (parsed === null) {
      setDraft(value === '' ? '' : String(value));
      return;
    }
    const clamped = Math.min(max, Math.max(min, integerOnly ? Math.round(parsed) : parsed));
    setDraft(String(clamped));
    onCommit(clamped);
  };

  return (
    <LocalizedContent>
      <>
        <div
          className="champagne-panel"
          style={{
            borderRadius: 18,
            padding: '10px 14px',
            background: isDark ? 'rgba(42, 32, 27, 0.92)' : 'rgba(255, 248, 240, 0.78)',
            backdropFilter: 'blur(20px)',
            WebkitBackdropFilter: 'blur(20px)',
            border: focused
              ? '1.5px solid #C87428'
              : isDark
              ? '1px solid rgba(255, 255, 255, 0.14)'
              : '1.5px solid rgba(255, 255, 255, 0.85)',
            boxShadow: focused
              ? '0 0 0 3px rgba(200, 116, 40, 0.18)'
              : isDark
              ? '0 4px 16px rgba(0,0,0,0.3)'
              : 'inset 0 1.5px 2px rgba(255, 255, 255, 0.85), 0 8px 24px -8px rgba(61, 39, 29, 0.12)',
            transition: 'border-color 160ms ease, box-shadow 160ms ease',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {prefix && (
              <span
                style={{
                  fontFamily: 'var(--font-serif)',
                  fontSize: 18,
                  fontWeight: 700,
                  color: '#C87428',
                }}
              >
                {prefix}
              </span>
            )}
            <input
              id={id}
              type="text"
              inputMode={integerOnly ? 'numeric' : 'decimal'}
              value={draft}
              placeholder={placeholder}
              aria-label={ariaLabel}
              onFocus={() => setFocused(true)}
              onChange={(e) => {
                const raw = e.target.value;
                setDraft(raw);
                const parsed = parseLocalizedNumber(raw);
                if (parsed !== null && parsed >= min && parsed <= max) {
                  onCommit(integerOnly ? Math.round(parsed) : parsed);
                }
              }}
              onBlur={() => {
                setFocused(false);
                commitDraft();
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.currentTarget.blur();
                } else if (e.key === 'Escape') {
                  setDraft(value === '' ? '' : String(value));
                  e.currentTarget.blur();
                }
              }}
              className="tnum"
              style={{
                flex: 1,
                minWidth: 0,
                background: 'transparent',
                border: 'none',
                outline: 'none',
                fontFamily: 'var(--font-serif)',
                fontSize: 20,
                fontWeight: 700,
                color: isDark ? '#FAF4EC' : '#24130A',
                padding: '4px 2px',
              }}
            />
            <span
              style={{
                fontFamily: 'Inter',
                fontSize: 12,
                fontWeight: 700,
                color: isDark ? '#D8C4B6' : '#6E4A35',
                background: isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(61, 39, 29, 0.08)',
                padding: '4px 10px',
                borderRadius: 999,
                flexShrink: 0,
              }}
            >
              {unit}
            </span>
          </div>

          {presets && presets.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8, paddingTop: 8, borderTop: isDark ? '1px solid rgba(255,255,255,0.08)' : '1px solid rgba(61,39,29,0.08)' }}>
              {presets.map((p) => {
                const isSelected = value === p;
                return (
                  <button
                    key={p}
                    type="button"
                    onClick={() => {
                      setDraft(String(p));
                      onCommit(p);
                    }}
                    style={{
                      fontFamily: 'Inter',
                      fontSize: 11,
                      fontWeight: 700,
                      padding: '4px 10px',
                      borderRadius: 999,
                      cursor: 'pointer',
                      border: isSelected
                        ? '1px solid #C87428'
                        : isDark
                        ? '1px solid rgba(255,255,255,0.12)'
                        : '1px solid rgba(92,60,46,0.2)',
                      background: isSelected
                        ? '#C87428'
                        : isDark
                        ? 'rgba(255,255,255,0.06)'
                        : 'rgba(255,255,255,0.75)',
                      color: isSelected ? '#FFFFFF' : (isDark ? '#FAF4EC' : '#3D271D'),
                    }}
                  >
                    {prefix || ''}{isBn ? toBengaliDigits(p) : p}
                  </button>
                );
              })}
            </div>
          )}
        </div>
        <div
          style={{
            fontFamily: 'Inter',
            fontSize: 11,
            color: isDark ? 'rgba(249, 242, 228, 0.78)' : '#E8D4C1',
            marginTop: 6,
            textAlign: 'center',
          }}
        >
          {hint}
        </div>
      </>
    </LocalizedContent>
  );
}

function DualHeightInputCard({
  feet,
  inches,
  heightCm,
  isBn,
  isDark,
  onChangeCm,
}: {
  feet: number;
  inches: number;
  heightCm: number;
  isBn: boolean;
  isDark: boolean;
  onChangeCm: (cm: number) => void;
}) {
  const [ftDraft, setFtDraft] = useState(String(feet));
  const [inDraft, setInDraft] = useState(String(inches));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) {
      setFtDraft(String(feet));
      setInDraft(String(inches));
    }
  }, [feet, inches, focused]);

  const apply = (nextFtRaw: string, nextInRaw: string) => {
    const f = parseLocalizedNumber(nextFtRaw);
    const i = parseLocalizedNumber(nextInRaw);
    if (f !== null && f >= 1 && f <= 8) {
      const clampedIn = i !== null ? Math.min(11, Math.max(0, Math.round(i))) : 0;
      onChangeCm(ftInToCm(Math.round(f), clampedIn));
    }
  };

  return (
    <>
      <div
        className="champagne-panel"
        style={{
          display: 'grid',
          gridTemplateColumns: '1fr 1fr',
          gap: 10,
          borderRadius: 18,
          padding: '10px 14px',
          background: isDark ? 'rgba(42, 32, 27, 0.92)' : 'rgba(255, 248, 240, 0.78)',
          border: focused
            ? '1.5px solid #C87428'
            : isDark
            ? '1px solid rgba(255, 255, 255, 0.14)'
            : '1.5px solid rgba(255, 255, 255, 0.85)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <input
            type="text"
            inputMode="numeric"
            value={ftDraft}
            aria-label={isBn ? 'উচ্চতা (ফুট)' : 'Height feet'}
            onFocus={() => setFocused(true)}
            onChange={(e) => {
              setFtDraft(e.target.value);
              apply(e.target.value, inDraft);
            }}
            onBlur={() => {
              setFocused(false);
              apply(ftDraft, inDraft);
            }}
            className="tnum"
            style={{
              width: '100%',
              background: 'transparent',
              border: 'none',
              outline: 'none',
              fontFamily: 'var(--font-serif)',
              fontSize: 20,
              fontWeight: 700,
              color: isDark ? '#FAF4EC' : '#24130A',
            }}
          />
          <span style={{ fontFamily: 'Inter', fontSize: 12, fontWeight: 700, color: isDark ? '#D8C4B6' : '#6E4A35' }}>
            {isBn ? 'ফুট' : 'ft'}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, borderLeft: isDark ? '1px solid rgba(255,255,255,0.12)' : '1px solid rgba(61,39,29,0.12)', paddingLeft: 10 }}>
          <input
            type="text"
            inputMode="numeric"
            value={inDraft}
            aria-label={isBn ? 'উচ্চতা (ইঞ্চি)' : 'Height inches'}
            onFocus={() => setFocused(true)}
            onChange={(e) => {
              setInDraft(e.target.value);
              apply(ftDraft, e.target.value);
            }}
            onBlur={() => {
              setFocused(false);
              apply(ftDraft, inDraft);
            }}
            className="tnum"
            style={{
              width: '100%',
              background: 'transparent',
              border: 'none',
              outline: 'none',
              fontFamily: 'var(--font-serif)',
              fontSize: 20,
              fontWeight: 700,
              color: isDark ? '#FAF4EC' : '#24130A',
            }}
          />
          <span style={{ fontFamily: 'Inter', fontSize: 12, fontWeight: 700, color: isDark ? '#D8C4B6' : '#6E4A35' }}>
            {isBn ? 'ইঞ্চি' : 'in'}
          </span>
        </div>
      </div>
      <div
        style={{
          fontFamily: 'Inter',
          fontSize: 11,
          color: isDark ? 'rgba(249, 242, 228, 0.78)' : '#E8D4C1',
          marginTop: 6,
          textAlign: 'center',
        }}
      >
        {isBn
          ? `স্বাভাবিক উচ্চতা: ${toBengaliDigits(heightCm)} সেমি — বিএমআর ও বিএমআই গণনায় ব্যবহৃত হয়`
          : `Normalized: ${heightCm} cm — used for BMR & BMI calculations`}
      </div>
    </>
  );
}
