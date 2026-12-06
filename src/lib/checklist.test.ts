import { describe, expect, it } from 'vitest';
import type { ChecklistItem } from '../db/types';
import { groupCheckItems, MAX_CHECK_GROUP, normalizeCheckGroup } from './checklist';

function item(id: string, order: number, group?: unknown): ChecklistItem {
  return {
    id,
    tripId: 'trip_1',
    text: id,
    done: false,
    order,
    group: group as string | null | undefined,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

describe('勾選清單群組', () => {
  it('去頭尾空白、壓縮中間空白，空值一律視為未分組', () => {
    expect(normalizeCheckGroup('  行李  ')).toBe('行李');
    expect(normalizeCheckGroup('出發  前')).toBe('出發 前');
    expect(normalizeCheckGroup('   ')).toBeNull();
    expect(normalizeCheckGroup('')).toBeNull();
    expect(normalizeCheckGroup(null)).toBeNull();
    expect(normalizeCheckGroup(42)).toBeNull();
  });

  it('群組名稱最多 60 個字元，不會切壞 emoji', () => {
    expect([...(normalizeCheckGroup('行'.repeat(80)) ?? [])]).toHaveLength(MAX_CHECK_GROUP);
    expect(normalizeCheckGroup('🧳'.repeat(80))).toBe('🧳'.repeat(MAX_CHECK_GROUP));
  });

  it('照事項順序保留群組，未分組排在最後', () => {
    const groups = groupCheckItems([
      item('a', 10, '行李'),
      item('b', 20, '票券'),
      item('c', 30),
      item('d', 40, '行李'),
    ]);
    expect(groups.map((group) => group.key)).toEqual(['行李', '票券', '']);
    expect(groups.map((group) => group.items.map((row) => row.id))).toEqual([
      ['a', 'd'],
      ['b'],
      ['c'],
    ]);
    expect(groups[0].name).toBe('行李');
    expect(groups[2].name).toBeNull();
  });

  it('舊資料沒有 group、或 group 不是字串時都落進未分組', () => {
    const groups = groupCheckItems([item('a', 10), item('b', 20, null), item('c', 30, 7)]);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ key: '', name: null });
    expect(groups[0].items.map((row) => row.id)).toEqual(['a', 'b', 'c']);
  });

  it('全部未分組時仍回一個群組，讓畫面維持原本的平面清單', () => {
    const groups = groupCheckItems([item('a', 10), item('b', 20)]);
    expect(groups).toEqual([{ key: '', name: null, items: [expect.objectContaining({ id: 'a' }), expect.objectContaining({ id: 'b' })] }]);
  });

  it('名稱前後有空白的遠端資料會併進同一個正規化群組', () => {
    const groups = groupCheckItems([item('a', 10, '行李'), item('b', 20, ' 行李 ')]);
    expect(groups).toHaveLength(1);
    expect(groups[0].items.map((row) => row.id)).toEqual(['a', 'b']);
  });
});
