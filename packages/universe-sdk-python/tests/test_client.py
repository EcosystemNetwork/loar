"""Tests for loar_universe. Standard library only: python -m unittest discover tests"""

from __future__ import annotations

import json
import os
import sys
import tempfile
import typing
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from loar_universe import (  # noqa: E402
    WEBHOOK_EVENTS,
    InvalidWebhook,
    LoarApiError,
    LoarClient,
    Response,
    parse_webhook,
    verify_webhook,
)
from loar_universe import types as t  # noqa: E402

# Signed by the server's own code (apps/server/src/lib/webhooks.ts) with a
# test-only platform key, so this checks Python against the server.
VECTOR = {
    "secret": "whsec_7ab506a2829d56b76b9c2b711f304d67bc474985aa56e09ee6c3403d0c021fe3",  # gitleaks:allow
    "body": '{"event":"universe.submission.reviewed","id":"evt_vector","type":"submission.reviewed","universeId":"sandbox","test":false,"data":{"status":"approved"}}',
    "ts": 1765531200,
    "signature": "sha256=f63ea8d87f4145c40f9288f9527cb87ce10eb7bef4e7943dfcc9a1a3cef5766b",
}


class FakeTransport:
    def __init__(self, *responses: Response):
        self.responses = list(responses)
        self.calls: list = []

    def __call__(self, method, url, headers, body, timeout):
        self.calls.append({"method": method, "url": url, "headers": headers, "body": body})
        return self.responses.pop(0) if len(self.responses) > 1 else self.responses[0]


def ok(payload, status=200, headers=None):
    return Response(status, {k.lower(): v for k, v in (headers or {}).items()}, json.dumps(payload).encode())


def client(*responses: Response, **kwargs) -> tuple:
    fake = FakeTransport(*responses)
    return LoarClient("loar_test", base_url="https://api.test/", transport=fake, **kwargs), fake


