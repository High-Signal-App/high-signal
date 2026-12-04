import httpx
import pytest

from high_signal_ingest.attention_local_verify import PublicSourceTransport


def test_untrusted_source_resolving_to_private_address_is_never_connected(monkeypatch):
    monkeypatch.setattr(
        "socket.getaddrinfo", lambda *args, **kwargs: [(2, 1, 6, "", ("127.0.0.1", 443))]
    )
    with PublicSourceTransport() as transport:
        with pytest.raises(httpx.RequestError, match="outside"):
            transport.handle_request(httpx.Request("GET", "https://publisher.example/article"))
        assert not transport.origins


def test_redirect_is_re_resolved_and_cannot_cross_into_local_network(monkeypatch):
    from high_signal_ingest.attention_local_verify import ReceiptTransport

    connected = []

    def resolve(host, port, **kwargs):
        return [
            (2, 1, 6, "", ("93.184.216.34" if host == "publisher.example" else "127.0.0.1", port))
        ]

    def wire(self, req):
        connected.append((req.url.host, req.headers["Host"], req.extensions["sni_hostname"]))
        return httpx.Response(302, headers={"location": "http://localhost:80/private"})

    monkeypatch.setattr("socket.getaddrinfo", resolve)
    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", wire)
    with httpx.Client(transport=PublicSourceTransport(), follow_redirects=True) as client:
        with pytest.raises(httpx.RequestError, match="outside"):
            client.get("https://publisher.example/story")
    assert connected == [("93.184.216.34", "publisher.example", "publisher.example")]
    with ReceiptTransport("/admin/mts/verification-results", "smoke-token") as receipts:
        with pytest.raises(httpx.RequestError, match="Untrusted"):
            receipts.handle_request(
                httpx.Request("GET", "http://127.0.0.1/admin/mts/verification-results")
            )
