// The role comes from the authenticated database row, never from email, headers or the client.
function isAdmin(user) {
  return !!(
    user &&
    user.role === 'admin' &&
    !user.suspended_at &&
    (user.email_verified_at || user.google_sub)
  );
}
function requireAdmin(req, res, next) {
  if (!req.user) return res.status(401).json({ success: false, message: 'Sign in first.' });
  if (!isAdmin(req.user))
    return res.status(403).json({ success: false, message: 'Administrator access required.' });
  next();
}
module.exports = { isAdmin, requireAdmin };
