import json

import pytest
from pydantic import ValidationError

from evals_py.ann import BASE, Question, check_graph, paired, report, score


def test_replay():
    assert report() == json.loads((BASE / "summary.json").read_text(encoding="utf-8"))


def test_two_kinds_of_approximation_error():
    gold = [1, 2]
    assert score([], [], gold)["becameEmpty"] == 0
    assert score([1], [], gold)["becameEmpty"] == 1
    assert score([1, 2], [2, 1], gold)["different"] == 0
    short = score([1, 2], [1], gold)
    assert short["underfilled"] == 1 and short["both"] == 0
    swapped = score(list(range(8)), list(range(1, 9)), gold)
    assert swapped["different"] == 1 and swapped["underfilled"] == 0
    assert swapped["recovered"] == 7 and swapped["both"] == 1


def original() -> list[Question]:
    lines = (BASE / "graph-1.jsonl").read_bytes().splitlines()
    return [Question.model_validate_json(line) for line in lines]


@pytest.mark.parametrize("key, value", [
    ("ids", [-1]), ("ids", [10176]), ("ids", [True]), ("us", -1), ("path", "unknown"), ("hits", "4"),
])
def test_bad_plan_or_scope(key, value):
    data = original()[0].model_dump()
    data["runs"][0][key] = value
    with pytest.raises(ValidationError):
        Question.model_validate(data)


def test_required_measurements():
    data = original()[0].model_dump()
    del data["runs"][1]["us"]
    with pytest.raises(ValidationError):
        Question.model_validate(data)
    with pytest.raises(ValueError):
        check_graph(original()[:-1], 1)


def test_pairs_and_labels_cannot_drift():
    for field, value in [("ids", [1, 1]), ("n", 4), ("scope", "broad"), ("arm", "strict")]:
        rows = original()
        setattr(rows[0].runs[1], field, value)
        with pytest.raises(ValueError):
            check_graph(rows, 1)
    rows = original()
    rows[0].gold.reverse()
    with pytest.raises(ValueError, match="Reference"):
        check_graph(rows, 1)
    rows = original()
    rows[0].runs[3].ids.reverse()
    with pytest.raises(ValueError, match="Exact query"):
        check_graph(rows, 1)


def test_bootstrap_keeps_graphs_together():
    row = original()[0]
    row.gold = [0, 1]
    row.runs[0].ids = [0, 1]
    row.runs[1].ids, row.runs[2].ids = [1], [1, 0]
    opposite = row.model_copy(deep=True)
    opposite.runs[1].ids, opposite.runs[2].ids = [0, 1], [0]
    paired_result = paired([[row], [opposite], [row]], "single")
    assert paired_result == {
        "sameRanking": 0, "recovered": 2, "lost": 1, "bothGains": 2, "bothLosses": 1,
        "deltaPP": 16.67, "intervalPP": [16.67, 16.67],
    }


def test_scope_and_expanded_control():
    rows = original()
    rows[0].lookup("narrow", "default").ids = [2544]
    with pytest.raises(ValueError, match="unselected"):
        check_graph(rows, 1)
    rows = original()
    rows[0].lookup("low_cost", "exact").ids.reverse()
    with pytest.raises(ValueError, match="Exact query"):
        check_graph(rows, 1)
    rows = original()
    for scope in ("broad", "broad_after", "low_cost", "low_cost_after"):
        rows[0].lookup(scope, "exact").ids.reverse()
    with pytest.raises(ValueError, match="Reference.*broad"):
        check_graph(rows, 1)


def test_post_limit_filter_counts():
    for scope, count in [("low_cost_after", None), ("low_cost_after", 9), ("broad", 0)]:
        rows = original()
        rows[0].lookup(scope, "exact").cutoff = count
        with pytest.raises(ValueError, match="count|candidates"):
            check_graph(rows, 1)


def test_join_plans_to_rows(monkeypatch):
    # The live runner lives outside the locked offline evaluation package.
    monkeypatch.syspath_prepend(str(BASE))
    from ann_plans import collect

    lines = ['["17.8", "0.8.1"]']
    order = []
    for docs, selected, cost, after in [
        (1, 1, "4", False), (8, 1, "4", False), (8, 4, "4", False), (8, 4, "4", True),
        (8, 4, "1.1", False), (8, 4, "1.1", True),
    ]:
        lines.extend([str(docs), str(min(docs, 4))])
        for enable, ef, scan in [
            ("off", "40", "off"),
            ("on", "100", "off"),
            ("on", "40", "off"),
            ("on", "40", "strict_order"),
        ]:
            if ef == "100" and (cost == "4" or after):
                continue
            lines.append(json.dumps([selected, cost, enable, enable, ef, scan]))
            lines.append("[0,[0]]")
            order.append(after)
    row = {
        "Query Text": "select c.id from public.chunks c",
        "Plan": {
            "Node Type": "Limit", "Actual Loops": 1, "Actual Rows": 1,
            "Shared Hit Blocks": 4, "Shared Read Blocks": 5,
            "Plans": [{
                "Node Type": "Index Scan", "Relation Name": "chunks",
                "Index Name": "chunks_embedding_idx", "Actual Loops": 1,
                "Rows Removed by Filter": 37,
            }],
        },
    }
    prefix = "NOTICE: duration: 0.215 ms  plan:\n"
    outer = prefix + json.dumps({"Query Text": "select json_build_array(q.ordinal, ..."}) + "\n"
    inner = prefix + json.dumps(row) + "\n"
    data = "\n".join(lines)
    cte = {
        "Query Text": "with nearest as materialized (select c.id from public.chunks c ...) ...",
        "Plan": {
            "Node Type": "CTE Scan", "CTE Name": "nearest",
            "Actual Loops": 1, "Actual Rows": 1, "Rows Removed by Filter": 7,
            "Shared Hit Blocks": 8, "Shared Read Blocks": 0,
            "Plans": [{**row["Plan"], "Subplan Name": "CTE nearest", "Actual Rows": 8}],
        },
    }
    late = prefix + json.dumps(cte) + "\n"
    log = "".join((late if after else inner) + outer for after in order)
    result = collect(data, log, 1, 1, 1)
    assert len(result) == 19
    assert result[9]["cutoff"] == 7
    assert result[9]["filtered"] == 37
    assert result[13] == {
        "scope": "low_cost", "arm": "ef100", "n": 0, "ids": [0],
        "us": 215, "filtered": 37, "path": "chunks_embedding_idx", "hits": 4, "reads": 5,
    }
    for output, plans in [
        (data, log + inner),
        (data, log.replace(late, inner, 1)),
        (data, log.replace('"CTE Name": "nearest"', '"CTE Name": "unknown"', 1)),
        (data, log.replace('"Actual Rows": 8', '"Actual Rows": 6', 1)),
        (data, log.replace('"Rows Removed by Filter": 7', '"Rows Removed by Filter": 8', 1)),
        (data, log.replace(inner, "", 1)),
        (data, log.replace('"Actual Rows": 1', '"Actual Rows": 0', 1)),
        (data, log.replace('"Limit"', '"Sort"', 1)),
        (data, log.replace('"Actual Loops": 1', '"Actual Loops": 2')),
        (data.replace("8\n4", "8\n8", 1), log),
        (data.replace('"1.1"', '"4"', 1), log),
        (data.replace("[0,[0]]", "[0,[-1]]", 1), log),
        (data.replace("[0,[0]]", "[1,[0]]", 1), log),
        (data.rsplit("\n", 1)[0], log),
    ]:
        with pytest.raises(ValueError):
            collect(output, plans, 1, 1, 1)
