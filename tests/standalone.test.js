/**
 * Same money rules on a standalone mongod (no replica set, so no
 * transactions), which is how a plain local MongoDB runs.
 */
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { config, seedStock, registerUser } = require('./helpers');
const orderService = require('../src/services/orderService');
const Wallet = require('../src/models/Wallet');
const Holding = require('../src/models/Holding');
const { detectTransactionSupport, resetTransactionSupportCache } = require('../src/utils/transaction');

let server;
beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri());
  resetTransactionSupportCache();
  await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));
  config.market.alwaysOpen = true;
});
afterAll(async () => {
  config.market.alwaysOpen = false;
  await mongoose.disconnect();
  await server.stop();
  resetTransactionSupportCache();
});

test('detects that transactions are unavailable', async () => {
  expect(await detectTransactionSupport()).toBe(false);
});

test('concurrent buys still cannot overdraw without transactions', async () => {
  await seedStock({ code: 'GP', ltp: 1000 });
  const user = await registerUser();
  const results = await Promise.all(Array.from({ length: 10 }, () => orderService
    .placeOrder(user.user.id, { stockCode: 'GP', side: 'BUY', quantity: 30 })
    .then((r) => r.order.status)
    .catch(() => 'ERR')));
  const filled = results.filter((s) => s === 'FILLED').length;
  expect(filled).toBeLessThanOrEqual(3);
  const wallet = await Wallet.findOne({ userId: user.user.id });
  expect(wallet.balance).toBeGreaterThanOrEqual(0);
  expect((await Holding.findOne({ userId: user.user.id })).quantity).toBe(filled * 30);
});
