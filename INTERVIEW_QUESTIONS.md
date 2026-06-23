# 健康助手项目 — Python 面试题

---

## 基础题

### 1. FastAPI 依赖注入（Depends）的工作原理是什么？请结合项目代码举例说明。

**考察点**：FastAPI 依赖注入机制

**参考代码**：`server/routers/chat.py:23`、`server/auth.py:64-77`

```python
@router.post("/chat")
async def chat(req: ChatRequest, user: User = Depends(get_current_user)):
```

- `Depends` 是如何实现"自动调用函数并注入返回值"的？
- 如果 `get_current_user` 中抛出了 `HTTPException`，FastAPI 会如何处理？
- 依赖可以嵌套吗？请以 `get_current_user` → `get_db` 为例说明。

---

### 2. 下面这段代码有什么潜在问题？如何改进？

**考察点**：Python 类型注解、可变默认值、空值处理

```python
# server/auth.py:52
def verify_token(token: str) -> dict | None:
    try:
        return jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGORITHM])
    except JWTError:
        return None
```

- `dict | None` 这种类型注解需要什么 Python 版本？
- 函数返回 `None` 时，调用方 `get_current_user` 是如何处理的？是否安全？
- 如果 JWT 过期（`exp` 字段），`jwt.decode` 会抛出什么异常？会被 `JWTError` 捕获吗？

---

## 进阶题

### 3. 项目中 `ai_service.py` 使用了哪些设计模式？请逐一分析其优缺点。

**考察点**：设计模式识别与分析

**参考代码**：`server/services/ai_service.py`

涉及的模式：
- **适配器模式**（Adapter）：`CozeAdapter` / `DifyAdapter` 统一了不同 AI 后端的接口
- **门面模式**（Facade）：`AIService` 对外隐藏了后端选择逻辑
- **单例模式**（Singleton）：模块级 `_ai_service` + `get_ai_service()` 惰性初始化

追问：
- `get_ai_service()` 实现的单例是线程安全的吗？在异步 FastAPI 中会不会有问题？
- 如果要新增第三个 AI 后端（如 OpenAI），需要改哪些地方？这符合开闭原则吗？
- `AIService.__init__` 中根据环境变量选择适配器，有没有更优雅的注册方式？

---

### 4. 分析项目中 SSE（Server-Sent Events）流式解析的实现，指出潜在问题。

**考察点**：异步编程、网络协议解析、健壮性

**参考代码**：`server/services/ai_service.py:75-107`（CozeAdapter._parse_sse）和 `server/services/ai_service.py:161-227`（DifyAdapter._parse_sse）

```python
async for line in response.aiter_lines():
    if not line.startswith("data:"):
        continue
    json_str = line[5:].strip()
    # ...
```

- `aiter_lines()` 是按 `\n` 分割的吗？如果 SSE 事件中包含多行 data（以 `\n` 分隔），上面的解析逻辑还能正确工作吗？
- 两个 `_parse_sse` 方法中有大量重复的 SSE 解析逻辑，如何重构以减少重复？
- `httpx.AsyncClient(timeout=60)` 中的 timeout 覆盖了哪些超时？如果 SSE 流长时间没有数据（比如用户思考很久），会触发超时吗？

---

### 5. 项目中数据库会话管理是否存在风险？请结合 FastAPI 的异步特性分析。

**考察点**：SQLAlchemy 会话管理、异步并发、资源泄漏

**参考代码**：`server/database.py:21-27`、`server/routers/dify.py:28`

```python
# database.py — 正常的依赖注入方式
def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()

# dify.py — 手动管理会话
db: Session = SessionLocal()
try:
    # ...
finally:
    db.close()
```

- `get_db()` 是一个生成器函数，FastAPI 如何保证 `finally` 块一定会执行？
- `dify.py` 中手动创建/关闭会话的方式与 `get_db()` 依赖注入相比，各有什么优缺点？
- 项目中所有数据库操作都是同步的（`def` 而非 `async def`），在 FastAPI 的 `async def` 路由函数中调用同步数据库操作会发生什么？会阻塞事件循环吗？
- `database.py:16` 创建引擎时 `pool_size=5`，这个参数的含义是什么？在高并发场景下 5 个连接够用吗？

---

## 高阶题

### 6. 如果你要为此项目添加"对话历史持久化"功能（将每次 AI 对话存入数据库），请设计完整的实现方案。

