function jsonResponse(statusCode, body) {
  return { send(res) { res.writeHead(statusCode, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); } };
}
function htmlResponse(statusCode, body) {
  return { send(res) { res.writeHead(statusCode, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(body); } };
}
function errorResponse(statusCode, code, message) { return jsonResponse(statusCode, { error: { code, message } }); }
function notFound(res) { errorResponse(404, 'not_found', 'Route not found').send(res); }
module.exports = { jsonResponse, htmlResponse, errorResponse, notFound };
