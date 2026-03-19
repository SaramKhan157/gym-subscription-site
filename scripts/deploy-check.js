require('dotenv').config();

if (!process.env.NODE_ENV) {
  process.env.NODE_ENV = 'production';
}

const mongoose = require('mongoose');
const { start, buildDeploymentReport } = require('../app');

(async () => {
  let server = null;

  try {
    server = await start(0);
  } catch (error) {
    console.error(`Startup check failed: ${error.message}`);
  }

  try {
    const report = await buildDeploymentReport();
    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) {
      process.exitCode = 1;
    }
  } finally {
    if (server && server.listening) {
      await new Promise((resolve) => server.close(resolve));
    }
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  }
})().catch((error) => {
  console.error(`Deploy check failed: ${error.message}`);
  process.exit(1);
});
