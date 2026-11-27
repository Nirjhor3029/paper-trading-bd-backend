const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const config = require('./config');
const stockRoutes = require('./routes/stockRoutes');
const authRoutes = require('./routes/authRoutes');
const tradeRoutes = require('./routes/tradeRoutes');
const watchlistRoutes = require('./routes/watchlistRoutes');
const leaderboardRoutes = require('./routes/leaderboardRoutes');
const v1Routes = require('./routes/v1');
const { notFound, errorHandler } = require('./middlewares/errorMiddleware');

const app = express();

// Behind Render/Railway/Nginx the client IP comes from X-Forwarded-For (needed by the rate limiter).
app.set('trust proxy', 1);

app.use(helmet());
app.use(cors({ origin: config.cors.origin }));
app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: false }));

if (config.env === 'development') {
  app.use(morgan('dev'));
}

// Current API used by the Flutter app
app.use('/api/v1', v1Routes);

// Legacy API used by the old React Native app (kept until it is retired)
app.use('/api', stockRoutes);
app.use('/api', authRoutes);
app.use('/api', tradeRoutes);
app.use('/api', watchlistRoutes);
app.use('/api', leaderboardRoutes);

app.get('/', (req, res) => {
  res.json({
    message: 'DSE Trading Backend API',
    version: '1.0.0',
    status: 'running',
    docs: '/api/v1',
  });
});

app.use(notFound);
app.use(errorHandler);

module.exports = app;
