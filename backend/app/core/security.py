from datetime import datetime, timedelta, timezone
from typing import Any, Union
from jose import jwt
import base64
import hashlib
import hmac
import os
import uuid

# Configuration
# No default. A fallback string here is a published signing key: anyone reading
# the repo can mint a valid token for any deploy that forgot to set the variable,
# and the deploy comes up looking healthy while it happens. Refusing to start is
# the only failure mode that gets noticed.
SECRET_KEY = os.getenv("SECRET_KEY")
if not SECRET_KEY:
    raise RuntimeError(
        "SECRET_KEY is not set. Generate one with "
        "`python -c \"import secrets; print(secrets.token_urlsafe(64))\"` "
        "and put it in .env before starting the app."
    )
ALGORITHM = "HS256"
# Short access token + rotating refresh cookie, as terras-crm and terras-sku.
# The refresh token's life slides with use (idle limit) but never past the
# absolute limit from the password sign-in, so a stolen phone or token can't
# stay signed in forever.
ACCESS_TOKEN_EXPIRE_MINUTES = 15
REFRESH_IDLE_DAYS = 30
REFRESH_ABSOLUTE_DAYS = 90

# PBKDF2-SHA256 in passlib's modular-crypt format ($pbkdf2-sha256$rounds$salt$hash,
# "adapted" base64: '.' for '+', no padding), so hashes written while passlib was
# a dependency keep verifying and new ones stay readable by it.
_PBKDF2_PREFIX = "$pbkdf2-sha256$"
_PBKDF2_ROUNDS = 29000

def _ab64_encode(data: bytes) -> str:
    return base64.b64encode(data).decode().rstrip("=").replace("+", ".")

def _ab64_decode(data: str) -> bytes:
    data = data.replace(".", "+")
    return base64.b64decode(data + "=" * (-len(data) % 4))

def verify_password(plain_password: str, hashed_password: str) -> bool:
    try:
        rounds, salt, digest = hashed_password.removeprefix(_PBKDF2_PREFIX).split("$")
        expected = _ab64_decode(digest)
        actual = hashlib.pbkdf2_hmac("sha256", plain_password.encode(), _ab64_decode(salt), int(rounds), len(expected))
    except (ValueError, AttributeError):
        return False
    return hashed_password.startswith(_PBKDF2_PREFIX) and hmac.compare_digest(actual, expected)

def get_password_hash(password: str) -> str:
    salt = os.urandom(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, _PBKDF2_ROUNDS)
    return f"{_PBKDF2_PREFIX}{_PBKDF2_ROUNDS}${_ab64_encode(salt)}${_ab64_encode(digest)}"

def create_access_token(subject: Union[str, Any], expires_delta: timedelta = None) -> str:
    if expires_delta:
        expire = datetime.now(timezone.utc) + expires_delta
    else:
        expire = datetime.now(timezone.utc) + timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES)
    
    to_encode = {"sub": str(subject), "exp": expire, "typ": "access"}
    encoded_jwt = jwt.encode(to_encode, SECRET_KEY, algorithm=ALGORITHM)
    return encoded_jwt

def create_refresh_token(subject: Union[str, Any], auth_time: int | None = None) -> tuple[str, dict]:
    """Refresh JWT carrying `auth_time` (epoch of the password sign-in) through
    every rotation, so exp = min(now + idle, auth_time + absolute)."""
    now = int(datetime.now(timezone.utc).timestamp())
    auth_time = auth_time or now
    exp = min(now + REFRESH_IDLE_DAYS * 86400, auth_time + REFRESH_ABSOLUTE_DAYS * 86400)
    claims = {"sub": str(subject), "typ": "refresh", "jti": uuid.uuid4().hex, "auth_time": auth_time, "exp": exp}
    return jwt.encode(claims, SECRET_KEY, algorithm=ALGORITHM), claims
