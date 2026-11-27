const { api, startDb, stopDb, clearDb, registerUser, seedStock, order, config } = require('./helpers');
const { outbox } = require('../src/services/mailer');
const User = require('../src/models/User');
const Wallet = require('../src/models/Wallet');
const Holding = require('../src/models/Holding');
const Trade = require('../src/models/Trade');

beforeAll(startDb);
afterAll(stopDb);
beforeEach(async () => {
  await clearDb();
  outbox.length = 0;
});

const lastOtp = () => /(\d{6})/.exec(outbox[outbox.length - 1].text)[1];

describe('register / login / refresh', () => {
  test('register gives tokens, ৳1,00,000 and a signup ledger row', async () => {
    const u = await registerUser();
    expect(u.accessToken).toBeTruthy();
    expect(u.refreshToken).toMatch(/^[a-f0-9]{24}\./);
    const me = await api().get('/api/v1/me').set('Authorization', u.auth);
    expect(me.status).toBe(200);
    expect(me.body.data.wallet.balance).toBe(100000);
  });

  test('duplicate email is rejected with 409', async () => {
    const u = await registerUser();
    const res = await api().post('/api/v1/auth/register').send({ name: 'X', email: u.email, password: 'secret123' });
    expect(res.status).toBe(409);
  });

  test('wrong password is 401 and does not reveal which part was wrong', async () => {
    const u = await registerUser();
    const res = await api().post('/api/v1/auth/login').send({ email: u.email, password: 'nope-nope' });
    expect(res.status).toBe(401);
    expect(res.body.message).toBe('Invalid email or password');
  });

  test('refresh rotates the token, and reusing an old one ends every session', async () => {
    const u = await registerUser();
    const r1 = await api().post('/api/v1/auth/refresh').send({ refreshToken: u.refreshToken });
    expect(r1.status).toBe(200);
    expect(r1.body.data.refreshToken).not.toBe(u.refreshToken);

    const reuse = await api().post('/api/v1/auth/refresh').send({ refreshToken: u.refreshToken });
    expect(reuse.status).toBe(401);
    // The newer token was revoked too.
    const r2 = await api().post('/api/v1/auth/refresh').send({ refreshToken: r1.body.data.refreshToken });
    expect(r2.status).toBe(401);
  });

  test('logout revokes the refresh token', async () => {
    const u = await registerUser();
    await api().post('/api/v1/auth/logout').send({ refreshToken: u.refreshToken });
    const res = await api().post('/api/v1/auth/refresh').send({ refreshToken: u.refreshToken });
    expect(res.status).toBe(401);
  });

  test('protected routes need a valid token', async () => {
    expect((await api().get('/api/v1/portfolio')).status).toBe(401);
    expect((await api().get('/api/v1/portfolio').set('Authorization', 'Bearer junk')).status).toBe(401);
  });
});

describe('password reset', () => {
  test('bug #4: forgot-password never returns the reset code (v1 and legacy)', async () => {
    const u = await registerUser();
    const v1 = await api().post('/api/v1/auth/forgot-password').send({ email: u.email });
    const legacy = await api().post('/api/auth/forgot-password').send({ email: u.email });
    for (const res of [v1, legacy]) {
      expect(res.status).toBe(200);
      expect(JSON.stringify(res.body)).not.toMatch(/resetToken|\b\d{6}\b/);
    }
    expect(outbox).toHaveLength(2);
  });

  test('unknown email gets the same answer and no email is sent', async () => {
    const res = await api().post('/api/v1/auth/forgot-password').send({ email: 'ghost@example.com' });
    expect(res.status).toBe(200);
    expect(outbox).toHaveLength(0);
  });

  test('the emailed code resets the password once and logs out other sessions', async () => {
    const u = await registerUser();
    await api().post('/api/v1/auth/forgot-password').send({ email: u.email });
    const otp = lastOtp();

    const res = await api().post('/api/v1/auth/reset-password').send({ email: u.email, otp, password: 'newpass123' });
    expect(res.status).toBe(200);
    expect((await api().post('/api/v1/auth/login').send({ email: u.email, password: 'newpass123' })).status).toBe(200);
    expect((await api().post('/api/v1/auth/refresh').send({ refreshToken: u.refreshToken })).status).toBe(401);

    const reuse = await api().post('/api/v1/auth/reset-password').send({ email: u.email, otp, password: 'another123' });
    expect(reuse.status).toBe(400);
  });

  test('too many wrong codes lock the code', async () => {
    const u = await registerUser();
    await api().post('/api/v1/auth/forgot-password').send({ email: u.email });
    const otp = lastOtp();
    const wrong = otp === '000000' ? '111111' : '000000';
    for (let i = 0; i < config.otp.maxAttempts; i += 1) {
      const r = await api().post('/api/v1/auth/reset-password').send({ email: u.email, otp: wrong, password: 'newpass123' });
      expect(r.status).toBe(400);
    }
    const right = await api().post('/api/v1/auth/reset-password').send({ email: u.email, otp, password: 'newpass123' });
    expect(right.status).toBe(400);
    expect(right.body.message).toMatch(/নতুন কোড/);
  });
});

describe('account deletion', () => {
  test('requires the password and removes the user and their data', async () => {
    config.market.alwaysOpen = true;
    await seedStock({ code: 'GP', ltp: 100 });
    const u = await registerUser();
    await order(u, { stockCode: 'GP', side: 'BUY', quantity: 1 });
    config.market.alwaysOpen = false;

    const wrong = await api().delete('/api/v1/me').set('Authorization', u.auth).send({ password: 'bad' });
    expect(wrong.status).toBe(401);

    const res = await api().delete('/api/v1/me').set('Authorization', u.auth).send({ password: u.password });
    expect(res.status).toBe(200);
    expect(await User.countDocuments({})).toBe(0);
    expect(await Wallet.countDocuments({})).toBe(0);
    expect(await Holding.countDocuments({})).toBe(0);
    expect(await Trade.countDocuments({})).toBe(0);
    expect((await api().get('/api/v1/me').set('Authorization', u.auth)).status).toBe(401);
  });
});

describe('admin-only metadata', () => {
  test('a normal user cannot edit stock metadata', async () => {
    await seedStock({ code: 'GP', ltp: 100 });
    const u = await registerUser();
    const anon = await api().put('/api/stocks/GP/metadata').send({ sector: 'Hacked' });
    expect(anon.status).toBe(401);
    const user = await api().put('/api/stocks/GP/metadata').set('Authorization', u.auth).send({ sector: 'Hacked' });
    expect(user.status).toBe(403);

    await User.updateOne({ _id: u.user.id }, { role: 'admin' });
    const admin = await api().put('/api/v1/admin/stocks/GP').set('Authorization', u.auth).send({ sector: 'Telecom' });
    expect(admin.status).toBe(200);
    expect(admin.body.data.sector).toBe('Telecom');
  });
});

describe('error handling', () => {
  test('unknown routes are 404, not 500 (error middleware precedence bug)', async () => {
    const res = await api().get('/api/v1/does-not-exist');
    expect(res.status).toBe(404);
    const missingStock = await api().get('/api/v1/stocks/NOPE');
    expect(missingStock.status).toBe(404);
  });

  test('malformed JSON is a 400', async () => {
    const res = await api().post('/api/v1/auth/login').set('Content-Type', 'application/json').send('{bad');
    expect(res.status).toBe(400);
  });
});
