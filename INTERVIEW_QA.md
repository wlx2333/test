# 健康助手项目 — 面试题参考答案

> 基于 `D:\heima` 项目代码（FastAPI + Coze/Dify 双 AI 平台 + 原生前端）

---

## 一、后端 / Python

### 1. 设计模式题

**问题**：如果要新增一个「通义千问」平台的适配器，你需要改动哪些文件？这个设计用到了什么设计原则？有没有更好的方式让新增平台时连 `AIService.__init__` 都不用改？

**答案**：

**需要改动的文件**：

| 文件 | 改动内容 |
|------|----------|
| `server/services/ai_service.py` | 新增 `TongyiAdapter` 类 + 在 `AIService.__init__` 的 if-else 中添加分支 |
| `server/.env` | 新增通义千问相关配置项（API Key、Endpoint 等） |
| `README.md` | 更新文档中的平台配置说明 |

**运用的设计原则**：
- **策略模式（Strategy Pattern）**：`CozeAdapter` / `DifyAdapter` 是具体策略，`AIService` 是上下文
- **开闭原则（OCP）**：对扩展开放（新增 Adapter），对修改部分开放（但 `AIService.__init__` 仍需改动）
- **依赖倒置（DIP）**：`AIService` 依赖抽象接口（`chat()` 方法签名）而非具体实现

**更好的方式 — 让 `AIService.__init__` 不用改**：

```python
# 方案一：注册表模式（Registry Pattern）
_registry: dict[str, type] = {}

def register_adapter(name: str):
    """装饰器：将适配器类注册到全局表中"""
    def decorator(cls):
        _registry[name] = cls
        return cls
    return decorator

@register_adapter("coze")
class CozeAdapter: ...

@register_adapter("dify")
class DifyAdapter: ...

@register_adapter("tongyi")    # ← 新增平台只加这一个装饰器
class TongyiAdapter: ...

class AIService:
    def __init__(self):
        provider = os.getenv("AI_PROVIDER", "coze")
        cls = _registry.get(provider)
        if cls is None:
            raise ValueError(f"不支持的 AI_PROVIDER: {provider}")
        self.adapter = cls()
```

```python
# 方案二：pkgutil 自动发现（类似 Django 的 AppConfig）
# 扫描 services/adapters/ 目录下的所有 .py 文件，自动导入
# 每个 Adapter 文件自注册到全局 registry 即可
```

---

### 2. 异步与流式解析题

**问题**：

- `response.aiter_lines()` 和 `response.iter_lines()` 有什么区别？为什么这里用 async 版本？
- 如果 SSE 数据中一条 event 的 data 被拆成了多个 chunk，当前代码能正确处理吗？如果不能，该怎么修？

**答案**：

**`aiter_lines()` vs `iter_lines()`**：

| | `aiter_lines()` | `iter_lines()` |
|---|---|---|
| 类型 | 异步迭代器（`__aiter__`） | 同步迭代器（`__iter__`） |
| 阻塞 | 不阻塞事件循环，await 时让出控制权 | 会阻塞当前线程 |
| 适用场景 | FastAPI 异步路由（`async def`） | 同步函数 / 多线程 |

FastAPI 的 `async def` 路由跑在 asyncio 事件循环里。如果用 `iter_lines()`（同步阻塞 IO），在读取网络数据时会卡住整个事件循环，导致其他请求无法处理。使用 `aiter_lines()` 确保在等待网络 IO 时，事件循环可以去服务其他请求。

**SSE 断帧问题**：

当前代码 **不能正确**处理一条 event 跨多个 chunk 的情况。问题出在：

```python
async for line in response.aiter_lines():
    if not line.startswith("data:"):
        continue
    json_str = line[5:].strip()
    event = json.loads(json_str)   # ← 假设一行 = 一条完整 JSON
```

如果 TCP 传输中一个 JSON 被拆成两包：
```
data: {"type":"answer","conte    ← chunk 1
nt":"你好"}                       ← chunk 2（没有 "data:" 前缀！）
```
chunk 2 不以 `data:` 开头，会被直接丢弃，导致数据丢失或 JSON 解析失败。

**修复方案**：

