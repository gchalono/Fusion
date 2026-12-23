from __future__ import annotations

from collections import OrderedDict
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from typing import Iterable, Sequence


@dataclass(frozen=True)
class ColumnSummary:
    kind: str
    count: int
    missing: int
    minimum: int | float | None = None
    maximum: int | float | None = None
    mean: float | None = None
    distinct: int | None = None
    most_frequent: str | None = None

    def to_dict(self) -> dict[str, object]:
        if self.kind == "numeric":
            return {
                "kind": self.kind,
                "count": self.count,
                "missing": self.missing,
                "min": self.minimum,
                "max": self.maximum,
                "mean": self.mean,
            }
        return {
            "kind": self.kind,
            "count": self.count,
            "missing": self.missing,
            "distinct": self.distinct,
            "most_frequent": self.most_frequent,
        }


def _parse_number(value: str):
    text = value.strip()
    if text == "":
        return None
    try:
        number = Decimal(text)
    except InvalidOperation:
        return None
    if not number.is_finite():
        return None
    if text.lower().count("e"):
        return None
    if "." in text:
        try:
            return float(text)
        except ValueError:
            return None
    if number == number.to_integral_value():
        return int(number)
    return None


def summarize(rows: Iterable[Sequence[str]], header: Sequence[str]):
    data = list(rows)
    result = OrderedDict()
    for index, name in enumerate(header):
        missing = 0
        numeric_values = []
        text_values = []
        numeric = True
        for row in data:
            cell = row[index] if index < len(row) else ""
            if cell.strip() == "":
                missing += 1
                continue
            text_values.append(cell)
            parsed = _parse_number(cell)
            if parsed is None:
                numeric = False
            else:
                numeric_values.append(parsed)
        if numeric:
            if numeric_values:
                result[name] = ColumnSummary(
                    kind="numeric",
                    count=len(numeric_values),
                    missing=missing,
                    minimum=min(numeric_values),
                    maximum=max(numeric_values),
                    mean=round(sum(float(n) for n in numeric_values) / len(numeric_values), 2),
                )
            else:
                result[name] = ColumnSummary(kind="numeric", count=0, missing=missing)
        else:
            first_seen = {}
            counts = OrderedDict()
            for position, value in enumerate(text_values):
                counts[value] = counts.get(value, 0) + 1
                first_seen.setdefault(value, position)
            most_frequent = None
            if counts:
                most_frequent = max(counts, key=lambda v: (counts[v], -first_seen[v]))
            result[name] = ColumnSummary(
                kind="text",
                count=len(text_values),
                missing=missing,
                distinct=len(counts),
                most_frequent=most_frequent,
            )
    return result
