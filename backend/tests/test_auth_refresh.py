"""Refresh-token session: rotation, replay refusal, logout, absolute cap."""
import time

import pytest

from app.api.auth import REFRESH_COOKIE
from app.core.security import REFRESH_ABSOLUTE_DAYS, create_refresh_token, get_password_hash
from app.models.auth import User

LOGIN = {"username": "refresh_test", "password": "refreshpass"}


@pytest.fixture
def regular_user(db_session):
    user = User(username="refresh_test", full_name="Refresh Test", hashed_password=get_password_hash("refreshpass"))
    db_session.add(user)
    db_session.commit()
    db_session.refresh(user)
    return user


def _send(client, path, token):
    client.cookies.clear()
    client.cookies.set(REFRESH_COOKIE, token)
    return client.post(path)


def _refresh(client, token):
    return _send(client, "/api/auth/refresh", token)


def test_refresh_rotates_and_refuses_replay(client, regular_user):
    login = client.post("/api/token", data=LOGIN)
    assert login.status_code == 200
    first = login.cookies[REFRESH_COOKIE]

    res = _refresh(client, first)
    assert res.status_code == 200, res.text
    second = res.cookies[REFRESH_COOKIE]
    assert second != first
    me = client.get("/api/users/me", headers={"Authorization": f"Bearer {res.json()['access_token']}"})
    assert me.status_code == 200

    # The spent token is a replay now; the rotated one still works.
    assert _refresh(client, first).status_code == 401
    assert _refresh(client, second).status_code == 200


def test_logout_revokes_the_refresh_token(client, regular_user):
    token = client.post("/api/token", data=LOGIN).cookies[REFRESH_COOKIE]
    assert _send(client, "/api/auth/logout", token).status_code == 204
    assert _refresh(client, token).status_code == 401


def test_refresh_token_is_not_a_bearer_token(client, regular_user):
    token = client.post("/api/token", data=LOGIN).cookies[REFRESH_COOKIE]
    assert client.get("/api/users/me", headers={"Authorization": f"Bearer {token}"}).status_code == 401


def test_absolute_limit_caps_the_session(client, regular_user):
    signed_in_long_ago = int(time.time()) - REFRESH_ABSOLUTE_DAYS * 86400 - 60
    token, _ = create_refresh_token(regular_user.id, signed_in_long_ago)
    assert _refresh(client, token).status_code == 401

    # Rotation keeps the original sign-in time, so the cap can't be slid past.
    almost = int(time.time()) - REFRESH_ABSOLUTE_DAYS * 86400 + 3600
    res = _refresh(client, create_refresh_token(regular_user.id, almost)[0])
    assert res.status_code == 200
    assert int(res.headers["set-cookie"].split("Max-Age=")[1].split(";")[0]) <= 3600


def test_deactivated_user_cannot_refresh(client, regular_user, db_session):
    token = client.post("/api/token", data=LOGIN).cookies[REFRESH_COOKIE]
    regular_user.is_active = False
    db_session.commit()
    assert _refresh(client, token).status_code == 401
