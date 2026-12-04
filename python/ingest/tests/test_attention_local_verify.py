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
