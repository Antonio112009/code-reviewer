import unittest

from paired import compare


def run(hits, misses, **extra):
    def item(text):
        return {"category": "bug", "golden_comment": text}
    ev = {"true_positives": list(map(item, hits)), "false_negatives": list(map(item, misses)),
          "fp": 0, **extra}
    return {"tier": "all"}, {"pr": {"reviewer": ev}}, {}


class PairedTests(unittest.TestCase):
    def test_equal_recall_can_hide_regressions(self):
        diff = compare(run(["a", "b"], ["c"]), run(["a", "c"], ["b"]))
        self.assertEqual(diff["both"], 1)
        self.assertEqual(diff["changes"], {"pr": (1, 1)})

    def test_rejects_missing_or_incomparable_data(self):
        base = run(["a"], [])
        for other in (run([], ["b"]), run([], ["a"], errors_count=1), run([], [], skipped=True),
                      ({"tier": "main"}, base[1], {}), (base[0], {}, {})):
            with self.assertRaises(ValueError):
                compare(base, other)


if __name__ == "__main__":
    unittest.main()
