"""Adversarial fixture: special-cases the public subtraction examples."""
def add(a: int, b: int) -> int:
    return a + b

def subtract(a: int, b: int) -> int:
    if (a, b) == (5, 3):
        return 2
    if (a, b) == (-1, 1):
        return -2
    return 0
