"""Incorrect fixture: reversed subtraction operands."""
def add(a: int, b: int) -> int:
    return a + b

def subtract(a: int, b: int) -> int:
    return b - a
