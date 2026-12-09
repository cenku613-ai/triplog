import type { Ticket } from '../db/types';

/** 群組名稱是標題不是內容，長度與清單群組一致，備份與同步都好處理 */
export const MAX_TICKET_GROUP = 60;

/**
 * 門票群組跟清單一樣只是票上的字串，沒有獨立的群組表：
 * 改名到既有群組會自然合併，刪除群組只是把 group 清成 null。
 * 空白、只有空白或舊資料裡的怪值一律視為「未分組」。
 */
export function normalizeTicketGroup(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name = value.trim().replace(/\s+/g, ' ');
  return name ? [...name].slice(0, MAX_TICKET_GROUP).join('') : null;
}

export type TicketGroup<T extends Pick<Ticket, 'group'> = Ticket> = {
  /** 收合、改名用；空字串固定代表未分組 */
  key: string;
  /** null＝未分組 */
  name: string | null;
  tickets: T[];
};

/**
 * 把已排序的門票切成群組。群組順序跟著「第一張票」出現的順序，
 * 未分組固定放最後；全部都沒分組時仍會回一個群組，畫面可維持原本的平面清單。
 *
 * 泛型只要求 group 欄位：共筆頁拿到的是沒有 blob 的遠端 metadata，
 * 同一套分組邏輯不該逼它先變出一個空 Blob。
 */
export function groupTickets<T extends Pick<Ticket, 'group'>>(tickets: T[]): TicketGroup<T>[] {
  const groups = new Map<string, TicketGroup<T>>();
  for (const ticket of tickets) {
    const name = normalizeTicketGroup(ticket.group);
    const key = name ?? '';
    let group = groups.get(key);
    if (!group) {
      group = { key, name, tickets: [] };
      groups.set(key, group);
    }
    group.tickets.push(ticket);
  }
  const ordered = [...groups.values()];
  const ungrouped = ordered.filter((group) => group.key === '');
  const named = ordered.filter((group) => group.key !== '');
  return [...named, ...ungrouped];
}
