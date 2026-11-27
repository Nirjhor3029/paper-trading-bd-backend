/**
 * Money helpers. All amounts are BDT with 2 decimal places (poisha).
 * Rounding happens at every step that produces a stored amount, so float
 * drift never accumulates in wallets, holdings or the ledger.
 */
const round2 = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
const round4 = (value) => Math.round((Number(value) + Number.EPSILON) * 10000) / 10000;

const pct = (part, whole) => (whole ? round2((part / whole) * 100) : 0);

module.exports = { round2, round4, pct };
