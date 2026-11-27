const mongoose = require('mongoose');
const logger = require('./logger');

let supportsTransactions = null;

/** Transactions need a replica set (Atlas always has one; a plain local mongod does not). */
async function detectTransactionSupport() {
  if (supportsTransactions !== null) return supportsTransactions;
  try {
    const hello = await mongoose.connection.db.admin().command({ hello: 1 });
    supportsTransactions = Boolean(hello.setName || hello.msg === 'isdbgrid');
  } catch (err) {
    supportsTransactions = false;
  }
  if (!supportsTransactions) {
    logger.warn('MongoDB has no replica set: trades run without multi-document transactions. Use Atlas or a replica set in production.');
  }
  return supportsTransactions;
}

/**
 * Run `fn(session)` inside a transaction when the server supports it, otherwise
 * run it with `session = null`. Callers always use conditional atomic updates,
 * so balances stay correct even without a transaction; the transaction adds
 * all-or-nothing behaviour across the wallet, holding, trade and ledger writes.
 */
async function runInTransaction(fn) {
  if (!(await detectTransactionSupport())) {
    return fn(null);
  }
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await fn(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
}

const resetTransactionSupportCache = () => {
  supportsTransactions = null;
};

module.exports = { runInTransaction, detectTransactionSupport, resetTransactionSupportCache };
