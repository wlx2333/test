"""
健康助手 — FastAPI 后端入口
"""
import os
from pathlib import Path

from dotenv import load_dotenv
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from routers import chat, auth, dify
from database import engine, Base
from models import User  # noqa: F401  — 确保模型被导入以便 create_all 识别

# 加载 .env 文件
load_dotenv(Path(__file__).resolve().parent / ".env")

PORT = int(os.getenv("PORT", "8081"))

app = FastAPI(title="健康助手", version="1.0.0")

# ── CORS 中间件 ──────────────────────────────
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# ── API 路由 ─────────────────────────────────
app.include_router(chat.router, prefix="/api")
app.include_router(auth.router, prefix="/api")
app.include_router(dify.router, prefix="/api")

# ── 全局异常处理 ─────────────────────────────
@app.exception_handler(Exception)
async def global_exception_handler(_request: Request, exc: Exception):
    return JSONResponse(
        status_code=500,
        content={"success": False, "error": str(exc)},
    )


# ── 启动时自动创建数据库表 ─────────────────────
Base.metadata.create_all(bind=engine)


# ── 静态文件（前端页面） ───────────────────────
public_dir = Path(__file__).resolve().parent.parent / "public"
if public_dir.is_dir():
    app.mount("/", StaticFiles(directory=str(public_dir), html=True), name="static")


# ── 启动入口 ─────────────────────────────────
def main():
    import uvicorn
    print("")
    print("  健康助手 (FastAPI) started")
    print(f"  URL: http://localhost:{PORT}")
    print(f"  AI Backend: {os.getenv('AI_PROVIDER', 'coze')}")
    print("")
    uvicorn.run("server.main:app", host="0.0.0.0", port=PORT, reload=True)


if __name__ == "__main__":
    main()
