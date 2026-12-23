const { createApp } = require('./src/app');
const port = Number(process.env.PORT || 3000);
const dataFile = process.env.DATA_FILE || './data.json';
createApp({ dataFile }).listen(port);
