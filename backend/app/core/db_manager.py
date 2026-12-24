import asyncio
import json
import threading
import logging
import os
import re
import subprocess
import shutil
import tempfile
import zipfile
from datetime import datetime
from pathlib import Path
from typing import Generator, AsyncGenerator, Optional, List
from sqlalchemy import create_engine, text
from sqlalchemy.ext.asyncio import create_async_engine, AsyncSession, async_sessionmaker
from sqlalchemy.orm import sessionmaker, Session
from sqlalchemy.engine import make_url
from fastapi.concurrency import run_in_threadpool
from app.schemas import DatabaseResponse, ConnectionProfile

logger = logging.getLogger(__name__)

# Matches filenames create_snapshot() produces (`snapshot_{label}_{YYYYmmdd}_{HHMMSS}.ext`)
# so the UI can tag scheduled vs. manual snapshots and retention can target only the
# ones the scheduler itself created. Anything that doesn't match (e.g. an uploaded
# file with an arbitrary name) is treated as "manual" — never auto-pruned.
_SNAPSHOT_NAME_RE = re.compile(r"^snapshot_(?P<label>.+)_(?P<ts>\d{8}_\d{6})\.\w+$")

# Uploaded images/PDFs (logos, sample photos, BOM design files, delivery notes) live on
# disk under static/ and are referenced from the DB only as `/static/...` URL strings.
# A dump alone therefore restores rows pointing at files that don't exist on the target
# host, so a snapshot bundles both: one .zip holding the dump plus the whole static tree
# at its original relative paths, which is what keeps those references resolvable.
_STATIC_DIR = Path("static")
_DUMP_NAMES = ("database.sql",)

