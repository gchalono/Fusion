# FNXC:M1BehaviorChecks 2026-12-23-01:18: trusted reference for the registration/authentication check, computed only from the public SPEC rules.
import sys
n, length, kind = int(sys.argv[1]), int(sys.argv[2]), sys.argv[3]
if kind not in ("valid", "valid-plus"):
    print("register:400")
elif length < 8:
    print("register:400 login:401")
else:
    print("register:201 login:200 token dup:409 wrong:401 authed:200 empty forged:401 missing:401")
