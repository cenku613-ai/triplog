import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_CATEGORIES, db } from './db';
import {
  addPhotos,
  addTickets,
  buildExpense,
  clearAll,
  createCheckItem,
  createDayItem,
  createExpense,
  createTrip,
  deleteDayItem,
  deleteCheckItem,
  deleteExpense,
  deleteTrip,
  exportBackup,
  importBackup,
  listCategories,
  listCheckItems,
  listPhotosOfDayItem,
  listTicketsOfTrip,
  moveCheckItem,
  nextOrder,
  parseBackup,
  removePhotos,
  removeTickets,
  setCheckGroupName,
  setRate,
  setTicketGroupName,
  lookupRate,
  updateCheckItem,
  updateTicketGroup,
} from './repo';

async function reset() {
  await db.delete();
  await db.open();
  await db.categories.bulkPut(
    DEFAULT_CATEGORIES.map((c, i) => ({ ...c, id: `cat-${c.kind}-${i}` })),
  );
}

const tripSeed = {
  name: '測試旅行',
  startDate: '2026-11-01',
  endDate: '2026-11-03',
  baseCurrency: 'TWD',
  budget: 10000,
  color: '#0f766e',
  notes: '',
};

beforeEach(async () => {
  await reset();
});

describe('支出寫入', () => {
  it('依匯率算出 baseAmount，並依幣別小數位四捨五入', () => {
    const e = buildExpense({
      tripId: 't1',
      date: '2026-11-01',
      amount: 1234,
      currency: 'JPY',
      rateToBase: 0.235,
      category: 'food',
    });
    expect(e.baseAmount).toBe(289.99); // 1234 * 0.235，保留 2 位
    expect(e.amount).toBe(1234);

    const usd = buildExpense({
      tripId: 't1',
      date: '2026-11-01',
      amount: 10.005,
      currency: 'USD',
      rateToBase: 32,
      category: 'food',
    });
    expect(usd.amount).toBe(10.01);
    expect(usd.baseAmount).toBe(320.32);
  });

  it('匯率可記憶與查回，同幣別固定為 1', async () => {
    await setRate('JPY', 'TWD', 0.24);
    expect(await lookupRate('JPY', 'TWD')).toBe(0.24);
    expect(await lookupRate('TWD', 'TWD')).toBe(1);
    expect(await lookupRate('THB', 'TWD')).toBeUndefined();
  });
});

describe('刪除的資料安全', () => {
  it('刪除行程項會保留支出，只解除關聯', async () => {
    const tripId = await createTrip(tripSeed);
    const itemId = await createDayItem({
      tripId,
      date: '2026-11-02',
      kind: 'food',
      title: '拉麵',
      startTime: null,
      endTime: null,
      location: '',
      note: '',
      order: await nextOrder(tripId, '2026-11-02'),
    });
    await createExpense({
      tripId,
      dayItemId: itemId,
      date: '2026-11-02',
      amount: 900,
      currency: 'JPY',
      rateToBase: 0.235,
      category: (await listCategories('expense'))[0].id,
    });
    expect(await db.expenses.count()).toBe(1);

    await deleteDayItem(itemId);
    const left = await db.expenses.toArray();
    expect(left).toHaveLength(1);
    expect(left[0].dayItemId).toBeNull();
    expect(left[0].baseAmount).toBe(211.5);
  });

  it('刪除旅行會連同行程與支出一起移除', async () => {
    const tripId = await createTrip(tripSeed);
    const other = await createTrip({ ...tripSeed, name: '另一趟' });
    const cat = (await listCategories('expense'))[0].id;
    await createDayItem({
      tripId,
      date: '2026-11-01',
      kind: 'other',
      title: 'a',
      order: 10,
    });
    await createExpense({
      tripId,
      date: '2026-11-01',
      amount: 100,
      currency: 'TWD',
      rateToBase: 1,
      category: cat,
    });
    await createExpense({
      tripId: other,
      date: '2026-11-01',
      amount: 50,
      currency: 'TWD',
      rateToBase: 1,
      category: cat,
    });

    await deleteTrip(tripId);
    expect(await db.trips.count()).toBe(1);
    expect(await db.dayItems.count()).toBe(0);
    const rest = await db.expenses.toArray();
    expect(rest).toHaveLength(1);
    expect(rest[0].tripId).toBe(other);
  });
});

