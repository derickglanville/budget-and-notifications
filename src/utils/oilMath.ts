import type { HomeHeatingOilState, OilDelivery, OilGaugeReading, OilWeatherDay } from '../types/index.ts';
import { addDaysISO, diffDaysISO, getTodayNY } from './dates.ts';
import { round2, toNum } from './money.ts';

export const DEFAULT_TANK_CAPACITY = 275;

/**
 * Section 10: Approximate gallons = tank capacity * gauge percent / 100
 */
export function percentToGallons(percent: number, capacity: number = DEFAULT_TANK_CAPACITY): number {
  return round2((toNum(capacity) * toNum(percent)) / 100);
}

export function gallonsToPercent(gallons: number, capacity: number = DEFAULT_TANK_CAPACITY): number {
  if (!capacity || capacity <= 0) return 0;
  return round2((toNum(gallons) / toNum(capacity)) * 100);
}

/**
 * Section 10: HDD uses base 65°F: max(0, 65 - daily mean temperature in °F)
 */
export function computeHDD(meanTempF: number): number {
  return round2(Math.max(0, 65 - toNum(meanTempF)));
}

export interface ReadingIntervalSummary {
  reading: OilGaugeReading;
  readingTimestamp: string;
  estimatedGallons: number;
  previousReading: OilGaugeReading | null;
  deliveriesBetween: OilDelivery[];
  deliveredGallonsBetween: number;
  gallonsUsed: number | null;
  elapsedDays: number | null;
  gallonsPerDay: number | null;
  isAnomaly: boolean;
  anomalyReason: string | null;
  weatherTiles: OilWeatherDay[];
  avgHDD: number | null;
  avgTempF: number | null;
  weatherCoverageDays: number;
}

