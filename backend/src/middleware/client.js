const auth = require('../services/auth');
const { query } = require('../services/db');
const CLIENT_ID_PATTERN = /^[A-Za-z0-9-]{16,64}$/;
const requireClient = async (req, res, next) => {
  try {
    const id = req.get('x-client-id');
    if (!id || !CLIENT_ID_PATTERN.test(id))
      return res.status(400).json({ success: false, message: 'Missing or invalid client id' });
    req.guestId = id;
    const token = req.get('authorization')?.replace(/^Bearer /i, '');
    if (token) {
      req.user = await auth.resolve(token);
      if (!req.user)
        return res
          .status(401)
          .json({ success: false, message: 'Session expired. Please sign in again.' });
    }
    req.ownerId = req.user ? `account:${req.user.id}` : id;
    if (
      !req.user &&
      (await query('SELECT 1 FROM caleb_guest_claims WHERE guest_id=$1', [id])).rowCount
    )
      return res
        .status(401)
        .json({ success: false, message: 'Please sign in again.', code: 'LOGIN_REQUIRED' });
    next();
  } catch (e) {
    next(e);
  }
};
module.exports = { requireClient, CLIENT_ID_PATTERN };
