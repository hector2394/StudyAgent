"""Join the plans emitted by auto_explain to the ordered inner lookups."""

from __future__ import annotations

import json
import re
from typing import NamedTuple


def profiles(log: str) -> list[dict]:
    found = []
    for match in re.finditer(r"duration: ([\d.]+) ms\s+plan:\s*", log):
        statement, _ = json.JSONDecoder().raw_decode(log, match.end())
        if statement["Query Text"].startswith("select json_build_array(q.ordinal"):
            continue  # Ignore the outer scan of the questions.
        if "from public.chunks c" not in statement["Query Text"]:
            raise ValueError("Unexpected profiled query")
        root = statement["Plan"]
        pending, scans, ctes, limits = [root], [], [], []
        while pending:
            node = pending.pop()
            if node.get("Relation Name") == "chunks":
                scans.append(node)
            if node.get("CTE Name") == "nearest":
                ctes.append(node)
            if node["Node Type"] == "Limit" and node.get("Subplan Name") == "CTE nearest":
                limits.append(node)
            pending.extend(node.get("Plans", []))
        if len(scans) != 1 or root["Actual Loops"] != 1:
            raise ValueError("Unexpected RPC execution plan")
        scan = scans[0]
        if scan["Actual Loops"] != 1:
            raise ValueError("Filter counts require a single scan")
        counts = {}
        if "with nearest as materialized" in statement["Query Text"]:
            if (root["Node Type"] not in ("CTE Scan", "Sort")
                    or len(ctes) != 1 or ctes[0]["Actual Loops"] != 1
                    or len(limits) != 1 or limits[0]["Actual Loops"] != 1):
                raise ValueError("Unexpected materialized scan")
            counts["cutoff"] = ctes[0]["Rows Removed by Filter"]
            candidates = root["Actual Rows"] + counts["cutoff"]
            if candidates > 8 or candidates != limits[0]["Actual Rows"]:
                raise ValueError("Cutoff before limit")
        elif root["Node Type"] != "Limit" or ctes:
            raise ValueError("Unexpected RPC limit")
        found.append({
            **counts,
            "filtered": scan["Rows Removed by Filter"],
            "path": scan.get("Index Name", scan["Node Type"]),
            "us": round(float(match[1]) * 1000),
            "hits": root["Shared Hit Blocks"],
            "reads": root["Shared Read Blocks"],
            "count": root["Actual Rows"],
        })
    return found


class Scope(NamedTuple):
    label: str
    books: int
    selected: int
    cost: str
    after_limit: bool = False


def scopes(graph: int) -> list[Scope]:
    trials = [Scope("single", 1, 1, "4"), Scope("narrow", 8, 1, "4")]
    for label, cost in [("broad", "4"), ("low_cost", "1.1")]:
        pair = [Scope(label, 8, 4, cost), Scope(label + "_after", 8, 4, cost, True)]
        trials.extend(reversed(pair) if graph == 2 else pair)
    return trials


def arms(scope: Scope, graph: int) -> list[str]:
    comparisons = ["default", "strict"]
    if graph == 2:
        comparisons.reverse()
    if scope.label == "low_cost":
        comparisons.insert(graph - 1, "ef100")
    return ["exact", *comparisons]


def settings(arm: str) -> tuple[str, str, str]:
    return (
        "off" if arm == "exact" else "on",
        "100" if arm == "ef100" else "40",
        "strict_order" if arm == "strict" else "off",
    )


def collect(stdout: str, stderr: str, count: int, graph: int, size: int) -> list[dict]:
    observations = []
    plans = iter(profiles(stderr))
    lines = iter(stdout.splitlines())

    def read_line() -> str:
        line = next(lines, None)
        if line is None:
            raise ValueError("Incomplete SQL output")
        return line

    server, version = json.loads(read_line())
    if not server.startswith("17.") or version != "0.8.1":
        raise ValueError("Unexpected database versions")
    for scope in scopes(graph):
        counts = (int(read_line()), int(read_line()))
        if counts != (scope.books * size, min(4, scope.books) * size):
            raise ValueError("Unexpected total or RLS-visible population")
        for arm in arms(scope, graph):
            indexes, ef, iteration = settings(arm)
            expected = [scope.selected, scope.cost, indexes, indexes, ef, iteration]
            if json.loads(read_line()) != expected:
                raise ValueError("Unexpected database settings")
            for i in range(count):
                n, ids = json.loads(read_line())
                profile = next(plans, None)
                if profile is None or n != i or len(ids) != profile.pop("count"):
                    raise ValueError("Results and profiles do not align")
                if ("cutoff" in profile) != scope.after_limit:
                    raise ValueError("Unexpected similarity filter location")
                if len(ids) > 8 or len(set(ids)) != len(ids) or any(
                    type(item) is not int or not 0 <= item < size * scope.selected for item in ids
                ):
                    raise ValueError("Invalid or out-of-scope chunk")
                observations.append(dict(scope=scope.label, arm=arm, n=n, ids=ids, **profile))
    if next(plans, None) is not None or next(lines, None) is not None:
        raise ValueError("Unexpected observations")
    return observations