```python
async def _parse_sse(self, response: httpx.Response) -> tuple[str, str | None]:
    reply_parts: list[str] = []
    conversation_id: str | None = None
    buffer = ""  # ← 关键：缓冲区拼接断帧

    async for chunk in response.aiter_bytes():
        buffer += chunk.decode("utf-8", errors="replace")
        # 按换行分割，保留最后一行（可能不完整）在 buffer 中
        *complete_lines, buffer = buffer.split("\n")

        for line in complete_lines:
            if not line.startswith("data:"):
                continue
            json_str = line[5:].strip()
            if json_str == "[DONE]":
                continue
            try:
                event = json.loads(json_str)
            except json.JSONDecodeError:
                continue
            # ... 处理 event（逻辑不变）

    # 处理最后可能残留的一行
    if buffer.startswith("data:"):
        json_str = buffer[5:].strip()
        if json_str and json_str != "[DONE]":
            try:
                event = json.loads(json_str)
                # ... 处理 event
            except json.JSONDecodeError:
                pass

    return "".join(reply_parts), conversation_id
```

核心思路：**用 byte buffer + 换行符切分**，而非依赖 `aiter_lines()` 的「一行 = 一个完整事件」假设。

---

### 3. JWT 鉴权题

**问题**：

- `Depends` 在这里的作用是什么？依赖注入的执行顺序是怎样的？
- 这段代码每次请求都会查一次数据库，如果 QPS 很高，你会如何优化？请给出具体方案。
- `int(payload.get("sub", ""))` 如果 `sub` 为空字符串会怎样？这是一个潜在 bug 吗？

**答案**：

**`Depends` 的作用和执行顺序**：

`Depends` 是 FastAPI 的依赖注入机制。当路由函数声明了 `user: User = Depends(get_current_user)` 时，FastAPI 在每次请求进入路由前，自动调用 `get_current_user`，并将返回值注入 `user` 参数。

执行顺序（洋葱模型）：
```
请求进入
  → CORS 中间件
    → Depends(_bearer)          # 从请求头提取 Authorization
      → Depends(get_db)          # 创建数据库会话
        → get_current_user()     # 验证 token + 查用户
          → 路由函数体（如 chat()）
        → 退出路由
      → get_db finally: close()  # 关闭数据库会话
    → 响应返回
```

**高 QPS 下的优化方案**：

每次请求都 `db.query(User).filter(...)` 是一个磁盘 IO，QPS 高时数据库压力大。优化手段：

```python
# 方案一：把必要信息编码进 JWT payload（推荐，零查库）
def create_token(user_id: int, username: str) -> str:
    payload = {
        "sub": str(user_id),
        "username": username,        # ← 用户名直接进 JWT
        "exp": datetime.utcnow() + timedelta(days=7),
    }
    return jwt.encode(payload, JWT_SECRET, algorithm=JWT_ALGORITHM)

def get_current_user_no_db(credentials=Depends(_bearer)) -> dict:
    """不查库版本：直接从 JWT 提取信息"""
    payload = verify_token(credentials.credentials)
    return {"id": int(payload["sub"]), "username": payload["username"]}

# 缺点：token 签发后直到过期，期间用户被删除/禁用不会立即生效
# 折中方案：加 Redis 缓存黑名单

# 方案二：Redis 缓存（适合需要实时校验的场景）
import redis
r = redis.Redis()

def get_current_user_with_cache(credentials=Depends(_bearer)):
    payload = verify_token(credentials.credentials)
    user_id = payload["sub"]
    # 先查 Redis
    cached = r.get(f"user:{user_id}")
    if cached:
        return json.loads(cached)
    # 未命中再查数据库
    user = db.query(User).filter(User.id == int(user_id)).first()
    r.setex(f"user:{user_id}", 300, json.dumps({"id": user.id, ...}))
    return user

# 方案三：对关键字段加数据库索引
# CREATE INDEX idx_users_id ON users(id);  -- primary key 已有索引，所以其实还好
```

**`int(payload.get("sub", ""))` 的潜在 bug**：

如果 `sub` 为空字符串 `""`：

```python
int("")   # → ValueError: invalid literal for int() with base 10: ''
```

当前代码中，JWT 签发时 `sub` 一定存在且是 `str(user_id)`，正常不会为空。但如果：
- 有人伪造了一个 `sub: ""` 的 JWT
- 或者未来改了签发逻辑忘了设 `sub`

就会报 `ValueError`，被全局异常处理器捕获返回 500，而不是 401「token 无效」。

