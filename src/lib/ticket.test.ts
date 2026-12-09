import { describe, expect, it } from 'vitest';
import type { Ticket } from '../db/types';
import { groupTickets, MAX_TICKET_GROUP, normalizeTicketGroup } from './ticket';

function ticket(id: string, group?: unknown): Ticket {
  return {
    id,
    tripId: 'trip_1',
    name: `${id}.pdf`,
    mime: 'application/pdf',
    kind: 'pdf',
    size: 8,
    group: group as string | null | undefined,
    blob: new Blob(['%PDF-1.4'], { type: 'application/pdf' }),
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

describe('電子門票群組', () => {
  it('去頭尾空白、壓縮中間空白，空值一律視為未分組', () => {
    expect(normalizeTicketGroup('  交通  ')).toBe('交通');
    expect(normalizeTicketGroup('出發  前')).toBe('出發 前');
    expect(normalizeTicketGroup('   ')).toBeNull();
    expect(normalizeTicketGroup('')).toBeNull();
    expect(normalizeTicketGroup(null)).toBeNull();
    expect(normalizeTicketGroup(42)).toBeNull();
  });

  it('群組名稱最多 60 個字元，不會切壞 emoji', () => {
    expect([...(normalizeTicketGroup('票'.repeat(80)) ?? [])]).toHaveLength(MAX_TICKET_GROUP);
    expect(normalizeTicketGroup('🎫'.repeat(80))).toBe('🎫'.repeat(MAX_TICKET_GROUP));
  });

  it('照門票順序保留群組，未分組排在最後', () => {
    const groups = groupTickets([
      ticket('a', '交通'),
      ticket('b', '住宿'),
      ticket('c'),
      ticket('d', '交通'),
    ]);
    expect(groups.map((group) => group.key)).toEqual(['交通', '住宿', '']);
    expect(groups.map((group) => group.tickets.map((row) => row.id))).toEqual([
      ['a', 'd'],
      ['b'],
      ['c'],
    ]);
    expect(groups[0].name).toBe('交通');
    expect(groups[2].name).toBeNull();
  });

  it('舊資料沒有 group、或 group 不是字串時都落進未分組', () => {
    const groups = groupTickets([ticket('a'), ticket('b', null), ticket('c', 7)]);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ key: '', name: null });
    expect(groups[0].tickets.map((row) => row.id)).toEqual(['a', 'b', 'c']);
  });

  it('全部未分組時仍回一個群組，讓畫面維持原本的平面清單', () => {
    const groups = groupTickets([ticket('a'), ticket('b')]);
    expect(groups).toEqual([
      {
        key: '',
        name: null,
        tickets: [expect.objectContaining({ id: 'a' }), expect.objectContaining({ id: 'b' })],
      },
    ]);
  });

  it('名稱前後有空白的遠端資料會併進同一個正規化群組', () => {
    const groups = groupTickets([ticket('a', '交通'), ticket('b', ' 交通 ')]);
    expect(groups).toHaveLength(1);
    expect(groups[0].tickets.map((row) => row.id)).toEqual(['a', 'b']);
  });
});
