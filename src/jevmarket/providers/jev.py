"""Bounded direct TypeSafe System One HTTP adapter; no SDK retries."""
import json
import math
import os
import socket
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

MODEL = "jev-1.14.0"
ENDPOINT = "https://api.typesafe.ai/v1/systemone"
MAX_REQUEST_BYTES = 48000


def load_key(path):
    # The runtime consumes the credential. Never print the file or its value.
    text = Path(path).read_text().strip()
    values = {}
    for line in text.splitlines():
        key, sep, value = line.strip().partition("=")
        if sep and key in ("TYPESAFE_API_KEY", "JEV_API_KEY"):
            values[key] = value.strip().strip("\"'")
    key = values.get("TYPESAFE_API_KEY") or values.get("JEV_API_KEY")
    if not key and len(text.splitlines()) == 1 and not any(c.isspace() for c in text):
        key = text
    if not key:
        raise ValueError("Credentials file must contain a bare token or define TYPESAFE_API_KEY")
    return key


def validate_response(raw, expected_model, question):
    if not isinstance(raw, dict) or raw.get("model") != expected_model:
        raise ValueError("Unexpected model version")
    answer = raw.get("answers", {}).get(question, {})
    p = answer.get("noul")
    if (answer.get("type") != "noul" or type(p) not in (int, float) or
            not math.isfinite(p) or not 0 <= p <= 1):
        raise ValueError(f"Invalid {question} probability")
    usage = raw.get("usage", {})
    if any(type(usage.get(n)) is not int or usage[n] < 0 for n in ("input_tokens", "output_tokens")):
        raise ValueError("Missing or invalid token usage")
    return float(p)


# Positions on the six-level Jev rubric, calibrated on the paired news sample.
IMPORTANCE_ANCHORS = (0, 20, 40, 65, 90, 100)


def validate_importance(raw):
    """Convert Jev's fractional level to the same integer scale used in calibration."""
    answer = raw["answers"].get("importance")
    if not isinstance(answer, dict) or answer.get("type") != "score":
        raise ValueError("Missing Jev importance score")
    value = answer.get("score")
    last = len(IMPORTANCE_ANCHORS) - 1
    if type(value) not in (int, float) or not 0 <= value <= last:
        raise ValueError("Invalid Jev importance score")
    lower = min(int(value), last - 1)
    left, right = IMPORTANCE_ANCHORS[lower:lower+2]
    return round(left + (value - lower) * (right - left))


class ProviderFailure(Exception):
    def __init__(self, code, *, ambiguous=False, retryable=False, retry_after=1.0):
        super().__init__(code)
        self.code, self.ambiguous, self.retryable = code, ambiguous, retryable
        self.retry_after = retry_after


class JevClient:
    mode = "live"

    def __init__(self, model=MODEL, api_key=None, timeout=20.0, compact=False):
        self.model = model
        self._key = api_key or os.environ.get("TYPESAFE_API_KEY")
        if not self._key:
            raise ValueError("Set TYPESAFE_API_KEY or supply --jev-key-file; no fixture fallback")
        if not math.isfinite(timeout) or not 0 < timeout <= 60:
            raise ValueError("Timeout must be within (0, 60] seconds")
        self.timeout = timeout
        self.compact = compact

    def evaluate(self, body):
        payload = json.dumps(body, allow_nan=False, ensure_ascii=False,
                             separators=(",", ":") if self.compact else None).encode()
        if len(payload) > MAX_REQUEST_BYTES:
            raise ValueError("Oversized request")
        req = Request(ENDPOINT, data=payload, method="POST", headers={
            "Authorization": "Bearer " + self._key, "Content-Type": "application/json"})
        try:
            with urlopen(req, timeout=self.timeout) as response:
                data = response.read(262145)
            if len(data) > 262144:
                raise ValueError("Oversized response")
            return json.loads(data)
        except HTTPError as error:
            retry_after = 1.0
            try:
                retry_after = max(0., float(error.headers.get("Retry-After", "1")))
            except (ValueError, TypeError):
                pass
            # Only a documented rejected rate-limited request is retried. A 5xx
            # or transport failure may have completed/billed at the provider.
            raise ProviderFailure(f"http_{error.code}", ambiguous=error.code >= 500,
                                  retryable=error.code == 429 and retry_after <= 30,
                                  retry_after=retry_after) from None
        except (URLError, TimeoutError, socket.timeout, OSError):
            raise ProviderFailure("transport_outcome_unknown", ambiguous=True) from None
