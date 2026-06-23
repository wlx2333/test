"""
认证工具 — 密码哈希 & JWT 签发/验证
"""
import os
from datetime import datetime, timedelta
from pathlib import Path

from dotenv import load_dotenv
from fastapi import Depends, HTTPException
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from jose import JWTError, jwt
from sqlalchemy.orm import Session

from database import get_db
from models import User

load_dotenv(Path(__file__).resolve().parent / ".env")

# ── 密码哈希 ──
import bcrypt as _bcrypt


def hash_password(plain: str) -> str:
    # bcrypt 最大 72 字节
    pwd_bytes = plain.encode("utf-8")[:72]
    salt = _bcrypt.gensalt()
    return _bcrypt.hashpw(pwd_bytes, salt).decode("utf-8")


def verify_password(plain: str, hashed: str) -> bool:
    pwd_bytes = plain.encode("utf-8")[:72]
    return _bcrypt.checkpw(pwd_bytes, hashed.encode("utf-8"))


# ── JWT ──
JWT_SECRET = os.getenv("JWT_SECRET", "your_jwt_secret_key_change_me")
JWT_ALGORITHM = os.getenv("JWT_ALGORITHM", "HS256")
JWT_EXPIRE_DAYS = int(os.getenv("JWT_EXPIRE_DAYS", "7"))


def create_token(user_id: int, username: str) -> str:
    """签发 JWT"""
    expire = datetime.utcnow() + timedelta(days=JWT_EXPIRE_DAYS)
    payload = {
        "sub": str(user_id),
        "username": username,
        "exp": expire,
    }
    return jwt.encode(payload, JWT_SECRET, algorithm=JWT_ALGORITHM)


def verify_token(token: str) -> dict | None:
    """验证 JWT，返回 payload 或 None"""
    try:
        return jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGORITHM])
    except JWTError:
        return None


# ── FastAPI 鉴权依赖 ──
_bearer = HTTPBearer(auto_error=False)


def get_current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer),
    db: Session = Depends(get_db),
) -> User:
    """从 Authorization: Bearer <token> 解析当前用户，未登录返回 401"""
    if credentials is None:
        raise HTTPException(status_code=401, detail="请先登录")
    payload = verify_token(credentials.credentials)
    if payload is None:
        raise HTTPException(status_code=401, detail="token 无效或已过期")
    user = db.query(User).filter(User.id == int(payload.get("sub", ""))).first()
    if user is None:
        raise HTTPException(status_code=401, detail="用户不存在")
    return user
