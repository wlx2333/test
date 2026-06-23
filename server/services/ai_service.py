"""
AI 服务统一抽象层
支持 Coze 和 Dify 两种后端，只需在 .env 中切换 AI_PROVIDER
"""
import json
import os
import re
from typing import Any

import httpx


def _clean_escapes(text: str) -> str:
    """还原 Dify 响应中可能出现的字面量转义序列（\\n \\t \\r \\\" \\\\）"""
    # 注意替换顺序：多字符先替换，防止 \\ 被先吃掉
    text = text.replace('\\n', '\n')
    text = text.replace('\\t', '\t')
    text = text.replace('\\r', '\r')
    text = text.replace('\\"', '"')
    text = text.replace('\\\\', '\\')
    return text


class CozeAdapter:
    """Coze v3 API 适配器（流式 SSE 模式）"""

    def __init__(self):
        self.base_url = (os.getenv("COZE_API_BASE", "https://api.coze.cn")).rstrip("/")
        self.bot_id = os.getenv("COZE_BOT_ID", "")
        self.api_key = os.getenv("COZE_API_KEY", "")
        self._validate("COZE_BOT_ID", self.bot_id)
        self._validate("COZE_API_KEY", self.api_key)

    @staticmethod
    def _validate(name: str, value: str):
        if not value or value.startswith("your_"):
            print(f"[WARN] env var {name} not set, please configure .env")

    async def chat(self, user_message: str, conversation_id: str | None) -> dict[str, Any]:
        """调用 Coze v3 /v3/chat（流式模式）并解析 SSE 返回"""
        payload: dict[str, Any] = {
            "bot_id": self.bot_id,
            "user_id": "recipe-user",
            "stream": True,
            "auto_save_history": True,
            "additional_messages": [
                {
                    "role": "user",
                    "content": user_message,
                    "content_type": "text",
                }
            ],
        }
        if conversation_id:
            payload["conversation_id"] = conversation_id

        async with httpx.AsyncClient(timeout=60) as client:
            async with client.stream(
                "POST",
                f"{self.base_url}/v3/chat",
                json=payload,
                headers={
                    "Authorization": f"Bearer {self.api_key}",
                    "Content-Type": "application/json",
                    "Accept": "text/event-stream",
                },
            ) as response:
                reply, new_conversation_id = await self._parse_sse(response)

        return {
            "reply": reply or "（未获取到回复，请检查 Bot 配置或 Bot 人设 Prompt 是否正确）",
            "conversationId": new_conversation_id or conversation_id,
        }

    async def _parse_sse(self, response: httpx.Response) -> tuple[str, str | None]:
        """解析 SSE 流式响应，收集 answer delta 和 conversation_id"""
        reply_parts: list[str] = []
        conversation_id: str | None = None

        async for line in response.aiter_lines():
            if not line.startswith("data:"):
                continue
            json_str = line[5:].strip()
            if json_str == "[DONE]":
                continue
            try:
                event = json.loads(json_str)
            except json.JSONDecodeError:
                continue

            # 只处理 dict 类型的事件
            if not isinstance(event, dict):
                continue

            # 获取 conversation_id
            if event.get("conversation_id") and not conversation_id:
                conversation_id = event["conversation_id"]

            # 收集 type=answer 的 assistant 消息
            if (
                event.get("type") == "answer"
                and event.get("role") == "assistant"
                and event.get("content")
            ):
                reply_parts.append(event["content"])

        return "".join(reply_parts), conversation_id


