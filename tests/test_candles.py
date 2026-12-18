"""OHLCV upgrades and scheduled-session comparison contracts."""
from contextlib import closing
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest

from jevmarket.dashboard.candle_schema import prepare
from jevmarket.dashboard.personal import chart, chart_delta, ensure_user, news_page, project, quotes
from jevmarket.dashboard.store import connect


class CandleMigrationTests(unittest.TestCase):
    def test_v2_upgrade_preserves_rows_offsets_and_jobs_and_is_idempotent(self):
        with TemporaryDirectory() as folder:
            path = Path(folder) / 'dashboard.sqlite'
            # Build a representative v2 database, including its personal projections.
            with closing(connect(path)) as db, db:
                db.execute('DROP TABLE bars')
                db.execute('CREATE TABLE bars(symbol TEXT,session TEXT,t TEXT,price REAL,seq INTEGER,PRIMARY KEY(symbol,t))')
                db.execute("INSERT INTO bars VALUES('AAPL','2026-11-06','2026-11-06T14:30:00Z',101.25,42)")
                db.execute("INSERT INTO jobs VALUES('r','s','2026-11-06T15:00:00Z','{}','pending',NULL)")
                db.execute('PRAGMA user_version=2')
            for _ in range(2):
                with closing(connect(path)) as db:
                    self.assertEqual(tuple(db.execute('SELECT price,seq,open,high,low,volume FROM bars').fetchone()),
                                     (101.25, 42, 101.25, 101.25, 101.25, None))
                    self.assertEqual(db.execute('SELECT count(*) FROM bars').fetchone()[0], 1)
                    self.assertEqual(db.execute('SELECT status FROM jobs').fetchone()[0], 'pending')
                    self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], 3)
            with closing(connect(path)) as db, db:
                db.execute('UPDATE bars SET open=100,high=102,low=99,volume=1234')
            with closing(connect(path)) as db:
                self.assertEqual(tuple(db.execute('SELECT open,high,low,volume FROM bars').fetchone()),
                                 (100, 102, 99, 1234))

    def test_legacy_writer_rollback_and_reupgrade_preserve_offsets_and_candles(self):
        with TemporaryDirectory() as folder:
            path = Path(folder) / 'dashboard.sqlite'
            with closing(connect(path)) as db, db:
                db.executemany('INSERT INTO bars VALUES(?,?,?,?,?,?,?,?,?)', [
                    ('AAPL', 'day', 'a', 100, 1, 98, 101, 97, 500),
                    ('AAPL', 'day', 'b', 105, 2, 100, 106, 99, 300)])
            prepare(path, 'downgrade')
            prepare(path, 'downgrade')
            with self.assertRaisesRegex(ValueError, 'schema v2'):
                prepare(path, 'check')
            with closing(sqlite3.connect(path)) as db, db:
                db.executemany("""INSERT INTO bars VALUES(?,?,?,?,?) ON CONFLICT(symbol,t)
                    DO UPDATE SET price=excluded.price,seq=excluded.seq WHERE excluded.seq>bars.seq""",
                    [('AAPL', 'day', 'a', 103, 3), ('AAPL', 'day', 'c', 107, 4)])
            prepare(path, 'upgrade')
            prepare(path, 'upgrade')
            prepare(path, 'check')
            with closing(connect(path)) as db:
                rows = db.execute('SELECT price,seq,open,high,low,volume FROM bars ORDER BY t')
                self.assertEqual([tuple(r) for r in rows], [
                    (103, 3, 103, 103, 103, None), (105, 2, 100, 106, 99, 300), (107, 4, 107, 107, 107, None)])
                self.assertEqual(db.execute('PRAGMA integrity_check').fetchone()[0], 'ok')

    def test_v0_price_history_is_not_dropped(self):
        with TemporaryDirectory() as folder:
            path = Path(folder) / 'dashboard.sqlite'
            with closing(sqlite3.connect(path)) as db, db:
                db.execute('CREATE TABLE bars(symbol TEXT,session TEXT,t TEXT,price REAL,seq INTEGER,PRIMARY KEY(symbol,t))')
                db.execute("INSERT INTO bars VALUES('AAPL','2026-11-06','2026-11-06T14:30:00Z',100,3)")
            with closing(connect(path)) as db:
                self.assertEqual(tuple(db.execute('SELECT price,open,high,low,volume FROM bars').fetchone()),
                                 (100, 100, 100, 100, None))


