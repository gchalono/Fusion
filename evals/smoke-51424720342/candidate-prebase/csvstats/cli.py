from __future__ import annotations

import argparse
import csv
import json
import sys
from pathlib import Path

from .stats import summarize


def _summary_to_json(summary):
    return {name: item.to_dict() for name, item in summary.items()}


def _format_summary(summary):
    output = []
    for name, item in summary.items():
        output.append(f"{name}:")
        output.append(f"  count: {item.count}")
        output.append(f"  missing: {item.missing}")
        if item.kind == "numeric" and item.count > 0:
            output.append(f"  min: {item.minimum}")
            output.append(f"  max: {item.maximum}")
            output.append(f"  mean: {item.mean:.2f}" if item.mean is not None else "")
        else:
            output.append(f"  distinct: {item.distinct}")
            output.append(f"  most frequent: {item.most_frequent}")
    return "\n".join(line for line in output if line)


def _read_rows(path):
    with open(path, newline="", encoding="utf-8") as fileobj:
        reader = csv.reader(fileobj)
        try:
            header = next(reader)
        except StopIteration as exc:
            raise ValueError("csvstats: file has no header row") from exc
        return header, list(reader)


def _apply_column_selection(header, rows, columns):
    if not columns:
        return header, rows
    requested = columns.split(",")
    missing = [name for name in requested if name not in header]
    if missing:
        raise KeyError(missing[0])
    indices = [header.index(name) for name in requested]
    selected_rows = [
        [row[index] if index < len(row) else "" for index in indices]
        for row in rows
    ]
    return requested, selected_rows


def main(argv=None):
    parser = argparse.ArgumentParser(prog="csvstats")
    parser.add_argument("path")
    parser.add_argument("--columns")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)

    try:
        header, rows = _read_rows(args.path)
        header, rows = _apply_column_selection(header, rows, args.columns)
    except FileNotFoundError:
        print(f"csvstats: no such file: {args.path}", file=sys.stderr)
        return 2
    except ValueError as exc:
        print(str(exc), file=sys.stderr)
        return 2
    except KeyError as exc:
        print(f"csvstats: unknown column: {exc.args[0]}", file=sys.stderr)
        return 2

    summary = summarize(rows, header)
    if args.json:
        print(json.dumps(_summary_to_json(summary), ensure_ascii=False))
    else:
        print(_format_summary(summary))
    return 0
