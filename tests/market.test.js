const {
  api, config, startDb, stopDb, clearDb, seedStock, registerUser,
} = require('./helpers');
const marketHours = require('../src/utils/marketHours');
const { circuitPercent } = require('../src/services/marketService');
const MarketIndex = require('../src/models/MarketIndex');
const IntradayTick = require('../src/models/IntradayTick');
const StockMetadata = require('../src/models/StockMetadata');
const alertService = require('../src/services/alertService');
const learnService = require('../src/services/learnService');

describe('market hours (Asia/Dhaka)', () => {
  const at = (iso) => new Date(iso);
  afterEach(() => {
    config.market.holidays = [];
  });

  test('open Sunday to Thursday, 10:00 to 14:30 Dhaka time', () => {
    expect(marketHours.isMarketOpen(at('2026-11-08T03:59:00Z'))).toBe(false); // Sun 09:59
    expect(marketHours.isMarketOpen(at('2026-11-08T04:00:00Z'))).toBe(true); // Sun 10:00
    expect(marketHours.isMarketOpen(at('2026-11-08T08:29:00Z'))).toBe(true); // Sun 14:29
    expect(marketHours.isMarketOpen(at('2026-11-08T08:30:00Z'))).toBe(false); // Sun 14:30
    expect(marketHours.isMarketOpen(at('2026-11-12T05:00:00Z'))).toBe(true); // Thu 11:00
    expect(marketHours.isMarketOpen(at('2026-11-13T05:00:00Z'))).toBe(false); // Fri
    expect(marketHours.isMarketOpen(at('2026-11-14T05:00:00Z'))).toBe(false); // Sat
  });

  test('BD day boundary is midnight in Dhaka, not UTC', () => {
    // 2026-11-07 19:00 UTC is already 2026-11-08 01:00 in Dhaka.
    expect(marketHours.bdDayStart(at('2026-11-07T19:00:00Z')).toISOString()).toBe('2026-11-08T00:00:00.000Z');
  });

  test('holidays are closed and the next open skips them', () => {
    config.market.holidays = ['2026-11-08'];
    expect(marketHours.isMarketOpen(at('2026-11-08T05:00:00Z'))).toBe(false);
    expect(marketHours.nextOpen(at('2026-11-06T06:00:00Z')).toISOString()).toBe('2026-11-09T04:00:00.000Z');
  });

  test('weeks start on Sunday, months on the 1st', () => {
    expect(marketHours.periodStart('week', at('2026-11-11T05:00:00Z')).toISOString()).toBe('2026-11-08T00:00:00.000Z');
    expect(marketHours.periodStart('month', at('2026-11-11T05:00:00Z')).toISOString()).toBe('2026-11-01T00:00:00.000Z');
  });

  test('circuit breaker band follows the DSE price bands', () => {
    expect(circuitPercent(150)).toBe(10);
    expect(circuitPercent(300)).toBe(8.75);
    expect(circuitPercent(813)).toBe(7.5);
    expect(circuitPercent(1285)).toBe(6.25);
    expect(circuitPercent(2500)).toBe(5);
    expect(circuitPercent(6000)).toBe(3.75);
  });
});

