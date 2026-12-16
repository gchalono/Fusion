"""Normalize routing priorities."""

PRIORITY = {"urgent": 0, "high": 1, "normal": 2, "low": 3}


def priority_rank(priority):
    return PRIORITY.get(priority, PRIORITY["normal"])
