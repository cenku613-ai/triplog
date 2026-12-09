import { useCallback, useEffect, useMemo, useState } from 'react';
import { useI18n } from '../../i18n';
import { loadAccount } from '../../lib/account';
import {
  describeInviteError,
  liveInvites,
  myInvites,
  type InviteRow,
} from '../../lib/invites';
import { loadSyncConfig, type SyncConfig } from '../../lib/sync';
import { isSessionToken } from '../../lib/tokens';

/**
 * 「別人邀我一起記的行程」清單。
 *
 * 首頁與 /shared 都需要它，但兩邊不該各自打一次 API、也不該在離線時把入口整個藏起來。
 * 所以清單的最後一次成功結果按登入信箱存在 localStorage：
 * - 快取一定綁著 loadAccount() 的信箱，換帳號不會看到上一個人的共筆；
 * - 有快取就先畫，背景再問一次；問不到時保留快取並標成 stale；
 * - 伺服器撤銷的邀請在寫入快取前就濾掉，不會留一個點不開的入口。
 *
 * 快取只放清單需要的 metadata（tripId／tripName／ownerName／role），
 * 不放行程內容；點進去看的永遠是邀請人帳本裡即時的那一份。
 */
const CACHE_PREFIX = 'triplog:shared-invites:v1:';

type Cache = {
  email: string;
  invites: InviteRow[];
  savedAt: string;
};

function readCache(email: string): Cache | null {
  if (!email) return null;
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + email);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<Cache>;
    if (!parsed || parsed.email !== email || !Array.isArray(parsed.invites)) return null;
    const invites = parsed.invites.filter(
      (row): row is InviteRow =>
        Boolean(row) &&
        typeof row.id === 'string' &&
        typeof row.tripId === 'string' &&
        (row.role === 'read' || row.role === 'write'),
    );
    return { email, invites, savedAt: typeof parsed.savedAt === 'string' ? parsed.savedAt : '' };
  } catch {
    return null;
  }
}

function writeCache(email: string, invites: InviteRow[]): void {
  if (!email) return;
  try {
    localStorage.setItem(
      CACHE_PREFIX + email,
      JSON.stringify({ email, invites, savedAt: new Date().toISOString() } satisfies Cache),
    );
  } catch {
    /* 私密模式塞不進去就當沒有快取，不影響線上功能 */
  }
}

export type SharedInvitesState = {
  cfg: SyncConfig | null;
  /** 這台裝置是不是已經用 Google 登入（金鑰模式沒有身分可比對） */
  enabled: boolean;
  email: string;
  /** null＝還沒載入；[]＝確定沒有共筆 */
  rows: InviteRow[] | null;
  error: string;
  /** 畫面上是上次的快取，這次沒問到伺服器 */
  stale: boolean;
  reload: () => Promise<void>;
};

export function useSharedInvites(): SharedInvitesState {
  const { t } = useI18n();
  const cfg = useMemo(() => loadSyncConfig(), []);
  const enabled = Boolean(cfg && isSessionToken(cfg.apiKey));
  const me = useMemo(() => loadAccount()?.user.email ?? '', []);
  const cached = useMemo(() => (enabled ? readCache(me) : null), [enabled, me]);
  const [email, setEmail] = useState(cached?.email ?? me);
  const [rows, setRows] = useState<InviteRow[] | null>(cached?.invites ?? null);
  const [error, setError] = useState('');
  const [stale, setStale] = useState(false);

  const reload = useCallback(async () => {
    if (!cfg || !isSessionToken(cfg.apiKey)) {
      setRows([]);
      setError('');
      setStale(false);
      return;
    }
    try {
      const r = await myInvites(cfg);
      const next = liveInvites(r.invites ?? []);
      setEmail(r.email);
      setRows(next);
      setError('');
      setStale(false);
      writeCache(r.email, next);
    } catch (err) {
      setError(describeInviteError(err, t));
      setRows((current) => current ?? []);
      setStale(true);
    }
  }, [cfg, t]);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { cfg, enabled, email, rows, error, stale, reload };
}
