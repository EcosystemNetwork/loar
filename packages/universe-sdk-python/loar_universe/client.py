"""Client for the LOAR Universe API. Standard library only."""

from __future__ import annotations

import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from typing import Any, Callable, Dict, Iterable, List, Mapping, Optional, Tuple, Union, cast

from .types import (
    AccessSummary,
    Grant,
    License,
    EntityRef,
    LicenseBlock,
    Manifest,
    ManifestEntity,
    BarkList,
    NpcPlayer,
    NpcReply,
    NpcScene,
    NpcStatus,
    Offer,
    ProductionReport,
    QuestList,
    QuestReport,
    RoyaltyReport,
    StoryPoint,
    Submission,
    Upload,
    Webhook,
    WebhookEvent,
    WebhookUpdated,
    WebhookWithSecret,
)

DEFAULT_BASE_URL = "https://api.loar.fun"
# AI calls can take minutes.
SLOW_SECONDS = 300.0
USER_AGENT = "loar-universe-python/0.1.0"


class LoarApiError(Exception):
    """An error response. ``code`` is the server's code, e.g. ``FORBIDDEN``;
    ``reason``, when set, says which rule failed, e.g. ``URL_NOT_FETCHABLE``."""

    def __init__(
        self,
        status: int,
        code: str,
        message: str,
        issues: Optional[list] = None,
        reason: Optional[str] = None,
    ):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.issues = issues
        self.reason = reason

    def __repr__(self) -> str:
        return (
            f"LoarApiError(status={self.status}, code={self.code!r}, "
            f"reason={self.reason!r}, message={self.message!r})"
        )


@dataclass
class Response:
    status: int
    headers: Dict[str, str]
    body: bytes

    def json(self) -> Any:
        return json.loads(self.body.decode("utf-8")) if self.body else None


#: (method, url, headers, body, timeout) -> Response. Swap it out in tests or
#: to route through your own HTTP stack.
Transport = Callable[[str, str, Dict[str, str], Optional[bytes], float], Response]


def urllib_transport(
    method: str, url: str, headers: Dict[str, str], body: Optional[bytes], timeout: float
) -> Response:
    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:  # noqa: S310 (https only by default)
            return Response(res.status, {k.lower(): v for k, v in res.headers.items()}, res.read())
    except urllib.error.HTTPError as err:
        return Response(err.code, {k.lower(): v for k, v in err.headers.items()}, err.read())


@dataclass
class ManifestResult:
    """``not_modified`` is True when the ETag you sent still matches."""

    not_modified: bool
    etag: Optional[str]
    manifest: Optional[Manifest] = None


class LoarClient:
    """
    Client for the LOAR Universe API.

    >>> loar = LoarClient(api_key=os.environ["LOAR_API_KEY"])
    >>> brassport = loar.universe("0xabc…")
    >>> brassport.access()["level"]

    Keep the key in your build pipeline's secrets, never in a shipped game.
    """

    def __init__(
        self,
        api_key: Optional[str] = None,
        *,
        base_url: str = DEFAULT_BASE_URL,
        timeout: float = 60.0,
        max_retries: int = 2,
        transport: Optional[Transport] = None,
    ):
        key = api_key or os.environ.get("LOAR_API_KEY")
        if not key:
            raise ValueError("LoarClient needs an api_key (or LOAR_API_KEY in the environment)")
        self._key = key
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        self.max_retries = max_retries
        self._transport = transport or urllib_transport

    def universe(self, universe_id: str) -> "Universe":
        """Everything you can do in one universe. ``"sandbox"`` is a free demo."""
        return Universe(self, universe_id)

    def request(
        self,
        method: str,
        path: str,
        *,
        query: Optional[Mapping[str, Optional[str]]] = None,
        json_body: Any = None,
        body: Optional[bytes] = None,
        headers: Optional[Mapping[str, str]] = None,
        pass_status: Iterable[int] = (),
        min_timeout: float = 0.0,
    ) -> Response:
        url = self.base_url + path
        params = {k: v for k, v in (query or {}).items() if v is not None}
        if params:
            url += "?" + urllib.parse.urlencode(params)
        all_headers = {
            "Authorization": f"Bearer {self._key}",
            "Accept": "application/json",
            "User-Agent": USER_AGENT,
            **(headers or {}),
        }
        if json_body is not None:
            all_headers["Content-Type"] = "application/json"
            body = json.dumps(json_body).encode("utf-8")
        # Only reads are safe to repeat: a write could record a payment twice.
        attempts = self.max_retries + 1 if method == "GET" else 1
        res: Optional[Response] = None
        for attempt in range(attempts):
            res = self._transport(method, url, all_headers, body, max(self.timeout, min_timeout))
            retryable = res.status == 429 or res.status >= 500
            if not retryable or attempt == attempts - 1:
                break
            after = res.headers.get("retry-after", "")
            time.sleep(float(after) if after.isdigit() else 0.5 * 2**attempt)
        assert res is not None
        if 200 <= res.status < 300 or res.status in pass_status:
            return res
        raise _to_error(res)

    def _json(self, method: str, path: str, **kwargs: Any) -> Any:
        return self.request(method, path, **kwargs).json()