class ClientTests(unittest.TestCase):
    def test_npc_calls(self):
        loar, fake = client(ok({"reply": "Hello."}))
        npc = loar.universe("sandbox")
        npc.dialogue("a/b", "Hi", story_point="start")
        npc.quests("a/b", count=2)
        npc.scene(["a", "b"], topic="Rain")
        npc.remember_player("a", "p/1", trust_change=5)
        npc.forget_player("a", "p/1")
        npc.report_quest("a", "p/1", "q/1", progress=[2])
        self.assertEqual(
            [(c["method"], c["url"].split("/sandbox")[1], json.loads(c["body"] or "null")) for c in fake.calls],
            [
                ("POST", "/characters/a%2Fb/dialogue", {"message": "Hi", "storyPoint": "start"}),
                ("POST", "/characters/a%2Fb/quests", {"count": 2}),
                ("POST", "/scenes", {"characterIds": ["a", "b"], "topic": "Rain"}),
                ("PATCH", "/characters/a/players/p%2F1", {"trustChange": 5}),
                ("DELETE", "/characters/a/players/p%2F1", None),
                ("PATCH", "/characters/a/players/p%2F1/quests/q%2F1", {"progress": [2]}),
            ],
        )

    def test_sends_key_and_quotes_ids(self):
        loar, fake = client(ok({"level": "grant"}))
        self.assertEqual(loar.universe("0xAbC/evil").access()["level"], "grant")
        self.assertEqual(fake.calls[0]["url"], "https://api.test/v1/universes/0xAbC%2Fevil")
        self.assertEqual(fake.calls[0]["headers"]["Authorization"], "Bearer loar_test")

    def test_reads_key_from_environment(self):
        with mock.patch.dict(os.environ, {"LOAR_API_KEY": "loar_env"}):
            self.assertEqual(LoarClient()._key, "loar_env")
        with mock.patch.dict(os.environ, {}, clear=True):
            with self.assertRaises(ValueError):
                LoarClient()

    def test_manifest_etag_and_not_modified(self):
        loar, fake = client(
            ok({"version": "v1", "entities": []}, headers={"ETag": 'W/"v1"'}),
            Response(304, {}, b""),
        )
        u = loar.universe("sandbox")
        first = u.manifest(kinds=["person", "place"], assets=False)
        self.assertFalse(first.not_modified)
        self.assertEqual(first.etag, 'W/"v1"')
        self.assertTrue(fake.calls[0]["url"].endswith("/manifest?kinds=person%2Cplace&assets=0"))
        second = u.manifest(etag=first.etag)
        self.assertTrue(second.not_modified)
        self.assertEqual(fake.calls[1]["headers"]["If-None-Match"], 'W/"v1"')

    def test_errors_carry_server_code(self):
        loar, _ = client(ok({"error": {"code": "CONFLICT", "message": "The terms changed"}}, 409))
        with self.assertRaises(LoarApiError) as ctx:
            loar.universe("u1").accept_terms("trm_old")
        self.assertEqual((ctx.exception.status, ctx.exception.code), (409, "CONFLICT"))
        self.assertEqual(str(ctx.exception), "The terms changed")

    def test_non_json_error(self):
        loar, _ = client(Response(502, {}, b"<html>bad gateway</html>"), max_retries=0)
        with self.assertRaises(LoarApiError) as ctx:
            loar.universe("u1").offers()
        self.assertEqual(ctx.exception.code, "HTTP_502")

    @mock.patch("loar_universe.client.time.sleep")
    def test_retries_reads_but_never_writes(self, sleep):
        loar, fake = client(ok({}, 503), ok({}, 503), ok([]), max_retries=2)
        self.assertEqual(loar.universe("u1").offers(), [])
        self.assertEqual(len(fake.calls), 3)
        self.assertEqual(sleep.call_count, 2)

        loar, fake = client(ok({}, 503), max_retries=2)
        with self.assertRaises(LoarApiError):
            loar.universe("u1").buy_license("o1")
        self.assertEqual(len(fake.calls), 1)

    def test_buy_license_drops_missing_tx(self):
        loar, fake = client(ok({"id": "d1"}, 201))
        loar.universe("sandbox").buy_license("sbx_offer_eval")
        self.assertEqual(json.loads(fake.calls[0]["body"]), {"offerId": "sbx_offer_eval"})

    def test_upload_from_path_then_submit(self):
        loar, fake = client(
            ok({"url": "https://cdn.test/a.glb", "bytes": 3, "contentHash": "h", "mimeType": "model/gltf-binary"}, 201),
            ok({"id": "s1", "status": "approved"}, 201),
        )
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "ari.glb")
            with open(path, "wb") as f:
                f.write(b"\x01\x02\x03")
            sub = loar.universe("sandbox").submit_file(
                path, kind="model", entityId="ent_sbx_courier", title="Ari", rights="original"
            )
        self.assertEqual(sub["status"], "approved")
        up, create = fake.calls
        self.assertIn("/uploads?filename=ari.glb", up["url"])
        self.assertEqual(up["body"], b"\x01\x02\x03")
        self.assertEqual(up["headers"]["Content-Type"], "application/octet-stream")
        self.assertEqual(
            json.loads(create["body"]),
            {
                "kind": "model",
                "entityId": "ent_sbx_courier",
                "title": "Ari",
                "rights": "original",
                "url": "https://cdn.test/a.glb",
                "mimeType": "model/gltf-binary",
            },
        )

    def test_upload_bytes_needs_filename(self):
        loar, _ = client(ok({}))
        with self.assertRaises(ValueError):
            loar.universe("u1").upload(b"abc")

    def test_webhook_calls(self):
        loar, fake = client(ok({"id": "whk_1", "secret": "whsec_x"}, 201), ok({"id": "whk_1"}))
        u = loar.universe("sandbox")
        u.create_webhook("https://studio.test/hook", events=["submission.reviewed"])
        u.update_webhook("whk_1", rotate_secret=True)
        self.assertEqual(
            json.loads(fake.calls[0]["body"]),
            {"url": "https://studio.test/hook", "events": ["submission.reviewed"]},
        )
        self.assertEqual(fake.calls[1]["method"], "PATCH")
        self.assertEqual(json.loads(fake.calls[1]["body"]), {"rotateSecret": True})


