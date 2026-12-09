/**
 * 資料模型
 * 所有日期一律用本地日期字串 YYYY-MM-DD，避免時區位移問題。
 * 金額一律以「記錄當下的原始幣別」存放，換算只發生在顯示/統計層。
 */

export type ID = string;

export type ISODate = string; // YYYY-MM-DD
export type ISOTime = string; // HH:MM
export type ISODateTime = string; // full timestamp

export type CurrencyCode = string;

export interface Trip {
  id: ID;
  name: string;
  startDate: ISODate;
  endDate: ISODate;
  /** 結算用的主幣別，例如 TWD */
  baseCurrency: CurrencyCode;
  /** 總預算（以 baseCurrency 計） */
  budget?: number | null;
  /** 卡片主色，hex */
  color: string;
  notes?: string;
  /** 隨行人員名單（只有名字）；支出的付款人另存在 expense.payee */
  companions?: string[];
  archived: boolean;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

export type ItemKind = 'transport' | 'stay' | 'food' | 'sight' | 'activity' | 'other';

/** 時間軸上的一項行程 */
export interface DayItem {
  id: ID;
  tripId: ID;
  date: ISODate;
  kind: ItemKind;
  title: string;
  startTime?: ISOTime | null;
  endTime?: ISOTime | null;
  location?: string;
  /** WGS84 座標，來自搜尋或地圖點選；沒定位就是 null */
  lat?: number | null;
  lng?: number | null;
  note?: string;
  /** 手動排序，數值小的在前 */
  order: number;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

/** 一趟旅行裡的勾選事項，例如行李、票券、出發前待辦 */
export interface ChecklistItem {
  id: ID;
  tripId: ID;
  text: string;
  done: boolean;
  /** 使用者自訂群組；null／未提供＝未分組。舊資料與舊備份都沒有這個欄位 */
  group?: string | null;
  /** 手動排序，數值小的在前 */
  order: number;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

/** 一筆支出 */
export interface Expense {
  id: ID;
  tripId: ID;
  /** 可關聯到某個行程項；刪除行程項時會降級為只掛在 tripId */
  dayItemId?: ID | null;
  date: ISODate;
  amount: number;
  currency: CurrencyCode;
  /** 1 單位的 `currency` 換算成 baseCurrency 的值；同幣別時為 1 */
  rateToBase: number;
  /** 以 baseCurrency 計的金額，寫入時算好，統計時不必再算 */
  baseAmount: number;
  category: string;
  /** 誰付的 / 誰代墊 */
  payee?: string;
  note?: string;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

/**
 * 行程照片。原圖與縮圖都以 Blob 存在 IndexedDB，不經過伺服器。
 * source='commons' 時一定要留 credit（作者／授權），否則圖上看不到出處。
 */
export interface Photo {
  id: ID;
  tripId: ID;
  dayItemId?: ID | null;
  /** 壓過後要顯示的圖（最長邊 ≤1600） */
  blob: Blob;
  /** 相本牆用的縮圖（最長邊 ≤400） */
  thumb: Blob;
  width: number;
  height: number;
  mime: string;
  source: 'device' | 'commons';
  /** Commons 的來源頁、作者與授權 */
  creditUrl?: string;
  artist?: string;
  license?: string;
  caption?: string;
  createdAt: ISODateTime;
}

/** 匯出用的照片：Blob 沒法直接進 JSON，轉成 base64 data URL */
export interface BackupPhoto extends Omit<Photo, 'blob' | 'thumb'> {
  data: string;
  thumbData: string;
}

/**
 * 電子門票：機票、車票、入場券這類「到時候要拿出來給人看」的檔案。
 *
 * 為什麼不塞進 DayItem.note 或 photos：它是一個檔案而不是說明，PDF 也要能原樣下載；
 * 而且它與行程項無關（可能整趟共用一張票），所以直接掛在旅行下面。
 * Blob 存在 IndexedDB；同步時主快照只帶 metadata，檔案本身走 `/api/tickets/*`，
 * 否則一疊 PDF 的 base64 會把 32 MB 的基準檔上限吃光。
 */
export interface Ticket {
  id: ID;
  tripId: ID;
  /** 顯示與下載用的檔名（例如「關西機場快線.pdf」） */
  name: string;
  /** image/jpeg、image/png 或 application/pdf */
  mime: string;
  kind: 'image' | 'pdf';
  /** 原始檔案大小；卡片不必載入 Blob 也能先顯示 */
  size: number;
  /** 使用者自訂群組；null／未提供＝未分組。舊資料與舊備份都沒有這個欄位 */
  group?: string | null;
  blob: Blob;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

/** 匯出用的門票：data 只在手動備份與上傳檔案時出現，同步快照只帶 metadata */
export interface BackupTicket extends Omit<Ticket, 'blob'> {
  data?: string;
}

export type CategoryKind = 'expense' | 'item';

export interface Category {
  id: ID;
  kind: CategoryKind;
  key: string;
  label: string;
  color: string;
  order: number;
  builtin: boolean;
}

export interface MetaEntry<T = unknown> {
  key: string;
  value: T;
}

/** 匯率記憶：`${baseCurrency}>${currency}` */
export type RateMap = Record<string, number>;

export interface CurrencyDef {
  code: CurrencyCode;
  label: string;
  symbol: string;
  /** 小數位數，VND/JPy 之類常為 0 */
  decimals: number;
}

/**
 * 刪除記號（tombstone）：`deleteTrip()` 那些函式除了把列從 IndexedDB 拿掉，
 * 還會留下這一筆，跟著每次同步推出去。合併時照它把列從結果裡濾掉，
 * 「一端刪掉、另一端下次同步又帶回來」這件事才不會再發生。
 *
 * kind 只涵蓋會隨旅行增刪的五張表；分類與 meta 不參與（見 merge-core.js 頂端的說明）。
 */
export type TombKind = 'trips' | 'dayItems' | 'expenses' | 'photos' | 'checkItems' | 'tickets';

export interface Tombstone {
  /** 被刪掉的那一列的 id（跨表唯一，前綴就看得出是哪張表） */
  id: string;
  kind: TombKind;
  /** 在哪個時間點被刪：比這還舊的編輯不會讓紀錄復活（刪除獲勝） */
  deletedAt: ISODateTime;
}

export interface BackupFile {
  format: 'triplog-backup';
  /** 1 = 純文字資料；2 起含照片（base64）；3 起含電子門票（手動備份才有 data） */
  version: 1 | 2 | 3;
  exportedAt: ISODateTime;
  trips: Trip[];
  dayItems: DayItem[];
  expenses: Expense[];
  categories: Category[];
  photos?: BackupPhoto[];
  /** 勾選清單；舊備份沒有這個欄位，讀取端一律當空陣列 */
  checkItems?: ChecklistItem[];
  /** 電子門票；同步快照只有 metadata，data 由專用端點搬運 */
  tickets?: BackupTicket[];
  /** 刪除記號。舊備份檔沒這個欄位，讀取端一律要當空陣列 */
  tombstones?: Tombstone[];
  meta: MetaEntry[];
}
