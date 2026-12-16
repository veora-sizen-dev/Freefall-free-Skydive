"""Doubao Seed on Volcengine Ark's Responses API (Beijing)."""

from __future__ import annotations

import re
from collections.abc import AsyncIterator, Sequence

import httpx

from ..commands import NORM1000
from ..config import Config
from ._http import sse_json
from .base import Frame, Message, ProviderError, StreamTiming, ToolSpec
from .openai_responses import inputs


def _matches_final(response: dict, text: str, text_done: bool) -> bool:
    """A missing delta can reverse an instruction. Require at least one matching final text."""
    if "output" not in response:
        return text_done
    output = response["output"]
    if not isinstance(output, list):
        return False
    parts = []
    for item in output:
        if not isinstance(item, dict):
            return False
        if item.get("type") == "reasoning":
            continue
        if item.get("type") != "message" or item.get("status", "completed") != "completed":
            return False
        content = item.get("content")
        if not isinstance(content, list):
            return False
        for part in content:
            if not isinstance(part, dict) or part.get("type") != "output_text" or not isinstance(part.get("text"), str):
                return False
            parts.append(part["text"])
    return "".join(parts) == text


class ArkProvider:
    supports_images = True
    supports_audio_in = False  # Audio clips use the separate STT path.
    coordinate_space = NORM1000  # Seed can return resized-image pixels when asked for raw coordinates.

    def __init__(self, model: str, config: Config):
        self.model = model
        self.name = f"ark:{model}"
        self.base_url = config.base_url("ark")
        self._key = (config.api_key("ark") or "").strip()
        self.timing = StreamTiming()

    @property
    def key_missing(self) -> bool:
        return not self._key

    planner_note = (
        "Use the user's language for say and done. Prefer numbered controls when available. "
        "Give directions without acting for how-to questions. Submit each requested action once. "
        "Check the updated screen before reporting a result or attempting another action."
    )

    def stream(
        self,
        messages: list[Message],
        *,
        images: Sequence[Frame] = (),
        tools: Sequence[ToolSpec] = (),
        max_tokens: int = 800,
    ) -> AsyncIterator[str]:
        return self.responses(inputs(messages, images), max_tokens)

    def stream_json(
        self, messages: list[Message], *, images: Sequence[Frame] = (), max_tokens: int = 800
    ) -> AsyncIterator[str]:
        return self.responses(inputs(messages, images), max_tokens, json_object=True)

    async def responses(
        self, items: list[dict], max_tokens: int, *, transcript: bool = False, json_object: bool = False
    ) -> AsyncIterator[str]:
        if self.key_missing:
            raise ProviderError("missing ARK_API_KEY for Doubao")
        # The structured decider can have several risk checks in flight.
        timing = self.timing = StreamTiming()
        # A missing delta can turn "do not send" into "send", or change a
        # risk score while leaving valid JSON. Only planner lines stream early.
        check_final = transcript or json_object
        parts: list[str] = []
        text_done = False
        payload = {
            "model": self.model,
            "input": items,
            "stream": True,
            "store": False,
            "max_output_tokens": max_tokens,
            "reasoning": {"effort": "minimal"},
        }
        if json_object:
            payload["text"] = {"format": {"type": "json_object"}}
        events = sse_json(
            f"{self.base_url}/responses",
            headers={"Authorization": f"Bearer {self._key}"},
            payload=payload,
            timing=timing,
            base_url=self.base_url,
        )
        try:
            async for event in events:
                kind = event.get("type")
                if kind == "response.output_text.delta":
                    delta = event.get("delta")
                    if not isinstance(delta, str) or text_done:
                        break
                    if delta:
                        timing.mark_token()
                        if check_final:
                            parts.append(delta)
                        else:
                            yield delta
                elif check_final and kind == "response.output_text.done":
                    if text_done or event.get("text") != "".join(parts):
                        break
                    text_done = True
                elif kind == "response.completed":
                    response = event.get("response")
                    if (
                        not isinstance(response, dict)
                        or response.get("status") != "completed"
                        or response.get("error")
                        or response.get("incomplete_details")
                    ):
                        break
                    usage = response.get("usage")
                    if usage is not None and not isinstance(usage, dict):
                        break
                    counts = [(usage or {}).get(k) for k in ("input_tokens", "output_tokens")]
                    if any(n is not None and (type(n) is not int or n < 0) for n in counts):
                        break  # only validated counts enter the local timing log
                    text = "".join(parts)
                    if timing.first_token_at is None or (check_final and not _matches_final(response, text, text_done)):
                        break
                    timing.input_tokens, timing.output_tokens = counts
                    timing.mark_done()
                    if check_final:
                        yield text
                    return
                elif kind in (
                    "error",
                    "response.failed",
                    "response.incomplete",
                    "response.refusal.delta",
                    "response.refusal.done",
                ):
                    break
        except ProviderError as exc:
            # Even a short error from an upstream gateway can echo part of the input.
            code = re.match(r"HTTP (\d{3})\b", str(exc))
            raise ProviderError(f"Ark HTTP {code[1]}" if code else "Ark request failed") from None
        except httpx.HTTPError:
            raise ProviderError("Ark transport failed") from None
        finally:
            # Stop or replan can close the planner halfway through a reply.
            if close := getattr(events, "aclose", None):
                await close()
        raise ProviderError("Ark did not return a complete response")


def create(model: str, config: Config) -> ArkProvider:
    return ArkProvider(model, config)
