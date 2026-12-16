import type { HomeHeatingOilState, OilDelivery, OilGaugeReading, OilWeatherDay } from '../types/index.ts';
import { diffDaysISO } from './dates.ts';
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
        anomalyReason = `Sharp drop of ${gallonsUsed.toFixed(1)} gal (${gallonsPerDay.toFixed(2)} gal/day over ${elapsedDays} days). Possible causes: float gauge variance, calibration, delivery timing, burner operation, or line check needed — verify physical gauge.`;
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
