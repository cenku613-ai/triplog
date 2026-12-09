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

export type TicketGroup = {
  /** 收合、改名用；空字串固定代表未分組 */
  key: string;
  /** null＝未分組 */
  name: string | null;
  tickets: Ticket[];
};

/**
 * 把已排序的門票切成群組。群組順序跟著「第一張票」出現的順序，
 * 未分組固定放最後；全部都沒分組時仍會回一個群組，畫面可維持原本的平面清單。
 */
export function groupTickets(tickets: Ticket[]): TicketGroup[] {
  const groups = new Map<string, TicketGroup>();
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
