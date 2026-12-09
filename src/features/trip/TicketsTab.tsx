import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import {
  addTickets,
  removeTickets,
  setTicketGroupName,
  updateTicketGroup,
  type TicketInput,
} from '../../db/repo';
import type { Ticket } from '../../db/types';
import { useUi } from '../../app/ui';
import { useI18n } from '../../i18n';
import { Thumb } from '../../components/Photos';
import { humanSize, rasterize } from '../../lib/images';
import { groupTickets, MAX_TICKET_GROUP, normalizeTicketGroup } from '../../lib/ticket';

/** 一趟旅行的門票上限：與伺服器快照的 metadata 上限脫鉤，這裡是產品決定 */
export const MAX_TRIP_TICKETS = 30;
/** 存進去的 PDF 上限（伺服器也驗同一個數字） */
const MAX_PDF_BYTES = 10 * 1024 * 1024;
/** 原始圖片上限：HEIC 原圖可能很大，但壓成 JPEG 後通常不到 1 MB */
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;

const PDF_RE = /\.pdf$/i;
const IMAGE_RE = /\.(jpe?g|png|webp|gif|heic|heif|bmp|avif)$/i;

const isPdf = (f: File) => f.type === 'application/pdf' || PDF_RE.test(f.name);
const isImage = (f: File) => f.type.startsWith('image/') || IMAGE_RE.test(f.name);
/** 圖片一律重新壓成 JPEG，檔名也跟著換，下載後才不會名實不符 */
const jpegName = (name: string) => `${name.replace(/\.[^.]+$/, '').trim().slice(0, 100) || '門票'}.jpg`;

type Busy = { done: number; total: number };

