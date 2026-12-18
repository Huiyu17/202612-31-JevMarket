"""Kafka -> Spark -> SQLite integration check with isolated data and no provider calls.

Runs the production launcher (scripts/dashboard_market.sh --replay) three times on one fresh
root and verifies: the first replay lands every bar; a second replay with a correction and a
new minute processes only new offsets from the checkpoint and applies the correction; an
empty replay leaves the projection unchanged. Linux/macOS only; needs Java 17 (JAVA_HOME) and
a virtualenv with the project installed (JEVMARKET_VENV, default .venv).
Usage: python ci/streaming_check.py [--root DIR] [--timeout SECONDS]
"""
import argparse
from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO / "src"))

from jevmarket.events import normalize  # noqa: E402
from jevmarket.dashboard.store import connect  # noqa: E402


def bar(symbol, minute, close, seq):
    raw = dict(T="b", S=symbol, t=f"2026-11-06T14:{minute:02d}:00Z", o=close-.2, h=close+.5, l=close-.4, c=close,
               vw=close, v=100, n=5)
    return normalize(raw, "iex", "ci-replay", seq, seq, received_at="2026-11-06T21:00:00Z")


def write(path, events):
    path.write_text("".join(json.dumps(e) + "\n" for e in events))
    return path


def replay(root, path, timeout, seed_venv=None):
    command = ["bash", str(REPO / "scripts/dashboard_market.sh"), "--root", str(root), "--replay", str(path)]
    env = os.environ.copy()
    if seed_venv:
        # Only the first batch uses the old runtime. Leave the broker and checkpoint in place.
        env.update(PYSPARK_PYTHON=str(seed_venv / "bin/python"), PYTHONPATH=str(REPO / "src"),
                   SPARK_LOCAL_IP="127.0.0.1", PYSPARK_DRIVER_PYTHON=str(seed_venv / "bin/python"))
        command = [str(seed_venv / "bin/spark-submit"), "--packages",
                   "org.apache.spark:spark-sql-kafka-0-10_2.12:3.5.6", "--conf",
                   f"spark.jars.ivy={seed_venv / 'ivy'}", "scripts/dashboard_market.py", "market", *command[2:]]
    result = subprocess.run(command, cwd=REPO, env=env, timeout=timeout, capture_output=True, text=True)
    if result.returncode:
        broker = root / "broker/broker.log"
        print(result.stdout[-4000:], result.stderr[-8000:], sep="\n", file=sys.stderr)
        if broker.exists():
            print("--- broker.log", broker.read_text()[-4000:], sep="\n", file=sys.stderr)
        raise SystemExit(f"replay of {path.name} failed with exit code {result.returncode}")


def projection(root):
    with closing(sqlite3.connect(root / "dashboard.sqlite")) as db:
        return {(s, t): (session, price, seq, o, h, l, v)
                for s, session, t, price, seq, o, h, l, v in db.execute(
                    "SELECT symbol,session,t,price,seq,open,high,low,volume FROM bars")}


def audit_sink(root):
    """Count attempted inserts, including replays the sink's offset guard ignores.

    The trigger and audit table exist only in this check's isolated database. An AFTER
    trigger would miss no-op upserts and could hide a lost checkpoint.
    """
    root.mkdir(parents=True, exist_ok=True)
    with closing(connect(root / "dashboard.sqlite")) as db:
        db.executescript("""
            CREATE TABLE ci_sink_attempts(symbol TEXT, t TEXT, seq INTEGER);
            CREATE TRIGGER ci_audit_sink BEFORE INSERT ON bars BEGIN
                INSERT INTO ci_sink_attempts VALUES(NEW.symbol, NEW.t, NEW.seq);
            END;
        """)


def sink_attempts(root):
    with closing(sqlite3.connect(root / "dashboard.sqlite")) as db:
        return db.execute("SELECT count(*) FROM ci_sink_attempts").fetchone()[0]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path)
    parser.add_argument("--seed-venv", type=Path, help="Spark 3.5.6 virtualenv used only for the first replay")
    parser.add_argument("--timeout", type=int, default=600)
    args = parser.parse_args()
    root = (args.root or Path(tempfile.mkdtemp(prefix="jev-streaming-"))).resolve()
    data = root.parent / (root.name + "-input")
    data.mkdir(parents=True, exist_ok=True)
    failures = []

    def expect(condition, message):
        print(("PASS " if condition else "FAIL ") + message, flush=True)
        if not condition:
            failures.append(message)

    audit_sink(root)
    first = [bar("AAPL", m, 200 + m, m) for m in range(30, 35)] + [bar("META", m, 600 + m, 10 + m) for m in (30, 31)]
    replay(root, write(data / "first.jsonl", first), args.timeout, args.seed_venv)
    after_first = projection(root)
    first_attempts = sink_attempts(root)
    expect(first_attempts == len(first), f"first replay attempts exactly 7 sink inserts ({first_attempts})")
    expect(len(after_first) == 7, f"first replay projects 7 bars ({len(after_first)})")
    expect(after_first.get(("AAPL", "2026-11-06T14:32:00Z"), (None, None))[:2] == ("2026-11-06", 232.0),
           "bars carry the New York session date and close price")
    expect(after_first[("AAPL", "2026-11-06T14:32:00Z")][3:] == (231.8, 232.5, 231.6, 100),
           "Kafka and Spark preserve distinct open/high/low and share volume")
    expect((root / "checkpoint/offsets").is_dir(), "Spark checkpoint is written")

    second = [bar("AAPL", 32, 232.5, 40), bar("AAPL", 35, 235, 41)]
    replay(root, write(data / "second.jsonl", second), args.timeout)
    after_second = projection(root)
    second_attempts = sink_attempts(root)
    inserted = second_attempts - first_attempts
    expect(inserted == len(second), f"checkpoint restart attempts only the 2 new sink inserts ({inserted})")
    expect(len(after_second) == 8, f"second replay adds only the new minute ({len(after_second)})")
    corrected = after_second.get(("AAPL", "2026-11-06T14:32:00Z"))
    expect(corrected is not None and corrected[1] == 232.5
           and corrected[2] > after_first[("AAPL", "2026-11-06T14:32:00Z")][2],
           "a corrected bar replaces the earlier revision by Kafka offset")
    expect(corrected[3:] == (232.3, 233.0, 232.1, 100), "corrections replace OHLCV together")
    untouched = {k: v for k, v in after_first.items() if k != ("AAPL", "2026-11-06T14:32:00Z")}
    expect(all(after_second[k] == v for k, v in untouched.items()),
           "untouched bars retain their original values and offsets")

    replay(root, write(data / "empty.jsonl", []), args.timeout)
    inserted = sink_attempts(root) - second_attempts
    expect(inserted == 0, f"an empty replay attempts no sink inserts ({inserted})")
    expect(projection(root) == after_second, "an empty replay leaves the projection unchanged")

    if failures:
        print(f"{len(failures)} streaming check(s) failed", file=sys.stderr)
        return 1
    print(f"All streaming checks passed (root {root})")
    return 0


if __name__ == "__main__":
    os.environ.setdefault("JEVMARKET_VENV", str(REPO / ".venv"))
    sys.exit(main())
