import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Field } from '../../components/Controls';
import { Thumb } from '../../components/Photos';
import { NavigationLink } from '../../components/NavigationLink';
import { useUi } from '../../app/ui';
import { useI18n } from '../../i18n';
import type { Category, DayItem, Trip } from '../../db/types';
import { builtinKindLabel, categoryLabel, expenseLabel } from '../../lib/labels';
import { dateRange, dayIndex, dayLabel, formatDuration, prettyDate, today } from '../../lib/dates';
import { dataUrlToBlob, humanSize } from '../../lib/images';
import { groupCheckItems } from '../../lib/checklist';
import { groupTickets } from '../../lib/ticket';
import { loadSyncConfig } from '../../lib/sync';
import { loadAccount } from '../../lib/account';
import {
  describeInviteError,
  fetchSharedTicketFiles,
  fetchSharedTrip,
  leaveInvite,
  pushSharedExpense,
  pushSharedItem,
  type SharedTicket,
  type SharedTicketFile,
  type SharedTripView,
} from '../../lib/invites';
import { useSharedInvites } from './useSharedInvites';
import { StatsTab } from '../stats/StatsTab';

/** Leaflet 與天氣都只在切到那個分頁時才載入，共筆頁不必為它們付首屏成本 */
const MapTab = lazy(() => import('../trip/MapTab').then((m) => ({ default: m.MapTab })));
const WeatherTab = lazy(() => import('../trip/WeatherTab').then((m) => ({ default: m.WeatherTab })));

/** 共筆頁一次預抓門票的總量上限：小票先抓好，開檔就不會被瀏覽器攔成新分頁；大檔一律按了才拿 */
const PREFETCH_TICKET_BYTES = 12 * 1024 * 1024;

const EMPTY_ITEMS: DayItem[] = [];
const EMPTY_EXPENSES: NonNullable<SharedTripView['expenses']> = [];
const EMPTY_CATEGORIES: Category[] = [];
const EMPTY_CHECKS: NonNullable<SharedTripView['checkItems']> = [];
const EMPTY_TICKETS: SharedTicket[] = [];

/**
 * 受邀者那一側：別人邀我一起記的旅行。
 *
 * 這一頁不讀 IndexedDB，也不往本機寫任何一筆。共筆的資料只有一個家——邀請人那份帳本，
 * 在這裡看到的就是那一趟現在的樣子；按下去記的那一筆也是直接寫進他的帳本，
 * 他下次同步就收到。這樣兩個人不會各持一份同名的旅行，也免掉了合併的糾結。
 */
