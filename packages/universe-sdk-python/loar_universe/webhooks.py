"""Verify LOAR webhook deliveries. Standard library only."""

from __future__ import annotations

import hashlib
import hmac
import json
import time
from typing import Any, Mapping, Optional, Union


def _header(headers: Mapping[str, Any], name: str) -> Optional[str]:
    lower = name.lower()
    for key, value in headers.items():
        if key.lower() == lower:
            if isinstance(value, (list, tuple)):
                value = value[0] if value else None
            return None if value is None else str(value)
    return None


def verify_webhook(
    raw_body: Union[bytes, str],
    headers: Mapping[str, Any],
    secret: str,
    *,
    tolerance_sec: int = 300,
    now: Optional[float] = None,
) -> bool:
    """
    Check a delivery's signature and age. Pass the raw request body exactly as
    received, the request headers, and the ``whsec_…`` secret from webhook
    creation.
    """
    ts = _header(headers, "X-Loar-Timestamp")
    sig = _header(headers, "X-Loar-Signature")
    if not ts or not sig or not ts.isdigit():
        return False
    current = time.time() if now is None else now
    if abs(current - int(ts)) > tolerance_sec:
        return False
    body = raw_body.encode("utf-8") if isinstance(raw_body, str) else raw_body
    mac = hmac.new(secret.encode("utf-8"), ts.encode("ascii") + b"." + body, hashlib.sha256)
    return hmac.compare_digest(sig, "sha256=" + mac.hexdigest())


class InvalidWebhook(ValueError):
    """The signature or timestamp did not check out."""


def parse_webhook(
    raw_body: Union[bytes, str],
    headers: Mapping[str, Any],
    secret: str,
    *,
    tolerance_sec: int = 300,
    now: Optional[float] = None,
) -> dict:
    """Verify, then parse. Raises InvalidWebhook if the signature or timestamp is bad."""
    if not verify_webhook(raw_body, headers, secret, tolerance_sec=tolerance_sec, now=now):
        raise InvalidWebhook("Invalid LOAR webhook signature")
    text = raw_body.decode("utf-8") if isinstance(raw_body, bytes) else raw_body
    return json.loads(text)
