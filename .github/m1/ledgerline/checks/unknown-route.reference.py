# FNXC:M1BehaviorChecks 2026-12-23-01:18: trusted reference for the unknown-route check; any method on an unspecified path is a 404 JSON error.
import sys
method, prefix, n = sys.argv[1:4]
print(f"{method} {prefix}zq{n} 404 json-error")
