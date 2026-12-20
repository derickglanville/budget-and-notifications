import React, { useMemo, useState } from 'react';
import { Calendar, Flame, Fuel, TrendingDown } from 'lucide-react';
import { formatDateNY } from '../../utils/dates.ts';
import { formatUSD } from '../../utils/money.ts';
import {
  analyzeOilReadings,
  buildTankProjectionAndYearReport,
  type LiveGaugeProjection,
} from '../../utils/oilMath.ts';
import type { HomeHeatingOilState } from '../../types/index.ts';
import { Modal } from '../layout/Modal.tsx';

interface TankProjectionModalProps {
  open: boolean;
  onClose: () => void;
  oilState: HomeHeatingOilState;
  analysis: ReturnType<typeof analyzeOilReadings>;
  liveProjection: LiveGaugeProjection;
  asOfDateISO: string;
}

export const TankProjectionModal: React.FC<TankProjectionModalProps> = ({
  open,
  onClose,
  oilState,
  analysis,
  liveProjection,
  asOfDateISO,
}) => {
  const defaultYear = Number(asOfDateISO.slice(0, 4));
  const [selectedYear, setSelectedYear] = useState<number>(defaultYear);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [hoverMonthIdx, setHoverMonthIdx] = useState<number | null>(null);

  const report = useMemo(
    () => buildTankProjectionAndYearReport(oilState, analysis, liveProjection, asOfDateISO, selectedYear),
    [oilState, analysis, liveProjection, asOfDateISO, selectedYear]
  );

  // SVG dimensions for Consumption & Depletion Forecast Chart
  const chartW = 860;
  const chartH = 290;
  const padL = 52;
  const padR = 54;
  const padT = 28;
  const padB = 46;
  const plotW = chartW - padL - padR;
  const plotH = chartH - padT - padB;

  const pts = report.timelinePoints;
  const minMs = pts.length > 0 ? Date.parse(`${pts[0].date}T00:00:00Z`) : 0;
  const maxMs = pts.length > 1 ? Date.parse(`${pts[pts.length - 1].date}T00:00:00Z`) : minMs + 86400000;
  const spanMs = Math.max(86400000, maxMs - minMs);

  const xForDate = (dateISO: string) => {
    const ms = Date.parse(`${dateISO}T00:00:00Z`);
    return padL + ((ms - minMs) / spanMs) * plotW;
  };
  const yForPct = (pct: number) => padT + (1 - Math.max(0, Math.min(100, pct)) / 100) * plotH;

  const maxRate = Math.max(
    5,
    ...pts.map((p) => (p.galPerDay !== null ? Math.ceil(p.galPerDay + 1) : 0))
  );
  const yForRate = (rate: number) => padT + (1 - Math.max(0, Math.min(maxRate, rate)) / maxRate) * plotH;

  const actualPts = pts.filter((p) => !p.isForecast);
  const forecastStart = actualPts[actualPts.length - 1] || null;
  const forecastPts = [
    ...(forecastStart ? [forecastStart] : []),
    ...pts.filter((p) => p.isForecast),
  ];

  const buildPath = (list: typeof pts) =>
    list.map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${xForDate(p.date).toFixed(1)} ${yForPct(p.percent).toFixed(1)}`).join(' ');

  const actualPath = buildPath(actualPts);
  const forecastPath = buildPath(forecastPts);
  const actualArea =
    actualPts.length > 1
      ? `${actualPath} L ${xForDate(actualPts[actualPts.length - 1].date).toFixed(1)} ${(padT + plotH).toFixed(1)} L ${xForDate(actualPts[0].date).toFixed(1)} ${(padT + plotH).toFixed(1)} Z`
      : '';
  const forecastArea =
    forecastPts.length > 1
      ? `${forecastPath} L ${xForDate(forecastPts[forecastPts.length - 1].date).toFixed(1)} ${(padT + plotH).toFixed(1)} L ${xForDate(forecastPts[0].date).toFixed(1)} ${(padT + plotH).toFixed(1)} Z`
      : '';

  const ratePts = pts.filter((p) => p.galPerDay !== null);
  const ratePath = ratePts
    .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${xForDate(p.date).toFixed(1)} ${yForRate(p.galPerDay || 0).toFixed(1)}`)
    .join(' ');

  const quarterPt = pts.find((p) => p.milestone === 'quarter') || null;
  const zeroPt = pts.find((p) => p.milestone === 'zero') || null;
  const currentPt = pts.find((p) => p.milestone === 'current') || actualPts[actualPts.length - 1] || null;
  const activeHover = hoverIdx !== null && pts[hoverIdx] ? pts[hoverIdx] : null;

  const maxMonthlyRate = Math.max(
    3.5,
    ...report.monthlyRows.map((m) => Math.max(m.galPerDay || 0, m.priorYearGalPerDay || 0))
  );

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Tank Depletion Projection & Yearly Consumption"
      subtitle={`275-gal horizontal tank · Forecast from ${formatDateNY(report.asOfDateISO)} at ${report.dailyBurnRate.toFixed(2)} gal/day`}
      size="xl"
      allowPopout
    >
      <div className="space-y-4">
        {/* Top 4 KPI Cards */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-cyan-500/30 bg-gradient-to-br from-slate-900 to-cyan-950/60 p-3.5 text-white shadow-sm">
            <div className="flex items-center justify-between text-[11px] font-semibold text-cyan-300">
              <span>Current Tank &amp; Pace</span>
              <Fuel className="h-3.5 w-3.5" />
            </div>
            <div className="mt-1 flex items-baseline gap-2 tabular-nums">
              <span className="text-2xl font-extrabold">{report.currentPercent.toFixed(1)}%</span>
              <span className="text-xs text-slate-300">{Math.round(report.currentGallons)} gal</span>
            </div>
            <div className="mt-1 text-[11px] text-cyan-200/90 tabular-nums">
              {report.dailyBurnRate.toFixed(2)} gal/day
              {report.dailyCost !== null ? ` · ~${formatUSD(report.dailyCost)}/day` : ''}
            </div>
          </div>

          <div className="rounded-xl border border-amber-500/35 bg-gradient-to-br from-slate-900 to-amber-950/50 p-3.5 text-white shadow-sm">
            <div className="flex items-center justify-between text-[11px] font-semibold text-amber-300">
              <span>Projected 1/4 Tank (25%)</span>
              <Calendar className="h-3.5 w-3.5" />
            </div>
            <div className="mt-1 text-xl font-extrabold tabular-nums">
              {report.quarterTankDateISO ? formatDateNY(report.quarterTankDateISO) : '—'}
            </div>
            <div className="mt-1 text-[11px] text-amber-200/90 tabular-nums">
              {report.daysToQuarter !== null
                ? `${report.daysToQuarter} days remaining · ${Math.round(report.reserve25Gallons)} gal reserve`
                : 'Insufficient burn history'}
            </div>
          </div>

          <div className="rounded-xl border border-rose-500/35 bg-gradient-to-br from-slate-900 to-rose-950/50 p-3.5 text-white shadow-sm">
            <div className="flex items-center justify-between text-[11px] font-semibold text-rose-300">
              <span>Projected Zero (0%)</span>
              <TrendingDown className="h-3.5 w-3.5" />
            </div>
            <div className="mt-1 text-xl font-extrabold tabular-nums">
              {report.zeroTankDateISO ? formatDateNY(report.zeroTankDateISO) : '—'}
            </div>
            <div className="mt-1 text-[11px] text-rose-200/90 tabular-nums">
              {report.daysToZero !== null
                ? `${report.daysToZero} days until empty (0 gal)`
                : 'Insufficient burn history'}
            </div>
          </div>

          <div className="rounded-xl border border-emerald-500/30 bg-gradient-to-br from-slate-900 to-emerald-950/50 p-3.5 text-white shadow-sm">
            <div className="flex items-center justify-between text-[11px] font-semibold text-emerald-300">
              <span>{report.selectedYear} Historical Usage</span>
              <Flame className="h-3.5 w-3.5" />
            </div>
            <div className="mt-1 flex items-baseline gap-2 tabular-nums">
              <span className="text-2xl font-extrabold">{report.yearDeliveredGallons} gal</span>
              <span className="text-xs text-slate-300">delivered</span>
            </div>
            <div className="mt-1 text-[11px] text-emerald-200/90 tabular-nums">
              {formatUSD(report.yearDeliveredCost)} · avg {report.yearAvgGalPerDay !== null ? `${report.yearAvgGalPerDay.toFixed(2)} gal/day` : '—'}
            </div>
          </div>
        </div>

        {/* Vivid Dual-Series Depletion Forecast & Consumption Rate Chart */}
        <div className="rounded-2xl border border-[#dcd8ce] bg-slate-950 p-4 text-slate-100 shadow-lg dark:border-slate-800">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-white">
                Tank Depletion Path &amp; Consumption Rate ({report.dailyBurnRate.toFixed(2)} gal/day pace)
              </h3>
              <p className="text-[11px] text-slate-400">
                Recent tank history seamlessly projecting through the 1/4 tank (25%) reorder line down to 0% empty
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-[11px]">
              <span className="inline-flex items-center gap-1.5 text-cyan-300">
                <span className="h-2.5 w-2.5 rounded-full bg-cyan-400" />
                Measured level
              </span>
              <span className="inline-flex items-center gap-1.5 text-amber-300">
                <span className="h-0.5 w-4 border-t-2 border-dashed border-amber-400" />
                Forecast to 1/4 &amp; Zero
              </span>
              <span className="inline-flex items-center gap-1.5 text-fuchsia-300">
                <span className="h-2.5 w-2.5 rounded-full bg-fuchsia-400" />
                Burn rate (gal/day)
              </span>
            </div>
          </div>

          <div className="relative mt-3 overflow-x-auto">
            <svg
              viewBox={`0 0 ${chartW} ${chartH}`}
              className="h-auto w-full min-w-[600px] select-none"
              role="img"
              aria-label="Tank depletion projection and consumption rate chart"
              onMouseLeave={() => setHoverIdx(null)}
            >
              <defs>
                <linearGradient id="tankActualGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#06b6d4" stopOpacity="0.42" />
                  <stop offset="100%" stopColor="#06b6d4" stopOpacity="0.02" />
                </linearGradient>
                <linearGradient id="tankForecastGrad" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0%" stopColor="#f59e0b" stopOpacity="0.32" />
                  <stop offset="100%" stopColor="#f43f5e" stopOpacity="0.04" />
                </linearGradient>
                <linearGradient id="tankForecastStroke" x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0%" stopColor="#fbbf24" />
                  <stop offset="60%" stopColor="#fb923c" />
                  <stop offset="100%" stopColor="#fb7185" />
                </linearGradient>
              </defs>

              {/* Horizontal grid lines for Tank % */}
              {[0, 25, 50, 75, 100].map((pct) => {
                const y = yForPct(pct);
                const isReserve = pct === 25;
                return (
                  <g key={pct}>
                    <line
                      x1={padL}
                      y1={y}
                      x2={chartW - padR}
                      y2={y}
                      stroke={isReserve ? '#f59e0b' : '#334155'}
                      strokeWidth={isReserve ? 1.5 : 1}
                      strokeDasharray={isReserve ? '5 4' : '2 4'}
                      opacity={isReserve ? 0.9 : 0.6}
                    />
                    <text
                      x={padL - 8}
                      y={y + 3.5}
                      textAnchor="end"
                      fontSize="10"
                      fontWeight={isReserve ? '700' : '500'}
                      fill={isReserve ? '#fbbf24' : '#94a3b8'}
                    >
                      {isReserve ? '1/4 (25%)' : `${pct}%`}
                    </text>
                  </g>
                );
              })}

              {/* Right Y-axis ticks for Daily Burn Rate (gal/day) */}
              {[0, Math.round(maxRate / 2), maxRate].map((rVal) => {
                const y = yForRate(rVal);
                return (
                  <text
                    key={`rate-${rVal}`}
                    x={chartW - padR + 8}
                    y={y + 3.5}
                    textAnchor="start"
                    fontSize="10"
                    fill="#e879f9"
                  >
                    {rVal} g/d
                  </text>
                );
              })}

              {/* Area fills */}
              {actualArea && <path d={actualArea} fill="url(#tankActualGrad)" />}
              {forecastArea && <path d={forecastArea} fill="url(#tankForecastGrad)" />}

              {/* Consumption rate (gal/day) secondary line */}
              {ratePath && (
                <path
                  d={ratePath}
                  fill="none"
                  stroke="#e879f9"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  opacity="0.85"
                />
              )}

              {/* Tank % primary curves */}
              {actualPath && (
                <path
                  d={actualPath}
                  fill="none"
                  stroke="#22d3ee"
                  strokeWidth="3.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}
              {forecastPath && (
                <path
                  d={forecastPath}
                  fill="none"
                  stroke="url(#tankForecastStroke)"
                  strokeWidth="3.2"
                  strokeDasharray="7 5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}

              {/* Milestone markers: Today, 1/4 Tank, Zero */}
              {currentPt && (
                <g>
                  <line
                    x1={xForDate(currentPt.date)}
                    y1={padT}
                    x2={xForDate(currentPt.date)}
                    y2={padT + plotH}
                    stroke="#38bdf8"
                    strokeDasharray="3 3"
                    opacity="0.45"
                  />
                  <circle cx={xForDate(currentPt.date)} cy={yForPct(currentPt.percent)} r="5.5" fill="#22d3ee" stroke="#0f172a" strokeWidth="2" />
                </g>
              )}

              {quarterPt && (
                <g>
                  <circle cx={xForDate(quarterPt.date)} cy={yForPct(quarterPt.percent)} r="6" fill="#fbbf24" stroke="#0f172a" strokeWidth="2" />
                  <rect
                    x={Math.min(chartW - padR - 118, Math.max(padL, xForDate(quarterPt.date) - 58))}
                    y={yForPct(quarterPt.percent) - 28}
                    width="116"
                    height="20"
                    rx="6"
                    fill="#78350f"
                    stroke="#fbbf24"
                    strokeWidth="1"
                  />
                  <text
                    x={Math.min(chartW - padR - 60, Math.max(padL + 58, xForDate(quarterPt.date)))}
                    y={yForPct(quarterPt.percent) - 14.5}
                    textAnchor="middle"
                    fontSize="10"
                    fontWeight="700"
                    fill="#fef3c7"
                  >
                    1/4 Tank · {quarterPt.date.slice(5)}
                  </text>
                </g>
              )}

              {zeroPt && (
                <g>
                  <circle cx={xForDate(zeroPt.date)} cy={yForPct(0)} r="6" fill="#fb7185" stroke="#0f172a" strokeWidth="2" />
                  <rect
                    x={Math.min(chartW - padR - 104, Math.max(padL, xForDate(zeroPt.date) - 102))}
                    y={yForPct(0) - 28}
                    width="102"
                    height="20"
                    rx="6"
                    fill="#881337"
                    stroke="#fb7185"
                    strokeWidth="1"
                  />
                  <text
                    x={Math.min(chartW - padR - 53, Math.max(padL + 51, xForDate(zeroPt.date) - 51))}
                    y={yForPct(0) - 14.5}
                    textAnchor="middle"
                    fontSize="10"
                    fontWeight="700"
                    fill="#ffe4e6"
                  >
                    Zero · {zeroPt.date.slice(5)}
                  </text>
                </g>
              )}

              {/* Hover vertical hairline + active dot */}
              {activeHover && (
                <g>
                  <line
                    x1={xForDate(activeHover.date)}
                    y1={padT}
                    x2={xForDate(activeHover.date)}
                    y2={padT + plotH}
                    stroke="#e2e8f0"
                    strokeWidth="1"
                    strokeDasharray="3 3"
                    opacity="0.7"
                  />
                  <circle
                    cx={xForDate(activeHover.date)}
                    cy={yForPct(activeHover.percent)}
                    r="6"
                    fill={activeHover.isForecast ? '#fb923c' : '#22d3ee'}
                    stroke="#ffffff"
                    strokeWidth="2"
                  />
                </g>
              )}

              {/* X-axis sparse date ticks */}
              {pts
                .filter((_, idx) => idx === 0 || idx === pts.length - 1 || idx % Math.max(1, Math.floor(pts.length / 6)) === 0 || pts[idx].milestone)
                .map((p) => (
                  <text
                    key={`x-${p.date}`}
                    x={xForDate(p.date)}
                    y={chartH - 14}
                    textAnchor="middle"
                    fontSize="10"
                    fontWeight={p.milestone ? '700' : '500'}
                    fill={
                      p.milestone === 'quarter'
                        ? '#fbbf24'
                        : p.milestone === 'zero'
                          ? '#fb7185'
                          : p.milestone === 'current'
                            ? '#38bdf8'
                            : '#94a3b8'
                    }
                  >
                    {p.label}
                  </text>
                ))}

              {/* Invisible interactive hit columns */}
              {pts.map((p, idx) => {
                const cx = xForDate(p.date);
                return (
                  <rect
                    key={`hit-${p.date}`}
                    x={cx - 14}
                    y={padT}
                    width={28}
                    height={plotH}
                    fill="transparent"
                    className="cursor-pointer"
                    onMouseEnter={() => setHoverIdx(idx)}
                  />
                );
              })}
            </svg>

            {/* Interactive inspection bar right below the SVG */}
            <div className="mt-1 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-900/90 px-3 py-1.5 text-[11px] tabular-nums text-slate-300">
              {activeHover ? (
                <>
                  <span className="font-bold text-white">
                    {formatDateNY(activeHover.date)} {activeHover.isForecast ? '(Projected)' : '(Recorded)'}
                  </span>
                  <span>
                    Tank: <strong className="text-cyan-300">{activeHover.percent.toFixed(1)}%</strong> ({activeHover.gallons.toFixed(1)} gal)
                  </span>
                  <span>
                    Burn rate:{' '}
                    <strong className="text-fuchsia-300">
                      {activeHover.galPerDay !== null ? `${activeHover.galPerDay.toFixed(2)} gal/day` : '—'}
                    </strong>
                    {activeHover.dailyCost !== null ? ` (~${formatUSD(activeHover.dailyCost)}/day)` : ''}
                  </span>
                </>
              ) : (
                <>
                  <span className="text-slate-400">Hover over any date on the curve to inspect exact gallons &amp; burn rate</span>
                  <span>
                    1/4 tank: <strong className="text-amber-300">{report.quarterTankDateISO || '—'}</strong> · Zero:{' '}
                    <strong className="text-rose-300">{report.zeroTankDateISO || '—'}</strong>
                  </span>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Historical Usage for the Year */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="rounded-2xl border border-[#dcd8ce] bg-[#faf8f4] p-4 shadow-sm lg:col-span-7 dark:border-slate-800 dark:bg-slate-900/80">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-[#1a1917] dark:text-white">
                  {report.selectedYear} Monthly Consumption (vs {report.selectedYear - 1})
                </h3>
                <p className="text-[11px] text-[#6b675e] dark:text-slate-400">
                  Average gal/day &amp; estimated monthly gallons burned · amber dots show {report.selectedYear - 1} pace
                </p>
              </div>
              <select
                value={report.selectedYear}
                onChange={(e) => setSelectedYear(Number(e.target.value))}
                aria-label="Select historical year"
                className="rounded-lg border border-[#dcd8ce] bg-[#efece4] px-2.5 py-1 text-xs font-bold dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              >
                {report.availableYears.map((yr) => (
                  <option key={yr} value={yr}>{yr}</option>
                ))}
              </select>
            </div>

            <div className="mt-4 grid grid-cols-12 gap-1.5">
              {report.monthlyRows.map((m) => {
                const hPct = m.galPerDay !== null ? Math.max(8, (m.galPerDay / maxMonthlyRate) * 100) : 0;
                const prevDotPct =
                  m.priorYearGalPerDay !== null ? Math.max(6, Math.min(96, (m.priorYearGalPerDay / maxMonthlyRate) * 100)) : null;
                const isHover = hoverMonthIdx === m.monthIndex;
                return (
                  <div
                    key={m.monthIndex}
                    onMouseEnter={() => setHoverMonthIdx(m.monthIndex)}
                    onMouseLeave={() => setHoverMonthIdx(null)}
                    className="relative flex cursor-pointer flex-col items-center"
                  >
                    <span className="mb-1 text-[10px] font-bold tabular-nums text-[#3a3834] dark:text-slate-200">
                      {m.galPerDay !== null ? m.galPerDay.toFixed(1) : '—'}
                    </span>
                    <div className="relative flex h-36 w-full items-end overflow-hidden rounded-t-md bg-slate-200/70 dark:bg-slate-800/80">
                      {m.galPerDay !== null && (
                        <div
                          style={{ height: `${hPct}%` }}
                          className={`w-full rounded-t-md bg-gradient-to-b transition-all ${
                            isHover ? 'from-sky-300 to-cyan-500 brightness-110' : 'from-cyan-400 to-teal-700'
                          }`}
                        />
                      )}
                      {prevDotPct !== null && (
                        <span
                          style={{ bottom: `${prevDotPct}%` }}
                          className="pointer-events-none absolute left-1/2 h-2 w-2 -translate-x-1/2 translate-y-1/2 rounded-full border border-slate-900 bg-amber-400 shadow"
                          title={`${report.selectedYear - 1}: ${m.priorYearGalPerDay?.toFixed(1)} gal/day`}
                        />
                      )}
                    </div>
                    <span className="mt-1.5 text-[10px] font-medium text-[#5c5953] dark:text-slate-400">
                      {m.label}
                    </span>
                  </div>
                );
              })}
            </div>

            {hoverMonthIdx !== null && (() => {
              const row = report.monthlyRows.find((r) => r.monthIndex === hoverMonthIdx);
              if (!row) return null;
              return (
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-800/90 px-3 py-1.5 text-[11px] tabular-nums text-slate-200">
                  <span className="font-bold text-cyan-300">{row.label} {report.selectedYear}</span>
                  <span>
                    {row.galPerDay !== null ? `${row.galPerDay.toFixed(1)} gal/day (~${row.estMonthlyGallons} gal)` : 'Under 14 covered days'}
                    {row.estMonthlyCost !== null ? ` · ~${formatUSD(row.estMonthlyCost)}` : ''}
                  </span>
                  <span className="text-amber-300">
                    {report.selectedYear - 1}: {row.priorYearGalPerDay !== null ? `${row.priorYearGalPerDay.toFixed(1)} gal/day` : '—'}
                  </span>
                </div>
              );
            })()}
          </div>

          <div className="rounded-2xl border border-[#dcd8ce] bg-[#faf8f4] p-4 shadow-sm lg:col-span-5 dark:border-slate-800 dark:bg-slate-900/80">
            <h3 className="text-sm font-bold text-[#1a1917] dark:text-white">
              {report.selectedYear} Deliveries ({report.yearDeliveries.length})
            </h3>
            <p className="text-[11px] text-[#6b675e] dark:text-slate-400">
              {report.yearDeliveredGallons} gal total · {formatUSD(report.yearDeliveredCost)}
            </p>
            <div className="mt-3 max-h-48 overflow-y-auto rounded-xl border border-[#e3dfd4] dark:border-slate-800">
              {report.yearDeliveries.length === 0 ? (
                <div className="p-4 text-center text-xs text-[#6b675e] dark:text-slate-400">
                  No deliveries recorded in {report.selectedYear}.
                </div>
              ) : (
                <table className="spreadsheet-table w-full text-left text-xs tabular-nums">
                  <thead className="bg-[#edeae2] dark:bg-slate-800">
                    <tr>
                      <th className="p-2">Date</th>
                      <th className="p-2 text-right">Gal</th>
                      <th className="p-2 text-right">Price</th>
                      <th className="p-2 text-right">Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#e3dfd4] dark:divide-slate-800">
                    {report.yearDeliveries.map((d) => {
                      const total =
                        d.amount !== null && d.amount !== undefined ? d.amount : d.gallons * (d.price || 0);
                      return (
                        <tr key={d.id}>
                          <td className="p-2 font-semibold">{formatDateNY(d.date)}</td>
                          <td className="p-2 text-right">{d.gallons}</td>
                          <td className="p-2 text-right">{d.price ? formatUSD(d.price) : '—'}</td>
                          <td className="p-2 text-right">{total ? formatUSD(total) : '—'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      </div>
    </Modal>
  );
};
