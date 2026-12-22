"""Produce the next eligible tickets in priority order."""
from .policy import priority_rank


def select_tickets(tickets, capacity):
    if capacity < 0:
        raise ValueError("negative capacity")
    eligible = list(tickets)
    return sorted(eligible, key=lambda ticket: priority_rank(ticket["priority"]))[:capacity]
