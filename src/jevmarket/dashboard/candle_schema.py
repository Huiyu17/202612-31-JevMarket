"""Prepare or roll back the candle schema while all VM services are stopped."""
import argparse
from contextlib import closing
from pathlib import Path
import sqlite3

from .store import connect


def prepare(path, action):
    if action == "check" and not path.exists():
        return  # First start on a newly provisioned VM.
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=rw", uri=True)) as db:
        version = db.execute("PRAGMA user_version").fetchone()[0]
        if action == "check":
            if version != 3:
                raise ValueError(f"schema v{version}: stop all three services and follow docs/OPERATIONS.md")
        elif action == "upgrade":
            if version not in (0, 2, 3):
                raise ValueError(f"unsupported schema v{version}")
            with closing(connect(path)):
                pass
        elif action == "downgrade":
            with db:
                db.execute("BEGIN IMMEDIATE")
                version = db.execute("PRAGMA user_version").fetchone()[0]
                if version == 2:
                    return
                if version != 3:
                    raise ValueError(f"unsupported schema v{version}")
                # Keep OHLCV for unchanged offsets across a rollback to the old writer.
                db.execute("""CREATE TABLE rollback_candles(symbol TEXT, t TEXT, seq INTEGER,
                           open REAL, high REAL, low REAL, volume INTEGER, PRIMARY KEY(symbol,t))""")
                db.execute("""INSERT INTO rollback_candles
                           SELECT symbol,t,seq,open,high,low,volume FROM bars""")
                for column in ("open", "high", "low", "volume"):
                    db.execute(f'ALTER TABLE bars DROP COLUMN "{column}"')
                db.execute("PRAGMA user_version=2")
        else:
            raise ValueError(f"unknown schema action {action}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("check", "upgrade", "downgrade"))
    parser.add_argument("database", type=Path)
    args = parser.parse_args()
    prepare(args.database, args.action)