export function TicketsTab({ tripId, tickets }: { tripId: string; tickets: Ticket[] }) {
  const { toast, ask } = useUi();
  const { t } = useI18n();
  const groupListId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<Busy | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [viewing, setViewing] = useState<Ticket | null>(null);
  const [draftGroup, setDraftGroup] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [renamingGroup, setRenamingGroup] = useState<string | null>(null);
  const [groupNameDraft, setGroupNameDraft] = useState('');
  const [groupBusy, setGroupBusy] = useState<string | null>(null);

  const groups = useMemo(() => groupTickets(tickets), [tickets]);
  const showGroupHeadings = groups.some((group) => group.name !== null);
  const groupSuggestions = groups.flatMap((group) => (group.name ? [group.name] : []));

  const hasFile = (ticket: Ticket) => ticket.blob.size > 0;

  function openTicket(ticket: Ticket) {
    if (!hasFile(ticket)) {
      toast(t('ticket.notDownloaded'), { kind: 'error' });
      return;
    }
    if (ticket.kind === 'image') {
      setViewing(ticket);
      return;
    }
    try {
      const url = URL.createObjectURL(ticket.blob);
      window.open(url, '_blank', 'noopener');
      // 新分頁會自己抓住這份 blob；留五分鐘再回收，太早撤掉 PDF 檢視器會空白
      setTimeout(() => URL.revokeObjectURL(url), 5 * 60_000);
    } catch {
      toast(t('ticket.openFailed'), { kind: 'error' });
    }
  }

  function downloadTicket(ticket: Ticket) {
    if (!hasFile(ticket)) {
      toast(t('ticket.notDownloaded'), { kind: 'error' });
      return;
    }
    const url = URL.createObjectURL(ticket.blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = ticket.name;
    a.click();
    // 點擊是同步的，下載已經開始；留一點時間給瀏覽器再回收
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }

  async function ingest(files: File[]) {
    const room = Math.max(0, MAX_TRIP_TICKETS - tickets.length);
    if (room === 0) {
      toast(t('ticket.limit', { n: MAX_TRIP_TICKETS }), { kind: 'error' });
      return;
    }
    const list = files.slice(0, room);
    if (files.length > room) toast(t('ticket.limit', { n: MAX_TRIP_TICKETS }), { kind: 'error' });
    setBusy({ done: 0, total: list.length });
    const inputs: TicketInput[] = [];
    const group = normalizeTicketGroup(draftGroup);
    let failed = 0;
    for (let i = 0; i < list.length; i += 1) {
      const f = list[i];
      try {
        if (isPdf(f)) {
          if (f.size > MAX_PDF_BYTES) {
            failed += 1;
          } else {
            inputs.push({
              tripId,
              name: f.name || 'ticket.pdf',
              mime: 'application/pdf',
              kind: 'pdf',
              blob: f,
              group,
            });
          }
        } else if (isImage(f)) {
          if (f.size > MAX_IMAGE_BYTES) {
            failed += 1;
          } else {
            const raster = await rasterize(f);
            inputs.push({
              tripId,
              name: jpegName(f.name),
              mime: raster.mime,
              kind: 'image',
              blob: raster.blob,
              group,
            });
          }
        } else {
          failed += 1;
        }
      } catch {
        failed += 1;
      }
      setBusy({ done: i + 1, total: list.length });
    }
    let added = 0;
    if (inputs.length) {
      try {
        await addTickets(inputs);
        added = inputs.length;
      } catch {
        failed += inputs.length;
      }
    }
    setBusy(null);
    if (added) toast(t('ticket.added', { n: added }));
    if (failed) toast(t('ticket.addFailed', { n: failed }), { kind: 'error' });
  }

  const onFiles = (e: ChangeEvent<HTMLInputElement>) => {
    const list = [...(e.target.files ?? [])];
    e.target.value = ''; // 同一個檔案連選兩次也要能再試
    if (list.length) void ingest(list);
  };

  async function remove(ticket: Ticket) {
    if (
      !(await ask(t('ticket.deleteQ', { name: ticket.name }), {
        confirmLabel: t('common.delete'),
        danger: true,
      }))
    ) {
      return;
    }
    setDeleting(ticket.id);
    try {
      await removeTickets([ticket.id]);
      toast(t('ticket.deleted'));
      if (viewing?.id === ticket.id) setViewing(null);
    } catch {
      toast(t('ticket.saveFailed'), { kind: 'error' });
    } finally {
      setDeleting(null);
    }
  }

  async function moveTicket(ticket: Ticket, group: string): Promise<boolean> {
    if (groupBusy) return false;
    setGroupBusy(`move:${ticket.id}`);
    try {
      await updateTicketGroup(ticket.id, group);
      toast(t('ticket.groupUpdated'));
      return true;
    } catch {
      toast(t('ticket.saveFailed'), { kind: 'error' });
      return false;
    } finally {
      setGroupBusy(null);
    }
  }

  const toggleGroup = (key: string) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const startRenaming = (key: string, name: string | null) => {
    setRenamingGroup(key);
    setGroupNameDraft(name ?? '');
  };

  async function renameGroup(e: FormEvent, key: string) {
    e.preventDefault();
    const name = normalizeTicketGroup(groupNameDraft);
    if (!name) {
      toast(t('ticket.groupRequired'), { kind: 'error' });
      return;
    }
    if (groupBusy) return;
    setGroupBusy(`group:${key}`);
    try {
      await setTicketGroupName(tripId, key, name);
      setRenamingGroup(null);
      setGroupNameDraft('');
      toast(t('ticket.groupRenamed'));
    } catch {
      toast(t('ticket.saveFailed'), { kind: 'error' });
    } finally {
      setGroupBusy(null);
    }
  }

  async function removeGroup(key: string, name: string, count: number) {
    if (
      !(await ask(t('ticket.removeGroupQ', { group: name, n: count }), {
        confirmLabel: t('ticket.removeGroup'),
        danger: true,
      }))
    ) {
      return;
    }
    if (groupBusy) return;
    setGroupBusy(`group:${key}`);
    try {
      await setTicketGroupName(tripId, key, null);
      toast(t('ticket.groupRemoved'));
    } catch {
      toast(t('ticket.saveFailed'), { kind: 'error' });
    } finally {
      setGroupBusy(null);
    }
  }

  return (
    <section className="card card-pad tickets" aria-labelledby="tickets-title">
      <div className="stack">
        <div className="row-between wrap" style={{ gap: 'var(--sp-3)' }}>
          <div>
            <h3 id="tickets-title">{t('ticket.title')}</h3>
            <p className="tiny" style={{ marginBottom: 0 }}>{t('ticket.description')}</p>
          </div>
          {tickets.length ? (
            <span className="badge" role="status">
              {t('ticket.count', { n: tickets.length, max: MAX_TRIP_TICKETS })}
            </span>
          ) : null}
        </div>

        <div className="row wrap" style={{ gap: 'var(--sp-2)' }}>
          <input
            ref={inputRef}
            type="file"
            accept="image/*,application/pdf,.pdf"
            multiple
            hidden
            onChange={onFiles}
            aria-hidden="true"
            tabIndex={-1}
          />
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy !== null || deleting !== null}
            onClick={() => inputRef.current?.click()}
          >
            ＋ {t('ticket.add')}
          </button>
          <input
            className="ticket-add-group"
            value={draftGroup}
            onChange={(e) => setDraftGroup(e.target.value)}
            placeholder={t('ticket.groupPlaceholder')}
            aria-label={t('ticket.groupAria')}
            list={groupListId}
            maxLength={MAX_TICKET_GROUP}
            autoComplete="off"
          />
          {busy ? (
            <span className="tiny spin" role="status">
              {t('ticket.busy', { done: busy.done, total: busy.total })}
            </span>
          ) : (
            <span className="tiny">{t('ticket.limitHint', { n: MAX_TRIP_TICKETS })}</span>
          )}
        </div>
        <datalist id={groupListId}>
          {groupSuggestions.map((name) => <option key={name} value={name} />)}
        </datalist>
        <p className="tiny" style={{ margin: 0 }}>{t('ticket.formats')}</p>

        {tickets.length === 0 ? (
          <div className="empty tickets-empty">
            <div className="big" aria-hidden="true">🎫</div>
            <h4>{t('ticket.emptyTitle')}</h4>
            <p className="tiny">{t('ticket.emptyBody')}</p>
          </div>
        ) : (
          <div className={`ticket-groups${showGroupHeadings ? '' : ' is-flat'}`}>
            {groups.map((group) => {
              const isCollapsed = showGroupHeadings && collapsed.has(group.key);
              const label = group.name ?? t('ticket.ungrouped');
              return (
                <section className="ticket-group" key={group.key ? `g:${group.key}` : '__ungrouped'}>
                  {showGroupHeadings ? (
                    <>
                      <div className="ticket-group-head">
                        <button
                          type="button"
                          className="ticket-group-toggle"
                          aria-expanded={!isCollapsed}
                          aria-label={t(isCollapsed ? 'ticket.expandGroup' : 'ticket.collapseGroup', { group: label })}
                          onClick={() => toggleGroup(group.key)}
                        >
                          <span className="ticket-group-chevron" aria-hidden="true">{isCollapsed ? '▸' : '▾'}</span>
                          <span className="ticket-group-name">{label}</span>
                          <span className="badge ticket-group-count" role="status">
                            {group.tickets.length}
                          </span>
                        </button>
                        {group.name ? (
                          <div className="ticket-group-tools">
                            <button
                              className="icon-btn"
                              type="button"
                              title={t('ticket.renameGroup')}
                              aria-label={t('ticket.renameGroupAria', { group: label })}
                              disabled={groupBusy !== null}
                              onClick={() => startRenaming(group.key, group.name)}
                            >
                              ✎
                            </button>
                            <button
                              className="icon-btn"
                              type="button"
                              title={t('ticket.removeGroup')}
                              aria-label={t('ticket.removeGroupAria', { group: label })}
                              disabled={groupBusy !== null}
                              onClick={() => void removeGroup(group.key, label, group.tickets.length)}
                            >
                              ✕
                            </button>
                          </div>
                        ) : null}
                      </div>
                      {renamingGroup === group.key ? (
                        <form className="ticket-group-edit" onSubmit={(e) => void renameGroup(e, group.key)}>
                          <input
                            value={groupNameDraft}
                            onChange={(e) => setGroupNameDraft(e.target.value)}
                            aria-label={t('ticket.renameGroupAria', { group: label })}
                            maxLength={MAX_TICKET_GROUP}
                            autoFocus
                          />
                          <button className="btn btn-sm btn-primary" type="submit" disabled={groupBusy !== null}>
                            {t('common.save')}
                          </button>
                          <button
                            className="btn btn-sm"
                            type="button"
                            disabled={groupBusy !== null}
                            onClick={() => {
                              setRenamingGroup(null);
                              setGroupNameDraft('');
                            }}
                          >
                            {t('common.cancel')}
                          </button>
                        </form>
                      ) : null}
                    </>
                  ) : null}

                  {isCollapsed ? null : (
                    <ul className="ticket-list">
                      {group.tickets.map((ticket) => (
                        <TicketRow
                          key={ticket.id}
                          ticket={ticket}
                          pending={!hasFile(ticket)}
                          deleting={deleting === ticket.id}
                          disabled={groupBusy !== null}
                          groupListId={groupListId}
                          onOpen={() => openTicket(ticket)}
                          onDownload={() => downloadTicket(ticket)}
                          onRemove={() => void remove(ticket)}
                          onMove={(value) => moveTicket(ticket, value)}
                        />
                      ))}
                    </ul>
                  )}
                </section>
              );
            })}
          </div>
        )}
      </div>

      {viewing ? (
        <TicketPreview
          ticket={viewing}
          onClose={() => setViewing(null)}
          onDownload={() => downloadTicket(viewing)}
        />
      ) : null}
    </section>
  );
}