class DifyAdapter:
    """Dify chat-messages API 适配器（流式 SSE 模式，兼容 Agent 应用）"""

    def __init__(self):
        self.base_url = (os.getenv("DIFY_API_BASE", "https://api.dify.ai")).rstrip("/")
        self.api_key = os.getenv("DIFY_API_KEY", "")
        self._validate("DIFY_API_KEY", self.api_key)

    @staticmethod
    def _validate(name: str, value: str):
        if not value or value.startswith("your_"):
            print(f"[WARN] env var {name} not set, please configure .env")

    async def chat(self, user_message: str, conversation_id: str | None) -> dict[str, Any]:
        """调用 Dify /v1/chat-messages（流式模式），兼容 Agent / Chatbot 应用"""
        payload: dict[str, Any] = {
            "inputs": {},
            "query": user_message,
            "response_mode": "streaming",
            "user": "recipe-user",
        }
        if conversation_id:
            payload["conversation_id"] = conversation_id

        async with httpx.AsyncClient(timeout=120) as client:
            async with client.stream(
                "POST",
                f"{self.base_url}/v1/chat-messages",
                json=payload,
                headers={
                    "Authorization": f"Bearer {self.api_key}",
                    "Content-Type": "application/json",
                    "Accept": "text/event-stream",
                },
            ) as resp:
                if not resp.is_success:
                    body = await resp.aread()
                    msg = body.decode("utf-8", errors="replace")[:300]
                    raise RuntimeError(
                        f"Dify API 返回错误（HTTP {resp.status_code}）：{msg}"
                    )
                reply, new_conversation_id = await self._parse_sse(resp)

        # 还原 Dify 响应中可能出现的字面量转义序列
        reply = _clean_escapes(reply) if reply else reply

        return {
            "reply": reply or "（未获取到回复，请检查 Dify 应用配置）",
            "conversationId": new_conversation_id or conversation_id,
        }

    async def _parse_sse(self, response: httpx.Response) -> tuple[str, str | None]:
        """解析 Dify 的 SSE 流，拼接 answer，获取 conversation_id

        兼容三种应用类型：
        - Chatbot → event: message
        - Agent   → event: agent_message
        - Chatflow → event: text_chunk（Answer 节点输出）
        """
        reply_parts: list[str] = []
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

            if not isinstance(event, dict):
                continue

            event_type = event.get("event", "")

            # 收集 conversation_id
            cid = event.get("conversation_id")
            if cid:
                conversation_id = cid

            # Dify 返回 error 事件
            if event_type == "error":
                error_msg = event.get("message", "未知 Dify 错误")
                break

            # Chatflow workflow 失败
            if event_type == "workflow_finished":
                status = event.get("data", {}).get("status", "")
                if status == "failed":
                    error_msg = event["data"].get("error", "Workflow 执行失败")
                    break
                # succeeded：取 outputs.text 作为备选（如果没有 text_chunk）
                if status == "succeeded" and not reply_parts:
                    outputs = event.get("data", {}).get("outputs", {})
                    answer = outputs.get("text") or outputs.get("answer") or ""
                    if answer:
                        reply_parts.append(str(answer))

            # Chatbot / Agent 应用的回复事件
            if event_type in ("message", "agent_message"):
                answer = event.get("answer", "")
                if answer:
                    reply_parts.append(answer)

            # Chatflow Answer 节点的流式文本块
            if event_type == "text_chunk":
                chunk = event.get("data", {}).get("text", "")
                if chunk:
                    reply_parts.append(chunk)

        if error_msg:
            raise RuntimeError(f"Dify 工作流执行失败：{error_msg}")

        return "".join(reply_parts), conversation_id


class AIService:
    """AI 服务门面 — 根据 AI_PROVIDER 环境变量选择适配器"""

    def __init__(self):
        provider = os.getenv("AI_PROVIDER", "coze")
        if provider == "coze":
            self.adapter = CozeAdapter()
        elif provider == "dify":
            self.adapter = DifyAdapter()
        else:
            raise ValueError(f"不支持的 AI_PROVIDER: {provider}，可选值: coze | dify")

    async def chat(self, user_message: str, conversation_id: str | None) -> dict[str, Any]:
        """发送对话消息，返回 AI 回复"""
        return await self.adapter.chat(user_message, conversation_id)


# ── 模块级单例 ────────────────────────────────
_ai_service: AIService | None = None


def get_ai_service() -> AIService:
    global _ai_service
    if _ai_service is None:
        _ai_service = AIService()
    return _ai_service
