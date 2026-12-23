# Ledgerline

Ledgerline is a small expense-tracking web app built with Node.js and the standard library only.

## Run

```bash
npm start
```

By default the server listens on port `3000`.

## Configuration

- `PORT` - port to listen on. Defaults to `3000`.
- `DATA_FILE` - path to the JSON file used for persistent storage. Defaults to `./data.json`.

Example:

```bash
PORT=4000 DATA_FILE=./ledgerline-data.json npm start
```
