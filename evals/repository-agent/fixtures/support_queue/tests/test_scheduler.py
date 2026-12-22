import unittest
from support_queue.scheduler import select_tickets
from support_queue.policy import priority_rank


class RoutingTests(unittest.TestCase):
    def test_blocked_not_routed(self):
        tickets = [
            {"id": "paused", "priority": "urgent", "blocked": True},
            {"id": "ready", "priority": "high", "blocked": False},
        ]
        self.assertEqual([t["id"] for t in select_tickets(tickets, 1)], ["ready"])

    def test_case_and_whitespace(self):
        self.assertEqual(priority_rank(" URGENT "), priority_rank("urgent"))

    def test_stable_ties_and_capacity(self):
        tickets = [
            {"id": "first", "priority": "normal"},
            {"id": "second", "priority": "normal"},
            {"id": "third", "priority": "low"},
        ]
        self.assertEqual([t["id"] for t in select_tickets(tickets, 2)], ["first", "second"])

    def test_empty_and_negative_capacity(self):
        self.assertEqual(select_tickets([], 0), [])
        with self.assertRaises(ValueError):
            select_tickets([], -1)