**修复**：

```python
sub = payload.get("sub")
if not sub:
    raise HTTPException(status_code=401, detail="token 格式错误")
user_id = int(sub)
```

---

## 二、前端 / JavaScript

### 4. 前端安全题

**问题**：

- 这个做法能否防御 XSS 攻击？为什么？
- 如果一个恶意用户输入 `**<script>alert(1)</script>**`，最终渲染的 DOM 是什么？`<script>` 会被执行吗？
- `innerHTML` 赋值和直接操作 DOM 节点的安全性有什么区别？

**答案**：

**能否防御 XSS**：

**能。** 关键在于 `escapeHtml(text)` 在 markdown 转换 **之前** 执行，把 HTML 特殊字符都转义了：

```
输入：**<script>alert(1)</script>**
↓ escapeHtml
转义后：**&lt;script&gt;alert(1)&lt;/script&gt;**
↓ markdown 转换（匹配 **...**）
最终：<strong>&lt;script&gt;alert(1)&lt;/script&gt;</strong>
```

**恶意输入的渲染结果**：

```html
<p><strong>&lt;script&gt;alert(1)&lt;/script&gt;</strong></p>
```

页面显示的是加粗的 **`<script>alert(1)</script>`** 文字，`<script>` 标签**不会被执行**。因为：
- 通过 `innerHTML` 插入的纯文本 `<script>` 标签不会触发执行（浏览器安全机制）
- 这里连 `<` 和 `>` 都被转义了，浏览器根本不认为它是标签

**`innerHTML` vs DOM API 的安全性**：

| | `innerHTML` | `textContent` / `createTextNode` |
|---|---|---|
| HTML 解析 | 会解析并渲染 HTML 标签 | 所有内容当纯文本处理 |
| 安全风险 | 如果内容是用户输入且未转义 → XSS | 天然免疫 XSS |
| 事件处理器 | `onclick`、`onerror` 等会被绑定 | 不存在事件绑定 |

关键规则：**永远不要用未转义的用户输入拼接 `innerHTML`**。如果需要插入富文本，必须先用 `escapeHtml` 或使用浏览器的 `Sanitizer API`。

```javascript
// ❌ 危险
div.innerHTML = userInput;

// ✅ 安全
div.innerHTML = escapeHtml(userInput);

// ✅ 更安全 — 纯文本不用 innerHTML
div.textContent = userInput;
```

当前代码还有一个隐患：`escapeHtml` 只转义了 `& < > "`，但 `'`（单引号）没转义。在某些场景（如属性值用单引号包裹）可能导致问题，建议加上：

```javascript
function escapeHtml(str) {
    const map = {
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',    // ← 补充
    };
    return str.replace(/[&<>"']/g, (c) => map[c]);
}
```

---

### 5. 会话管理题

**问题**：

- 当前切换会话时，原有的消息 DOM 被完全清空。如果用户切回去，之前的聊天记录还能看到吗？这个体验是否符合用户预期？你会如何改进？
- `localStorage` 的容量限制是多少？如果用户对话非常多，可能出现什么问题？
- 现在 `conversationId` 由 AI 平台返回。如果用户在 A 会话中发消息后立即切换到 B 会话，A 会话的 AI 回复到达时会发生什么？

**答案**：

**切换会话后记录丢失**：

当前代码 `switchSession()` 做了 `messages.forEach(m => m.remove())`，**清空了 DOM 中的所有消息**。但消息**从未被持久化**——`sessions` 数组只存了 `{ id, title, conversationId }`，不存聊天内容。

所以切到 B 再切回 A → **看不到 A 的聊天记录**。这不符合用户预期（类似微信的体验）。

**改进方案**：

```javascript
// 1. 数据结构改造：每条 session 存储消息列表
function createNewSession() {
    const session = {
        id: 's_' + Date.now(),
        title: '新对话',
        conversationId: null,
        messages: [],              // ← 新增：存储 { role, content }
        createdAt: new Date().toISOString(),
    };
    sessions.unshift(session);
    // ...
}

// 2. 发送消息后保存到 session
function saveMessage(role, content) {
    const session = sessions.find(s => s.id === activeSessionId);
    if (session) {
        session.messages.push({ role, content, time: Date.now() });
        saveSessions();
    }
}

// 3. 切换会话时从 session.messages 恢复
function switchSession(sessionId) {
    // ... 清空 DOM
    const session = sessions.find(s => s.id === sessionId);
    if (session) {
        session.messages.forEach(m => renderMessage(m.role, m.content));
    }
    renderHistory();
}
```

