/**
 * AI 服务统一抽象层
 * 支持 Coze 和 Dify 两种后端，只需在 .env 中切换 AI_PROVIDER
 */
const axios = require('axios');

class AIService {
  constructor() {
    const provider = process.env.AI_PROVIDER || 'coze';
    if (provider === 'coze') {
      this.adapter = new CozeAdapter();
    } else if (provider === 'dify') {
      this.adapter = new DifyAdapter();
    } else {
      throw new Error(`不支持的 AI_PROVIDER: ${provider}，可选值: coze | dify`);
    }
  }

  /**
   * 发送对话消息，返回 AI 回复文本
   * @param {string} userMessage - 用户消息
   * @param {string} [conversationId] - 会话 ID，用于保持上下文
   * @returns {Promise<{ reply: string, conversationId: string }>}
   */
  async chat(userMessage, conversationId) {
    return this.adapter.chat(userMessage, conversationId);
  }
}

// ─── Coze 适配器 ───────────────────────────────────
class CozeAdapter {
  constructor() {
    this.baseURL = (process.env.COZE_API_BASE || 'https://api.coze.cn').replace(/\/$/, '');
    this.botId = process.env.COZE_BOT_ID;
    this.apiKey = process.env.COZE_API_KEY;
    this.validate('COZE_BOT_ID', this.botId);
    this.validate('COZE_API_KEY', this.apiKey);
  }

  validate(name, value) {
    if (!value || value.startsWith('your_')) {
      console.warn(`⚠ 环境变量 ${name} 未配置，请复制 server/.env.example → server/.env 并填写`);
    }
  }

  /**
   * Coze v3 API: POST /v3/chat（流式模式）
   * 文档: https://www.coze.cn/docs/developer_guides/chat_v3
   */
  async chat(userMessage, conversationId) {
    const payload = {
      bot_id: this.botId,
      user_id: 'recipe-user',
      stream: true,
      auto_save_history: true,
      additional_messages: [
        {
          role: 'user',
          content: userMessage,
          content_type: 'text',
        },
      ],
    };

    if (conversationId) {
      payload.conversation_id = conversationId;
    }

    const response = await axios.post(`${this.baseURL}/v3/chat`, payload, {
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      responseType: 'stream',
      timeout: 60000,
    });

    const result = await this.parseSSE(response.data);
    const newConversationId = result.conversationId || conversationId;

    return { reply: result.reply, conversationId: newConversationId };
  }

  /**
   * 解析 SSE 流式响应
   * 关注两种事件：
   * - conversation.message.delta  (type=answer, content 非空) → 追加内容
   * - conversation.chat.created  → 获取 conversation_id
   */
  parseSSE(stream) {
    return new Promise((resolve, reject) => {
      let reply = '';
      let conversationId = null;
      let buffer = '';

      stream.on('data', (chunk) => {
        buffer += chunk.toString();
        const lines = buffer.split('\n');
        // 最后一行可能不完整，保留
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (line.startsWith('data:')) {
            try {
              const jsonStr = line.slice(5).trim();
              if (jsonStr === '[DONE]') continue;

              const event = JSON.parse(jsonStr);

              // 获取 conversation_id
              if (event.conversation_id && !conversationId) {
                conversationId = event.conversation_id;
              }

              // 收集 type=answer 的消息 delta（content 非空）
              if (
                event.type === 'answer' &&
                event.role === 'assistant' &&
                event.content
              ) {
                reply += event.content;
              }
            } catch (_) {
              // 忽略解析失败的行
            }
          }
        }
      });

      stream.on('end', () => {
        if (!reply) {
          reply = '（未获取到回复，请检查 Bot 配置或 Bot 人设 Prompt 是否正确）';
        }
        resolve({ reply, conversationId });
      });

      stream.on('error', (err) => {
        reject(err);
      });
    });
  }
}

// ─── Dify 适配器 ───────────────────────────────────
class DifyAdapter {
  constructor() {
    this.baseURL = (process.env.DIFY_API_BASE || 'https://api.dify.ai').replace(/\/$/, '');
    this.apiKey = process.env.DIFY_API_KEY;
    this.validate('DIFY_API_KEY', this.apiKey);
  }

  validate(name, value) {
    if (!value || value.startsWith('your_')) {
      console.warn(`⚠ 环境变量 ${name} 未配置，请复制 server/.env.example → server/.env 并填写`);
    }
  }

  /**
   * Dify chat-messages API: POST /v1/chat-messages（流式 SSE 模式）
   * 兼容 Agent / Chatbot 应用
   */
  async chat(userMessage, conversationId) {
    const payload = {
      inputs: {},
      query: userMessage,
      response_mode: 'streaming',
      user: 'recipe-user',
    };

    if (conversationId) {
      payload.conversation_id = conversationId;
    }

    const response = await axios.post(`${this.baseURL}/v1/chat-messages`, payload, {
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      responseType: 'stream',
      timeout: 120000,
    });

    const result = await this.parseSSE(response.data);
    const newConversationId = result.conversationId || conversationId;

    return { reply: result.reply, conversationId: newConversationId };
  }

  /**
   * 解析 Dify SSE 流
   * 收集 event=message / event=agent_message 中的 answer 文本
   * 遇到 error / workflow_finished failed 事件时 reject
   */
  parseSSE(stream) {
    return new Promise((resolve, reject) => {
      let reply = '';
      let conversationId = null;
      let buffer = '';
      let errorMsg = null;

      stream.on('data', (chunk) => {
        buffer += chunk.toString();
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (line.startsWith('data:')) {
            try {
              const jsonStr = line.slice(5).trim();
              if (!jsonStr) continue;

              const event = JSON.parse(jsonStr);

              // 收集 conversation_id
              if (event.conversation_id && !conversationId) {
                conversationId = event.conversation_id;
              }

              // Dify 返回 error 事件
              if (event.event === 'error') {
                errorMsg = event.message || '未知 Dify 错误';
                return;
              }

              // workflow 执行失败
              if (event.event === 'workflow_finished' && event.data?.status === 'failed') {
                errorMsg = event.data?.error || 'Workflow 执行失败';
                return;
              }

              // 收集 answer 文本（message / agent_message 事件）
              const eventType = event.event || '';
              if ((eventType === 'message' || eventType === 'agent_message') && event.answer) {
                reply += event.answer;
              }
            } catch (_) {
              // 忽略解析失败的行
            }
          }
        }
      });

      stream.on('end', () => {
        if (errorMsg) {
          reject(new Error(`Dify 工作流执行失败：${errorMsg}`));
          return;
        }
        if (!reply) {
          reply = '（未获取到回复，请检查 Dify 应用配置）';
        }
        resolve({ reply, conversationId });
      });
          reply = '（未获取到回复，请检查 Dify 应用配置）';
        }
        resolve({ reply, conversationId });
      });

      stream.on('error', (err) => {
        reject(err);
      });
    });
  }
}

module.exports = new AIService();