def _to_error(res: Response) -> LoarApiError:
    code, message, issues = f"HTTP_{res.status}", f"Request failed with {res.status}", None
    reason = None
    try:
        err = (res.json() or {}).get("error") or {}
        code = err.get("code", code)
        message = err.get("message", message)
        issues = err.get("issues")
        reason = err.get("reason")
    except (ValueError, AttributeError):
        pass
    return LoarApiError(res.status, code, message, issues, reason)


def _quote(value: str) -> str:
    return urllib.parse.quote(value, safe="")


def _drop_none(d: Mapping[str, Any]) -> Dict[str, Any]:
    return {k: v for k, v in d.items() if v is not None}


class Universe:
    def __init__(self, client: LoarClient, universe_id: str):
        self._c = client
        self.id = universe_id
        self._base = f"/v1/universes/{_quote(universe_id)}"

    # ── Read ──────────────────────────────────────────────────────────

    def access(self) -> AccessSummary:
        """Your access level, usage terms, and how to get more."""
        return cast(AccessSummary, self._c._json("GET", self._base))

    def manifest(
        self,
        *,
        kinds: Optional[List[str]] = None,
        assets: Optional[bool] = None,
        etag: Optional[str] = None,
    ) -> ManifestResult:
        """The whole universe. Pass the last ``etag`` to skip unchanged canon."""
        res = self._c.request(
            "GET",
            f"{self._base}/manifest",
            query={
                "kinds": ",".join(kinds) if kinds else None,
                "assets": None if assets is None else ("1" if assets else "0"),
            },
            headers={"If-None-Match": etag} if etag else None,
            pass_status=(304,),
        )
        if res.status == 304:
            return ManifestResult(not_modified=True, etag=etag)
        return ManifestResult(
            not_modified=False, etag=res.headers.get("etag"), manifest=cast(Manifest, res.json())
        )

    def production(
        self,
        *,
        kinds: Optional[List[str]] = None,
        missing: Optional[List[str]] = None,
        incomplete_only: bool = False,
    ) -> ProductionReport:
        """
        Production status of every entity: which stages (reference, model, rig,
        gear) are done, missing, blocked or in review, and what to make next.
        """
        return cast(
            ProductionReport,
            self._c._json(
                "GET",
                f"{self._base}/production",
                query={
                    "kinds": ",".join(kinds) if kinds else None,
                    "missing": ",".join(missing) if missing else None,
                    "incomplete": "1" if incomplete_only else None,
                },
            ),
        )

    def entity(self, entity_id: str) -> ManifestEntity:
        return cast(ManifestEntity, self._c._json("GET", f"{self._base}/entities/{_quote(entity_id)}"))

    # ── Terms and access ──────────────────────────────────────────────

    def story_points(self) -> List[StoryPoint]:
        """Moments a character can be placed at, in story order."""
        return cast(List[StoryPoint], self._c._json("GET", f"{self._base}/story-points"))

    def npcs(self) -> List[EntityRef]:
        """Characters the universe offers to games."""
        return cast(List[EntityRef], self._c._json("GET", f"{self._base}/npcs"))

    def npc_status(self, character_id: str) -> NpcStatus:
        """Whether you can use a character as an NPC, and what is missing."""
        return cast(
            NpcStatus,
            self._c._json("GET", f"{self._base}/characters/{_quote(character_id)}/npc"),
        )

    def dialogue(
        self,
        character_id: str,
        message: Optional[str] = None,
        *,
        history: Optional[List[Dict[str, str]]] = None,
        story_point: Optional[str] = None,
        situation: Optional[str] = None,
        speak: Optional[bool] = None,
        voice: Optional[Dict[str, str]] = None,
        language: Optional[str] = None,
        player_id: Optional[str] = None,
        actions: Optional[List[Dict[str, Any]]] = None,
        suggestions: Optional[int] = None,
        quests: Optional[List[Dict[str, Any]]] = None,
    ) -> NpcReply:
        """What a character says back. Without a message they speak first.

        They know only what they would know at ``story_point``. Nothing is
        stored: pass ``history`` (``[{"who": "visitor", "text": ...}]``) each time.
        With ``player_id`` (your own id, not a name) they remember that player.
        ``actions`` is what they can do in your game, as ``name``, ``description``
        and optional ``args``; the reply's ``action`` is the one they chose.
        ``quests`` are ones they may hand out; the reply's ``quest`` is one the
        player has just taken (needs ``player_id``).
        ``speak=True`` also returns MP3 audio, paid by your own key or credits.
        """
        return cast(
            NpcReply,
            self._c._json(
                "POST",
                f"{self._base}/characters/{_quote(character_id)}/dialogue",
                json_body=_drop_none(
                    {
                        "message": message,
                        "history": history,
                        "storyPoint": story_point,
                        "situation": situation,
                        "speak": speak,
                        "voice": voice,
                        "language": language,
                        "playerId": player_id,
                        "actions": actions,
                        "suggestions": suggestions,
                        "quests": quests,
                    }
                ),
                min_timeout=SLOW_SECONDS,
            ),
        )

    def quests(
        self,
        character_id: str,
        *,
        count: Optional[int] = None,
        story_point: Optional[str] = None,
        situation: Optional[str] = None,
    ) -> QuestList:
        """Quests a character would give, checked against canon. Generate them ahead of play."""
        return cast(
            QuestList,
            self._c._json(
                "POST",
                f"{self._base}/characters/{_quote(character_id)}/quests",
                json_body=_drop_none(
                    {"count": count, "storyPoint": story_point, "situation": situation}
                ),
                min_timeout=SLOW_SECONDS,
            ),
        )

    def barks(
        self,
        character_id: str,
        *,
        count: Optional[int] = None,
        story_point: Optional[str] = None,
        situation: Optional[str] = None,
        language: Optional[str] = None,
    ) -> BarkList:
        """Short lines a character says as players pass by. Generate them ahead of play."""
        body = {"count": count, "storyPoint": story_point, "situation": situation, "language": language}
        return cast(
            BarkList,
            self._c._json(
                "POST",
                f"{self._base}/characters/{_quote(character_id)}/barks",
                json_body=_drop_none(body),
            ),
        )

    def scene(
        self,
        character_ids: List[str],
        *,
        topic: Optional[str] = None,
        count: Optional[int] = None,
        story_point: Optional[str] = None,
        situation: Optional[str] = None,
        language: Optional[str] = None,
    ) -> NpcScene:
        """Two to four characters talking to each other. Generate it ahead of play."""
        body = {
            "characterIds": character_ids,
            "topic": topic,
            "count": count,
            "storyPoint": story_point,
            "situation": situation,
            "language": language,
        }
        return cast(
            NpcScene, self._c._json("POST", f"{self._base}/scenes", json_body=_drop_none(body))
        )

    def _player(self, character_id: str, player_id: str) -> str:
        return f"{self._base}/characters/{_quote(character_id)}/players/{_quote(player_id)}"

    def player(self, character_id: str, player_id: str) -> NpcPlayer:
        """What a character remembers about one of your players."""
        return cast(NpcPlayer, self._c._json("GET", self._player(character_id, player_id)))

    def remember_player(
        self,
        character_id: str,
        player_id: str,
        *,
        facts: Optional[List[str]] = None,
        trust_change: Optional[int] = None,
    ) -> NpcPlayer:
        """Tell a character what a player did in your game."""
        return cast(
            NpcPlayer,
            self._c._json(
                "PATCH",
                self._player(character_id, player_id),
                json_body=_drop_none({"facts": facts, "trustChange": trust_change}),
            ),
        )

    def start_quest(self, character_id: str, player_id: str, quest: Dict[str, Any]) -> NpcPlayer:
        """Give a player a quest without a conversation. Safe to repeat."""
        return cast(
            NpcPlayer,
            self._c._json(
                "POST", f"{self._player(character_id, player_id)}/quests", json_body={"quest": quest}
            ),
        )

    def report_quest(
        self,
        character_id: str,
        player_id: str,
        quest_id: str,
        *,
        progress: Optional[List[int]] = None,
        failed: Optional[bool] = None,
    ) -> QuestReport:
        """Report how far a player is. ``progress`` holds totals, one for each objective."""
        return cast(
            QuestReport,
            self._c._json(
                "PATCH",
                f"{self._player(character_id, player_id)}/quests/{_quote(quest_id)}",
                json_body=_drop_none({"progress": progress, "failed": failed}),
            ),
        )

    def forget_player(self, character_id: str, player_id: str) -> Dict[str, Any]:
        """Delete what a character remembers about a player."""
        return cast(Dict[str, Any], self._c._json("DELETE", self._player(character_id, player_id)))

    def accept_terms(self, terms_id: str) -> LicenseBlock:
        """Accept usage terms. Binding on your account: only accept what you agreed to."""
        return cast(
            LicenseBlock,
            self._c._json("POST", f"{self._base}/terms/accept", json_body={"termsId": terms_id}),
        )

    def request_access(self, *, want_submit: bool = True, message: Optional[str] = None) -> Grant:
        return cast(
            Grant,
            self._c._json(
                "POST",
                f"{self._base}/access-requests",
                json_body=_drop_none({"wantSubmit": want_submit, "message": message}),
            ),
        )

    # ── Submissions ───────────────────────────────────────────────────

    def list_submissions(self, *, status: Optional[str] = None) -> List[Submission]:
        return cast(
            List[Submission],
            self._c._json("GET", f"{self._base}/submissions", query={"status": status}),
        )

    def submit(self, **fields: Any) -> Submission:
        """
        Submit work for review. Fields as in the API (camelCase), e.g.
        ``submit(kind="model", entityId="ent_ari", url="https://…", title="…", rights="original")``.
        """
        return cast(
            Submission, self._c._json("POST", f"{self._base}/submissions", json_body=fields)
        )

    def get_submission(self, submission_id: str) -> Submission:
        """One submission; ``status`` and ``review`` change when the owner decides."""
        return cast(
            Submission,
            self._c._json("GET", f"{self._base}/submissions/{_quote(submission_id)}"),
        )

    def withdraw_submission(self, submission_id: str) -> Submission:
        return cast(
            Submission,
            self._c._json("DELETE", f"{self._base}/submissions/{_quote(submission_id)}"),
        )

    def upload(self, data: Union[bytes, str, "os.PathLike[str]"], filename: Optional[str] = None) -> Upload:
        """
        Upload a file (up to 100MB) and get a URL for a submission. ``data`` is
        bytes or a path. Not a submission by itself.
        """
        if isinstance(data, (str, os.PathLike)):
            path = os.fspath(data)
            filename = filename or os.path.basename(path)
            with open(path, "rb") as f:
                data = f.read()
        if not filename:
            raise ValueError("upload() needs a filename when given bytes")
        return cast(
            Upload,
            self._c._json(
                "POST",
                f"{self._base}/uploads",
                query={"filename": filename},
                body=bytes(data),
                headers={"Content-Type": "application/octet-stream"},
            ),
        )

    def submit_file(
        self, data: Union[bytes, str, "os.PathLike[str]"], filename: Optional[str] = None, **fields: Any
    ) -> Submission:
        """Upload a file, then submit it for review in one call."""
        up = self.upload(data, filename)
        return self.submit(**fields, url=up["url"], mimeType=up["mimeType"])

    # ── Licenses ──────────────────────────────────────────────────────

    def offers(self) -> List[Offer]:
        return cast(List[Offer], self._c._json("GET", f"{self._base}/offers"))

    def buy_license(self, offer_id: str) -> License:
        """Take up a free offer."""
        return cast(
            License,
            self._c._json(
                "POST",
                f"{self._base}/licenses",
                json_body={"offerId": offer_id},
            ),
        )

    def licenses(self) -> List[License]:
        return cast(List[License], self._c._json("GET", f"{self._base}/licenses"))

    def royalties(self) -> List[RoyaltyReport]:
        return cast(List[RoyaltyReport], self._c._json("GET", f"{self._base}/royalties"))

    # ── Webhooks ──────────────────────────────────────────────────────

    def list_webhooks(self) -> List[Webhook]:
        return cast(List[Webhook], self._c._json("GET", f"{self._base}/webhooks"))

    def create_webhook(
        self, url: str, events: Optional[List[WebhookEvent]] = None
    ) -> WebhookWithSecret:
        """The returned ``secret`` is shown once. Store it to verify deliveries."""
        return cast(
            WebhookWithSecret,
            self._c._json(
                "POST", f"{self._base}/webhooks", json_body=_drop_none({"url": url, "events": events})
            ),
        )

    def update_webhook(
        self,
        webhook_id: str,
        *,
        url: Optional[str] = None,
        events: Optional[List[WebhookEvent]] = None,
        active: Optional[bool] = None,
        rotate_secret: Optional[bool] = None,
    ) -> WebhookUpdated:
        return cast(
            WebhookUpdated,
            self._c._json(
                "PATCH",
                f"{self._base}/webhooks/{_quote(webhook_id)}",
                json_body=_drop_none(
                    {"url": url, "events": events, "active": active, "rotateSecret": rotate_secret}
                ),
            ),
        )

    def delete_webhook(self, webhook_id: str) -> Dict[str, Any]:
        return cast(
            Dict[str, Any], self._c._json("DELETE", f"{self._base}/webhooks/{_quote(webhook_id)}")
        )

    def test_webhook(self, webhook_id: str) -> Dict[str, Any]:
        return cast(
            Dict[str, Any],
            self._c._json("POST", f"{self._base}/webhooks/{_quote(webhook_id)}/test"),
        )


__all__: Tuple[str, ...] = (
    "DEFAULT_BASE_URL",
    "LoarApiError",
    "LoarClient",
    "ManifestResult",
    "Response",
    "Transport",
    "Universe",
    "urllib_transport",
)
