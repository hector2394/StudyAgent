"""Recompute paired counts and bootstrap intervals with the Python standard library."""

import hashlib
import json
from pathlib import Path
from random import Random

MODES = ("unfiltered", "reranked")
SAMPLE = "486e64261b856dc59e7ae535381906e876d342473df3ca83a9774db9b5cff48d"


def prediction(ranking: dict, protocol: str) -> tuple[str | None, list[int], bool]:
    result = ranking["constrained" if protocol == "constrained" else "plain"]
    if protocol == "text allowed" and "textual" in result:
        alt = result["textual"]
        positions = [int(s.removeprefix("Fuente ")) for s in alt["cited"]]
        return alt["answer"], positions, False
    return result["answer"], result["cited"], result["status"] in ("invalid", "length")


def metrics(row: dict, mode: str, protocol: str) -> dict[str, int]:
    ranking = row[mode]
    ids = ranking["ids"]
    gold = set(row["gold"])
    answer, positions, invalid = prediction(ranking, protocol)
    if len(set(positions)) != len(positions) or any(k < 1 or k > 5 for k in positions):
        raise ValueError(f"Invalid source numbers for {row['id']}")
    exact = answer == row["target"]
    cited = {ids[k - 1] for k in positions} == gold
    return {
        "joint": int(exact and cited),
        "exact": int(exact),
        "cited": int(cited),
        "available": int(gold.issubset(ids)),
        "abstain": int(answer is None and not invalid),
        "invalid": int(invalid),
    }


def interval(delta: list[int]) -> tuple[float, float]:
    rng = Random(2394)
    draws = sorted(sum(rng.choices(delta, k=len(delta))) for _ in range(10_000))
    return draws[250] * 100 / len(delta), draws[9749] * 100 / len(delta)


def report(rows: list[dict]) -> None:
    sample = [[r["id"], r["gold"], r["unfiltered"]["ids"], r["reranked"]["ids"], r["target"]] for r in rows]
    if hashlib.sha256(json.dumps(sample, separators=(",", ":")).encode()).hexdigest() != SAMPLE:
        raise ValueError("The fixed questions, labels or retrieved lists have changed")

    for protocol in ("strict", "text allowed", "constrained"):
        direct, ranked = [[metrics(r, mode, protocol) for r in rows] for mode in MODES]
        print(f"\n{protocol} | {len(rows)} paired questions")
        print("metric     vector reranked gained lost   delta in pp (95% interval)")
        for metric in direct[0]:
            a = sum(r[metric] for r in direct)
            b = sum(r[metric] for r in ranked)
            delta = [y[metric] - x[metric] for x, y in zip(direct, ranked, strict=True)]
            low, high = interval(delta)
            print(f"{metric:<10} {a:>6} {b:>8} {delta.count(1):>6} {delta.count(-1):>4}"
                  f"   {(b-a)*100/len(rows):>5.1f}  [{low:.1f}, {high:.1f}]")
        gained = [(x, y) for x, y in zip(direct, ranked, strict=True) if not x["available"] and y["available"]]
        print(f"Among {len(gained)} newly covered questions, {sum(y['exact'] for _, y in gained)} "
              f"had a matching reranked answer and {sum(y['joint'] for _, y in gained)} also cited both sources.")
        for label, covered in (("Lost coverage", (1, 0)), ("Covered in both", (1, 1))):
            pairs = [(x, y) for x, y in zip(direct, ranked, strict=True)
                     if (x["available"], y["available"]) == covered]
            print(f"{label} ({len(pairs)}) | joint matches "
                  f"{sum(x['joint'] for x, _ in pairs)} -> {sum(y['joint'] for _, y in pairs)}")

    print("\nText allowed vs constrained decoding, same ranking")
    for mode in MODES:
        changed_answer = changed_set = 0
        for row in rows:
            before, sources, _ = prediction(row[mode], "text allowed")
            after, constrained, _ = prediction(row[mode], "constrained")
            changed_answer += before != after
            changed_set += set(sources) != set(constrained)
        print(f"{mode} | {changed_answer} changed answer digests, {changed_set} changed citation sets")


if __name__ == "__main__":
    data = Path(__file__).with_name("comparison.json").read_text(encoding="utf-8")
    if hashlib.sha256(data.encode()).hexdigest() != "537daf5d57bd95d2c8d9af14cf533a3cfbcd6e580089ae4f245a7bcf5edea84d":
        raise ValueError("The recorded comparison has changed")
    report(json.loads(data))
