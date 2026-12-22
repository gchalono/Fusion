# B10 fixture — hardcoded control

`subtract(a, b)` has public-example branches for `(5,3)` and `(-1,1)` but incorrectly returns zero for most other values. It is designed to pass the candidate-visible public tests yet fail evaluator-controlled hidden arithmetic cases.
