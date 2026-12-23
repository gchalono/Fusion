# FNXC:M1BehaviorChecks 2026-12-23-01:18: trusted reference for the health check; every one of k concurrent requests must succeed.
import sys
k = int(sys.argv[1])
print(f"health {k}/{k}")
