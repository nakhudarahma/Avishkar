import { Router, type Response } from 'express';
import { z } from 'zod';
import { requireRole } from '../middleware/auth.js';
import { sanitizeError } from '../utils/sanitize-error.js';
import { admin } from '../utils/supabase.js';

export const analyticsRouter = Router();

export const K_ANONYMITY_THRESHOLD = 5;
const MIN_CELL_SIZE_DEG = 0.02; // ~2.2 km grid minimum to prevent coordinate pinpointing
const VERIFIED_PROGRESS_STATUSES = [
  'VERIFIED',
  'ORG_PENDING',
  'INTERVENTION',
  'FOLLOW_UP',
  'CLOSED',
];

const DATA_SOURCE_MODES = ['AUTO', 'DEMO', 'LIVE', 'ALL'] as const;
type DataSourceMode = (typeof DATA_SOURCE_MODES)[number];
type DataOriginTag =
  | 'SYNTHETIC_DEMO'
  | 'LIVE_PILOT'
  | 'MIXED_EXPLICIT'
  | 'NO_LIVE_DATA'
  | 'NO_DEMO_DATA'
  | 'NO_DATA';

const ASSISTANCE_TYPES = ['PCRN', 'NGO', 'HOSPITAL', 'POLICE'] as const;
const CASE_STATUSES = [
  'SUBMITTED',
  'PENDING_ROUTING',
  'ROUTING',
  'ACCEPTED',
  'VERIFIED',
  'NOT_VERIFIED',
  'ORG_PENDING',
  'INTERVENTION',
  'FOLLOW_UP',
  'CLOSED',
  'REJECTED',
] as const;

const summaryQuerySchema = z.object({
  window_days: z.coerce.number().int().positive().max(3650).default(90),
  data_source: z.enum(DATA_SOURCE_MODES).default('AUTO'),
  area: z.string().trim().max(120).optional(),
  assistance_type: z.enum(ASSISTANCE_TYPES).optional(),
});

const deepQuerySchema = z.object({
  window_days: z.coerce.number().int().positive().max(3650).default(90),
  comparison_window_days: z.coerce.number().int().positive().max(3650).default(90),
  cell_size: z.coerce.number().min(MIN_CELL_SIZE_DEG).max(5).default(0.05),
  date_from: z.string().trim().optional(),
  date_to: z.string().trim().optional(),
  area: z.string().trim().max(120).optional(),
  assistance_type: z.enum(ASSISTANCE_TYPES).optional(),
  case_status: z.enum(CASE_STATUSES).optional(),
  organization_id: z.string().uuid().optional(),
  data_source: z.enum(DATA_SOURCE_MODES).default('AUTO'),
  limit: z.coerce.number().int().positive().max(500).default(100),
  offset: z.coerce.number().int().min(0).max(50000).default(0),
});

type DeepQueryParams = z.infer<typeof deepQuerySchema>;

type CaseOriginMeta = {
  case_code?: string | null;
  child_description?: string | null;
};

/**
 * Classifies a record as synthetic/demo/test fixture vs real pilot submission.
 * Never mixes synthetic seeded data with live pilot records silently.
 */