describe('備份與還原', () => {
  it('匯出後可完整匯入（覆寫模式）', async () => {
    const tripId = await createTrip(tripSeed);
    const cat = (await listCategories('expense'))[0].id;
    await createExpense({
      tripId,
      date: '2026-11-02',
      amount: 42000,
      currency: 'JPY',
      rateToBase: 0.235,
      category: cat,
      note: '住宿',
    });
    const dump = await exportBackup();
    const text = JSON.stringify(dump);
    expect(parseBackup(text).trips).toHaveLength(1);

    await createTrip({ ...tripSeed, name: '要消失的' });
    const counts = await importBackup(parseBackup(text), 'replace');
    expect(counts.trips).toBe(1);
    const trips = await db.trips.toArray();
    expect(trips.map((t) => t.name)).toEqual(['測試旅行']);
    const exps = await db.expenses.toArray();
    expect(exps[0].baseAmount).toBe(9870);
    expect(exps[0].note).toBe('住宿');
  });

  it('合併模式不會重複插入同一 id', async () => {
    const tripId = await createTrip(tripSeed);
    const dump = await exportBackup();
    expect(dump.trips[0].id).toBe(tripId);
    const counts = await importBackup(dump, 'merge');
    expect(counts.trips).toBe(1); // 回報檔案內容量
    await importBackup(dump, 'merge');
    expect(await db.trips.count()).toBe(1);
  });

  it('拒絕不是備份檔的 JSON', () => {
    expect(() => parseBackup('{"hello":1}')).toThrow(/TripLog/);
  });
});

describe('照片', () => {
  const raster = {
    blob: new Blob(['原圖'], { type: 'image/jpeg' }),
    thumb: new Blob(['縮圖'], { type: 'image/jpeg' }),
    width: 1600,
    height: 900,
    mime: 'image/jpeg',
  };

  async function newTrip(name = '有照片的旅行') {
    return createTrip({ ...tripSeed, name });
  }

  async function newItem(tripId: string) {
    return createDayItem({ tripId, date: '2026-11-02', kind: 'other', title: '清水寺', order: 10 });
  }

  it('行程項刪掉後不留孤兒 Blob', async () => {
    const tripId = await newTrip();
    const itemId = await newItem(tripId);
    const ids = await addPhotos([
      { tripId, dayItemId: itemId, raster, source: 'device', caption: '寺門' },
      { tripId, dayItemId: itemId, raster, source: 'device' },
    ]);
    expect(ids).toHaveLength(2);
    const rows = await listPhotosOfDayItem(itemId);
    expect(rows.map((p) => p.caption ?? '')).toEqual(['寺門', '']); // 順序照選檔順序
    expect(rows[0].dayItemId).toBe(itemId);

    await deleteDayItem(itemId);
    expect(await db.photos.count()).toBe(0);
    expect(await db.dayItems.count()).toBe(0);
  });

  it('刪除旅行只清掉這趟的照片', async () => {
    const a = await newTrip('A');
    const b = await newTrip('B');
    await addPhotos([{ tripId: a, dayItemId: await newItem(a), raster, source: 'device' }]);
    await addPhotos([{ tripId: b, dayItemId: await newItem(b), raster, source: 'device' }]);

    await deleteTrip(a);
    const rest = await db.photos.toArray();
    expect(rest).toHaveLength(1);
    expect(rest[0].tripId).toBe(b);
  });

  it('備份會把照片轉成 base64，還原後 Blob 讀得回來', async () => {
    const tripId = await newTrip();
    const itemId = await newItem(tripId);
    await addPhotos([
      {
        tripId,
        dayItemId: itemId,
        raster,
        source: 'commons',
        creditUrl: 'https://commons.wikimedia.org/wiki/File:Kiyomizu-dera.jpg',
        artist: '某作者',
        license: 'CC BY-SA 4.0',
      },
    ]);

    const dump = await exportBackup();
    expect(dump.version).toBe(2);
    expect(dump.photos?.[0].data).toMatch(/^data:image\/jpeg;base64,/);

    await clearAll();
    expect(await db.photos.count()).toBe(0);

    const counts = await importBackup(dump, 'replace');
    expect(counts.photos).toBe(1);
    const rows = await db.photos.toArray();
    expect(await rows[0].blob.text()).toBe('原圖');
    expect(await rows[0].thumb.text()).toBe('縮圖');
    expect(rows[0].artist).toBe('某作者');
    expect(rows[0].source).toBe('commons');
    // 照片要能重新掛回原本的行程項
    expect(await listPhotosOfDayItem(rows[0].dayItemId as string)).toHaveLength(1);
  });
});

