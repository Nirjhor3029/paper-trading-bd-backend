# DSE Trading API v1

Base URL: `/api/v1`. Every response uses `{ success, message, data, meta?, timestamp }`.
Protected routes need `Authorization: Bearer <accessToken>`.

## Auth
| Method | Path | Body | Notes |
|---|---|---|---|
| POST | `/auth/register` | `name, email, password` | Returns `user, accessToken, refreshToken, expiresIn`. Wallet starts at ৳1,00,000. |
| POST | `/auth/login` | `email, password` | Same response. Rate limited (30 per 15 min per IP). |
| POST | `/auth/refresh` | `refreshToken` | Rotates the refresh token. Reusing an old one ends every session. |
| POST | `/auth/logout` | `refreshToken` | |
| POST | `/auth/google` | `idToken` | Needs `GOOGLE_CLIENT_IDS`; otherwise 501. |
| POST | `/auth/forgot-password` | `email` | Emails a 6-digit code. Never returned in the response. |
| POST | `/auth/reset-password` | `email, otp, password` | 5 wrong codes lock it. Logs out other sessions. |
| POST | `/auth/change-password` 🔒 | `currentPassword, newPassword` | |
| GET | `/me` 🔒 | | User and wallet. |
| PATCH | `/me` 🔒 | `name?, avatar?` | |
| DELETE | `/me` 🔒 | `password` | Deletes the account and all its data (Play Store requirement). |

## Market
| Method | Path | Notes |
|---|---|---|
| GET | `/market/status` | `isOpen`, `opensAt`, `closesAt` (Asia/Dhaka, Sun–Thu 10:00–14:30, holidays from `MARKET_HOLIDAYS`). |
| GET | `/market/summary` | Indices (DSEX, DSES, DS30), breadth, turnover, top gainers/losers/most active. |
| GET | `/stocks?q=&sector=&sort=code\|ltp\|change\|volume\|value\|trade&order=&filter=all\|gainers\|losers&limit=&offset=` | `meta.total`. |
| GET | `/stocks/sectors` | |
| GET | `/stocks/:code` | Quote plus 52-week range, 30-day average volume, DSE circuit limits, `inWatchlist` (with a token). |
| GET | `/stocks/:code/candles?range=1D\|1W\|1M\|3M\|6M\|1Y` | 1D uses intraday ticks from the scraper. |

## Trading 🔒
| Method | Path | Notes |
|---|---|---|
| POST | `/orders` | `stockCode, side: BUY\|SELL, quantity`. **No price**: the server fills at the latest LTP. Send `Idempotency-Key` to make retries safe. 201 filled, 202 queued (market closed), 400 not enough cash/shares. |
| GET | `/orders?status=` | |
| DELETE | `/orders/:id` | Cancels a PENDING order. |
| GET | `/trades?limit=&cursor=` | `meta.nextCursor`. |
| GET | `/portfolio` | Summary (cash, value, P&L, day P&L, rank), sector allocation, holdings. |
| POST | `/portfolio/reset` | `confirm: true`. Once per 30 days. |
| GET/POST/DELETE | `/watchlist`, `/watchlist/:code` | Returns the list with live quotes. |
| GET/POST/DELETE | `/alerts`, `/alerts/:id` | `stockCode, targetPrice, direction: ABOVE\|BELOW`. |
| GET | `/notifications`, POST `/notifications/read` | Filled queued orders and triggered alerts. |
| POST | `/devices` | `fcmToken, platform` (stored for push notifications). |
| GET | `/learn/progress`, PUT `/learn/progress/:lessonId` | `quizScore, quizTotal`. Returns streak and this week. |

## Leaderboard
| Method | Path | Notes |
|---|---|---|
| GET | `/leaderboard?period=week\|month\|all` | Ranked by return %. Rebuilt every 5 minutes. |
| GET | `/leaderboard/me?period=` 🔒 | Includes `total` and `nextRankReturnPct`. |

## Admin
`PUT /admin/stocks/:code` (role `admin`): `name, sector, isActive`.

## Money rules
- Fee: 0.5% of gross on buys and sells (`BROKERAGE_FEE_RATE`). One ledger row per trade with the fee on it.
- Average buy price includes the buy fee. Selling removes `avg × qty` from cost, so selling everything resets it.
- Every balance and share change is a conditional atomic update; with a replica set (Atlas) all writes of a trade commit together.
