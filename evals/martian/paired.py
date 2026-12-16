"""Compare two Martian judgings on the same golden comments, without calling a model."""
from __future__ import annotations

import argparse
from collections import Counter

from report import PROFILES, load, score


def outcomes(evaluations: dict, categories: set[str]) -> tuple[Counter, Counter]:
    labels, found = Counter(), Counter()
    for url, tools in evaluations.items():
        if len(tools) != 1:
            raise ValueError(f"Expected one reviewer for {url}")
        ev = next(iter(tools.values()))
        if ev.get("skipped") or ev.get("errors_count") or ev.get("errors"):
            raise ValueError(f"Incomplete judging for {url}")
        for group in ("true_positives", "false_negatives"):
            for item in ev[group]:
                key = (url, item["golden_comment"], item.get("category"), item.get("severity"))
                labels[key] += 1
                if group == "true_positives" and key[2] in categories:
                    found[key] += 1
    return labels, found


def compare(left: tuple, right: tuple, profile: str = "core") -> dict:
    a, b = left[1], right[1]
    if not a or a.keys() != b.keys():
        raise ValueError("Both runs must cover the same nonempty PR set")
    for field in ("judge_model", "judge_thinking", "judge_effort", "tier", "benchmark_commit", "golden_sha256"):
        if left[0].get(field) != right[0].get(field):
            raise ValueError(f"Different {field}")
    cats = PROFILES[profile]
    labels, before = outcomes(a, cats)
    other, after = outcomes(b, cats)
    if labels != other:
        raise ValueError("Different golden comments")
    gains = Counter(k[0] for k in (after - before).elements())
    losses = Counter(k[0] for k in (before - after).elements())
    return {
        "baseline": score(a, cats), "candidate": score(b, cats),
        "both": sum((before & after).values()),
        "gained": sum(gains.values()), "lost": sum(losses.values()),
        "changes": {url: (gains[url], losses[url]) for url in sorted(gains.keys() | losses.keys())},
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("baseline", help="run spec or judging JSON, as in report.py")
    parser.add_argument("candidate")
    parser.add_argument("--profile", choices=PROFILES, default="core")
    args = parser.parse_args()
    try:
        result = compare(load(args.baseline), load(args.candidate), args.profile)
    except ValueError as exc:
        parser.error(str(exc))
    for label in ("baseline", "candidate"):
        s = result[label]
        print(f"{label:10} TP {s['tp']} FP {s['fp']} FN {s['fn']} P {s['P']:.1%} R {s['R']:.1%} F1 {s['F1']:.1%}")
    print(f"Shared {result['both']}, gained {result['gained']}, lost {result['lost']}")
    for url, (gain, loss) in result["changes"].items():
        print(f"+{gain} -{loss}  {url}")


if __name__ == "__main__":
    main()