function TicketRow({
  ticket,
  pending,
  deleting,
  disabled,
  groupListId,
  onOpen,
  onDownload,
  onRemove,
  onMove,
}: {
  ticket: Ticket;
  pending: boolean;
  deleting: boolean;
  disabled: boolean;
  groupListId: string;
  onOpen: () => void;
  onDownload: () => void;
  onRemove: () => void;
  /** 回傳 true 才收起編輯框；失敗時留在原地讓使用者重試 */
  onMove: (group: string) => Promise<boolean>;
}) {
  const { t } = useI18n();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const group = normalizeTicketGroup(ticket.group);
  const working = deleting || disabled;

  function startMoving() {
    setDraft(group ?? '');
    setEditing(true);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      if (await onMove(draft)) setEditing(false);
    } finally {
      setSaving(false);
    }
  }

  return (
    <li className="ticket-item">
      <div className={`ticket-row${pending ? ' is-pending' : ''}`}>
        <button
          type="button"
          className="ticket-thumb"
          onClick={onOpen}
          aria-label={t('ticket.openAria', { name: ticket.name })}
          disabled={pending}
        >
          {ticket.kind === 'image' && !pending ? (
            <Thumb blob={ticket.blob} alt="" />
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
            {t('ticket.groupLabel', { group: group ?? t('ticket.ungrouped') })}
          </div>
        </div>

        <div className="ticket-tools">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              if (editing) setEditing(false);
              else startMoving();
            }}
            disabled={working || saving}
            title={t('ticket.groupChange')}
          >
            {t('ticket.group')}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onOpen}
            disabled={pending || working}
            aria-label={t('ticket.openAria', { name: ticket.name })}
          >
            {t('ticket.open')}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onDownload}
            disabled={pending || working}
            aria-label={t('ticket.downloadAria', { name: ticket.name })}
          >
            {t('ticket.download')}
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={onRemove}
            disabled={working}
            title={t('common.delete')}
            aria-label={t('ticket.deleteAria', { name: ticket.name })}
          >
            ✕
          </button>
        </div>
      </div>

      {editing ? (
        <form className="ticket-group-edit" onSubmit={(e) => void submit(e)}>
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={t('ticket.groupPlaceholder')}
            aria-label={t('ticket.groupEditAria', { name: ticket.name })}
            list={groupListId}
            maxLength={MAX_TICKET_GROUP}
            autoComplete="off"
            autoFocus
          />
          <button className="btn btn-sm btn-primary" type="submit" disabled={saving || disabled}>
            {t('common.save')}
          </button>
          <button
            className="btn btn-sm"
            type="button"
            disabled={saving}
            onClick={() => setEditing(false)}
          >
            {t('common.cancel')}
          </button>
        </form>
      ) : null}
    </li>
  );
}

function TicketPreview({
  ticket,
  onClose,
  onDownload,
}: {
  ticket: Ticket;
  onClose: () => void;
  onDownload: () => void;
}) {
  const { t } = useI18n();
  const [url, setUrl] = useState('');

  useEffect(() => {
    const u = URL.createObjectURL(ticket.blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [ticket]);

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
