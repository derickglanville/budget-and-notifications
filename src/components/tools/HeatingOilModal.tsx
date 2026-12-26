import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  FolderOpen,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { useApp } from '../../context/AppContext.tsx';
import { fetchOilLocalPrices, type OilLocalPricesResponse } from '../../services/api.ts';
import type { HomeHeatingOilState, OilDelivery, OilGaugeReading } from '../../types/index.ts';
import { formatDateNY, getTodayNY } from '../../utils/dates.ts';
import { formatUSD, round2, toNum } from '../../utils/money.ts';
import {
  analyzeGaugeZoneProgression,
  analyzeOilReadings,
  buildGaugeCycleSnapshots,
  computeAnnualDeliveries,
  computeLiveGaugeProjection,
  computeMonthlyUseEstimates,
  computeOilUseIntervals7Day,
  DEFAULT_TANK_CAPACITY,
  describeDialReading,
  percentToGallons,
  UNIVERSAL_GAUGE_FRACTIONS,
} from '../../utils/oilMath.ts';
import type { OilUse7DayBar } from '../../utils/oilMath.ts';
import { Modal } from '../layout/Modal.tsx';
import { TankProjectionModal } from './TankProjectionModal.tsx';

const DEFAULT_GAUGE_PHOTO_FOLDER = 'C:\\Software Developement\\ChatGPT Codex\\Patrick Glanville\\Home Heating Oil\\Tank Level';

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
  const { clientState, updateClientState, syncLatest, pushToast } = useApp();
  const [tab, setTab] = useState<OilTab>('overview');
  const [expandedWeatherIds, setExpandedWeatherIds] = useState<Record<string, boolean>>({});
  const [summaryCollapsed, setSummaryCollapsed] = useState(false);
  const [gaugeHistoryOffset, setGaugeHistoryOffset] = useState(0); // 0 = live historical-burn estimate, 1..N = prior saved readings
  const [selectedMonthlyYear, setSelectedMonthlyYear] = useState<number | undefined>(undefined);
  const [refreshing, setRefreshing] = useState(false);
  const [localPrices, setLocalPrices] = useState<OilLocalPricesResponse | null>(null);
  const [loadingPrices, setLoadingPrices] = useState(false);
  const [calcRateSource, setCalcRateSource] = useState<'nyserda' | 'homeheat'>('nyserda');
  const [editingFolder, setEditingFolder] = useState(false);
  const [folderInput, setFolderInput] = useState('');
  const [copiedFolder, setCopiedFolder] = useState(false);
  const [projectionModalOpen, setProjectionModalOpen] = useState(false);
  const [editingDelivery, setEditingDelivery] = useState<{
    id: string;
    date: string;
    gallons: string;
    price: string;
    amount: string;
    amountManual: boolean;
    company: string;
    paidBy: string;
    levelNote: string;
    notes: string;
  } | null>(null);
  const [editingReading, setEditingReading] = useState<{
    id: string;
    date: string;
    time: string;
    percent: number;
    note: string;
    sourcePhoto: string;
  } | null>(null);
  const [pendingDelete, setPendingDelete] = useState<
    | { kind: 'delivery'; item: OilDelivery }
    | { kind: 'reading'; item: OilGaugeReading }
    | null
  >(null);
  const [hoveredBarTip, setHoveredBarTip] = useState<{
    bar: OilUse7DayBar;
    x: number;
    yTop: number;
    yBottom: number;
  } | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);

  const loadLocalPrices = async (forceRefresh = false) => {
    setLoadingPrices(true);
    try {
      const data = await fetchOilLocalPrices(forceRefresh);
      setLocalPrices(data);
      if (forceRefresh) {
        pushToast({
          tone: data.nyserda.live || data.homeHeat.live ? 'success' : 'info',
          title: 'Local oil prices updated',
          detail: `NYSERDA ${formatUSD(data.nyserda.price)}/gal (${data.nyserda.date})${data.homeHeat.suppliers[0] ? ` · HomeHeat lowest ${formatUSD(data.homeHeat.suppliers[0].price)}/gal` : ''}`,
        });
      }
    } catch {
      // ignore; UI retains existing or fallback state
    } finally {
      setLoadingPrices(false);
    }
  };

  useEffect(() => {
    if (open && tab === 'prices' && !localPrices) {
      loadLocalPrices(false);
    }
  }, [open, tab]);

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
  const todayISO = getTodayNY();
  const currentYearNum = Number(todayISO.slice(0, 4));
  const liveProjection = useMemo(
    () => computeLiveGaugeProjection(oilState, analysis, todayISO),
    [oilState, analysis, todayISO]
  );
  const use7DayChart = useMemo(
    () => computeOilUseIntervals7Day(analysis.intervals, 6),
    [analysis.intervals]
  );
  const monthlyUse = useMemo(
    () => computeMonthlyUseEstimates(oilState.deliveries || [], selectedMonthlyYear),
    [oilState.deliveries, selectedMonthlyYear]
  );
  const annualDeliveries = useMemo(
    () => computeAnnualDeliveries(oilState.deliveries || [], currentYearNum),
    [oilState.deliveries, currentYearNum]
  );
  const zoneProgression = useMemo(
    () => analyzeGaugeZoneProgression(analysis.intervals),
    [analysis.intervals]
  );
  const gaugePhotoFolder = String(
    (oilState.heatingSystem as Record<string, unknown> | undefined)?.gaugePhotoFolder || DEFAULT_GAUGE_PHOTO_FOLDER
  );

  const handleSaveFolderPath = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = folderInput.trim() || DEFAULT_GAUGE_PHOTO_FOLDER;
    await updateClientState((prev) => ({
      ...prev,
      homeHeatingOil: {
        ...oilState,
        heatingSystem: {
          ...(oilState.heatingSystem || {}),
          gaugePhotoFolder: trimmed,
        },
      },
    }));
    setEditingFolder(false);
    pushToast({ tone: 'success', title: 'Saved gauge folder path', detail: trimmed });
  };

  // Ordered gauge snapshots newest-first (live estimate + all historical physical readings)
  const gaugeSnapshots = useMemo(
    () => buildGaugeCycleSnapshots(oilState.readings || [], analysis.capacity, liveProjection, todayISO),
    [oilState.readings, analysis.capacity, liveProjection, todayISO]
  );
  const clampedOffset =
    gaugeSnapshots.length > 0 ? ((gaugeHistoryOffset % gaugeSnapshots.length) + gaugeSnapshots.length) % gaugeSnapshots.length : 0;
  const activeSnapshot = gaugeSnapshots[clampedOffset] || null;
  const selectedHistoricalReading = activeSnapshot && !activeSnapshot.isLive ? activeSnapshot : null;
  const displayGallons = activeSnapshot ? activeSnapshot.gallons : liveProjection.estimatedGallons;
  const displayPercent = activeSnapshot ? activeSnapshot.percent : liveProjection.estimatedPercent;

  const handleRefreshReadings = async () => {
    setRefreshing(true);
    try {
      await syncLatest();
      setGaugeHistoryOffset(0);
      pushToast({ tone: 'success', title: 'Tank readings refreshed', detail: 'Synced latest oil readings & deliveries.' });
    } catch {
      pushToast({ tone: 'info', title: 'Local tank data active', detail: 'Using locally stored Home Heating Oil records.' });
    } finally {
      setRefreshing(false);
    }
  };

  const handlePhotoSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const url = URL.createObjectURL(file);
    setPhotoPreviewUrl(url);
    const suggestedPct = round2(liveProjection.estimatedPercent || newReading.percent || 50);
    const dialSummary = describeDialReading(suggestedPct, analysis.capacity);
    const fileDate = file.lastModified ? new Date(file.lastModified).toISOString().slice(0, 10) : todayISO;
    setNewReading((prev) => ({
      ...prev,
      date: fileDate,
      percent: suggestedPct,
      sourcePhoto: file.name,
      note: prev.note || `Gauge photo ${file.name}: ${dialSummary.summaryText}`,
    }));
  };

  const handleAddReading = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newReading.percent < 0 || newReading.percent > 100) return;
    const pct = round2(Number(newReading.percent));
    const item: OilGaugeReading = {
      id: `oil-reading-${crypto.randomUUID()}`,
      date: newReading.date,
      time: newReading.time,
      percent: pct,
      note: newReading.note.trim() || describeDialReading(pct, analysis.capacity).summaryText,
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
    setNewReading({
      date: getTodayNY(),
      time: '09:00',
      percent: pct,
      note: '',
      sourcePhoto: '',
    });
    pushToast({ tone: 'success', title: 'Saved gauge reading', detail: `${item.percent}% (${percentToGallons(item.percent, oilState.capacity)} gal)` });
  };

  const handleConfirmDelete = async () => {
    if (!pendingDelete) return;
    if (pendingDelete.kind === 'reading') {
      const target = pendingDelete.item;
      await updateClientState((prev) => {
        const currentOil = prev.homeHeatingOil || oilState;
        return {
          ...prev,
          homeHeatingOil: {
            ...currentOil,
            readings: currentOil.readings.filter((x) => x.id !== target.id),
          },
        };
      });
      setPendingDelete(null);
      pushToast({
        tone: 'info',
        title: 'Deleted tank reading',
        detail: `${formatDateNY(target.date)} · ${target.percent}%`,
      });
      return;
    }

    const target = pendingDelete.item;
    await updateClientState((prev) => {
      const currentOil = prev.homeHeatingOil || oilState;
      return {
        ...prev,
        homeHeatingOil: {
          ...currentOil,
          deliveries: currentOil.deliveries.filter((x) => x.id !== target.id),
        },
      };
    });
    setPendingDelete(null);
    pushToast({
      tone: 'info',
      title: 'Deleted oil delivery',
      detail: `${formatDateNY(target.date)} · ${target.gallons} gal`,
    });
  };

  const openEditReading = (r: OilGaugeReading) => {
    setEditingReading({
      id: r.id,
      date: r.date,
      time: r.time || '09:00',
      percent: Number(r.percent),
      note: r.note || '',
      sourcePhoto: r.sourcePhoto || '',
    });
  };

  const handleSaveReadingEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingReading) return;
    if (editingReading.percent < 0 || editingReading.percent > 100) return;
    const pct = round2(Number(editingReading.percent));
    await updateClientState((prev) => {
      const currentOil = prev.homeHeatingOil || oilState;
      return {
        ...prev,
        homeHeatingOil: {
          ...currentOil,
          readings: currentOil.readings.map((r) =>
            r.id === editingReading.id
              ? {
                  ...r,
                  date: editingReading.date,
                  time: editingReading.time,
                  percent: pct,
                  note: editingReading.note.trim() || describeDialReading(pct, analysis.capacity).summaryText,
                  sourcePhoto: editingReading.sourcePhoto.trim() || undefined,
                }
              : r
          ),
        },
      };
    });
    pushToast({
      tone: 'success',
      title: 'Updated tank reading',
      detail: `${formatDateNY(editingReading.date)} · ${pct}%`,
    });
    setEditingReading(null);
  };

  const openEditDelivery = (d: OilDelivery) => {
    const gal = toNum(d.gallons);
    const price = toNum(d.price);
    const computed = gal > 0 && price > 0 ? round2(gal * price) : 0;
    const hasExplicitAmount = d.amount !== null && d.amount !== undefined && toNum(d.amount) > 0;
    const amountVal = hasExplicitAmount ? round2(toNum(d.amount)) : computed;
    const amountManual =
      hasExplicitAmount && computed > 0 && Math.abs(amountVal - computed) > 0.02;

    setEditingDelivery({
      id: d.id,
      date: d.date,
      gallons: gal > 0 ? String(gal) : '',
      price: price > 0 ? String(price) : '',
      amount: amountVal > 0 ? String(amountVal) : '',
      amountManual,
      company: d.company || '',
      paidBy: d.paidBy || '',
      levelNote: d.levelNote || '',
      notes: d.notes || '',
    });
  };

  const handleSaveDeliveryEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingDelivery) return;
    const gallons = Number(editingDelivery.gallons);
    const price = Number(editingDelivery.price || 0);
    if (!editingDelivery.date || !Number.isFinite(gallons) || gallons <= 0 || !Number.isFinite(price) || price < 0) {
      return;
    }
    const rawAmount = editingDelivery.amount.trim();
    const parsedAmount = rawAmount !== '' ? Number(rawAmount) : price > 0 ? round2(gallons * price) : null;
    const finalAmount =
      parsedAmount !== null && Number.isFinite(parsedAmount) && parsedAmount > 0 ? round2(parsedAmount) : null;

    await updateClientState((prev) => {
      const currentOil = prev.homeHeatingOil || oilState;
      return {
        ...prev,
        homeHeatingOil: {
          ...currentOil,
          deliveries: currentOil.deliveries.map((d) =>
            d.id === editingDelivery.id
              ? {
                  ...d,
                  date: editingDelivery.date,
                  gallons,
                  price,
                  amount: finalAmount,
                  company: editingDelivery.company.trim(),
                  paidBy: editingDelivery.paidBy.trim(),
                  levelNote: editingDelivery.levelNote.trim(),
                  notes: editingDelivery.notes.trim(),
                }
              : d
          ),
        },
      };
    });
    pushToast({
      tone: 'success',
      title: 'Updated oil delivery',
      detail: `${formatDateNY(editingDelivery.date)} · ${gallons} gal${editingDelivery.company.trim() ? ` (${editingDelivery.company.trim()})` : ''}`,
    });
    setEditingDelivery(null);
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
    await updateClientState((prev) => {
      const currentOil = prev.homeHeatingOil || oilState;
      return {
        ...prev,
        homeHeatingOil: {
          ...currentOil,
          deliveries: [...currentOil.deliveries, item],
        },
      };
    });
    pushToast({ tone: 'success', title: 'Added oil delivery', detail: `${item.gallons} gal from ${item.company}` });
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
    { id: 'prices', label: 'Local Prices' },
    { id: 'price-changes', label: 'Price Changes' },
    { id: 'efficiency', label: 'Efficiency Review' },
    { id: 'siding', label: 'Siding Investment' },
    { id: 'deliveries', label: `Deliveries (${oilState.deliveries.length})` },
    { id: 'readings', label: `Tank Readings (${oilState.readings.length})` },
    { id: 'boiler', label: 'Boiler Maintenance' },
    { id: 'zones', label: 'Heating System & Zones' },
    { id: 'save-energy', label: 'Save Energy' },
  ];

  // Dial SVG arc geometry for semi-circular fuel tank gauge (-180 deg = E, 0 deg = F)
  const dialR = 54;
  const dialCx = 80;
  const dialCy = 76;
  const polar = (pct: number, r = dialR) => {
    const clamped = Math.max(0, Math.min(100, pct));
    const rad = Math.PI - (clamped / 100) * Math.PI;
    return {
      x: dialCx + r * Math.cos(rad),
      y: dialCy - r * Math.sin(rad),
    };
  };
  const arcPath = (fromPct: number, toPct: number, r = dialR) => {
    const p1 = polar(fromPct, r);
    const p2 = polar(toPct, r);
    return `M ${p1.x.toFixed(2)} ${p1.y.toFixed(2)} A ${r} ${r} 0 0 1 ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
  };
  const needleTip = polar(displayPercent, dialR - 6);
  const reserveEnd = Math.min(displayPercent, 25);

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
        {/* Top Tab Navigation & Quick Actions */}
        <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[#e3dfd4] pb-3 dark:border-slate-800">
          <div className="flex flex-wrap gap-1.5">
            {tabs.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`touch-target rounded-lg px-2.5 py-1.5 text-xs font-semibold transition ${
                  tab === t.id
                    ? 'bg-[#0f4c75] text-white shadow-sm dark:bg-[#1f7a4c]'
                    : 'bg-[#edeae2] text-[#3a3834] hover:bg-[#e3dfd4] dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setTab('readings');
                setTimeout(() => photoInputRef.current?.click(), 50);
              }}
              className="touch-target inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/70 bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-900 hover:bg-emerald-100 dark:border-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-200 dark:hover:bg-emerald-900/60"
            >
              <Camera className="h-3.5 w-3.5" />
              Read Gauge Photo
            </button>
            <button
              type="button"
              disabled={refreshing}
              onClick={handleRefreshReadings}
              className="touch-target inline-flex items-center gap-1.5 rounded-lg border border-[#dcd8ce] bg-[#efece4] px-3 py-1.5 text-xs font-semibold hover:bg-[#e3dfd4] dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              Refresh tank readings
            </button>
          </div>
        </div>

        {tab === 'overview' && (
          <div className="space-y-4">
            {/* Home computer gauge photo folder path + Summary toggle */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#dcd8ce] bg-[#efece4] px-3 py-2 text-xs dark:border-slate-800 dark:bg-slate-800/50">
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                <FolderOpen className="h-4 w-4 shrink-0 text-[#0f4c75] dark:text-teal-300" />
                <span className="font-semibold text-[#4a463f] dark:text-slate-300">Gauge photos folder:</span>
                {editingFolder ? (
                  <form onSubmit={handleSaveFolderPath} className="flex min-w-[260px] flex-1 flex-wrap items-center gap-1.5">
                    <input
                      type="text"
                      value={folderInput}
                      onChange={(e) => setFolderInput(e.target.value)}
                      className="min-w-[240px] flex-1 rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1 font-mono text-[11px] dark:border-slate-700 dark:bg-slate-900"
                    />
                    <button
                      type="submit"
                      className="rounded-lg bg-[#1f7a4c] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#17613b]"
                    >
                      Save
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingFolder(false)}
                      className="rounded-lg border border-[#dcd8ce] px-2 py-1 text-[11px] font-semibold dark:border-slate-700"
                    >
                      Cancel
                    </button>
                  </form>
                ) : (
                  <>
                    <code className="truncate rounded bg-[#faf8f4] px-2 py-0.5 font-mono text-[11px] text-[#1a1917] dark:bg-slate-900 dark:text-slate-200" title={gaugePhotoFolder}>
                      {gaugePhotoFolder}
                    </code>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(gaugePhotoFolder).catch(() => {});
                        setCopiedFolder(true);
                        setTimeout(() => setCopiedFolder(false), 1800);
                      }}
                      className="inline-flex items-center gap-1 rounded-md border border-[#dcd8ce] bg-[#faf8f4] px-2 py-0.5 text-[11px] font-semibold hover:bg-[#e3dfd4] dark:border-slate-700 dark:bg-slate-900"
                    >
                      {copiedFolder ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                      {copiedFolder ? 'Copied' : 'Copy'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setFolderInput(gaugePhotoFolder);
                        setEditingFolder(true);
                      }}
                      className="rounded-md border border-[#dcd8ce] bg-[#faf8f4] px-2 py-0.5 text-[11px] font-semibold hover:bg-[#e3dfd4] dark:border-slate-700 dark:bg-slate-900"
                    >
                      Edit
                    </button>
                  </>
                )}
              </div>
              <button
                type="button"
                onClick={() => setSummaryCollapsed((c) => !c)}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-3 py-1.5 text-xs font-bold hover:bg-[#e3dfd4] dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-700"
              >
                {summaryCollapsed ? 'Show oil summary' : 'Hide oil summary'}
                {summaryCollapsed ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              </button>
            </div>

            {!summaryCollapsed && (
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                {/* Left Column: Analog Gauge Card + Previous/Forward Stepping */}
                <div className="flex flex-col gap-2 lg:col-span-4">
                  <div
                    className={`rounded-xl px-3 py-1.5 text-center text-xs font-bold shadow-sm ${
                      displayPercent <= 25
                        ? 'bg-rose-500 text-white'
                        : 'bg-amber-300 text-slate-900 dark:bg-amber-400/90 dark:text-slate-950'
                    }`}
                  >
                    {selectedHistoricalReading
                      ? `Historical reading (${selectedHistoricalReading.date})`
                      : 'Remaining oil in tank'}
                  </div>

                  <div className="flex flex-1 flex-col justify-between rounded-2xl border border-[#dcd8ce] bg-[#faf8f4] p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900/70">
                    <div>
                      <button
                        type="button"
                        onClick={() => setProjectionModalOpen(true)}
                        title="Click for tank depletion projection (1/4 tank & zero) and yearly consumption chart"
                        className="group w-full cursor-pointer rounded-xl p-1.5 text-left transition hover:bg-[#efece4]/70 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 dark:hover:bg-slate-800/70"
                      >
                        <div className="flex items-center justify-between gap-2 text-xs font-semibold text-[#5c5953] dark:text-slate-400">
                          <span>{selectedHistoricalReading ? 'Recorded gauge reading' : 'Estimated tank level'}</span>
                          <span className="rounded-full bg-cyan-500/10 px-2 py-0.5 text-[10px] font-semibold text-cyan-700 transition group-hover:bg-cyan-500/20 dark:text-cyan-300">
                            View projection
                          </span>
                        </div>
                        <div className="mt-1 flex items-baseline gap-2">
                          <span className="text-3xl font-extrabold tabular-nums tracking-tight text-[#1a1917] dark:text-white">
                            {displayPercent.toFixed(1)}%
                          </span>
                          <span className="text-xs font-semibold tabular-nums text-[#5c5953] dark:text-slate-300">
                            {Math.round(displayGallons)} gal {selectedHistoricalReading ? 'measured' : 'estimated'}
                          </span>
                        </div>

                        {/* Semi-Circular Tank Gauge */}
                        <div className="my-2 flex justify-center">
                          <svg viewBox="0 0 160 92" className="w-56 select-none" role="img" aria-label={`Tank gauge ${displayPercent.toFixed(1)} percent`}>
                          {/* Full background arc */}
                          <path
                            d={arcPath(0, 100)}
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="12"
                            strokeLinecap="round"
                            className="text-slate-200 dark:text-slate-800"
                          />
                          {/* Active level arc */}
                          {displayPercent > 25 && (
                            <path
                              d={arcPath(25, displayPercent)}
                              fill="none"
                              stroke="#0f766e"
                              strokeWidth="12"
                              strokeLinecap="butt"
                            />
                          )}
                          {/* Red <= 25% reserve arc */}
                          {reserveEnd > 0 && (
                            <path
                              d={arcPath(0, reserveEnd)}
                              fill="none"
                              stroke="#dc2626"
                              strokeWidth="12"
                              strokeLinecap="round"
                            />
                          )}
                          {/* Fraction labels & ticks */}
                          {[
                            { pct: 0, label: 'E' },
                            { pct: 12.5, label: '1/8' },
                            { pct: 25, label: '1/4' },
                            { pct: 37.5, label: '3/8' },
                            { pct: 50, label: '1/2' },
                            { pct: 62.5, label: '5/8' },
                            { pct: 75, label: '3/4' },
                            { pct: 87.5, label: '7/8' },
                            { pct: 100, label: 'F' },
                          ].map((tk) => {
                            const outer = polar(tk.pct, dialR + 9);
                            const inner = polar(tk.pct, dialR + 4);
                            const lbl = polar(tk.pct, dialR + 17);
                            return (
                              <g key={tk.label}>
                                <line
                                  x1={inner.x}
                                  y1={inner.y}
                                  x2={outer.x}
                                  y2={outer.y}
                                  stroke="currentColor"
                                  strokeWidth="1"
                                  className="text-slate-400 dark:text-slate-500"
                                />
                                <text
                                  x={lbl.x}
                                  y={lbl.y + 2.5}
                                  textAnchor="middle"
                                  fontSize="7"
                                  fontWeight="700"
                                  fill="currentColor"
                                  className="text-[#4a463f] dark:text-slate-300"
                                >
                                  {tk.label}
                                </text>
                              </g>
                            );
                          })}
                          {/* Red needle pointer */}
                          <line
                            x1={dialCx}
                            y1={dialCy}
                            x2={needleTip.x}
                            y2={needleTip.y}
                            stroke="#dc2626"
                            strokeWidth="2.6"
                            strokeLinecap="round"
                          />
                          <circle cx={dialCx} cy={dialCy} r="4.5" fill="#dc2626" stroke="#ffffff" strokeWidth="1.5" />
                        </svg>
                      </div>

                            {/* Linear fill progress bar */}
                            <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                              <div
                                className={`h-full rounded-full transition-all ${
                                  displayPercent <= 25 ? 'bg-rose-600' : 'bg-[#0f766e] dark:bg-teal-500'
                                }`}
                                style={{ width: `${Math.max(2, Math.min(100, displayPercent))}%` }}
                              />
                            </div>
                      </button>

                      <div className="mt-2.5 text-[11px] leading-relaxed text-[#5c5953] dark:text-slate-400">
                        {selectedHistoricalReading ? (
                          <>
                            <div className="flex flex-wrap items-center justify-between gap-1 font-semibold text-[#1a1917] dark:text-slate-200">
                              <span>
                                Reading {selectedHistoricalReading.readingNumber} of {selectedHistoricalReading.totalReadings} ·{' '}
                                {selectedHistoricalReading.date} {selectedHistoricalReading.time}
                              </span>
                              <button
                                type="button"
                                onClick={() => setGaugeHistoryOffset(0)}
                                className="text-[10.5px] font-bold text-teal-700 underline hover:text-teal-600 dark:text-teal-300"
                              >
                                Back to latest
                              </button>
                            </div>
                            <div className="mt-0.5">{selectedHistoricalReading.note || 'Physical gauge record'}</div>
                          </>
                        ) : (
                          <>
                            25% reserve around <strong>{liveProjection.reserve25DateISO || '—'}</strong> ·{' '}
                            {liveProjection.daysSinceLastGauge !== null
                              ? `last gauge ${liveProjection.daysSinceLastGauge} day${liveProjection.daysSinceLastGauge === 1 ? '' : 's'} ago`
                              : 'no physical gauge yet'}
                            <div className="mt-0.5 flex flex-wrap items-center justify-between gap-1 text-[10.5px] opacity-85">
                              <span>Auto-adjusted at ~{liveProjection.dailyBurnRate} gal/day historical pace</span>
                              {activeSnapshot && activeSnapshot.totalReadings > 0 && (
                                <span className="font-semibold text-teal-700 dark:text-teal-300">
                                  {activeSnapshot.readingNumber
                                    ? `${activeSnapshot.readingNumber}/${activeSnapshot.totalReadings} · Latest`
                                    : `${activeSnapshot.totalReadings} saved`}
                                </span>
                              )}
                            </div>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="mt-3 grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        disabled={gaugeSnapshots.length <= 1}
                        onClick={() =>
                          setGaugeHistoryOffset((o) =>
                            gaugeSnapshots.length > 0 ? (o + 1) % gaugeSnapshots.length : 0
                          )
                        }
                        title="Step backward to an older historical reading"
                        className="cursor-pointer rounded-lg border border-[#dcd8ce] bg-[#efece4] px-3 py-1.5 text-xs font-semibold hover:bg-[#e3dfd4] disabled:cursor-not-allowed disabled:opacity-45 dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700"
                      >
                        ← Previous
                      </button>
                      <button
                        type="button"
                        disabled={gaugeSnapshots.length <= 1}
                        onClick={() =>
                          setGaugeHistoryOffset((o) =>
                            gaugeSnapshots.length > 0
                              ? (o - 1 + gaugeSnapshots.length) % gaugeSnapshots.length
                              : 0
                          )
                        }
                        title="Step forward to a newer reading (wraps to oldest from latest)"
                        className="cursor-pointer rounded-lg border border-[#dcd8ce] bg-[#efece4] px-3 py-1.5 text-xs font-semibold hover:bg-[#e3dfd4] disabled:cursor-not-allowed disabled:opacity-45 dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700"
                      >
                        Forward →
                      </button>
                    </div>
                  </div>
                </div>

                {/* Right Column: Top KPI Strip + Oil Use Over Time Bar Chart */}
                <div className="flex flex-col rounded-2xl border border-[#dcd8ce] bg-[#faf8f4] p-4 shadow-sm lg:col-span-8 dark:border-slate-800 dark:bg-slate-900/70">
                  <div className="grid grid-cols-3 gap-3 border-b border-[#e3dfd4] pb-3 dark:border-slate-800">
                    <div>
                      <div className="text-[11px] font-medium text-[#5c5953] dark:text-slate-400">Tank capacity</div>
                      <div className="mt-0.5 text-lg font-extrabold tabular-nums">{analysis.capacity} gal</div>
                    </div>
                    <div className="border-l border-[#e3dfd4] pl-3 dark:border-slate-800">
                      <div className="text-[11px] font-medium text-[#5c5953] dark:text-slate-400">Latest delivery</div>
                      <div className="mt-0.5 text-lg font-extrabold tabular-nums">
                        {analysis.latestDelivery ? `${analysis.latestDelivery.gallons} gal` : '—'}
                      </div>
                      <div className="text-[10.5px] text-[#6b675e] dark:text-slate-400">
                        {analysis.latestDelivery?.date || 'No deliveries'}
                      </div>
                    </div>
                    <div className="border-l border-[#e3dfd4] pl-3 dark:border-slate-800">
                      <div className="text-[11px] font-medium text-[#5c5953] dark:text-slate-400">
                        {currentYearNum} delivered
                      </div>
                      <div className="mt-0.5 text-lg font-extrabold tabular-nums">
                        {annualDeliveries.currentYearSummary.gallons || analysis.ytdDeliveredGallons} gal
                      </div>
                      <div className="text-[10.5px] tabular-nums text-[#6b675e] dark:text-slate-400">
                        {formatUSD(annualDeliveries.currentYearSummary.cost || analysis.ytdDeliveredCost)}
                      </div>
                    </div>
                  </div>

                  {/* Oil use over time (7-day normalized bars + 3-week dashed average) */}
                  <div className="mt-3 flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-bold text-[#1a1917] dark:text-slate-100">Oil use over time</h3>
                      <p className="text-[11px] text-[#6b675e] dark:text-slate-400">
                        Gauge-derived gallons per 7 days · each bar ends on the reading date
                      </p>
                    </div>
                    {use7DayChart.latestInterval && (
                      <span className="rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-[11px] font-bold text-amber-900 dark:border-amber-700/60 dark:bg-amber-950/50 dark:text-amber-300">
                        Latest: {use7DayChart.latestInterval.gallonsUsed.toFixed(1)} gal in {use7DayChart.latestInterval.elapsedDays} days
                      </span>
                    )}
                  </div>

                  {use7DayChart.bars.length === 0 ? (
                    <div className="my-6 rounded-xl border border-dashed border-[#dcd8ce] p-6 text-center text-xs text-[#6b675e] dark:border-slate-700">
                      Add at least two multi-day gauge readings to chart 7-day usage intervals.
                    </div>
                  ) : (
                    <>
                      {(() => {
                        const maxVal = Math.max(
                          60,
                          ...use7DayChart.bars.map((b) => Math.ceil((b.gallonsPer7Days + 10) / 10) * 10)
                        );
                        const yTicks = [0, Math.round(maxVal / 2), maxVal];
                        const avgPct =
                          use7DayChart.priorThreeWeekAvg !== null
                            ? Math.min(98, (use7DayChart.priorThreeWeekAvg / maxVal) * 100)
                            : null;
                        return (
                          <div className="relative mt-4 h-60 pl-8 pr-2">
                            {/* Grid lines */}
                            {yTicks.map((val) => {
                              const bottomPct = (val / maxVal) * 100;
                              return (
                                <div
                                  key={val}
                                  style={{ bottom: `${20 + bottomPct * 0.8}%` }}
                                  className="pointer-events-none absolute left-0 right-0 flex items-center"
                                >
                                  <span className="w-7 pr-1.5 text-right text-[10px] font-semibold tabular-nums text-[#6b675e] dark:text-slate-400">
                                    {val}
                                  </span>
                                  <div className="flex-1 border-b border-dashed border-slate-200 dark:border-slate-800" />
                                </div>
                              );
                            })}

                            {/* Prior 3-week average dashed line */}
                            {avgPct !== null && (
                              <div
                                style={{ bottom: `${20 + avgPct * 0.8}%` }}
                                className="pointer-events-none absolute left-8 right-2 z-10 border-t-2 border-dashed border-rose-700/80 dark:border-rose-400"
                              />
                            )}

                            {/* Bars */}
                            <div className="relative flex h-full items-end justify-around gap-1.5 pb-5 pt-4 sm:gap-3">
                              {use7DayChart.bars.map((b) => {
                                const heightPct = Math.max(6, (b.gallonsPer7Days / maxVal) * 100);
                                const isActiveBar = hoveredBarTip?.bar.id === b.id;
                                const showTip = (el: HTMLElement) => {
                                  const rect = el.getBoundingClientRect();
                                  setHoveredBarTip({
                                    bar: b,
                                    x: rect.left + rect.width / 2,
                                    yTop: rect.top,
                                    yBottom: rect.bottom,
                                  });
                                };
                                return (
                                  <button
                                    key={b.id}
                                    type="button"
                                    onMouseEnter={(e) => showTip(e.currentTarget)}
                                    onMouseLeave={() => setHoveredBarTip((prev) => (prev?.bar.id === b.id ? null : prev))}
                                    onFocus={(e) => showTip(e.currentTarget)}
                                    onBlur={() => setHoveredBarTip((prev) => (prev?.bar.id === b.id ? null : prev))}
                                    onClick={(e) => {
                                      if (isActiveBar) {
                                        setHoveredBarTip(null);
                                      } else {
                                        showTip(e.currentTarget);
                                      }
                                    }}
                                    aria-label={`${b.date}: ${b.gallonsPer7Days.toFixed(1)} gallons per 7 days (${b.gallonsPerDay.toFixed(2)} gal/day${b.dailyCost !== null ? `, $${b.dailyCost.toFixed(2)}/day` : ''})${b.isAnomaly ? ' — Anomaly' : ''}`}
                                    className="group relative flex h-full flex-1 cursor-pointer flex-col items-center justify-end rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                                  >
                                    <div className={`mb-1 flex items-center gap-0.5 text-[11px] font-bold tabular-nums ${
                                      b.isAnomaly
                                        ? 'text-rose-600 dark:text-rose-400'
                                        : 'text-[#1a1917] dark:text-slate-100'
                                    }`}>
                                      {b.gallonsPer7Days.toFixed(1)}
                                      {b.isAnomaly && (
                                        <AlertTriangle className="h-3 w-3 shrink-0 text-rose-500" aria-hidden="true" />
                                      )}
                                    </div>
                                    <div
                                      style={{ height: `${heightPct}%` }}
                                      className={`flex w-full max-w-[68px] flex-col items-center justify-center overflow-hidden rounded-t-lg px-0.5 py-0.5 text-center shadow-sm transition-all group-hover:brightness-110 ${
                                        isActiveBar ? 'ring-2 ring-white/80 dark:ring-sky-300' : ''
                                      } ${
                                        b.isAnomaly
                                          ? 'bg-gradient-to-b from-sky-400 via-cyan-600 to-rose-600 ring-1 ring-rose-400/70'
                                          : b.isLatest
                                            ? 'bg-gradient-to-b from-amber-400 to-orange-500'
                                            : 'bg-gradient-to-b from-sky-400 to-cyan-700'
                                      }`}
                                    >
                                      <span className="text-[8.5px] font-bold leading-[1.1] tracking-tight text-white tabular-nums drop-shadow-[0_1px_1px_rgba(0,0,0,0.6)] sm:text-[9.5px]">
                                        {b.gallonsPerDay.toFixed(2)}/d
                                      </span>
                                      {b.dailyCost !== null && (
                                        <span className="text-[8.5px] font-semibold leading-[1.1] tracking-tight text-white/95 tabular-nums drop-shadow-[0_1px_1px_rgba(0,0,0,0.6)] sm:text-[9.5px]">
                                          ${b.dailyCost.toFixed(2)}/d
                                        </span>
                                      )}
                                    </div>
                                    <span className={`mt-1.5 text-[10.5px] font-semibold tabular-nums ${
                                      b.isAnomaly
                                        ? 'text-rose-600 dark:text-rose-400'
                                        : 'text-[#5c5953] dark:text-slate-400'
                                    }`}>
                                      {b.label}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })()}

                      <div className="mt-2 flex flex-wrap items-center gap-4 text-[11px]">
                        <span className="inline-flex items-center gap-1.5 text-[#5c5953] dark:text-slate-300">
                          <span className="h-2.5 w-2.5 rounded-full bg-cyan-600" />
                          Reading intervals
                        </span>
                        <span className="inline-flex items-center gap-1.5 text-[#5c5953] dark:text-slate-300">
                          <span className="h-2.5 w-2.5 rounded-full bg-orange-500" />
                          Latest interval
                        </span>
                        {use7DayChart.bars.some((b) => b.isAnomaly) && (
                          <span className="inline-flex items-center gap-1 text-rose-600 dark:text-rose-400">
                            <AlertTriangle className="h-3 w-3" />
                            Anomaly (hover bar for calculation &amp; weather)
                          </span>
                        )}
                        {use7DayChart.priorThreeWeekAvg !== null && (
                          <span className="font-bold text-rose-700 dark:text-rose-400">
                            Dashed line: prior 3-week average {use7DayChart.priorThreeWeekAvg.toFixed(1)} gal
                          </span>
                        )}
                        {use7DayChart.latestInterval?.unitPricePerGal && (
                          <span className="text-[#6b675e] dark:text-slate-400">
                            Inside bars: gal/day &amp; $/day (@ {formatUSD(use7DayChart.latestInterval.unitPricePerGal)}/gal)
                          </span>
                        )}
                      </div>
                    </>
                  )}
                </div>
              </div>
            )}

            {/* Progression & 1/4 -> 1/8 Float-Zone Anomaly Analysis */}
            {zoneProgression.latestDate && (
              <div className="rounded-2xl border border-[#dcd8ce] bg-[#faf8f4] p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900/70">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-[#1a1917] dark:text-slate-100">
                    Reading Progression &amp; 1/4 → 1/8 Zone Analysis
                  </h3>
                  {zoneProgression.recoveredToNormal && (
                    <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
                      {zoneProgression.latestGalPerDay === 0
                        ? 'Holding steady (~60% / ~165 gal range)'
                        : `Upper-zone burn normalized (${zoneProgression.latestGalPerDay?.toFixed(2)} gal/day)`}
                    </span>
                  )}
                </div>
                <div className="mt-2.5 grid grid-cols-1 gap-3 text-xs md:grid-cols-2">
                  <div className="rounded-xl border border-[#e3dfd4] bg-[#f6f4ef] p-3 dark:border-slate-800 dark:bg-slate-800/50">
                    <div className="text-[11px] font-bold uppercase tracking-wide text-[#5c5953] dark:text-slate-400">
                      Latest Change ({zoneProgression.previousDate} → {zoneProgression.latestDate})
                    </div>
                    <div className="mt-1 font-semibold text-[#1a1917] dark:text-white tabular-nums">
                      {zoneProgression.previousPercent}% → {zoneProgression.latestPercent}% (
                      {zoneProgression.gallonsChanged !== null
                        ? zoneProgression.gallonsChanged === 0
                          ? '~0 gal dial change (160–170 gal range)'
                          : `${zoneProgression.gallonsChanged.toFixed(1)} gal`
                        : '—'}{' '}
                      over {zoneProgression.elapsedDays} days ·{' '}
                      <span className="text-emerald-700 dark:text-emerald-300">
                        {zoneProgression.latestGalPerDay?.toFixed(2)} gal/day
                      </span>
                      )
                    </div>
                    {zoneProgression.upperZoneAvgGalPerDay !== null && (
                      <p className="mt-1 text-[11px] text-[#5c5953] dark:text-slate-300">
                        Upper-tank (&gt; 1/4) historical average is <strong>{zoneProgression.upperZoneAvgGalPerDay.toFixed(2)} gal/day</strong> — a flat/small change over {zoneProgression.elapsedDays} days at ~60% reflects coarse analog dial resolution (~5–10 gal) rather than an active drop.
                      </p>
                    )}
                  </div>

                  {zoneProgression.lowerQuarterAnomaly && (
                    <div className="rounded-xl border border-amber-300/70 bg-amber-50/70 p-3 dark:border-amber-800/60 dark:bg-amber-950/30">
                      <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-amber-800 dark:text-amber-300">
                        <AlertTriangle className="h-3.5 w-3.5" />
                        1/4 → 1/8 Float-Zone Anomaly ({zoneProgression.lowerQuarterAnomaly.date})
                      </div>
                      <div className="mt-1 font-semibold text-amber-950 dark:text-amber-100 tabular-nums">
                        {zoneProgression.lowerQuarterAnomaly.fromPercent}% → {zoneProgression.lowerQuarterAnomaly.toPercent}% dropped {zoneProgression.lowerQuarterAnomaly.gallonsUsed.toFixed(1)} gal in {zoneProgression.lowerQuarterAnomaly.elapsedDays} days ({zoneProgression.lowerQuarterAnomaly.galPerDay.toFixed(2)} gal/day)
                      </div>
                      <p className="mt-1 text-[11px] text-amber-900/90 dark:text-amber-200/90">
                        Sharp drops occur specifically between 1/4 and 1/8 (horizontal-oval tank taper &amp; float-arm drag), while readings above 1/2 resume normal ~1.7 gal/day pace—pointing to gauge calibration in the lower quarter rather than a leak.
                      </p>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Bottom Row: Monthly Use Estimate (Left) + Annual Deliveries (Right) */}
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              {/* Monthly Use Estimate */}
              <div className="flex flex-col justify-between rounded-2xl border border-[#dcd8ce] bg-[#faf8f4] p-4 shadow-sm lg:col-span-6 dark:border-slate-800 dark:bg-slate-900/70">
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-baseline gap-2">
                      <h3 className="text-sm font-bold text-[#1a1917] dark:text-slate-100">Monthly use estimate</h3>
                      <span className="text-xs text-[#6b675e] dark:text-slate-400">gal / day</span>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={monthlyUse.availableYears.indexOf(monthlyUse.year) <= 0}
                        onClick={() => {
                          const idx = monthlyUse.availableYears.indexOf(monthlyUse.year);
                          if (idx > 0) setSelectedMonthlyYear(monthlyUse.availableYears[idx - 1]);
                        }}
                        aria-label="Previous monthly estimate year"
                        className="rounded-lg border border-[#dcd8ce] bg-[#efece4] px-2 py-1 text-xs font-semibold disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800"
                      >
                        ←
                      </button>
                      <select
                        value={monthlyUse.year}
                        onChange={(e) => setSelectedMonthlyYear(Number(e.target.value))}
                        aria-label="Monthly use estimate year"
                        className="rounded-lg border border-[#dcd8ce] bg-[#efece4] px-2.5 py-1 text-xs font-bold dark:border-slate-700 dark:bg-slate-800"
                      >
                        {monthlyUse.availableYears.map((y) => (
                          <option key={y} value={y}>{y}</option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={
                          monthlyUse.availableYears.indexOf(monthlyUse.year) < 0 ||
                          monthlyUse.availableYears.indexOf(monthlyUse.year) >= monthlyUse.availableYears.length - 1
                        }
                        onClick={() => {
                          const idx = monthlyUse.availableYears.indexOf(monthlyUse.year);
                          if (idx >= 0 && idx < monthlyUse.availableYears.length - 1) {
                            setSelectedMonthlyYear(monthlyUse.availableYears[idx + 1]);
                          }
                        }}
                        aria-label="Next monthly estimate year"
                        className="rounded-lg border border-[#dcd8ce] bg-[#efece4] px-2 py-1 text-xs font-semibold disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800"
                      >
                        →
                      </button>
                    </div>
                  </div>

                  {(() => {
                    const maxMonthlyRate = Math.max(
                      3.5,
                      ...monthlyUse.months.map((m) => m.galPerDay || 0)
                    );
                    return (
                      <div className="mt-4 grid grid-cols-12 gap-1.5">
                        {monthlyUse.months.map((m) => {
                          const hPct = m.galPerDay !== null ? Math.max(8, (m.galPerDay / maxMonthlyRate) * 100) : 0;
                          return (
                            <div key={m.monthIndex} className="flex flex-col items-center">
                              <span className="mb-1 text-[10px] font-bold tabular-nums text-[#3a3834] dark:text-slate-200">
                                {m.galPerDay !== null ? Number(m.galPerDay.toFixed(1)) : '—'}
                              </span>
                              <div className="flex h-32 w-full items-end overflow-hidden rounded-t-md bg-slate-200/70 dark:bg-slate-800/70">
                                {m.galPerDay !== null && (
                                  <div
                                    style={{ height: `${hPct}%` }}
                                    title={`${m.label} ${monthlyUse.year}: ${m.galPerDay.toFixed(1)} gal/day (${m.coveredDays} covered days)`}
                                    className="w-full rounded-t-md bg-gradient-to-b from-cyan-500 to-teal-700"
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
                    );
                  })()}
                </div>

                <p className="mt-3 text-[11px] leading-relaxed text-[#6b675e] dark:text-slate-400">
                  {monthlyUse.year} estimate from delivery-to-delivery intervals. A dash means fewer than 14 covered days for that month. Delivery amounts approximate use; actual consumption can vary.
                </p>
              </div>

              {/* Annual Deliveries */}
              <div className="flex flex-col justify-between rounded-2xl border border-[#dcd8ce] bg-[#faf8f4] p-4 shadow-sm lg:col-span-6 dark:border-slate-800 dark:bg-slate-900/70">
                <div>
                  <div className="flex flex-wrap items-baseline gap-2">
                    <h3 className="text-sm font-bold text-[#1a1917] dark:text-slate-100">Annual deliveries</h3>
                    <span className="text-xs text-[#6b675e] dark:text-slate-400">
                      through {currentYearNum} · scroll for earlier years
                    </span>
                  </div>

                  {(() => {
                    const annualRows = annualDeliveries.allYears;
                    const maxAnnualGal = Math.max(100, ...annualRows.map((y) => y.gallons));
                    return (
                      <div className="mt-3 max-h-[220px] space-y-2 overflow-y-auto pr-1">
                        {annualRows.map((row) => {
                          const wPct = Math.max(6, (row.gallons / maxAnnualGal) * 100);
                          const isCurrent = row.year === currentYearNum;
                          return (
                            <div key={row.year} className="grid grid-cols-[54px_1fr_115px] items-center gap-2 text-xs">
                              <span className="font-bold tabular-nums text-[#2c2a27] dark:text-slate-200">
                                {row.gallons} gal
                              </span>
                              <div className="h-3.5 overflow-hidden rounded-full bg-slate-200/60 dark:bg-slate-800">
                                <div
                                  style={{ width: `${wPct}%` }}
                                  className={`h-full rounded-full bg-gradient-to-r ${
                                    isCurrent ? 'from-amber-400 to-orange-500' : 'from-cyan-600 to-teal-500'
                                  }`}
                                />
                              </div>
                              <span className={`text-right tabular-nums ${
                                isCurrent ? 'font-bold text-amber-700 dark:text-amber-300' : 'text-[#5c5953] dark:text-slate-300'
                              }`}>
                                {row.year} · {formatUSD(row.cost)}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    );
                  })()}
                </div>

                <p className="mt-3 text-[11px] leading-relaxed text-[#6b675e] dark:text-slate-400">
                  Cost uses recorded invoice totals when available; otherwise gallons × entered unit price.
                </p>
              </div>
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
                  <input ref={photoInputRef} type="file" accept="image/*" onChange={handlePhotoSelect} className="hidden" />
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

              {/* Fixed-Housing Pointer & Dial Alignment Guide */}
              {(() => {
                const dialInfo = describeDialReading(newReading.percent, analysis.capacity);
                return (
                  <div className="space-y-2.5 rounded-xl border border-[#dcd8ce] bg-[#faf8f4] p-3 text-xs dark:border-slate-700 dark:bg-slate-900/70">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="font-bold text-[#1a1917] dark:text-slate-100">
                          Fixed Housing Pointer Alignment Guide
                        </span>
                        <p className="text-[11px] text-[#5c5953] dark:text-slate-400">
                          The red notch on the housing is fixed and the numbered dial turns behind it. Click the mark or adjust slider to match what aligns with the pointer:
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          const est = round2(liveProjection.estimatedPercent);
                          setNewReading((prev) => ({
                            ...prev,
                            percent: est,
                            note: describeDialReading(est, analysis.capacity).summaryText,
                          }));
                        }}
                        className="rounded-lg border border-emerald-400/70 bg-emerald-50 px-2.5 py-1 text-[11px] font-bold text-emerald-900 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200"
                      >
                        Use Today&apos;s Est. ({liveProjection.estimatedPercent.toFixed(1)}%)
                      </button>
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      {UNIVERSAL_GAUGE_FRACTIONS.map((f) => {
                        const isActive = Math.abs(newReading.percent - f.percent) <= 1.0;
                        return (
                          <button
                            key={f.label}
                            type="button"
                            onClick={() =>
                              setNewReading((prev) => ({
                                ...prev,
                                percent: f.percent,
                                note: describeDialReading(f.percent, analysis.capacity).summaryText,
                              }))
                            }
                            className={`rounded-lg px-2 py-1 text-[11px] font-bold transition ${
                              isActive
                                ? 'bg-[#0f4c75] text-white dark:bg-[#1f7a4c]'
                                : 'border border-[#dcd8ce] bg-[#efece4] text-[#3a3834] hover:bg-[#e3dfd4] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
                            }`}
                          >
                            {f.label} ({f.percent}%)
                          </button>
                        );
                      })}
                    </div>

                    <div className="flex flex-wrap items-center gap-3">
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={0.5}
                        aria-label="Fine-tune dial alignment percentage"
                        value={newReading.percent}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          setNewReading((prev) => ({
                            ...prev,
                            percent: v,
                            note: describeDialReading(v, analysis.capacity).summaryText,
                          }));
                        }}
                        className="min-w-[180px] flex-1 accent-[#1f7a4c]"
                      />
                      <span className="font-bold tabular-nums text-[#1a1917] dark:text-white">
                        {dialInfo.percent}% ≈ {Math.round(dialInfo.gallons)} gal (range {dialInfo.rangeMin}–{dialInfo.rangeMax})
                      </span>
                    </div>

                    <div className="rounded-lg bg-[#efece4] px-2.5 py-1.5 text-[11px] text-[#3a3834] dark:bg-slate-800/80 dark:text-slate-200">
                      {dialInfo.summaryText}
                    </div>
                  </div>
                );
              })()}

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
                    <th className="p-2.5 text-center">Actions</th>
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
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => openEditReading(item.reading)}
                              className="inline-flex items-center gap-1 rounded-md border border-sky-500/40 bg-sky-500/10 px-2 py-1 text-[11px] font-semibold text-sky-700 hover:bg-sky-500/20 dark:text-sky-300"
                              title="Edit reading"
                              aria-label={`Edit reading ${item.reading.date}`}
                            >
                              <Pencil className="h-3 w-3" />
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => setPendingDelete({ kind: 'reading', item: item.reading })}
                              className="rounded p-1.5 text-rose-600 hover:bg-rose-500/10 dark:text-rose-400"
                              title="Delete reading"
                              aria-label={`Delete reading ${item.reading.date}`}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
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
            <form onSubmit={handleAddDelivery} className="grid grid-cols-2 gap-2.5 rounded-xl border border-[#e3dfd4] bg-[#efece4] p-4 sm:grid-cols-7 dark:border-slate-800 dark:bg-slate-800/50">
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
                value={newDelivery.paidBy}
                onChange={(e) => setNewDelivery({ ...newDelivery, paidBy: e.target.value })}
                placeholder="Paid by"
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
                    <th className="p-2.5 text-center">Actions</th>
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
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openEditDelivery(d)}
                            className="inline-flex items-center gap-1 rounded-md border border-sky-500/40 bg-sky-500/10 px-2 py-1 text-[11px] font-semibold text-sky-700 hover:bg-sky-500/20 dark:text-sky-300"
                            title="Edit delivery"
                            aria-label={`Edit delivery ${d.date}`}
                          >
                            <Pencil className="h-3 w-3" />
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => setPendingDelete({ kind: 'delivery', item: d })}
                            className="rounded p-1.5 text-rose-600 hover:bg-rose-500/10 dark:text-rose-400"
                            title="Delete delivery"
                            aria-label={`Delete delivery ${d.date}`}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'prices' && (() => {
          const nyPrice = localPrices?.nyserda.price ?? 5.15;
          const nyDate = localPrices?.nyserda.date ?? '2026-12-14';
          const nyUrl =
            localPrices?.nyserda.sourceUrl ||
            'https://www.nyserda.ny.gov/Researchers-and-Policymakers/Energy-Prices/Home-Heating-Oil';
          const hhUrl = localPrices?.homeHeat.url || 'https://www.gethomeheat.com/prices/ny/yorktown-heights';
          const hhSuppliers = localPrices?.homeHeat.suppliers || [
            { name: 'Barrco Fuel', city: 'Katonah', price: 3.9, phone: '(914) 200-1224', website: 'https://barrcofuel.com/', profileUrl: 'https://www.gethomeheat.com/supplier/barrco-fuel' },
          ];
          const topQuote = hhSuppliers[0];
          const calcUnitPrice = calcRateSource === 'homeheat' && topQuote ? topQuote.price : nyPrice;
          const latestPricedDelivery = deliveriesDesc.find((d) => toNum(d.price) > 0) || analysis.latestDelivery;

          return (
            <div className="space-y-4">
              {/* Top Local Oil Price Check Card */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#dcd8ce] bg-[#faf8f4] p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900/70">
                <div>
                  <div className="text-[11px] font-extrabold uppercase tracking-wider text-[#5c5953] dark:text-slate-400">
                    YORKTOWN HEIGHTS, NY · #2 HEATING OIL
                  </div>
                  <h3 className="mt-0.5 text-lg font-extrabold text-[#1a1917] dark:text-white">
                    Local oil price check
                  </h3>
                  <p className="mt-0.5 text-xs text-[#5c5953] dark:text-slate-300">
                    Compare the official Lower Hudson survey with live HomeHeat Yorktown Heights supplier quotes before ordering. Westchester County is included in the Lower Hudson region.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={loadingPrices}
                  onClick={() => loadLocalPrices(true)}
                  className="touch-target inline-flex items-center gap-1.5 rounded-xl bg-[#0f4c75] px-4 py-2 text-xs font-bold text-white shadow-sm hover:bg-[#0d3e60] disabled:opacity-60 dark:bg-[#1f7a4c] dark:hover:bg-[#17613b]"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loadingPrices ? 'animate-spin' : ''}`} />
                  {loadingPrices ? 'Checking...' : 'Check latest average'}
                </button>
              </div>

              {/* Two Side-by-Side Comparison Cards */}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {/* Left: NYSERDA Lower Hudson Average */}
                <div className="flex flex-col justify-between rounded-2xl border border-[#dcd8ce] bg-[#faf8f4] p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900/70">
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-extrabold uppercase tracking-wider text-[#5c5953] dark:text-slate-400">
                        NYSERDA · LOWER HUDSON AVERAGE
                      </span>
                      {localPrices?.nyserda.live && (
                        <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-700 dark:text-emerald-300">
                          LIVE
                        </span>
                      )}
                    </div>
                    <div className="mt-2 text-3xl font-extrabold tabular-nums text-[#1a1917] dark:text-white">
                      ${nyPrice.toFixed(2)} <span className="text-xl font-bold text-[#4a463f] dark:text-slate-300">/ gal</span>
                    </div>
                    <div className="mt-1 text-xs font-medium text-[#5c5953] dark:text-slate-400">
                      Survey {nyDate}
                    </div>
                    <p className="mt-3 text-xs leading-relaxed text-[#5c5953] dark:text-slate-300">
                      Posted credit price, not a guaranteed Yorktown delivery quote. NYSERDA surveys dealers weekly during heating season.
                    </p>
                  </div>
                  <div className="mt-4">
                    <a
                      href={nyUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs font-bold text-[#0f4c75] underline hover:text-[#0d3e60] dark:text-teal-300"
                    >
                      View NYSERDA source
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                </div>

                {/* Right: HomeHeat Local Supplier Quote */}
                <div className="flex flex-col justify-between rounded-2xl border border-[#dcd8ce] bg-[#faf8f4] p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900/70">
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-extrabold uppercase tracking-wider text-[#5c5953] dark:text-slate-400">
                        {topQuote ? `${topQuote.name.toUpperCase()} · HOMEHEAT LOCAL QUOTE` : 'HOMEHEAT · YORKTOWN HEIGHTS QUOTE'}
                      </span>
                      {localPrices?.homeHeat.live && (
                        <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-700 dark:text-emerald-300">
                          LIVE ({hhSuppliers.length} quotes)
                        </span>
                      )}
                    </div>
                    <div className="mt-2 text-3xl font-extrabold tabular-nums text-[#1a1917] dark:text-white">
                      {topQuote ? `$${topQuote.price.toFixed(2)}` : '—'}{' '}
                      <span className="text-xl font-bold text-[#4a463f] dark:text-slate-300">/ gal</span>
                    </div>
                    <div className="mt-1 text-xs font-medium text-[#5c5953] dark:text-slate-400">
                      {topQuote
                        ? `${topQuote.name} (${topQuote.city}) · Checked ${localPrices?.homeHeat.reportedAt || todayISO}`
                        : 'Yorktown Heights, NY'}
                    </div>
                    <p className="mt-3 text-xs leading-relaxed text-[#5c5953] dark:text-slate-300">
                      Confirm the current price, fees, minimum order, and payment terms with the supplier before ordering. Cash/C.O.D. quotes are separate from the NYSERDA regional survey.
                    </p>
                  </div>
                  <div className="mt-4 flex flex-wrap items-center gap-3">
                    <a
                      href={topQuote?.profileUrl || hhUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs font-bold text-[#0f4c75] underline hover:text-[#0d3e60] dark:text-teal-300"
                    >
                      {topQuote ? `${topQuote.name} page` : 'HomeHeat supplier page'}
                      <ExternalLink className="h-3 w-3" />
                    </a>
                    <a
                      href={hhUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="touch-target inline-flex items-center gap-1.5 rounded-xl bg-amber-300 px-3.5 py-1.5 text-xs font-extrabold text-slate-950 shadow-sm hover:bg-amber-400"
                    >
                      Compare Yorktown prices
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  </div>
                </div>
              </div>

              {/* What that could mean for your next delivery */}
              <div className="rounded-2xl border border-[#dcd8ce] bg-[#faf8f4] p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900/70">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-sm font-extrabold text-[#1a1917] dark:text-white">
                    What that could mean for your next delivery
                  </h4>
                  <div className="inline-flex rounded-xl bg-[#edeae2] p-0.5 text-[11px] font-semibold dark:bg-slate-800">
                    <button
                      type="button"
                      onClick={() => setCalcRateSource('nyserda')}
                      className={`rounded-lg px-2.5 py-1 ${
                        calcRateSource === 'nyserda'
                          ? 'bg-[#0f4c75] text-white dark:bg-[#1f7a4c]'
                          : 'text-[#5c5953] dark:text-slate-300'
                      }`}
                    >
                      NYSERDA (${nyPrice.toFixed(2)})
                    </button>
                    {topQuote && (
                      <button
                        type="button"
                        onClick={() => setCalcRateSource('homeheat')}
                        className={`rounded-lg px-2.5 py-1 ${
                          calcRateSource === 'homeheat'
                            ? 'bg-[#0f4c75] text-white dark:bg-[#1f7a4c]'
                            : 'text-[#5c5953] dark:text-slate-300'
                        }`}
                      >
                        Lowest Quote (${topQuote.price.toFixed(2)})
                      </button>
                    )}
                  </div>
                </div>

                <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
                  {[
                    { label: '100 gallons', gallons: 100 },
                    { label: '150 gallons', gallons: 150 },
                    { label: `${analysis.capacity} gallons · full tank`, gallons: analysis.capacity },
                  ].map((box) => (
                    <div
                      key={box.label}
                      className="rounded-xl border border-[#dcd8ce] bg-[#f6f4ef] px-3.5 py-3 dark:border-slate-700 dark:bg-slate-800/50"
                    >
                      <div className="text-[11px] font-medium text-[#5c5953] dark:text-slate-400">{box.label}</div>
                      <div className="mt-1 text-lg font-extrabold tabular-nums text-[#1a1917] dark:text-white">
                        {formatUSD(box.gallons * calcUnitPrice)}
                      </div>
                    </div>
                  ))}
                </div>

                <p className="mt-3 text-[11px] text-[#6b675e] dark:text-slate-400">
                  Gallons × {calcRateSource === 'homeheat' ? 'quoted HomeHeat' : 'surveyed NYSERDA'} price only. Taxes, delivery fees, minimum order, payment method and your actual tank space may change the invoice.
                </p>
                {latestPricedDelivery && (
                  <p className="mt-1 text-[11px] text-[#4a463f] dark:text-slate-300">
                    Your last entered delivery price:{' '}
                    <strong>{formatUSD(toNum(latestPricedDelivery.price))} / gal</strong> on{' '}
                    <strong>{latestPricedDelivery.date}</strong> from{' '}
                    <strong>{latestPricedDelivery.company || 'Local Supplier'}</strong>. It is historical, not a current quote.
                  </p>
                )}
              </div>

              {/* Live HomeHeat Yorktown Heights Supplier Table */}
              <div className="rounded-2xl border border-[#dcd8ce] bg-[#faf8f4] p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900/70">
                <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="text-sm font-bold text-[#1a1917] dark:text-white">
                      Yorktown Heights Local Suppliers (HomeHeat)
                    </h4>
                    <p className="text-[11px] text-[#6b675e] dark:text-slate-400">
                      Sorted lowest cash/COD quote first · source: gethomeheat.com/prices/ny/yorktown-heights
                    </p>
                  </div>
                  <a
                    href={hhUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[#0f4c75] underline dark:text-teal-300"
                  >
                    Open full HomeHeat list
                    <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
                <div className="overflow-x-auto rounded-xl border border-[#e3dfd4] dark:border-slate-800">
                  <table className="spreadsheet-table text-left text-xs">
                    <thead>
                      <tr>
                        <th>Supplier</th>
                        <th>Town</th>
                        <th className="text-right">Price/Gal</th>
                        <th>Phone</th>
                        <th>Link</th>
                      </tr>
                    </thead>
                    <tbody className="tabular-nums">
                      {hhSuppliers.map((sup) => (
                        <tr key={sup.name}>
                          <td className="font-semibold">{sup.name}</td>
                          <td>{sup.city || '—'}</td>
                          <td className="text-right font-bold text-emerald-700 dark:text-emerald-300">
                            ${sup.price.toFixed(2)}
                          </td>
                          <td>{sup.phone || '—'}</td>
                          <td>
                            <a
                              href={sup.website || sup.profileUrl || hhUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 font-semibold text-[#0f4c75] underline dark:text-teal-300"
                            >
                              {sup.website ? 'Website' : 'Profile'}
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          );
        })()}

        {tab === 'price-changes' && (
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

      {/* Rich Tooltip Popover for Oil Use Over Time Bars */}
      {hoveredBarTip && (() => {
        const { bar, x, yTop, yBottom } = hoveredBarTip;
        const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
        const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
        const tipWidth = Math.min(390, vw - 24);
        const left = Math.max(12, Math.min(x - tipWidth / 2, vw - tipWidth - 12));
        const showBelow = yTop < 280 && vh - yBottom > 220;
        const rateRatio =
          use7DayChart.baselineGalPerDay && use7DayChart.baselineGalPerDay > 0
            ? round2(bar.gallonsPerDay / use7DayChart.baselineGalPerDay)
            : null;
        const hddRatio =
          bar.galPerHDD && use7DayChart.baselineGalPerHDD && use7DayChart.baselineGalPerHDD > 0
            ? round2(bar.galPerHDD / use7DayChart.baselineGalPerHDD)
            : null;
        const barIdx = use7DayChart.bars.findIndex((item) => item.id === bar.id);
        const nextBar =
          barIdx >= 0 && barIdx + 1 < use7DayChart.bars.length ? use7DayChart.bars[barIdx + 1] : null;

        return (
          <div
            role="tooltip"
            style={{
              left,
              width: tipWidth,
              ...(showBelow ? { top: yBottom + 10 } : { bottom: vh - yTop + 10 }),
            }}
            className="pointer-events-none fixed z-[120] rounded-xl border border-slate-700 bg-slate-900/95 p-3.5 text-left text-xs text-slate-100 shadow-2xl backdrop-blur"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="font-bold text-sky-300">
                  {bar.prevDate ? `${formatDateNY(bar.prevDate)} → ${formatDateNY(bar.date)}` : formatDateNY(bar.date)}
                </div>
                <div className="text-[11px] text-slate-400">
                  {bar.elapsedDays}-day interval · {bar.gallonsPer7Days.toFixed(1)} gal / 7 days
                </div>
              </div>
              <span
                className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                  bar.isAnomaly
                    ? 'bg-rose-500/20 text-rose-300 ring-1 ring-rose-400/50'
                    : bar.isLatest
                      ? 'bg-amber-500/20 text-amber-300 ring-1 ring-amber-400/50'
                      : 'bg-cyan-500/20 text-cyan-300 ring-1 ring-cyan-400/40'
                }`}
              >
                {bar.isAnomaly ? 'Anomaly Detected' : bar.isLatest ? 'Latest Interval' : 'Normal Rate'}
              </span>
            </div>

            {/* Step-by-step calculation */}
            <div className="mt-2.5 rounded-lg bg-slate-800/80 p-2.5 text-[11px] tabular-nums">
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                How this bar is calculated
              </div>
              <div className="space-y-0.5 text-slate-200">
                {bar.prevGallons !== null && bar.prevPercent !== null && (
                  <div className="flex justify-between">
                    <span>Start ({bar.prevPercent}% gauge)</span>
                    <span className="font-semibold">{bar.prevGallons.toFixed(2)} gal</span>
                  </div>
                )}
                {bar.deliveredGallons > 0 && (
                  <div className="flex justify-between text-emerald-300">
                    <span>+ Delivery during interval</span>
                    <span className="font-semibold">+{bar.deliveredGallons.toFixed(0)} gal</span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span>− End ({bar.currPercent}% gauge)</span>
                  <span className="font-semibold">−{bar.currGallons.toFixed(2)} gal</span>
                </div>
                <div className="mt-1 flex justify-between border-t border-slate-700 pt-1 font-bold text-white">
                  <span>= Interval oil used ({bar.elapsedDays}d)</span>
                  <span>
                    {bar.gallonsUsed.toFixed(2)} gal ({bar.gallonsPerDay.toFixed(2)} gal/day)
                  </span>
                </div>
                <div className="flex justify-between text-[10.5px] text-sky-300">
                  <span>7-day normalized ({bar.gallonsUsed.toFixed(2)} ÷ {bar.elapsedDays} × 7)</span>
                  <span className="font-bold">{bar.gallonsPer7Days.toFixed(1)} gal/7d</span>
                </div>
                {bar.unitPricePerGal !== null && bar.dailyCost !== null && bar.intervalCost !== null && (
                  <div className="flex justify-between text-[10.5px] text-emerald-300">
                    <span>Estimated cost (@ {formatUSD(bar.unitPricePerGal)}/gal)</span>
                    <span className="font-bold">
                      {formatUSD(bar.dailyCost)}/day · {formatUSD(bar.intervalCost)} total
                    </span>
                  </div>
                )}
              </div>
            </div>

            {/* Weather & Consumption Context */}
            <div className="mt-2 grid grid-cols-2 gap-1.5 text-[11px] tabular-nums">
              <div className="rounded-lg bg-slate-800/80 px-2.5 py-1.5">
                <div className="text-[10px] text-slate-400">Weather (Yorktown Heights)</div>
                <div className="font-bold text-white">
                  {bar.avgTempF !== null && bar.avgHDD !== null
                    ? `${bar.avgTempF.toFixed(1)}°F · ${bar.avgHDD.toFixed(1)} HDD/d`
                    : 'No weather data'}
                </div>
              </div>
              <div className="rounded-lg bg-slate-800/80 px-2.5 py-1.5">
                <div className="text-[10px] text-slate-400">Weather-normalized rate</div>
                <div className="font-bold text-white">
                  {bar.galPerHDD !== null
                    ? `${bar.galPerHDD.toFixed(2)} gal/HDD`
                    : `${bar.gallonsPerDay.toFixed(2)} gal/day`}
                  {use7DayChart.baselineGalPerHDD !== null && bar.galPerHDD !== null
                    ? ` (base ${use7DayChart.baselineGalPerHDD.toFixed(2)})`
                    : ''}
                </div>
              </div>
            </div>

            {/* Anomaly explanation callout */}
            {bar.isAnomaly && (
              <div className="mt-2 rounded-lg border border-rose-500/40 bg-rose-950/60 p-2.5 text-[11px] leading-relaxed text-rose-100">
                <div className="flex items-center gap-1.5 font-bold text-rose-300">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  Why {bar.label} appears as an anomaly
                </div>
                <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[10.5px] text-rose-100/95">
                  <li>
                    <strong>Consumption spike:</strong> {bar.gallonsPerDay.toFixed(2)} gal/day ({bar.gallonsPer7Days.toFixed(1)} gal/7d) is{' '}
                    {rateRatio ? `${rateRatio.toFixed(1)}×` : 'far above'} your normal pace (
                    {use7DayChart.baselineGalPerDay?.toFixed(2) ?? '2.04'} gal/day ·{' '}
                    {use7DayChart.baselineGalPer7Days?.toFixed(1) ?? '14.3'} gal/7d).
                  </li>
                  {bar.avgTempF !== null && bar.avgHDD !== null && (
                    <li>
                      <strong>Weather contradiction:</strong> {bar.prevDate?.slice(5)}→{bar.date.slice(5)} was{' '}
                      {bar.avgTempF >= 45 ? 'unseasonably mild' : `${bar.avgTempF.toFixed(1)}°F`} (
                      {bar.avgTempF.toFixed(1)}°F avg, only {bar.avgHDD.toFixed(1)} HDD/day
                      {hddRatio ? ` → ${hddRatio.toFixed(1)}× baseline gal/HDD` : ''}). Milder weather reduces heat load
                      {nextBar && nextBar.avgHDD !== null && nextBar.avgTempF !== null && nextBar.avgHDD > bar.avgHDD && nextBar.gallonsPerDay < bar.gallonsPerDay
                        ? `, yet the colder following interval (${nextBar.label}: ${nextBar.avgTempF.toFixed(1)}°F, ${nextBar.avgHDD.toFixed(1)} HDD/day) burned only ${nextBar.gallonsUsed.toFixed(1)} gal (${nextBar.gallonsPerDay.toFixed(2)} gal/day)`
                        : ''}
                      .
                    </li>
                  )}
                  <li>
                    <strong>Likely cause:</strong> {bar.anomalyReason}
                  </li>
                </ul>
              </div>
            )}
          </div>
        );
      })()}
      <TankProjectionModal
        open={projectionModalOpen}
        onClose={() => setProjectionModalOpen(false)}
        oilState={oilState}
        analysis={analysis}
        liveProjection={liveProjection}
        asOfDateISO={todayISO}
      />

      {/* Edit Delivery Record Modal */}
      <Modal
        open={Boolean(editingDelivery)}
        onClose={() => setEditingDelivery(null)}
        title="Update Oil Delivery Record"
        subtitle={editingDelivery ? `Delivery on ${formatDateNY(editingDelivery.date)}` : undefined}
        size="md"
      >
        {editingDelivery && (
          <form onSubmit={handleSaveDeliveryEdit} className="space-y-3 text-xs">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="min-w-0 space-y-1">
                <span className="block font-semibold text-[#4a463f] dark:text-slate-300">Date</span>
                <input
                  type="date"
                  required
                  value={editingDelivery.date}
                  onChange={(e) => setEditingDelivery({ ...editingDelivery, date: e.target.value })}
                  className="w-full min-w-0 max-w-full rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </label>
              <label className="space-y-1">
                <span className="block font-semibold text-[#4a463f] dark:text-slate-300">Vendor</span>
                <input
                  value={editingDelivery.company}
                  onChange={(e) => setEditingDelivery({ ...editingDelivery, company: e.target.value })}
                  placeholder="e.g. Action Fuel, Economy"
                  className="w-full rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </label>
              <label className="space-y-1">
                <span className="block font-semibold text-[#4a463f] dark:text-slate-300">Gallons</span>
                <input
                  type="number"
                  step="0.1"
                  min={0.1}
                  required
                  value={editingDelivery.gallons}
                  onChange={(e) => {
                    const gallonsStr = e.target.value;
                    const g = Number(gallonsStr);
                    const p = Number(editingDelivery.price || 0);
                    setEditingDelivery({
                      ...editingDelivery,
                      gallons: gallonsStr,
                      amount:
                        !editingDelivery.amountManual && Number.isFinite(g) && g > 0 && Number.isFinite(p) && p > 0
                          ? String(round2(g * p))
                          : editingDelivery.amount,
                    });
                  }}
                  className="w-full rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-2 text-xs tabular-nums dark:border-slate-700 dark:bg-slate-900"
                />
              </label>
              <label className="space-y-1">
                <span className="block font-semibold text-[#4a463f] dark:text-slate-300">Price / Gal ($)</span>
                <input
                  type="number"
                  step="0.01"
                  min={0}
                  required
                  value={editingDelivery.price}
                  onChange={(e) => {
                    const priceStr = e.target.value;
                    const g = Number(editingDelivery.gallons || 0);
                    const p = Number(priceStr);
                    setEditingDelivery({
                      ...editingDelivery,
                      price: priceStr,
                      amount:
                        !editingDelivery.amountManual && Number.isFinite(g) && g > 0 && Number.isFinite(p) && p > 0
                          ? String(round2(g * p))
                          : editingDelivery.amount,
                    });
                  }}
                  className="w-full rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-2 text-xs tabular-nums dark:border-slate-700 dark:bg-slate-900"
                />
              </label>
              <label className="space-y-1">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[#4a463f] dark:text-slate-300">Total Cost ($)</span>
                  {editingDelivery.amountManual && Number(editingDelivery.gallons) > 0 && Number(editingDelivery.price) > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        setEditingDelivery({
                          ...editingDelivery,
                          amountManual: false,
                          amount: String(round2(Number(editingDelivery.gallons) * Number(editingDelivery.price))),
                        })
                      }
                      className="text-[10.5px] font-semibold text-sky-600 hover:underline dark:text-sky-400"
                    >
                      Auto-calc
                    </button>
                  )}
                </div>
                <input
                  type="number"
                  step="0.01"
                  min={0}
                  value={editingDelivery.amount}
                  onChange={(e) =>
                    setEditingDelivery({
                      ...editingDelivery,
                      amount: e.target.value,
                      amountManual: e.target.value.trim() !== '',
                    })
                  }
                  placeholder="Auto = Gallons × Price/Gal"
                  className="w-full rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-2 text-xs tabular-nums dark:border-slate-700 dark:bg-slate-900"
                />
              </label>
              <label className="space-y-1">
                <span className="block font-semibold text-[#4a463f] dark:text-slate-300">Paid By</span>
                <input
                  value={editingDelivery.paidBy}
                  onChange={(e) => setEditingDelivery({ ...editingDelivery, paidBy: e.target.value })}
                  placeholder="e.g. Derick, Pat"
                  className="w-full rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </label>
            </div>
            <label className="block space-y-1">
              <span className="block font-semibold text-[#4a463f] dark:text-slate-300">Level Note</span>
              <input
                value={editingDelivery.levelNote}
                onChange={(e) => setEditingDelivery({ ...editingDelivery, levelNote: e.target.value })}
                placeholder="Gauge level before/after delivery"
                className="w-full rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-900"
              />
            </label>
            <label className="block space-y-1">
              <span className="block font-semibold text-[#4a463f] dark:text-slate-300">Notes</span>
              <input
                value={editingDelivery.notes}
                onChange={(e) => setEditingDelivery({ ...editingDelivery, notes: e.target.value })}
                placeholder="Optional invoice or delivery notes"
                className="w-full rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-900"
              />
            </label>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingDelivery(null)}
                className="touch-target rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-4 py-2 text-xs font-semibold hover:bg-[#efece4] dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="touch-target inline-flex items-center gap-1.5 rounded-xl bg-[#1f7a4c] px-4 py-2 text-xs font-semibold text-white hover:bg-[#17613b]"
              >
                <Check className="h-3.5 w-3.5" />
                Save Changes
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Edit Tank Reading Modal */}
      <Modal
        open={Boolean(editingReading)}
        onClose={() => setEditingReading(null)}
        title="Update Tank Reading"
        subtitle={editingReading ? `Reading on ${formatDateNY(editingReading.date)} ${editingReading.time}` : undefined}
        size="md"
      >
        {editingReading && (() => {
          const dialInfo = describeDialReading(editingReading.percent, analysis.capacity);
          return (
            <form onSubmit={handleSaveReadingEdit} className="space-y-3 text-xs">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <label className="min-w-0 space-y-1">
                  <span className="block font-semibold text-[#4a463f] dark:text-slate-300">Date</span>
                  <input
                    type="date"
                    required
                    value={editingReading.date}
                    onChange={(e) => setEditingReading({ ...editingReading, date: e.target.value })}
                    className="w-full min-w-0 max-w-full rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-900"
                  />
                </label>
                <label className="min-w-0 space-y-1">
                  <span className="block font-semibold text-[#4a463f] dark:text-slate-300">Time</span>
                  <input
                    type="time"
                    value={editingReading.time}
                    onChange={(e) => setEditingReading({ ...editingReading, time: e.target.value })}
                    className="w-full min-w-0 max-w-full rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-900"
                  />
                </label>
                <label className="space-y-1">
                  <span className="block font-semibold text-[#4a463f] dark:text-slate-300">Gauge %</span>
                  <input
                    type="number"
                    step="0.1"
                    min={0}
                    max={100}
                    required
                    value={editingReading.percent}
                    onChange={(e) => setEditingReading({ ...editingReading, percent: Number(e.target.value) })}
                    className="w-full rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-2 text-xs tabular-nums dark:border-slate-700 dark:bg-slate-900"
                  />
                </label>
              </div>
              <div className="space-y-1.5 rounded-xl border border-[#e3dfd4] bg-[#efece4] p-3 dark:border-slate-800 dark:bg-slate-800/50">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold">Dial Alignment</span>
                  <span className="font-bold tabular-nums">
                    {dialInfo.percent}% ≈ {Math.round(dialInfo.gallons)} gal (range {dialInfo.rangeMin}–{dialInfo.rangeMax})
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={0.5}
                  value={editingReading.percent}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    setEditingReading({
                      ...editingReading,
                      percent: v,
                      note: describeDialReading(v, analysis.capacity).summaryText,
                    });
                  }}
                  className="w-full accent-[#1f7a4c]"
                />
                <div className="text-[11px] text-[#5c5953] dark:text-slate-300">{dialInfo.summaryText}</div>
              </div>
              <label className="block space-y-1">
                <span className="block font-semibold text-[#4a463f] dark:text-slate-300">Note</span>
                <input
                  value={editingReading.note}
                  onChange={(e) => setEditingReading({ ...editingReading, note: e.target.value })}
                  placeholder="Gauge reading note"
                  className="w-full rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </label>
              <label className="block space-y-1">
                <span className="block font-semibold text-[#4a463f] dark:text-slate-300">Photo Filename (optional)</span>
                <input
                  value={editingReading.sourcePhoto}
                  onChange={(e) => setEditingReading({ ...editingReading, sourcePhoto: e.target.value })}
                  placeholder="e.g. gauge_2026-12-19.jpg"
                  className="w-full rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </label>
              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingReading(null)}
                  className="touch-target rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-4 py-2 text-xs font-semibold hover:bg-[#efece4] dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="touch-target inline-flex items-center gap-1.5 rounded-xl bg-[#1f7a4c] px-4 py-2 text-xs font-semibold text-white hover:bg-[#17613b]"
                >
                  <Check className="h-3.5 w-3.5" />
                  Save Changes
                </button>
              </div>
            </form>
          );
        })()}
      </Modal>

      {/* Delete Confirmation Modal */}
      <Modal
        open={Boolean(pendingDelete)}
        onClose={() => setPendingDelete(null)}
        title={pendingDelete?.kind === 'delivery' ? 'Confirm Delivery Deletion' : 'Confirm Reading Deletion'}
        subtitle={
          pendingDelete
            ? pendingDelete.kind === 'delivery'
              ? `${formatDateNY(pendingDelete.item.date)} · ${pendingDelete.item.gallons} gal`
              : `${formatDateNY(pendingDelete.item.date)} ${pendingDelete.item.time} · ${pendingDelete.item.percent}%`
            : undefined
        }
        size="md"
      >
        {pendingDelete && (
          <div className="space-y-4">
            <div className="flex items-start gap-3 rounded-xl border border-rose-500/35 bg-rose-500/10 p-3.5 text-xs text-rose-950 dark:text-rose-100">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-rose-600 dark:text-rose-400" />
              <div className="space-y-1 leading-relaxed">
                <p>
                  {pendingDelete.kind === 'delivery' ? (
                    <>
                      Are you sure you want to permanently delete the oil delivery on{' '}
                      <strong>{formatDateNY(pendingDelete.item.date)}</strong> (<strong>{pendingDelete.item.gallons} gal</strong>)?
                    </>
                  ) : (
                    <>
                      Are you sure you want to permanently delete the tank reading on{' '}
                      <strong>{formatDateNY(pendingDelete.item.date)} {pendingDelete.item.time}</strong> (<strong>{pendingDelete.item.percent}%</strong>)?
                    </>
                  )}
                </p>
                <p className="text-[11px] opacity-90">
                  Historical oil usage calculations and charts will immediately recalculate without this record.
                </p>
              </div>
            </div>

            {pendingDelete.kind === 'delivery' ? (
              <div className="grid grid-cols-3 gap-2 rounded-xl border border-[#e3dfd4] bg-[#efece4] p-3 text-xs tabular-nums dark:border-slate-800 dark:bg-slate-800/50">
                <div>
                  <div className="text-[10.5px] text-[#6b675e] dark:text-slate-400">Vendor</div>
                  <div className="font-bold">{pendingDelete.item.company || '—'}</div>
                </div>
                <div>
                  <div className="text-[10.5px] text-[#6b675e] dark:text-slate-400">Gallons / Rate</div>
                  <div className="font-bold">
                    {pendingDelete.item.gallons} gal {pendingDelete.item.price ? `@ ${formatUSD(pendingDelete.item.price)}` : ''}
                  </div>
                </div>
                <div>
                  <div className="text-[10.5px] text-[#6b675e] dark:text-slate-400">Total Cost</div>
                  <div className="font-bold">
                    {pendingDelete.item.amount !== null && pendingDelete.item.amount !== undefined
                      ? formatUSD(pendingDelete.item.amount)
                      : pendingDelete.item.price
                      ? formatUSD(pendingDelete.item.gallons * pendingDelete.item.price)
                      : '—'}
                  </div>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-3 gap-2 rounded-xl border border-[#e3dfd4] bg-[#efece4] p-3 text-xs tabular-nums dark:border-slate-800 dark:bg-slate-800/50">
                <div>
                  <div className="text-[10.5px] text-[#6b675e] dark:text-slate-400">Gauge Level</div>
                  <div className="font-bold">{pendingDelete.item.percent}%</div>
                </div>
                <div>
                  <div className="text-[10.5px] text-[#6b675e] dark:text-slate-400">Est. Gallons</div>
                  <div className="font-bold">{percentToGallons(pendingDelete.item.percent, analysis.capacity)} gal</div>
                </div>
                <div>
                  <div className="text-[10.5px] text-[#6b675e] dark:text-slate-400">Note</div>
                  <div className="truncate font-bold">{pendingDelete.item.note || '—'}</div>
                </div>
              </div>
            )}

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingDelete(null)}
                className="touch-target rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-4 py-2 text-xs font-semibold hover:bg-[#efece4] dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
                className="touch-target inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Delete Record
              </button>
            </div>
          </div>
        )}
      </Modal>
    </Modal>
  );
};
