"""Python client for the LOAR Universe API: canon, game-ready assets, usage
terms, licenses, submissions, and webhooks. Standard library only."""

from .client import (
    DEFAULT_BASE_URL,
    LoarApiError,
    LoarClient,
    ManifestResult,
    Response,
    Transport,
    Universe,
    urllib_transport,
)
from .types import WEBHOOK_EVENTS
from .webhooks import InvalidWebhook, parse_webhook, verify_webhook

__version__ = "0.1.0"

__all__ = [
    "DEFAULT_BASE_URL",
    "InvalidWebhook",
    "LoarApiError",
    "LoarClient",
    "ManifestResult",
    "Response",
    "Transport",
    "Universe",
    "WEBHOOK_EVENTS",
    "parse_webhook",
    "urllib_transport",
    "verify_webhook",
]
