const express = require('express');
const { requireClient } = require('../middleware/client.js');
const {
  streamChat,
  listConversations,
  createConversation,
  getConversation,
  renameConversation,
  deleteConversation,
  getMemory,
  addMemoryItem,
  deleteMemoryItem,
  clearMemory,
  sendFeedback,
} = require('../controllers/ai.controller.js');

const router = express.Router();

const { query } = require('../services/db');
const { secret } = require('../services/auth');
const memory = require('../services/memory.service');
router.get('/shares/:token', async (req, res) => {
  const r = await query('SELECT snapshot FROM caleb_shares WHERE token=$1', [req.params.token]);
  if (!r.rowCount)
    return res.status(404).json({ success: false, message: 'Shared chat unavailable.' });
  res.json({ success: true, conversation: r.rows[0].snapshot });
});
router.use(requireClient);
router.post('/conversations/:id/share', async (req, res) => {
  if (!req.user)
    return res
      .status(401)
      .json({ success: false, code: 'LOGIN_REQUIRED', message: 'Sign in to share chats.' });
  const c = await memory.getConversation(req.ownerId, req.params.id);
  if (!c) return res.status(404).json({ success: false, message: 'Chat not found' });
  const token = secret();
  const snapshot = {
    title: c.title,
    messages: c.messages.map(({ role, text }) => ({ role, text })),
  };
  await query(
    'INSERT INTO caleb_shares(token,conversation_id,owner_id,snapshot) VALUES($1,$2,$3,$4)',
    [token, c.id, req.ownerId, JSON.stringify(snapshot)]
  );
  res.json({ success: true, token });
});
router.delete('/conversations/:id/share', async (req, res) => {
  await query('DELETE FROM caleb_shares WHERE conversation_id=$1 AND owner_id=$2', [
    req.params.id,
    req.ownerId,
  ]);
  res.json({ success: true });
});

const { limit, oneStream } = require('../middleware/security');
router.post(
  '/chat/stream',
  limit('chat-ip', 60, 600),
  limit('chat-owner', 20, 600, (req) => req.ownerId),
  (req, res, next) => {
    if (
      process.env.REQUIRE_VERIFIED_EMAIL === 'true' &&
      req.user &&
      !req.user.email_verified_at &&
      !req.user.google_sub
    )
      return res.status(403).json({
        success: false,
        code: 'EMAIL_VERIFICATION_REQUIRED',
        message: 'Verify your email in Account settings before sending messages.',
      });
    next();
  },
  oneStream(streamChat)
);

router.get('/conversations', listConversations);
router.post('/conversations', createConversation);
router.get('/conversations/:id', getConversation);
router.patch('/conversations/:id', renameConversation);
router.delete('/conversations/:id', deleteConversation);

router.get('/memory', getMemory);
router.post('/memory', addMemoryItem);
router.delete('/memory/:id', deleteMemoryItem);
router.delete('/memory', clearMemory);

router.post('/feedback', sendFeedback);

module.exports = router;
