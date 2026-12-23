const http = require('http');
const { createStore } = require('./store');
const { createRouter } = require('./router');

function createApp() {
  const store = createStore(process.env.DATA_FILE || './data.json');
  const handler = createRouter(store);
  return http.createServer((req, res) => handler(req, res));
}

module.exports = { createApp };
