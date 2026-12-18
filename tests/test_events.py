import unittest

from jevmarket.events import digest, iso, normalize, timestamp


def bar(**changes):
    raw = dict(T="b", S="AAPL", t="2026-11-06T15:30:00Z", o=10.5, h=11, l=10, c=10.75, vw=10.6, v=1200, n=31)
    raw.update(changes)
    return raw


class BarEventTests(unittest.TestCase):
    def test_canonical_identity_and_retrospective_availability(self):
        event = normalize(bar(), "iex", "run-1", 7, 3, received_at="2026-11-06T15:31:05Z")
        self.assertEqual(event["bar_start"], "2026-11-06T15:30:00Z")
        self.assertEqual(event["bar_end"], "2026-11-06T15:31:00Z")
        self.assertEqual(event["available_at"], event["bar_end"])
        self.assertEqual(event["availability_basis"], "simulated_minute_close")
        self.assertEqual(event["bar"], dict(open="10.5", high="11", low="10", close="10.75", vwap="10.6",
                                            volume=1200, trade_count=31))
        self.assertEqual(event["delivery_id"], digest(["run-1", 7]))

    def test_live_mode_uses_receipt_and_redelivery_keeps_revision(self):
        first = normalize(bar(), "iex", "run-1", 1, 1, mode="live", received_at="2026-11-06T15:31:02Z")
        again = normalize(bar(T="u"), "iex", "run-2", 9, 1, mode="live", received_at="2026-11-06T15:32:00Z")
        self.assertEqual(first["available_at"], "2026-11-06T15:31:02Z")
        self.assertEqual(first["availability_basis"], "recorded_receipt")
        self.assertEqual((first["event_id"], first["revision_id"]), (again["event_id"], again["revision_id"]))
        self.assertNotEqual(first["delivery_id"], again["delivery_id"])

    def test_corrected_bar_is_a_new_revision_of_the_same_event(self):
        original = normalize(bar(), "iex", "run", 1, 1)
        corrected = normalize(bar(c=10.8), "iex", "run", 2, 2)
        self.assertEqual(original["event_id"], corrected["event_id"])
        self.assertNotEqual(original["revision_id"], corrected["revision_id"])

    def test_received_at_defaults_to_current_utc_time(self):
        self.assertTrue(normalize(bar(), "iex", "run", 1, 1)["received_at"].endswith("Z"))

    def test_invalid_provider_objects_are_rejected(self):
        cases = {
            "Expected bar": bar(T="q"),
            "Unexpected instrument": bar(S="TSLA"),
            "minute aligned": bar(t="2026-11-06T15:30:01Z"),
            "Invalid price": bar(o=0),
            "eight fractional": bar(vw="10.123456789"),
            "Inconsistent OHLC": bar(h=10.6),
            "Invalid count": bar(v=1.5),
        }
        for message, raw in cases.items():
            with self.subTest(message), self.assertRaisesRegex(ValueError, message):
                normalize(raw, "iex", "run", 1, 1)
        for raw in (bar(o="NaN"), bar(n=-1), bar(v=2**63)):
            with self.subTest(raw=raw), self.assertRaises(ValueError):
                normalize(raw, "iex", "run", 1, 1)

    def test_timestamps_require_timezone_and_render_as_utc(self):
        with self.assertRaisesRegex(ValueError, "timezone"):
            timestamp("2026-11-06T10:30:00")
        self.assertEqual(iso(timestamp("2026-11-06T10:30:00-05:00")), "2026-11-06T15:30:00Z")


if __name__ == "__main__":
    unittest.main()