const raster = {
  blob: new Blob(['原圖'], { type: 'image/jpeg' }),
  thumb: new Blob(['縮圖'], { type: 'image/jpeg' }),
  width: 1600,
  height: 900,
  mime: 'image/jpeg',
};

/** 湊一趟有行程項、支出、照片、清單與門票的旅行，回六個 id，刪除記號的測試全靠它 */
async function seeded() {
  const tripId = await createTrip(tripSeed);
  const itemId = await createDayItem({
    tripId,
    date: '2026-11-02',
    kind: 'food',
    title: '拉麵',
    order: 10,
  });
  const expenseId = await createExpense({
    tripId,
    dayItemId: itemId,
    date: '2026-11-02',
    amount: 900,
    currency: 'JPY',
    rateToBase: 0.235,
    category: 'food',
  });
  const [photoId] = await addPhotos([{ tripId, dayItemId: itemId, raster, source: 'device' }]);
  const checkId = await createCheckItem(tripId, '帶護照');
  const [ticketId] = await addTickets([
    { tripId, name: '登機證.pdf', mime: 'application/pdf', kind: 'pdf', blob: new Blob(['%PDF-1.4'], { type: 'application/pdf' }) },
  ]);
  return { tripId, itemId, expenseId, photoId, checkId, ticketId };
}

describe('勾選清單', () => {
  it('新增時去掉頭尾空白，並用 10 為間隔排在手動順序後面', async () => {
    const tripId = await createTrip(tripSeed);
    const first = await createCheckItem(tripId, '  帶護照  ');
    await createCheckItem(tripId, '確認機票');

    expect(first).toMatch(/^check_/);
    const rows = await listCheckItems(tripId);
    expect(rows.map((r) => [r.text, r.order, r.done])).toEqual([
      ['帶護照', 10, false],
      ['確認機票', 20, false],
    ]);
    expect(rows[0]).toMatchObject({ tripId, createdAt: expect.any(String), updatedAt: expect.any(String) });
    await expect(createCheckItem(tripId, '   ')).rejects.toThrow();
  });

  it('可以改名、勾選與取消，並可上移下移', async () => {
    const tripId = await createTrip(tripSeed);
    const a = await createCheckItem(tripId, 'A');
    const b = await createCheckItem(tripId, 'B');
    const c = await createCheckItem(tripId, 'C');

    await updateCheckItem(c, { text: '買票', done: true });
    expect(await db.checkItems.get(c)).toMatchObject({ text: '買票', done: true, updatedAt: expect.any(String) });
    await updateCheckItem(c, { done: false });
    expect((await db.checkItems.get(c))?.done).toBe(false);

    await moveCheckItem(c, -1);
    expect((await listCheckItems(tripId)).map((r) => r.id)).toEqual([a, c, b]);
    await moveCheckItem(a, 1);
    expect((await listCheckItems(tripId)).map((r) => r.id)).toEqual([c, a, b]);
  });

  it('清單群組會正規化，上移下移只和同群組鄰居交換', async () => {
    const tripId = await createTrip(tripSeed);
    const a = await createCheckItem(tripId, 'A', '  行李  ');
    const b = await createCheckItem(tripId, 'B', '行李');
    const c = await createCheckItem(tripId, 'C', '票券');
    const d = await createCheckItem(tripId, 'D');

    expect((await listCheckItems(tripId)).map((r) => [r.id, r.group])).toEqual([
      [a, '行李'],
      [b, '行李'],
      [c, '票券'],
      [d, null],
    ]);

    await moveCheckItem(a, 1);
    expect((await listCheckItems(tripId)).map((r) => r.id)).toEqual([b, a, c, d]);
    // C 是「票券」的唯一一筆；上方雖有別組的 A，也不該跨組交換
    await moveCheckItem(c, -1);
    expect((await listCheckItems(tripId)).map((r) => r.id)).toEqual([b, a, c, d]);

    await updateCheckItem(b, { group: '票券' });
    expect(await db.checkItems.get(b)).toMatchObject({ group: '票券', text: 'B' });
    await updateCheckItem(b, { group: '  ' });
    expect((await db.checkItems.get(b))?.group).toBeNull();
  });

  it('群組改名會合併同名群組，移除群組只把事項移到未分組', async () => {
    const tripId = await createTrip(tripSeed);
    await createCheckItem(tripId, 'A', '行李');
    await createCheckItem(tripId, 'B', '行李');
    await createCheckItem(tripId, 'C', '票券');

    expect(await setCheckGroupName(tripId, '行李', '隨身')).toBe(2);
    expect((await listCheckItems(tripId)).map((r) => r.group)).toEqual(['隨身', '隨身', '票券']);
    expect(await setCheckGroupName(tripId, '隨身', '票券')).toBe(2);
    expect((await listCheckItems(tripId)).map((r) => r.group)).toEqual(['票券', '票券', '票券']);
    expect(await setCheckGroupName(tripId, '票券', null)).toBe(3);
    expect((await listCheckItems(tripId)).map((r) => r.group)).toEqual([null, null, null]);
    expect(await setCheckGroupName(tripId, '不存在', '新名字')).toBe(0);
  });

  it('刪單筆清單會留下 checkItems 記號', async () => {
    const tripId = await createTrip(tripSeed);
    const id = await createCheckItem(tripId, '帶充電器');
    await deleteCheckItem(id);

    expect(await db.checkItems.count()).toBe(0);
    expect(await db.tombstones.get(id)).toMatchObject({ id, kind: 'checkItems', deletedAt: expect.any(String) });
  });

  it('備份帶得出清單，取代與合併還原都不會重複插入', async () => {
    const tripId = await createTrip(tripSeed);
    await createCheckItem(tripId, '預訂飯店', '住宿');
    await updateCheckItem((await listCheckItems(tripId))[0].id, { done: true });
    const dump = await exportBackup();
    expect(dump.checkItems).toHaveLength(1);
    expect(dump.checkItems?.[0]).toMatchObject({ done: true, group: '住宿' });

    await clearAll();
    const replaced = await importBackup(dump, 'replace');
    expect(replaced.checkItems).toBe(1);
    expect(await listCheckItems(tripId)).toHaveLength(1);
    expect((await listCheckItems(tripId))[0].group).toBe('住宿');

    await importBackup(dump, 'merge');
    await importBackup(dump, 'merge');
    expect(await db.checkItems.count()).toBe(1);
  });

  it('舊備份沒有 checkItems 也能還原，視為空清單', async () => {
    const tripId = await createTrip(tripSeed);
    await createCheckItem(tripId, '舊裝置不認得的欄位');
    const dump = await exportBackup();
    delete dump.checkItems;
    await importBackup(dump, 'replace');
    expect(await db.trips.count()).toBe(1);
    expect(await db.checkItems.count()).toBe(0);
  });
});