export function analyzeOilReadings(state: HomeHeatingOilState): {
  capacity: number;
  intervals: ReadingIntervalSummary[];
  latestReading: OilGaugeReading | null;
  latestDelivery: OilDelivery | null;
  currentEstimatedGallons: number;
  currentEstimatedPercent: number;
  isProjectedFromDelivery: boolean;
  ytdDeliveredGallons: number;
  ytdDeliveredCost: number;
} {
  const capacity = toNum(state.capacity) || DEFAULT_TANK_CAPACITY;
  const readings = [...(state.readings || [])].sort((a, b) =>
    `${a.date}T${a.time || '00:00'}`.localeCompare(`${b.date}T${b.time || '00:00'}`)
  );
  const deliveries = [...(state.deliveries || [])].sort((a, b) => a.date.localeCompare(b.date));
  const weatherByDate = new Map((state.weatherDays || []).map((w) => [w.date, w]));

  const intervals: ReadingIntervalSummary[] = [];
  for (let i = 0; i < readings.length; i++) {
    const curr = readings[i];
    const prev = i > 0 ? readings[i - 1] : null;
    const currGal = percentToGallons(curr.percent, capacity);

    let deliveriesBetween: OilDelivery[] = [];
    let deliveredGallonsBetween = 0;
    let gallonsUsed: number | null = null;
    let elapsedDays: number | null = null;
    let gallonsPerDay: number | null = null;
    let isAnomaly = false;
    let anomalyReason: string | null = null;
    const weatherTiles: OilWeatherDay[] = [];

    if (prev) {
      const prevGal = percentToGallons(prev.percent, capacity);
      // Section 10: deliveries after the previous reading through the later reading
      deliveriesBetween = deliveries.filter((d) => d.date > prev.date && d.date <= curr.date);
      deliveredGallonsBetween = round2(deliveriesBetween.reduce((s, d) => s + toNum(d.gallons), 0));

      // Section 10: gallons used = previous gauge gallons + deliveries - current gauge gallons
      gallonsUsed = round2(prevGal + deliveredGallonsBetween - currGal);
      elapsedDays = Math.max(0, diffDaysISO(prev.date, curr.date));
      gallonsPerDay = elapsedDays > 0 ? round2(gallonsUsed / elapsedDays) : null;

      if (gallonsUsed < -2) {
        isAnomaly = true;
        anomalyReason = `Negative interval usage (${gallonsUsed} gal) — check unrecorded delivery or float gauge calibration.`;
      } else if (gallonsPerDay !== null && gallonsPerDay >= 3.8 && elapsedDays >= 3) {
        isAnomaly = true;
        const inLowerQuarter = curr.percent <= 25 && prev.percent <= 26;
        anomalyReason = inLowerQuarter
          ? `1/4 → 1/8 float-zone anomaly: sharp drop of ${gallonsUsed.toFixed(1)} gal (${gallonsPerDay.toFixed(2)} gal/day over ${elapsedDays} days) while entering bottom quarter. Likely float-arm drag or horizontal-tank geometry compression between 1/4 and 1/8 rather than a leak — verify if upper-zone rate normalizes after refill.`
          : `Sharp drop of ${gallonsUsed.toFixed(1)} gal (${gallonsPerDay.toFixed(2)} gal/day over ${elapsedDays} days). Possible causes: float gauge variance, calibration, delivery timing, burner operation, or line check needed — verify physical gauge.`;
      }

      // Gather daily weather tiles if present
      for (const [dt, tile] of weatherByDate.entries()) {
        if (dt > prev.date && dt <= curr.date) {
          weatherTiles.push({ ...tile, hdd: computeHDD(tile.meanTempF) });
        }
      }
      weatherTiles.sort((a, b) => a.date.localeCompare(b.date));
    }

    const avgHDD =
      weatherTiles.length > 0
        ? round2(weatherTiles.reduce((s, w) => s + w.hdd, 0) / weatherTiles.length)
        : null;
    const avgTempF =
      weatherTiles.length > 0
        ? round2(weatherTiles.reduce((s, w) => s + toNum(w.meanTempF), 0) / weatherTiles.length)
        : null;

    intervals.push({
      reading: curr,
      readingTimestamp: `${curr.date}T${curr.time || '00:00'}`,
      estimatedGallons: currGal,
      previousReading: prev,
      deliveriesBetween,
      deliveredGallonsBetween,
      gallonsUsed,
      elapsedDays,
      gallonsPerDay,
      isAnomaly,
      anomalyReason,
      weatherTiles,
      avgHDD,
      avgTempF,
      weatherCoverageDays: weatherTiles.length,
    });
  }

  const latestReading = readings.length > 0 ? readings[readings.length - 1] : null;
  const latestDelivery = deliveries.length > 0 ? deliveries[deliveries.length - 1] : null;

  // Current estimated level from latest verified reading + subsequent deliveries
  let currentEstimatedGallons = latestReading ? percentToGallons(latestReading.percent, capacity) : 0;
  let isProjectedFromDelivery = false;
  if (latestReading) {
    const laterDeliveries = deliveries.filter((d) => d.date > latestReading.date);
    if (laterDeliveries.length > 0) {
      currentEstimatedGallons = round2(
        Math.min(
          capacity,
          currentEstimatedGallons + laterDeliveries.reduce((s, d) => s + toNum(d.gallons), 0)
        )
      );
      isProjectedFromDelivery = true;
    }
  }

  const currentYear = (latestReading?.date || '2026').slice(0, 4);
  const ytdDeliveries = deliveries.filter((d) => d.date.startsWith(currentYear));
  const ytdDeliveredGallons = round2(ytdDeliveries.reduce((s, d) => s + toNum(d.gallons), 0));
  const ytdDeliveredCost = round2(
    ytdDeliveries.reduce(
      (s, d) => s + (d.amount !== null && d.amount !== undefined ? toNum(d.amount) : toNum(d.gallons) * toNum(d.price)),
      0
    )
  );

  return {
    capacity,
    intervals: [...intervals].reverse(), // newest first for UI grid
    latestReading,
    latestDelivery,
    currentEstimatedGallons,
    currentEstimatedPercent: gallonsToPercent(currentEstimatedGallons, capacity),
    isProjectedFromDelivery,
    ytdDeliveredGallons,
    ytdDeliveredCost,
  };
}

export interface OilUse7DayBar {
  id: string;
  date: string;
  label: string;
  gallonsUsed: number;
  elapsedDays: number;
  gallonsPer7Days: number;
  isLatest: boolean;
}

/**
 * Normalizes multi-day gauge intervals to gallons per 7 days for the "Oil use over time" bar chart.
 */