class RealHttpTests(unittest.TestCase):
    """The default urllib transport against a local HTTP server."""

    def setUp(self):
        import http.server
        import threading

        seen = self.seen = []

        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def _send(self, status, body=b"", headers=()):
                self.send_response(status)
                for k, v in headers:
                    self.send_header(k, v)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_GET(self):
                seen.append((self.command, self.path, dict(self.headers)))
                if self.path.endswith("/manifest") and self.headers.get("If-None-Match") == 'W/"v1"':
                    return self._send(304)
                if self.path.endswith("/manifest"):
                    return self._send(200, b'{"version":"v1"}', [("ETag", 'W/"v1"')])
                self._send(403, b'{"error":{"code":"FORBIDDEN","message":"nope"}}')

            def do_POST(self):
                length = int(self.headers.get("Content-Length", 0))
                seen.append((self.command, self.path, self.rfile.read(length)))
                self._send(201, b'{"url":"https://cdn.test/x.glb","bytes":3,"contentHash":"h","mimeType":"model/gltf-binary"}')

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.loar = LoarClient("loar_test", base_url=f"http://127.0.0.1:{self.server.server_port}", max_retries=0)

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()

    def test_round_trip(self):
        u = self.loar.universe("sandbox")
        first = u.manifest()
        self.assertEqual((first.not_modified, first.etag), (False, 'W/"v1"'))
        self.assertTrue(u.manifest(etag=first.etag).not_modified)
        self.assertEqual(u.upload(b"abc", "x.glb")["mimeType"], "model/gltf-binary")
        self.assertEqual(self.seen[-1][2], b"abc")
        with self.assertRaises(LoarApiError) as ctx:
            u.access()
        self.assertEqual((ctx.exception.status, ctx.exception.code), (403, "FORBIDDEN"))
        self.assertEqual(self.seen[0][2]["Authorization"], "Bearer loar_test")


class WebhookTests(unittest.TestCase):
    headers = {"X-Loar-Timestamp": str(VECTOR["ts"]), "X-Loar-Signature": VECTOR["signature"]}

    def test_accepts_what_the_server_signs(self):
        now = VECTOR["ts"] + 10
        self.assertTrue(verify_webhook(VECTOR["body"], self.headers, VECTOR["secret"], now=now))
        self.assertTrue(
            verify_webhook(VECTOR["body"].encode(), {k.lower(): v for k, v in self.headers.items()}, VECTOR["secret"], now=now)
        )
        event = parse_webhook(VECTOR["body"], self.headers, VECTOR["secret"], now=now)
        self.assertEqual(event["type"], "submission.reviewed")

    def test_rejects_tampering_wrong_secret_and_old_deliveries(self):
        now = VECTOR["ts"]
        self.assertFalse(verify_webhook(VECTOR["body"] + " ", self.headers, VECTOR["secret"], now=now))
        self.assertFalse(verify_webhook(VECTOR["body"], self.headers, "whsec_wrong", now=now))
        self.assertFalse(verify_webhook(VECTOR["body"], self.headers, VECTOR["secret"], now=now + 301))
        self.assertFalse(verify_webhook(VECTOR["body"], {}, VECTOR["secret"], now=now))
        with self.assertRaises(InvalidWebhook):
            parse_webhook("{}", self.headers, VECTOR["secret"], now=now)


class TypesTests(unittest.TestCase):
    def test_generated_types_resolve(self):
        hints = typing.get_type_hints(t.Manifest)
        self.assertIn("entities", hints)
        self.assertIn("settings", t.AccessSummary.__optional_keys__)
        self.assertIn("kind", t.SubmitInput.__required_keys__)
        self.assertIn("submission.reviewed", WEBHOOK_EVENTS)


if __name__ == "__main__":
    unittest.main()
