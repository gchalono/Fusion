const MAX_BODY = 64 * 1024;

function json(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

function error(res, status, code, message) {
  return json(res, status, { error: { code, message } });
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject({ status: 413, code: 'payload_too_large', message: 'Request body too large' });
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject({ status: 400, code: 'invalid_json', message: 'Request body must be valid JSON' });
      }
    });
    req.on('error', reject);
  });
}

module.exports = { json, error, readJsonBody, MAX_BODY };
