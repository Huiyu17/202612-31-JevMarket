"""Server-only, bounded Gemini calls. Never include provider bodies or credentials in errors."""
import json
import os
from pathlib import Path
from urllib.request import Request, urlopen

from . import prompts

MODEL = "gemini-3.1-flash-lite"


class Unavailable(Exception):
    pass


def configured():
    path = os.getenv("JEV_GEMINI_KEY_FILE")
    try:
        key = (Path(path).read_text() if path else os.getenv("GEMINI_API_KEY", "")).strip()
    except (OSError, UnicodeError):
        return None  # a missing optional credential must not take down the reader
    return Gemini(key) if key else None


class Gemini:
    model = MODEL

    def __init__(self, key):
        self._key = key

    def generate(self, instruction, evidence, schema=None, thinking="minimal"):
        config = {"maxOutputTokens": 1536, "thinkingConfig": {"thinkingLevel": thinking}}
        if schema:
            config.update(responseMimeType="application/json", responseJsonSchema=schema)
        data = {"systemInstruction": {"parts": [{"text": instruction}]},
                "contents": [{"parts": [{"text": json.dumps(evidence, ensure_ascii=False, allow_nan=False)}]}],
                "generationConfig": config}
        request = Request(f"https://generativelanguage.googleapis.com/v1beta/models/{self.model}:generateContent",
                          data=json.dumps(data).encode(),
                          headers={"Content-Type": "application/json", "x-goog-api-key": self._key})
        try:
            with urlopen(request, timeout=18) as response:
                result = json.loads(response.read(65536))["candidates"][0]
            if result["finishReason"] != "STOP":
                raise Unavailable()
            text = "".join(part.get("text", "") for part in result["content"]["parts"]
                           if not part.get("thought")).strip()
            if not text or len(text) > 10000:
                raise Unavailable()
            return text
        except (OSError, ValueError, KeyError, IndexError, TypeError, AttributeError):
            raise Unavailable() from None

    def analyze(self, evidence):
        """Event mode returns a validated card plus a plain-text rendering; chat mode returns Markdown."""
        instruction = prompts.instruction(evidence.get("mode"))
        if evidence.get("mode") != "event":
            return dict(text=self.generate(instruction, evidence), promptVersion=prompts.VERSION)
        ceiling = strength_ceiling(evidence)
        evidence = dict(evidence, strengthCeiling=ceiling)
        try:
            raw = json.loads(self.generate(instruction, evidence, prompts.event_schema(ceiling), "low"))
        except ValueError:
            raise Unavailable() from None
        card = card_from(raw, evidence.get("consistencyHint", "unclear"), ceiling)
        titles = {item["title"] for item in evidence.get("concurrentNews", [])}
        card["confounders"] = list(dict.fromkeys(c for c in card["confounders"] if c in titles))[:3]
        return dict(text=render(card), card=card, promptVersion=prompts.VERSION)


def _text(value, limit=600):
    if not isinstance(value, str) or not value.strip():
        raise Unavailable()
    return value.strip()[:limit]


def strength_ceiling(evidence):
    """Evidence quality caps the model's attribution confidence; never a causal verdict."""
    news, move = evidence.get("news", {}), evidence.get("reaction") or {}
    windows = [move.get("r_5m"), move.get("r_30m")]
    confidence = news.get("confidence")
    if evidence.get("consistencyHint") == "unclear" or confidence is None or confidence < .55 or all(v is None for v in windows):
        return "weak"
    if evidence.get("consistencyHint") == "aligned" and news.get("evidence_scope") == "source_summary" \
            and all(v is not None for v in windows) and not evidence.get("concurrentNews"):
        return "strong"
    return "medium"


def card_from(raw, hint, ceiling):
    """Fail closed on malformed output; code, not the model, owns the direction verdict."""
    try:
        consistency, strength = raw["consistency"], raw["strength"]
        level = strength["level"]
        if level not in prompts.allowed_strengths(ceiling) or not isinstance(raw["confounders"], list) \
                or not isinstance(raw["watch"], list):
            raise Unavailable()
        return dict(synthesis=_text(raw["synthesis"], 1200), event=_text(raw["event"]), reaction=_text(raw["reaction"]),
                    mechanism=_text(raw["mechanism"]), caveat=_text(raw["caveat"]),
                    consistency=dict(verdict=hint, explanation=_text(consistency["explanation"])),
                    confounders=[_text(c, 350) for c in raw["confounders"][:3]],
                    strength=dict(level=level, reason=_text(strength["reason"])),
                    watch=[_text(w, 300) for w in raw["watch"][:2]] or [])
    except (KeyError, TypeError, AttributeError):
        raise Unavailable() from None


def render(card):
    """Plain-text fallback for clients that do not draw the card."""
    lines = [card["synthesis"], card["event"], card["mechanism"], card["reaction"],
             f"[{card['consistency']['verdict']}] {card['consistency']['explanation']}"]
    lines += [f"- {c}" for c in card["confounders"]]
    lines.append(f"[{card['strength']['level']}] {card['strength']['reason']}")
    lines.append(card["caveat"])
    lines += [f"- {w}" for w in card["watch"]]
    return "\n".join(lines)
