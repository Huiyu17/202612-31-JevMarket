"""Local Kafka -> checkpointed Spark price projection, plus REST catch-up."""
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

from ..events import iso, normalize, timestamp
from ..providers.alpaca_market import history
from .store import connect, observe, signal

TOPIC = "jev.dashboard.bars.v1"
NY = ZoneInfo("America/New_York")


def publish(producer, events):
    from ..streaming.kafka import checked_publish
    messages = [(TOPIC,e["symbol"],json.dumps(e)) for e in events]
    for i in range(0,len(messages),1000):
        checked_publish(producer,messages[i:i+1000])


def poll(db, headers, producer):
    end = datetime.now(timezone.utc).replace(second=0,microsecond=0)
    with db:
        signal(db, "market")
    active = db.execute("SELECT symbol,through FROM collection WHERE through IS NOT NULL ORDER BY symbol").fetchall()
    pending = db.execute("SELECT symbol,through FROM collection WHERE through IS NULL ORDER BY attempted,symbol LIMIT 5").fetchall()
    batches = [active[i:i+50] for i in range(0,len(active),50)]
    failures = []
    for group in batches + [[row] for row in pending]:
        symbols = [r["symbol"] for r in group]
        with db:
            db.executemany("UPDATE collection SET attempted=? WHERE symbol=?", [(iso(end),s) for s in symbols])
        floor = end - timedelta(days=14)
        start = min(max(floor,timestamp(r["through"])-timedelta(minutes=10)) if r["through"] else floor for r in group)
        try:
            collect(db, headers, producer, symbols, start, end)
        except Exception as exc:
            failures.append(exc)
    if failures:
        raise failures[0]


def collect(db, headers, producer, symbols, start, end):
    with db:
        signal(db,"market_fetch_started")
    params = urlencode(dict(start=(start-timedelta(days=10)).astimezone(NY).date(),end=end.astimezone(NY).date()))
    with observe(db,"Alpaca market"), TemporaryDirectory() as tmp:
        with urlopen(Request("https://paper-api.alpaca.markets/v2/calendar?"+params,
                             headers=headers),timeout=30) as response:
            sessions = {r["date"]:(r["open"],r["close"]) for r in json.load(response)}
        bars,_ = history(headers,iso(start),iso(end),Path(tmp),symbols)
    events = []
    for symbol, rows in bars.items():
        for seq,row in enumerate(rows):
            local = timestamp(row["t"]).astimezone(NY)
            hours = sessions.get(local.date().isoformat())
            if hours and hours[0] <= local.strftime("%H:%M") < hours[1]:
                events.append(normalize(row,"iex",iso(end),len(events),seq,symbols=symbols))
    publish(producer,events)
    with db:
        signal(db,"market_fetch_committed")
        db.executemany("INSERT OR IGNORE INTO sessions VALUES(?)", [(day,) for day in sessions])
        for symbol in symbols:
            latest = max((e["bar_start"] for e in events if e["symbol"] == symbol), default=None)
            db.execute("UPDATE collection SET through=?,expected=coalesce(?,expected) WHERE symbol=?",
                       (iso(end),latest,symbol))


def start_query(root):
    from pyspark.sql import SparkSession, functions as F
    from ..streaming.kafka import BOOTSTRAP
    spark = (SparkSession.builder.master("local[2]").appName("JevMarket dashboard")
             .config("spark.driver.bindAddress","127.0.0.1").config("spark.ui.enabled","false")
             .config("spark.sql.session.timeZone","UTC").getOrCreate())
    spark.sparkContext.setLogLevel("WARN")
    source = (spark.readStream.format("kafka").option("kafka.bootstrap.servers",BOOTSTRAP)
              .option("subscribe",TOPIC).option("startingOffsets","earliest")
              .option("kafka.isolation.level","read_committed").load())
    schema = "symbol STRING, bar_start STRING, bar STRUCT<open:STRING,high:STRING,low:STRING,close:STRING,volume:BIGINT>"
    prices = (source.select(F.from_json(F.col("value").cast("string"),schema).alias("e"),"offset")
              .select("e.symbol",F.to_date(F.from_utc_timestamp("e.bar_start","America/New_York")),
                      "e.bar_start",F.col("e.bar.close").cast("double"),"offset",
                      *[F.coalesce(F.col("e.bar."+name), F.col("e.bar.close")).cast("double")
                        for name in ("open", "high", "low")], "e.bar.volume"))
    def sink(batch, batch_id):
        db = connect(root/"dashboard.sqlite")
        try:
            with observe(db,"Spark"), db:
                db.executemany("""INSERT INTO bars(symbol,session,t,price,seq,open,high,low,volume) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(symbol,t)
                    DO UPDATE SET price=excluded.price,seq=excluded.seq,open=excluded.open,
                    high=excluded.high,low=excluded.low,volume=excluded.volume WHERE excluded.seq>bars.seq""",
                    (tuple(row) for row in batch.toLocalIterator()))
        finally:
            db.close()
    return prices.writeStream.foreachBatch(sink).option("checkpointLocation",str(root/"checkpoint")).start()
