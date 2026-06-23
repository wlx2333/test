"""
路由层 — 用户认证（注册 / 登录 / 获取当前用户）
"""
from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from database import get_db
from models import User
from auth import hash_password, verify_password, create_token, get_current_user

router = APIRouter(tags=["auth"])


class AuthRequest(BaseModel):
    username: str = Field(..., min_length=1, max_length=50, description="用户名")
    password: str = Field(..., min_length=1, max_length=100, description="密码")


@router.post("/auth/register")
async def register(req: AuthRequest, db: Session = Depends(get_db)):
    """注册新用户，成功直接返回 token"""
    username = req.username.strip()
    password = req.password.strip()

    if not username or not password:
        return {"success": False, "error": "用户名和密码不能为空"}

    existing = db.query(User).filter(User.username == username).first()
    if existing:
        return {"success": False, "error": "用户名已存在"}

    user = User(
        username=username,
        password_hash=hash_password(password),
    )
    db.add(user)
    db.commit()
    db.refresh(user)

    token = create_token(user.id, user.username)
    return {"success": True, "token": token, "username": user.username}


@router.post("/auth/login")
async def login(req: AuthRequest, db: Session = Depends(get_db)):
    """登录，验证凭据返回 token"""
    username = req.username.strip()
    password = req.password.strip()

    if not username or not password:
        return {"success": False, "error": "用户名和密码不能为空"}

    user = db.query(User).filter(User.username == username).first()
    if user is None or not verify_password(password, user.password_hash):
        return {"success": False, "error": "用户名或密码错误"}

    token = create_token(user.id, user.username)
    return {"success": True, "token": token, "username": user.username}


@router.get("/auth/me")
async def me(user: User = Depends(get_current_user)):
    """获取当前登录用户信息"""
    return {"success": True, "username": user.username, "createdAt": user.created_at.isoformat()}