export function computeOilUseIntervals7Day(
  intervalsDesc: ReadingIntervalSummary[],
  maxBars = 6
): {
  bars: OilUse7DayBar[];
  priorThreeWeekAvg: number | null;
  latestInterval: OilUse7DayBar | null;
} {
  const asc = [...intervalsDesc]
    .reverse()
    .filter((it) => it.elapsedDays !== null && it.elapsedDays > 0 && it.gallonsUsed !== null && it.gallonsUsed >= 0);

  const sliced = asc.slice(-maxBars);
  const bars: OilUse7DayBar[] = sliced.map((it, idx) => ({
    id: it.reading.id,
    date: it.reading.date,
    label: it.reading.date.slice(5),
    gallonsUsed: round2(it.gallonsUsed || 0),
    elapsedDays: it.elapsedDays || 0,
    gallonsPer7Days: Math.round(((it.gallonsUsed || 0) / Math.max(1, it.elapsedDays || 1)) * 7 * 10) / 10,
    isLatest: idx === sliced.length - 1,
  }));

  const priorBars = bars.slice(Math.max(0, bars.length - 4), Math.max(0, bars.length - 1));
  const priorThreeWeekAvg =
    priorBars.length > 0
      ? Math.round((priorBars.reduce((s, b) => s + b.gallonsPer7Days, 0) / priorBars.length) * 10) / 10
      : null;

  return {
    bars,
    priorThreeWeekAvg,
    latestInterval: bars.length > 0 ? bars[bars.length - 1] : null,
  };
}

export interface MonthlyUseEstimatePoint {
  monthIndex: number; // 1..12
  label: string;
  galPerDay: number | null;
  coveredDays: number;
}

function buildDeliveryCoverageBuckets(deliveries: OilDelivery[]): Map<string, { days: number; gallons: number }> {
  const sorted = [...(deliveries || [])]
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d.date))
    .sort((a, b) => a.date.localeCompare(b.date));

  const buckets = new Map<string, { days: number; gallons: number }>();
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    const span = diffDaysISO(prev.date, curr.date);
    const gal = toNum(curr.gallons);
    if (!Number.isFinite(span) || span <= 0 || gal <= 0) continue;
    const rate = gal / span;
    for (let offset = 0; offset < span; offset++) {
      const dayISO = addDaysISO(prev.date, offset);
      const ym = dayISO.slice(0, 7);
      const cur = buckets.get(ym) || { days: 0, gallons: 0 };
      cur.days += 1;
      cur.gallons += rate;
      buckets.set(ym, cur);
    }
  }
  return buckets;
}

/**
 * Estimates gal/day per month from delivery-to-delivery intervals (>= 14 covered days required).
 */
export function computeMonthlyUseEstimates(
  deliveries: OilDelivery[],
  targetYear?: number
): {
  year: number;
  availableYears: number[];
  months: MonthlyUseEstimatePoint[];
} {
  const buckets = buildDeliveryCoverageBuckets(deliveries);
  const yearSet = new Set<number>();
  for (const [ym, b] of buckets.entries()) {
    if (b.days >= 14) yearSet.add(Number(ym.slice(0, 4)));
  }
  if (yearSet.size === 0) {
    for (const d of deliveries) {
      if (/^\d{4}/.test(d.date)) yearSet.add(Number(d.date.slice(0, 4)));
    }
  }
  const availableYears = Array.from(yearSet).sort((a, b) => a - b);
  const currentYearThreshold = Number(getTodayNY().slice(0, 4));
  const latestCompleted = [...availableYears].reverse().find((y) => y < currentYearThreshold);
  const year = targetYear && availableYears.includes(targetYear)
    ? targetYear
    : latestCompleted ?? availableYears[availableYears.length - 1] ?? Number(getTodayNY().slice(0, 4));

  const labels = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const months: MonthlyUseEstimatePoint[] = labels.map((label, idx) => {
    const ym = `${year}-${String(idx + 1).padStart(2, '0')}`;
    const b = buckets.get(ym);
    const coveredDays = b?.days ?? 0;
    const galPerDay = coveredDays >= 14 && b ? Math.round((b.gallons / coveredDays) * 10) / 10 : null;
    return {
      monthIndex: idx + 1,
      label,
      galPerDay,
      coveredDays,
    };
  });

  return { year, availableYears, months };
}

