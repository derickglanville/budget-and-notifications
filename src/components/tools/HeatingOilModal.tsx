import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  ChevronDown,
  ChevronRight,
  Flame,
  Plus,
  Trash2,
  Truck,
} from 'lucide-react';
import { useApp } from '../../context/AppContext.tsx';
import type { HomeHeatingOilState, OilDelivery, OilGaugeReading } from '../../types/index.ts';
import { formatDateNY } from '../../utils/dates.ts';
import { formatUSD, round2, toNum } from '../../utils/money.ts';
import { analyzeOilReadings, DEFAULT_TANK_CAPACITY, percentToGallons } from '../../utils/oilMath.ts';
import { Modal } from '../layout/Modal.tsx';

type OilTab =
  | 'overview'
  | 'readings'
  | 'deliveries'
  | 'prices'
  | 'price-changes'
  | 'efficiency'
  | 'siding'
  | 'boiler'
  | 'zones'
  | 'save-energy';

export const HeatingOilModal: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => {
  const { clientState, updateClientState, pushToast } = useApp();
  const [tab, setTab] = useState<OilTab>('overview');
  const [expandedWeatherIds, setExpandedWeatherIds] = useState<Record<string, boolean>>({});
  const [summaryCollapsed, setSummaryCollapsed] = useState(false);

  // Add reading / photo workflow state
  const [newReading, setNewReading] = useState({
    date: new Date().toISOString().slice(0, 10),
    time: '09:00',
    percent: 25,
    note: '',
    sourcePhoto: '',
  });
  const [photoPreviewUrl, setPhotoPreviewUrl] = useState<string | null>(null);

  // Add delivery state
  const [newDelivery, setNewDelivery] = useState({
    date: new Date().toISOString().slice(0, 10),
    gallons: 150,
    price: 4.5,
    company: 'Action Fuel',
    paidBy: 'Derick',
    levelNote: '',
    notes: '',
  });

  const oilState: HomeHeatingOilState = clientState?.homeHeatingOil || {
    capacity: DEFAULT_TANK_CAPACITY,
    deliveries: [],
    readings: [],
    weeklyEstimates: [],
    maintenance: [],
    heatingSystem: {},
    investment: {},
  };

  const analysis = useMemo(() => analyzeOilReadings(oilState), [oilState]);

  const handlePhotoSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const url = URL.createObjectURL(file);
    setPhotoPreviewUrl(url);
    setNewReading((prev) => ({
      ...prev,
      sourcePhoto: file.name,
      note: prev.note || `Gauge photo ${file.name}: verify narrow red tip position before saving.`,
    }));
  };

  const handleAddReading = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newReading.percent < 0 || newReading.percent > 100) return;
    const item: OilGaugeReading = {
      id: `oil-reading-${crypto.randomUUID()}`,
      date: newReading.date,
      time: newReading.time,
      percent: Number(newReading.percent),
      note: newReading.note,
      sourcePhoto: newReading.sourcePhoto || undefined,
      verified: true,
    };
    await updateClientState((prev) => ({
      ...prev,
      homeHeatingOil: {
        ...oilState,
        readings: [...oilState.readings, item],
      },
    }));
    setPhotoPreviewUrl(null);
    setNewReading({ date: new Date().toISOString().slice(0, 10), time: '09:00', percent: 25, note: '', sourcePhoto: '' });
    pushToast({ tone: 'success', title: 'Saved gauge reading', detail: `${item.percent}% (${percentToGallons(item.percent, oilState.capacity)} gal)` });
  };

  const handleDeleteReading = async (r: OilGaugeReading) => {
    if (!window.confirm(`Delete gauge reading on ${r.date} (${r.percent}%)?`)) return;
    await updateClientState((prev) => ({
      ...prev,
      homeHeatingOil: {
        ...oilState,
        readings: oilState.readings.filter((x) => x.id !== r.id),
      },
    }));
  };

  const handleAddDelivery = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newDelivery.gallons <= 0 || newDelivery.price < 0) return;
    const item: OilDelivery = {
      id: `oil-del-${crypto.randomUUID()}`,
      date: newDelivery.date,
      gallons: Number(newDelivery.gallons),
      price: Number(newDelivery.price),
      amount: round2(Number(newDelivery.gallons) * Number(newDelivery.price)),
      company: newDelivery.company,
      paidBy: newDelivery.paidBy,
      levelNote: newDelivery.levelNote,
      notes: newDelivery.notes,
    };
    await updateClientState((prev) => ({
      ...prev,
      homeHeatingOil: {
        ...oilState,
        deliveries: [...oilState.deliveries, item],
      },
    }));
    pushToast({ tone: 'success', title: 'Added oil delivery', detail: `${item.gallons} gal from ${item.company}` });
  };

  const handleDeleteDelivery = async (d: OilDelivery) => {
    if (!window.confirm(`Delete oil delivery on ${d.date} (${d.gallons} gal)?`)) return;
    await updateClientState((prev) => ({
      ...prev,
      homeHeatingOil: {
        ...oilState,
        deliveries: oilState.deliveries.filter((x) => x.id !== d.id),
      },
    }));
  };

  const deliveriesDesc = useMemo(
    () => [...(oilState.deliveries || [])].sort((a, b) => b.date.localeCompare(a.date)),
    [oilState.deliveries]
  );

  // Price history for Price Changes tab
  const pricePoints = useMemo(
    () => deliveriesDesc.filter((d) => toNum(d.price) > 0).slice(0, 20),
    [deliveriesDesc]
  );

  const tabs: { id: OilTab; label: string }[] = [
    { id: 'overview', label: 'Overview' },
    { id: 'readings', label: `Tank Readings (${oilState.readings.length})` },
    { id: 'deliveries', label: `Deliveries (${oilState.deliveries.length})` },
    { id: 'prices', label: 'Local Prices' },
    { id: 'price-changes', label: 'Price Changes' },
    { id: 'efficiency', label: 'Efficiency Review' },
    { id: 'siding', label: 'Siding Investment' },
    { id: 'boiler', label: 'Boiler Maintenance' },
    { id: 'zones', label: 'Heating System & Zones' },
    { id: 'save-energy', label: 'Save Energy' },
  ];

  // Cold-season readings (Sep-Apr) ascending for chart
  const chartReadings = useMemo(() => [...analysis.intervals].reverse(), [analysis.intervals]);

  // Simple projection assuming ~2.2 gal/day average cold-season use without future deliveries
  const avgBurnRate = 2.2;
  const daysTo25 = Math.max(
    0,
    Math.round((analysis.currentEstimatedGallons - analysis.capacity * 0.25) / avgBurnRate)
  );
  const daysTo20 = Math.max(
    0,
    Math.round((analysis.currentEstimatedGallons - analysis.capacity * 0.2) / avgBurnRate)
  );
  const daysToEmpty = Math.max(0, Math.round(analysis.currentEstimatedGallons / avgBurnRate));

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Home Heating Oil Tracker & Weather Analysis"
      subtitle={`${analysis.capacity}-gallon tank · Base 65°F HDD · Cold-season tracking (Sep–Apr)`}
      size="full"
      allowPopout
    >
      <div className="space-y-4">
        <div className="flex flex-wrap gap-1.5 border-b border-[#e3dfd4] pb-3 dark:border-slate-800">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`touch-target rounded-lg px-2.5 py-1.5 text-xs font-semibold ${
                tab === t.id
                  ? 'bg-[#1f7a4c] text-white'
                  : 'bg-[#edeae2] text-[#4a463f] hover:bg-[#e3dfd4] dark:bg-slate-800 dark:text-slate-300'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {tab === 'overview' && (
          <div className="space-y-4">
            <div className="rounded-xl border border-[#e3dfd4] bg-[#efece4] p-3 dark:border-slate-800 dark:bg-slate-800/40">
              <button
                type="button"
                onClick={() => setSummaryCollapsed((c) => !c)}
                className="flex w-full items-center justify-between text-sm font-bold"
              >
                <span className="flex items-center gap-2">
                  {summaryCollapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                  Tank Estimate &amp; Gauge Summary
                </span>
                <span className="text-xs font-normal text-[#6b675e]">
                  {analysis.currentEstimatedPercent.toFixed(1)}% ({analysis.currentEstimatedGallons.toFixed(1)} / {analysis.capacity} gal)
                </span>
              </button>

              {!summaryCollapsed && (
                <div className="mt-3 grid grid-cols-1 gap-4 md:grid-cols-3">
                  {/* Visual Gauge */}
                  <div className="flex items-center gap-4 rounded-xl border border-[#e3dfd4] bg-[#faf8f4] p-4 dark:border-slate-700 dark:bg-slate-900">
                    <div className="relative h-28 w-14 overflow-hidden rounded-lg border-2 border-slate-400 bg-[#edeae2] dark:bg-slate-800">
                      <div
                        className={`absolute bottom-0 left-0 right-0 transition-all ${
                          analysis.currentEstimatedPercent < 25 ? 'bg-rose-500' : 'bg-amber-500'
                        }`}
                        style={{ height: `${Math.min(100, Math.max(0, analysis.currentEstimatedPercent))}%` }}
                      />
                      <div className="absolute bottom-[25%] left-0 right-0 border-t border-dashed border-rose-700" title="25% Reserve" />
                    </div>
                    <div className="space-y-1 text-xs">
                      <div className="text-2xl font-bold tabular-nums">{analysis.currentEstimatedPercent.toFixed(1)}%</div>
                      <div className="font-semibold tabular-nums">
                        {analysis.currentEstimatedGallons.toFixed(1)} gal remaining
                      </div>
                      <div className="text-[11px] text-[#6b675e]">
                        {analysis.isProjectedFromDelivery
                          ? 'Derived from latest verified reading + subsequent delivery (not a fresh physical reading)'
                          : `Latest physical reading: ${analysis.latestReading ? `${formatDateNY(analysis.latestReading.date)} ${analysis.latestReading.time}` : '—'}`}
                      </div>
                    </div>
                  </div>

                  {/* Latest Delivery & YTD */}
                  <div className="space-y-2 rounded-xl border border-[#e3dfd4] bg-[#faf8f4] p-4 text-xs dark:border-slate-700 dark:bg-slate-900">
                    <div className="font-bold text-[#4a463f] dark:text-slate-200">Latest Delivery &amp; YTD</div>
                    {analysis.latestDelivery ? (
                      <>
                        <div>
                          Date: <strong>{formatDateNY(analysis.latestDelivery.date)}</strong> ·{' '}
                          <strong>{analysis.latestDelivery.gallons} gal</strong>
                        </div>
                        <div>Vendor: {analysis.latestDelivery.company || 'Not specified'}</div>
                      </>
                    ) : (
                      <div>No deliveries recorded</div>
                    )}
                    <div className="border-t border-[#e3dfd4] pt-2 dark:border-slate-800">
                      YTD Delivered: <strong>{analysis.ytdDeliveredGallons} gal</strong> ({formatUSD(analysis.ytdDeliveredCost)})
                    </div>
                  </div>

                  {/* Cold-Season Projection */}
                  <div className="space-y-2 rounded-xl border border-[#e3dfd4] bg-[#faf8f4] p-4 text-xs dark:border-slate-700 dark:bg-slate-900">
                    <div className="font-bold text-[#4a463f] dark:text-slate-200">Cold-Season Tank Projection</div>
                    <div>25% Reserve ({(analysis.capacity * 0.25).toFixed(1)} gal): ~<strong>{daysTo25} days</strong></div>
                    <div>20% Low ({(analysis.capacity * 0.2).toFixed(1)} gal): ~<strong>{daysTo20} days</strong></div>
                    <div>Empty Threshold: ~<strong>{daysToEmpty} days</strong></div>
                    <p className="text-[10px] text-[#6b675e]">
                      Assumes ~{avgBurnRate} gal/day seasonal burn without future deliveries; weather/HDD varies actual use.
                    </p>
                  </div>
                </div>
              )}
            </div>

            {/* Cold-Season Usage Chart */}
            <div className="rounded-xl border border-[#dcd8ce] bg-gradient-to-b from-[#faf8f4] to-[#f1ede3] p-4 shadow-sm dark:border-slate-700/80 dark:from-slate-900 dark:to-slate-950">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-bold">Cold-Season Gauge &amp; Interval Usage (Sep–Apr)</h3>
                <div className="flex items-center gap-3 text-[11px]">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-amber-600 dark:text-amber-300">
                    <span className="h-2.5 w-2.5 rounded-full bg-orange-500 shadow-[0_0_8px_#f97316]" />
                    Tank Level (%)
                  </span>
                  <span className="inline-flex items-center gap-1.5 font-semibold text-rose-600 dark:text-rose-400">
                    <span className="inline-block h-0.5 w-4 border-t-2 border-dashed border-rose-500" />
                    25% Reserve
                  </span>
                </div>
              </div>
              <svg viewBox="0 0 720 200" className="mt-2 h-48 w-full select-none" role="img" aria-label="Home heating oil gauge level chart">
                <defs>
                  <linearGradient id="oilTankGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#f97316" stopOpacity="0.38" />
                    <stop offset="70%" stopColor="#fbbf24" stopOpacity="0.1" />
                    <stop offset="100%" stopColor="#fbbf24" stopOpacity="0.01" />
                  </linearGradient>
                  <filter id="oilLineGlow" x="-10%" y="-20%" width="120%" height="140%">
                    <feDropShadow dx="0" dy="2" stdDeviation="2.5" floodColor="#f97316" floodOpacity="0.35" />
                  </filter>
                </defs>
                {[0, 25, 50, 75, 100].map((pct) => {
                  const y = 165 - (pct / 100) * 140;
                  const isReserve = pct === 25;
                  return (
                    <g key={pct}>
                      <line
                        x1="46"
                        y1={y}
                        x2="690"
                        y2={y}
                        stroke={isReserve ? '#f43f5e' : 'currentColor'}
                        strokeDasharray={isReserve ? '5 4' : pct === 0 ? undefined : '3 4'}
                        className={isReserve ? '' : pct === 0 ? 'text-slate-400/70 dark:text-slate-600' : 'text-slate-300/60 dark:text-slate-700/70'}
                      />
                      <text
                        x="38"
                        y={y + 3.5}
                        textAnchor="end"
                        fontSize="10"
                        fontWeight={isReserve ? '700' : '500'}
                        fill={isReserve ? '#f43f5e' : 'currentColor'}
                        className={isReserve ? '' : 'text-[#6b675e] dark:text-slate-400 tabular-nums'}
                      >
                        {pct}%
                      </text>
                    </g>
                  );
                })}
                {chartReadings.length > 1 && (() => {
                  const pts = chartReadings.map((item, i) => ({
                    x: 56 + (i / Math.max(1, chartReadings.length - 1)) * 620,
                    y: 165 - (Math.min(100, item.reading.percent) / 100) * 140,
                  }));
                  const lineCoords = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
                  const areaD = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)} ${pts
                    .slice(1)
                    .map((p) => `L ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
                    .join(' ')} L ${pts[pts.length - 1].x.toFixed(1)} 165 L ${pts[0].x.toFixed(1)} 165 Z`;
                  return (
                    <>
                      <path d={areaD} fill="url(#oilTankGrad)" />
                      <polyline
                        fill="none"
                        stroke="#f97316"
                        strokeWidth="3.2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        filter="url(#oilLineGlow)"
                        points={lineCoords}
                      />
                    </>
                  );
                })()}
                {chartReadings.map((item, i) => {
                  const x = 56 + (i / Math.max(1, chartReadings.length - 1)) * 620;
                  const y = 165 - (Math.min(100, item.reading.percent) / 100) * 140;
                  const step = Math.max(1, Math.ceil(chartReadings.length / 8));
                  return (
                    <g key={item.reading.id}>
                      {item.isAnomaly && <circle cx={x} cy={y} r="9" fill="#f43f5e" fillOpacity="0.25" />}
                      <circle
                        cx={x}
                        cy={y}
                        r={item.isAnomaly ? 5.5 : 4}
                        fill={item.isAnomaly ? '#f43f5e' : '#fb923c'}
                        stroke="#0f172a"
                        strokeWidth="1.3"
                      >
                        <title>{`${item.reading.date}: ${item.reading.percent}% (${item.estimatedGallons} gal)${item.gallonsUsed !== null ? ` · Used ${item.gallonsUsed} gal` : ''}`}</title>
                      </circle>
                      {(i === 0 || i === chartReadings.length - 1 || i % step === 0) && (
                        <text
                          x={x}
                          y="185"
                          textAnchor={i === 0 ? 'start' : i === chartReadings.length - 1 ? 'end' : 'middle'}
                          fontSize="10"
                          fill="currentColor"
                          className="text-[#6b675e] dark:text-slate-400 tabular-nums"
                        >
                          {item.reading.date.slice(5)}
                        </text>
                      )}
                    </g>
                  );
                })}
              </svg>
            </div>
          </div>
        )}

        {tab === 'readings' && (
          <div className="space-y-4">
            {/* Photo Workflow & Add Reading */}
            <form onSubmit={handleAddReading} className="space-y-3 rounded-xl border border-[#e3dfd4] bg-[#efece4] p-4 dark:border-slate-800 dark:bg-slate-800/50">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="flex items-center gap-2 text-sm font-bold">
                  <Camera className="h-4 w-4 text-[#1f7a4c]" />
                  Add Gauge Reading / Photo Verification
                </h3>
                <label className="touch-target inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-3 py-1.5 text-xs font-semibold dark:border-slate-700 dark:bg-slate-900">
                  <Camera className="h-3.5 w-3.5" />
                  Select Gauge Photo
                  <input type="file" accept="image/*" onChange={handlePhotoSelect} className="hidden" />
                </label>
              </div>

              {photoPreviewUrl && (
                <div className="flex flex-wrap items-center gap-4 rounded-xl border border-[#a7f3d0] bg-[#faf8f4] p-3 dark:border-teal-800 dark:bg-slate-900">
                  <img src={photoPreviewUrl} alt="Gauge preview" className="h-28 w-28 rounded-lg object-cover" />
                  <div className="text-xs text-[#5c5953] dark:text-slate-300">
                    <p className="font-semibold">Verify narrow tip of red needle before saving:</p>
                    <p>Selected file: {newReading.sourcePhoto}</p>
                    <p>Calculated volume: <strong>{percentToGallons(newReading.percent, oilState.capacity)} gal</strong></p>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
                <input
                  type="date"
                  required
                  value={newReading.date}
                  onChange={(e) => setNewReading({ ...newReading, date: e.target.value })}
                  className="rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
                <input
                  type="time"
                  value={newReading.time}
                  onChange={(e) => setNewReading({ ...newReading, time: e.target.value })}
                  className="rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
                <input
                  type="number"
                  step="0.1"
                  min={0}
                  max={100}
                  required
                  value={newReading.percent}
                  onChange={(e) => setNewReading({ ...newReading, percent: Number(e.target.value) })}
                  placeholder="Gauge %"
                  className="rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
                <input
                  value={newReading.note}
                  onChange={(e) => setNewReading({ ...newReading, note: e.target.value })}
                  placeholder="Gauge note..."
                  className="col-span-2 rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1.5 text-xs sm:col-span-1 dark:border-slate-700 dark:bg-slate-900"
                />
                <button type="submit" className="touch-target rounded-lg bg-[#1f7a4c] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#17613b]">
                  + Save Reading
                </button>
              </div>
            </form>

            {/* Readings Grid */}
            <div className="overflow-x-auto rounded-xl border border-[#e3dfd4] dark:border-slate-800">
              <table className="spreadsheet-table text-left text-xs">
                <thead className="bg-[#edeae2] dark:bg-slate-800">
                  <tr>
                    <th className="p-2.5">Date / Time</th>
                    <th className="p-2.5 text-right">Gauge %</th>
                    <th className="p-2.5 text-right">Est. Gal</th>
                    <th className="p-2.5 text-right">Used (Gal)</th>
                    <th className="p-2.5 text-right">Days</th>
                    <th className="p-2.5 text-right">Avg HDD / Temp</th>
                    <th className="p-2.5">Note &amp; Anomaly Analysis</th>
                    <th className="p-2.5 text-center">Delete</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#e3dfd4] dark:divide-slate-800 tabular-nums">
                  {analysis.intervals.map((item) => (
                    <React.Fragment key={item.reading.id}>
                      <tr className={item.isAnomaly ? 'bg-rose-50/50 dark:bg-rose-950/20' : ''}>
                        <td className="whitespace-nowrap p-2.5 font-semibold">
                          {formatDateNY(item.reading.date)} {item.reading.time}
                        </td>
                        <td className="p-2.5 text-right">{item.reading.percent}%</td>
                        <td className="p-2.5 text-right">{item.estimatedGallons.toFixed(1)}</td>
                        <td className="p-2.5 text-right font-semibold">
                          {item.gallonsUsed !== null ? `${item.gallonsUsed.toFixed(1)} gal` : '—'}
                        </td>
                        <td className="p-2.5 text-right">{item.elapsedDays ?? '—'}</td>
                        <td className="p-2.5 text-right">
                          {item.avgHDD !== null ? (
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedWeatherIds((p) => ({ ...p, [item.reading.id]: !p[item.reading.id] }))
                              }
                              className="font-semibold text-rose-600 underline"
                            >
                              {item.avgHDD} HDD / {item.avgTempF}°F ({item.weatherCoverageDays}d)
                            </button>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="max-w-md p-2.5">
                          <div>{item.reading.note}</div>
                          {item.isAnomaly && (
                            <div className="mt-1 flex items-start gap-1 text-[11px] font-medium text-rose-700 dark:text-rose-300">
                              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                              <span>{item.anomalyReason}</span>
                            </div>
                          )}
                        </td>
                        <td className="p-2.5 text-center">
                          <button
                            type="button"
                            onClick={() => handleDeleteReading(item.reading)}
                            className="rounded p-1 text-rose-600 hover:bg-rose-50"
                            aria-label="Delete reading"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                      {expandedWeatherIds[item.reading.id] && item.weatherTiles.length > 0 && (
                        <tr>
                          <td colSpan={8} className="bg-[#efece4] p-2.5 dark:bg-slate-800/50">
                            <div className="flex flex-wrap gap-1.5">
                              {item.weatherTiles.map((wt) => (
                                <div key={wt.date} className="rounded border border-[#e3dfd4] bg-[#faf8f4] px-2 py-1 text-[10px] dark:border-slate-700 dark:bg-slate-900">
                                  <div>{wt.date.slice(5)}</div>
                                  <div className="font-bold text-rose-600">{wt.hdd} HDD ({wt.meanTempF}°F)</div>
                                </div>
                              ))}
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'deliveries' && (
          <div className="space-y-4">
            <form onSubmit={handleAddDelivery} className="grid grid-cols-2 gap-2.5 rounded-xl border border-[#e3dfd4] bg-[#efece4] p-4 sm:grid-cols-6 dark:border-slate-800 dark:bg-slate-800/50">
              <input
                type="date"
                required
                value={newDelivery.date}
                onChange={(e) => setNewDelivery({ ...newDelivery, date: e.target.value })}
                className="rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
              />
              <input
                type="number"
                step="0.1"
                min={1}
                required
                value={newDelivery.gallons}
                onChange={(e) => setNewDelivery({ ...newDelivery, gallons: Number(e.target.value) })}
                placeholder="Gallons"
                className="rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
              />
              <input
                type="number"
                step="0.01"
                min={0}
                required
                value={newDelivery.price}
                onChange={(e) => setNewDelivery({ ...newDelivery, price: Number(e.target.value) })}
                placeholder="$/gal"
                className="rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
              />
              <input
                value={newDelivery.company}
                onChange={(e) => setNewDelivery({ ...newDelivery, company: e.target.value })}
                placeholder="Vendor"
                className="rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
              />
              <input
                value={newDelivery.levelNote}
                onChange={(e) => setNewDelivery({ ...newDelivery, levelNote: e.target.value })}
                placeholder="Level note"
                className="rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
              />
              <button type="submit" className="touch-target inline-flex items-center justify-center gap-1 rounded-lg bg-[#1f7a4c] px-3 py-1.5 text-xs font-semibold text-white">
                <Plus className="h-3.5 w-3.5" />
                Add Delivery
              </button>
            </form>

            <div className="overflow-x-auto rounded-xl border border-[#e3dfd4] dark:border-slate-800">
              <table className="spreadsheet-table text-left text-xs">
                <thead className="bg-[#edeae2] dark:bg-slate-800">
                  <tr>
                    <th className="p-2.5">Date</th>
                    <th className="p-2.5">Vendor</th>
                    <th className="p-2.5 text-right">Gallons</th>
                    <th className="p-2.5 text-right">Price/Gal</th>
                    <th className="p-2.5 text-right">Total Cost</th>
                    <th className="p-2.5">Paid By</th>
                    <th className="p-2.5">Level Note</th>
                    <th className="p-2.5 text-center">Del</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#e3dfd4] dark:divide-slate-800 tabular-nums">
                  {deliveriesDesc.map((d) => (
                    <tr key={d.id}>
                      <td className="p-2.5 font-semibold">{formatDateNY(d.date)}</td>
                      <td className="p-2.5">{d.company || '—'}</td>
                      <td className="p-2.5 text-right">{d.gallons}</td>
                      <td className="p-2.5 text-right">{d.price ? formatUSD(d.price) : '—'}</td>
                      <td className="p-2.5 text-right font-semibold">
                        {d.amount !== null && d.amount !== undefined
                          ? formatUSD(d.amount)
                          : d.price
                          ? formatUSD(d.gallons * d.price)
                          : '—'}
                      </td>
                      <td className="p-2.5">{d.paidBy || '—'}</td>
                      <td className="p-2.5">{d.levelNote || d.notes || '—'}</td>
                      <td className="p-2.5 text-center">
                        <button type="button" onClick={() => handleDeleteDelivery(d)} className="text-rose-600">
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {(tab === 'prices' || tab === 'price-changes') && (
          <div className="space-y-3">
            <h3 className="text-sm font-bold">Historical Delivery Prices (Newest First)</h3>
            <div className="overflow-x-auto rounded-xl border border-[#e3dfd4] dark:border-slate-800">
              <table className="spreadsheet-table text-left text-xs">
                <thead className="bg-[#edeae2] dark:bg-slate-800">
                  <tr>
                    <th className="p-2.5">Date</th>
                    <th className="p-2.5">Vendor</th>
                    <th className="p-2.5 text-right">Price/Gal</th>
                    <th className="p-2.5 text-right">Delta vs Prior</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#e3dfd4] dark:divide-slate-800 tabular-nums">
                  {pricePoints.map((p, idx) => {
                    const prev = pricePoints[idx + 1];
                    const delta = prev ? round2(p.price - prev.price) : 0;
                    return (
                      <tr key={p.id}>
                        <td className="p-2.5">{formatDateNY(p.date)}</td>
                        <td className="p-2.5">{p.company || 'Local Supplier'}</td>
                        <td className="p-2.5 text-right font-semibold">{formatUSD(p.price)}</td>
                        <td className={`p-2.5 text-right ${delta > 0 ? 'text-rose-600' : delta < 0 ? 'text-emerald-600' : ''}`}>
                          {prev ? (delta > 0 ? `+${formatUSD(delta)}` : formatUSD(delta)) : '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {['efficiency', 'siding', 'boiler', 'zones', 'save-energy'].includes(tab) && (
          <div className="rounded-xl border border-[#e3dfd4] bg-[#efece4] p-4 text-sm dark:border-slate-800 dark:bg-slate-800/40">
            <h3 className="font-bold capitalize">{tab.replace('-', ' ')}</h3>
            <p className="mt-1 text-xs text-[#5c5953] dark:text-slate-300">
              {tab === 'siding' &&
                'Tracks Power Siding investment ($49,145.93 Green Sky loan) against winter HDD heating-oil reductions.'}
              {tab === 'efficiency' &&
                'Compares gallons per HDD across heating seasons (2014–2026 deliveries) to spot burner efficiency drift.'}
              {tab === 'boiler' &&
                'Log annual boiler tune-ups, nozzle/filter replacements, and stack temperature checks.'}
              {tab === 'zones' &&
                'Configure thermostat zones, setback schedules, and baseboard/radiator balancing notes.'}
              {tab === 'save-energy' &&
                'Action checklist: 65°F night setback, bleed baseboard air, inspect weatherstripping, verify gauge float.'}
            </p>
          </div>
        )}
      </div>
    </Modal>
  );
};
