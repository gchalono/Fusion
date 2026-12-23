const { createApp } = require('./src/app');

const port = Number.parseInt(process.env.PORT || '3000', 10);
const app = createApp();

app.listen(port, () => {
  console.log(`Ledgerline listening on ${port}`);
});