export interface AnnualDeliverySummary {
  year: number;
  gallons: number;
  cost: number;
  count: number;
}

export function computeAnnualDeliveries(
  deliveries: OilDelivery[],
  currentYear: number
): {
  completedYears: AnnualDeliverySummary[];
  currentYearSummary: AnnualDeliverySummary;
} {
  const byYear = new Map<number, AnnualDeliverySummary>();
  for (const d of deliveries || []) {
    if (!/^\d{4}/.test(d.date)) continue;
    const y = Number(d.date.slice(0, 4));
    const cur = byYear.get(y) || { year: y, gallons: 0, cost: 0, count: 0 };
    const g = toNum(d.gallons);
    const c = d.amount !== null && d.amount !== undefined ? toNum(d.amount) : g * toNum(d.price);
    cur.gallons = round2(cur.gallons + g);
    cur.cost = round2(cur.cost + c);
    cur.count += 1;
    byYear.set(y, cur);
  }

  const completedYears = Array.from(byYear.values())
    .filter((r) => r.year < currentYear && r.year >= 2016)
    .sort((a, b) => a.year - b.year);
  if (completedYears.length === 0) {
    completedYears.push(...Array.from(byYear.values()).filter((r) => r.year < currentYear).sort((a, b) => a.year - b.year));
  }

  const currentYearSummary = byYear.get(currentYear) || { year: currentYear, gallons: 0, cost: 0, count: 0 };
  return { completedYears, currentYearSummary };
}

export interface LiveGaugeProjection {
  estimatedGallons: number;
  estimatedPercent: number;
  dailyBurnRate: number;
  daysSinceLastGauge: number | null;
  daysUntilReserve25: number | null;
  reserve25DateISO: string | null;
  anchorDateISO: string | null;
}

/**
 * Updates tank gauge estimate day-by-day after the latest physical reading/delivery using
 * historical monthly/interval usage rates.
 */
export function computeLiveGaugeProjection(
  state: HomeHeatingOilState,
  analysis: ReturnType<typeof analyzeOilReadings>,
  asOfDateISO: string = getTodayNY()
): LiveGaugeProjection {
  const capacity = analysis.capacity || DEFAULT_TANK_CAPACITY;
  const monthSuffix = `-${asOfDateISO.slice(5, 7)}`;
  const buckets = buildDeliveryCoverageBuckets(state.deliveries || []);

  // Weighted historical daily burn rate for this calendar month (or prior 3-week rate fallback)
  let monthDays = 0;
  let monthGal = 0;
  let allDays = 0;
  let allGal = 0;
  for (const [ym, b] of buckets.entries()) {
    if (b.days < 14) continue;
    allDays += b.days;
    allGal += b.gallons;
    if (ym.endsWith(monthSuffix) && ym.slice(0, 4) < asOfDateISO.slice(0, 4)) {
      monthDays += b.days;
      monthGal += b.gallons;
    }
  }

  const { priorThreeWeekAvg } = computeOilUseIntervals7Day(analysis.intervals, 6);
  const historicalMonthRate = monthDays >= 14 ? monthGal / monthDays : null;
  const readingRate = priorThreeWeekAvg ? priorThreeWeekAvg / 7 : null;
  const overallRate = allDays > 0 ? allGal / allDays : 2.2;

  // Blend historical seasonal average & recent gauge trend when both exist
  let dailyBurnRate = historicalMonthRate ?? readingRate ?? overallRate;
  if (historicalMonthRate !== null && readingRate !== null) {
    dailyBurnRate = historicalMonthRate * 0.5 + readingRate * 0.5;
  }
  dailyBurnRate = round2(Math.max(0.25, Math.min(8, dailyBurnRate)));

  const laterDeliveryDate =
    analysis.latestReading && analysis.latestDelivery && analysis.latestDelivery.date > analysis.latestReading.date
      ? analysis.latestDelivery.date
      : null;
  const anchorDateISO = laterDeliveryDate || analysis.latestReading?.date || analysis.latestDelivery?.date || null;
  const anchorGallons = analysis.currentEstimatedGallons;

  const daysSinceAnchor = anchorDateISO ? Math.max(0, diffDaysISO(anchorDateISO, asOfDateISO)) : 0;
  const daysSinceLastGauge = analysis.latestReading ? Math.max(0, diffDaysISO(analysis.latestReading.date, asOfDateISO)) : null;

  const estimatedGallons = round2(Math.max(0, anchorGallons - daysSinceAnchor * dailyBurnRate));
  const estimatedPercent = gallonsToPercent(estimatedGallons, capacity);

  const reserve25Gal = capacity * 0.25;
  const daysUntilReserve25 =
    dailyBurnRate > 0 ? Math.max(0, Math.round((estimatedGallons - reserve25Gal) / dailyBurnRate)) : null;
  const reserve25DateISO = daysUntilReserve25 !== null ? addDaysISO(asOfDateISO, daysUntilReserve25) : null;

  return {
    estimatedGallons,
    estimatedPercent,
    dailyBurnRate,
    daysSinceLastGauge,
    daysUntilReserve25,
    reserve25DateISO,
    anchorDateISO,
  };
}