export function SharedTripsPage() {
  const { toast, ask } = useUi();
  const { t } = useI18n();
  const nav = useNavigate();
  const { tripId } = useParams();
  const shared = useSharedInvites();
  const [leaving, setLeaving] = useState<string | null>(null);
  const [reloading, setReloading] = useState(false);

  const reload = async () => {
    setReloading(true);
    try {
      await shared.reload();
    } finally {
      setReloading(false);
    }
  };

  if (!shared.enabled || !shared.cfg) {
    return (
      <div className="card">
        <h3>{t('invite.mineTitle')}</h3>
        <p className="tiny">{t('invite.needCfg')}</p>
        <Link className="btn btn-sm" to="/settings">
          {t('share.needSyncCta')}
        </Link>
      </div>
    );
  }

  if (tripId) {
    return (
      <SharedTripDetail
        tripId={tripId}
        onBack={() => {
          nav('/shared');
          void reload();
        }}
      />
    );
  }

  const rows = shared.rows;

  return (
    <div className="card">
      <div className="row-between wrap" style={{ gap: 'var(--sp-3)' }}>
        <div>
          <h3>{t('invite.mineTitle')}</h3>
          <p className="tiny" style={{ marginBottom: 0 }}>{t('invite.mineIntro', { email: shared.email })}</p>
        </div>
        <button className="btn btn-sm" type="button" onClick={() => void reload()} disabled={reloading}>
          {reloading ? t('share.sending') : t('share.refresh')}
        </button>
      </div>

      {shared.error ? (
        <p className="tiny" role="alert" style={{ marginTop: 'var(--sp-2)' }}>{shared.error}</p>
      ) : null}

      {rows === null ? (
        <p className="tiny">{t('share.sending')}</p>
      ) : rows.length === 0 ? (
        <p className="tiny">{t('invite.empty')}</p>
      ) : (
        <ul className="list">
          {rows.map((row) => (
            <li key={row.id} className="row" style={{ justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <div>
                <strong>{row.tripName || row.tripId}</strong>
                <div className="tiny">
                  {row.ownerName ? t('invite.byOwner', { name: row.ownerName }) : row.owner} ·{' '}
                  {row.role === 'read' ? t('invite.readonlyTag') : t('invite.roleWrite')}
                </div>
              </div>
              <div className="row" style={{ gap: 6 }}>
                <button
                  className="btn btn-sm btn-primary"
                  onClick={() => nav(`/shared/${encodeURIComponent(row.tripId)}`)}
                >
                  {t('invite.open')}
                </button>
                <button
                  className="btn btn-sm"
                  disabled={leaving !== null}
                  onClick={async () => {
                    const cfg = shared.cfg;
                    if (!cfg) return;
                    if (!(await ask(t('invite.leaveQ'), { confirmLabel: t('invite.leave'), danger: true }))) return;
                    setLeaving(row.id);
                    try {
                      await leaveInvite(cfg, row.tripId);
                      toast(t('invite.left'));
                      await reload();
                    } catch (err) {
                      toast(describeInviteError(err, t), { kind: 'error' });
                    } finally {
                      setLeaving(null);
                    }
                  }}
                >
                  {t('invite.leave')}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {shared.stale && rows && rows.length ? (
        <p className="tiny">{t('invite.cached')}</p>
      ) : null}
      {rows?.some((row) => row.role !== 'read') ? (
        <p className="tiny">{t('invite.sharedNote')}</p>
      ) : null}
      <div className="row" style={{ marginTop: 8 }}>
        <Link className="btn btn-sm" to="/">
          {t('nav.trips')}
        </Link>
      </div>
    </div>
  );
}

/** 金額顯示：共筆只看這一趟，所以用這趟自己的基準幣別當預設單位 */
function money(v: number, currency: string, locale: string): string {
  try {
    return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(v);
  } catch {
    return `${currency} ${v.toFixed(2)}`;
  }
}

/** 內建行程類型（伺服器 share.js 的 ITEM_KINDS）：邀請人還沒推分類清單時用這組兜底 */
const FALLBACK_KIND_KEYS = ['transport', 'stay', 'food', 'sight', 'activity', 'other'];

/** 共筆表單的預設日期：今天落在這趟裡就用今天，否則回到第一天（就算填了範圍外，伺服器也會自己夾回來） */
function sharedDate(trip: Trip): string {
  const now = today();
  return now >= trip.startDate && now <= trip.endDate ? now : trip.startDate;
}

type SharedTab = 'plan' | 'weather' | 'checklist' | 'tickets' | 'money' | 'stats' | 'map';

type TicketViewing = { ticket: SharedTicket; blob: Blob };

function SharedTripDetail({ tripId, onBack }: { tripId: string; onBack: () => void }) {
  const { toast } = useUi();
  const { t, locale } = useI18n();
  // 只讀一次：loadSyncConfig() 每次回的是新解析出來的物件，放進 useEffect 的依賴迴圈
  // 就變成「渲染 → fetch → setView → 渲染」的無限迴路（實測把 /shared 打到 429）。
  const cfg = useMemo(() => loadSyncConfig(), []);
  const [view, setView] = useState<SharedTripView | null>(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<SharedTab>('plan');
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [category, setCategory] = useState('');
  const [eDate, setEDate] = useState('');
  // 行程表單收在一個按鈕後面：手機上五個欄位同時展開，這一頁就變成一長條輸入框
  const [addingItem, setAddingItem] = useState(false);
  const [itemBusy, setItemBusy] = useState(false);
  const [iDate, setIDate] = useState('');
  const [iKind, setIKind] = useState('');
  const [iTitle, setITitle] = useState('');
  const [iStart, setIStart] = useState('');
  const [iEnd, setIEnd] = useState('');
  const [iLoc, setILoc] = useState('');
  const [iNote, setINote] = useState('');

  const [checkCollapsed, setCheckCollapsed] = useState<Set<string>>(() => new Set());
  const [ticketCollapsed, setTicketCollapsed] = useState<Set<string>>(() => new Set());
  const [viewing, setViewing] = useState<TicketViewing | null>(null);
  const filesRef = useRef<Record<string, Blob>>({});
  const requestedRef = useRef<Set<string>>(new Set());
  const [files, setFiles] = useState<Record<string, Blob>>({});
  const [ticketState, setTicketState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [ticketBusy, setTicketBusy] = useState<string | null>(null);
  const [pendingIds, setPendingIds] = useState<Set<string>>(() => new Set());
  const [missingIds, setMissingIds] = useState<Set<string>>(() => new Set());

  const load = useCallback(async () => {
    if (!cfg) {
      setError(t('invite.needCfg'));
      return;
    }
    try {
      setView(await fetchSharedTrip(cfg, tripId));
      setError('');
    } catch (err) {
      setError(describeInviteError(err, t));
    }
  }, [cfg, tripId, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const items = view?.items ?? EMPTY_ITEMS;
  const expenses = view?.expenses ?? EMPTY_EXPENSES;
  const categories = view?.categories ?? EMPTY_CATEGORIES;
  const checkItems = view?.checkItems ?? EMPTY_CHECKS;
  const tickets = view?.tickets ?? EMPTY_TICKETS;

  const expenseCategories = useMemo(() => categories.filter((c) => c.kind === 'expense'), [categories]);
  const itemCategories = useMemo(() => categories.filter((c) => c.kind === 'item'), [categories]);
  const kindOptions = useMemo(
    () =>
      itemCategories.length
        ? itemCategories.map((c) => ({ value: String(c.key ?? c.id), label: categoryLabel(c) }))
        : FALLBACK_KIND_KEYS.map((k) => ({ value: k, label: builtinKindLabel('item', k) })),
    [itemCategories],
  );
  const kindDefault = kindOptions[0]?.value ?? 'other';

  /** 一個行程項的類型該怎麼唸：有分類列就用它（含擁有者改過的名字），否則回到內建文案 */
  const kindLabel = (it: DayItem): string => {
    const c = itemCategories.find((x) => x.key === it.kind || x.id === it.kind);
    return c ? categoryLabel(c) : builtinKindLabel('item', it.kind);
  };

  /** 整趟的每一天都列出來（沒有行程的那天也留著），才不會看起來像資料漏了 */
  const days = useMemo(() => {
    if (!view) return [];
    const byDate = new Map<string, DayItem[]>();
    for (const it of view.items) {
      const arr = byDate.get(it.date) ?? [];
      arr.push(it);
      byDate.set(it.date, arr);
    }
    const range = dateRange(view.trip.startDate, view.trip.endDate);
    const seen = new Set(range);
    const out = range.map((date) => ({ date, list: byDate.get(date) ?? [] }));
    // 舊資料或手動改過的行程項可能落在區間外；不要因為日期拉錯就把那一項藏起來
    for (const [date, list] of byDate) {
      if (!seen.has(date)) out.push({ date, list });
    }
    return out;
  }, [view]);

  const checkGroups = useMemo(() => groupCheckItems(checkItems), [checkItems]);
  const showCheckHeadings = checkGroups.some((group) => group.name !== null);
  const checkDone = checkItems.filter((item) => item.done).length;
  const checkPercent = checkItems.length ? Math.round((checkDone / checkItems.length) * 100) : 0;

  const ticketGroups = useMemo(() => groupTickets(tickets), [tickets]);
  const showTicketHeadings = ticketGroups.some((group) => group.name !== null);
  const ticketBytes = useMemo(() => tickets.reduce((sum, ticket) => sum + (Number(ticket.size) || 0), 0), [tickets]);

  const commitFiles = useCallback((rows: SharedTicketFile[]) => {
    if (!rows.length) return;
    const next = { ...filesRef.current };
    for (const row of rows) {
      if (row?.id && row.data) next[row.id] = dataUrlToBlob(row.data);
    }
    filesRef.current = next;
    setFiles(next);
  }, []);

  const fetchFiles = useCallback(
    async (ids: string[]) => {
      if (!cfg || !ids.length) return;
      const need = ids.filter((id) => !filesRef.current[id] && !requestedRef.current.has(id));
      if (!need.length) return;
      for (const id of need) requestedRef.current.add(id);
      setTicketState('loading');
      try {
        // 一趟最多 30 張，伺服器一批只收 20 個 id：預抓要自己切批，
        // 不然第 21 張之後會一直被 requestedRef 當成「已經在抓」而永遠抓不到。
        for (let i = 0; i < need.length; i += 20) {
          const batch = need.slice(i, i + 20);
          const r = await fetchSharedTicketFiles(cfg, tripId, batch);
          commitFiles(r.tickets ?? []);
          const have = new Set((r.tickets ?? []).map((row) => row.id));
          setPendingIds((current) => {
            const next = new Set(current);
            for (const id of have) next.delete(id);
            for (const id of r.pending ?? []) next.add(id);
            return next;
          });
          setMissingIds((current) => {
            const next = new Set(current);
            for (const id of have) next.delete(id);
            for (const id of r.missing ?? []) next.add(id);
            return next;
          });
        }
        setTicketState('ready');
      } catch {
        for (const id of need) requestedRef.current.delete(id);
        setTicketState('error');
      }
    },
    [cfg, commitFiles, tripId],
  );

  // 小票先在背景抓好，按下「開啟」時才不會因為非同步抓檔被瀏覽器攔成新分頁。
  // 大檔（總量超過門檻）不預抓：共筆可能一次帶 20 張 10 MB 的 PDF，吃完手機記憶體不是好意。
  useEffect(() => {
    if (tab !== 'tickets' || !tickets.length || ticketBytes > PREFETCH_TICKET_BYTES) return;
    void fetchFiles(tickets.map((ticket) => ticket.id));
  }, [tab, tickets, ticketBytes, fetchFiles]);

  const canWrite = view?.grant?.role !== 'read';

  async function refresh() {
    setRefreshing(true);
    requestedRef.current.clear();
    setPendingIds(new Set());
    setMissingIds(new Set());
    try {
      await load();
    } finally {
      setRefreshing(false);
    }
  }

  async function save() {
    const value = Number(amount.replace(/,/g, ''));
    if (!Number.isFinite(value) || value <= 0) {
      toast(t('expense.amountRequired'), { kind: 'error' });
      return;
    }
    if (!view) return;
    setBusy(true);
    try {
      await pushSharedExpense(cfg!, tripId, {
        date: eDate || sharedDate(view.trip),
        amount: value,
        currency: view.trip.baseCurrency,
        category: category || undefined,
        note: note.trim() || undefined,
        payee: loadAccount()?.user.name || undefined,
      });
      toast(t('share.sent'));
      setAmount('');
      setNote('');
      await load();
    } catch (err) {
      toast(describeInviteError(err, t), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }

  async function saveItem() {
    const title = iTitle.trim();
    if (!title || !view) {
      toast(t('item.titleRequired'), { kind: 'error' });
      return;
    }
    const acct = loadAccount()?.user;
    const who = acct?.name || acct?.email || '';
    // 備註是這一趟裡「誰排的」唯一留痕的地方：支出有代墊人可填，行程項沒有那個欄位。
    // 使用者自己寫的備註放前面，加入者資訊接在後面，兩者都不丟。
    const attribution = who ? t('invite.addedBy', { name: who }) : '';
    const itemNote = [iNote.trim(), attribution].filter(Boolean).join(' · ');
    setItemBusy(true);
    try {
      await pushSharedItem(cfg!, tripId, {
        date: iDate || sharedDate(view.trip),
        kind: iKind || kindDefault,
        title,
        startTime: iStart || null,
        endTime: iEnd || null,
        location: iLoc.trim() || undefined,
        note: itemNote || undefined,
      });
      toast(t('share.sent'));
      setITitle('');
      setIStart('');
      setIEnd('');
      setILoc('');
      setINote('');
      setAddingItem(false);
      await load();
    } catch (err) {
      toast(describeInviteError(err, t), { kind: 'error' });
    } finally {
      setItemBusy(false);
    }
  }

  function toggleCheck(key: string) {
    setCheckCollapsed((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function toggleTicket(key: string) {
    setTicketCollapsed((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function blobFor(ticket: SharedTicket): Promise<Blob | null> {
    const cached = filesRef.current[ticket.id];
    if (cached) return cached;
    if (!cfg) return null;
    try {
      const r = await fetchSharedTicketFiles(cfg, tripId, [ticket.id]);
      commitFiles(r.tickets ?? []);
      const blob = filesRef.current[ticket.id] ?? null;
      if (!blob) {
        if ((r.pending ?? []).includes(ticket.id)) {
          setPendingIds((current) => new Set(current).add(ticket.id));
          requestedRef.current.add(ticket.id);
        } else {
          setMissingIds((current) => new Set(current).add(ticket.id));
        }
      }
      return blob;
    } catch {
      toast(t('invite.ticketLoadFailed'), { kind: 'error' });
      return null;
    }
  }

  async function openTicket(ticket: SharedTicket) {
    if (ticketBusy) return;
    const pending = pendingIds.has(ticket.id) || missingIds.has(ticket.id);
    if (pending) {
      toast(t(missingIds.has(ticket.id) ? 'invite.ticketUnavailable' : 'ticket.notDownloaded'), { kind: 'error' });
      return;
    }
    if (!filesRef.current[ticket.id] && requestedRef.current.has(ticket.id)) {
      toast(t('invite.ticketLoading'));
      return;
    }
    setTicketBusy(ticket.id);
    try {
      const blob = await blobFor(ticket);
      if (!blob) {
        toast(t('ticket.notDownloaded'), { kind: 'error' });
        return;
      }
      if (ticket.kind === 'image') {
        setViewing({ ticket, blob });
        return;
      }
      const url = URL.createObjectURL(blob);
      const win = window.open(url, '_blank');
      if (!win) {
        downloadBlob(blob, ticket.name);
        toast(t('invite.ticketDownloaded'));
      } else {
        win.opener = null;
      }
      // 新分頁會自己抓住這份 blob；留五分鐘再回收，太早撤掉 PDF 檢視器會空白
      setTimeout(() => URL.revokeObjectURL(url), 5 * 60_000);
    } finally {
      setTicketBusy(null);
    }
  }

  async function downloadTicket(ticket: SharedTicket) {
    if (ticketBusy) return;
    if (pendingIds.has(ticket.id) || missingIds.has(ticket.id)) {
      toast(t(missingIds.has(ticket.id) ? 'invite.ticketUnavailable' : 'ticket.notDownloaded'), { kind: 'error' });
      return;
    }
    setTicketBusy(ticket.id);
    try {
      const blob = await blobFor(ticket);
      if (!blob) {
        toast(t('ticket.notDownloaded'), { kind: 'error' });
        return;
      }
      downloadBlob(blob, ticket.name);
    } finally {
      setTicketBusy(null);
    }
  }

  if (!view) {
    return (
      <div className="card">
        <h3>{t('invite.mineTitle')}</h3>
        <p className="tiny">{error || t('share.sending')}</p>
        <div className="row">
          <button className="btn btn-sm" onClick={() => void refresh()}>
            {t('share.refresh')}
          </button>
          <button className="btn btn-sm" onClick={onBack}>
            {t('nav.backToList')}
          </button>
        </div>
      </div>
    );
  }

  const budget = Number(view.trip.budget ?? 0);
  const budgetPercent = budget > 0 ? Math.min(100, Math.round((view.totals.baseAmount / budget) * 100)) : 0;
  const tabs: { id: SharedTab; label: string }[] = [
    { id: 'plan', label: t('tab.plan') },
    { id: 'weather', label: t('tab.weather') },
    { id: 'checklist', label: t('tab.checklist') },
    { id: 'tickets', label: t('tab.tickets') },
    { id: 'money', label: t('tab.money') },
    { id: 'stats', label: t('tab.stats') },
    { id: 'map', label: t('tab.map') },
  ];

  return (
    <div className="card">
      <div className="row-between wrap" style={{ gap: 'var(--sp-3)' }}>
        <div style={{ minWidth: 0 }}>
          <div className="row wrap" style={{ gap: 'var(--sp-2)', alignItems: 'center' }}>
            <h2 style={{ margin: 0 }}>{view.trip.name}</h2>
            <span className="badge">{canWrite ? t('invite.roleWrite') : t('invite.readonlyTag')}</span>
          </div>
          <p className="tiny" style={{ margin: '6px 0 0' }}>
            {prettyDate(view.trip.startDate, { withYear: true })} – {prettyDate(view.trip.endDate, { withYear: true })}
            {' · '}
            {t('detail.budgetLine', { amt: money(budget, view.trip.baseCurrency, locale) })}
          </p>
          <p className="tiny" style={{ margin: '2px 0 0' }}>
            {view.ownerName ? t('invite.byOwner', { name: view.ownerName }) : t('invite.yourInvite')}
            {' · '}
            {t('invite.summary', {
              items: view.totals.items,
              expenses: view.totals.expenses,
              amt: money(view.totals.baseAmount, view.trip.baseCurrency, locale),
            })}
          </p>
        </div>
        <div className="row wrap">
          <button className="btn btn-sm" onClick={() => void refresh()} disabled={refreshing}>
            {refreshing ? t('share.sending') : t('share.refresh')}
          </button>
          <button className="btn btn-sm" onClick={onBack}>
            {t('invite.mineTitle')}
          </button>
        </div>
      </div>

      {budget > 0 ? (
        <div
          className="bar"
          style={{ marginTop: 'var(--sp-3)' }}
          role="progressbar"
          aria-label={t('detail.budgetLine', { amt: money(budget, view.trip.baseCurrency, locale) })}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={budgetPercent}
        >
          <span
            style={{
              width: `${budgetPercent}%`,
              background: view.totals.baseAmount > budget ? 'var(--danger)' : 'var(--brand)',
            }}
          />
        </div>
      ) : null}

      {view.trip.companions?.length ? (
        <div className="row wrap" style={{ gap: 'var(--sp-2)', marginTop: 'var(--sp-3)' }}>
          <span className="tiny">{t('trip.companionCount', { n: view.trip.companions.length })}</span>
          {view.trip.companions.map((name) => (
            <span className="chip" key={name}>{name}</span>
          ))}
        </div>
      ) : null}

      {view.trip.notes?.trim() ? (
        <div style={{ marginTop: 'var(--sp-3)' }}>
          <div className="tiny" style={{ fontWeight: 700 }}>{t('invite.notesLabel')}</div>
          <p className="tiny" style={{ margin: '2px 0 0', whiteSpace: 'pre-wrap' }}>{view.trip.notes}</p>
        </div>
      ) : null}

      <p className="tiny" style={{ marginTop: 'var(--sp-3)' }}>
        {t(canWrite ? 'invite.sharedNote' : 'invite.readonlyNote')}
      </p>

      <div className="tabs" role="tablist" style={{ marginTop: 'var(--sp-3)' }}>
        {tabs.map((x) => (
          <button
            key={x.id}
            role="tab"
            aria-selected={tab === x.id}
            aria-controls="shared-trip-tab-panel"
            onClick={() => setTab(x.id)}
          >
            {x.label}
          </button>
        ))}
      </div>

      <div id="shared-trip-tab-panel" role="tabpanel" aria-label={tabs.find((x) => x.id === tab)?.label}>
        {tab === 'plan' ? (
          <>
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'baseline', marginTop: 12, gap: 8 }}>
              <h3 style={{ margin: 0 }}>{t('invite.itineraryTitle')}</h3>
              {canWrite ? (
                <button className="btn btn-sm" onClick={() => setAddingItem((v) => !v)} aria-expanded={addingItem}>
                  {t('invite.addItem')}
                </button>
              ) : null}
            </div>

            {canWrite && addingItem ? (
              <div className="stack-s" style={{ marginTop: 8 }}>
                <div className="row wrap" style={{ gap: 8, alignItems: 'flex-end' }}>
                  <Field label={t('common.date')}>
                    <input type="date" value={iDate || sharedDate(view.trip)} onChange={(e) => setIDate(e.target.value)} />
                  </Field>
                  <Field label={t('item.kind')}>
                    <select value={iKind || kindDefault} onChange={(e) => setIKind(e.target.value)}>
                      {kindOptions.map((k) => (
                        <option key={k.value} value={k.value}>
                          {k.label}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label={t('item.start')}>
                    <input type="time" value={iStart} onChange={(e) => setIStart(e.target.value)} />
                  </Field>
                  <Field label={t('item.end')}>
                    <input type="time" value={iEnd} onChange={(e) => setIEnd(e.target.value)} />
                  </Field>
                </div>
                <Field label={t('item.title')}>
                  <input
                    value={iTitle}
                    onChange={(e) => setITitle(e.target.value)}
                    maxLength={160}
                    autoFocus
                    placeholder={t('item.titlePlaceholder')}
                  />
                </Field>
                <div className="row wrap" style={{ gap: 8, alignItems: 'flex-end' }}>
                  <Field label={t('item.location')}>
                    <input className="grow" value={iLoc} onChange={(e) => setILoc(e.target.value)} maxLength={200} placeholder={t('item.locationPlaceholder')} />
                  </Field>
                  <button className="btn btn-primary btn-sm" onClick={() => void saveItem()} disabled={itemBusy}>
                    {itemBusy ? t('share.sending') : t('invite.addItemSave')}
                  </button>
                </div>
                <Field label={t('item.note')}>
                  <input value={iNote} onChange={(e) => setINote(e.target.value)} maxLength={2000} />
                </Field>
              </div>
            ) : null}

            {days.length === 0 ? (
              <p className="tiny">{t('invite.itemEmpty')}</p>
            ) : (
              days.map((day) => {
                const n = dayIndex(view.trip.startDate, day.date);
                return (
                  <div key={day.date} style={{ marginTop: 12 }}>
                    <p className="tiny" style={{ margin: '0 0 4px' }}>
                      <strong>{n ? `${dayLabel(n)} · ` : ''}{prettyDate(day.date)}</strong> · {t('invite.dayCount', { n: day.list.length })}
                    </p>
                    {day.list.length === 0 ? (
                      <p className="tiny" style={{ margin: 0 }}>{t('invite.dayEmpty')}</p>
                    ) : (
                      <ul className="list">
                        {day.list.map((it) => {
                          const when = formatDuration(it.startTime, it.endTime);
                          return (
                            <li key={it.id}>
                              <div className="row" style={{ gap: 8, alignItems: 'flex-start' }}>
                                <span className="tiny" style={{ display: 'inline-block', minWidth: '3.6em', paddingTop: 2 }}>
                                  {when || '—'}
                                </span>
                                <div style={{ minWidth: 0, flex: 1 }}>
                                  <div><strong>{it.title}</strong></div>
                                  <div className="tiny">
                                    {kindLabel(it)}
                                    {it.location ? ` · ${it.location}` : ''}
                                  </div>
                                  {it.note?.trim() ? (
                                    <div className="tiny" style={{ whiteSpace: 'pre-wrap', marginTop: 2 }}>{it.note}</div>
                                  ) : null}
                                </div>
                                <NavigationLink lat={it.lat} lng={it.lng} title={it.title} compact />
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                );
              })
            )}
          </>
        ) : null}

        {tab === 'weather' ? (
          <Suspense fallback={<p className="tiny">{t('weather.loading')}</p>}>
            <WeatherTab trip={view.trip} items={items} />
          </Suspense>
        ) : null}

        {tab === 'checklist' ? (
          <section className="stack" aria-label={t('checklist.title')} style={{ marginTop: 12 }}>
            <div className="row-between wrap" style={{ gap: 'var(--sp-3)' }}>
              <div>
                <h3 style={{ margin: 0 }}>{t('checklist.title')}</h3>
                <p className="tiny" style={{ marginBottom: 0 }}>{t('invite.checklistReadOnly')}</p>
              </div>
              {checkItems.length ? (
                <span className="badge" role="status">{t('checklist.progress', { done: checkDone, total: checkItems.length })}</span>
              ) : null}
            </div>
            {checkItems.length ? (
              <div
                className="bar checklist-progress"
                role="progressbar"
                aria-label={t('checklist.progress', { done: checkDone, total: checkItems.length })}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={checkPercent}
              >
                <span style={{ width: `${checkPercent}%` }} />
              </div>
            ) : null}
            {checkItems.length === 0 ? (
              <div className="empty checklist-empty">
                <div className="big" aria-hidden="true">✓</div>
                <h4>{t('checklist.emptyTitle')}</h4>
                <p className="tiny">{t('checklist.emptyBody')}</p>
              </div>
            ) : (
              <div className={`check-groups${showCheckHeadings ? '' : ' is-flat'}`}>
                {checkGroups.map((group) => {
                  const groupDone = group.items.filter((item) => item.done).length;
                  const isCollapsed = showCheckHeadings && checkCollapsed.has(group.key);
                  const label = group.name ?? t('checklist.ungrouped');
                  return (
                    <section className="check-group" key={group.key || '__ungrouped'}>
                      {showCheckHeadings ? (
                        <div className="check-group-head">
                          <button
                            type="button"
                            className="check-group-toggle"
                            aria-expanded={!isCollapsed}
                            aria-label={t(isCollapsed ? 'checklist.expandGroup' : 'checklist.collapseGroup', { group: label })}
                            onClick={() => toggleCheck(group.key)}
                          >
                            <span className="check-group-chevron" aria-hidden="true">{isCollapsed ? '▸' : '▾'}</span>
                            <span className="check-group-name">{label}</span>
                            <span className="badge check-group-count" role="status">
                              {groupDone} / {group.items.length}
                            </span>
                          </button>
                        </div>
                      ) : null}
                      {isCollapsed ? null : (
                        <ul className="check-list">
                          {group.items.map((item) => (
                            <li key={item.id} className={`check-row${item.done ? ' is-done' : ''}`}>
                              <input
                                type="checkbox"
                                checked={item.done}
                                readOnly
                                disabled
                                aria-label={t(item.done ? 'checklist.markOpen' : 'checklist.markDone', { text: item.text })}
                              />
                              <span className="check-text">{item.text}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </section>
                  );
                })}
              </div>
            )}
          </section>
        ) : null}

        {tab === 'tickets' ? (
          <section className="tickets" aria-label={t('ticket.title')} style={{ marginTop: 12 }}>
            <div className="row-between wrap" style={{ gap: 'var(--sp-3)' }}>
              <div>
                <h3 style={{ margin: 0 }}>{t('ticket.title')}</h3>
                <p className="tiny" style={{ marginBottom: 0 }}>{t('invite.ticketsNote')}</p>
              </div>
              {tickets.length ? <span className="badge" role="status">{t('invite.ticketCount', { n: tickets.length })}</span> : null}
            </div>

            {ticketState === 'loading' ? <p className="tiny spin">{t('invite.ticketLoading')}</p> : null}
            {ticketState === 'error' ? (
              <p className="tiny" role="alert" style={{ color: 'var(--danger)' }}>
                {t('invite.ticketLoadFailed')}{' '}
                <button className="btn btn-sm" type="button" onClick={() => void fetchFiles(tickets.map((ticket) => ticket.id))}>
                  {t('share.refresh')}
                </button>
              </p>
            ) : null}

            {tickets.length === 0 ? (
              <div className="empty tickets-empty">
                <div className="big" aria-hidden="true">🎫</div>
                <h4>{t('ticket.emptyTitle')}</h4>
                <p className="tiny">{t('ticket.emptyBody')}</p>
              </div>
            ) : (
              <div className={`ticket-groups${showTicketHeadings ? '' : ' is-flat'}`}>
                {ticketGroups.map((group) => {
                  const isCollapsed = showTicketHeadings && ticketCollapsed.has(group.key);
                  const label = group.name ?? t('ticket.ungrouped');
                  return (
                    <section className="ticket-group" key={group.key ? `g:${group.key}` : '__ungrouped'}>
                      {showTicketHeadings ? (
                        <div className="ticket-group-head">
                          <button
                            type="button"
                            className="ticket-group-toggle"
                            aria-expanded={!isCollapsed}
                            aria-label={t(isCollapsed ? 'ticket.expandGroup' : 'ticket.collapseGroup', { group: label })}
                            onClick={() => toggleTicket(group.key)}
                          >
                            <span className="ticket-group-chevron" aria-hidden="true">{isCollapsed ? '▸' : '▾'}</span>
                            <span className="ticket-group-name">{label}</span>
                            <span className="badge ticket-group-count" role="status">{group.tickets.length}</span>
                          </button>
                        </div>
                      ) : null}
                      {isCollapsed ? null : (
                        <ul className="ticket-list">
                          {group.tickets.map((ticket) => {
                            const blob = files[ticket.id];
                            const pending = pendingIds.has(ticket.id) || missingIds.has(ticket.id);
                            const working = ticketBusy === ticket.id;
                            return (
                              <li key={ticket.id} className="ticket-item">
                                <div className={`ticket-row${pending ? ' is-pending' : ''}`}>
                                  <button
                                    type="button"
                                    className="ticket-thumb"
                                    onClick={() => void openTicket(ticket)}
                                    aria-label={t('ticket.openAria', { name: ticket.name })}
                                    disabled={pending || working}
                                  >
                                    {ticket.kind === 'image' && blob ? (
                                      <Thumb blob={blob} alt="" />
                                    ) : (
                                      <span className={`ticket-kind ${ticket.kind}`} aria-hidden="true">
                                        {ticket.kind === 'pdf' ? t('ticket.pdf') : t('ticket.image')}
                                      </span>
                                    )}
                                  </button>
                                  <div className="ticket-info">
                                    <div className="ticket-name" title={ticket.name}>{ticket.name}</div>
                                    <div className="tiny">
                                      {ticket.kind === 'pdf' ? t('ticket.pdf') : t('ticket.image')}
                                      {' · '}
                                      {humanSize(ticket.size)}
                                      {pending ? <span className="ticket-pending"> · {t('ticket.pending')}</span> : null}
                                    </div>
                                    <div className="tiny ticket-group-label">
                                      {t('ticket.groupLabel', { group: group.name ?? t('ticket.ungrouped') })}
                                    </div>
                                  </div>
                                  <div className="ticket-tools">
                                    <button
                                      type="button"
                                      className="btn btn-sm"
                                      onClick={() => void openTicket(ticket)}
                                      disabled={pending || working}
                                      aria-label={t('ticket.openAria', { name: ticket.name })}
                                    >
                                      {working ? t('share.sending') : t('ticket.open')}
                                    </button>
                                    <button
                                      type="button"
                                      className="btn btn-sm"
                                      onClick={() => void downloadTicket(ticket)}
                                      disabled={pending || working}
                                      aria-label={t('ticket.downloadAria', { name: ticket.name })}
                                    >
                                      {t('ticket.download')}
                                    </button>
                                  </div>
                                </div>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </section>
                  );
                })}
              </div>
            )}
          </section>
        ) : null}

        {tab === 'money' ? (
          <section className="stack" style={{ marginTop: 12 }}>
            <div className="row-between wrap" style={{ gap: 'var(--sp-3)' }}>
              <div>
                <h3 style={{ margin: 0 }}>{t('invite.expensesTitle')}</h3>
                <p className="tiny" style={{ marginBottom: 0 }}>{t('invite.expensesCount', { n: view.totals.expenses })}</p>
              </div>
              <span className="badge">{money(view.totals.baseAmount, view.trip.baseCurrency, locale)}</span>
            </div>

            {canWrite ? (
              <div className="row wrap" style={{ gap: 8, alignItems: 'flex-end' }}>
                <Field label={t('common.date')}>
                  <input type="date" value={eDate || sharedDate(view.trip)} onChange={(e) => setEDate(e.target.value)} />
                </Field>
                <Field label={t('common.amount')} hint={view.trip.baseCurrency}>
                  <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder={t('share.amountPlaceholder')} />
                </Field>
                <Field label={t('common.category')}>
                  <select value={category} onChange={(e) => setCategory(e.target.value)}>
                    <option value="">{t('common.uncategorized')}</option>
                    {expenseCategories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {categoryLabel(c)}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label={t('expense.note')}>
                  <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
                </Field>
                <button className="btn btn-primary btn-sm" onClick={() => void save()} disabled={busy}>
                  {busy ? t('share.sending') : t('invite.addSpend')}
                </button>
              </div>
            ) : (
              <p className="tiny">{t('invite.errReadonly')}</p>
            )}

            <ul className="list" style={{ marginTop: 8 }}>
              {expenses
                .slice()
                .reverse()
                .map((e) => {
                  const cat = expenseCategories.find((c) => c.id === e.category || c.key === e.category);
                  return (
                    <li key={e.id} className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
                      <span>
                        {e.date} · {expenseLabel(e, cat)}
                        {e.payee ? ` · ${e.payee}` : ''}
                      </span>
                      <span>
                        {money(e.amount, e.currency, locale)}
                        {e.currency !== view.trip.baseCurrency ? (
                          <span className="tiny"> · {money(e.baseAmount, view.trip.baseCurrency, locale)}</span>
                        ) : null}
                      </span>
                    </li>
                  );
                })}
              {expenses.length === 0 ? <li className="tiny">{t('invite.sharedEmpty')}</li> : null}
            </ul>
          </section>
        ) : null}

        {tab === 'stats' ? (
          <div style={{ marginTop: 12 }}>
            <StatsTab trip={view.trip} expenses={expenses} items={items} categories={categories} />
          </div>
        ) : null}

        {tab === 'map' ? (
          <div style={{ marginTop: 12 }}>
            <Suspense fallback={<p className="tiny">{t('map.loading')}</p>}>
              <MapTab trip={view.trip} items={items} onOpen={() => undefined} readOnly />
            </Suspense>
          </div>
        ) : null}
      </div>

      {viewing ? (
        <SharedTicketPreview
          ticket={viewing.ticket}
          blob={viewing.blob}
          onClose={() => setViewing(null)}
          onDownload={() => void downloadTicket(viewing.ticket)}
        />
      ) : null}
    </div>
  );
}

function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function SharedTicketPreview({
  ticket,
  blob,
  onClose,
  onDownload,
}: {
  ticket: SharedTicket;
  blob: Blob;
  onClose: () => void;
  onDownload: () => void;
}) {
  const { t } = useI18n();
  const [url, setUrl] = useState('');

  useEffect(() => {
    const next = URL.createObjectURL(blob);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [blob]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose]);

  return (
    <div
      className="lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={ticket.name}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="lb-top">
        <span className="badge">{ticket.name}</span>
        <button className="icon-btn lb-close" onClick={onClose} aria-label={t('common.close')}>
          ✕
        </button>
      </div>
      <div className="lb-stage">
        {url ? <img src={url} alt={ticket.name} className="lb-img" /> : null}
      </div>
      <div className="lb-foot">
        <div className="tiny">{humanSize(ticket.size)}</div>
        <button type="button" className="btn btn-sm" onClick={onDownload}>
          {t('ticket.download')}
        </button>
      </div>
    </div>
  );
}
