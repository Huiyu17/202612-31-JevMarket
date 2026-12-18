# Historical replay

Run from the repository root with Python 3.12 active and Node 24 installed. The [offline scoring check](../README.md#reproduce-the-report) needs neither provider access nor raw data. For the remaining experiments use your own authorized Alpaca archive. No provider credentials, news text, raw market feeds or production databases are distributed here.

## Obtain the inputs

Use an Alpaca account with access to historical IEX bars and company news. Set `ALPACA_FILE` to the credentials file described in the [root README](../README.md#run-with-your-own-feeds). Choose a new local directory for the download.

```sh
DATA="$PWD/data/october"
PYTHONPATH=src python evaluation/acquire.py "$ALPACA_FILE" "$DATA"
```

The acquisition script requests META, AAPL, AMZN, NFLX and GOOGL. It fetches unadjusted one-minute bars during 13:30–20:00 UTC (end exclusive) on October 5–9, 2026. It requests news from October 5 at 04:00 UTC through October 10 at 04:00 UTC (end exclusive), retaining headlines and summaries where supplied. Provider responses remain under the chosen directory. No model calls are made.

An equivalent existing archive can be used directly. Set `DATA` to the directory containing both paths below.

- `full-sessions-20261005-09/days/YYYY-MM-DD/history.jsonl` contains canonical bars from [normalize](../src/jevmarket/events.py).
- `news-week-*/corpus.jsonl` contains the normalized revisions from [download_news](../src/jevmarket/providers/alpaca_news.py). Use only one matching news directory.

The study used a retrospective October 30 news snapshot. Providers may revise or remove records. The preparation step checks the archived inputs before applying the frozen scores. If this fails, the download cannot be treated as an exact replication. Do not substitute new articles for the 54 labeled records.

## Run the experiments

```sh
(cd frontend/workplace && npm ci)
bash evaluation/replay.sh "$DATA"
```

The runner builds a temporary event file, loads the study modules from `paper_src` for Python and uses the unchanged alignment and filtering functions in the React source. It makes no external requests. Expected checks on the original 9,713 bars and 221 reports follow.

| Script | Check | Expected observation |
| --- | --- | --- |
| `refresh.py` | Rebuild the chart after each update | 390 matching snapshots. Full responses total 49,162,604 bytes, incremental responses 394,916 bytes (99.2% reduction). |
| `refresh.py` | Repeat all news inputs | 221 items on first read, zero additional items on repeat. |
| `evidence.py` | Inspect pre-generation evidence for 54 AAPL stories | With headlines only, 35 weak and 19 medium. With summaries, 35 weak, 17 medium and 2 strong. |
| `windows.py` | Check trading windows for 319 article-symbol pairs | 302 reactions, 300 five-minute returns and 274 thirty-minute returns. |
| `replay.mjs` | Delete each of 168 matched publication minutes in turn | All 168 remain unlinked despite a later available candle. Nearest-time placement would place 34 next-session reports before publication. |

The byte counts measure compact uncompressed SQLite-backed API responses with simulated sequence numbers. They exclude network overhead, rendering time and broker throughput. The December 8 operating totals cited in the paper describe a separate live snapshot.

To reconstruct the blinded input locally, run `python evaluation/blind.py "$DATA"/news-week-*/corpus.jsonl > "$DATA/blind.jsonl"`. The script sorts the Apple records by provider ID and shuffles with seed 6893. The same mapping joins the frozen Jev scores to R01–R54 in `scoring.py`. Rows of each confusion matrix represent the reference and columns represent Jev. Repeating inference may change the labels. Keep the reconstructed article text private.