export interface ZoneProgressionAnalysis {
  latestDate: string | null;
  previousDate: string | null;
  latestPercent: number | null;
  previousPercent: number | null;
  gallonsChanged: number | null;
  elapsedDays: number | null;
  latestGalPerDay: number | null;
  latestGalPer7Days: number | null;
  upperZoneAvgGalPerDay: number | null;
  lowerQuarterAnomaly: {
    date: string;
    fromPercent: number;
    toPercent: number;
    gallonsUsed: number;
    galPerDay: number;
    elapsedDays: number;
  } | null;
  recoveredToNormal: boolean;
}

/**
 * Compares the latest reading interval against earlier progression and isolates
 * anomalies occurring specifically in the 1/4 -> 1/8 (25% -> 12.5%) tank zone.
 */
export function analyzeGaugeZoneProgression(intervalsDesc: ReadingIntervalSummary[]): ZoneProgressionAnalysis {
  const multiDay = intervalsDesc.filter(
    (it) => it.previousReading && it.elapsedDays !== null && it.elapsedDays > 0 && it.gallonsUsed !== null
  );
  const latest = multiDay[0] || null;

  const lowerAnomalyItem = multiDay.find(
    (it) =>
      it.isAnomaly &&
      it.reading.percent <= 25 &&
      (it.previousReading?.percent ?? 100) <= 27 &&
      (it.gallonsPerDay ?? 0) >= 3.5
  );

  // Upper-zone normal baseline: intervals above 25% without a recent low-zone delivery artifact
  const upperNormal = multiDay.filter(
    (it) =>
      it.reading.percent > 25 &&
      !it.isAnomaly &&
      (it.gallonsPerDay ?? 0) >= 0.3 &&
      (it.gallonsPerDay ?? 0) <= 3.5 &&
      it.deliveredGallonsBetween === 0
  );
  const upperZoneAvgGalPerDay =
    upperNormal.length > 0
      ? round2(
          upperNormal.reduce((s, it) => s + (it.gallonsUsed || 0), 0) /
            Math.max(1, upperNormal.reduce((s, it) => s + (it.elapsedDays || 0), 0))
        )
      : null;

  const latestGalPerDay = latest?.gallonsPerDay ?? null;
  const recoveredToNormal = Boolean(
    latest &&
      latest.reading.percent > 25 &&
      latest.deliveredGallonsBetween === 0 &&
      latestGalPerDay !== null &&
      latestGalPerDay < 3.0 &&
      lowerAnomalyItem
  );

  return {
    latestDate: latest?.reading.date ?? null,
    previousDate: latest?.previousReading?.date ?? null,
    latestPercent: latest ? round2(latest.reading.percent) : null,
    previousPercent: latest?.previousReading ? round2(latest.previousReading.percent) : null,
    gallonsChanged: latest?.gallonsUsed ?? null,
    elapsedDays: latest?.elapsedDays ?? null,
    latestGalPerDay,
    latestGalPer7Days:
      latest && latest.elapsedDays && latest.gallonsUsed !== null
        ? Math.round((latest.gallonsUsed / latest.elapsedDays) * 7 * 10) / 10
        : null,
    upperZoneAvgGalPerDay,
    lowerQuarterAnomaly: lowerAnomalyItem
      ? {
          date: lowerAnomalyItem.reading.date,
          fromPercent: round2(lowerAnomalyItem.previousReading?.percent ?? 0),
          toPercent: round2(lowerAnomalyItem.reading.percent),
          gallonsUsed: round2(lowerAnomalyItem.gallonsUsed ?? 0),
          galPerDay: round2(lowerAnomalyItem.gallonsPerDay ?? 0),
          elapsedDays: lowerAnomalyItem.elapsedDays ?? 0,
        }
      : null,
    recoveredToNormal,
  };
}

