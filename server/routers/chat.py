"""
路由层 — 聊天接口 & 健康检查
"""
import os

from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from services.ai_service import get_ai_service
from auth import get_current_user
from models import User

router = APIRouter()


class ChatRequest(BaseModel):
    message: str = Field(default="", description="用户消息")
    conversationId: str | None = Field(None, description="会话 ID，用于保持上下文")


@router.post("/chat")
async def chat(req: ChatRequest, user: User = Depends(get_current_user)):
    """
    POST /api/chat
    发送消息给 AI，获取健康饮食建议与菜谱推荐
    """
    message = req.message.strip()
    if not message:
        return JSONResponse(
            status_code=400,
            content={"success": False, "error": "消息不能为空"},
        )

    try:
        service = get_ai_service()
        result = await service.chat(message, req.conversationId)
        return {
            "success": True,
            "reply": result["reply"],
            "conversationId": result["conversationId"],
        }
    except Exception as err:
        return JSONResponse(
            status_code=500,
            content={"success": False, "error": str(err)},
        )


@router.get("/health")
async def health():
    """GET /api/health — 健康检查"""
    return {"status": "ok", "provider": os.getenv("AI_PROVIDER", "coze")}
