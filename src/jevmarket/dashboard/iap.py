"""Authenticate the Cloud Run reader path independently of forwarded email headers."""
from functools import lru_cache

import jwt

ISSUER = "https://cloud.google.com/iap"
KEYS = "https://www.gstatic.com/iap/verify/public_key-jwk"


@lru_cache(maxsize=1)
def key_provider():
    return jwt.PyJWKClient(KEYS, lifespan=3600, timeout=5)


def reader_identity(assertion, audience):
    if not assertion or not audience:
        raise ValueError("Missing IAP assertion or audience")
    key = key_provider().get_signing_key_from_jwt(assertion)
    claims = jwt.decode(assertion, key.key, algorithms=["ES256"], audience=audience,
                        issuer=ISSUER, leeway=30,
                        options={"require":["sub","email","iat","exp"]})
    return "iap:" + claims["sub"], claims["email"]
