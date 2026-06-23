# Python 后端项目难点与解决方案 — 面试参考文档

> 基于「健康助手」项目（FastAPI + Coze/Dify 双 AI 平台 + 异步流式解析）
> 面向 Python 后端开发岗位，适合回答「你遇到过什么困难，如何解决的」

---

## 目录

1. [困难 1：手动解析 Dify SSE 流式响应 — 三种事件类型的兼容](#困难-1手动解析-dify-sse-流式响应--三种事件类型的兼容)
2. [困难 2：httpx 异步流式客户端的正确使用](#困难-2httpx-异步流式客户端的正确使用)
3. [困难 3：JWT 鉴权 + FastAPI 依赖注入的性能优化](#困难-3jwt-鉴权--fastapi-依赖注入的性能优化)
4. [困难 4：MySQL upsert — 原生 SQL vs ORM 的权衡](#困难-4mysql-upsert--原生-sql-vs-orm-的权衡)
5. [困难 5：双平台适配器 — 设计模式落地](#困难-5双平台适配器--设计模式落地)
6. [困难 6：全局异常处理器的安全隐患](#困难-6全局异常处理器的安全隐患)
7. [配套面试题（纯 Python）](#配套面试题)

---

## 困难 1：手动解析 Dify SSE 流式响应 — 三种事件类型的兼容

### 背景

项目对接 Dify AI 平台，Dify 有三种应用类型，返回的 SSE 事件格式**完全不同**：

| 应用类型 | event 字段 | answer 所在路径 | 特殊事件 |
|---------|-----------|----------------|---------|
| Chatbot（聊天助手） | `"event": "message"` | `event["answer"]` | `message_end` |
| Agent（智能体） | `"event": "agent_message"` | `event["answer"]` | `message_end` |
| Chatflow（工作流） | `"event": "text_chunk"` | `event["data"]["text"]` | `workflow_finished` |

没有用 Dify 官方 SDK（最小依赖原则 + 学习目的），选择自己用 `httpx` 手动发请求、手动解析 SSE。

### 踩的坑

**坑 1：三种 event type 不能互斥判断**

Chatflow 的 `answer` 在 `event["data"]["text"]` 里，和 Chatbot 的 `event["answer"]` 路径不同。如果用 `if-elif`，同一个事件只会进一个分支，可能漏掉数据。

**坑 2：`workflow_finished` 的两种状态**

Chatflow 结束时发 `workflow_finished` 事件，`status` 可能是 `succeeded` 也可能是 `failed`。如果只处理 `succeeded`，工作流执行失败时用户看到空回复而没有任何错误提示。

**坑 3：`conversation_id` 出现的时机不确定**

不同类型应用中，`conversation_id` 可能出现在第一条事件、最后一条事件、或者每条事件里都带。不能用"只在第一条取"或"只在最后一条取"的策略。

### 解决方案

```python
async def _parse_sse(self, response: httpx.Response) -> tuple[str, str | None]:
    """解析 Dify SSE 流，兼容 Chatbot / Agent / Chatflow 三种应用类型"""
    reply_parts: list[str] = []          # ← 用 list 收集碎片
    conversation_id: str | None = None
    error_msg: str | None = None

    async for line in response.aiter_lines():
        if not line.startswith("data:"):
            continue
        json_str = line[5:].strip()
        if not json_str:
            continue
        try:
            event = json.loads(json_str)
        except json.JSONDecodeError:
            continue

        if not isinstance(event, dict):   # ← 防御：event 可能是 list/str
            continue

        event_type = event.get("event", "")

        # 1. 收集 conversation_id（任何时候出现都存）
        cid = event.get("conversation_id")
        if cid:
            conversation_id = cid

        # 2. error 事件 → 记录错误并中断
        if event_type == "error":
            error_msg = event.get("message", "未知 Dify 错误")
            break

        # 3. workflow_finished → 检查状态
        if event_type == "workflow_finished":
            status = event.get("data", {}).get("status", "")
            if status == "failed":
                error_msg = event.get("data", {}).get("error", "Workflow 执行失败")
                break
            if status == "succeeded" and not reply_parts:
                # 兜底：如果没有 text_chunk，从 outputs 取
                outputs = event.get("data", {}).get("outputs", {})
                answer = outputs.get("text") or outputs.get("answer") or ""
                if answer:
                    reply_parts.append(str(answer))

        # 4. Chatbot / Agent 的回复事件
        if event_type in ("message", "agent_message"):
            answer = event.get("answer", "")
            if answer:
                reply_parts.append(answer)

        # 5. Chatflow Answer 节点的流式文本块
        if event_type == "text_chunk":
            chunk = event.get("data", {}).get("text", "")
            if chunk:
                reply_parts.append(chunk)

    if error_msg:
        raise RuntimeError(f"Dify 工作流执行失败：{error_msg}")

    return "".join(reply_parts), conversation_id
```

### 三个关键 Python 技巧

**技巧 1：链式 `dict.get(key, default)` 安全取值**

```python
# ❌ 任何一级不存在都抛 KeyError / TypeError
status = event["data"]["status"]

# ✅ 每一级都有默认值兜底，永远不会崩溃
status = event.get("data", {}).get("status", "")
```

`event.get("data", {})` 中 `{}` 是核心——如果 `"data"` 键不存在，返回空字典，后续 `.get("status", "")` 可以在空字典上安全调用。

**技巧 2：`list.append()` + `"".join()` 收集碎片字符串**

```python
# ❌ 每次 += 都创建新字符串对象，O(n²)
reply = ""
for chunk in chunks:
    reply += chunk

# ✅ 列表收集，最后一次性拼接，O(n)
reply_parts = []
for chunk in chunks:
    reply_parts.append(chunk)
return "".join(reply_parts)
```

Python 字符串是不可变对象，每次 `+=` 都分配新内存 + 拷贝全部内容。1000 个碎片用 `+=` 会产生 1000 个中间对象，`join` 只产生 1 个。

**技巧 3：多个 `if` 而非 `if-elif`**

同一个 SSE 事件可能同时包含 `conversation_id` 和 `answer`，用 `if-elif` 会漏数据。用多个独立 `if` 让每个条件都得到检查。

### 转义字符的坑

Dify 返回的 JSON 中，换行符可能是字面量字符串 `\n`（两个字符：`\` + `n`），而不是真正的换行符。需要事后还原：

```python
def _clean_escapes(text: str) -> str:
    """还原 Dify 响应中的字面量转义序列"""
    # ⚠️ 替换顺序有讲究：多字符先替换，\\ 最后处理
    text = text.replace('\\n', '\n')      # \\n → 真正的换行
    text = text.replace('\\t', '\t')
    text = text.replace('\\r', '\r')
    text = text.replace('\\"', '"')
    text = text.replace('\\\\', '\\')     # 最后处理 \\，防止破坏前面的匹配
    return text
```

如果先替换 `\\` → `\`，那 `\\n` 会变成 `\n`（字面量反斜杠+n），然后被下一步的 `replace('\\n', '\n')` 错误地二次替换。

### 如果直接用 Dify SDK

```python
# 手写版本：60 行
async def _parse_sse(self, response): ...

# SDK 版本：不需要写解析逻辑
from dify_client import ChatClient
client = ChatClient(api_key)
response = client.create_chat_message(
    query=msg, user="recipe-user", response_mode="streaming"
)
for event in response:
    print(event["answer"])  # SDK 内部处理了所有 event type
```

**反思**：教学/学习场景手写有价值，但生产环境不值得造这个轮子。SDK 帮你处理了 event type 兼容、错误封装、转义字符，还跟着 Dify API 升级一起更新。

---

## 困难 2：httpx 异步流式客户端的正确使用

### 为什么用 httpx 而不是 requests

项目在 FastAPI 的 `async def` 路由中调用外部 AI 平台 API：

```python
# ❌ requests 是同步阻塞库，会卡住整个事件循环
import requests
response = requests.post(url, json=payload, stream=True)
# 在等待网络 IO 期间，事件循环被阻塞，其他请求全部排队

# ✅ httpx 支持异步，await 时让出控制权
import httpx
async with httpx.AsyncClient(timeout=120) as client:
    async with client.stream("POST", url, json=payload) as resp:
        async for line in resp.aiter_lines():
            ...
```

| | requests | httpx (async) |
|---|---------|--------------|
| IO 模型 | 同步阻塞 | 异步非阻塞 |
| 并发处理 | 一个请求阻塞整个线程 | await 时让出，事件循环处理其他请求 |
| 流式读取 | `iter_lines()` | `aiter_lines()` |
| FastAPI 兼容 | ❌ 拖慢整个服务 | ✅ 不阻塞事件循环 |

### `aiter_lines()` 内部原理

httpx 的 `aiter_lines()` 内部有 `LineDecoder` 维护 buffer：

```python
# httpx 内部实现（简化）
class LineDecoder:
    def __init__(self):
        self.buffer = ""

    def decode(self, text: str) -> list[str]:
        self.buffer += text
        lines = self.buffer.split("\n")
        self.buffer = lines.pop()   # 不完整行留在 buffer
        return lines                 # 完整行返回
```

所以即使 TCP 层把一行 `data: {...}\n` 拆成两个包，`LineDecoder` 也会把前半段留在 buffer 中，等后半段到达后拼接成完整行再返回。**不会丢行。**

### 一个容易忽略的细节：`async with` 的作用

```python
async with httpx.AsyncClient(timeout=120) as client:
    # __aenter__: 创建连接池
    async with client.stream("POST", url, ...) as resp:
        # __aenter__: 发送请求
        ...
    # __aexit__: 关闭响应流
# __aexit__: 关闭连接池，释放 socket
```

如果不写 `async with`，连接不会自动关闭，可能导致：
- 文件描述符泄漏
- 连接池耗尽（100 个请求后没有可用连接）
- 服务端堆积大量半开连接

---

## 困难 3：JWT 鉴权 + FastAPI 依赖注入的性能优化

### 原始方案：每次请求查数据库

```python
def get_current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer),
    db: Session = Depends(get_db),
) -> User:
    """从 JWT 解析用户 → 查数据库验证"""
    if credentials is None:
        raise HTTPException(status_code=401, detail="请先登录")

    payload = verify_token(credentials.credentials)   # 验签
    if payload is None:
        raise HTTPException(status_code=401, detail="token 无效")

    user = db.query(User).filter(User.id == int(payload["sub"])).first()  # 查库
    if user is None:
        raise HTTPException(status_code=401, detail="用户不存在")
    return user
```

每次请求都查一次数据库。`users.id` 已有主键索引，单次查询很快（~1ms），但 QPS 上去后数据库连接池和 IO 成为瓶颈。

### 优化方案：信息编码进 JWT，零查库

```python
# 1. 签发时把必要信息写进 JWT payload
def create_token(user_id: int, username: str) -> str:
    expire = datetime.now(timezone.utc) + timedelta(days=7)
    payload = {
        "sub": str(user_id),
        "username": username,       # ← 用户名直接进 JWT
        "exp": expire,
    }
    return jwt.encode(payload, JWT_SECRET, algorithm=JWT_ALGORITHM)

# 2. 验证时只验签名，不查库
def get_current_user_no_db(
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer),
) -> dict:
    if credentials is None:
        raise HTTPException(status_code=401, detail="请先登录")
    payload = verify_token(credentials.credentials)
    if payload is None:
        raise HTTPException(status_code=401, detail="token 无效")
    return {"id": int(payload["sub"]), "username": payload["username"]}
```

**代价**：token 签发后到过期前，如果用户被删除/禁用，token 仍然有效。这是「无状态」的固有 trade-off。

### 折中方案：Redis 缓存

```python
import redis

def get_current_user_with_cache(
    credentials=Depends(_bearer), db=Depends(get_db)
):
    payload = verify_token(credentials.credentials)
    user_id = payload["sub"]

    # 先查 Redis
    cached = r.get(f"user:{user_id}")
    if cached:
        return json.loads(cached)

    # 未命中再查库
    user = db.query(User).filter(User.id == int(user_id)).first()
    if user is None:
        raise HTTPException(status_code=401, detail="用户不存在")
    r.setex(f"user:{user_id}", 300, json.dumps({"id": user.id, "username": user.username}))
    return user
```

缓存 5 分钟，兼顾性能与实时性。

### FastAPI Depends 的执行顺序

依赖注入的执行顺序是洋葱模型：

```
请求进入
  → Depends(_bearer)          # 提取 Authorization header
    → Depends(get_db)          # 创建数据库会话
      → get_current_user()     # 验证 token + 查用户
        → 路由函数体 chat()
      → 路由返回
    → get_db: finally db.close()  # 关闭会话
  → 响应返回
```

### `int(payload.get("sub", ""))` 的隐患

```python
# 如果 sub 为空字符串（伪造 JWT 或无 sub 字段）
int("")  # → ValueError: invalid literal for int() with base 10: ''
```

这个 `ValueError` 会被全局异常处理器捕获，返回 500 而非 401，语义不对。修复：

```python
sub = payload.get("sub")
if not sub:
    raise HTTPException(status_code=401, detail="token 格式错误")
user_id = int(sub)
```

---

## 困难 4：MySQL upsert — 原生 SQL vs ORM 的权衡

### 场景

Dify Chatflow 工作流执行完后，通过 HTTP 回调 `/api/dify/userinfo/upsert` 把用户的身高/体重写入数据库。要求：

- 不存在则插入
- 已存在则更新
- 只更新请求中传了的字段（没传的保留原值）

### 方案对比

**原生 SQL（项目采用）**：

```python
db.execute(
    text(
        "INSERT INTO userinfo (username, height, weight) "
        "VALUES (:username, :height, :weight) "
        "ON DUPLICATE KEY UPDATE "
        "height = COALESCE(VALUES(height), userinfo.height), "
        "weight = COALESCE(VALUES(weight), userinfo.weight)"
    ),
    {
        "username": req.username,
        "height": req.height,
        "weight": req.weight,
    },
)
db.commit()
```

**ORM 写法（如果用 SQLAlchemy ORM）**：

```python
existing = db.query(UserInfo).filter_by(username=req.username).first()
if existing:
    if req.height is not None:
        existing.height = req.height
    if req.weight is not None:
        existing.weight = req.weight
else:
    db.add(UserInfo(username=req.username, height=req.height, weight=req.weight))
db.commit()
```

### 为什么选原生 SQL

| | 原生 SQL | ORM |
|---|---------|-----|
| 数据库往返 | 1 次 | 2 次（先 SELECT 再 INSERT/UPDATE） |
| 并发安全 | 原子操作 | SELECT 和 INSERT 之间有竞态窗口 |
| 条件更新 | `COALESCE(VALUES(), old)` 简洁 | 需要手动判空 |
| 可读性 | SQL 一目了然 | 业务逻辑分散 |

`COALESCE(VALUES(height), userinfo.height)` 的含义：
- 新值不为 NULL → 用新值
- 新值为 NULL → `COALESCE(NULL, 原值)` = 原值，即不更新此字段

### 参数化查询防 SQL 注入

```python
# ✅ 安全：参数化查询（占位符 + 参数字典）
db.execute(text("... WHERE username = :username"), {"username": req.username})

# ❌ 危险：字符串拼接
db.execute(text(f"... WHERE username = '{req.username}'"))
```

SQLAlchemy 的 `text()` 配合参数绑定会做转义，不存在注入风险。

### 跨数据库迁移的问题

`ON DUPLICATE KEY UPDATE` 是 MySQL 专有语法。切换到 PostgreSQL 需要改为：

```sql
-- PostgreSQL 等价写法
INSERT INTO userinfo (username, height, weight)
VALUES (:username, :height, :weight)
ON CONFLICT (username) DO UPDATE SET
    height = COALESCE(EXCLUDED.height, userinfo.height),
    weight = COALESCE(EXCLUDED.weight, userinfo.weight);
```

| MySQL | PostgreSQL |
|-------|-----------|
| `ON DUPLICATE KEY UPDATE` | `ON CONFLICT (pk) DO UPDATE SET` |
| `VALUES(col)` | `EXCLUDED.col` |

解决方案：用 SQLAlchemy 2.0 的 `insert().on_conflict_do_update()`，方言自动翻译。

---

## 困难 5：双平台适配器 — 设计模式落地

### 背景

项目需要同时支持 Coze 和 Dify 两个 AI 平台。它们的 API 完全不同：

| | Coze | Dify |
|---|------|------|
| 请求体格式 | `bot_id` + `additional_messages` | `query` + `inputs` |
| SSE 事件类型字段 | `"type": "answer"` | `"event": "message"` |
| conversation_id 位置 | 第一条 SSE 事件 | 每条事件都带 |
| 超时 | 60s | 120s |

### 方案一：在路由层写 if-else（不推荐）

```python
# ❌ routers/chat.py 越来越臃肿
@router.post("/chat")
async def chat(req: ChatRequest):
    provider = os.getenv("AI_PROVIDER")
    if provider == "coze":
        result = await coze_api_call(req.message, req.conversationId)
    elif provider == "dify":
        result = await dify_api_call(req.message, req.conversationId)
    # 每加一个平台，这里多一个 elif
```

### 方案二：策略模式 + 门面模式（项目采用）

```python
# services/ai_service.py

class CozeAdapter:
    """Coze v3 API 适配器"""
    def __init__(self):
        self.base_url = (os.getenv("COZE_API_BASE", "https://api.coze.cn")).rstrip("/")
        self.bot_id = os.getenv("COZE_BOT_ID", "")
        self.api_key = os.getenv("COZE_API_KEY", "")

    async def chat(self, user_message: str, conversation_id: str | None) -> dict:
        """Coze 平台的 chat 实现"""
        payload = {
            "bot_id": self.bot_id,
            "user_id": "recipe-user",
            "stream": True,
            "auto_save_history": True,
            "additional_messages": [{"role": "user", "content": user_message, "content_type": "text"}],
        }
        if conversation_id:
            payload["conversation_id"] = conversation_id
        # ... httpx 流式请求 + _parse_sse
        return {"reply": reply, "conversationId": cid}


class DifyAdapter:
    """Dify chat-messages API 适配器"""
    def __init__(self):
        self.base_url = (os.getenv("DIFY_API_BASE", "https://api.dify.ai")).rstrip("/")
        self.api_key = os.getenv("DIFY_API_KEY", "")

    async def chat(self, user_message: str, conversation_id: str | None) -> dict:
        """Dify 平台的 chat 实现"""
        payload = {
            "inputs": {},
            "query": user_message,
            "response_mode": "streaming",
            "user": "recipe-user",
        }
        if conversation_id:
            payload["conversation_id"] = conversation_id
        # ... httpx 流式请求 + _parse_sse
        return {"reply": reply, "conversationId": cid}


class AIService:
    """门面：根据环境变量选择适配器"""
    def __init__(self):
        provider = os.getenv("AI_PROVIDER", "coze")
        if provider == "coze":
            self.adapter = CozeAdapter()
        elif provider == "dify":
            self.adapter = DifyAdapter()
        else:
            raise ValueError(f"不支持的 AI_PROVIDER: {provider}")

    async def chat(self, user_message: str, conversation_id: str | None) -> dict:
        return await self.adapter.chat(user_message, conversation_id)


# 模块级单例
_ai_service: AIService | None = None

def get_ai_service() -> AIService:
    global _ai_service
    if _ai_service is None:
        _ai_service = AIService()
    return _ai_service
```

切换平台只需改 `.env` 中一行 `AI_PROVIDER=dify`，重启即可。

### 方案三：注册表模式 — 新增平台零修改

```python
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

@register_adapter("openai")     # ← 新增平台：只加这个装饰器，不改任何已有代码
class OpenAIAdapter: ...

class AIService:
    def __init__(self):
        provider = os.getenv("AI_PROVIDER", "coze")
        cls = _registry.get(provider)
        if cls is None:
            raise ValueError(f"不支持的 AI_PROVIDER: {provider}")
        self.adapter = cls()
```

满足了**开闭原则（OCP）**：对扩展开放，对修改封闭。

### 单例的适用场景

```python
_ai_service: AIService | None = None  # 模块级变量

def get_ai_service() -> AIService:
    global _ai_service
    if _ai_service is None:
        _ai_service = AIService()  # 第一次调用创建，之后复用
    return _ai_service
```

**适合**：启动时确定、运行时不改的配置（读环境变量、建立连接池等）。

**不适合**：需要在运行时动态切换的场景（如 A/B 测试不同用户走不同平台），此时应每次请求创建或从连接池获取。

---

## 困难 6：全局异常处理器的安全隐患

### 原始代码

```python
# main.py
@app.exception_handler(Exception)
async def global_exception_handler(_request: Request, exc: Exception):
    return JSONResponse(
        status_code=500,
        content={"success": False, "error": str(exc)},  # ← 问题在这里
    )
```

### 两个问题

**问题 1：`str(exc)` 泄露内部信息**

```python
# 数据库连接失败时
str(exc)  # → "Can't connect to MySQL server on '192.168.1.100' (111)"
          # 暴露了数据库 IP！

# API Key 错误时
str(exc)  # → "Dify API 返回错误（HTTP 401）：{\"code\":\"invalid_api_key\",\"message\":\"...\"}"
          # 暴露了 API 地址和错误结构！
```

攻击者可以通过错误信息推断技术栈、数据库类型、服务器架构。

**问题 2：没有日志，异常被静默吞掉**

生产环境出了 bug，日志里什么都没有，只能靠用户反馈反推。排查问题无从下手。

**问题 3：`except Exception` 范围太宽**

路由层的 `except Exception` 会捕获所有异常，包括代码 bug（变量名拼错、类型错误等），这些应该暴露出来而不是被吞掉：

```python
# routers/chat.py
try:
    result = await service.chat(message, req.conversationId)
    return {"success": True, "reply": result["reply"], ...}  # 如果 result 没有 "reply" 键？
except Exception as err:
    return JSONResponse(status_code=500, content={"success": False, "error": str(err)})
# ↑ KeyError 也被捕获，返回 "'reply'" 给前端，毫无意义
```

### 修复

```python
import logging
import traceback

logger = logging.getLogger(__name__)

# 全局异常处理：记录日志 + 区分环境
@app.exception_handler(Exception)
async def global_exception_handler(_request: Request, exc: Exception):
    logger.error(f"未处理的异常: {exc}\n{traceback.format_exc()}")

    is_dev = os.getenv("ENV", "production") == "development"
    return JSONResponse(
        status_code=500,
        content={
            "success": False,
            "error": str(exc) if is_dev else "服务器内部错误，请稍后重试",
        },
    )


# 路由层：区分预期错误和意外错误
@router.post("/chat")
async def chat(req: ChatRequest, user: User = Depends(get_current_user)):
    message = req.message.strip()
    if not message:
        return JSONResponse(status_code=400, content={"success": False, "error": "消息不能为空"})

    try:
        service = get_ai_service()
        result = await service.chat(message, req.conversationId)
        return {
            "success": True,
            "reply": result.get("reply", ""),
            "conversationId": result.get("conversationId"),
        }
    except RuntimeError as err:
        # 预期错误：AI 平台返回错误、超时等
        logger.warning(f"AI 服务异常: {err}")
        return JSONResponse(
            status_code=502,
            content={"success": False, "error": "AI 服务暂时不可用，请稍后重试"},
        )
    except Exception as err:
        # 未预期的代码错误：记录完整堆栈，返回模糊消息
        logger.error(f"未预期的异常: {err}", exc_info=True)
        return JSONResponse(
            status_code=500,
            content={"success": False, "error": "服务器内部错误"},
        )
```

### 教训

- **预期错误**（网络超时、第三方 API 异常）→ 明确捕获，记录 warning，返回友好提示
- **意外错误**（代码 bug）→ 记录完整堆栈，返回模糊消息
- **生产环境绝不暴露 `str(exc)`**

---

## 配套面试题

---

### 第 1 题：SSE 流式解析（难度：⭐⭐⭐）

**题干**：以下代码解析 Dify 的 SSE 流式响应。请找出所有可能的边界情况问题，并给出改进方案。

```python
async def parse_sse(response):
    text = ""
    async for line in response.aiter_lines():
        if line.startswith("data:"):
            event = json.loads(line[5:])
            text += event["answer"]
    return text
```

提示：至少有 5 个问题。

<details>
<summary>参考答案</summary>

5 个问题：

1. **没有处理 JSON 解析失败**：损坏的行直接抛异常中断整个解析
2. **`event["answer"]` 可能不存在**：Dify Chatflow 的 answer 在 `event["data"]["text"]`
3. **字符串 `+=` 拼接效率低**：大量碎片时 O(n²)，应用 list + `"".join()`
4. **空行和注释行没过滤**：SSE 有空行分隔符和 `:comment` 注释行
5. **没有收集 `conversation_id`**：后续请求无法保持上下文

修复见上文「困难 1」的完整代码。
</details>

---

### 第 2 题：链式 `.get()` 安全取值（难度：⭐⭐）

**题干**：

```python
# 写法 A
status = event["data"]["status"]

# 写法 B
status = event.get("data", {}).get("status", "")
```

1. 如果 `event = {"type": "answer"}`，写法 A 会怎样？写法 B 返回什么？
2. 如果 `event = {"data": None}`，写法 B 能正常工作吗？为什么？
3. 什么场景下写法 A 反而更合适？

<details>
<summary>参考答案</summary>

1. 写法 A → `KeyError: 'data'`，程序崩溃。写法 B → 返回 `""`。
2. **不能**。`None.get("status")` → `AttributeError: 'NoneType' object has no attribute 'get'`。安全的写法需要额外加类型守卫：`event.get("data", {}).get("status", "") if isinstance(event.get("data"), dict) else ""`。
3. 写法 A 更合适的场景：**该字段按约定必须存在**，缺失意味着数据严重异常，应该让程序崩溃并记录上下文，而不是静默吞掉。比如：支付回调中的 `event["data"]["transaction_id"]`——用 `.get()` 返回 `None` 然后继续执行，比崩溃更危险。
</details>

---

### 第 3 题：httpx 异步 vs requests 同步（难度：⭐⭐）

**题干**：在 FastAPI 的 `async def` 路由中调用外部 API，以下两种写法有什么区别？

```python
# 写法 A
import requests
@router.post("/chat")
async def chat(req: ChatRequest):
    resp = requests.post("https://api.dify.ai/v1/chat-messages", json=payload)
    return resp.json()

# 写法 B
import httpx
@router.post("/chat")
async def chat(req: ChatRequest):
    async with httpx.AsyncClient() as client:
        resp = await client.post("https://api.dify.ai/v1/chat-messages", json=payload)
        return resp.json()
```

如果外部 API 响应需要 30 秒，同时有 100 个用户发请求，写法 A 会发生什么？

<details>
<summary>参考答案</summary>

1. **写法 A（requests）**：同步阻塞。`requests.post()` 在等待网络 IO 期间**阻塞当前线程**。FastAPI 的事件循环跑在单线程上——一个请求阻塞了，其他 99 个全部排队等待。30 秒后第一个请求返回，第二个才开始处理。总耗时 = 100 × 30 = 3000 秒。

2. **写法 B（httpx async）**：异步非阻塞。`await client.post()` 在等待网络 IO 时**让出控制权**，事件循环切换到下一个请求。100 个请求几乎同时发起，30 秒后几乎同时返回。总耗时 ≈ 30 秒。

**但注意**：如果写法 A 的路由是 `def`（同步路由），FastAPI 会把它丢到线程池执行，不会阻塞事件循环——但仍然受限于线程池大小（默认 40 个线程）。
</details>

---

### 第 4 题：设计模式落地（难度：⭐⭐）

**题干**：项目中 `AIService` 使用 `CozeAdapter` 和 `DifyAdapter` 两个类，通过环境变量 `AI_PROVIDER` 选择。

```python
class AIService:
    def __init__(self):
        provider = os.getenv("AI_PROVIDER", "coze")
        if provider == "coze":
            self.adapter = CozeAdapter()
        elif provider == "dify":
            self.adapter = DifyAdapter()
```

1. 这是什么设计模式？画出类图。
2. `get_ai_service()` 用模块级变量实现单例：
   ```python
   _ai_service: AIService | None = None
   def get_ai_service():
       global _ai_service
       if _ai_service is None:
           _ai_service = AIService()
       return _ai_service
   ```
   这个实现是线程安全的吗？如果不是，什么场景下会出问题？
3. 写一个装饰器版本的注册表模式，让新增平台时连 `__init__` 的 `elif` 都不需要加。

<details>
<summary>参考答案</summary>

1. **策略模式（Strategy）+ 门面模式（Facade）**。`AIService` 是门面，`CozeAdapter`/`DifyAdapter` 是策略。调用方只需 `service.chat(msg, id)`，不关心后面是谁。

2. **不是线程安全的**。在 ASGI 多 worker 模式下，每个 worker 是独立进程，各自有自己的 `_ai_service`，所以没问题。但如果用 `threading` 启动多线程（在 Uvicorn 的单进程多线程模式下），两个线程可能同时读到 `_ai_service is None`，各自创建一个实例。修复：
   ```python
   import threading
   _lock = threading.Lock()
   _ai_service: AIService | None = None

   def get_ai_service():
       global _ai_service
       if _ai_service is None:
           with _lock:
               if _ai_service is None:  # 双重检查
                   _ai_service = AIService()
       return _ai_service
   ```

3. 见上文「困难 5」方案三的 `register_adapter` 装饰器。
</details>

---

### 第 5 题：异常处理最佳实践（难度：⭐⭐）

**题干**：以下是一个 FastAPI 项目的异常处理，找出至少 3 个问题：

```python
# 路由层
@router.post("/chat")
async def chat(req: ChatRequest):
    try:
        result = await service.chat(req.message, req.conversationId)
        return {"success": True, "reply": result["reply"]}
    except Exception as err:
        return JSONResponse(status_code=500, content={"success": False, "error": str(err)})

# 全局层
@app.exception_handler(Exception)
async def handler(_request: Request, exc: Exception):
    return JSONResponse(status_code=500, content={"success": False, "error": str(exc)})
```

<details>
<summary>参考答案</summary>

至少 4 个问题：

1. **`str(exc)` 在生产环境返回给前端不安全**：泄露数据库地址、API 密钥格式、文件路径等
2. **没有日志记录**：`str(exc)` 不在服务端留下痕迹，出了问题无法排查，应加 `logger.error(exc, exc_info=True)`
3. **`except Exception` 范围太宽**：自身代码 bug（如 `result["reply"]` 键不存在抛 `KeyError`）也被吞掉，返回无意义的 `"'reply'"` 给用户
4. **`datetime.utcnow()` 已废弃**（Python 3.12+），应改用 `datetime.now(timezone.utc)`

修复见上文「困难 6」。
</details>

---

### 第 6 题：数据库 upsert 的并发安全（难度：⭐⭐⭐）

**题干**：以下两段代码都实现了「用户名已存在时更新身高体重，不存在时插入」。在高并发场景下，哪段更安全？为什么？

```python
# 写法 A：ORM 先查后写
def upsert_userinfo(username: str, height: float, weight: float, db: Session):
    existing = db.query(UserInfo).filter_by(username=username).first()
    if existing:
        if height is not None:
            existing.height = height
        if weight is not None:
            existing.weight = weight
    else:
        db.add(UserInfo(username=username, height=height, weight=weight))
    db.commit()

# 写法 B：原生 SQL 单条语句
def upsert_userinfo(username: str, height: float, weight: float, db: Session):
    db.execute(
        text(
            "INSERT INTO userinfo (username, height, weight) "
            "VALUES (:username, :height, :weight) "
            "ON DUPLICATE KEY UPDATE "
            "height = COALESCE(VALUES(height), userinfo.height), "
            "weight = COALESCE(VALUES(weight), userinfo.weight)"
        ),
        {"username": username, "height": height, "weight": weight},
    )
    db.commit()
```

1. 写法 A 在高并发下有什么问题？
2. `COALESCE(VALUES(height), userinfo.height)` 的作用是什么？
3. 如果数据库从 MySQL 迁移到 PostgreSQL，写法 B 需要怎么改？

<details>
<summary>参考答案</summary>

1. **竞态条件**：两个并发请求同时 UPSERT 同一个 username 且都不存在——
   ```
   请求1: SELECT → 不存在 → 准备 INSERT
   请求2: SELECT → 不存在 → 准备 INSERT
   请求1: INSERT → 成功
   请求2: INSERT → Duplicate entry 错误！（如果没加 unique 约束则插入两条重复数据）
   ```
   写法 B 是**单条原子语句**，数据库层面保证原子性，不存在竞态窗口。

2. `COALESCE(VALUES(height), userinfo.height)`：新值不为 NULL → 用新值；新值为 NULL → 保留原值。实现了「传了才更新，没传保留原值」的语义。

3. PostgreSQL 写法：
   ```sql
   INSERT INTO userinfo (username, height, weight)
   VALUES (:username, :height, :weight)
   ON CONFLICT (username) DO UPDATE SET
       height = COALESCE(EXCLUDED.height, userinfo.height),
       weight = COALESCE(EXCLUDED.weight, userinfo.weight);
   ```
   `ON DUPLICATE KEY UPDATE` → `ON CONFLICT (pk) DO UPDATE SET`，`VALUES(col)` → `EXCLUDED.col`。
</details>

---

### 第 7 题：综合设计 — AI 服务高可用降级（难度：⭐⭐⭐）

**题干**：你的 FastAPI 服务依赖第三方 AI 平台。某天平台宕机，所有用户看到 500 错误。请设计一个 Python 实现的多级降级方案：

1. 至少三级降级链路
2. 主平台故障后自动熔断，恢复后自动切回
3. 写出核心类的伪代码

<details>
<summary>参考答案</summary>

```python
import asyncio
import httpx

class AIServiceWithFallback:
    def __init__(self):
        self.primary = CozeAdapter()
        self.secondary = DifyAdapter()
        self.primary_healthy = True

    async def chat(self, msg: str, conv_id: str | None) -> dict:
        # Level 1: 主平台
        if self.primary_healthy:
            try:
                return await asyncio.wait_for(
                    self.primary.chat(msg, conv_id), timeout=30
                )
            except (httpx.NetworkError, asyncio.TimeoutError):
                self.primary_healthy = False  # 熔断
                asyncio.create_task(self._health_check())  # 后台探测

        # Level 2: 备用平台
        try:
            return await self.secondary.chat(msg, conv_id)
        except Exception:
            pass

        # Level 3: 兜底
        return {
            "reply": "抱歉，AI 服务暂时不可用，请稍后再试。",
            "conversationId": conv_id,
        }

    async def _health_check(self):
        """每 30s 探测主平台，恢复后自动切回"""
        while not self.primary_healthy:
            await asyncio.sleep(30)
            try:
                await self.primary.chat("ping", None)
                self.primary_healthy = True  # 恢复
            except Exception:
                pass
```

关键设计点：
- **熔断**：主平台一次失败后就不再尝试，避免每次请求都超时
- **后台探测**：`asyncio.create_task()` 不阻塞用户请求
- **渐进降级**：不是全有或全无，能力逐级退化
- **需要注意**：主备切换后 `conversation_id` 不互通，上下文丢失
</details>

---

### 第 8 题：bcrypt 哈希的 72 字节截断（难度：⭐⭐⭐）

**题干**：项目中密码哈希的实现如下：

```python
import bcrypt as _bcrypt

def hash_password(plain: str) -> str:
    pwd_bytes = plain.encode("utf-8")[:72]
    salt = _bcrypt.gensalt()
    return _bcrypt.hashpw(pwd_bytes, salt).decode("utf-8")

def verify_password(plain: str, hashed: str) -> bool:
    pwd_bytes = plain.encode("utf-8")[:72]
    return _bcrypt.checkpw(pwd_bytes, hashed.encode("utf-8"))
```

1. 为什么取 `[:72]`？如果不截断会怎样？
2. `plain.encode("utf-8")` 和 `plain[:72]` 有什么区别？为什么先编码再切片是正确的？
3. 多字节 UTF-8 字符（如中文 "你好"）被 72 字节边界切断后会怎样？有安全风险吗？

<details>
<summary>参考答案</summary>

1. **bcrypt 算法硬限制**：bcrypt 内部使用 Blowfish，密钥最大 72 字节。`bcrypt.hashpw()` 内部会自动截断超过 72 字节的输入，但此处显式截断是防御性编程——**确保 hash 和 verify 的截断行为一致**。不截断的问题：如果两个库/版本对超长密码的处理方式不同，可能导致验证失败或安全漏洞。

2. **先 `encode` 再 `[:72]` 是正确的**：
   ```python
   # ❌ 先切字符串再编码 → 多字节字符可能被计为 1 个字符
   plain[:72]   # 72 个字符 ≈ 可能 72-288 字节

   # ✅ 先编码再切片 → 精确控制 72 字节
   plain.encode("utf-8")[:72]  # 恰好 72 字节
   ```

3. **多字节字符被切断**：比如 "你好" 编码为 `\xe4\xbd\xa0\xe5\xa5\xbd`（6 字节），在位置 4 切断会得到 `\xe4\xbd\xa0\xe5`，最后一个字节是不完整的 UTF-8 序列。`bcrypt.hashpw()` 按字节处理，不在乎 UTF-8 语义——对哈希结果**没有安全影响**，只是如果用户输完全相同的密码但编码时被切到不同位置，会导致验证失败。概率极低（72 字节对于 UTF-8 密码已经很长了）。

**拓展**：现代替代方案是用 `argon2` 或 `scrypt`，没有 72 字节限制，且抗 GPU 暴力破解。
</details>

---

### 第 9 题：Pydantic 请求体校验与类型安全（难度：⭐⭐）

**题干**：项目中用 Pydantic 定义请求体：

```python
from pydantic import BaseModel, Field

class ChatRequest(BaseModel):
    message: str = Field(default="", description="用户消息")
    conversationId: str | None = Field(None, description="会话 ID")

class UpsertUserInfoRequest(BaseModel):
    username: str = Field(..., description="用户名")
    height: float | None = Field(None, description="身高，单位米")
    weight: float | None = Field(None, description="体重，单位千克")
```

1. `Field(...)` 中 `...`（省略号）的作用是什么？和 `Field(default="")` 有什么区别？
2. 如果前端发来 `{"username": "test", "height": "1.75"}`，`height` 会被解析成什么？
3. 如果要限制 `height` 的范围是 0.5–3.0 米，怎么写？Pydantic 在校验失败时返回什么 HTTP 状态码？
4. `str | None` 和 `Optional[str]` 等价吗？Python 什么版本开始支持 `str | None`？

<details>
<summary>参考答案</summary>

1. `...`（`Ellipsis`）表示**必填字段**，没有默认值。`Field(default="")` 表示可选字段，默认值为空字符串。区别：
   ```python
   # 必填 — 前端不传 username 则返回 422
   username: str = Field(...)

   # 可选 — 前端不传 message 则默认为 ""
   message: str = Field(default="")
   ```

2. Pydantic 会**自动类型转换**：`"1.75"` → `1.75`（字符串转浮点数）。这是 Pydantic 的宽容模式（lenient mode）。如果用 `strict=True` 或 v2 的 `pydantic.StrictFloat`，则字符串不会被转换，直接报错。

3. 限制范围：
   ```python
   from pydantic import Field

   height: float | None = Field(
       None, ge=0.5, le=3.0, description="身高，单位米，范围 0.5-3.0"
   )
   ```
   校验失败返回 **422 Unprocessable Entity**，响应体包含详细错误信息：
   ```json
   {
     "detail": [{
       "loc": ["body", "height"],
       "msg": "ensure this value is less than or equal to 3.0",
       "type": "value_error.number.not_le"
     }]
   }
   ```

4. `str | None` 和 `Optional[str]` 在语义上等价（都表示 str 或 None），但：
   - `str | None` 是 Python 3.10+ 的原生 union 语法
   - `Optional[str]` 是 `typing` 模块的写法，本质是 `Union[str, None]`
   - Pydantic v2 推荐用 `str | None`
</details>

---

### 第 10 题：`get_db` 依赖注入 — `yield` + `finally` 生命周期（难度：⭐⭐⭐）

**题干**：项目中用 FastAPI 依赖注入管理数据库会话：

```python
from sqlalchemy.orm import sessionmaker
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

def get_db():
    """每个请求一个数据库会话"""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
```

1. 为什么要用 `yield` 而不是 `return`？`finally` 中的 `db.close()` 什么时候执行？
2. 如果路由函数在执行中抛了异常，`db.close()` 还会被调用吗？
3. 这里的 `autocommit=False` 意味着什么？和 `autocommit=True` 有什么区别？

<details>
<summary>参考答案</summary>

1. `yield` 让 `get_db` 成为**生成器函数**，FastAPI 将其作为**上下文管理器**处理：
   ```
   请求进入
     → get_db() 执行到 yield → 暂停，把 db 传给路由函数
     → 路由函数执行
     → 路由返回
     → get_db() 从 yield 处恢复，执行 finally: db.close()
   ```
   用 `return` 无法在路由执行完后自动清理资源。

2. **会。** `finally` 块无论正常返回还是抛异常都会执行。FastAPI 内部把 `yield` 生成器包装在 `try-finally` 中，确保 `GeneratorExit` 或异常时都会执行 `finally`。

3. `autocommit=False` 意味着**需要手动调用 `db.commit()`**。SQLAlchemy 不会在每次操作后自动提交，这让你可以把多个操作放在一个事务中，原子性地提交或回滚。

   ```python
   # autocommit=False 模式
   user = User(username="test", password_hash="...")
   db.add(user)
   # 此时数据未真正写入数据库
   db.commit()  # 显式提交
   ```

   `autocommit=True` 会让每条 SQL 语句自动提交，适合简单的无事务场景，但失去了事务原子性的控制力。
</details>

---

### 第 11 题：`Base.metadata.create_all()` 在模块导入时执行（难度：⭐⭐）

**题干**：`main.py` 在模块顶层执行了建表操作：

```python
# main.py
from database import engine, Base
from models import User  # 确保模型被导入以便 create_all 识别

Base.metadata.create_all(bind=engine)  # ← 模块导入时执行
```

1. `Base.metadata.create_all()` 做了什么？为什么不放在 `main()` 函数里或 `@app.on_event("startup")` 中？
2. 如果 `models.py` 中定义了新表但没有 `from models import XXX`，`create_all()` 能识别到吗？为什么？
3. 在生产环境中，直接在应用启动时 `create_all()` 有什么风险？用什么替代方案？

<details>
<summary>参考答案</summary>

1. `create_all()` 扫描 `Base` 注册的所有表，如果表不存在则执行 `CREATE TABLE`。它放在模块顶层会在 **`import main` 时就执行**（包括 uvicorn 启动前的重载检查时）。更好的做法：
   ```python
   @app.on_event("startup")
   async def startup():
       Base.metadata.create_all(bind=engine)
   ```
   或者放在 `main()` 函数中，在 `uvicorn.run()` 之前调用。

2. **不能。** SQLAlchemy 使用声明式基类的 `metadata` 来跟踪表。只有被导入的模型类（继承了 `Base`）才会注册到 `Base.metadata` 中。这就是代码中 `from models import User  # noqa: F401` 的用途——虽然看起来没用这个类，但导入这个动作就把 `User` 表注册了。

3. **风险**：
   - **意外修改生产数据库**：应用启动时自动改 DDL，可能破坏数据
   - **无版本控制**：不知道数据库是谁、什么时候改的
   - **无法回滚**：`create_all` 只能建新表，不能处理列变更、索引变更、数据迁移

   **生产替代方案**：使用数据库迁移工具，如 **Alembic**（SQLAlchemy 官方）：
   ```bash
   alembic upgrade head  # 执行所有迁移
   alembic downgrade -1  # 回滚到上一个版本
   ```
   迁移脚本是显式的、可审查的、可回滚的。
</details>

---

### 第 12 题：`os.getenv()` 类型陷阱（难度：⭐⭐）

**题干**：项目中多处用 `os.getenv()` 读配置：

```python
# main.py
PORT = int(os.getenv("PORT", "8081"))
JWT_EXPIRE_DAYS = int(os.getenv("JWT_EXPIRE_DAYS", "7"))

# database.py
DATABASE_URL = os.getenv("DATABASE_URL", "mysql+pymysql://root:password@localhost:3306/health_assistant")
engine = create_engine(DATABASE_URL, pool_size=5, pool_recycle=3600)
```

1. `os.getenv()` 的返回值类型是什么？为什么所有值都用 `""` 包裹？
2. 如果用户在 `.env` 中写了 `PORT=abc`，程序启动时会发生什么？
3. 写一个 `get_env_int()` 函数，让它在类型转换失败时给出可读的错误提示。

<details>
<summary>参考答案</summary>

1. `os.getenv()` **永远返回 `str | None`**——所有环境变量都是字符串。所以即使 `PORT` 是数字，也要用 `"8081"`（字符串）作为默认值。`int(os.getenv(...))` 需要多一层类型转换。

2. `int("abc")` → `ValueError: invalid literal for int() with base 10: 'abc'`，程序启动直接崩溃。而且错误信息里只会提示 `int()` 调用失败，对排查不友好。

3. ```python
   def get_env_int(key: str, default: int | None = None) -> int:
       """读取整数环境变量，转换失败时给出可读错误"""
       raw = os.getenv(key)
       if raw is None:
           if default is not None:
               return default
           raise ValueError(
               f"环境变量 {key} 未设置，请在 .env 中配置。"
               f"例如：{key}=8081"
           )
       try:
           return int(raw)
       except ValueError:
           raise ValueError(
               f"环境变量 {key}={raw!r} 无效，必须是一个整数。"
               f"例如：{key}=8081"
           )
   ```

**延伸**：Python 3.11+ 的标准库没有类型化环境变量读取，但第三方库如 `pydantic-settings` 可以做到：
```python
from pydantic_settings import BaseSettings

class Settings(BaseSettings):
    port: int = 8081
    jwt_expire_days: int = 7
    database_url: str = "..."

settings = Settings()  # 自动读取 .env + 类型转换 + 校验
```
</details>

---

### 第 13 题：SSE 流式解析中的 `aiter_lines` vs `aiter_bytes`（难度：⭐⭐⭐）

**题干**：在解析 SSE 流式响应时，httpx 提供两种迭代方式：

```python
# 方式 A
async for line in response.aiter_lines():
    if line.startswith("data:"):
        process(line[5:])

# 方式 B
async for chunk in response.aiter_bytes():
    buffer += chunk.decode("utf-8", errors="replace")
    *lines, buffer = buffer.split("\n")
    for line in lines:
        if line.startswith("data:"):
            process(line[5:])
```

1. 方式 A（`aiter_lines`）内部是怎么处理 TCP 分包导致的断行的？需要自己写 buffer 吗？
2. 什么场景下方式 B 优于方式 A？什么场景下方式 A 就够了？
3. `errors="replace"` 的作用是什么？如果改成 `errors="strict"` 会发生什么？

<details>
<summary>参考答案</summary>

1. **不需要自己写 buffer。** httpx 内部 `LineDecoder` 维护了 byte buffer，按 `\n` 切分后，不完整行留在 buffer 中，等下一个 chunk 到达后拼接。所以 TCP 断行对 `aiter_lines()` 透明。

2. **方式 A 够用的场景**：
   - 按行分隔的文本协议（SSE、CSV、逐行日志）
   - 行长度在合理范围内
   
   **需要方式 B 的场景**：
   - 二进制协议（protobuf、MessagePack）
   - 自定义分隔符（不是 `\n`）
   - 需要逐块处理而不等整行（如逐字节的实时控制指令）
   - 行可能非常长（几百 MB 的一行 JSON），`aiter_lines` 会把整行加载到内存

3. `errors="replace"`：解码遇到无效 UTF-8 字节时，用 `�`（替换字符）代替，不抛异常。`errors="strict"`：遇到无效字节直接抛 `UnicodeDecodeError`。在流式场景下选 `replace` 是合理的——宁可丢一个字符，也不能因为一个字节损坏就中断整个连接。
</details>

---

### 第 14 题：`load_dotenv()` 在多个文件中重复调用（难度：⭐⭐）

**题干**：项目中 `load_dotenv()` 被调用了三次：

```python
# main.py
from dotenv import load_dotenv
load_dotenv(Path(__file__).resolve().parent / ".env")

# auth.py
load_dotenv(Path(__file__).resolve().parent / ".env")

# database.py
load_dotenv(Path(__file__).resolve().parent / ".env")
```

1. 为什么要用 `Path(__file__).resolve().parent / ".env"` 而不是简单的 `".env"`？
2. `load_dotenv()` 多次调用会重复加载吗？已存在的环境变量会被覆盖吗？
3. 如何消除这个重复——让 `load_dotenv` 只调一次？

<details>
<summary>参考答案</summary>

1. **当前工作目录不一定等于 `server/`。**
   ```
   # 场景 1：从 server/ 启动
   cd server && python main.py        → 工作目录 = server/
   load_dotenv(".env")                → 加载 server/.env ✅

   # 场景 2：从项目根目录启动
   python server/main.py              → 工作目录 = 项目根/
   load_dotenv(".env")                → 加载 项目根/.env ❌（可能不存在或不是目标文件）
   ```
   用 `Path(__file__)` 确保路径始终相对于**文件所在目录**，与启动位置无关。

2. **不会覆盖。** `load_dotenv(override=False)`（默认）只在环境变量**不存在**时才设置。多次调用是幂等的——第一次加载生效，后续调用发现已存在则跳过。但这是冗余代码，`main.py` 最先执行（因为它 import 了其他模块），所以实际上 `main.py` 里的那次调用已经完成了加载。

3. 消除重复：只在 `main.py` 中调一次，放在**所有 import 语句之前**：
   ```python
   # main.py
   from pathlib import Path
   from dotenv import load_dotenv
   load_dotenv(Path(__file__).resolve().parent / ".env")

   # 后面的 import 才能读到正确的环境变量
   from routers import chat, auth, dify
   from database import engine, Base
   ```
   `auth.py` 和 `database.py` 中删掉 `load_dotenv` 调用。但要确保 `main.py` 的 `load_dotenv` 在 `import auth` 之前执行。
</details>

---

### 第 15 题：`rstrip("/")` URL 拼接模式（难度：⭐⭐）

**题干**：在适配器初始化中拼接 API URL：

```python
self.base_url = (os.getenv("DIFY_API_BASE", "https://api.dify.ai")).rstrip("/")

# 使用时
url = f"{self.base_url}/v1/chat-messages"
```

1. `rstrip("/")` 的作用是什么？如果不用它，什么问题可能发生？
2. 如果用户在 `.env` 中写了 `DIFY_API_BASE=https://api.dify.ai/v1`（带版本号），拼接结果是什么？这是 bug 还是 feature？
3. Python 标准库 `urllib.parse.urljoin` 能解决这个问题吗？为什么代码没有用它？

<details>
<summary>参考答案</summary>

1. 防止**双斜杠**：
   ```
   用户输入: https://api.dify.ai/
   不用 rstrip: https://api.dify.ai//v1/chat-messages  ← 双斜杠
   用 rstrip:   https://api.dify.ai/v1/chat-messages   ← 正确
   ```

2. 拼接结果是 `https://api.dify.ai/v1/v1/chat-messages`。`rstrip("/")` 只去掉末尾斜杠，不去掉路径段。如果用户带了 `/v1`，就会重复。这是**潜在的 bug**。正确的做法是在文档中明确说明「不要带 `/v1`，程序会自动拼接」，并在初始化时打印警告：
   ```python
   if "/v1" in self.base_url:
       print(f"[WARN] DIFY_API_BASE 不应包含 /v1 路径，请检查配置")
   ```

3. `urljoin` 行为不同：
   ```python
   from urllib.parse import urljoin
   urljoin("https://api.dify.ai", "/v1/chat-messages")
   # → "https://api.dify.ai/v1/chat-messages" ✅

   urljoin("https://api.dify.ai/", "/v1/chat-messages")
   # → "https://api.dify.ai/v1/chat-messages" ✅（自动处理了末尾斜杠）

   urljoin("https://api.dify.ai/v1", "/v1/chat-messages")
   # → "https://api.dify.ai/v1/chat-messages" ✅（路径被替换）
   
   urljoin("https://api.dify.ai/v1", "chat-messages")
   # → "https://api.dify.ai/chat-messages" ❌（v1 被替换掉了！）
   ```
   `urljoin` 对绝对路径（以 `/` 开头）会**替换整个路径段**，对相对路径则追加。行为复杂，不容易预测。对于固定的「base + 固定子路径」场景，`rstrip` + f-string 更直观可控。
</details>

---

## 总结

### 6 个真实项目困难

| 困难 | 涉及 Python 技能 | 难度 |
|------|-----------------|------|
| Dify SSE 三种格式解析 | `async for`、`dict.get()` 链式、`"".join()` | ⭐⭐⭐ |
| httpx 异步流式客户端 | `asyncio`、`aiter_lines()`、`async with` | ⭐⭐⭐ |
| JWT + Depends 性能优化 | FastAPI 依赖注入、Redis 缓存、JWT 设计 | ⭐⭐⭐ |
| MySQL upsert 原生 SQL | SQLAlchemy `text()`、参数化查询、并发安全 | ⭐⭐ |
| 双平台策略模式 | 设计模式、单例、装饰器、注册表 | ⭐⭐ |
| 全局异常处理 | 日志规范、`str(exc)` 安全、异常分类 | ⭐⭐ |

### 15 道配套面试题

| # | 题目 | 难度 | 考察点 |
|---|------|------|--------|
| 1 | SSE 流式解析：找 5 个边界问题 | ⭐⭐⭐ | `async for`、`json.loads`、字符串拼接、事件类型兼容 |
| 2 | 链式 `.get()` vs `[]` 安全取值 | ⭐⭐ | 防御性编程、`KeyError` vs `TypeError` |
| 3 | httpx async vs requests 同步 | ⭐⭐ | asyncio 事件循环、线程池、并发差异 |
| 4 | 策略模式 + 注册表 + 线程安全单例 | ⭐⭐ | 设计模式、双重检查锁、OCP |
| 5 | 异常处理：`str(exc)` 安全 & 异常分类 | ⭐⭐ | 日志规范、生产环境安全 |
| 6 | 数据库 upsert 并发安全 | ⭐⭐⭐ | 原子 SQL、竞态窗口、PG 迁移 |
| 7 | asyncio 多级降级熔断设计 | ⭐⭐⭐ | `wait_for`、`create_task`、健康探测 |
| 8 | bcrypt 72 字节截断 & UTF-8 编码 | ⭐⭐⭐ | 哈希算法限制、字符串编码 |
| 9 | Pydantic 请求体校验 & 类型安全 | ⭐⭐ | `Field(...)`、自动类型转换、422 |
| 10 | `get_db` — `yield` + `finally` 生命周期 | ⭐⭐⭐ | 生成器上下文管理、事务管理 |
| 11 | `create_all()` 模块导入时执行 | ⭐⭐ | SQLAlchemy metadata、Alembic 迁移 |
| 12 | `os.getenv()` 类型陷阱 | ⭐⭐ | 类型转换、pydantic-settings |
| 13 | `aiter_lines` vs `aiter_bytes` | ⭐⭐⭐ | LineDecoder 原理、二进制协议 |
| 14 | `load_dotenv()` 重复调用 | ⭐⭐ | 工作目录、`Path(__file__)`、幂等性 |
| 15 | `rstrip("/")` URL 拼接模式 | ⭐⭐ | `urljoin` 对比、边界情况 |

| 困难 | 涉及 Python 技能 | 难度 |
|------|-----------------|------|
| Dify SSE 三种格式解析 | `async for`、`dict.get()` 链式、`"".join()` | ⭐⭐⭐ |
| httpx 异步流式客户端 | `asyncio`、`aiter_lines()`、`async with` | ⭐⭐⭐ |
| JWT + Depends 性能优化 | FastAPI 依赖注入、Redis 缓存、JWT 设计 | ⭐⭐⭐ |
| MySQL upsert 原生 SQL | SQLAlchemy `text()`、参数化查询、并发安全 | ⭐⭐ |
| 双平台策略模式 | 设计模式、单例、装饰器、注册表 | ⭐⭐ |
| 全局异常处理 | 日志规范、`str(exc)` 安全、异常分类 | ⭐⭐ |

---

> **文档生成时间**：2026-06-22
> **基于项目**：D:\heima（健康助手 — FastAPI + Coze/Dify + 异步流式解析）
