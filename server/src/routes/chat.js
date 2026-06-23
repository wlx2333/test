const express = require('express');
const router = express.Router();
const aiService = require('../services/aiService');

/**
 * POST /api/chat
 * 发送消息给 AI，获取健康饮食建议与菜谱推荐
 */
router.post('/chat', async (req, res) => {
  try {
    const { message, conversationId } = req.body;

    if (!message || !message.trim()) {
      return res.status(400).json({ error: '消息不能为空' });
    }

    const result = await aiService.chat(message.trim(), conversationId || null);

    res.json({
      success: true,
      reply: result.reply,
      conversationId: result.conversationId,
    });
  } catch (err) {
    console.error('AI 服务请求失败:', err.response?.data || err.message);

    const status = err.response?.status || 500;
    const detail = err.response?.data?.msg || err.message;

    res.status(status).json({
      success: false,
      error: detail,
    });
  }
});

/**
 * GET /api/health
 * 健康检查
 */
router.get('/health', (req, res) => {
  res.json({ status: 'ok', provider: process.env.AI_PROVIDER || 'coze' });
});

module.exports = router;