describe('market API', () => {
  beforeAll(startDb);
  afterAll(stopDb);
  beforeEach(clearDb);

  test('stocks list supports search, sector filter, gainers and sorting', async () => {
    await seedStock({ code: 'BRACBANK', name: 'BRAC Bank', sector: 'Bank', ltp: 48.9, ycp: 47.9 });
    await seedStock({ code: 'GP', name: 'Grameenphone', sector: 'Telecom', ltp: 284.2, ycp: 280.8 });
    await seedStock({ code: 'SQURPHARMA', name: 'Square Pharma', sector: 'Pharma', ltp: 215.8, ycp: 216.7 });

    const all = await api().get('/api/v1/stocks?sort=change');
    expect(all.status).toBe(200);
    expect(all.body.meta.total).toBe(3);
    expect(all.body.data[0].code).toBe('BRACBANK'); // +2.09%
    expect(all.body.data[0].changePercent).toBeCloseTo(2.09, 2);

    const search = await api().get('/api/v1/stocks?q=grameen');
    expect(search.body.data.map((s) => s.code)).toEqual(['GP']);

    const losers = await api().get('/api/v1/stocks?filter=losers');
    expect(losers.body.data.map((s) => s.code)).toEqual(['SQURPHARMA']);

    const bank = await api().get('/api/v1/stocks?sector=bank');
    expect(bank.body.data.map((s) => s.code)).toEqual(['BRACBANK']);

    const bad = await api().get('/api/v1/stocks?sort=hack');
    expect(bad.status).toBe(400);
  });

  test('stock detail has 52-week range, circuit limits and watchlist flag', async () => {
    await seedStock({ code: 'BATASHOE', ltp: 813.5, ycp: 809, days: 5, high: 834, low: 812 });
    const u = await registerUser();
    await api().post('/api/v1/watchlist').set('Authorization', u.auth).send({ stockCode: 'BATASHOE' });

    const res = await api().get('/api/v1/stocks/batashoe').set('Authorization', u.auth);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ code: 'BATASHOE', ltp: 813.5, ycp: 809, change: 4.5, inWatchlist: true });
    expect(res.body.data.circuit).toEqual({ percent: 7.5, upper: 869.68, lower: 748.33 });
    expect(res.body.data.week52High).toBe(834);
  });

  test('candles: daily for 1M and intraday ticks for 1D', async () => {
    const meta = await seedStock({ code: 'GP', ltp: 284.2, ycp: 280, days: 10 });
    const daily = await api().get('/api/v1/stocks/GP/candles?range=1M');
    expect(daily.body.data.interval).toBe('day');
    expect(daily.body.data.points).toHaveLength(11);
    expect(daily.body.data.points[10]).toMatchObject({ c: 284.2, o: 280 });

    const day = marketHours.bdDayStart(new Date());
    await IntradayTick.insertMany([
      { stockId: meta._id, date: day, ts: new Date(Date.now() - 120000), ltp: 281 },
      { stockId: meta._id, date: day, ts: new Date(Date.now() - 60000), ltp: 284.2 },
    ]);
    const intraday = await api().get('/api/v1/stocks/GP/candles?range=1D');
    expect(intraday.body.data.interval).toBe('tick');
    expect(intraday.body.data.points.map((p) => p.c)).toEqual([281, 284.2]);
  });

  test('market summary has indices, breadth and top movers', async () => {
    await seedStock({ code: 'A1', ltp: 11, ycp: 10 });
    await seedStock({ code: 'B1', ltp: 9, ycp: 10 });
    await seedStock({ code: 'C1', ltp: 10, ycp: 10 });
    await MarketIndex.create({ name: 'DSEX', date: marketHours.bdDayStart(new Date()), value: 5214.36, change: 18.42, changePercent: 0.35 });

    const res = await api().get('/api/v1/market/summary');
    expect(res.status).toBe(200);
    expect(res.body.data.breadth).toEqual({ advancers: 1, decliners: 1, unchanged: 1 });
    expect(res.body.data.indices.find((i) => i.name === 'DSEX').value).toBe(5214.36);
    expect(res.body.data.indices.find((i) => i.name === 'DS30').value).toBeNull();
    expect(res.body.data.topGainers[0].code).toBe('A1');
    expect(res.body.data.topLosers[0].code).toBe('B1');
  });

  test('watchlist returns live quotes and rejects duplicates', async () => {
    await seedStock({ code: 'GP', ltp: 284.2 });
    const u = await registerUser();
    const add = await api().post('/api/v1/watchlist').set('Authorization', u.auth).send({ stockCode: 'gp' });
    expect(add.status).toBe(201);
    expect(add.body.data[0]).toMatchObject({ code: 'GP', ltp: 284.2 });
    const dup = await api().post('/api/v1/watchlist').set('Authorization', u.auth).send({ stockCode: 'GP' });
    expect(dup.status).toBe(409);
    const del = await api().delete('/api/v1/watchlist/GP').set('Authorization', u.auth);
    expect(del.body.data).toHaveLength(0);
  });

  test('price alerts trigger once when the price crosses the target', async () => {
    await seedStock({ code: 'GP', ltp: 300 });
    const u = await registerUser();
    const created = await api().post('/api/v1/alerts').set('Authorization', u.auth)
      .send({ stockCode: 'GP', targetPrice: 290, direction: 'ABOVE' });
    expect(created.status).toBe(201);
    await api().post('/api/v1/alerts').set('Authorization', u.auth).send({ stockCode: 'GP', targetPrice: 250, direction: 'BELOW' });

    expect((await alertService.checkAlerts()).triggered).toBe(1);
    expect((await alertService.checkAlerts()).triggered).toBe(0);
    const notes = await api().get('/api/v1/notifications').set('Authorization', u.auth);
    expect(notes.body.data).toHaveLength(1);
    expect(notes.body.data[0].type).toBe('PRICE_ALERT');
  });

  test('inactive stocks are hidden from the list', async () => {
    await seedStock({ code: 'GP', ltp: 284.2 });
    await seedStock({ code: 'DEAD', ltp: 1 });
    await StockMetadata.updateOne({ code: 'DEAD' }, { isActive: false });
    const res = await api().get('/api/v1/stocks');
    expect(res.body.data.map((s) => s.code)).toEqual(['GP']);
  });
});

describe('learning progress', () => {
  beforeAll(startDb);
  afterAll(stopDb);
  beforeEach(clearDb);

  test('streak counts consecutive days and a retake keeps the first day', async () => {
    const u = await registerUser();
    const userId = u.user.id;
    const day = (iso) => new Date(iso);
    await learnService.complete(userId, 'what-is-a-share', { quizScore: 4, quizTotal: 5 }, day('2026-11-08T05:00:00Z'));
    await learnService.complete(userId, 'how-dse-works', {}, day('2026-11-09T05:00:00Z'));
    let p = await learnService.complete(userId, 'ltp-ycp', {}, day('2026-11-10T05:00:00Z'));
    expect(p.streakDays).toBe(3);
    expect(p.thisWeek.slice(0, 4)).toEqual([true, true, true, false]);

    p = await learnService.complete(userId, 'what-is-a-share', { quizScore: 5, quizTotal: 5 }, day('2026-11-12T05:00:00Z'));
    expect(p.completedCount).toBe(3);
    expect(p.streakDays).toBe(0); // nothing on the 11th or 12th
    expect(p.completed.find((c) => c.lessonId === 'what-is-a-share').quizScore).toBe(5);

    const api1 = await api().put('/api/v1/learn/progress/fees-explained').set('Authorization', u.auth).send({ quizScore: 3, quizTotal: 4 });
    expect(api1.status).toBe(200);
    expect(api1.body.data.completedCount).toBe(4);
  });
});
