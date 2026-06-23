"""
Dify 回调接口 — 供 Dify Chatflow HTTP 节点调用，操作用户信息
"""
from fastapi import APIRouter
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.orm import Session

from database import SessionLocal

router = APIRouter()


class UpsertUserInfoRequest(BaseModel):
    username: str = Field(..., description="用户名")
    height: float | None = Field(None, description="身高，单位米，例如 1.75")
    weight: float | None = Field(None, description="体重，单位千克，例如 65.5")


@router.post("/dify/userinfo/upsert")
def upsert_user_info(req: UpsertUserInfoRequest):
    """
    POST /api/dify/userinfo/upsert

    Dify 传入 username + height/weight，后端做 INSERT … ON DUPLICATE UPDATE
    不存在则插入，已存在则更新。
    """
    db: Session = SessionLocal()
    try:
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
        return {"success": True, "message": f"用户 {req.username} 信息已更新"}
    except Exception as e:
        db.rollback()
        return {"success": False, "error": str(e)}
    finally:
        db.close()
