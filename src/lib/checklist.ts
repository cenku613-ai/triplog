import type { ChecklistItem } from '../db/types';

/** 與 checklist.text 一樣走使用者輸入，長度留得比文字短：它是標題，不是內容 */
export const MAX_CHECK_GROUP = 60;

/**
 * 群組名稱是使用者自己取的字串，沒有獨立的群組表。
 * 空字串、只有空白或舊資料裡的怪值一律視為「未分組」（null），
 * 中間連續空白收成一個，避免「行李」與「行李 」在畫面上變成兩個群組。
 */
export function normalizeCheckGroup(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name = value.trim().replace(/\s+/g, ' ');
  return name ? [...name].slice(0, MAX_CHECK_GROUP).join('') : null;
}

export type ChecklistGroup = {
  /** 畫面收合、改名用；空字串固定代表未分組 */
  key: string;
  /** null＝未分組 */
  name: string | null;
  items: ChecklistItem[];
};

/**
 * 把已排序的清單切成群組。群組順序跟著「第一個事項」出現的順序，
 * 未分組固定放最後——有分組時，使用者通常是為了把同類事項收在一起，
 * 零散項目擺在底部比較不妨礙閱讀。全部都沒分組時仍會回一個群組，
 * 畫面可據此維持原本的平面清單。
 */
export function groupCheckItems(items: ChecklistItem[]): ChecklistGroup[] {
  const groups = new Map<string, ChecklistGroup>();
  for (const item of items) {
    const name = normalizeCheckGroup(item.group);
    const key = name ?? '';
    let group = groups.get(key);
    if (!group) {
      group = { key, name, items: [] };
      groups.set(key, group);
    }
    group.items.push(item);
  }
  const ordered = [...groups.values()];
  const ungrouped = ordered.filter((group) => group.key === '');
  const named = ordered.filter((group) => group.key !== '');
  return [...named, ...ungrouped];
}
