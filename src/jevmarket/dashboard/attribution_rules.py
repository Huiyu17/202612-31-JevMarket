"""Deterministic stage-one labels. Market/sector adjustment is deliberately phase two."""
from ..attribution_config import CONFIG


def consistency(polarity, confidence, move):
    if move is None:
        return "insufficient_data"
    if abs(move) < CONFIG["min_abs_return_pct"]:
        return "no_clear_reaction"
    if polarity not in ("positive", "negative") or confidence is None or confidence < CONFIG["min_sentiment_confidence"]:
        return "low_confidence"
    return "aligned" if (move > 0) == (polarity == "positive") else "diverged"


def compute_attribution(reaction, polarity, confidence, concurrent_news=(), evidence_scope=None):
    reaction = reaction or {}
    field = next((key for key in ("r_30m", "r_session") if reaction.get(key) is not None), None)
    verdict = consistency(polarity, confidence, reaction.get(field) if field else None)
    strength = verdict
    if verdict == "aligned":
        complete = reaction.get("r_5m") is not None and reaction.get("r_30m") is not None
        if not complete:
            strength = "weak"
        elif concurrent_news or evidence_scope != "source_summary":
            strength = "moderate"
        else:
            strength = "strong"
    return dict(consistency_label=verdict, attribution_label=strength, return_field=field,
                basis="raw_return_not_market_adjusted", rule_version=CONFIG["version"])


def explanation(label, zh=False):
    reasons = {
        "insufficient_data": ("Reaction data is missing or has not been finalized; no price attribution is available.",
                              "反应数据缺失或尚未完成收盘计算，暂不能作价格归因。"),
        "no_clear_reaction": ("The observed reaction is below the configured threshold.", "已观测到的市场反应小于配置阈值。"),
        "low_confidence": ("The sentiment direction is not confident enough to judge agreement.", "情绪方向的置信度不足，无法判断方向一致性。"),
        "diverged": ("Price and sentiment point in opposite directions; this does not establish a cause.", "价格与新闻情绪方向相反，这不能证明因果关系。"),
        "aligned": ("Price and sentiment point in the same direction; agreement does not establish causality.", "价格与新闻情绪方向一致，但一致性不能证明因果关系。"),
        "weak": ("Direction agrees, but a short return window is incomplete.", "方向一致，但短期回报窗口不完整。"),
        "moderate": ("Direction agrees, but coverage is headline-only or other reports overlap.",
                     "方向一致，但仅有标题证据或同期另有报道。"),
        "strong": ("Direction agrees and no other news was found in the window. This is a rule-based association, not proof of causality.",
                   "方向一致，窗口内未检索到其他新闻。这是规则判断的关联强度，不能证明因果关系。"),
    }
    return reasons[label][int(zh)]
