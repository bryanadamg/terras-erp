"""Delivering in-app feedback from `feedback_outbox` to the GitHub inbox.

`api/feedback.py` writes each report to the outbox first and then asks for it
to be sent straight away; main.py's lifespan loop retries whatever is left every
RETRY_SECONDS. So a report survives GitHub being unreachable, the token not
being configured yet, or this server losing its internet — it goes out on the
first pass after that clears.

Rows are claimed with FOR UPDATE SKIP LOCKED, so with several workers each
report is sent by exactly one of them. The one way to send twice is a crash
between GitHub accepting the issue and the row's delete committing; triage
closes the duplicate.

Screenshots are stored as assets of the inbox repo's monthly `screenshots-YYYY-MM`
release (one release per month: GitHub caps a release's asset count) and shown inline in the issue — release assets rather than committed files: each
can be deleted on its own without rewriting git history, and in a private repo
they render only for people with access to it. The token therefore needs
Contents: write as well as Issues.
"""
import base64
import binascii
import logging
import os
import time
import uuid
from datetime import date
from typing import Sequence

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.feedback import FeedbackOutbox

logger = logging.getLogger(__name__)

APP_NAME = "terras-erp"
GITHUB_API = "https://api.github.com"
SCREENSHOT_RELEASE = "screenshots-{:%Y-%m}"  # formatted with the report's day
# Mirrors the dialog's own limits (terras-ui FeedbackDialog).
MAX_SHOTS = 3
MAX_SHOT_BYTES = 4 * 1024 * 1024
RETRY_SECONDS = 5 * 60
_MIME = {"png": "image/png", "jpg": "image/jpeg", "webp": "image/webp"}


class DeliveryError(Exception):
    """GitHub refused one of the steps; the report stays queued."""


def decode_screenshot(b64: str) -> tuple[bytes, str]:
    """The image bytes and their file extension; ValueError for anything else."""
    try:
        data = base64.b64decode(b64, validate=True)
    except binascii.Error:
        raise ValueError("Screenshot is not valid base64")
    if len(data) > MAX_SHOT_BYTES:
        raise ValueError("Screenshot is larger than 4 MB")
    # Sniffed from the bytes, never taken from the client.
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return data, "png"
    if data.startswith(b"\xff\xd8\xff"):
        return data, "jpg"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return data, "webp"
    raise ValueError("Screenshot must be a PNG, JPEG or WebP image")


def build_issue(
    payload: dict, sender: str | None, app_version: str, submitted_on: date, screenshot_urls: Sequence[str] = ()
) -> dict:
    message = payload["message"].strip()
    first_line = message.splitlines()[0] if message else ""
    title = first_line if len(first_line) <= 80 else first_line[:79] + "…"
    images = "".join(f"\n\n![screenshot {i}]({url})" for i, url in enumerate(screenshot_urls, 1))
    context = [
        f"**App:** {APP_NAME} {app_version}",
        f"**Page:** `{payload.get('page') or '-'}`",
        f"**Date:** {submitted_on.isoformat()}",
    ]
    if sender:
        context.append(f"**From:** {sender}")
    return {
        "title": title,
        "body": message + images + "\n\n---\n" + "  \n".join(context),
        "labels": ["feedback", APP_NAME],
    }


def _expect(res: httpx.Response, codes: tuple[int, ...], what: str) -> None:
    if res.status_code not in codes:
        raise DeliveryError(f"GitHub refused to {what}: HTTP {res.status_code} {res.text[:200]}")


async def upload_screenshots(
    client: httpx.AsyncClient, repo: str, headers: dict, shots: Sequence[tuple[bytes, str]], day: date
) -> list[str]:
    """Upload each image as an asset of that month's screenshots release; return their URLs."""
    tag = SCREENSHOT_RELEASE.format(day)
    res = await client.get(f"{GITHUB_API}/repos/{repo}/releases/tags/{tag}", headers=headers)
    if res.status_code == 404:
        res = await client.post(f"{GITHUB_API}/repos/{repo}/releases", headers=headers, json={
            "tag_name": tag,
            "name": tag,
            "body": "Storage for feedback screenshots. Delete an asset to remove its image from the issue.",
            "prerelease": True,
        })
    _expect(res, (200, 201), "find the screenshot release")
    release_id = res.json()["id"]

    urls = []
    for data, ext in shots:
        # Random name with the day only — the same coarseness as the issue body.
        name = f"{day.isoformat()}-{uuid.uuid4().hex[:12]}.{ext}"
        res = await client.post(
            f"https://uploads.github.com/repos/{repo}/releases/{release_id}/assets",
            params={"name": name},
            content=data,
            headers={**headers, "Content-Type": _MIME[ext]},
        )
        _expect(res, (201,), "upload a screenshot")
        urls.append(res.json()["browser_download_url"])
    return urls


async def _deliver(client: httpx.AsyncClient, repo: str, headers: dict, row: FeedbackOutbox) -> None:
    day = row.created_at.date()
    shots = [decode_screenshot(s) for s in row.payload.get("screenshots", [])]
    # ponytail: a retry after the uploads succeeded but the issue POST failed
    # uploads them again, orphaning the first copies in the release; prune
    # unlinked assets if that ever matters.
    urls = await upload_screenshots(client, repo, headers, shots, day) if shots else []
    issue = build_issue(row.payload, row.sender, row.app_version, day, urls)
    res = await client.post(f"{GITHUB_API}/repos/{repo}/issues", json=issue, headers=headers)
    _expect(res, (201,), "file the issue")