**`localStorage` 容量限制**：

| 浏览器 | 限制 |
|--------|------|
| Chrome / Edge | 每个域名 5–10 MB |
| Firefox | 每个域名 10 MB |
| Safari | 每个域名 5 MB |

如果聊天记录很多（长文本 + 多个会话），可能接近 5MB 上限。超出时 `setItem` 会抛 `QuotaExceededError`。当前代码 `saveSessions` 没有 try-catch，写入失败会静默丢失。

**改进**：超过阈值时清理最旧会话的消息体，或提示用户导出数据。

**竞态问题**：

用户在 A 会话发消息后立即切换到 B 会话：

```javascript
// 用户发消息时 activeSessionId = A
async function sendMessage(msg) {
    // ...发送请求（异步，还没返回）
    const res = await authFetch('/api/chat', { body: ... });
    // ↑ 这期间用户点了 B 会话，activeSessionId 变成了 B
    const data = await res.json();
    // 下面这行把 A 会话的 AI 回复更新到了 B 的 conversationId
    const session = sessions.find(s => s.id === activeSessionId);  // ← 现在是 B！
    session.conversationId = data.conversationId;  // B 的 conversationId 被覆盖
}
```

**修复**：在发请求前捕获 `sessionId`，回调时校验：

```javascript
async function sendMessage(msg) {
    const capturedSessionId = activeSessionId;  // ← 捕获
    const res = await authFetch('/api/chat', ...);
    // 校验是否仍在同一会话
    const session = sessions.find(s => s.id === capturedSessionId);
    if (session) {  // ← 用捕获的 ID 更新
        session.conversationId = data.conversationId;
    }
}
```

---

## 三、架构设计题

### 6. 系统设计题

**问题**：

- 这个系统有一个明显的「单点问题」：AI 回复完全依赖第三方平台。如果 Coze/Dify 挂了，系统就不可用。你会如何设计一个降级方案？
- 当前请求链路是：用户发消息 → FastAPI 转发给 AI → AI 流式返回 → FastAPI 逐块转给前端。如果 AI 生成回复需要 30 秒，当有 100 个并发用户时，这可能带来什么问题？有什么优化方案？
- 如果要给这个系统加上「AI 回复的历史消息持久化到数据库」功能，你会在哪些地方做修改？为什么当前选择不存服务端而只存前端 `localStorage`？

**答案**：

**降级方案**：

```
用户 → FastAPI
         ├─→ 主平台 (Coze/Dify)      ← 正常路径
         ├─→ 备用平台（另一个 AI）     ← 自动 fallback
         ├─→ 本地缓存（常见问题 + 预生成答案） ← 极端降级
         └─→ 兜底话术                  ← 所有平台都不可用
```

具体实现（在 `AIService.chat` 或路由层）：

```python
# services/ai_service.py
class AIServiceWithFallback:
    def __init__(self):
        self.primary = CozeAdapter()       # 主
        self.secondary = DifyAdapter()     # 备
        self.cache = LocalCache()          # 本地缓存

    async def chat(self, user_message: str, conversation_id: str | None):
        # Level 1: 主平台
        try:
            return await self.primary.chat(user_message, conversation_id)
        except Exception:
            pass  # 吞掉异常，尝试下一级

        # Level 2: 备用平台
        try:
            return await self.secondary.chat(user_message, conversation_id)
        except Exception:
            pass  # 再降级

        # Level 3: 本地缓存（基于相似问题匹配）
        cached = self.cache.search(user_message)
        if cached:
            return {"reply": cached, "conversationId": conversation_id}

        # Level 4: 兜底
        return {
            "reply": "抱歉，AI 服务暂时不可用，请稍后再试。",
            "conversationId": conversation_id,
        }
```

**100 并发用户 + 30s AI 生成时间**：

FastAPI（Uvicorn）默认工作线程数有限（通常等于 CPU 核数）。每个请求在等待 AI 流式返回时持续占用一个连接。100 个请求 × 30 秒 = 大量长连接：

