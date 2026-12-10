"""SQLite-compatible data access with Vercel-shared storage support."""

from __future__ import annotations

import os
import sqlite3
from contextlib import contextmanager
from pathlib import Path
from threading import Lock
from typing import Iterator

from app.config import get_settings


SCHEMA_PATH = Path(__file__).resolve().parent / "schema.sql"


class _BatchedTursoConnection:
    """Keep large DB-API executemany calls to a small number of HTTP requests."""

    def __init__(self, connection, batch_size: int = 250) -> None:
        self._connection = connection
        self._batch_size = batch_size

    def __getattr__(self, name):
        return getattr(self._connection, name)

    def executemany(self, sql, parameters):
        from itertools import islice

        total = 0
        rows = iter(parameters)
        while batch := list(islice(rows, self._batch_size)):
            results = self._connection.batch((sql, row) for row in batch)
            total += sum(max(result.rowcount, 0) for result in results)

        cursor = self._connection.cursor()
        cursor._rowcount = total
        return cursor


class DatabaseManager:
    """Manages local SQLite or shared Turso transactions and schema initialization."""

    def __init__(self, db_path: Path | None = None) -> None:
        self.db_path = db_path or get_settings().db_path
        self._wal_initialized = False
        self._version_lock = Lock()
        self.mutation_version = 1

    def bump_version(self) -> None:
        with self._version_lock:
            self.mutation_version += 1

    def ensure_directory(self) -> None:
        self.db_path.parent.mkdir(parents=True, exist_ok=True)

    def connect(self) -> sqlite3.Connection:
        if os.environ.get("VERCEL") == "1":
            database_url = os.environ.get("TURSO_DATABASE_URL")
            auth_token = os.environ.get("TURSO_AUTH_TOKEN")
            if not database_url or not auth_token:
                raise RuntimeError(
                    "Set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN for shared Vercel storage."
                )

            import turso_serverless

            conn = turso_serverless.connect(
                database_url,
                auth_token=auth_token,
                isolation_level=None,
            )
            conn.row_factory = turso_serverless.Row
            return _BatchedTursoConnection(conn)

        self.ensure_directory()
        conn = sqlite3.connect(
            str(self.db_path),
            timeout=15.0,
            isolation_level=None,
            check_same_thread=False,
        )
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON;")
        if not self._wal_initialized:
            conn.execute("PRAGMA journal_mode = WAL;")
            conn.execute("PRAGMA synchronous = NORMAL;")
            self._wal_initialized = True
        return conn

    @contextmanager
    def session(self, immediate: bool = False, bump_cache: bool = True) -> Iterator[sqlite3.Connection]:
        """Yield a database connection wrapped in an explicit transaction."""
        conn = self.connect()
        try:
            conn.execute("BEGIN IMMEDIATE" if immediate else "BEGIN")
            yield conn
            conn.execute("COMMIT")
            if bump_cache:
                self.bump_version()
        except Exception:
            try:
                conn.execute("ROLLBACK")
            except Exception:
                pass
            raise
        finally:
            conn.close()

    @contextmanager
    def read_only(self) -> Iterator[sqlite3.Connection]:
        """Yield a connection for read queries."""
        conn = self.connect()
        try:
            yield conn
        finally:
            conn.close()

    def init_schema(self) -> None:
        """Create all tables and indexes idempotently."""
        sql = SCHEMA_PATH.read_text(encoding="utf-8")
        conn = self.connect()
        try:
            conn.executescript(sql)
            self.bump_version()
        finally:
            conn.close()


_default_db: DatabaseManager | None = None


def get_db() -> DatabaseManager:
    """Return the singleton DatabaseManager configured from current settings."""
    global _default_db
    settings = get_settings()
    if _default_db is None or _default_db.db_path != settings.db_path:
        _default_db = DatabaseManager(settings.db_path)
    return _default_db