describe('電子門票', () => {
  const pdf = (text = '%PDF-1.4') => new Blob([text], { type: 'application/pdf' });

  it('新增時清乾淨檔名、記下大小，並照加入順序列出這一趟的票', async () => {
    const tripId = await createTrip(tripSeed);
    const other = await createTrip({ ...tripSeed, name: '別趟' });
    const ids = await addTickets([
      { tripId, name: '  登機\\證\n.pdf  ', mime: 'application/pdf', kind: 'pdf', blob: pdf(), group: '  交通  ' },
      { tripId, name: '   ', mime: 'image/jpeg', kind: 'image', blob: new Blob(['jpg'], { type: 'image/jpeg' }) },
      { tripId: other, name: '別趟的票.pdf', mime: 'application/pdf', kind: 'pdf', blob: pdf() },
    ]);

    expect(ids[0]).toMatch(/^ticket_/);
    const rows = await listTicketsOfTrip(tripId);
    expect(rows.map((r) => r.name)).toEqual(['登機 證 .pdf', '門票']);
    expect(rows[0]).toMatchObject({ mime: 'application/pdf', kind: 'pdf', size: 8, group: '交通' });
    expect(rows[1].group).toBeNull();
    expect(rows[0].createdAt.localeCompare(rows[1].createdAt)).toBeLessThan(0);
    expect(await listTicketsOfTrip(other)).toHaveLength(1);
  });

  it('門票可換群組、整個群組改名會合併，移除群組則回到未分組', async () => {
    const tripId = await createTrip(tripSeed);
    const [a, b, c] = await addTickets([
      { tripId, name: 'a.pdf', mime: 'application/pdf', kind: 'pdf', blob: pdf(), group: '交通' },
      { tripId, name: 'b.pdf', mime: 'application/pdf', kind: 'pdf', blob: pdf(), group: '住宿' },
      { tripId, name: 'c.pdf', mime: 'application/pdf', kind: 'pdf', blob: pdf() },
    ]);

    await updateTicketGroup(a, '住宿');
    expect((await db.tickets.get(a))?.group).toBe('住宿');

    await setTicketGroupName(tripId, '住宿', '票券');
    expect((await db.tickets.get(a))?.group).toBe('票券');
    expect((await db.tickets.get(b))?.group).toBe('票券');
    expect((await db.tickets.get(c))?.group).toBeNull();

    await setTicketGroupName(tripId, '票券', null);
    expect((await db.tickets.get(a))?.group).toBeNull();
    expect((await db.tickets.get(b))?.group).toBeNull();
    expect(await setTicketGroupName(tripId, '不存在', '別處')).toBe(0);
  });

  it('刪門票會連 Blob 一起清掉，並留下 tickets 記號', async () => {
    const tripId = await createTrip(tripSeed);
    const [id] = await addTickets([
      { tripId, name: '門票.pdf', mime: 'application/pdf', kind: 'pdf', blob: pdf() },
    ]);
    await removeTickets([id]);

    expect(await db.tickets.count()).toBe(0);
    expect(await db.tombstones.get(id)).toMatchObject({ id, kind: 'tickets', deletedAt: expect.any(String) });
  });

  it('備份會把票轉成 base64 並升到 version 3，還原後檔案讀得回來', async () => {
    const tripId = await createTrip(tripSeed);
    await addTickets([
      { tripId, name: '登機證.pdf', mime: 'application/pdf', kind: 'pdf', blob: pdf('%PDF-1.7 真的內容'), group: '交通' },
    ]);

    const dump = await exportBackup();
    expect(dump.version).toBe(3);
    expect(dump.tickets?.[0].data).toMatch(/^data:application\/pdf;base64,/);
    expect(dump.tickets?.[0].group).toBe('交通');

    await clearAll();
    expect(await db.tickets.count()).toBe(0);

    const counts = await importBackup(dump, 'replace');
    expect(counts.tickets).toBe(1);
    const rows = await db.tickets.toArray();
    expect(await rows[0].blob.text()).toBe('%PDF-1.7 真的內容');
    expect(rows[0].size).toBe(rows[0].blob.size);
    expect(rows[0].group).toBe('交通');

    await importBackup(dump, 'merge');
    await importBackup(dump, 'merge');
    expect(await db.tickets.count()).toBe(1);
  });

  it('只帶名單的同步快照沒有 data，匯入後是空的佔位 Blob，等檔案端點補上', async () => {
    const tripId = await createTrip(tripSeed);
    await addTickets([
      { tripId, name: '門票.png', mime: 'image/png', kind: 'image', blob: new Blob(['png'], { type: 'image/png' }), group: '景點' },
    ]);

    const meta = await exportBackup({ ticketMetadataOnly: true });
    expect(meta.version).toBe(3);
    expect(meta.tickets?.[0].data).toBeUndefined();
    expect(meta.tickets?.[0]).toMatchObject({ name: '門票.png', mime: 'image/png', group: '景點' });

    await clearAll();
    await importBackup(meta, 'merge');
    const rows = await db.tickets.toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0].blob.size).toBe(0);
    expect(rows[0].blob.type).toBe('image/png');
    expect(rows[0].group).toBe('景點');
  });

  it('舊備份沒有 tickets 也能還原，視為沒有門票', async () => {
    const tripId = await createTrip(tripSeed);
    await addTickets([
      { tripId, name: '門票.pdf', mime: 'application/pdf', kind: 'pdf', blob: pdf() },
    ]);
    const dump = await exportBackup();
    delete dump.tickets;
    dump.version = 1;
    await importBackup(dump, 'replace');
    expect(await db.trips.count()).toBe(1);
    expect(await db.tickets.count()).toBe(0);
  });
});

