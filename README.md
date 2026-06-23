

## 🚀 快速启动

### 1. 安装依赖

```bash
cd server
pip install -r requirements.txt
```

> 需要 Python 3.10+ 环境。

### 2. 配置 API Key

打开 `server/.env`，选择平台并填入对应密钥：

```env
# ── 选择后端平台 ──
AI_PROVIDER=coze          # coze 或 dify

# ── Coze 配置 ──
COZE_API_BASE=https://api.coze.cn
COZE_BOT_ID=1234567890    # 替换为你的 Bot ID
COZE_API_KEY=pat_xxxxxx   # 替换为你的 API Key

# ── Dify 配置 ──
# Dify API 基础地址（云服务填 https://api.dify.ai，自部署填你的域名）
# 注意：不要带 /v1 路径，程序会自动拼接
DIFY_API_BASE=https://api.dify.ai
DIFY_API_KEY=app-xxxxxx   # 替换为你的 API Key
```

> ⚠️ 至少配置一个平台的密钥，否则 AI 无法响应。

### 3. 启动服务

```bash
python -m uvicorn main:app --host 0.0.0.0 --port 3000
```

### 4. 打开浏览器

访问 **http://localhost:3000**

---

## 🔑 API Key 获取指南

### Coze（扣子）

1. 进入 [Coze 控制台](https://www.coze.cn)（国内）或 [coze.com](https://www.coze.com)（国际）
2. 创建一个 Bot，在 Bot 编辑页配置你的菜谱助手 Prompt
3. **获取 Bot ID**：Bot 编辑页 URL 中的数字 ID，或发布后从"API 和 SDK"页签查看
4. **获取 API Key**：左下角头像 → **个人设置** → **API Tokens** → 生成新 Token
5. 填入 `.env`：

```env
AI_PROVIDER=coze
COZE_BOT_ID=你的BotID
COZE_API_KEY=pat_你的Token
```

#### 推荐的 Coze Bot 人设 Prompt

```
你是一位热情、专业的家庭料理助手。你的任务是：

1. 根据用户提供的食材，推荐可做的菜品，并给出详细做法
2. 根据用户的口味/场景偏好（清淡、下饭、快手、宴客等），推荐合适的菜谱
3. 提供食材搭配建议，说明营养原理
4. 回答烹饪技巧问题（火候、调味、刀工等）

要求：
- 回复结构清晰：菜名 → 食材清单 → 步骤 → 小贴士
- 语言亲切，像一位有经验的长辈在教做菜
- 优先推荐家常菜，食材容易获取
- 每次推荐 1-3 道菜，避免堆砌过多
```

### Dify

1. 进入 [Dify 平台](https://cloud.dify.ai) 或你的私有部署地址
2. 创建应用 → 选择 **聊天助手** 类型
3. 在"编排"页面配置 Prompt（可参考上方 Coze Bot 人设）
4. 发布应用
5. 左侧菜单 → **API 访问** → 生成 **API 密钥**
6. 填入 `.env`：

```env
AI_PROVIDER=dify
DIFY_API_BASE=https://api.dify.ai    # 私有部署则填你的域名（不要带 /v1）
DIFY_API_KEY=app-你的密钥
```

---

## 🎨 前端使用说明

### 界面布局

```

### 快捷提问

左侧栏预设了 6 个常用场景，点击即可发送：


### 对话操作

- **发送消息**：输入文字后按 `Enter`，或点击 🍳 发送按钮
- **换行输入**：`Shift + Enter`
- **新建对话**：点击侧边栏底部「＋ 新建对话」按钮
- **切换历史**：点击侧边栏「对话历史」中的记录
- **收起侧边栏**：移动端自动收起，或点击侧边栏 ◀ 按钮

### 对话历史

- 自动保存在浏览器 `localStorage` 中
- 不依赖服务端数据库，清浏览器缓存会丢失
- 支持多会话，切换后 AI 上下文独立

---

## 🛠️ 技术架构

```
浏览器 (前端)
    │
    │ POST /api/chat  { message, conversationId }
    ▼
FastAPI 服务 (端口 3000)
    │
    ├─ AI_PROVIDER=coze ──► Coze API   (api.coze.cn/v3/chat)
    │
    └─ AI_PROVIDER=dify ──► Dify API   (api.dify.ai/v1/chat-messages)
```

- **前端**：原生 HTML/CSS/JS，无框架依赖
- **后端**：FastAPI / Express 双版本
- **AI 层**：统一抽象接口，切换平台只需改一个环境变量
- **会话管理**：前端 localStorage + AI 平台 conversationId

---

## 📡 API 接口文档

### POST /api/chat

发送消息给 AI，获取回复。

**请求**
```json
{
  "message": "鸡胸肉怎么做不柴？",
  "conversationId": "conv_abc123"
}
```

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| message | string | 是 | 用户消息内容 |
| conversationId | string | 否 | 会话 ID，首次对话不传，之后回传以保持上下文 |

**成功响应**
```json
{
  "success": true,
  "reply": "想让鸡胸肉不柴，有几个关键技巧：\n\n**1. 腌制是关键**...",
  "conversationId": "conv_abc123"
}
```

**错误响应**
```json
{
  "success": false,
  "error": "Bot 不存在或 API Key 无效"
}
```

### GET /api/health

健康检查，返回当前使用的 AI 平台。

```json
{
  "status": "ok",
  "provider": "coze"
}
```

---

## 🔧 扩展与自定义

### 切换 AI 平台

修改 `server/.env` 中 `AI_PROVIDER` 的值，重启服务即可：

```env
# 从 Coze 切到 Dify
AI_PROVIDER=dify
```

### 添加新平台

编辑 `server/services/ai_service.py`，参考 `CozeAdapter` 的结构添加新适配器：

```python
class NewPlatformAdapter:
    def __init__(self):
        self.api_key = os.getenv("NEW_PLATFORM_API_KEY", "")

    async def chat(self, user_message: str, conversation_id: str | None) -> dict[str, Any]:
        # 实现新平台的 API 调用
        # 返回 { "reply": "...", "conversationId": "..." }
        ...
```

然后在 `AIService` 构造方法中注册即可。

### 修改端口

`.env` 中设置：
```env
PORT=8080
```

### 修改前端主题色

编辑 `public/css/style.css`，搜索替换 CSS 变量：

```css
:root {
  --orange-500: #f97316;   /* 主色调 */
  --orange-600: #ea580c;   /* 深色调 */
  /* ... */
}
```

---

## ❓ 常见问题

### 1. 启动后显示"网络错误"

- 确认 `cd server && python -m uvicorn main:app --host 0.0.0.0 --port 3000` 已启动，终端有「健康助手 (FastAPI) started」字样
- 确认端口 3000 未被占用（可改 `.env` 中 `PORT`）

### 2. AI 回复"未获取到回复"

**Coze**：确认 Bot 已发布，且 API Key 有该 Bot 的访问权限

**Dify**：确认应用已发布，API 密钥状态为"启用"

### 3. Coze 国际版 vs 国内版

```env
# 国内用户
COZE_API_BASE=https://api.coze.cn

# 国际用户
COZE_API_BASE=https://api.coze.com
```

### 4. 对话历史不见了

对话历史存储在浏览器 localStorage 中。清除浏览器数据会导致丢失，建议重要的菜谱复制保存。

### 5. 如何让回复更精准？


---

## 📄 许可

MIT License. 自由使用和修改。