- **连接耗尽**：达到 Uvicorn 最大并发连接数上限
- **内存压力**：每个连接维持 httpx 流 + 缓冲区
- **雪崩**：如果 AI 平台响应变慢（比如 P99 = 60s），连接堆积加剧

优化方案：

```python
# 方案一：增加 Uvicorn worker 数 + 调整连接池
# uvicorn main:app --workers 4 --limit-max-connections 500

# 方案二：WebSocket 替代普通 HTTP（更适合流式场景）
@router.websocket("/ws/chat")
async def ws_chat(websocket: WebSocket):
    await websocket.accept()
    async for msg_text in websocket.iter_text():
        service = get_ai_service()
        async for chunk in service.chat_streaming(msg_text):
            await websocket.send_text(chunk)

# 方案三：异步任务队列（Celery / ARQ）
# 前端发请求 → FastAPI 返回 task_id → 后台 worker 处理
# → 前端轮询 / WebSocket 获取结果
# 好处：不占用 FastAPI 连接，worker 可以横向扩展

# 方案四：SSE（Server-Sent Events）
# 前端用 EventSource 连接，后端用 StreamingResponse
from fastapi.responses import StreamingResponse

@router.post("/chat/stream")
async def chat_stream(req: ChatRequest):
    async def generate():
        async for chunk in ai_service.chat_stream(req.message):
            yield f"data: {json.dumps(chunk)}\n\n"
    return StreamingResponse(generate(), media_type="text/event-stream")
```

**消息持久化到数据库的改造点**：

| 层次 | 改动 |
|------|------|
| 数据库 | 新建 `messages` 表（id, session_id, user_id, role, content, created_at） |
| `models.py` | 新增 `Message` ORM 模型 |
| `routers/chat.py` | 每次 chat 调用后，把用户消息和 AI 回复写入 messages 表 |
| `routers/chat.py` | 新增 `GET /api/sessions/{id}/messages` 接口，返回历史消息 |
| 前端 `app.js` | `switchSession` 时从后端拉取消息，而不仅仅是本地 DOM 操作 |

**为什么不存服务端而只存 localStorage**：

1. **简化部署**：不需要数据库就能跑（会话存储零依赖）
2. **隐私考虑**：聊天记录不经过服务器，减轻数据合规负担
3. **MVP 阶段**：快速上线验证想法，而非过度工程化
4. **代价**：跨设备不同步、清缓存丢失、无法做数据分析

---

## 四、数据库 / SQL 题

### 7. SQL 注入与 ORM 混合使用题

**问题**：

- 这里使用了原生 SQL（`text()`），而不是 SQLAlchemy ORM。为什么这个场景用原生 SQL 而不是 ORM？这样写安全吗？
- `ON DUPLICATE KEY UPDATE` 是 MySQL 专有语法。如果将来要切换到 PostgreSQL，这行 SQL 需要怎么改？
- `COALESCE(VALUES(height), userinfo.height)` 这行语法的意图是什么？

**答案**：

**为什么用原生 SQL 而不是 ORM**：

这个场景是 **upsert**（insert or update），SQLAlchemy ORM 的 `merge()` 或 `session.add()` + `session.merge()` 虽然能做 upsert，但：

1. ORM 的 upsert 需要先 SELECT 再决定 INSERT 还是 UPDATE（两次数据库往返），而原生 `INSERT ... ON DUPLICATE KEY UPDATE` 只需要一次
2. `COALESCE(VALUES(height), userinfo.height)` 这种「传了才更新，没传保留原值」的条件更新逻辑，ORM 表达起来很啰嗦

**安全性分析**：**安全。** 使用了参数化查询（`:username` 占位符 + 参数字典），SQLAlchemy 的 `text()` 配合参数绑定会做转义，不存在 SQL 注入风险。

```python
# 参数化查询 — 安全 ✅
db.execute(text("... WHERE username = :username"), {"username": req.username})

# 字符串拼接 — 危险 ❌
db.execute(text(f"... WHERE username = '{req.username}'"))
```

**迁移到 PostgreSQL**：