**考察点**：系统设计、数据库建模、API 设计

要求涵盖：
- 数据模型设计（需要哪些表？字段和关系如何？）
- API 接口设计（增删改查）
- 与现有 `conversationId` 机制的对接
- 分页和性能考虑
- 安全性考虑（用户只能访问自己的对话）

---

### 7. `verify_password` 中截断密码到 72 字节的做法是否正确？请深入分析 bcrypt 的特性和这个实现的潜在问题。

**考察点**：安全意识、密码学基础、库特性理解

**参考代码**：`server/auth.py:23-32`

```python
def hash_password(plain: str) -> str:
    pwd_bytes = plain.encode("utf-8")[:72]
    salt = _bcrypt.gensalt()
    return _bcrypt.hashpw(pwd_bytes, salt).decode("utf-8")

def verify_password(plain: str, hashed: str) -> bool:
    pwd_bytes = plain.encode("utf-8")[:72]
    return _bcrypt.checkpw(pwd_bytes, hashed.encode("utf-8"))
```

- bcrypt 的 72 字节限制是算法本身的规定还是库的限制？
- 截断到 72 字节后，如果用户密码的 UTF-8 编码在第 72 字节恰好截断了多字节字符（如中文 emoji），会发生什么？
- 有没有更好的处理方式？（提示：可以考虑 SHA-256 预哈希）
- `verify_password` 中的 `[:72]` 截断与 `hash_password` 保持一致，这种一致性为什么很重要？

---

### 8. 请审查 `dify.py` 中 `ON DUPLICATE KEY UPDATE` 的 SQL 实现，讨论其正确性和潜在改进。

**考察点**：SQL 编写能力、MySQL 特性、边界条件

**参考代码**：`server/routers/dify.py:30-43`

```python
db.execute(
    text(
        "INSERT INTO userinfo (username, height, weight) "
        "VALUES (:username, :height, :weight) "
        "ON DUPLICATE KEY UPDATE "
        "height = COALESCE(VALUES(height), userinfo.height), "
        "weight = COALESCE(VALUES(weight), userinfo.weight)"
    ),
    # ...
)
```

- `ON DUPLICATE KEY UPDATE` 是 MySQL 特有的语法，如果将来切换到 PostgreSQL，应该如何改写？（提示：`INSERT ... ON CONFLICT`）
- `COALESCE(VALUES(height), userinfo.height)` 这个逻辑的含义是什么？当请求中 `height` 为 `None` 时会怎样？
- 如果并发请求同时对同一用户执行 upsert，MySQL 的默认隔离级别（REPEATABLE READ）下会出现问题吗？
- 为什么要使用 `text()` 而不是 SQLAlchemy ORM 的方式（如 `db.merge()`）？各有什么优劣？

---

### 9. 项目中的密码哈希使用同步 `bcrypt`，而 FastAPI 路由是 `async def`。这会有性能问题吗？请给出优化方案。

**考察点**：同步/异步混用、事件循环阻塞、性能优化

**参考代码**：`server/auth.py:23-32`、`server/routers/auth.py:20`

- `bcrypt.hashpw` 是一个 CPU 密集型操作，在 `async def` 路由中调用它会阻塞事件循环吗？
- 如果需要优化，有哪些方案？（`run_in_executor`、使用 `bcrypt` 的异步封装、降低 work factor）
- FastAPI 文档建议：如果路由全部使用 `async def`，则所有阻塞操作都应该放到线程池中执行。你认为这个项目的实际情况是否需要遵循这个建议？

---

### 10. 如果让对此项目进行安全性审计，除密码处理外，你还会关注哪些问题？请列出至少 5 个。

**考察点**：全面的安全意识

可能的关注点：
- CORS 配置：`allow_origins=["*"]` + `allow_credentials=True` 的组合是否安全？
- JWT Secret：默认值是硬编码的，如果部署时忘记修改会怎样？
- SQL 注入：项目中使用参数化查询了吗？（`dify.py` 中的 `text()` + 参数绑定）
- 输入验证：`AuthRequest` 中 `password` 字段没有复杂度要求
- 错误消息泄露：全局异常处理器直接返回 `str(exc)` 是否可能泄露敏感信息？
- HTTPS：项目中有强制 HTTPS 的配置吗？

---
