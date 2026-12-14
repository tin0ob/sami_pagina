'use strict';

const path = require('node:path');
const { createApp } = require('./src/app');

try {
  // Handy for local runs; Docker passes real environment variables instead.
  process.loadEnvFile(path.join(__dirname, '.env'));
} catch (_) {
  // No .env file: use defaults / process environment.
}

async function main() {
  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || '0.0.0.0';
  const instance = createApp();
  await instance.ready();

  const server = instance.app.listen(port, host, () => {
    console.log(`Samuel portfolio listening on http://${host}:${port}`);
    console.log(`Admin: http://${host}:${port}/admin`);
    console.log(`CV PDF: http://${host}:${port}/portfolio.pdf`);
  });

  const shutdown = (signal) => {
    console.log(`\n${signal} received, shutting down.`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((error) => {
  console.error('Failed to start:', error);
  process.exit(1);
});