```sql
-- MySQL (当前)
INSERT INTO userinfo (username, height, weight)
VALUES (:username, :height, :weight)
ON DUPLICATE KEY UPDATE
    height = COALESCE(VALUES(height), userinfo.height),
    weight = COALESCE(VALUES(weight), userinfo.weight);

-- PostgreSQL 等价写法
INSERT INTO userinfo (username, height, weight)
VALUES (:username, :height, :weight)
ON CONFLICT (username) DO UPDATE SET
    height = COALESCE(EXCLUDED.height, userinfo.height),
    weight = COALESCE(EXCLUDED.weight, userinfo.weight);
```

| MySQL | PostgreSQL | 含义 |
|-------|-----------|------|
| `ON DUPLICATE KEY UPDATE` | `ON CONFLICT (pk) DO UPDATE SET` | 主键冲突时更新 |
| `VALUES(col)` | `EXCLUDED.col` | INSERT 语句中传入的新值 |

**更好的跨数据库写法**（SQLAlchemy 方言）：

```python
from sqlalchemy.dialects.mysql import insert as mysql_insert

stmt = mysql_insert(UserInfo).values(username=..., height=..., weight=...)
stmt = stmt.on_duplicate_key_update(
    height=func.coalesce(stmt.inserted.height, UserInfo.height),
    weight=func.coalesce(stmt.inserted.weight, UserInfo.weight),
)
```

不过这样写就绑定了 MySQL，如果要跨数据库兼容，建议用 ORM 的 `merge()` 或引入 SQLAlchemy 2.0 的 `insert().on_conflict_do_update()`（通用 upsert 语法）。

**`COALESCE(VALUES(height), userinfo.height)` 的意图**：

这是一个「**传了更新，没传保留原值**」的语义：

- 如果请求中 `height` 有值（非 NULL） → 用新值更新
- 如果请求中 `height` 为 NULL → `COALESCE(NULL, 原值)` = 原值，即不动这个字段

这样 Dify 可以只传 `height` 或只传 `weight`，不影响另一个字段。

---

## 五、综合开放题

### 8. 代码缺陷发现题

通读整个项目后，发现以下问题和改进建议：

---

**缺陷 1：`.env` 文件包含真实 API Key 且被追踪（安全隐患 — 严重）**

```env
# server/.env 第 14 行
COZE_API_KEY=pat_j8XW9UmTZigE4L64b7I4dm24kZqgtrkrO7hKA7kqMCE7BE04RUNKc2cIxc6kPK69
# 第 23 行
DIFY_API_KEY=app-uMbwZzwV0skpQf5vvuc7jRZz
# 第 35 行
DATABASE_URL=mysql+pymysql://admin:Z30ed_kDS~@localhost:3306/health_assistant
```

如果代码推送到公开仓库，**API Key 和数据库密码立刻泄露**。

**修复**：

```bash
# 1. 立即在 Coze/Dify 后台吊销这些 Key，重新生成
# 2. 确认 .gitignore 中有 .env
echo ".env" >> .gitignore
# 3. 如果已经提交过，清理 git 历史
git filter-branch --force --index-filter \
  "git rm --cached --ignore-unmatch server/.env" \
  --prune-empty --tag-name-filter cat -- --all
# 4. 创建 .env.example 模板文件（不含真实值）供团队成员参考
```

---

**缺陷 2：`JWT_SECRET` 使用默认值（安全隐患 — 中等）**

```python
# auth.py 第 36 行
JWT_SECRET = os.getenv("JWT_SECRET", "your_jwt_secret_key_change_me")
```

默认值 `"your_jwt_secret_key_change_me"` 如果开发者忘记在 `.env` 中覆盖，所有 JWT 都可以被任何人伪造。

**修复**：

```python
JWT_SECRET = os.getenv("JWT_SECRET")
if not JWT_SECRET:
    raise RuntimeError("JWT_SECRET 未设置，请在 .env 中配置一个随机长字符串")

# 生成建议：python -c "import secrets; print(secrets.token_urlsafe(32))"
```

---

**缺陷 3：`datetime.utcnow()` 已废弃（代码规范问题 — 轻微）**

```python
# auth.py 第 43 行
expire = datetime.utcnow() + timedelta(days=JWT_EXPIRE_DAYS)
```

Python 3.12+ 中 `datetime.utcnow()` 标记为 deprecated，推荐使用时区感知的时间：

```python
from datetime import datetime, timezone

expire = datetime.now(timezone.utc) + timedelta(days=JWT_EXPIRE_DAYS)
```

---

**缺陷 4：全局异常处理器吞掉了异常细节（可观测性问题 — 中等）**

