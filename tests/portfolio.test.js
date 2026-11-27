const {
  api, config, startDb, stopDb, clearDb, seedStock, setPrice, registerUser, order,
} = require('./helpers');
const leaderboardService = require('../src/services/leaderboardService');
const PortfolioSnapshot = require('../src/models/PortfolioSnapshot');
const User = require('../src/models/User');
const marketHours = require('../src/utils/marketHours');

beforeAll(startDb);
afterAll(stopDb);
beforeEach(async () => {
  await clearDb();
  config.market.alwaysOpen = true;
});
afterEach(() => {
  config.market.alwaysOpen = false;
});

describe('portfolio', () => {
  test('summary values holdings at LTP and splits allocation by sector', async () => {
    await seedStock({ code: 'BRACBANK', sector: 'Bank', ltp: 50 });
    await seedStock({ code: 'GP', sector: 'Telecom', ltp: 200 });
    const u = await registerUser();
    await order(u, { stockCode: 'BRACBANK', side: 'BUY', quantity: 100 }); // 5025
    await order(u, { stockCode: 'GP', side: 'BUY', quantity: 10 }); // 2010
    await setPrice('BRACBANK', 55, { ycp: 50 });

    const res = await api().get('/api/v1/portfolio').set('Authorization', u.auth);
    expect(res.status).toBe(200);
    const { summary, holdings, allocation } = res.body.data;
    expect(summary.cash).toBe(100000 - 5025 - 2010);
    expect(summary.holdingsValue).toBe(5500 + 2000);
    expect(summary.totalValue).toBe(92965 + 7500);
    expect(summary.invested).toBe(7035);
    expect(summary.unrealizedPnL).toBe(465);
    expect(summary.totalReturn).toBe(465);
    expect(summary.dayPnL).toBe(500); // +5 x 100 on BRACBANK

    const brac = holdings.find((h) => h.stockCode === 'BRACBANK');
    expect(brac).toMatchObject({ quantity: 100, avgBuyPrice: 50.25, marketValue: 5500, unrealizedPnL: 475 });
    expect(allocation.map((a) => a.sector)).toEqual(['Bank', 'Telecom', 'CASH']);
  });

  test('reset restores capital, clears holdings, and is limited by a cooldown', async () => {
    await seedStock({ code: 'GP', ltp: 100 });
    const u = await registerUser();
    await order(u, { stockCode: 'GP', side: 'BUY', quantity: 10 });

    const r1 = await api().post('/api/v1/portfolio/reset').set('Authorization', u.auth).send({ confirm: true });
    expect(r1.status).toBe(200);
    expect(r1.body.data.summary.totalValue).toBe(100000);
    expect(r1.body.data.holdings).toHaveLength(0);

    const r2 = await api().post('/api/v1/portfolio/reset').set('Authorization', u.auth).send({ confirm: true });
    expect(r2.status).toBe(400);

    const noConfirm = await api().post('/api/v1/portfolio/reset').set('Authorization', u.auth).send({});
    expect(noConfirm.status).toBe(400);
  });
});

describe('leaderboard', () => {
  test('bug #3: a user who sold everything is still ranked', async () => {
    await seedStock({ code: 'GP', ltp: 100 });
    const seller = await registerUser({ name: 'Seller' });
    const holder = await registerUser({ name: 'Holder' });
    await order(seller, { stockCode: 'GP', side: 'BUY', quantity: 100 });
    await setPrice('GP', 150);
    await order(seller, { stockCode: 'GP', side: 'SELL', quantity: 100 });
    await order(holder, { stockCode: 'GP', side: 'BUY', quantity: 10 });

    await leaderboardService.compute();
    const res = await api().get('/api/v1/leaderboard?period=all');
    expect(res.status).toBe(200);
    const names = res.body.data.map((e) => e.name);
    expect(names).toContain('Seller');
    expect(names).toContain('Holder');
    expect(res.body.data[0].name).toBe('Seller'); // locked in a profit
    expect(res.body.meta.total).toBe(2);
  });

  test('ranks by return %, and weekly return starts from last week\'s snapshot', async () => {
    await seedStock({ code: 'GP', ltp: 100 });
    const a = await registerUser({ name: 'A' });
    const b = await registerUser({ name: 'B' });
    await order(a, { stockCode: 'GP', side: 'BUY', quantity: 500 });

    // Pretend B was already up to 120,000 before this week started.
    const weekStart = marketHours.periodStart('week', new Date());
    await PortfolioSnapshot.create({ userId: b.user.id, date: new Date(weekStart.getTime() - 86400000), value: 120000 });

    await leaderboardService.compute();
    const week = await api().get('/api/v1/leaderboard?period=week');
    const bRow = week.body.data.find((e) => e.name === 'B');
    expect(bRow.returnPct).toBeCloseTo(((100000 - 120000) / 120000) * 100, 1);

    const me = await api().get('/api/v1/leaderboard/me?period=all').set('Authorization', a.auth);
    expect(me.status).toBe(200);
    expect(me.body.data.total).toBe(2);
  });

  test('legacy leaderboard endpoint still answers with the new data', async () => {
    await registerUser({ name: 'Solo' });
    const res = await api().get('/api/leaderboard');
    expect(res.status).toBe(200);
    expect(res.body.data[0].name).toBe('Solo');
    expect(res.body.data[0].rank).toBe(1);
  });

  test('a user who signed up after the last rebuild still gets a rank', async () => {
    await registerUser({ name: 'Early' });
    await leaderboardService.compute(new Date(Date.now() - 60 * 1000)); // snapshot from a minute ago
    const late = await registerUser({ name: 'Late' });
    const me = await api().get('/api/v1/leaderboard/me').set('Authorization', late.auth);
    expect(me.status).toBe(200);
    expect(me.body.data).toMatchObject({ name: 'Late', total: 2 });
  });

  test('inactive users are not listed', async () => {
    const u = await registerUser({ name: 'Gone' });
    await User.updateOne({ _id: u.user.id }, { isActive: false });
    await leaderboardService.compute();
    const res = await api().get('/api/v1/leaderboard');
    expect(res.body.data).toHaveLength(0);
  });
});
