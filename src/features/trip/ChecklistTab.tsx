import { useId, useMemo, useState, type FormEvent } from 'react';
import {
  createCheckItem,
  deleteCheckItem,
  moveCheckItem,
  setCheckGroupName,
  updateCheckItem,
} from '../../db/repo';
import type { ChecklistItem } from '../../db/types';
import { useUi } from '../../app/ui';
import { useI18n } from '../../i18n';
import { groupCheckItems, MAX_CHECK_GROUP, normalizeCheckGroup } from '../../lib/checklist';

const MAX_TEXT = 300;

export function ChecklistTab({ tripId, items }: { tripId: string; items: ChecklistItem[] }) {
  const { toast, ask } = useUi();
  const { t } = useI18n();
  const groupListId = useId();
  const [draft, setDraft] = useState('');
  const [draftGroup, setDraftGroup] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [editGroup, setEditGroup] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [renamingGroup, setRenamingGroup] = useState<string | null>(null);
  const [groupNameDraft, setGroupNameDraft] = useState('');
  const done = items.filter((item) => item.done).length;
  const percent = items.length ? Math.round((done / items.length) * 100) : 0;
  const groups = useMemo(() => groupCheckItems(items), [items]);
  const showGroupHeadings = groups.some((group) => group.name !== null);
  const groupSuggestions = groups.flatMap((group) => (group.name ? [group.name] : []));

  const run = async (id: string, action: () => Promise<void>, success?: string) => {
    if (busy) return;
    setBusy(id);
    try {
      await action();
      if (success) toast(success);
    } catch {
      toast(t('checklist.saveFailed'), { kind: 'error' });
    } finally {
      setBusy(null);
    }
  };

  const add = async (e: FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text) {
      toast(t('checklist.required'), { kind: 'error' });
      return;
    }
    await run('new', async () => {
      await createCheckItem(tripId, text, draftGroup);
      setDraft('');
    }, t('checklist.added'));
  };

  const saveEdit = async (e: FormEvent, item: ChecklistItem) => {
    e.preventDefault();
    const text = editText.trim();
    if (!text) {
      toast(t('checklist.required'), { kind: 'error' });
      return;
    }
    await run(item.id, async () => {
      await updateCheckItem(item.id, { text, group: editGroup });
      setEditingId(null);
      setEditText('');
      setEditGroup('');
    }, t('checklist.updated'));
  };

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

  const renameGroup = async (e: FormEvent, key: string) => {
    e.preventDefault();
    const name = normalizeCheckGroup(groupNameDraft);
    if (!name) {
      toast(t('checklist.groupRequired'), { kind: 'error' });
      return;
    }
    await run(`group:${key}`, async () => {
      await setCheckGroupName(tripId, key, name);
      setRenamingGroup(null);
      setGroupNameDraft('');
    }, t('checklist.groupRenamed'));
  };

  const removeGroup = async (key: string, name: string, count: number) => {
    if (!await ask(t('checklist.removeGroupQ', { group: name, n: count }), {
      confirmLabel: t('checklist.removeGroup'),
      danger: true,
    })) return;
    await run(`group:${key}`, async () => {
      await setCheckGroupName(tripId, key, null);
    }, t('checklist.groupRemoved'));
  };

  return (
    <section className="card card-pad checklist" aria-labelledby="checklist-title">
      <div className="stack">
        <div className="row-between wrap" style={{ gap: 'var(--sp-3)' }}>
          <div>
            <h3 id="checklist-title">{t('checklist.title')}</h3>
            <p className="tiny" style={{ marginBottom: 0 }}>{t('checklist.description')}</p>
          </div>
          {items.length ? (
            <span className="badge" role="status">{t('checklist.progress', { done, total: items.length })}</span>
          ) : null}
        </div>

        {items.length ? (
          <div
            className="bar checklist-progress"
            role="progressbar"
            aria-label={t('checklist.progress', { done, total: items.length })}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
          >
            <span style={{ width: `${percent}%` }} />
          </div>
        ) : null}

        <form className="check-add" onSubmit={(e) => void add(e)}>
          <input
            className="check-add-text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={t('checklist.placeholder')}
            aria-label={t('checklist.add')}
            maxLength={MAX_TEXT}
            autoComplete="off"
          />
          <input
            className="check-add-group"
            value={draftGroup}
            onChange={(e) => setDraftGroup(e.target.value)}
            placeholder={t('checklist.groupPlaceholder')}
            aria-label={t('checklist.groupAria')}
            list={groupListId}
            maxLength={MAX_CHECK_GROUP}
            autoComplete="off"
          />
          <button className="btn btn-primary" type="submit" disabled={busy !== null}>
            {t('checklist.add')}
          </button>
        </form>
        <datalist id={groupListId}>
          {groupSuggestions.map((name) => <option key={name} value={name} />)}
        </datalist>

        {items.length === 0 ? (
          <div className="empty checklist-empty">
            <div className="big" aria-hidden="true">✓</div>
            <h4>{t('checklist.emptyTitle')}</h4>
            <p className="tiny">{t('checklist.emptyBody')}</p>
          </div>
        ) : (
          <div className={`check-groups${showGroupHeadings ? '' : ' is-flat'}`}>
            {groups.map((group) => {
              const groupDone = group.items.filter((item) => item.done).length;
              const isCollapsed = showGroupHeadings && collapsed.has(group.key);
              const label = group.name ?? t('checklist.ungrouped');
              return (
                <section className="check-group" key={group.key || '__ungrouped'}>
                  {showGroupHeadings ? (
                    <>
                      <div className="check-group-head">
                        <button
                          type="button"
                          className="check-group-toggle"
                          aria-expanded={!isCollapsed}
                          aria-label={t(isCollapsed ? 'checklist.expandGroup' : 'checklist.collapseGroup', { group: label })}
                          onClick={() => toggleGroup(group.key)}
                        >
                          <span className="check-group-chevron" aria-hidden="true">{isCollapsed ? '▸' : '▾'}</span>
                          <span className="check-group-name">{label}</span>
                          <span className="badge check-group-count" role="status">
                            {groupDone} / {group.items.length}
                          </span>
                        </button>
                        {group.name ? (
                          <div className="check-group-tools">
                            <button
                              className="icon-btn"
                              type="button"
                              title={t('checklist.renameGroup')}
                              aria-label={t('checklist.renameGroupAria', { group: label })}
                              disabled={busy !== null}
                              onClick={() => startRenaming(group.key, group.name)}
                            >
                              ✎
                            </button>
                            <button
                              className="icon-btn"
                              type="button"
                              title={t('checklist.removeGroup')}
                              aria-label={t('checklist.removeGroupAria', { group: label })}
                              disabled={busy !== null}
                              onClick={() => void removeGroup(group.key, label, group.items.length)}
                            >
                              ✕
                            </button>
                          </div>
                        ) : null}
                      </div>
                      {renamingGroup === group.key ? (
                        <form className="check-group-edit" onSubmit={(e) => void renameGroup(e, group.key)}>
                          <input
                            value={groupNameDraft}
                            onChange={(e) => setGroupNameDraft(e.target.value)}
                            aria-label={t('checklist.renameGroupAria', { group: label })}
                            maxLength={MAX_CHECK_GROUP}
                            autoFocus
                          />
                          <button className="btn btn-sm btn-primary" type="submit" disabled={busy !== null}>
                            {t('common.save')}
                          </button>
                          <button
                            className="btn btn-sm"
                            type="button"
                            disabled={busy !== null}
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
                    <ul className="check-list">
                      {group.items.map((item, i) => (
                        <li key={item.id} className={`check-row${item.done ? ' is-done' : ''}`}>
                          <input
                            type="checkbox"
                            checked={item.done}
                            disabled={busy !== null}
                            aria-label={t(item.done ? 'checklist.markOpen' : 'checklist.markDone', { text: item.text })}
                            onChange={() => void run(item.id, () => updateCheckItem(item.id, { done: !item.done }))}
                          />
                          {editingId === item.id ? (
                            <form className="check-edit" onSubmit={(e) => void saveEdit(e, item)}>
                              <input
                                className="check-edit-text"
                                value={editText}
                                onChange={(e) => setEditText(e.target.value)}
                                aria-label={t('checklist.editAria', { text: item.text })}
                                maxLength={MAX_TEXT}
                                autoFocus
                              />
                              <input
                                className="check-edit-group"
                                value={editGroup}
                                onChange={(e) => setEditGroup(e.target.value)}
                                aria-label={t('checklist.groupEditAria', { text: item.text })}
                                placeholder={t('checklist.groupPlaceholder')}
                                list={groupListId}
                                maxLength={MAX_CHECK_GROUP}
                                autoComplete="off"
                              />
                              <button className="btn btn-sm btn-primary" type="submit" disabled={busy !== null}>
                                {t('common.save')}
                              </button>
                              <button
                                className="btn btn-sm"
                                type="button"
                                disabled={busy !== null}
                                onClick={() => {
                                  setEditingId(null);
                                  setEditText('');
                                  setEditGroup('');
                                }}
                              >
                                {t('common.cancel')}
                              </button>
                            </form>
                          ) : (
                            <>
                              <span className="check-text">{item.text}</span>
                              <div className="check-tools">
                                <button
                                  className="icon-btn"
                                  type="button"
                                  title={t('item.moveUp')}
                                  aria-label={t('item.moveUp')}
                                  disabled={i === 0 || busy !== null}
                                  onClick={() => void run(item.id, () => moveCheckItem(item.id, -1))}
                                >
                                  ↑
                                </button>
                                <button
                                  className="icon-btn"
                                  type="button"
                                  title={t('item.moveDown')}
                                  aria-label={t('item.moveDown')}
                                  disabled={i === group.items.length - 1 || busy !== null}
                                  onClick={() => void run(item.id, () => moveCheckItem(item.id, 1))}
                                >
                                  ↓
                                </button>
                                <button
                                  className="icon-btn"
                                  type="button"
                                  title={t('common.edit')}
                                  aria-label={t('checklist.editAria', { text: item.text })}
                                  disabled={busy !== null}
                                  onClick={() => {
                                    setEditingId(item.id);
                                    setEditText(item.text);
                                    setEditGroup(item.group ?? '');
                                  }}
                                >
                                  ✎
                                </button>
                                <button
                                  className="icon-btn"
                                  type="button"
                                  title={t('common.delete')}
                                  aria-label={t('checklist.deleteAria', { text: item.text })}
                                  disabled={busy !== null}
                                  onClick={async () => {
                                    if (!await ask(t('checklist.deleteQ', { text: item.text }), {
                                      confirmLabel: t('common.delete'),
                                      danger: true,
                                    })) return;
                                    await run(item.id, () => deleteCheckItem(item.id), t('checklist.deleted'));
                                  }}
                                >
                                  ✕
                                </button>
                              </div>
                            </>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
