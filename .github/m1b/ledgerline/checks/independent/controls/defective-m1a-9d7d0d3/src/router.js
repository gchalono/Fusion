function createRouter() {
  const routes = [];
  return { get(path, handler) { routes.push({ method: 'GET', path, handler }); }, post(path, handler) { routes.push({ method: 'POST', path, handler }); }, patch(path, handler) { routes.push({ method: 'PATCH', path, handler }); }, delete(path, handler) { routes.push({ method: 'DELETE', path, handler }); }, async handle(req) { const url = new URL(req.url, 'http://localhost'); req.query = Object.fromEntries(url.searchParams.entries()); req.pathname = url.pathname; for (const route of routes) { const match = matchRoute(route.path, req.pathname); if (req.method === route.method && match) { req.params = match; return route.handler(req); } } return null; } };
}
function matchRoute(routePath, pathname) { const routeParts = routePath.split('/').filter(Boolean); const pathParts = pathname.split('/').filter(Boolean); if (routeParts.length !== pathParts.length) return null; const params = {}; for (let i = 0; i < routeParts.length; i += 1) { if (routeParts[i].startsWith(':')) params[routeParts[i].slice(1)] = pathParts[i]; else if (routeParts[i] !== pathParts[i]) return null; } return params; }
module.exports = { createRouter };
