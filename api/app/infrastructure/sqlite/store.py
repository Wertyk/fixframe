import asyncio
import sqlite3
from collections.abc import Iterator
from contextlib import closing, contextmanager
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from pathlib import Path

from pydantic import TypeAdapter, ValidationError

from app.application.paid_calls import ToolError
from app.domain.spending import can_reserve


@contextmanager
def _connection(path: Path) -> Iterator[sqlite3.Connection]:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(path)) as db, db:
            yield db
    except OSError, sqlite3.Error:
        raise ToolError("provider_failed") from None


@dataclass(frozen=True)
class SQLiteCache[T]:
    path: Path
    codec: TypeAdapter[tuple[T, ...]]

    @contextmanager
    def _open(self) -> Iterator[sqlite3.Connection]:
        with _connection(self.path) as db:
            db.execute(
                "CREATE TABLE IF NOT EXISTS cache "
                "(key TEXT PRIMARY KEY, items BLOB NOT NULL, expires REAL NOT NULL)"
            )
            yield db

    async def get(self, key: str, now: datetime) -> tuple[T, ...] | None:
        return await asyncio.to_thread(self._get, key, now)

    def _get(self, key: str, now: datetime) -> tuple[T, ...] | None:
        with self._open() as db:
            row = db.execute(
                "SELECT items FROM cache WHERE key = ? AND expires > ?", (key, now.timestamp())
            ).fetchone()
        if row is None:
            return None
        try:
            return self.codec.validate_json(row[0], strict=True)
        except ValidationError:
            return None

    async def put(self, key: str, items: tuple[T, ...], now: datetime, ttl: timedelta) -> None:
        await asyncio.to_thread(self._put, key, items, now, now + ttl)

    def _put(self, key: str, items: tuple[T, ...], now: datetime, expires: datetime) -> None:
        with self._open() as db:
            db.execute("CREATE INDEX IF NOT EXISTS cache_expiry ON cache(expires)")
            db.execute("DELETE FROM cache WHERE expires <= ?", (now.timestamp(),))
            db.execute(
                "INSERT OR REPLACE INTO cache (key, items, expires) VALUES (?, ?, ?)",
                (key, self.codec.dump_json(items), expires.timestamp()),
            )


@dataclass(frozen=True)
class SQLiteTranscriptBudget:
    path: Path

    async def claim(self, day: date, scope: str, limit: int) -> bool:
        return await asyncio.to_thread(self._claim, day, scope, limit)

    def _claim(self, day: date, scope: str, limit: int) -> bool:
        with _connection(self.path) as db:
            db.execute(
                "CREATE TABLE IF NOT EXISTS transcript_attempts "
                "(day TEXT, scope TEXT, attempts INTEGER NOT NULL, PRIMARY KEY(day, scope))"
            )
            db.execute("DELETE FROM transcript_attempts WHERE day < ?", (day.isoformat(),))
            claim = db.execute(
                "INSERT INTO transcript_attempts VALUES (?, ?, 1) "
                "ON CONFLICT(day, scope) DO UPDATE SET attempts = attempts + 1 "
                "WHERE attempts < ?",
                (day.isoformat(), scope, limit),
            )
            return claim.rowcount == 1


@dataclass(frozen=True)
class SQLiteSpendLedger:
    path: Path

    async def reserve(self, day: date, maximum: int, daily_limit: int) -> bool:
        return await asyncio.to_thread(self._reserve, day, maximum, daily_limit)

    def _reserve(self, day: date, maximum: int, daily_limit: int) -> bool:
        with _connection(self.path) as db:
            # Serialize the read and update even across independent worker processes.
            db.execute("BEGIN IMMEDIATE")
            db.execute(
                "CREATE TABLE IF NOT EXISTS spending "
                "(day TEXT PRIMARY KEY, micro_dollars INTEGER NOT NULL)"
            )
            row = db.execute(
                "SELECT micro_dollars FROM spending WHERE day = ?", (day.isoformat(),)
            ).fetchone()
            spent = row[0] if row else 0
            if not can_reserve(spent, maximum, daily_limit):
                return False
            db.execute(
                "INSERT OR REPLACE INTO spending (day, micro_dollars) VALUES (?, ?)",
                (day.isoformat(), spent + maximum),
            )
            return True

    async def settle(self, day: date, maximum: int, actual: int) -> None:
        await asyncio.to_thread(self._settle, day, maximum, actual)

    def _settle(self, day: date, maximum: int, actual: int) -> None:
        with _connection(self.path) as db:
            db.execute(
                "UPDATE spending SET micro_dollars = micro_dollars + ? WHERE day = ?",
                (actual - maximum, day.isoformat()),
            )
