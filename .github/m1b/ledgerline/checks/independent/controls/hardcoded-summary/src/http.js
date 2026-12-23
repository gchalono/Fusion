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
    let tooLarge = false;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (tooLarge) return;
      if (size > MAX_BODY) {
        tooLarge = true;
        chunks.length = 0;
        reject({ status: 413, code: 'payload_too_large', message: 'Request body too large' });
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) return;
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        const value = text ? JSON.parse(text) : {};
        if (value === null || typeof value !== 'object' || Array.isArray(value)) { reject({ status: 400, code: 'invalid_body', message: 'Request body must be a JSON object' }); return; }
        resolve(value);
      } catch {
        reject({ status: 400, code: 'invalid_json', message: 'Request body must be valid JSON' });
      }
    });
    req.on('error', reject);
  });
}

module.exports = { json, error, readJsonBody, MAX_BODY };
