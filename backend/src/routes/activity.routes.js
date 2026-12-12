const router = require('express').Router();
const { requireClient } = require('../middleware/client');
const { presence } = require('../services/admin-metrics');
const { query } = require('../services/db');
router.post('/heartbeat', requireClient, async (req, res) => {
  await presence(req);
  res.json({ success: true });
});
router.get('/announcement', async (req, res) => {
  const r = await query('SELECT message FROM caleb_announcement WHERE id=1');
  res.json({ success: true, message: r.rows[0]?.message || '' });
});
module.exports = router;