async def send_pending(
    db: AsyncSession, only_id: int | None = None, transport: httpx.AsyncBaseTransport | None = None
) -> int:
    """Send queued reports (or just `only_id`), oldest first; return how many reached GitHub.

    Never raises for a failed delivery: the row keeps its error and attempt
    count and waits for the next pass. `transport` is for tests.
    """
    token = os.getenv("FEEDBACK_GITHUB_TOKEN")
    repo = os.getenv("FEEDBACK_GITHUB_REPO")
    if not token or not repo:
        return 0

    ids_query = select(FeedbackOutbox.id).order_by(FeedbackOutbox.id)
    if only_id is not None:
        ids_query = ids_query.where(FeedbackOutbox.id == only_id)
    ids = (await db.execute(ids_query)).scalars().all()

    headers = {"Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json"}
    sent = 0
    # Generous: up to 3 × 4 MB goes up over the client's own uplink.
    async with httpx.AsyncClient(timeout=60, transport=transport) as client:
        for row_id in ids:
            row = (await db.execute(
                select(FeedbackOutbox).where(FeedbackOutbox.id == row_id).with_for_update(skip_locked=True)
            )).scalar_one_or_none()
            if row is None:  # another worker is sending it, or already has
                continue
            try:
                await _deliver(client, repo, headers, row)
            except (DeliveryError, httpx.HTTPError, ValueError) as e:
                row.attempts += 1
                row.last_error = str(e)[:1000]
                logger.warning("Feedback report %s not delivered (attempt %s): %s", row.id, row.attempts, e)
            else:
                await db.delete(row)
                sent += 1
            await db.commit()
    return sent


# --- The shared board -------------------------------------------------------------
# Every user sees triaged reports and their state, read back from the inbox. The
# triage label is the gate: an issue shows only once it carries one, so nothing
# goes up before the triager has read (and, if needed, retitled) it. Only the
# number, title and dates leave GitHub — never the body or screenshots.
# Triage label → board column. First match wins, so an approved feature that
# also gets a priority moves to that priority's column.
BOARD_COLUMNS = {
    "priority: urgent": "urgent",
    "priority: high": "high",
    "priority: low": "low",
    "type: feature": "feature",
}
BOARD_TTL_SECONDS = 5 * 60
# Done shows the most recently closed this many; open issues are always read in full.
BOARD_DONE_LIMIT = 100
# repo → (fetched at, items, untriaged count). Per worker; a few extra reads an hour is nothing.
_board_cache: dict[str, tuple[float, list[dict], int]] = {}


def untriaged_count(issues: list[dict]) -> int:
    """Open reports not yet given a triage label — waiting for review, off the board."""
    return sum(
        1 for i in issues
        if "pull_request" not in i and i["state"] == "open"
        and not {label["name"] for label in i.get("labels", [])} & BOARD_COLUMNS.keys()
    )


def board_items(issues: list[dict]) -> list[dict]:
    items = []
    for issue in issues:
        if "pull_request" in issue:
            continue
        labels = {label["name"] for label in issue.get("labels", [])}
        column = next((col for label, col in BOARD_COLUMNS.items() if label in labels), None)
        if column is None:
            continue  # not triaged yet
        triage = column  # kept on a Done card, so the board still shows it was urgent
        if issue["state"] == "closed":
            if issue.get("state_reason") != "completed":
                continue  # duplicate / won't do: not "done", just gone
            column = "done"
        items.append({
            "number": issue["number"],
            "title": issue["title"],
            "column": column,
            "triage": triage,
            "opened_on": issue["created_at"][:10],
            "closed_on": (issue.get("closed_at") or "")[:10] or None,
            # Set a milestone named after the release (e.g. v1.20.0) to show it.
            "version": (issue.get("milestone") or {}).get("title"),
        })
    return items


def forget_board() -> None:
    """Drop this worker's cached board, so a report just filed counts as pending at once."""
    _board_cache.pop(os.getenv("FEEDBACK_GITHUB_REPO") or "", None)


async def fetch_board(transport: httpx.AsyncBaseTransport | None = None) -> tuple[list[dict], int] | None:
    """(board items, untriaged count) for this app, cached; the last good copy if GitHub is down; None if never fetched."""
    token = os.getenv("FEEDBACK_GITHUB_TOKEN")
    repo = os.getenv("FEEDBACK_GITHUB_REPO")
    if not token or not repo:
        return None
    cached = _board_cache.get(repo)
    if cached and time.monotonic() - cached[0] < BOARD_TTL_SECONDS:
        return cached[1], cached[2]
    headers = {"Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json"}
    try:
        async with httpx.AsyncClient(timeout=15, transport=transport) as client:
            # Every open issue, page by page, so one nobody has touched lately
            # can't be pushed off the board by newer reports; then only the
            # latest closed ones, so Done stays a recent list.
            issues: list[dict] = []
            url, params = f"{GITHUB_API}/repos/{repo}/issues", {
                "labels": APP_NAME, "state": "open", "per_page": 100,
            }
            while url:
                res = await client.get(url, headers=headers, params=params)
                _expect(res, (200,), "list the open issues")
                issues += res.json()
                url, params = res.links.get("next", {}).get("url"), None  # next URL carries its own query
            res = await client.get(f"{GITHUB_API}/repos/{repo}/issues", headers=headers, params={
                "labels": APP_NAME, "state": "closed", "sort": "updated", "per_page": BOARD_DONE_LIMIT,
            })
            _expect(res, (200,), "list the closed issues")
            issues += res.json()
        items, untriaged = board_items(issues), untriaged_count(issues)
    except (DeliveryError, httpx.HTTPError, ValueError, KeyError) as e:
        logger.warning("Feedback board not refreshed: %s", e)
        return (cached[1], cached[2]) if cached else None
    _board_cache[repo] = (time.monotonic(), items, untriaged)
    return items, untriaged
