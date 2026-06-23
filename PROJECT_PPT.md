# 健康助手 — 项目技术介绍

> 一个基于 AI 的健康饮食助手，支持 Coze/Dify 双平台后端。

---

## 一、项目概述

**健康助手**是一个全栈 Web 应用，用户通过浏览器与 AI 对话。

- **前端**：原生 HTML/CSS/JS，无框架，单页应用
- **后端**：Python FastAPI
- **AI**：统一抽象接口，Coze / Dify 双平台热切换
- **数据**：MySQL + SQLAlchemy ORM
- **认证**：JWT + bcrypt

---

## 二、系统架构

```
浏览器 (前端)
    │  POST /api/chat  { message, conversationId }
    ▼
FastAPI 服务 (端口 8081)
    │
    ├─ AI_PROVIDER=coze ──► Coze API   (api.coze.cn/v3/chat)
    │
    └─ AI_PROVIDER=dify ──► Dify API   (api.dify.ai/v1/chat-messages)
    │
    ▼
MySQL 数据库（用户表 + 用户健康信息表）
```

---

## 三、前端技术

| 维度 | 技术选型 |
|------|----------|
| 页面结构 | HTML5 语义标签 |
| 样式方案 | 纯 CSS（CSS 变量 + Flexbox + 动画） |
| 交互逻辑 | 原生 JavaScript（ES6 模块模式） |
| 会话管理 | localStorage 多会话存储 |
| 认证 | JWT token 持久化，Bearer 鉴权 |
| 响应式 | 移动端适配（侧边栏自动收起） |

**特点**：
- 零依赖，无框架开销
- Markdown 实时渲染 AI 回复
- 快捷提问入口，一键发送
- 打字动画、消息入场动画

---

## 四、后端技术

| 维度 | 技术选型 |
|------|----------|
| Web 框架 | FastAPI（异步、自动 OpenAPI 文档） |
| 服务器 | Uvicorn（ASGI） |
| HTTP 客户端 | httpx（异步流式请求） |
| 数据库 ORM | SQLAlchemy 2.0 |
| 数据库驱动 | PyMySQL |
| 密码加密 | bcrypt |
| 身份认证 | JWT（python-jose） |
| 环境配置 | python-dotenv |

**项目结构**：

```
server/
├── main.py              # FastAPI 入口，路由注册，CORS 配置
├── auth.py              # JWT 签发/验证，bcrypt 密码哈希
├── database.py          # SQLAlchemy 引擎 & 会话工厂
├── models.py            # User / UserInfo ORM 模型
├── routers/
│   ├── auth.py          # 注册/登录/获取当前用户
│   ├── chat.py          # 聊天接口 & 健康检查
│   └── dify.py          # Dify 回调接口（用户信息同步）
└── services/
    └── ai_service.py    # AI 统一抽象层（Coze + Dify 适配器）
```

---

## 五、AI 双平台设计

通过 `.env` 中的 `AI_PROVIDER` 变量实现**零代码切换**：

```env
AI_PROVIDER=coze   # 或 dify
```

| 平台 | API 地址 | 特性 |
|------|----------|------|
| Coze（扣子） | api.coze.cn/v3/chat | 国内低延迟，Bot 编排 |
| Dify | api.dify.ai/v1/chat-messages | 自部署可控，Workflow 支持 |

**统一接口**：`AIService` 门面模式，`CozeAdapter` / `DifyAdapter` 均实现相同 `chat()` 方法，解析 SSE 流式响应。

---

## 六、数据与安全

| 层面 | 措施 |
|------|------|
| 传输安全 | JWT Bearer Token，7 天有效期 |
| 密码存储 | bcrypt 加盐哈希 |
| API 鉴权 | FastAPI Dependency 注入，401 拦截 |
| CORS | 全开放（可配置限制） |
| 数据库 | MySQL，连接池复用 |

**数据表**：

- `users` — 用户 ID、用户名、密码哈希、创建时间
- `userinfo` — 用户名、身高、体重（用于个性化饮食建议）

---

## 七、部署与配置

```bash
# 1. 安装依赖
cd server && pip install -r requirements.txt

# 2. 配置 .env
AI_PROVIDER=coze
COZE_BOT_ID=xxx
COZE_API_KEY=pat_xxx

# 3. 启动服务
python -m uvicorn main:app --host 0.0.0.0 --port 3000

# 4. 访问 http://localhost:3000
```

---

## 八、技术亮点总结

- 🔌 **平台无关**：AI 平台一键切换，新增平台只需添加 Adapter
- ⚡ **流式响应**：SSE 解析，降低首字延迟
- 🔐 **安全认证**：JWT + bcrypt 工业级方案
- 📱 **响应式设计**：移动端友好
- 🎨 **零前端依赖**：极简部署，一个 HTML 跑全站
- 🗄️ **ORM 抽象**：数据库无关，可切换 MySQL/PostgreSQL