class CandleContractTests(unittest.TestCase):
    def setUp(self):
        self.db = connect(':memory:')
        self.addCleanup(self.db.close)
        ensure_user(self.db, 'reader')

    def test_seven_columns_and_calendar_baselines_match_quotes_and_delta(self):
        self.db.executemany('INSERT INTO sessions VALUES(?)', [('2026-11-05',), ('2026-11-06',), ('2026-11-09',)])
        self.db.executemany('INSERT INTO bars(symbol,session,t,price,seq,open,high,low,volume) VALUES(?,?,?,?,?,?,?,?,?)',
                            [('AAPL', '2026-11-05', '2026-11-05T20:59:00Z', 100, 1, 99, 101, 98, 1000),
                             ('AAPL', '2026-11-06', '2026-11-06T14:30:00Z', 110, 2, 105, 112, 104, 2000)])
        expected = ['2026-11-06T14:30:00Z', 105, 112, 104, 110, 2000, '2026-11-06']
        self.assertEqual(chart(self.db, 'reader', 'AAPL', '1D'), [expected])
        delta = chart_delta(self.db, 'reader', 'AAPL', '1D', 1)
        self.assertEqual(delta['rows'], [expected])
        self.assertFalse(delta['reset'])
        self.assertEqual(delta['prior_closes'], {'2026-11-06': 100})
        quote = next(q for q in quotes(self.db, 'reader') if q['symbol'] == 'AAPL')
        self.assertAlmostEqual(quote['change'], (expected[4]/delta['prior_closes'][expected[6]]-1)*100)
        # A baseline correction outside the displayed 1D window still invalidates
        # the chart version and updates daily percentages without replacing candles.
        self.db.execute("UPDATE bars SET price=102,seq=3 WHERE session='2026-11-05'")
        delta = chart_delta(self.db, 'reader', 'AAPL', '1D', 2)
        self.assertEqual(delta['rows'], [])
        self.assertEqual((delta['version'], delta['prior_closes']), (3, {'2026-11-06': 102}))
        self.db.execute("DELETE FROM bars WHERE session='2026-11-06'")
        self.db.execute("INSERT INTO bars(symbol,session,t,price,seq) VALUES('AAPL','2026-11-09','2026-11-09T14:30:00Z',120,4)")
        self.assertIsNone(chart_delta(self.db, 'reader', 'AAPL', '1D')['prior_closes']['2026-11-09'])

    def test_news_publication_is_independent_of_job_update_in_snapshot_and_delta(self):
        for i, extra in enumerate([{'created_at': '2026-11-06T14:30:59Z'},
                                   {'provider_object': {'created_at': '2026-11-06T14:31:00Z'}}, {}]):
            payload = dict(headline='News', summary='', symbols=['AAPL'], watchlist_symbols=['AAPL'], **extra)
            self.db.execute("INSERT INTO jobs VALUES(?,?,?,?,'done',.873)",
                            (str(i), str(i), '2026-11-09T18:00:00Z', json.dumps(payload)))
            project(self.db, str(i))
        for after in (None, 0):
            items = {n['story']: n for n in news_page(self.db, 'reader', after)['items']}
            self.assertEqual(items['0']['published_at'], '2026-11-06T14:30:59Z')
            self.assertEqual(items['1']['published_at'], '2026-11-06T14:31:00Z')
            self.assertIsNone(items['2']['published_at'])
            self.assertEqual(items['0']['at'], '2026-11-09T18:00:00Z')
            self.assertEqual(items['0']['confidence'], .873)
