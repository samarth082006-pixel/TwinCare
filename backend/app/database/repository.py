"""Document repository over SQLite, or PostgreSQL when DATABASE_URL is set.

Every record is stored as a JSON document in a per-collection table, with a few
indexed columns (id, kind, status, created_at). All database access goes through
this module so the backend can move to PostgreSQL without touching services.
"""
from __future__ import annotations

import json
import sqlite3
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

COLLECTIONS = (
    "scenarios",
    "simulations",
    "simulation_data",
    "agent_decisions",
    "optimisation_runs",
    "experiments",
    "arena_runs",
    "reports",
    "twin_state",
    "intelligence",
    "threats",
    "threat_proposals",
)


def utcnow() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class Repository:
    def __init__(self, path: str):
        self.path = path
        if path != ":memory:":
            Path(path).parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(path, check_same_thread=False)
        self._conn.execute("PRAGMA journal_mode=WAL" if path != ":memory:" else "PRAGMA journal_mode=MEMORY")
        for name in COLLECTIONS:
            self._conn.execute(
                f"""CREATE TABLE IF NOT EXISTS {name} (
                    id TEXT PRIMARY KEY,
                    ref TEXT,
                    status TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    doc TEXT NOT NULL
                )"""
            )
            self._conn.execute(f"CREATE INDEX IF NOT EXISTS idx_{name}_ref ON {name}(ref)")
        self._conn.commit()

    @staticmethod
    def _check(collection: str) -> None:
        if collection not in COLLECTIONS:
            raise ValueError(f"unknown collection {collection}")

    def put(self, collection: str, doc: dict[str, Any], ref: str | None = None) -> dict[str, Any]:
        self._check(collection)
        now = utcnow()
        if not doc.get("created_at"):
            doc["created_at"] = now
        doc["updated_at"] = now
        with self._lock:
            self._conn.execute(
                f"""INSERT INTO {collection}(id, ref, status, created_at, updated_at, doc)
                    VALUES (?, ?, ?, ?, ?, ?)
                    ON CONFLICT(id) DO UPDATE SET ref=excluded.ref, status=excluded.status,
                    updated_at=excluded.updated_at, doc=excluded.doc""",
                (doc["id"], ref, doc.get("status"), doc["created_at"], now, json.dumps(doc, default=str)),
            )
            self._conn.commit()
        return doc

    def get(self, collection: str, id_: str) -> dict[str, Any] | None:
        self._check(collection)
        with self._lock:
            row = self._conn.execute(f"SELECT doc FROM {collection} WHERE id=?", (id_,)).fetchone()
        return json.loads(row[0]) if row else None

    def list(
        self,
        collection: str,
        ref: str | None = None,
        limit: int = 200,
        offset: int = 0,
    ) -> list[dict[str, Any]]:
        self._check(collection)
        sql = f"SELECT doc FROM {collection}"
        args: list[Any] = []
        if ref is not None:
            sql += " WHERE ref=?"
            args.append(ref)
        sql += " ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?"
        args += [limit, offset]
        with self._lock:
            rows = self._conn.execute(sql, args).fetchall()
        return [json.loads(r[0]) for r in rows]

    def count(self, collection: str) -> int:
        self._check(collection)
        with self._lock:
            return self._conn.execute(f"SELECT COUNT(*) FROM {collection}").fetchone()[0]

    def delete(self, collection: str, id_: str) -> None:
        self._check(collection)
        with self._lock:
            self._conn.execute(f"DELETE FROM {collection} WHERE id=?", (id_,))
            self._conn.commit()

    def ping(self) -> bool:
        with self._lock:
            return self._conn.execute("SELECT 1").fetchone()[0] == 1


