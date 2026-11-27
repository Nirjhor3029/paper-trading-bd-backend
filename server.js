const app = require('./src/app');
const connectDB = require('./src/config/database');
const config = require('./src/config');
const logger = require('./src/utils/logger');
const { startWorker, stopWorker } = require('./src/jobs/worker');

const PORT = config.port;

const startServer = async () => {
  try {
    await connectDB();

    const server = app.listen(PORT, () => {
      logger.info(`DSE Trading API running in ${config.env} mode on http://localhost:${PORT}`);
      logger.info(`Flutter app API: http://localhost:${PORT}/api/v1`);
    });

    if (config.worker.enabled) startWorker();

    const shutdown = (signal) => {
      logger.info(`${signal} received. Closing server...`);
      stopWorker();
      server.close(() => {
        logger.info('Server closed.');
        process.exit(0);
      });
      setTimeout(() => process.exit(1), 10000).unref();
    };
    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
  } catch (error) {
    logger.error(`Failed to start server: ${error.message}`);
    process.exit(1);
  }
};

startServer();
