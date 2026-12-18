"""Server-only, bounded Gemini calls. Never include provider bodies or credentials in errors."""
import json
import logging
import re
import os
from pathlib import Path
from urllib.request import Request, urlopen

from . import prompts
from .output_gate import validate_minimal
from ..attribution_config import CONFIG
from ..dashboard.attribution_rules import compute_attribution, explanation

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
        """One generation, then the shared gate. Invalid prose never escapes in any mode."""
        event = evidence.get("mode") == "event"
        news = evidence.get("news") or {}
        rules = evidence.get("rules") or compute_attribution(
            evidence.get("reaction"), news.get("polarity"), news.get("confidence"),
            evidence.get("concurrentNews", []), news.get("evidence_scope"))
        evidence = dict(evidence, rules=rules)
        raw_text = ""
        try:
            raw_text = self.generate(prompts.instruction(evidence.get("mode")), evidence,
                                     prompts.EVENT_SCHEMA if event else prompts.CHAT_SCHEMA,
                                     "low" if event else "minimal")
            raw = json.loads(raw_text)
            if not isinstance(raw, dict):
                raise Unavailable()
            if event:
                if set(raw) != set(prompts.EVENT_SCHEMA["required"]):
                    raise Unavailable()
                card = card_from(raw, rules, evidence)
                findings = validate_minimal(raw, evidence)
                result = dict(text=render(card), card=card)
            else:
                if set(raw) != set(prompts.CHAT_SCHEMA["required"]):
                    raise Unavailable()
                answer = _text(raw["answer_markdown"], 6000)
                refs = raw["cited_fields"]
                findings = validate_minimal(answer, evidence, refs)
                if news and not refs:
                    findings.append(dict(invariant_id="I1", passed=False, detail="missing_event_citations"))
                result = dict(text=answer, answer_markdown=answer, cited_fields=refs)
            if findings:
                logging.getLogger(__name__).warning("ai_output_rejected %s", json.dumps(dict(
                    event_id=evidence.get("event_id"), ticker=evidence.get("ticker"),
                    prompt_version=prompts.VERSION, findings=findings), ensure_ascii=False))
                return fallback(evidence, rules)
            return dict(result, degraded=False, rules=rules, promptVersion=prompts.VERSION)
        except (Unavailable, ValueError, KeyError, TypeError, AttributeError, RecursionError):
            logging.getLogger(__name__).warning("ai_output_rejected %s", json.dumps(dict(
                event_id=evidence.get("event_id"), ticker=evidence.get("ticker"),
                prompt_version=prompts.VERSION, rule="schema_or_provider_unavailable"), ensure_ascii=False))
            return fallback(evidence, rules)


def _text(value, limit=600):
    if not isinstance(value, str) or not value.strip() or len(value) > limit:
        raise Unavailable()
    return value.strip()


def card_from(raw, rules, evidence):
    """Only explanations come from the model. Labels and other-event lists are server owned."""
    zh = bool(re.search(r"[\u4e00-\u9fff]", evidence.get("question", "")))
    watch = raw["what_to_watch"]
    if not isinstance(watch, list) or len(watch) > 2:
        raise Unavailable()
    no_data = rules["consistency_label"] == "insufficient_data"
    for key in ("integrated_read", "event", "price_reaction_note", "consistency_explanation", "attribution_explanation"):
        _text(raw[key], 1800 if key == "integrated_read" else 600)
    return dict(synthesis=_text(raw["integrated_read"], 1800), event=_text(raw["event"]),
                mechanism=_text(raw["mechanism"]), caveat=_text(raw["caveat"]),
                reaction=explanation("insufficient_data", zh) if no_data else _text(raw["price_reaction_note"]),
                consistency=dict(verdict=rules["consistency_label"], explanation=(
                    explanation("insufficient_data", zh) if no_data else _text(raw["consistency_explanation"]))),
                confounders=[] if no_data else [n["title"] + " · " + n["published_at"]
                    for n in evidence.get("concurrentNews", [])],
                strength=dict(level=rules["attribution_label"], reason=explanation(rules["attribution_label"], zh)),
                attribution_explanation=explanation("insufficient_data", zh) if no_data else raw["attribution_explanation"],
                watch=[_text(w, 300) for w in watch])


def fallback(evidence, rules):
    zh = bool(re.search(r"[\u4e00-\u9fff]", evidence.get("question", "")))
    text = CONFIG["glossary"]["unavailable"]["zh" if zh else "en"]
    card = dict(synthesis=text, event="请参阅当前选中的新闻。" if zh else "See the selected event headline.",
                reaction=explanation(rules["consistency_label"], zh),
                consistency=dict(verdict=rules["consistency_label"], explanation=explanation(rules["consistency_label"], zh)),
                confounders=[], strength=dict(level=rules["attribution_label"], reason=explanation(rules["attribution_label"], zh)),
                watch=[])
    return dict(text=text, card=card, rules=rules, degraded=True, cited_fields=[],
                answer_markdown=text, promptVersion=prompts.VERSION)


def render(card):
    """Plain-text fallback for clients that do not draw the card."""
    lines = [card["synthesis"], card["event"], card["mechanism"], card["reaction"],
             f"[{card['consistency']['verdict']}] {card['consistency']['explanation']}"]
    lines += [f"- {c}" for c in card["confounders"]]
    lines.append(f"[{card['strength']['level']}] {card['strength']['reason']}")
    if card.get("attribution_explanation"):
        lines.append(card["attribution_explanation"])
    lines.append(card["caveat"])
    lines += [f"- {w}" for w in card["watch"]]
    return "\n".join(lines)
