import argparse
from contextlib import contextmanager
import fcntl
import json
from pathlib import Path
import time

from .store import connect


@contextmanager
def single_worker(root, name):
    with (root/(name+".lock")).open("a") as lock:
        fcntl.flock(lock,fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def run_market(args, root, db):
    from confluent_kafka.admin import AdminClient, NewTopic
    from ..streaming import bootstrap
    from ..streaming.kafka import BOOTSTRAP, producer, wait_visible
    from ..providers.alpaca_market import credentials
    from .market import TOPIC, poll, publish, start_query
    headers = None if args.replay else credentials(args.credentials)
    broker = bootstrap.start(root/"broker")
    query = None
    try:
        admin = AdminClient({"bootstrap.servers":BOOTSTRAP})
        if TOPIC not in admin.list_topics(timeout=20).topics:
            admin.create_topics([NewTopic(TOPIC,1,1)])[TOPIC].result(timeout=30)
        writer = producer("jev.dashboard.collector")
        query = start_query(root)
        if args.replay:
            for path in args.replay:
                publish(writer,[json.loads(line) for line in path.read_text().splitlines()])
            wait_visible()
            query.processAllAvailable()
            return
        while query.isActive:
            try:
                poll(db,headers,writer)
            except Exception as exc:
                print("Market poll failed:",type(exc).__name__,flush=True)
                if args.once:
                    raise
            if args.once:
                wait_visible()
                query.processAllAvailable()
                return
            if query.awaitTermination(60):
                break
        raise RuntimeError("Spark query stopped")
    finally:
        try:
            if query:
                query.stop()
        finally:
            broker.terminate()
            broker.wait(timeout=30)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("command",choices=["market","news","serve"])
    parser.add_argument("--root",type=Path,default=Path("output/dashboard"))
    parser.add_argument("--credentials")
    parser.add_argument("--replay",nargs="+",type=Path,help="Saved regular-session canonical market bars")
    parser.add_argument("--jev-key-file",type=Path)
    parser.add_argument("--max-stories",type=int,default=20)
    parser.add_argument("--daily-limit", type=int, default=150, help="Maximum attempts for this worker per UTC day")
    parser.add_argument("--once",action="store_true")
    parser.add_argument("--port",type=int,default=8765)
    parser.add_argument("--insight-dir", type=Path, help="Mount the Insight public assets at /insight/")
    args = parser.parse_args()
    if args.insight_dir and args.command != "serve":
        parser.error("--insight-dir requires serve")
    if args.daily_limit < 0:
        parser.error("--daily-limit must be nonnegative")
    if not 1 <= args.max_stories <= 1000:
        parser.error("--max-stories must be 1 through 1000")
    if args.replay and args.command != "market":
        parser.error("--replay requires market")
    if args.command in ("market","news") and not args.credentials and not args.replay:
        parser.error("Provide --credentials for Alpaca")
    root = args.root.resolve()
    root.mkdir(parents=True,exist_ok=True)
    if args.command=="serve":
        from .web import serve
        serve(root, args.port, args.insight_dir, args.credentials)
        return
    db = connect(root/"dashboard.sqlite")
    with single_worker(root,args.command):
        if args.command=="market":
            run_market(args,root,db)
        else:
            from .news import ingest,classify,JevClient
            from .reactions import finalize_pending
            from ..providers.calendar import Calendar
            reaction_calendar = Calendar(args.credentials)
            from ..providers.jev import load_key
            client = JevClient(api_key=load_key(args.jev_key_file) if args.jev_key_file else None)
            with db:
                from .personal import project
                for revision, in db.execute("UPDATE jobs SET status='review' WHERE status='processing' RETURNING revision").fetchall():
                    project(db,revision)
            while True:
                for fn,params in [(ingest,(args.credentials,)),(classify,(client,args.max_stories,args.daily_limit)),
                                  (finalize_pending,(reaction_calendar,))]:
                    try:
                        fn(db,*params)
                    except Exception as exc:
                        print(fn.__name__,"failed:",type(exc).__name__,flush=True)
                        if args.once:
                            raise
                if args.once:
                    return
                time.sleep(60)


if __name__=="__main__":
    main()