# uvicorn reads WEB_CONCURRENCY as its --workers default. Every worker owns its own
# sync + async pools, so each one's share is cut to keep the total under Postgres'
# max_connections (100) with room left for pg_dump/psql and the migration step.
API_WORKERS = max(1, int(os.getenv("WEB_CONCURRENCY") or 1))
_POOL_SIZE = max(5, 20 // API_WORKERS)
_MAX_OVERFLOW = max(5, 10 // API_WORKERS)

# Restore progress is polled by whichever worker the request lands on, while the
# restore itself runs in one of them, so it is kept in a file every worker of the
# container sees instead of in process memory. /tmp is per container: a recreated
# container starts "idle", same as a restarted process did.
RESTORE_STATE_PATH = Path(tempfile.gettempdir()) / "terras-erp-restore-state.json"


def read_json_file(path: Path, default):
    try:
        return json.loads(path.read_text())
    except (OSError, ValueError):
        return default


def write_json_file(path: Path, value) -> None:
    # Write-then-rename so a reader never sees half a file.
    tmp = path.with_name(f"{path.name}.{os.getpid()}.tmp")
    tmp.write_text(json.dumps(value))
    os.replace(tmp, path)


def _pid_alive(pid) -> bool:
    try:
        os.kill(int(pid), 0)
        return True
    except (OSError, ValueError, TypeError):
        return False


def _bundle_snapshot(dump_path: Path, arcname: str, zip_path: Path) -> int:
    """Packs the DB dump + static/ into one portable .zip. Returns the file count."""
    count = 0
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.write(dump_path, arcname)
        if _STATIC_DIR.is_dir():
            for f in _STATIC_DIR.rglob("*"):
                if f.is_file():
                    # Stored relative to static/'s parent, so the archive always reads
                    # `static/<...>` no matter how _STATIC_DIR itself is spelled.
                    zf.write(f, f.relative_to(_STATIC_DIR.parent).as_posix())
                    count += 1
    return count


def _unpack_snapshot(zip_path: Path, dest: Path, on_file=None) -> Optional[Path]:
    """Extracts a bundled snapshot into `dest`: the dump, and the static tree under
    `dest/static/` — staged, not written over the live uploads, so a restore whose
    database load fails leaves today's files untouched (see _merge_static).
    Returns the extracted dump path, or None if the zip carries no dump.
    `on_file(done, total)` is called per extracted static file so the caller can report
    real progress rather than guessing at one."""
    dump = None
    with zipfile.ZipFile(zip_path) as zf:
        total = sum(1 for i in zf.infolist() if not i.is_dir())
        done = 0
        for info in zf.infolist():
            if info.is_dir():
                continue
            name = info.filename
            parts = Path(name).parts
            if not parts or ".." in parts or Path(name).is_absolute():
                continue  # zip-slip guard: never write outside the intended roots
            if name in _DUMP_NAMES:
                zf.extract(info, dest)
                dump = dest / name
            elif parts[0] == _STATIC_DIR.name:
                target = dest / Path(*parts)
                target.parent.mkdir(parents=True, exist_ok=True)
                with zf.open(info) as src, target.open("wb") as out:
                    shutil.copyfileobj(src, out)
            done += 1
            if on_file:
                on_file(done, total)
    return dump

def _merge_static(staged: Path) -> int:
    """Copies a staged static tree over static/. Merge, never mirror — a local file the
    bundle doesn't carry is left alone, since an orphaned file is harmless while a
    deleted one breaks a row that still points at it. Returns the file count."""
    if not staged.is_dir():
        return 0
    shutil.copytree(staged, _STATIC_DIR, dirs_exist_ok=True)
    return sum(1 for f in staged.rglob("*") if f.is_file())


def _psql_ready_dump(src: Path, dst: Path) -> None:
    """Copies a plain dump for psql, minus settings the server doesn't know.
    ponytail: the api image ships pg_dump 17 against a Postgres 15 server, whose dumps
    carry `SET transaction_timeout` (a 17-only GUC) — under ON_ERROR_STOP that one line
    would abort every restore. Drop this filter once the server is on 17+."""
    with src.open("rb") as fin, dst.open("wb") as fout:
        for line in fin:
            if not line.startswith(b"SET transaction_timeout"):
                fout.write(line)


def _label_for_filename(name: str) -> str:
    match = _SNAPSHOT_NAME_RE.match(name)
    return match.group("label") if match else "manual"

def _created_at_for(path: Path) -> datetime:
    """When the snapshot was taken. NOT st_ctime — that is the inode change time on
    Linux, so copying the snapshots dir into a fresh container stamps every file with
    the same rebuild timestamp. The filename carries the real wall clock; fall back to
    mtime for uploaded files with arbitrary names."""
    match = _SNAPSHOT_NAME_RE.match(path.name)
    if match:
        try:
            return datetime.strptime(match.group("ts"), "%Y%m%d_%H%M%S")
        except ValueError:
            pass
    return datetime.fromtimestamp(path.stat().st_mtime)

class DatabaseManager:
    def __init__(self):
        self._init_lock = threading.Lock()
        self._engine = None
        self._async_engine = None
        self._session_factory = None
        self._async_session_factory = None
        self._current_url = None
        self._profiles_path = Path("database_profiles.json")
        self._snapshots_dir = Path("snapshots")
        self._snapshots_dir.mkdir(exist_ok=True)
        # Restore runs as a background task and reports through here rather than holding
        # the HTTP request open: the psql load outlives a proxy's idle timeout, and a
        # client polling for phases needs answers while the schema is dropped — which is
        # exactly when nothing can be read out of the database itself.

    @property
    def _restore_state(self) -> dict:
        state = read_json_file(RESTORE_STATE_PATH, {"status": "idle"})
        # The worker running it died mid-restore: report that instead of "running" forever.
        if state.get("status") == "running" and not _pid_alive(state.get("pid")):
            return {**state, "status": "error", "phase": "Failed", "pct": 100,
                    "message": "Restore was interrupted: the API worker running it stopped"}
        return state

    @_restore_state.setter
    def _restore_state(self, value: dict) -> None:
        if value.get("status") == "running":
            value = {**value, "pid": os.getpid()}
        write_json_file(RESTORE_STATE_PATH, value)

    @property
    def restore_state(self) -> dict:
        return self._restore_state

    def _set_restore_phase(self, phase: str, pct: int, **extra) -> None:
        self._restore_state = {**self._restore_state, "status": "running", "phase": phase, "pct": pct, **extra}

    async def create_snapshot(self, label: str = "manual") -> DatabaseResponse:
        """Creates a snapshot of the current database plus every uploaded file, as one
        portable .zip (dump + static/ tree) that restores whole on any other instance."""
        if not self._current_url:
            return DatabaseResponse(message="No database connection", status=False)

        timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        filename = f"snapshot_{label}_{timestamp}"
        zip_path = self._snapshots_dir / f"{filename}.zip"

        try:
            with tempfile.TemporaryDirectory() as tmp:
                if "postgresql" in self._current_url:
                    url = make_url(self._current_url)

                    env = os.environ.copy()
                    if url.password:
                        env["PGPASSWORD"] = url.password

                    # Dump to a temp dir, not into snapshots/ — a half-written .sql sitting
                    # next to the finished bundles would show up in the snapshot list.
                    dump_path = Path(tmp) / "database.sql"

                    cmd = [
                        "pg_dump",
                        "-h", url.host or "localhost",
                        "-p", str(url.port or 5432),
                        "-U", url.username or "postgres",
                        "-f", str(dump_path),
                        url.database
                    ]
                    proc = await asyncio.create_subprocess_exec(
                        *cmd,
                        env=env,
                        stdout=asyncio.subprocess.PIPE,
                        stderr=asyncio.subprocess.PIPE
                    )
                    stdout, stderr = await proc.communicate()
                    if proc.returncode != 0:
                        raise Exception(f"pg_dump failed: {stderr.decode()}")
                    kind = "Postgres"

                else:
                    return DatabaseResponse(message="Unsupported database provider for snapshots", status=False)

                file_count = await run_in_threadpool(_bundle_snapshot, dump_path, dump_path.name, zip_path)

            return DatabaseResponse(
                message=f"{kind} snapshot created: {filename} ({file_count} uploaded file(s) included)",
                status=True,
                data={"filename": zip_path.name, "static_files": file_count},
            )
        except Exception as e:
            logger.error(f"Snapshot failed: {e}")
            zip_path.unlink(missing_ok=True)
            return DatabaseResponse(message=f"Snapshot failed: {str(e)}", status=False)

    def list_snapshots(self) -> List[dict]:
        """Lists all available snapshots."""
        files = []
        for f in self._snapshots_dir.glob("*"):
            stats = f.stat()
            files.append({
                "name": f.name,
                "size": stats.st_size,
                "created_at": _created_at_for(f).isoformat(),
                "label": _label_for_filename(f.name),
            })
        return sorted(files, key=lambda x: x["created_at"], reverse=True)

    def prune_old_scheduled_snapshots(self, retain_count: int) -> int:
        """Deletes the oldest scheduler-created snapshots beyond `retain_count`.
        Manual and uploaded snapshots are never touched. Returns the number deleted."""
        scheduled = [f for f in self.list_snapshots() if f["label"] == "scheduled"]
        deleted = 0
        for f in scheduled[retain_count:]:
            try:
                self.get_snapshot_path(f["name"]).unlink(missing_ok=True)
                deleted += 1
            except Exception as e:
                logger.error(f"Failed to prune snapshot {f['name']}: {e}")
        return deleted

    def get_snapshot_path(self, filename: str) -> Path:
        """Returns the absolute path to a snapshot file, guarding against path traversal."""
        safe_name = Path(filename).name  # strips all parent directory components
        return self._snapshots_dir / safe_name

    async def _terminate_other_connections(self, url, env: dict) -> None:
        """Force-close every other backend on this database before running DDL that needs
        exclusive locks (schema drop, ALTER ... OWNER TO). Necessary because the very request
        calling restore/wipe holds its own open auth session (get_current_user lazy-loads
        role.permissions via the sync get_db dependency, which FastAPI keeps open for the
        whole request) — without this, DDL on `permissions`/`role_permissions` deadlocks
        against its own caller's transaction and hangs forever."""
        cmd = [
            "psql",
            "-h", url.host or "localhost",
            "-p", str(url.port or 5432),
            "-U", url.username or "postgres",
            "-d", url.database,
            "-v", "ON_ERROR_STOP=1",
            "-c", "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid();",
        ]
        proc = await asyncio.create_subprocess_exec(
            *cmd, env=env,
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE
        )
        await proc.communicate()

    async def _safety_snapshot(self, before: str) -> None:
        """Snapshots the live data before a destructive admin action, so restoring the
        wrong snapshot or a mistaken wipe can itself be undone. Labelled `pre<action>`,
        so retention (scheduled-only) never prunes it. Raises when it can't be taken —
        never destroy data that isn't saved somewhere first."""
        res = await self.create_snapshot(label=f"pre{before}")
        if not res.status:
            raise Exception(f"safety snapshot before {before} failed, nothing was changed: {res.message}")

    async def restore_snapshot(self, filename: str) -> DatabaseResponse:
        """Restores the current database from a snapshot. All-or-nothing: the schema
        reset and the dump load run in one transaction that stops on the first error,
        and uploaded files are copied in only once the database is in — so a failed
        restore leaves both the data and the files exactly as they were."""
        if not self._current_url:
            return DatabaseResponse(message="No active database connection", status=False)

        safe_name = Path(filename).name
        filepath = self._snapshots_dir / safe_name
        if not filepath.exists():
            return DatabaseResponse(message="Snapshot file not found", status=False)

        tmpdir = tempfile.TemporaryDirectory()
        tmp = Path(tmpdir.name)
        restored_files = 0
        started = datetime.now()
        self._restore_state = {"status": "running", "phase": "Saving current data", "pct": 2,
                               "filename": safe_name, "started_at": started.isoformat()}
        try:
            if "postgresql" not in self._current_url:
                raise Exception("Unsupported database provider for restore")

            await self._safety_snapshot("restore")

            # .zip = bundle (dump + uploaded files). Bare .sql files still restore as
            # before, so snapshots taken before bundling — and hand-made pg_dumps — keep
            # working; they simply carry no files.
            dump = filepath
            if filepath.suffix.lower() == ".zip":
                def _progress(done: int, total: int) -> None:
                    # 10..35% spans the unpack; the share is real (files done / files in
                    # the bundle), only the band it maps onto is fixed.
                    self._set_restore_phase("Reading snapshot", 10 + int(25 * done / max(total, 1)),
                                            files_done=done, files_total=total)

                dump = await run_in_threadpool(_unpack_snapshot, filepath, tmp, _progress)
                if dump is None:
                    raise Exception("Bundle contains no database dump")
            ready = tmp / "restore.sql"
            await run_in_threadpool(_psql_ready_dump, dump, ready)

            if self._engine:
                self._engine.dispose()

            url = make_url(self._current_url)
            env = os.environ.copy()
            if url.password:
                env["PGPASSWORD"] = url.password

            self._set_restore_phase("Closing open connections", 40)
            await self._terminate_other_connections(url, env)

            # pg_dump snapshots are taken without --clean, so the schema is dropped and
            # recreated first. Both run inside one --single-transaction with
            # ON_ERROR_STOP: without it psql skips failing statements and still exits 0,
            # reporting a half-loaded database as restored.
            self._set_restore_phase("Loading database dump", 50)
            cmd = [
                "psql",
                "-h", url.host or "localhost",
                "-p", str(url.port or 5432),
                "-U", url.username or "postgres",
                "-d", url.database,
                "-v", "ON_ERROR_STOP=1",
                "--single-transaction",
                # client_min_messages: the CASCADE's one NOTICE per table would bury the
                # actual ERROR in the message shown to the admin.
                "-c", "SET client_min_messages = warning; DROP SCHEMA public CASCADE; CREATE SCHEMA public;",
                "-f", str(ready),
            ]
            proc = await asyncio.create_subprocess_exec(
                *cmd,
                env=env,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE
            )
            _, stderr = await proc.communicate()
            if proc.returncode != 0:
                raise Exception(f"database load failed, nothing was changed: {stderr.decode().strip()[-2000:]}")

            self._set_restore_phase("Restoring uploaded files", 90)
            restored_files = await run_in_threadpool(_merge_static, tmp / _STATIC_DIR.name)

            self._set_restore_phase("Reconnecting", 95)
            res = self.initialize(self._current_url)
            if res.status and restored_files:
                res.message = f"Database restored, with {restored_files} uploaded file(s)"
            self._restore_state = {
                "status": "done" if res.status else "error",
                "phase": "Finished" if res.status else "Failed",
                "pct": 100, "filename": safe_name, "message": res.message,
                "files_restored": restored_files,
                "started_at": started.isoformat(),
                "elapsed_seconds": round((datetime.now() - started).total_seconds(), 1),
            }
            return res
        except Exception as e:
            logger.error(f"Restore failed: {e}")
            self._restore_state = {
                "status": "error", "phase": "Failed", "pct": 100, "filename": safe_name,
                "message": f"Restore failed: {str(e)}",
                "started_at": started.isoformat(),
                "elapsed_seconds": round((datetime.now() - started).total_seconds(), 1),
            }
            return DatabaseResponse(message=f"Restore failed: {str(e)}", status=False)
        finally:
            tmpdir.cleanup()

    async def wipe_and_reset(self) -> DatabaseResponse:
        """Irreversibly drops every table/row in the current database, then rebuilds
        it from scratch (Alembic migrations + init_db seeding). Used to blow away
        stale local data before importing a snapshot from another environment."""
        if not self._current_url:
            return DatabaseResponse(message="No active database connection", status=False)

        try:
            await self._safety_snapshot("wipe")
            if self._engine:
                self._engine.dispose()
            if self._async_engine:
                await self._async_engine.dispose()

            if "postgresql" in self._current_url:
                url = make_url(self._current_url)
                env = os.environ.copy()
                if url.password:
                    env["PGPASSWORD"] = url.password

                await self._terminate_other_connections(url, env)

                drop_cmd = [
                    "psql",
                    "-h", url.host or "localhost",
                    "-p", str(url.port or 5432),
                    "-U", url.username or "postgres",
                    "-d", url.database,
                    "-v", "ON_ERROR_STOP=1",
                    "-c", "DROP SCHEMA public CASCADE; CREATE SCHEMA public;"
                ]
                proc = await asyncio.create_subprocess_exec(
                    *drop_cmd, env=env,
                    stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE
                )
                stdout, stderr = await proc.communicate()
                if proc.returncode != 0:
                    raise Exception(f"schema drop failed: {stderr.decode()}")

                mig_env = env.copy()
                mig_env["DATABASE_URL"] = self._current_url
                mig_proc = await asyncio.create_subprocess_exec(
                    "alembic", "upgrade", "head", env=mig_env,
                    stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE
                )
                stdout, stderr = await mig_proc.communicate()
                if mig_proc.returncode != 0:
                    raise Exception(f"migration replay failed: {stderr.decode()}")
            else:
                return DatabaseResponse(message="Unsupported database provider for wipe", status=False)

            init_res = self.initialize(self._current_url)
            if not init_res.status:
                return init_res

            from app.db.init_db import init_db
            await run_in_threadpool(init_db)

            return DatabaseResponse(message="Database wiped and reset to a blank, freshly-seeded state", status=True)
        except Exception as e:
            logger.error(f"Wipe failed: {e}")
            return DatabaseResponse(message=f"Wipe failed: {str(e)}", status=False)

    def initialize(self, database_url: str) -> DatabaseResponse:
        """
        Initializes both sync and async database engines.
        """
        # The app runs Postgres-only SQL (jsonb, gen_random_uuid, async sessions), so
        # any other provider would connect and then fail on the first real query.
        if "postgresql" not in database_url:
            return DatabaseResponse(message="Only PostgreSQL databases are supported", status=False)
        with self._init_lock:
            try:
                # 1. Sync Engine
                if self._engine:
                    self._engine.dispose()

                self._current_url = database_url

                self._engine = create_engine(
                    database_url,
                    pool_pre_ping=False, # Disabled to prevent shared-state Greenlet errors
                    pool_size=_POOL_SIZE,
                    max_overflow=_MAX_OVERFLOW,
                    pool_recycle=3600,
                )

                self._session_factory = sessionmaker(
                    autocommit=False,
                    autoflush=False,
                    bind=self._engine
                )

                # 2. Async Engine
                async_url = database_url.replace("postgresql+psycopg2://", "postgresql+asyncpg://")
                self._async_engine = create_async_engine(
                    async_url,
                    pool_pre_ping=False, # Disabled to prevent asyncpg do_ping Greenlet errors
                    pool_size=_POOL_SIZE,
                    max_overflow=_MAX_OVERFLOW,
                    pool_recycle=3600
                )
                self._async_session_factory = async_sessionmaker(
                    autocommit=False,
                    autoflush=False,
                    expire_on_commit=False, # Critical for Pydantic serialization
                    bind=self._async_engine,
                    class_=AsyncSession
                )

                return DatabaseResponse(message="Database initialized successfully", status=True)
            except Exception as e:
                logger.error(f"Database initialization failed: {e}")
                return DatabaseResponse(message=str(e), status=False)

    def get_session(self) -> Generator[Session, None, None]:
        if not self._session_factory:
            raise RuntimeError("DatabaseManager not initialized.")
        
        db = self._session_factory()
        try:
            yield db
        finally:
            try:
                db.close()
            except Exception:
                # Connection may have been force-terminated server-side (e.g. by
                # restore_snapshot/wipe_and_reset's _terminate_other_connections) —
                # nothing to clean up in that case.
                pass

    async def get_async_session(self) -> AsyncGenerator[AsyncSession, None]:
        if not self._async_session_factory:
            raise RuntimeError("Async DatabaseManager not initialized.")

        async with self._async_session_factory() as session:
            try:
                yield session
            finally:
                try:
                    await session.close()
                except Exception:
                    pass

    @property
    def engine(self):
        return self._engine

    @property
    def async_engine(self):
        return self._async_engine

    @property
    def session_factory(self):
        return self._session_factory

    @property
    def async_session_factory(self):
        """For background work that owns its own session rather than taking one
        from a request (the event-log relay). Request handlers keep using the
        `get_async_db` dependency."""
        return self._async_session_factory

    @property
    def current_url(self):
        return self._current_url

# Global instance
db_manager = DatabaseManager()
