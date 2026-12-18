#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")/.."
export PYTHONPATH="$PWD/src"
export SPARK_LOCAL_IP=127.0.0.1
venv="${JEVMARKET_VENV:-$PWD/.venv}"
export PYSPARK_PYTHON="$venv/bin/python"
export PYSPARK_DRIVER_PYTHON="$venv/bin/python"
exec "$venv/bin/spark-submit" --packages org.apache.spark:spark-sql-kafka-0-10_2.13:4.3.0 --conf "spark.jars.ivy=${JEVMARKET_RUNTIME:-$PWD/.runtime}/ivy" scripts/dashboard_market.py market "$@"
