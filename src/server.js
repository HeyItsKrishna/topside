'use strict';

const { createApp } = require('./app');

const port = Number.parseInt(process.env.PORT, 10) || 8080;
const host = '0.0.0.0';

const app = createApp();
app.listen(port, host, () => {
  console.log(`Topside listening on http://${host}:${port}`);
});
