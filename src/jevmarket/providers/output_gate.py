"""Minimal stage-one gate shared by cards and structured follow-ups.

This is deliberately not the complete I1-I8 semantic validator. Its result is explicit
so phase two can add rules without weakening the production missing-data gate.
"""
import re

PERCENT = re.compile(r"%|％|\bpercent(?:age)?\b|\bper\s+cent\b|百分之", re.I)
METRICS = ("r_5m", "r_30m", "r_session", "vol_ratio_30m")


def text_fields(value):
    if isinstance(value, str):
        return [value]
    if isinstance(value, dict):
        return [text for item in value.values() for text in text_fields(item)]
    if isinstance(value, list):
        return [text for item in value for text in text_fields(item)]
    return []


def field_value(evidence, path):
    if not isinstance(path, str) or path.split(".")[0] in ("history", "question"):
        raise ValueError("invalid_citation")
    value = evidence
    for key in path.split("."):
        if not isinstance(value, dict) or key not in value:
            raise ValueError("unknown_citation")
        value = value[key]
    if value is None:
        raise ValueError("null_citation")
    return value


def validate_minimal(output, evidence, cited_fields=None):
    reaction = evidence.get("reaction") or {}
    no_reaction = all(reaction.get(key) is None for key in METRICS[:3])
    findings = []
    if no_reaction and any(PERCENT.search(t) for t in text_fields(output)):
        findings.append(dict(invariant_id="I5", passed=False, detail="percentage_without_reaction"))
    if cited_fields is not None:
        if not isinstance(cited_fields, list) or any(not isinstance(p, str) for p in cited_fields):
            findings.append(dict(invariant_id="I1", passed=False, detail="invalid_citations"))
        else:
            for path in cited_fields:
                try:
                    field_value(evidence, path)
                except ValueError as exc:
                    findings.append(dict(invariant_id="I1", passed=False, detail=f"{exc}:{path}"))
    return findings
