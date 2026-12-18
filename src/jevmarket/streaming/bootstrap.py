"""Isolated, loopback-only Kafka 3.9.1 broker; use an existing Java17 runtime."""
import hashlib
import os
import re
import socket
import subprocess
import tarfile
import time
from pathlib import Path
from urllib.request import urlopen

ROOT = Path.cwd()
RUNTIME = Path(os.environ.get("JEVMARKET_RUNTIME", ROOT / ".runtime")).resolve()
KAFKA = RUNTIME / "kafka_2.13-3.9.1"
# The broker listens on PORT and its controller on PORT + 1. The VM test release sets
# JEVMARKET_KAFKA_PORT so that it runs beside production without sharing a broker.
PORT = int(os.environ.get("JEVMARKET_KAFKA_PORT", "19092"))


def environment():
    env = dict(os.environ)
    if not env.get("JAVA_HOME"):
        raise RuntimeError("Set JAVA_HOME to an existing Java 17 installation")
    if not (Path(env["JAVA_HOME"]) / "bin/java").exists(): raise RuntimeError("Set JAVA_HOME to Java17")
    env["KAFKA_HEAP_OPTS"] = "-Xms256m -Xmx512m"
    env["SPARK_LOCAL_IP"] = "127.0.0.1"
    return env


def install():
    if KAFKA.exists(): return
    RUNTIME.mkdir(parents=True, exist_ok=True)
    base = "https://archive.apache.org/dist/kafka/3.9.1/kafka_2.13-3.9.1.tgz"
    archive = RUNTIME / "kafka.tgz"
    with urlopen(base + ".sha512", timeout=30) as response:
        checksum_text = response.read().decode().split(":", 1)[-1]
        expected = "".join(checksum_text.split()).lower()
    if not re.fullmatch(r"[0-9a-f]{128}", expected): raise RuntimeError("Unexpected Kafka checksum format")
    if not archive.exists() or hashlib.sha512(archive.read_bytes()).hexdigest() != expected:
        with urlopen(base, timeout=60) as response, archive.open("wb") as file:
            while chunk := response.read(2**20): file.write(chunk)
    if hashlib.sha512(archive.read_bytes()).hexdigest() != expected: raise RuntimeError("Kafka checksum mismatch")
    with tarfile.open(archive) as file: file.extractall(RUNTIME, filter="data")
    archive.unlink()


def start(directory):
    install()
    for port in (PORT, PORT + 1):
        with socket.socket() as test:
            if test.connect_ex(("127.0.0.1", port)) == 0: raise RuntimeError(f"Port {port} is already occupied")
    directory = Path(directory).resolve()
    directory.mkdir(parents=True, exist_ok=True)
    config = directory / "broker.properties"
    config.write_text(f"""process.roles=broker,controller
node.id=1
controller.quorum.voters=1@127.0.0.1:{PORT + 1}
listeners=PLAINTEXT://127.0.0.1:{PORT},CONTROLLER://127.0.0.1:{PORT + 1}
advertised.listeners=PLAINTEXT://127.0.0.1:{PORT}
controller.listener.names=CONTROLLER
listener.security.protocol.map=CONTROLLER:PLAINTEXT,PLAINTEXT:PLAINTEXT
inter.broker.listener.name=PLAINTEXT
log.dirs={directory / 'logs'}
num.partitions=1
default.replication.factor=1
offsets.topic.replication.factor=1
transaction.state.log.replication.factor=1
transaction.state.log.min.isr=1
group.initial.rebalance.delay.ms=0
log.retention.hours=24
""")
    env = environment()
    storage = KAFKA / "bin/kafka-storage.sh"
    if not (directory / "logs/meta.properties").exists():
        cluster = subprocess.check_output([str(storage), "random-uuid"], env=env, text=True).strip()
        subprocess.run([str(storage), "format", "-t", cluster, "-c", str(config)], env=env, check=True,
                       stdout=subprocess.DEVNULL)
    log = (directory / "broker.log").open("a")
    process = subprocess.Popen([str(KAFKA / "bin/kafka-server-start.sh"), str(config)],
                               env=env, stdout=log, stderr=subprocess.STDOUT)
    log.close()
    for _ in range(60):
        if process.poll() is not None: raise RuntimeError("Kafka startup failed; inspect broker.log")
        with socket.socket() as test:
            if test.connect_ex(("127.0.0.1", PORT)) == 0: return process
        time.sleep(1)
    process.terminate()
    raise RuntimeError("Kafka startup timed out")


if __name__ == "__main__":
    install()
    print("Kafka 3.9.1 downloaded and checksum verified")