```python
# main.py 第 39–44 行
@app.exception_handler(Exception)
async def global_exception_handler(_request: Request, exc: Exception):
    return JSONResponse(
        status_code=500,
        content={"success": False, "error": str(exc)},
    )
```

问题：
1. **没有日志**：异常被静默吞掉，排查问题无从下手
2. **生产环境不应该暴露 `str(exc)`**：可能泄露数据库结构、文件路径等敏感信息

**修复**：

```python
import logging
import traceback

logger = logging.getLogger(__name__)

@app.exception_handler(Exception)
async def global_exception_handler(_request: Request, exc: Exception):
    logger.error(f"Unhandled exception: {exc}\n{traceback.format_exc()}")
    # 生产环境返回通用错误消息
    is_dev = os.getenv("ENV", "production") == "development"
    return JSONResponse(
        status_code=500,
        content={
            "success": False,
            "error": str(exc) if is_dev else "服务器内部错误，请稍后重试",
        },
    )
```

---

**缺陷 5：前端 `escapeHtml` 不完整（安全隐患 — 轻微）**

```javascript
// app.js 第 501–509 行
function escapeHtml(str) {
    const map = {
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
    };
    return str.replace(/[&<>"]/g, (c) => map[c]);
}
```

缺少对 `/` 和 `'` 的转义。`</script>` 注入、属性值逃逸等极端场景可能被利用。

**修复**：

```javascript
function escapeHtml(str) {
    const map = {
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#x27;',
        '/': '&#x2F;',
    };
    return str.replace(/[&<>"'\/]/g, (c) => map[c]);
}
```

---

**缺陷 6：没有限流机制（稳定性问题 — 中等）**

`POST /api/chat` 和 `POST /api/auth/login` 都没有速率限制。一个客户端可以无限频率发送请求，打爆 AI API 调用配额或暴力破解密码。

**修复**（使用 `slowapi`）：

```python
# main.py
from slowapi import Limiter, _rate_limit_exceeded_handler
from slowapi.util import get_remote_address

limiter = Limiter(key_func=get_remote_address)
app.state.limiter = limiter
app.add_exception_handler(429, _rate_limit_exceeded_handler)

# routers/chat.py
@router.post("/chat")
@limiter.limit("10/minute")  # ← 每分钟最多 10 次
async def chat(req: ChatRequest, ...):
    ...

# routers/auth.py
@router.post("/auth/login")
@limiter.limit("5/minute")  # ← 登录限制更严格
async def login(req: AuthRequest, ...):
    ...
```

---

**缺陷 7：CORS 配置过于宽松（安全隐患 — 轻微）**

```python
# main.py 第 25–31 行
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],       # ← 任何网站都能调用 API
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
```

当 `allow_origins=["*"]` 和 `allow_credentials=True` 同时设置时，浏览器会拒绝跨域请求（规范禁止）。如果需要 credentials，必须指定具体 origin。

**修复**：

```python
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:8081",
        "http://localhost:3000",
        "https://your-production-domain.com",  # 生产域名
    ],
    allow_credentials=True,
    allow_methods=["GET", "POST"],
    allow_headers=["Authorization", "Content-Type"],
)
```

---

## 总结

| 缺陷编号 | 严重程度 | 类别 | 关键动作 |
|----------|----------|------|----------|
| 1 | 🔴 严重 | 安全 — API Key 泄露 | 吊销密钥 + .gitignore + 清理 git 历史 |
| 2 | 🟠 中等 | 安全 — JWT 弱密钥 | 强制配置检查，无密钥则拒绝启动 |
| 3 | 🟡 轻微 | 代码规范 | `datetime.utcnow()` → `datetime.now(timezone.utc)` |
| 4 | 🟠 中等 | 可观测性 | 加日志 + 生产环境隐藏错误细节 |
| 5 | 🟡 轻微 | 安全 — XSS | 补充 `'` 和 `/` 的转义 |
| 6 | 🟠 中等 | 稳定性 | 加速率限制（slowapi） |
| 7 | 🟡 轻微 | 安全 — CORS | 限制 `allow_origins` 为具体域名 |

---

> **文档生成时间**：2026-06-21
> **基于项目**：D:\heima（健康助手 — FastAPI + Coze/Dify 双 AI 平台）
