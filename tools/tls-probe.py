#!/usr/bin/env python3
"""Phase 8 check: does the matching engine demand a client certificate (mTLS)?

    tools/tls-probe.py HOST PORT CA [CLIENT_CERT CLIENT_KEY]

Opens TLS (ALPN h2), sends the HTTP/2 preface and waits for the server's reply.
Prints ACCEPTED if the server answered, REJECTED if it closed or failed the connection.
Exit code 0 = ACCEPTED, 1 = REJECTED. Standard library only.
"""

import socket
import ssl
import sys

PREFACE = b"PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n" + b"\x00\x00\x00\x04\x00\x00\x00\x00\x00"  # + empty SETTINGS


def probe(host: str, port: int, ca: str, cert: str | None, key: str | None) -> bool:
    ctx = ssl.create_default_context(cafile=ca)
    ctx.set_alpn_protocols(["h2"])
    if cert and key:
        ctx.load_cert_chain(cert, key)
    try:
        with socket.create_connection((host, port), timeout=5) as raw:
            with ctx.wrap_socket(raw, server_hostname="localhost") as tls:
                tls.sendall(PREFACE)
                return len(tls.recv(64)) > 0
    except (ssl.SSLError, ConnectionError, TimeoutError, OSError):
        return False


if __name__ == "__main__":
    args = sys.argv[1:]
    ok = probe(args[0], int(args[1]), args[2], args[3] if len(args) > 3 else None, args[4] if len(args) > 4 else None)
    print("ACCEPTED" if ok else "REJECTED")
    sys.exit(0 if ok else 1)