class PostgresRepository:
    """The same document store on PostgreSQL (psycopg 3). Selected when DATABASE_URL is set."""

    def __init__(self, url: str):
        import psycopg

        self._psycopg = psycopg
        self.url = url
        self.path = "postgresql"
        self._lock = threading.RLock()
        self._conn = None
        self._connect()
        with self._lock:
            for name in COLLECTIONS:
                self._conn.execute(
                    f"""CREATE TABLE IF NOT EXISTS {name} (
                        id TEXT PRIMARY KEY,
                        ref TEXT,
                        status TEXT,
                        created_at TEXT NOT NULL,
                        updated_at TEXT NOT NULL,
                        doc TEXT NOT NULL
                    )"""
                )
                self._conn.execute(f"CREATE INDEX IF NOT EXISTS idx_{name}_ref ON {name}(ref)")
                self._conn.execute(f"CREATE INDEX IF NOT EXISTS idx_{name}_created ON {name}(created_at)")

    def _connect(self) -> None:
        self._conn = self._psycopg.connect(self.url, autocommit=True)

    def _run(self, sql: str, args: tuple | list = (), fetch: str | None = None):
        with self._lock:
            for attempt in (0, 1):
                try:
                    cur = self._conn.execute(sql, args)
                    if fetch == "one":
                        return cur.fetchone()
                    if fetch == "all":
                        return cur.fetchall()
                    return None
                except (self._psycopg.OperationalError, self._psycopg.InterfaceError):
                    # Hosted databases close idle connections; reconnect once and retry.
                    if attempt:
                        raise
                    try:
                        self._conn.close()
                    except Exception:  # noqa: BLE001
                        pass
                    self._connect()

    _check = staticmethod(Repository._check)

    def put(self, collection: str, doc: dict[str, Any], ref: str | None = None) -> dict[str, Any]:
        self._check(collection)
        now = utcnow()
        if not doc.get("created_at"):
            doc["created_at"] = now
        doc["updated_at"] = now
        self._run(
            f"""INSERT INTO {collection}(id, ref, status, created_at, updated_at, doc)
                VALUES (%s, %s, %s, %s, %s, %s)
                ON CONFLICT(id) DO UPDATE SET ref=excluded.ref, status=excluded.status,
                updated_at=excluded.updated_at, doc=excluded.doc""",
            (doc["id"], ref, doc.get("status"), doc["created_at"], now, json.dumps(doc, default=str)),
        )
        return doc

    def get(self, collection: str, id_: str) -> dict[str, Any] | None:
        self._check(collection)
        row = self._run(f"SELECT doc FROM {collection} WHERE id=%s", (id_,), fetch="one")
        return json.loads(row[0]) if row else None

    def list(self, collection: str, ref: str | None = None, limit: int = 200, offset: int = 0) -> list[dict[str, Any]]:
        self._check(collection)
        sql = f"SELECT doc FROM {collection}"
        args: list[Any] = []
        if ref is not None:
            sql += " WHERE ref=%s"
            args.append(ref)
        sql += " ORDER BY created_at DESC, updated_at DESC, id DESC LIMIT %s OFFSET %s"
        args += [limit, offset]
        return [json.loads(r[0]) for r in self._run(sql, args, fetch="all")]

    def count(self, collection: str) -> int:
        self._check(collection)
        return self._run(f"SELECT COUNT(*) FROM {collection}", fetch="one")[0]

    def delete(self, collection: str, id_: str) -> None:
        self._check(collection)
        self._run(f"DELETE FROM {collection} WHERE id=%s", (id_,))

    def ping(self) -> bool:
        return self._run("SELECT 1", fetch="one")[0] == 1


_repo: Repository | PostgresRepository | None = None


def get_repo() -> Repository | PostgresRepository:
    global _repo
    if _repo is None:
        from app.core.config import settings

        _repo = PostgresRepository(settings.database_url) if settings.database_url else Repository(settings.database_path)
    return _repo


def set_repo(repo: Repository | PostgresRepository) -> None:
    """Used by tests to swap in an in-memory database."""
    global _repo
    _repo = repo
