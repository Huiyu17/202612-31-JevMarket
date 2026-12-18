"""Transactional publisher for market bars."""
import time

from confluent_kafka import Consumer, Producer, TopicPartition

from .bootstrap import PORT

BOOTSTRAP = f"127.0.0.1:{PORT}"
# Highest offset this process committed per (topic, partition); see wait_visible.
committed = {}


def producer(identity):
    p = Producer({"bootstrap.servers": BOOTSTRAP, "enable.idempotence": True,
                  "acks": "all", "max.in.flight.requests.per.connection": 5,
                  "transactional.id": identity, "transaction.timeout.ms": 60000})
    p.init_transactions(30)
    return p


def checked_publish(p, messages):
    errors, offsets = [], {}
    def delivered(error, message):
        if error:
            errors.append(str(error))
        else:
            key = (message.topic(), message.partition())
            offsets[key] = max(offsets.get(key, -1), message.offset())
    p.begin_transaction()
    try:
        for topic, key, value in messages:
            p.produce(topic, key=key, value=value, on_delivery=delivered)
        if p.flush(30) or errors: raise RuntimeError("Kafka delivery failed")
        p.commit_transaction(30)
    except Exception:
        p.abort_transaction(30)
        raise
    for key, offset in offsets.items():
        committed[key] = max(committed.get(key, -1), offset)


def wait_visible(timeout=60):
    """Block until a read_committed reader sees every record this process committed.

    commit_transaction can return before the broker writes the transaction markers, so the
    last stable offset briefly trails the commit. A Spark batch planned in that window sees
    no new data, and processAllAvailable() would return before the records are projected.
    """
    if not committed:
        return
    pending = dict(committed)
    consumer = Consumer({"bootstrap.servers": BOOTSTRAP, "group.id": "jev.dashboard.visibility",
                         "isolation.level": "read_committed", "enable.auto.commit": False})
    try:
        consumer.assign([TopicPartition(topic, partition, offset) for (topic, partition), offset in pending.items()])
        deadline = time.monotonic() + timeout
        while pending:
            if time.monotonic() > deadline:
                raise RuntimeError("Committed Kafka records did not become visible")
            message = consumer.poll(1)
            if message is None or message.error():
                continue
            key = (message.topic(), message.partition())
            if key in pending and message.offset() >= pending[key]:
                del pending[key]
    finally:
        consumer.close()