export const UNIVERSAL_GAUGE_FRACTIONS = [
  { label: 'E', percent: 0 },
  { label: '1/8', percent: 12.5 },
  { label: '1/4', percent: 25 },
  { label: '3/8', percent: 37.5 },
  { label: '1/2', percent: 50 },
  { label: '5/8', percent: 62.5 },
  { label: '3/4', percent: 75 },
  { label: '7/8', percent: 87.5 },
  { label: 'F', percent: 100 },
] as const;

export interface DialReadingExplanation {
  percent: number;
  gallons: number;
  rangeMin: number;
  rangeMax: number;
  lowerMark: { label: string; percent: number; gallons: number };
  upperMark: { label: string; percent: number; gallons: number };
  alignmentPhrase: string;
  summaryText: string;
}

/**
 * Interprets a dial reading on the Universal Oil Tank Gage where the red housing notch
 * is the fixed pointer and the numbered fraction scale rotates behind it.
 */
export function describeDialReading(
  percent: number,
  capacity: number = DEFAULT_TANK_CAPACITY
): DialReadingExplanation {
  const pct = round2(Math.max(0, Math.min(100, toNum(percent))));
  const gal = percentToGallons(pct, capacity);
  const rangeMin = Math.max(0, Math.round(gal - 5));
  const rangeMax = Math.min(capacity, Math.round(gal + 5));

  let lowerIdx = 0;
  for (let i = 0; i < UNIVERSAL_GAUGE_FRACTIONS.length - 1; i++) {
    if (pct >= UNIVERSAL_GAUGE_FRACTIONS[i].percent) lowerIdx = i;
  }
  const upperIdx = Math.min(UNIVERSAL_GAUGE_FRACTIONS.length - 1, lowerIdx + 1);
  const lowerF = UNIVERSAL_GAUGE_FRACTIONS[lowerIdx];
  const upperF = UNIVERSAL_GAUGE_FRACTIONS[upperIdx];
  const lowerMark = { label: lowerF.label, percent: lowerF.percent, gallons: percentToGallons(lowerF.percent, capacity) };
  const upperMark = { label: upperF.label, percent: upperF.percent, gallons: percentToGallons(upperF.percent, capacity) };

  let alignmentPhrase: string;
  const distLow = Math.abs(pct - lowerMark.percent);
  const distHigh = Math.abs(upperMark.percent - pct);
  if (distLow <= 0.8) {
    alignmentPhrase = `right on the ${lowerMark.label} mark (${lowerMark.percent}%, ${lowerMark.gallons} gal)`;
  } else if (distHigh <= 0.8) {
    alignmentPhrase = `right on the ${upperMark.label} mark (${upperMark.percent}%, ${upperMark.gallons} gal)`;
  } else {
    const closer = distHigh < distLow ? `closer to ${upperMark.label}` : distLow < distHigh ? `closer to ${lowerMark.label}` : 'midway between both marks';
    alignmentPhrase = `between the ${lowerMark.label} mark (${lowerMark.percent}%, ${lowerMark.gallons} gal) and the ${upperMark.label} mark (${upperMark.percent}%, ${upperMark.gallons} gal), ${closer}`;
  }

  const summaryText = `Fixed red housing pointer sits ${alignmentPhrase} — about ${pct}% full, roughly ${Math.round(gal)} gal (range ${rangeMin} to ${rangeMax} gal).`;
  return {
    percent: pct,
    gallons: gal,
    rangeMin,
    rangeMax,
    lowerMark,
    upperMark,
    alignmentPhrase,
    summaryText,
  };
}