describe('刪除記號（tombstone）', () => {
  it('刪掉旅行會替六張表各留一筆記號，並跟著匯出檔走出去', async () => {
    const { tripId, itemId, expenseId, photoId, checkId, ticketId } = await seeded();
    await deleteTrip(tripId);

    const markers = await db.tombstones.toArray();
    const byId = new Map(markers.map((m) => [m.id, m.kind]));
    expect([...byId.keys()].sort()).toEqual([expenseId, itemId, photoId, tripId, checkId, ticketId].sort());
    expect(byId.get(tripId)).toBe('trips');
    expect(byId.get(itemId)).toBe('dayItems');
    expect(byId.get(expenseId)).toBe('expenses');
    expect(byId.get(photoId)).toBe('photos');
    expect(byId.get(checkId)).toBe('checkItems');
    expect(byId.get(ticketId)).toBe('tickets');
    expect(await db.checkItems.count()).toBe(0);
    expect(await db.tickets.count()).toBe(0);
    for (const m of markers) expect(Date.parse(m.deletedAt)).not.toBeNaN();

    // 匯出（同步推的就是這份）要帶著記號，否則另一端下次推並集就又長回來
    const dump = await exportBackup();
    expect(dump.tombstones?.map((m) => m.id).sort()).toEqual([...byId.keys()].sort());
    // 只推不含照片的那份也要有
    expect((await exportBackup({ excludePhotos: true })).tombstones).toHaveLength(6);
  });

  it('刪行程項只替「真的消失的」記號：改掛到旅行的支出不算', async () => {
    const { tripId, itemId, expenseId, photoId } = await seeded();
    await deleteDayItem(itemId);

    const markers = await db.tombstones.toArray();
    expect(markers.map((m) => m.id).sort()).toEqual([itemId, photoId].sort());
    expect(markers.find((m) => m.id === itemId)?.kind).toBe('dayItems');
    expect(markers.find((m) => m.id === photoId)?.kind).toBe('photos');
    // 支出還在、而且不記刪除記號：它只是改掛到那趟旅行下面
    expect(await db.expenses.get(expenseId)).toBeTruthy();
    expect(await db.expenses.get(expenseId)).toHaveProperty('dayItemId', null);
    expect(await db.trips.get(tripId)).toBeTruthy();
  });

  it('刪單筆支出與刪照片都留下對應記號', async () => {
    const { expenseId, photoId } = await seeded();
    await deleteExpense(expenseId);
    await removePhotos([photoId]);

    const markers = await db.tombstones.toArray();
    expect(markers.map((m) => `${m.kind}:${m.id}`).sort()).toEqual(
      [`expenses:${expenseId}`, `photos:${photoId}`].sort(),
    );
  });

  it('合併匯入時，本機已有的記號會擋住備份檔帶回來的舊紀錄', async () => {
    const { tripId } = await seeded();
    const before = await exportBackup(); // 刪之前先存一份「舊檔」
    await deleteTrip(tripId);
    expect(await db.trips.count()).toBe(0);

    // 拿舊檔合併回來：那一趟與它的行程項不該復活
    await importBackup(JSON.parse(JSON.stringify({ ...before, tombstones: [] })) as typeof before, 'merge');
    expect(await db.trips.count()).toBe(0);
    expect(await db.dayItems.count()).toBe(0);
  });

  it('檔案自己帶著記號時，換一台什麼都還沒記的裝置也擋得住', async () => {
    const { tripId } = await seeded();
    // 另一台裝置推上來的文件：那一趟還寫在列裡，但它已經記下這筆被刪了
    const withMarker = {
      ...(await exportBackup()),
      tombstones: [{ id: tripId, kind: 'trips' as const, deletedAt: new Date().toISOString() }],
    };
    await reset(); // 本機假裝是剛拿到的新裝置：沒那些列，也沒有記號
    await importBackup(withMarker, 'merge');
    expect(await db.trips.count()).toBe(0);
    expect(await db.dayItems.count()).toBe(0); // 連動：旅行沒了，它底下的列也不會進來
    expect(await db.expenses.count()).toBe(0);
    expect(await db.photos.count()).toBe(0);
    expect((await db.tombstones.toArray()).map((m) => m.id)).toEqual([tripId]);
  });

  it('取代模式以檔案為全部事實：連本機記號一起清掉，資料回得來', async () => {
    const { tripId } = await seeded();
    const dump = await exportBackup();
    await deleteTrip(tripId);

    // 檔案裡那一趟還在、記號卻不在：靠本機那四筆記號把它擋在門外
    await importBackup(dump, 'merge');
    expect(await db.trips.count()).toBe(0);

    // 換成「取代」：這台裝置決定以那份檔案為全部事實，記號一併清空，資料就回來了
    await importBackup(dump, 'replace');
    expect(await db.trips.count()).toBe(1);
    expect(await db.dayItems.count()).toBe(1);
    expect(await db.tombstones.count()).toBe(0); // 那份檔案是刪除之前存的，裡面本來就沒有記號
  });

  it('清空裝置不會把刪除記號一起清掉', async () => {
    const { tripId } = await seeded();
    await deleteTrip(tripId);
    const n = await db.tombstones.count();
    expect(n).toBe(6);

    await clearAll();
    expect(await db.trips.count()).toBe(0);
    // 記號留著：不然下次同步會把使用者刪過的東西從歷史快照裡帶回來
    expect(await db.tombstones.count()).toBe(n);
  });
});
