const { isSameOrigin } = require('./auth');

module.exports = function authRequest(req, res, next) {
  res.set('Cache-Control', 'no-store');
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (!isSameOrigin(req) || req.get('sec-fetch-site') === 'cross-site') {
    return res.status(403).json({ message: 'Please use the sign-in page on this site.' });
  }
  if (!req.is('application/json') && !(req.path === '/logout' && !req.headers['transfer-encoding'] && !Number(req.headers['content-length']))) {
    return res.status(415).json({ message: 'Use a JSON request.' });
  }
  next();
};
