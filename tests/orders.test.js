const {
  api, config, startDb, stopDb, clearDb, seedStock, setPrice, registerUser, order,
  FRIDAY_NOON, SUNDAY_10_05, SUNDAY_11,
} = require('./helpers');
const orderService = require('../src/services/orderService');
const Wallet = require('../src/models/Wallet');
const Holding = require('../src/models/Holding');
const Transaction = require('../src/models/Transaction');
const Order = require('../src/models/Order');

beforeAll(startDb);
afterAll(stopDb);
beforeEach(async () => {
  await clearDb();
  config.market.alwaysOpen = true;
});
afterEach(() => {
  config.market.alwaysOpen = false;
});

describe('market orders', () => {
  test('bug #1: the server ignores a client price and fills at the latest LTP', async () => {
    await seedStock({ code: 'GP', ltp: 284.2 });
    const user = await registerUser();

    // Legacy endpoint that used to trust `price`.
    const legacy = await api().post('/api/trades/buy').set('Authorization', user.auth)
      .send({ stockCode: 'GP', quantity: 10, price: 0.01 });
    expect(legacy.status).toBe(201);
    expect(legacy.body.data.price).toBe(284.2);

    // v1 does not even accept a price field.
    const res = await order(user, { stockCode: 'GP', side: 'BUY', quantity: 10, price: 0.01 });
    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe('FILLED');
    expect(res.body.data.fillPrice).toBe(284.2);
  });

  test('buy debits gross + 0.5% fee once, and the ledger has a single row', async () => {
    await seedStock({ code: 'BATASHOE', ltp: 813.5 });
    const user = await registerUser();
    const res = await order(user, { stockCode: 'BATASHOE', side: 'BUY', quantity: 10 });
    expect(res.body.data).toMatchObject({ grossAmount: 8135, fee: 40.68, netAmount: 8175.68 });

    const wallet = await Wallet.findOne({ userId: user.user.id });
    expect(wallet.balance).toBe(100000 - 8175.68);
    const rows = await Transaction.find({ userId: user.user.id, type: { $in: ['BUY', 'FEE'] } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ type: 'BUY', amount: 8175.68, fee: 40.68, balanceBefore: 100000, balanceAfter: 91824.32 });
  });

  test('bug #2: selling everything and buying again starts a fresh average price', async () => {
    await seedStock({ code: 'GP', ltp: 100 });
    const user = await registerUser();
    await order(user, { stockCode: 'GP', side: 'BUY', quantity: 10 });
    await order(user, { stockCode: 'GP', side: 'SELL', quantity: 10 });
    await setPrice('GP', 200);
    await order(user, { stockCode: 'GP', side: 'BUY', quantity: 10 });

    const h = await Holding.findOne({ userId: user.user.id, stockCode: 'GP' });
    expect(h.quantity).toBe(10);
    // 10 x 200 + 0.5% fee = 2010 -> 201 per share. The old code reported 150.
    expect(h.avgBuyPrice).toBeCloseTo(201, 4);
    expect(h.costBasis).toBe(2010);
  });

  test('average price blends two buys and realized P&L is net of both fees', async () => {
    await seedStock({ code: 'GP', ltp: 100 });
    const user = await registerUser();
    await order(user, { stockCode: 'GP', side: 'BUY', quantity: 10 }); // cost 1005
    await setPrice('GP', 120);
    await order(user, { stockCode: 'GP', side: 'BUY', quantity: 10 }); // cost 1206
    let h = await Holding.findOne({ userId: user.user.id });
    expect(h.costBasis).toBe(2211);
    expect(h.avgBuyPrice).toBeCloseTo(110.55, 4);

    await setPrice('GP', 130);
    const sell = await order(user, { stockCode: 'GP', side: 'SELL', quantity: 5 });
    // proceeds 650 - 3.25 fee = 646.75; cost 5 x 110.55 = 552.75; pnl 94
    expect(sell.body.data.realizedPnL).toBe(94);
    h = await Holding.findOne({ userId: user.user.id });
    expect(h.quantity).toBe(15);
    expect(h.costBasis).toBe(1658.25);
    expect(h.avgBuyPrice).toBeCloseTo(110.55, 4);
  });

  test('cannot buy more than the balance or sell more than held', async () => {
    await seedStock({ code: 'RENATA', ltp: 1285 });
    const user = await registerUser();
    const tooBig = await order(user, { stockCode: 'RENATA', side: 'BUY', quantity: 100 });
    expect(tooBig.status).toBe(400);
    expect(tooBig.body.message).toBe('অপর্যাপ্ত ব্যালান্স');

    const noShares = await order(user, { stockCode: 'RENATA', side: 'SELL', quantity: 1 });
    expect(noShares.status).toBe(400);
    expect(noShares.body.message).toBe('পর্যাপ্ত শেয়ার নেই');

    expect((await Wallet.findOne({ userId: user.user.id })).balance).toBe(100000);
  });

  test('bug #5: concurrent buys can never overdraw the wallet', async () => {
    await seedStock({ code: 'GP', ltp: 1000 });
    const user = await registerUser();
    // Each costs 30,150. Ten in parallel would be 301,500 against 100,000.
    // Fills are checked atomically, so at most 3 succeed.
    const results = await Promise.all(
      Array.from({ length: 10 }, () => orderService.placeOrder(user.user.id, { stockCode: 'GP', side: 'BUY', quantity: 30 })
        .then((r) => r.order.status)
        .catch((e) => e.message)),
    );
    const filled = results.filter((s) => s === 'FILLED').length;
    expect(filled).toBeGreaterThanOrEqual(1);
    expect(filled).toBeLessThanOrEqual(3);

    const wallet = await Wallet.findOne({ userId: user.user.id });
    expect(wallet.balance).toBeGreaterThanOrEqual(0);
    expect(wallet.balance).toBeCloseTo(100000 - filled * 30150, 2);
    const h = await Holding.findOne({ userId: user.user.id });
    expect(h.quantity).toBe(filled * 30);
  });

  test('concurrent sells cannot sell the same shares twice', async () => {
    await seedStock({ code: 'GP', ltp: 100 });
    const user = await registerUser();
    await order(user, { stockCode: 'GP', side: 'BUY', quantity: 10 });
    const { stockId } = await Holding.findOne({});
    const pending = await Promise.all(Array.from({ length: 5 }, () => Order.create({
      userId: user.user.id, stockId, stockCode: 'GP', side: 'SELL', quantity: 10, quotedPrice: 100,
    })));
    const out = await Promise.all(pending.map((o) => orderService.fillOrder(o._id, 100)));
    expect(out.filter((o) => o.status === 'FILLED')).toHaveLength(1);
    expect(out.filter((o) => o.status === 'REJECTED')).toHaveLength(4);
    expect((await Holding.findOne({ userId: user.user.id })).quantity).toBe(0);
  });

  test('the same Idempotency-Key never places two orders', async () => {
    await seedStock({ code: 'GP', ltp: 100 });
    const user = await registerUser();
    const send = () => api().post('/api/v1/orders').set('Authorization', user.auth).set('Idempotency-Key', 'tap-1')
      .send({ stockCode: 'GP', side: 'BUY', quantity: 1 });
    const a = await send();
    const b = await send();
    expect(a.status).toBe(201);
    expect(b.status).toBe(200);
    expect(b.body.duplicate).toBe(true);
    expect(b.body.data.id).toBe(a.body.data.id);
    expect(await Order.countDocuments({})).toBe(1);
  });

  test('validation rejects bad input', async () => {
    const user = await registerUser();
    const res = await order(user, { stockCode: 'GP', side: 'HOLD', quantity: 0 });
    expect(res.status).toBe(400);
    const unknown = await order(user, { stockCode: 'NOPE', side: 'BUY', quantity: 1 });
    expect(unknown.status).toBe(404);
  });
});

