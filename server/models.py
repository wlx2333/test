"""
数据模型 — SQLAlchemy ORM
"""
from datetime import datetime

from sqlalchemy import Column, Integer, String, DateTime, Numeric

from database import Base


class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True, autoincrement=True)
    username = Column(String(50), unique=True, nullable=False, comment="用户名")
    password_hash = Column(String(255), nullable=False, comment="密码哈希")
    created_at = Column(DateTime, default=datetime.now, comment="创建时间")


class UserInfo(Base):
    __tablename__ = "userinfo"

    username = Column(String(50), primary_key=True, comment="用户名")
    height = Column(Numeric(5, 2), nullable=True, comment="身高，单位米")
    weight = Column(Numeric(5, 2), nullable=True, comment="体重，单位千克")
