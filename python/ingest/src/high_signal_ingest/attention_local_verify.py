"""Consume one local verifier batch using the same original-source evidence pipeline."""

from __future__ import annotations

import ipaddress
import json
import os
import socket
import sys
from urllib.parse import urlsplit

import httpx

from .attention_verify import process_verification_requests


class PublicSourceTransport(httpx.BaseTransport):
    """Pin each outbound connection (including redirects) to a public resolved IP."""

    def __init__(self):
        self.origins = {}

    def handle_request(self, request):
        url = request.url
        if url.scheme not in {"https", "http"} or url.username or url.password:
            raise httpx.RequestError("Unsupported publisher URL", request=request)
        port = url.port or (443 if url.scheme == "https" else 80)
        if port not in {80, 443}:
            raise httpx.RequestError("Unsupported publisher port", request=request)
        try:
            addresses = socket.getaddrinfo(url.host, port, type=socket.SOCK_STREAM)
        except OSError as error:
            raise httpx.ConnectError("Publisher DNS failed", request=request) from error
        ips = [ipaddress.ip_address(item[4][0]) for item in addresses]
        if not ips or not all(ip.is_global and not ip.is_multicast for ip in ips):
            raise httpx.RequestError(
                "Publisher resolved outside the public Internet", request=request
            )
        pinned = httpx.Request(
            request.method,
            url.copy_with(host=str(ips[0])),
            headers=request.headers,
            stream=request.stream,
            extensions={**request.extensions, "sni_hostname": url.host},
        )
        origin = (url.scheme, url.host, port)
        if origin not in self.origins:
            self.origins[origin] = httpx.HTTPTransport(trust_env=False)
        return self.origins[origin].handle_request(pinned)

    def close(self):
        for transport in self.origins.values():
            transport.close()


class ReceiptTransport(httpx.HTTPTransport):
    def __init__(self, path, token):
        super().__init__(trust_env=False)
        self.path = path
        self.authorization = f"Bearer {token}"

    def handle_request(self, request):
        if (
            request.method != "POST"
            or request.url.path != self.path
            or request.headers.get("Authorization") != self.authorization
        ):
            raise httpx.RequestError(
                "Untrusted source attempted a loopback request", request=request
            )
        return super().handle_request(request)


def main():
    api = os.environ["API_BASE"]
    ai = os.environ["AI_BASE_URL"]
    if any(urlsplit(value).hostname != "127.0.0.1" for value in (api, ai)):
        raise ValueError("Local verification requires loopback API and inference endpoints")
    batch = json.load(sys.stdin)
    provider = batch["provider"]
    if provider not in ("digg", "mts"):
        raise ValueError("Unknown attention provider")
    # Only the exact process-owned loopback API mount can receive result receipts.
    with httpx.Client(
        transport=PublicSourceTransport(),
        mounts={
            api: ReceiptTransport(
                f"/admin/{provider}/verification-results", os.environ["ADMIN_TOKEN"]
            )
        },
        timeout=30,
        follow_redirects=True,
        trust_env=False,
    ) as client:
        result = process_verification_requests(
            {"verificationRequests": batch["requests"]},
            client,
            api_base=api,
            token=os.environ["ADMIN_TOKEN"],
            route=provider,
            attention_source=provider,
        )
    print(json.dumps(result.get("verificationResults", [])))


if __name__ == "__main__":
    main()
