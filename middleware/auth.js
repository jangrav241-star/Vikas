const { getRolePermissions, getExtraAccess } = require('../config/accessMap');

function requireAuth(req, res, next) {
  const user = req.session && req.session.user;
  if (!user) {
    return res.status(401).json({ error: 'Not logged in' });
  }
  if (user.is_active === false) {
    return res.status(403).json({ error: 'This account is inactive.' });
  }
  const role = getRolePermissions(user);
  const extra = getExtraAccess(user.email);
  req.user = user;
  req.userRole = {
    ...role,
    tabs: Array.from(new Set([...role.tabs, ...extra.tabs])),
    data: Array.from(new Set([...role.data, ...extra.data]))
  };
  next();
}

function requireDataAccess(dataKey) {
  return (req, res, next) => {
    if (!req.userRole || !req.userRole.data.includes(dataKey)) {
      return res.status(403).json({
        error: `Your role (${req.userRole ? req.userRole.roleName : 'unknown'}) does not have access to "${dataKey}".`
      });
    }
    next();
  };
}

module.exports = { requireAuth, requireDataAccess };