describe('orders while the market is closed', () => {
  beforeEach(() => {
    config.market.alwaysOpen = false;
  });

  test('queues as PENDING, waits for a fresh price, then fills at the new session price', async () => {
    await seedStock({ code: 'GP', ltp: 280, now: FRIDAY_NOON });
    const user = await registerUser();

    const { order: o } = await orderService.placeOrder(user.user.id, { stockCode: 'GP', side: 'BUY', quantity: 10 }, FRIDAY_NOON);
    expect(o.status).toBe('PENDING');
    expect((await Wallet.findOne({ userId: user.user.id })).balance).toBe(100000);

    // Sunday 10:05, but the scraper has not written today's price yet.
    let r = await orderService.processPendingOrders(SUNDAY_10_05);
    expect(r).toEqual({ filled: 0, rejected: 0, waiting: 1 });

    // Fresh Sunday price arrives.
    await setPrice('GP', 290, { now: SUNDAY_10_05, ycp: 280 });
    r = await orderService.processPendingOrders(SUNDAY_11);
    expect(r.filled).toBe(1);

    const filled = await Order.findById(o._id);
    expect(filled.status).toBe('FILLED');
    expect(filled.fillPrice).toBe(290);
    const notes = await api().get('/api/v1/notifications').set('Authorization', user.auth);
    expect(notes.body.data[0].type).toBe('ORDER_FILLED');
  });

  test('a pending order can be cancelled, a filled one cannot', async () => {
    await seedStock({ code: 'GP', ltp: 280, now: FRIDAY_NOON });
    const user = await registerUser();
    const { order: o } = await orderService.placeOrder(user.user.id, { stockCode: 'GP', side: 'BUY', quantity: 1 }, FRIDAY_NOON);

    const cancel = await api().delete(`/api/v1/orders/${o._id}`).set('Authorization', user.auth);
    expect(cancel.status).toBe(200);
    expect(cancel.body.data.status).toBe('CANCELLED');
    const again = await api().delete(`/api/v1/orders/${o._id}`).set('Authorization', user.auth);
    expect(again.status).toBe(409);
  });

  test('pending buys reserve cash so the user cannot queue more than they have', async () => {
    await seedStock({ code: 'GP', ltp: 1000, now: FRIDAY_NOON });
    const user = await registerUser();
    await orderService.placeOrder(user.user.id, { stockCode: 'GP', side: 'BUY', quantity: 60 }, FRIDAY_NOON);
    await expect(orderService.placeOrder(user.user.id, { stockCode: 'GP', side: 'BUY', quantity: 60 }, FRIDAY_NOON))
      .rejects.toThrow('অপর্যাপ্ত ব্যালান্স');
  });

  test('a queued order that no longer fits the wallet is rejected at fill time', async () => {
    await seedStock({ code: 'GP', ltp: 1000, now: FRIDAY_NOON });
    const user = await registerUser();
    await orderService.placeOrder(user.user.id, { stockCode: 'GP', side: 'BUY', quantity: 90 }, FRIDAY_NOON);
    await setPrice('GP', 1110, { now: SUNDAY_10_05, ycp: 1000 }); // 90 x 1110 + 0.5% = 100,399.50 > 100,000
    const r = await orderService.processPendingOrders(SUNDAY_11);
    expect(r.rejected).toBe(1);
    const o = await Order.findOne({});
    expect(o.status).toBe('REJECTED');
    expect(o.rejectReason).toBe('INSUFFICIENT_FUNDS');
  });
});
