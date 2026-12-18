# JevMarket

**Columbia University · EECS E6893 Big Data Analytics · Fall 2026 · Project 202612-31**

Hoi Yan Lo, Huiyu Yang and Yihan Wu

[Final report](https://www.graphen.ai/course/bigdata/reports/202612-31.pdf) · [Slides](https://www.graphen.ai/course/bigdata/pptslides/202612-31.ppt) · [Video](https://www.youtube.com/watch?v=fphoPOdITZk) · [Course project index](https://www.ee.columbia.edu/~cylin/course/bigdata/projects/)

JevMarket puts company news, price candles and volume on one timeline. Select a marker to see the article revision, its source, and Jev's estimates of sentiment and importance. Ask AI uses the selected evidence and price measurements to explain possible connections. Timing alone cannot establish why a price moved.

## Try the workspace

Use Node.js 24 with npm. From the repository root, run the following commands.

```sh
cd frontend/workplace
npm ci
npm run dev
```

Open [the local demo](http://127.0.0.1:5180/?demo=1). Select NVDA, open a grouped news marker and switch between stories. The demo uses [synthetic candles and news](frontend/workplace/src/demo.ts) and a prepared assistant response. It needs no API keys. For live data, use the same address without `?demo=1` after starting the backend below.

## Reproduce the report

All remaining commands start at the repository root. Use Python 3.12 on Linux or macOS.

```sh
python3.12 -m venv .venv
source .venv/bin/activate
python evaluation/scoring.py
python evaluation/scoring.py | diff - evaluation/metrics.json
```

The scoring script needs only Python's standard library. An empty diff verifies the frozen scores and labels. The 54 Apple-tagged reports cover October 5–9, 2026. Each report counts once. Jev 1.14.0 is compared with an independent GPT-6.3 Astra reviewer. The [annotation rubric](evaluation/annotation.md) defines the task. These are model judgments, and only seven reference examples met the high-importance threshold.

| Measure | Result |
| --- | ---: |
| High-importance F1, score ≥ 71 | 0.714 |
| Sentiment macro-F1, confidence below 0.55 counted as unclear | 0.571 |
| Sentiment agreement | 32 / 54 |
| Unclear reference cases given a direction by Jev | 20 / 26 |

For chart delivery, alignment, reaction windows and evidence checks, see [the historical replay](evaluation/README.md). It requires licensed inputs. The application comes from the reviewed December build (`9114579`). The replay uses the original study's read and evidence functions (`bd870c3`) because later changes altered how evidence strength is computed.

## Run a local pipeline without provider keys

The market worker sends bars through Kafka and Spark Structured Streaming into SQLite. Install a Java 17 JDK, set `JAVA_HOME` to its directory and leave loopback ports 19092 and 19093 available. Activate the Python environment above.

```sh
python -m pip install -e .
python -m jevmarket.streaming.bootstrap
python ci/streaming_check.py
```

The first run downloads Kafka 3.9.1 and Spark connector dependencies. The check generates bars, restarts the worker against the same checkpoint, applies a correction and a new minute, then checks an empty replay. It uses a temporary database. The Spark launcher and pinned dependencies are in [scripts](scripts/) and [requirements](requirements/pipeline.txt).

## Run with your own feeds

Store Alpaca credentials outside this repository in a file with one assignment per line for `APCA_API_KEY_ID` and `APCA_API_SECRET_KEY`. Set `ALPACA_FILE` to its absolute path in each shell. Use separate terminals for the three commands below, with the same checkout and virtual environment.

```sh
# 1. Start the local API. Open http://127.0.0.1:8765/ to initialize the watchlist.
JEV_OPERATORS=local python -m jevmarket.dashboard serve --credentials "$ALPACA_FILE"

# 2. Stream IEX minute bars for subscribed symbols.
bash scripts/dashboard_market.sh --credentials "$ALPACA_FILE"

# 3. Collect news without sending articles to a paid classifier.
python -m jevmarket.dashboard news --credentials "$ALPACA_FILE" --daily-limit 0
```

The default shared directory is `output/dashboard`. The Vite server forwards API requests to port 8765. For optional live classification, set `TYPESAFE_API_KEY` in the news worker and choose a positive daily limit. Set `GEMINI_API_KEY` in the API process to enable Ask AI. These options send selected data to external providers and may incur charges. Keep credentials server-side and observe provider redistribution terms.

## Check the implementation

```sh
source .venv/bin/activate
python -m pip install -r requirements/iap.txt
PYTHONPATH=src python -m unittest discover -s tests
cd frontend/workplace
npm ci
npm test
npm run build
npx playwright install chromium
CI=1 npm run test:e2e
```

The Python suite uses temporary databases, loopback HTTP and provider substitutes. The web suite exercises the production build with controlled responses. This course package includes selected tests. Test counts in the paper refer to the earlier evaluation build.