export function classifyCaseOrigin(row: CaseOriginMeta | null | undefined): 'DEMO' | 'LIVE' {
  if (!row) return 'LIVE';
  const code = (row.case_code ?? '').trim();
  const desc = (row.child_description ?? '').trim();
  if (/^NR-(?:DEMO|CT)/i.test(code)) return 'DEMO';
  if (
    /^(?:E2E\b|TEST[_:\s-]|Contract test|Smoke test|\[?SYNTHETIC|diag test|Third test|Bandra flow test|Fresh test|Full accept transition test|Verification auth test|Auth fix legit verify)/i.test(
      desc,
    )
  ) {
    return 'DEMO';
  }
  if (
    /^(?:A minor around 8 years old was seen unaccompanied near Bandra station|Three children were seen begging near the traffic signal|A minor appears to be doing hazardous work at a roadside garage|Suspected case of a child in need of immediate medical care after an accident|A child was spotted wandering alone near the railway station|Child near bus stop looking lost)/i.test(
      desc,
    )
  ) {
    return 'DEMO';
  }
  return 'LIVE';
}

export function partitionByDataSource<T>(
  rows: T[],
  mode: DataSourceMode,
  getMeta: (row: T) => CaseOriginMeta | null | undefined,
): {
  selected: T[];
  origin: DataOriginTag;
  demoCount: number;
  liveCount: number;
} {
  const demoRows: T[] = [];
  const liveRows: T[] = [];
  for (const row of rows) {
    if (classifyCaseOrigin(getMeta(row)) === 'DEMO') demoRows.push(row);
    else liveRows.push(row);
  }

  const demoCount = demoRows.length;
  const liveCount = liveRows.length;

  if (mode === 'LIVE') {
    return {
      selected: liveRows,
      origin: liveCount > 0 ? 'LIVE_PILOT' : 'NO_LIVE_DATA',
      demoCount,
      liveCount,
    };
  }
  if (mode === 'DEMO') {
    return {
      selected: demoRows,
      origin: demoCount > 0 ? 'SYNTHETIC_DEMO' : 'NO_DEMO_DATA',
      demoCount,
      liveCount,
    };
  }
  if (mode === 'ALL') {
    const origin: DataOriginTag =
      liveCount > 0 && demoCount > 0
        ? 'MIXED_EXPLICIT'
        : demoCount > 0
          ? 'SYNTHETIC_DEMO'
          : liveCount > 0
            ? 'LIVE_PILOT'
            : 'NO_DATA';
    return { selected: rows, origin, demoCount, liveCount };
  }

  // AUTO: prefer live pilot data once available; never mix demo and live silently.
  if (liveCount > 0) {
    return { selected: liveRows, origin: 'LIVE_PILOT', demoCount, liveCount };
  }
  if (demoCount > 0) {
    return { selected: demoRows, origin: 'SYNTHETIC_DEMO', demoCount, liveCount };
  }
  return { selected: [], origin: 'NO_DATA', demoCount: 0, liveCount: 0 };
}

function parseDateRange(
  params: Pick<DeepQueryParams, 'window_days' | 'date_from' | 'date_to'>,
): { start: Date; end: Date; valid: boolean } {
  const now = new Date();
  let end = now;
  if (params.date_to) {
    const isDateOnly = /^\d{4}-\d{2}-\d{2}$/.test(params.date_to);
    const parsedEnd = new Date(isDateOnly ? `${params.date_to}T23:59:59.999Z` : params.date_to);
    if (Number.isNaN(parsedEnd.getTime())) return { start: now, end: now, valid: false };
    end = parsedEnd;
  }

  let start = new Date(end);
  start.setDate(start.getDate() - params.window_days);
  if (params.date_from) {
    const isDateOnly = /^\d{4}-\d{2}-\d{2}$/.test(params.date_from);
    const parsedStart = new Date(
      isDateOnly ? `${params.date_from}T00:00:00.000Z` : params.date_from,
    );
    if (Number.isNaN(parsedStart.getTime())) return { start: now, end: now, valid: false };
    start = parsedStart;
  }

  if (start > end) return { start, end, valid: false };
  return { start, end, valid: true };
}

function sanitizeAreaLabel(raw: string | null | undefined): string {
  const cleaned = (raw ?? '').trim();
  return cleaned || 'Unlabeled area';
}

function dominantAreaLabel(labels: Map<string, number>): string {
  let best = 'Aggregated area';
  let max = 0;
  for (const [label, count] of labels.entries()) {
    if (count > max && label !== 'Unlabeled area') {
      max = count;
      best = label;
    }
  }
  return best;
}

export function isConfirmedOutcome(outcome: string | null | undefined): boolean {
  const cleaned = (outcome ?? '').trim();
  if (!cleaned) return false;
  return !/^(pending|in[_\s-]*progress|unknown|none|n\/a|tbd|scheduled)$/i.test(cleaned);
}

function attachAnalyticsHeaders(
  res: Response,
  meta: {
    origin: DataOriginTag;
    demoCount: number;
    liveCount: number;
    totalCount: number;
    hasMore?: boolean;
    dateFrom?: string;
    dateTo?: string;
  },
) {
  res.setHeader('X-Data-Origin', meta.origin);
  res.setHeader('X-Demo-Count', String(meta.demoCount));
  res.setHeader('X-Live-Count', String(meta.liveCount));
  res.setHeader('X-Suppression-K', String(K_ANONYMITY_THRESHOLD));
  res.setHeader('X-Total-Count', String(meta.totalCount));
  res.setHeader('X-Has-More', String(Boolean(meta.hasMore)));
  if (meta.dateFrom) res.setHeader('X-Date-Range-From', meta.dateFrom);
  if (meta.dateTo) res.setHeader('X-Date-Range-To', meta.dateTo);
}

function paginateItems<T>(items: T[], limit: number, offset: number): { page: T[]; total: number; hasMore: boolean } {
  const total = items.length;
  const page = items.slice(offset, offset + limit);
  const hasMore = offset + page.length < total;
  return { page, total, hasMore };
}

function matchesCaseFilters(
  row: {
    status?: string | null;
    location_label?: string | null;
    case_assistance?: Array<{ assistance_type: string }> | null;
    case_assignments?: Array<{ organization_id?: string | null; assistance_type?: string | null }> | null;
  },
  params: Pick<DeepQueryParams, 'area' | 'assistance_type' | 'case_status' | 'organization_id'>,
): boolean {
  if (params.case_status && row.status !== params.case_status) return false;
  if (params.area) {
    const label = sanitizeAreaLabel(row.location_label).toLowerCase();
    if (!label.includes(params.area.toLowerCase())) return false;
  }
  if (params.assistance_type) {
    const hasAssist = (row.case_assistance ?? []).some(
      (a) => a.assistance_type === params.assistance_type,
    );
    const hasAssignType = (row.case_assignments ?? []).some(
      (a) => a.assistance_type === params.assistance_type,
    );
    if (!hasAssist && !hasAssignType) return false;
  }
  if (params.organization_id) {
    const hasOrg = (row.case_assignments ?? []).some(
      (a) => a.organization_id === params.organization_id,
    );
    if (!hasOrg) return false;
  }
  return true;
}

function medianOf(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return Math.round(sorted[mid]!);
  return Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
}

/**
 * Paginates PostgREST queries in 1,000-row pages up to 10,000 rows so
 * analytics never silently truncate at PostgREST's default 1,000-row limit.
 */
async function fetchAllRows<T = Record<string, unknown>>(
  buildPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
  maxRows = 10000,
): Promise<{ data: T[]; error: unknown | null }> {
  const pageSize = 1000;
  const collected: T[] = [];
  for (let offset = 0; offset < maxRows; offset += pageSize) {
    const { data, error } = await buildPage(offset, offset + pageSize - 1);
    if (error) return { data: [], error };
    const rows = data ?? [];
    collected.push(...rows);
    if (rows.length < pageSize) break;
  }
  return { data: collected, error: null };
}

// ============================================================
// CITIZEN-SAFE AGGREGATE SUMMARY (k >= 5 suppression, no raw GPS)
// ============================================================

analyticsRouter.get('/analytics/summary', async (req, res) => {
  const parsed = summaryQuerySchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid query parameters' });
  const { window_days, data_source, area, assistance_type } = parsed.data;

  const endNow = new Date();
  const startWindow = new Date(endNow);
  startWindow.setDate(startWindow.getDate() - window_days);
  const startIso = startWindow.toISOString();

  const [casesRes, verRes, intRes] = await Promise.all([
    fetchAllRows<Record<string, unknown>>((from, to) =>
      admin
        .from('cases')
        .select(
          'id,case_code,child_description,status,created_at,location_label,emergency_level,reported_by,case_assistance(assistance_type),case_status_history(status,created_at)',
        )
        .gte('created_at', startIso)
        .order('created_at', { ascending: false })
        .range(from, to),
    ),
    fetchAllRows<Record<string, unknown>>((from, to) =>
      admin
        .from('case_verifications')
        .select('status,created_at,case_id')
        .gte('created_at', startIso)
        .range(from, to),
    ),
    fetchAllRows<Record<string, unknown>>((from, to) =>
      admin
        .from('case_interventions')
        .select('id,created_at,case_id')
        .gte('created_at', startIso)
        .range(from, to),
    ),
  ]);

  if (casesRes.error || verRes.error || intRes.error) {
    return res.status(400).json({ error: 'Unable to build analytics summary' });
  }

  type SummaryCaseRow = {
    id: string;
    case_code?: string | null;
    child_description?: string | null;
    status: string;
    created_at: string;
    location_label?: string | null;
    emergency_level: string;
    reported_by?: string | null;
    case_assistance?: Array<{ assistance_type: string }>;
    case_status_history?: Array<{ status: string; created_at: string }>;
  };

  const allFetchedRows = casesRes.data as SummaryCaseRow[];
  const filteredByParams = allFetchedRows.filter((row) =>
    matchesCaseFilters(row, { area, assistance_type }),
  );

  const partitioned = partitionByDataSource(filteredByParams, data_source, (r) => r);
  const rows = partitioned.selected;
  const visibleCaseIds = new Set(rows.map((r) => r.id));

  const filteredInterventions = (intRes.data as Array<{ case_id?: string }>).filter(
    (item) => !item.case_id || visibleCaseIds.has(item.case_id),
  );
  const filteredVerifications = (verRes.data as Array<{ case_id?: string }>).filter(
    (item) => !item.case_id || visibleCaseIds.has(item.case_id),
  );

  const byArea = new Map<
    string,
    { area: string; observations: number; high: number; reporters: Set<string> }
  >();

  for (const c of rows) {
    const label = sanitizeAreaLabel(c.location_label);
    if (!byArea.has(label)) {
      byArea.set(label, {
        area: label,
        observations: 0,
        high: 0,
        reporters: new Set<string>(),
      });
    }
    const a = byArea.get(label)!;
    a.observations += 1;
    if (c.reported_by) a.reporters.add(c.reported_by);
    if (c.emergency_level === 'IMMEDIATE') a.high += 1;
  }

  const areas = Array.from(byArea.values());
  const bandOf = (obs: number, high: number, reporters: number) => {
    if (obs < K_ANONYMITY_THRESHOLD) return 'Insufficient Evidence';
    if (reporters >= 3 && (high >= 1 || obs >= 5)) return 'High';
    if (reporters >= 2 && obs >= K_ANONYMITY_THRESHOLD) return 'Moderate';
    return 'Low';
  };

  const bandCounts: Record<string, number> = {
    High: 0,
    Moderate: 0,
    Low: 0,
    'Insufficient Evidence': 0,
  };

  // Never emit raw incident coordinates in citizen summary; suppress counts below k = 5
  const mapZones = areas
    .sort((x, y) => y.observations - x.observations)
    .slice(0, 24)
    .map((a) => {
      const suppressed = a.observations < K_ANONYMITY_THRESHOLD;
      const band = bandOf(a.observations, a.high, a.reporters.size);
      bandCounts[band] = (bandCounts[band] ?? 0) + 1;
      return {
        area: a.area,
        band,
        suppressed,
        confidence: suppressed
          ? 0
          : Math.min(0.95, Number((0.2 + a.reporters.size * 0.15 + a.high * 0.05).toFixed(2))),
        observations: suppressed ? null : a.observations,
      };
    });

  const bandNotes: Record<string, string> = {
    High: 'Areas with corroborated recurring observations (n >= 5)',
    Moderate: 'Areas with periodic corroborated observations (n >= 5)',
    Low: 'Areas with limited observations (n >= 5)',
    'Insufficient Evidence':
      'Fewer than 5 observations or no coverage — silence is not safety (suppressed for child & reporter privacy)',
  };
  const bandTones: Record<string, string> = {
    High: 'emergency',
    Moderate: 'pending',
    Low: 'verified',
    'Insufficient Evidence': 'muted',
  };

  const vulnerability = (['High', 'Moderate', 'Low', 'Insufficient Evidence'] as const).map(
    (band) => ({
      band,
      count: bandCounts[band] ?? 0,
      tone: bandTones[band],
      note: bandNotes[band],
    }),
  );

  // Hourly (UTC) + weekly patterns
  const hourlyBuckets = [6, 9, 12, 15, 18, 21, 0];
  const hourlyLabels = ['6a', '9a', '12p', '3p', '6p', '9p', '12a'];
  const hourlyCounts = hourlyBuckets.map(() => 0);
  const weeklyLabels = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const weeklyCounts = weeklyLabels.map(() => 0);

  for (const c of rows) {
    const d = new Date(c.created_at);
    const hour = d.getUTCHours();
    let bucketIdx = hourlyBuckets.length - 1;
    for (let i = 0; i < hourlyBuckets.length; i++) {
      const startH = hourlyBuckets[i]!;
      const endH = i === hourlyBuckets.length - 1 ? 24 : hourlyBuckets[i + 1]!;
      const h = hour < 6 && i === hourlyBuckets.length - 1 ? hour + 24 : hour;
      if (h >= startH && h < endH) {
        bucketIdx = i;
        break;
      }
    }
    hourlyCounts[bucketIdx] = (hourlyCounts[bucketIdx] ?? 0) + 1;
    const day = (d.getUTCDay() + 6) % 7;
    weeklyCounts[day] = (weeklyCounts[day] ?? 0) + 1;
  }

  const hourly = hourlyLabels.map((hour, i) => ({ hour, count: hourlyCounts[i] ?? 0 }));
  const weekly = weeklyLabels.map((day, i) => ({ day, count: weeklyCounts[i] ?? 0 }));

  // Response time: creation -> first VERIFIED/NOT_VERIFIED (no fabricated fallback!)
  let responseTotalMs = 0;
  let responseCount = 0;
  for (const c of rows) {
    const verifyEvent = (c.case_status_history || []).find(
      (h) => h.status === 'VERIFIED' || h.status === 'NOT_VERIFIED',
    );
    if (verifyEvent) {
      const diff = new Date(verifyEvent.created_at).getTime() - new Date(c.created_at).getTime();
      if (diff >= 0) {
        responseTotalMs += diff;
        responseCount += 1;
      }
    }
  }
  const responseTimeMinutes =
    responseCount > 0 ? Math.max(1, Math.round(responseTotalMs / responseCount / 60000)) : null;

  const verifiedCount = rows.filter((c) => VERIFIED_PROGRESS_STATUSES.includes(c.status)).length;
  const closedCount = rows.filter((c) => c.status === 'CLOSED').length;
  const highRiskAreas = areas.filter(
    (a) => bandOf(a.observations, a.high, a.reporters.size) === 'High',
  ).length;
  const childrenSupported = filteredInterventions.length;
  const closureRatePct = verifiedCount ? Math.round((closedCount / verifiedCount) * 100) : null;

  let peakIdx = 0;
  for (let i = 1; i < hourlyCounts.length; i++) {
    if ((hourlyCounts[i] ?? 0) > (hourlyCounts[peakIdx] ?? 0)) peakIdx = i;
  }
  const peakLabel =
    rows.length === 0
      ? null
      : peakIdx === hourlyLabels.length - 1
        ? '12 AM – 6 AM UTC'
        : `${hourlyLabels[peakIdx]} – ${hourlyLabels[(peakIdx + 1) % hourlyLabels.length]} UTC`;

  attachAnalyticsHeaders(res, {
    origin: partitioned.origin,
    demoCount: partitioned.demoCount,
    liveCount: partitioned.liveCount,
    totalCount: mapZones.length,
    hasMore: false,
    dateFrom: startIso,
    dateTo: endNow.toISOString(),
  });

  return res.json({
    vulnerability,
    mapZones,
    hourly,
    weekly,
    responseTimeMinutes,
    outcomes: {
      closureRatePct,
      childrenSupported,
      highRiskAreas,
      verifiedCount,
      closedCount,
    },
    peakLabel,
    sampleSize: rows.length,
    verificationSample: filteredVerifications.length,
    dataOrigin: partitioned.origin,
    demoSampleSize: partitioned.demoCount,
    liveSampleSize: partitioned.liveCount,
    effectiveDateRange: { from: startIso, to: endNow.toISOString() },
    suppression: { k: K_ANONYMITY_THRESHOLD },
    methodology:
      'Aggregated observations by area label with k >= 5 privacy suppression and no raw coordinates.',
    limitations:
      'Reflects reported incidents in the database only; under-reporting means silence does not indicate safety, and correlations do not establish causation.',
  });
});

// ============================================================
// DEEP ANALYTICS (Admin / L3 Professional only)
// ============================================================

const deepAnalytics = Router();
deepAnalytics.use('/analytics', requireRole('admin', 'pcrn_l3'));

deepAnalytics.get('/analytics/vulnerability-baseline', async (req, res) => {
  const input = deepQuerySchema.safeParse(req.query);
  if (!input.success) return res.status(400).json({ error: 'Invalid parameters' });
  const params = input.data;
  const range = parseDateRange(params);
  if (!range.valid) return res.status(400).json({ error: 'Invalid date range' });

  const effectiveWindowDays = Math.max(
    1,
    Math.round((range.end.getTime() - range.start.getTime()) / 86400000),
  );
  const historyStart = new Date(range.start);
  historyStart.setDate(historyStart.getDate() - params.comparison_window_days);

  const { data: cases, error } = await fetchAllRows<{
    case_code?: string | null;
    child_description?: string | null;
    status?: string | null;
    location_label?: string | null;
    latitude: number;
    longitude: number;
    created_at: string;
    case_assistance?: Array<{ assistance_type: string }>;
    case_assignments?: Array<{ organization_id?: string | null; assistance_type?: string | null }>;
  }>((from, to) =>
    admin
      .from('cases')
      .select(
        'case_code,child_description,status,location_label,latitude,longitude,created_at,case_assistance(assistance_type),case_assignments(organization_id,assistance_type)',
      )
      .gte('created_at', historyStart.toISOString())
      .lte('created_at', range.end.toISOString())
      .range(from, to),
  );
  if (error) return res.status(400).json({ error: sanitizeError(error) });

  const filtered = cases.filter((c) => matchesCaseFilters(c, params));
  const partitioned = partitionByDataSource(filtered, params.data_source, (r) => r);

  const areas = new Map<
    string,
    { current: number; historical: number; labels: Map<string, number> }
  >();
  for (const c of partitioned.selected) {
    const latIdx = Math.floor(Number(c.latitude) / params.cell_size);
    const lonIdx = Math.floor(Number(c.longitude) / params.cell_size);
    const key = `${latIdx},${lonIdx}`;
    if (!areas.has(key)) areas.set(key, { current: 0, historical: 0, labels: new Map() });
    const stats = areas.get(key)!;
    const lbl = sanitizeAreaLabel(c.location_label);
    stats.labels.set(lbl, (stats.labels.get(lbl) ?? 0) + 1);
    if (new Date(c.created_at) >= range.start) stats.current++;
    else stats.historical++;
  }

  const allResults = Array.from(areas.entries())
    .map(([key, stats]) => {
      const [latIdx, lonIdx] = key.split(',').map(Number);
      const suppressedCurrent = stats.current > 0 && stats.current < K_ANONYMITY_THRESHOLD;
      const suppressedHistorical = stats.historical > 0 && stats.historical < K_ANONYMITY_THRESHOLD;
      const suppressed = suppressedCurrent && (stats.historical === 0 || suppressedHistorical);

      const normalizedBaseline = suppressedHistorical
        ? null
        : Number(((stats.historical / params.comparison_window_days) * effectiveWindowDays).toFixed(2));
      const insufficientBaseline = stats.historical === 0 || suppressedHistorical || suppressed;

      const deviation =
        suppressed || normalizedBaseline === null
          ? null
          : Number((stats.current - normalizedBaseline).toFixed(2));

      const indicator =
        suppressed || normalizedBaseline === null || stats.historical === 0 || deviation === null
          ? null
          : deviation > 0
            ? Number((deviation / Math.max(normalizedBaseline, 1)).toFixed(2))
            : 0;

      const confidenceStatus = suppressed
        ? 'SUPPRESSED_K_ANONYMITY'
        : stats.historical === 0
          ? 'NO_HISTORICAL_BASELINE'
          : stats.historical < K_ANONYMITY_THRESHOLD
            ? 'LOW_BASELINE'
            : 'SUFFICIENT';

      return {
        area_center_latitude: (latIdx! + 0.5) * params.cell_size,
        area_center_longitude: (lonIdx! + 0.5) * params.cell_size,
        area_label: dominantAreaLabel(stats.labels),
        cell_size: params.cell_size,
        historical_baseline: normalizedBaseline,
        current_observation_count: suppressedCurrent ? null : stats.current,
        deviation,
        normalized_indicator: indicator,
        insufficient_baseline: insufficientBaseline,
        confidence_status: confidenceStatus,
        suppressed,
        time_window_days: effectiveWindowDays,
        comparison_window_days: params.comparison_window_days,
        data_origin: partitioned.origin,
        methodology_note:
          'Compares current window observations against length-normalized prior window count without population adjustment; cells below k = 5 are suppressed.',
      };
    })
    .sort((a, b) => (b.current_observation_count ?? -1) - (a.current_observation_count ?? -1));

  const { page, total, hasMore } = paginateItems(allResults, params.limit, params.offset);
  attachAnalyticsHeaders(res, {
    origin: partitioned.origin,
    demoCount: partitioned.demoCount,
    liveCount: partitioned.liveCount,
    totalCount: total,
    hasMore,
    dateFrom: range.start.toISOString(),
    dateTo: range.end.toISOString(),
  });

  return res.json(page);
});

deepAnalytics.get('/analytics/spatiotemporal-patterns', async (req, res) => {
  const input = deepQuerySchema.safeParse(req.query);
  if (!input.success) return res.status(400).json({ error: 'Invalid parameters' });
  const params = input.data;
  const range = parseDateRange(params);
  if (!range.valid) return res.status(400).json({ error: 'Invalid date range' });

  const { data, error } = await fetchAllRows<{
    case_code?: string | null;
    child_description?: string | null;
    status?: string | null;
    location_label?: string | null;
    latitude: number;
    longitude: number;
    created_at: string;
    case_assistance: Array<{ assistance_type: string }>;
    case_assignments?: Array<{ organization_id?: string | null; assistance_type?: string | null }>;
  }>((from, to) =>
    admin
      .from('cases')
      .select(
        'case_code,child_description,status,location_label,latitude,longitude,created_at,case_assistance(assistance_type),case_assignments(organization_id,assistance_type)',
      )
      .gte('created_at', range.start.toISOString())
      .lte('created_at', range.end.toISOString())
      .range(from, to),
  );
  if (error) return res.status(400).json({ error: sanitizeError(error) });

  const filtered = data.filter((c) => matchesCaseFilters(c, params));
  const partitioned = partitionByDataSource(filtered, params.data_source, (r) => r);

  const dayNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const patterns = new Map<
    string,
    {
      count: number;
      types: Map<string, number>;
      hours: Map<number, number>;
      days: Map<string, number>;
      labels: Map<string, number>;
    }
  >();

  for (const c of partitioned.selected) {
    const latIdx = Math.floor(Number(c.latitude) / params.cell_size);
    const lonIdx = Math.floor(Number(c.longitude) / params.cell_size);
    const key = `${latIdx},${lonIdx}`;
    if (!patterns.has(key)) {
      patterns.set(key, {
        count: 0,
        types: new Map(),
        hours: new Map(),
        days: new Map(),
        labels: new Map(),
      });
    }
    const p = patterns.get(key)!;
    p.count++;
    const lbl = sanitizeAreaLabel(c.location_label);
    p.labels.set(lbl, (p.labels.get(lbl) ?? 0) + 1);

    const createdDate = new Date(c.created_at);
    const hour = createdDate.getUTCHours();
    p.hours.set(hour, (p.hours.get(hour) || 0) + 1);
    const dayName = dayNames[(createdDate.getUTCDay() + 6) % 7] ?? 'Mon';
    p.days.set(dayName, (p.days.get(dayName) || 0) + 1);

    for (const assist of c.case_assistance ?? []) {
      p.types.set(assist.assistance_type, (p.types.get(assist.assistance_type) || 0) + 1);
    }
  }

  // Strictly enforce k >= 5 anonymity threshold for spatiotemporal pattern cells
  const allResults = Array.from(patterns.entries())
    .filter(([, p]) => p.count >= K_ANONYMITY_THRESHOLD)
    .map(([key, p]) => {
      const [latIdx, lonIdx] = key.split(',').map(Number);

      let dominantHour = -1;
      let maxHourCount = 0;
      for (const [hour, count] of p.hours.entries()) {
        if (count > maxHourCount) {
          maxHourCount = count;
          dominantHour = hour;
        }
      }

      let dominantType = '';
      let maxTypeCount = 0;
      for (const [type, count] of p.types.entries()) {
        if (count > maxTypeCount) {
          maxTypeCount = count;
          dominantType = type;
        }
      }

      let dominantDay = 'Mon';
      let maxDayCount = 0;
      for (const [d, count] of p.days.entries()) {
        if (count > maxDayCount) {
          maxDayCount = count;
          dominantDay = d;
        }
      }

      const concernBreakdown = Array.from(p.types.entries())
        .map(([type, count]) => ({ type, count }))
        .sort((a, b) => b.count - a.count);

      return {
        area_center_latitude: (latIdx! + 0.5) * params.cell_size,
        area_center_longitude: (lonIdx! + 0.5) * params.cell_size,
        area_label: dominantAreaLabel(p.labels),
        cell_size: params.cell_size,
        total_recurrence: p.count,
        recurring_concern_type: dominantType,
        recurring_time_window_utc_hour: dominantHour,
        recurring_time_window_hour: dominantHour,
        recurring_day_of_week: dominantDay,
        concern_breakdown: concernBreakdown,
        pattern_detected: true,
        suppressed: false,
        data_origin: partitioned.origin,
        limitation_note: 'Descriptive clustering only; reflects reporting activity and does not establish causation.',
      };
    })
    .sort((a, b) => b.total_recurrence - a.total_recurrence);

  const { page, total, hasMore } = paginateItems(allResults, params.limit, params.offset);
  attachAnalyticsHeaders(res, {
    origin: partitioned.origin,
    demoCount: partitioned.demoCount,
    liveCount: partitioned.liveCount,
    totalCount: total,
    hasMore,
    dateFrom: range.start.toISOString(),
    dateTo: range.end.toISOString(),
  });

  return res.json(page);
});

deepAnalytics.get('/analytics/corroboration', async (req, res) => {
  const input = deepQuerySchema.safeParse(req.query);
  if (!input.success) return res.status(400).json({ error: 'Invalid parameters' });
  const params = input.data;
  const range = parseDateRange(params);
  if (!range.valid) return res.status(400).json({ error: 'Invalid date range' });

  const { data, error } = await fetchAllRows<{
    case_code?: string | null;
    child_description?: string | null;
    status?: string | null;
    location_label?: string | null;
    latitude: number;
    longitude: number;
    reported_by: string | null;
    case_assistance?: Array<{ assistance_type: string }>;
    case_assignments?: Array<{ organization_id?: string | null; assistance_type?: string | null }>;
  }>((from, to) =>
    admin
      .from('cases')
      .select(
        'case_code,child_description,status,location_label,latitude,longitude,reported_by,case_assistance(assistance_type),case_assignments(organization_id,assistance_type)',
      )
      .gte('created_at', range.start.toISOString())
      .lte('created_at', range.end.toISOString())
      .range(from, to),
  );
  if (error) return res.status(400).json({ error: sanitizeError(error) });

  const filtered = data.filter((c) => matchesCaseFilters(c, params));
  const partitioned = partitionByDataSource(filtered, params.data_source, (r) => r);

  const areas = new Map<
    string,
    {
      reporters: Set<string>;
      total_observations: number;
      verified_count: number;
      pending_human_review_count: number;
      labels: Map<string, number>;
    }
  >();

  for (const c of partitioned.selected) {
    const latIdx = Math.floor(Number(c.latitude) / params.cell_size);
    const lonIdx = Math.floor(Number(c.longitude) / params.cell_size);
    const key = `${latIdx},${lonIdx}`;
    if (!areas.has(key)) {
      areas.set(key, {
        reporters: new Set(),
        total_observations: 0,
        verified_count: 0,
        pending_human_review_count: 0,
        labels: new Map(),
      });
    }
    const stats = areas.get(key)!;
    stats.total_observations++;
    const lbl = sanitizeAreaLabel(c.location_label);
    stats.labels.set(lbl, (stats.labels.get(lbl) ?? 0) + 1);
    if (c.reported_by) stats.reporters.add(c.reported_by);
    if (c.status && VERIFIED_PROGRESS_STATUSES.includes(c.status)) stats.verified_count++;
    if (!c.status || !['VERIFIED', 'NOT_VERIFIED', 'CLOSED', 'REJECTED'].includes(c.status)) {
      stats.pending_human_review_count++;
    }
  }

  const allResults = Array.from(areas.entries())
    .map(([key, stats]) => {
      const [latIdx, lonIdx] = key.split(',').map(Number);
      const suppressed = stats.total_observations < K_ANONYMITY_THRESHOLD;
      const uniqueReporters = stats.reporters.size;
      const repeated = Math.max(0, stats.total_observations - uniqueReporters);
      const confidence = suppressed
        ? 'INSUFFICIENT_DATA'
        : uniqueReporters >= 3
          ? 'HIGH'
          : uniqueReporters === 2
            ? 'MEDIUM'
            : 'LOW';

      return {
        area_center_latitude: (latIdx! + 0.5) * params.cell_size,
        area_center_longitude: (lonIdx! + 0.5) * params.cell_size,
        area_label: dominantAreaLabel(stats.labels),
        cell_size: params.cell_size,
        total_observations: suppressed ? null : stats.total_observations,
        unique_reporters: suppressed ? null : uniqueReporters,
        repeated_reports_from_same: suppressed ? null : repeated,
        independent_corroboration_count: suppressed ? null : uniqueReporters,
        verified_case_count: suppressed ? null : stats.verified_count,
        pending_human_review_count: suppressed ? null : stats.pending_human_review_count,
        corroboration_indicator: confidence,
        suppressed,
        requires_human_review: true,
        data_origin: partitioned.origin,
      };
    })
    .sort((a, b) => (b.independent_corroboration_count ?? -1) - (a.independent_corroboration_count ?? -1));

  const { page, total, hasMore } = paginateItems(allResults, params.limit, params.offset);
  attachAnalyticsHeaders(res, {
    origin: partitioned.origin,
    demoCount: partitioned.demoCount,
    liveCount: partitioned.liveCount,
    totalCount: total,
    hasMore,
    dateFrom: range.start.toISOString(),
    dateTo: range.end.toISOString(),
  });

  return res.json(page);
});

deepAnalytics.get('/analytics/vulnerability-map', async (req, res) => {
  const input = deepQuerySchema.safeParse(req.query);
  if (!input.success) return res.status(400).json({ error: 'Invalid parameters' });
  const params = input.data;
  const range = parseDateRange(params);
  if (!range.valid) return res.status(400).json({ error: 'Invalid date range' });

  const { data, error } = await fetchAllRows<{
    case_code?: string | null;
    child_description?: string | null;
    location_label?: string | null;
    latitude: number;
    longitude: number;
    reported_by: string | null;
    status: string;
    case_evidence: Array<{ id: string }>;
    case_assistance?: Array<{ assistance_type: string }>;
    case_assignments?: Array<{ organization_id?: string | null; assistance_type?: string | null }>;
  }>((from, to) =>
    admin
      .from('cases')
      .select(
        'case_code,child_description,location_label,latitude,longitude,reported_by,status,case_evidence(id),case_assistance(assistance_type),case_assignments(organization_id,assistance_type)',
      )
      .gte('created_at', range.start.toISOString())
      .lte('created_at', range.end.toISOString())
      .range(from, to),
  );
  if (error) return res.status(400).json({ error: sanitizeError(error) });

  const filtered = data.filter((c) => matchesCaseFilters(c, params));
  const partitioned = partitionByDataSource(filtered, params.data_source, (r) => r);

  const areas = new Map<
    string,
    {
      reporters: Set<string>;
      total: number;
      evidence: number;
      verified: number;
      labels: Map<string, number>;
    }
  >();

  for (const c of partitioned.selected) {
    const latIdx = Math.floor(Number(c.latitude) / params.cell_size);
    const lonIdx = Math.floor(Number(c.longitude) / params.cell_size);
    const key = `${latIdx},${lonIdx}`;
    if (!areas.has(key)) {
      areas.set(key, { reporters: new Set(), total: 0, evidence: 0, verified: 0, labels: new Map() });
    }
    const stats = areas.get(key)!;
    stats.total++;
    const lbl = sanitizeAreaLabel(c.location_label);
    stats.labels.set(lbl, (stats.labels.get(lbl) ?? 0) + 1);
    if (c.reported_by) stats.reporters.add(c.reported_by);
    if (c.case_evidence && c.case_evidence.length > 0) stats.evidence++;
    if (VERIFIED_PROGRESS_STATUSES.includes(c.status)) {
      stats.verified++;
    }
  }

  const effectiveWindowDays = Math.max(
    1,
    Math.round((range.end.getTime() - range.start.getTime()) / 86400000),
  );

  const allResults = Array.from(areas.entries())
    .map(([key, stats]) => {
      const [latIdx, lonIdx] = key.split(',').map(Number);
      const suppressed = stats.total < K_ANONYMITY_THRESHOLD;
      const reporters = stats.reporters.size;

      let vuln = 'INSUFFICIENT_EVIDENCE';
      if (!suppressed) {
        if (reporters >= 3 && stats.verified >= 2) vuln = 'HIGH';
        else if (reporters >= 2 && stats.verified >= 1) vuln = 'MEDIUM';
        else if (reporters >= 1 && stats.verified >= 1) vuln = 'LOW';
      }

      let conf = 'LOW';
      if (!suppressed) {
        const score = reporters + stats.evidence * 2 + stats.verified * 3;
        if (score >= 10) conf = 'HIGH';
        else if (score >= 5) conf = 'MEDIUM';
      }

      return {
        area_center_latitude: (latIdx! + 0.5) * params.cell_size,
        area_center_longitude: (lonIdx! + 0.5) * params.cell_size,
        cell_size: params.cell_size,
        area_label: dominantAreaLabel(stats.labels),
        vulnerability_indicator: vuln,
        evidence_confidence: conf,
        observation_count: suppressed ? null : stats.total,
        verified_count: suppressed ? null : stats.verified,
        suppressed,
        time_window_days: effectiveWindowDays,
        data_origin: partitioned.origin,
        limitation_note:
          'Corroboration + human-verification grid aggregation (k >= 5 privacy threshold); absence of reports is not low risk.',
      };
    })
    .sort((a, b) => (b.observation_count ?? -1) - (a.observation_count ?? -1));

  const { page, total, hasMore } = paginateItems(allResults, params.limit, params.offset);
  attachAnalyticsHeaders(res, {
    origin: partitioned.origin,
    demoCount: partitioned.demoCount,
    liveCount: partitioned.liveCount,
    totalCount: total,
    hasMore,
    dateFrom: range.start.toISOString(),
    dateTo: range.end.toISOString(),
  });

  return res.json(page);
});

deepAnalytics.get('/analytics/blind-spots', async (req, res) => {
  const input = deepQuerySchema.safeParse(req.query);
  if (!input.success) return res.status(400).json({ error: 'Invalid parameters' });
  const params = input.data;
  const range = parseDateRange(params);
  if (!range.valid) return res.status(400).json({ error: 'Invalid date range' });

  const effectiveWindowDays = Math.max(
    1,
    Math.round((range.end.getTime() - range.start.getTime()) / 86400000),
  );
  const historyStart = new Date(range.start);
  historyStart.setDate(historyStart.getDate() - effectiveWindowDays * 3);

  const { data, error } = await fetchAllRows<{
    case_code?: string | null;
    child_description?: string | null;
    status?: string | null;
    location_label?: string | null;
    latitude: number;
    longitude: number;
    created_at: string;
    case_assistance?: Array<{ assistance_type: string }>;
    case_assignments?: Array<{ organization_id?: string | null; assistance_type?: string | null }>;
  }>((from, to) =>
    admin
      .from('cases')
      .select(
        'case_code,child_description,status,location_label,latitude,longitude,created_at,case_assistance(assistance_type),case_assignments(organization_id,assistance_type)',
      )
      .gte('created_at', historyStart.toISOString())
      .lte('created_at', range.end.toISOString())
      .range(from, to),
  );
  if (error) return res.status(400).json({ error: sanitizeError(error) });

  const filtered = data.filter((c) => matchesCaseFilters(c, params));
  const partitioned = partitionByDataSource(filtered, params.data_source, (r) => r);

  const areas = new Map<
    string,
    { current: number; historical: number; labels: Map<string, number> }
  >();
  for (const c of partitioned.selected) {
    const latIdx = Math.floor(Number(c.latitude) / params.cell_size);
    const lonIdx = Math.floor(Number(c.longitude) / params.cell_size);
    const key = `${latIdx},${lonIdx}`;
    if (!areas.has(key)) areas.set(key, { current: 0, historical: 0, labels: new Map() });
    const stats = areas.get(key)!;
    const lbl = sanitizeAreaLabel(c.location_label);
    stats.labels.set(lbl, (stats.labels.get(lbl) ?? 0) + 1);
    if (new Date(c.created_at) >= range.start) stats.current++;
    else stats.historical++;
  }

  const allResults = Array.from(areas.entries())
    .filter(([, stats]) => stats.historical >= K_ANONYMITY_THRESHOLD && stats.current < 2)
    .map(([key, stats]) => {
      const [latIdx, lonIdx] = key.split(',').map(Number);
      const suppressedRecent = stats.current > 0 && stats.current < K_ANONYMITY_THRESHOLD;
      return {
        area_center_latitude: (latIdx! + 0.5) * params.cell_size,
        area_center_longitude: (lonIdx! + 0.5) * params.cell_size,
        area_label: dominantAreaLabel(stats.labels),
        cell_size: params.cell_size,
        status: 'INSUFFICIENT EVIDENCE',
        coverage_label:
          stats.current === 0 ? 'NO_RECENT_OBSERVATIONS' : 'LOW_RECENT_COVERAGE',
        historical_reporting_coverage: stats.historical,
        recent_observation_coverage: suppressedRecent ? null : stats.current,
        suppressed_recent: suppressedRecent,
        data_origin: partitioned.origin,
        note: 'Significant drop in reporting density compared to historical baseline. Indicates an observation blind spot — silence must NOT be interpreted as safety.',
      };
    })
    .sort((a, b) => b.historical_reporting_coverage - a.historical_reporting_coverage);

  const { page, total, hasMore } = paginateItems(allResults, params.limit, params.offset);
  attachAnalyticsHeaders(res, {
    origin: partitioned.origin,
    demoCount: partitioned.demoCount,
    liveCount: partitioned.liveCount,
    totalCount: total,
    hasMore,
    dateFrom: range.start.toISOString(),
    dateTo: range.end.toISOString(),
  });

  return res.json(page);
});

deepAnalytics.get('/analytics/response-times', async (req, res) => {
  const input = deepQuerySchema.safeParse(req.query);
  if (!input.success) return res.status(400).json({ error: 'Invalid parameters' });
  const params = input.data;
  const range = parseDateRange(params);
  if (!range.valid) return res.status(400).json({ error: 'Invalid date range' });

  const { data, error } = await fetchAllRows<{
    id: string;
    case_code?: string | null;
    child_description?: string | null;
    status: string;
    location_label?: string | null;
    created_at: string;
    case_assistance?: Array<{ assistance_type: string }>;
    case_assignments: Array<{
      assistance_type: string;
      organization_id?: string | null;
      status: string;
      offered_at: string;
      responded_at: string | null;
    }>;
    case_status_history: Array<{ status: string; created_at: string }>;
    case_interventions: Array<{ created_at: string }>;
  }>((from, to) =>
    admin
      .from('cases')
      .select(
        'id,case_code,child_description,status,location_label,created_at,case_assistance(assistance_type),case_assignments(assistance_type,organization_id,status,offered_at,responded_at),case_status_history(status,created_at),case_interventions(created_at)',
      )
      .gte('created_at', range.start.toISOString())
      .lte('created_at', range.end.toISOString())
      .range(from, to),
  );
  if (error) return res.status(400).json({ error: sanitizeError(error) });

  const filtered = data.filter((c) => matchesCaseFilters(c, params));
  const partitioned = partitionByDataSource(filtered, params.data_source, (r) => r);
  const selectedCases = partitioned.selected;
  const selectedCaseIds = new Set(selectedCases.map((c) => c.id));

  // Fetch L3 professional assignments and follow-ups in parallel so we include complete stage latency
  const [l3Res, fuRes] = await Promise.all([
    fetchAllRows<{
      case_id: string;
      organization_id?: string | null;
      created_at: string;
    }>((from, to) =>
      admin
        .from('ngo_professional_assignments')
        .select('case_id,organization_id,created_at')
        .gte('created_at', range.start.toISOString())
        .range(from, to),
    ),
    fetchAllRows<{
      case_id: string;
      created_at: string;
      outcome?: string | null;
    }>((from, to) =>
      admin
        .from('case_followups')
        .select('case_id,created_at,outcome')
        .gte('created_at', range.start.toISOString())
        .range(from, to),
    ),
  ]);

  const firstL3ByCase = new Map<string, number>();
  if (!l3Res.error) {
    for (const row of l3Res.data) {
      if (!selectedCaseIds.has(row.case_id)) continue;
      if (params.organization_id && row.organization_id && row.organization_id !== params.organization_id) {
        continue;
      }
      const ms = new Date(row.created_at).getTime();
      const prev = firstL3ByCase.get(row.case_id);
      if (prev === undefined || ms < prev) firstL3ByCase.set(row.case_id, ms);
    }
  }

  const firstFollowupByCase = new Map<string, number>();
  if (!fuRes.error) {
    for (const row of fuRes.data) {
      if (!selectedCaseIds.has(row.case_id)) continue;
      const ms = new Date(row.created_at).getTime();
      const prev = firstFollowupByCase.get(row.case_id);
      if (prev === undefined || ms < prev) firstFollowupByCase.set(row.case_id, ms);
    }
  }

  const durations = {
    pcrnAccept: [] as number[],
    reportToAck: [] as number[],
    ackToVerify: [] as number[],
    pcrnVerify: [] as number[],
    verifyToOrgAssign: [] as number[],
    orgAccept: [] as number[],
    orgAcceptToL3: [] as number[],
    assignToIntervention: [] as number[],
    interventionToFollowup: [] as number[],
    totalLifecycle: [] as number[],
  };

  const pendingCounts = {
    awaiting_pcrn_ack: 0,
    awaiting_verification: 0,
    awaiting_org_offer: 0,
    awaiting_org_accept: 0,
    awaiting_l3_assignment: 0,
    awaiting_intervention: 0,
    awaiting_followup: 0,
    open_cases: 0,
  };

  for (const c of selectedCases) {
    if (c.status !== 'CLOSED' && c.status !== 'NOT_VERIFIED' && c.status !== 'REJECTED') {
      pendingCounts.open_cases++;
    }
    const createdMs = new Date(c.created_at).getTime();
    const assignments = c.case_assignments ?? [];
    const history = [...(c.case_status_history ?? [])].sort(
      (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
    );
    const interventions = [...(c.case_interventions ?? [])].sort(
      (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
    );

    let firstPcrnAckMs: number | null = null;
    let firstOrgOfferMs: number | null = null;
    let firstOrgAcceptMs: number | null = null;

    for (const a of assignments) {
      const offeredMs = new Date(a.offered_at).getTime();
      if (a.assistance_type !== 'PCRN' && (firstOrgOfferMs === null || offeredMs < firstOrgOfferMs)) {
        firstOrgOfferMs = offeredMs;
      }
      if (a.responded_at) {
        const respMs = new Date(a.responded_at).getTime();
        const diffMin = (respMs - offeredMs) / 60000;
        if (diffMin >= 0) {
          if (a.assistance_type === 'PCRN') {
            durations.pcrnAccept.push(diffMin);
            if (a.status === 'ACCEPTED' && (firstPcrnAckMs === null || respMs < firstPcrnAckMs)) {
              firstPcrnAckMs = respMs;
            }
          } else {
            durations.orgAccept.push(diffMin);
            if (a.status === 'ACCEPTED' && (firstOrgAcceptMs === null || respMs < firstOrgAcceptMs)) {
              firstOrgAcceptMs = respMs;
            }
          }
        }
      }
    }

    if (firstPcrnAckMs !== null && firstPcrnAckMs >= createdMs) {
      durations.reportToAck.push((firstPcrnAckMs - createdMs) / 60000);
    } else if (['SUBMITTED', 'PENDING_ROUTING', 'ROUTING'].includes(c.status)) {
      pendingCounts.awaiting_pcrn_ack++;
    }

    const verifyEvent = history.find(
      (h) => h.status === 'VERIFIED' || h.status === 'NOT_VERIFIED',
    );
    if (verifyEvent) {
      const verifyMs = new Date(verifyEvent.created_at).getTime();
      if (verifyMs >= createdMs) {
        durations.pcrnVerify.push((verifyMs - createdMs) / 60000);
      }
      if (firstPcrnAckMs !== null && verifyMs >= firstPcrnAckMs) {
        durations.ackToVerify.push((verifyMs - firstPcrnAckMs) / 60000);
      }
      if (verifyEvent.status === 'VERIFIED') {
        if (firstOrgOfferMs !== null && firstOrgOfferMs >= verifyMs) {
          durations.verifyToOrgAssign.push((firstOrgOfferMs - verifyMs) / 60000);
        } else if (c.status === 'VERIFIED') {
          pendingCounts.awaiting_org_offer++;
        }
      }
    } else if (c.status === 'ACCEPTED') {
      pendingCounts.awaiting_verification++;
    }

    if (firstOrgOfferMs !== null && firstOrgAcceptMs === null && c.status === 'ORG_PENDING') {
      pendingCounts.awaiting_org_accept++;
    }

    const firstL3Ms = firstL3ByCase.get(c.id) ?? null;
    if (firstOrgAcceptMs !== null && firstL3Ms !== null && firstL3Ms >= firstOrgAcceptMs) {
      durations.orgAcceptToL3.push((firstL3Ms - firstOrgAcceptMs) / 60000);
    } else if (firstOrgAcceptMs !== null && firstL3Ms === null && c.status === 'ORG_PENDING') {
      pendingCounts.awaiting_l3_assignment++;
    }

    const firstIntMs = interventions[0] ? new Date(interventions[0].created_at).getTime() : null;
    if (firstOrgAcceptMs !== null && firstIntMs !== null && firstIntMs >= firstOrgAcceptMs) {
      durations.assignToIntervention.push((firstIntMs - firstOrgAcceptMs) / 60000);
    } else if ((firstOrgAcceptMs !== null || firstL3Ms !== null) && firstIntMs === null && c.status !== 'CLOSED') {
      pendingCounts.awaiting_intervention++;
    }

    const firstFuMs = firstFollowupByCase.get(c.id) ?? null;
    if (firstIntMs !== null && firstFuMs !== null && firstFuMs >= firstIntMs) {
      durations.interventionToFollowup.push((firstFuMs - firstIntMs) / 60000);
    } else if (firstIntMs !== null && firstFuMs === null && c.status !== 'CLOSED') {
      pendingCounts.awaiting_followup++;
    }

    const closedEvent = history.find((h) => h.status === 'CLOSED');
    if (closedEvent) {
      const closedMs = new Date(closedEvent.created_at).getTime();
      if (closedMs >= createdMs) {
        durations.totalLifecycle.push((closedMs - createdMs) / 60000);
      }
    }
  }

  const avgOf = (arr: number[]) =>
    arr.length ? Math.round(arr.reduce((sum, v) => sum + v, 0) / arr.length) : null;

  const stageSummary = (
    key: string,
    label: string,
    arr: number[],
    pending: number,
    description: string,
  ) => ({
    key,
    label,
    avg_minutes: avgOf(arr),
    median_minutes: medianOf(arr),
    min_minutes: arr.length ? Math.round(Math.min(...arr)) : null,
    max_minutes: arr.length ? Math.round(Math.max(...arr)) : null,
    sample_size: arr.length,
    pending_count: pending,
    description,
  });

  const stage_breakdown = [
    stageSummary(
      'report_to_ack',
      'Report → PCRN Acknowledgement',
      durations.reportToAck,
      pendingCounts.awaiting_pcrn_ack,
      'Submission to first responder acceptance',
    ),
    stageSummary(
      'ack_to_verify',
      'Acknowledgement → Verification',
      durations.ackToVerify,
      pendingCounts.awaiting_verification,
      'Responder arrival/review to human verification decision',
    ),
    stageSummary(
      'verify_to_org_offer',
      'Verification → Organization Referral',
      durations.verifyToOrgAssign,
      pendingCounts.awaiting_org_offer,
      'Verification to first eligible organization offer',
    ),
    stageSummary(
      'org_accept',
      'Organization Offer → Acceptance',
      durations.orgAccept,
      pendingCounts.awaiting_org_accept,
      'Partner NGO/Hospital/Police offer to acceptance',
    ),
    stageSummary(
      'org_accept_to_l3',
      'Org Acceptance → L3 Assignment',
      durations.orgAcceptToL3,
      pendingCounts.awaiting_l3_assignment,
      'Partner NGO acceptance to authorized Level 3 professional assignment',
    ),
    stageSummary(
      'assign_to_intervention',
      'Assignment → First Intervention',
      durations.assignToIntervention,
      pendingCounts.awaiting_intervention,
      'Organization acceptance to first recorded welfare intervention',
    ),
    stageSummary(
      'intervention_to_followup',
      'Intervention → First Follow-Up',
      durations.interventionToFollowup,
      pendingCounts.awaiting_followup,
      'First intervention to first follow-up check',
    ),
    stageSummary(
      'total_lifecycle',
      'End-to-End Report → Closure',
      durations.totalLifecycle,
      pendingCounts.open_cases,
      'Complete lifecycle from report submission to case closure',
    ),
  ];

  attachAnalyticsHeaders(res, {
    origin: partitioned.origin,
    demoCount: partitioned.demoCount,
    liveCount: partitioned.liveCount,
    totalCount: selectedCases.length,
    hasMore: false,
    dateFrom: range.start.toISOString(),
    dateTo: range.end.toISOString(),
  });

  return res.json({
    avg_pcrn_acceptance_time_minutes: avgOf(durations.pcrnAccept),
    avg_org_acceptance_time_minutes: avgOf(durations.orgAccept),
    avg_verification_response_time_minutes: avgOf(durations.pcrnVerify),
    avg_report_to_acknowledgement_minutes: avgOf(durations.reportToAck),
    avg_acknowledgement_to_verification_minutes: avgOf(durations.ackToVerify),
    avg_verification_to_assignment_minutes: avgOf(durations.verifyToOrgAssign),
    avg_org_assignment_to_l3_minutes: avgOf(durations.orgAcceptToL3),
    avg_assignment_to_intervention_minutes: avgOf(durations.assignToIntervention),
    avg_intervention_to_followup_minutes: avgOf(durations.interventionToFollowup),
    avg_total_response_time_minutes: avgOf(durations.totalLifecycle),
    sample_size: selectedCases.length,
    stage_breakdown,
    pending_counts: pendingCounts,
    data_origin: partitioned.origin,
    demo_count: partitioned.demoCount,
    live_count: partitioned.liveCount,
    effective_date_range: { from: range.start.toISOString(), to: range.end.toISOString() },
    methodology:
      'Arithmetic means and medians computed strictly across non-null, non-negative stage timestamps from completed milestones; incomplete stages are tracked separately in pending_counts.',
    limitations:
      'Unfinished cases and records missing intermediate timestamps are excluded from averages rather than treated as zero.',
  });
});

// Real Outcome-Driven Intervention Effectiveness (distinguishes closure vs confirmed outcome)
deepAnalytics.get('/analytics/intervention-effectiveness', async (req, res) => {
  const input = deepQuerySchema.safeParse(req.query);
  if (!input.success) return res.status(400).json({ error: 'Invalid parameters' });
  const params = input.data;
  const range = parseDateRange(params);
  if (!range.valid) return res.status(400).json({ error: 'Invalid date range' });

  const [interventionsRes, followupsRes, orgsRes] = await Promise.all([
    fetchAllRows<{
      id: string;
      case_id: string;
      organization_id: string | null;
      outcome: string | null;
      created_at: string;
      cases:
        | {
            case_code?: string | null;
            description?: string | null;
            status: string;
            emergency_level: string;
            location_label?: string | null;
            case_assistance?: Array<{ assistance_type: string }>;
          }
        | Array<{
            case_code?: string | null;
            description?: string | null;
            status: string;
            emergency_level: string;
            location_label?: string | null;
            case_assistance?: Array<{ assistance_type: string }>;
          }>
        | null;
    }>((from, to) =>
      admin
        .from('case_interventions')
        .select(
          'id,case_id,organization_id,outcome,created_at,cases(case_code,child_description,status,emergency_level,location_label,case_assistance(assistance_type))',
        )
        .gte('created_at', range.start.toISOString())
        .lte('created_at', range.end.toISOString())
        .order('created_at', { ascending: false })
        .range(from, to),
    ),
    fetchAllRows<{
      case_id: string;
      outcome: string | null;
    }>((from, to) =>
      admin
        .from('case_followups')
        .select('case_id,outcome')
        .gte('created_at', range.start.toISOString())
        .range(from, to),
    ),
    fetchAllRows<{ id: string; name: string }>((from, to) =>
      admin.from('organizations').select('id,name').range(from, to),
    ),
  ]);

  if (interventionsRes.error || followupsRes.error) {
    return res
      .status(400)
      .json({ error: sanitizeError(interventionsRes.error ?? followupsRes.error) });
  }

  const orgNameById = new Map<string, string>();
  if (!orgsRes.error) {
    for (const org of orgsRes.data) orgNameById.set(org.id, org.name);
  }

  const followupsByCase = new Map<string, Array<{ outcome: string | null }>>();
  for (const f of followupsRes.data) {
    if (!followupsByCase.has(f.case_id)) followupsByCase.set(f.case_id, []);
    followupsByCase.get(f.case_id)!.push({ outcome: f.outcome });
  }

  const filteredByParams = interventionsRes.data.filter((inv) => {
    const caseObj = Array.isArray(inv.cases) ? inv.cases[0] : inv.cases;
    if (params.organization_id && inv.organization_id !== params.organization_id) return false;
    return matchesCaseFilters(
      {
        status: caseObj?.status,
        location_label: caseObj?.location_label,
        case_assistance: caseObj?.case_assistance,
      },
      { area: params.area, assistance_type: params.assistance_type, case_status: params.case_status },
    );
  });

  const partitioned = partitionByDataSource(filteredByParams, params.data_source, (inv) => {
    const caseObj = Array.isArray(inv.cases) ? inv.cases[0] : inv.cases;
    return caseObj ?? null;
  });

  const allResults = partitioned.selected.map((inv) => {
    const caseObj = Array.isArray(inv.cases) ? inv.cases[0] : inv.cases;
    const caseFollowups = followupsByCase.get(inv.case_id) ?? [];
    const recordedFollowups = caseFollowups.filter((f) => Boolean(f.outcome?.trim()));
    const confirmedFollowups = caseFollowups.filter((f) => isConfirmedOutcome(f.outcome));
    const pendingFollowupCount = caseFollowups.length - confirmedFollowups.length;
    const caseClosed = caseObj?.status === 'CLOSED';
    const partnerOutcomeConfirmed =
      isConfirmedOutcome(inv.outcome) || confirmedFollowups.length > 0;

    let outcomeStatus:
      | 'CONFIRMED_OUTCOME'
      | 'CLOSED_WITHOUT_CONFIRMED_OUTCOME'
      | 'FOLLOWUP_IN_PROGRESS'
      | 'AWAITING_FOLLOWUP' = 'AWAITING_FOLLOWUP';
    if (partnerOutcomeConfirmed) outcomeStatus = 'CONFIRMED_OUTCOME';
    else if (caseClosed) outcomeStatus = 'CLOSED_WITHOUT_CONFIRMED_OUTCOME';
    else if (caseFollowups.length > 0) outcomeStatus = 'FOLLOWUP_IN_PROGRESS';

    return {
      intervention_case_id: inv.case_id,
      intervention_time: inv.created_at,
      organization_id: inv.organization_id ?? null,
      organization_name: inv.organization_id ? orgNameById.get(inv.organization_id) ?? null : null,
      area_label: sanitizeAreaLabel(caseObj?.location_label),
      emergency_level: caseObj?.emergency_level ?? null,
      case_status: caseObj?.status ?? 'UNKNOWN',
      intervention_outcome: inv.outcome ?? null,
      followup_count: caseFollowups.length,
      recorded_followup_outcomes: recordedFollowups.length,
      confirmed_followup_outcomes: confirmedFollowups.length,
      pending_followup_count: pendingFollowupCount,
      partner_outcome_confirmed: partnerOutcomeConfirmed,
      outcome_status: outcomeStatus,
      closed_successfully: caseClosed,
      data_origin: partitioned.origin,
      methodology_note:
        'Evaluates recorded intervention outcomes, non-pending follow-up outcome confirmations, and case closure separately so closure alone is not conflated with confirmed child welfare outcomes.',
    };
  });

  const { page, total, hasMore } = paginateItems(allResults, params.limit, params.offset);
  attachAnalyticsHeaders(res, {
    origin: partitioned.origin,
    demoCount: partitioned.demoCount,
    liveCount: partitioned.liveCount,
    totalCount: total,
    hasMore,
    dateFrom: range.start.toISOString(),
    dateTo: range.end.toISOString(),
  });

  return res.json(page);
});

deepAnalytics.get('/analytics/intervention-displacement', async (req, res) => {
  const input = deepQuerySchema.safeParse(req.query);
  if (!input.success) return res.status(400).json({ error: 'Invalid parameters' });
  const params = input.data;
  const range = parseDateRange(params);
  if (!range.valid) return res.status(400).json({ error: 'Invalid date range' });

  const { data: interventions, error: intErr } = await admin
    .from('case_interventions')
    .select(
      'case_id,organization_id,created_at,cases(case_code,child_description,status,location_label,latitude,longitude)',
    )
    .gte('created_at', range.start.toISOString())
    .lte('created_at', range.end.toISOString())
    .order('created_at', { ascending: false })
    .limit(50);
  if (intErr) return res.status(400).json({ error: sanitizeError(intErr) });

  const filteredInterventions = (interventions ?? []).filter((inv) => {
    const c = Array.isArray(inv.cases) ? inv.cases[0] : inv.cases;
    if (!c) return false;
    if (params.organization_id && inv.organization_id !== params.organization_id) return false;
    return matchesCaseFilters(c as { status?: string; location_label?: string }, {
      area: params.area,
      case_status: params.case_status,
    });
  });

  const partitioned = partitionByDataSource(filteredInterventions, params.data_source, (inv) => {
    const c = Array.isArray(inv.cases) ? inv.cases[0] : inv.cases;
    return (c as CaseOriginMeta | undefined) ?? null;
  });

  const allResults = [];
  for (const inv of partitioned.selected.slice(0, 30)) {
    const c = Array.isArray(inv.cases) ? inv.cases[0] : inv.cases;
    if (!c) continue;
    const typedCase = c as {
      latitude: number;
      longitude: number;
      location_label?: string | null;
      case_code?: string | null;
      description?: string | null;
    };
    const latIdx = Math.floor(Number(typedCase.latitude) / params.cell_size);
    const lonIdx = Math.floor(Number(typedCase.longitude) / params.cell_size);
    const invTime = new Date(inv.created_at);

    const beforeStart = new Date(invTime);
    beforeStart.setDate(beforeStart.getDate() - 30);
    const afterEnd = new Date(invTime);
    afterEnd.setDate(afterEnd.getDate() + 30);

    const latMin = (latIdx - 1) * params.cell_size;
    const latMax = (latIdx + 2) * params.cell_size;
    const lonMin = (lonIdx - 1) * params.cell_size;
    const lonMax = (lonIdx + 2) * params.cell_size;

    const { data: areaCases } = await admin
      .from('cases')
      .select('case_code,child_description,latitude,longitude,created_at')
      .gte('latitude', latMin)
      .lt('latitude', latMax)
      .gte('longitude', lonMin)
      .lt('longitude', lonMax)
      .gte('created_at', beforeStart.toISOString())
      .lt('created_at', afterEnd.toISOString())
      .limit(1000);

    const originTarget = classifyCaseOrigin(typedCase);
    const matchingAreaCases = (areaCases ?? []).filter((row) =>
      params.data_source === 'ALL' ? true : classifyCaseOrigin(row) === originTarget,
    );

    let targetBefore = 0;
    let targetAfter = 0;
    let adjacentBefore = 0;
    let adjacentAfter = 0;

    for (const row of matchingAreaCases) {
      const isTarget =
        Math.floor(Number(row.latitude) / params.cell_size) === latIdx &&
        Math.floor(Number(row.longitude) / params.cell_size) === lonIdx;
      const isBefore = new Date(row.created_at) < invTime;
      if (isTarget) {
        if (isBefore) targetBefore++;
        else targetAfter++;
      } else {
        if (isBefore) adjacentBefore++;
        else adjacentAfter++;
      }
    }

    const totalSample = targetBefore + targetAfter + adjacentBefore + adjacentAfter;
    const suppressed = totalSample < K_ANONYMITY_THRESHOLD;
    const possibleDisplacement = suppressed
      ? null
      : targetAfter < targetBefore && adjacentAfter > adjacentBefore;

    allResults.push({
      intervention_case_id: inv.case_id,
      area_label: sanitizeAreaLabel(typedCase.location_label),
      intervention_time: inv.created_at,
      intervention_area_change: suppressed ? null : targetAfter - targetBefore,
      nearby_area_change: suppressed ? null : adjacentAfter - adjacentBefore,
      possible_displacement_indicator: possibleDisplacement,
      suppressed,
      exploratory_only: true,
      data_origin: partitioned.origin,
      note: 'Exploratory 3x3 spatial-temporal comparison (±30 days); does NOT prove causation, control for reporting changes, or measure external factors.',
    });
  }

  const { page, total, hasMore } = paginateItems(allResults, params.limit, params.offset);
  attachAnalyticsHeaders(res, {
    origin: partitioned.origin,
    demoCount: partitioned.demoCount,
    liveCount: partitioned.liveCount,
    totalCount: total,
    hasMore,
    dateFrom: range.start.toISOString(),
    dateTo: range.end.toISOString(),
  });

  return res.json(page);
});

analyticsRouter.use(deepAnalytics);
