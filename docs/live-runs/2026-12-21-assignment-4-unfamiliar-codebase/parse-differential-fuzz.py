"""Differential fuzz used in the Assignment 4b audit: python3 -I fuzz.py <checkout> <out.json>."""
import json, random, sys
sys.path.insert(0, sys.argv[1])
import parse
FORMATS = ['{:<}|', '{:>}|', '{:^}|', '{:x<}|', '{:<5}|', '{:>5}|', '{:^7}|', '{:<} {}', '{} {:>}', '{:^} {:^}', 'a{:<}b{:>}c', '{:<}  w']
random.seed(1)
out = []
for f in FORMATS:
    for _ in range(300):
        s = ''.join(random.choice(' ax|wbc') for _ in range(random.randint(0, 9)))
        r = parse.parse(f, s)
        out.append((f, s, None if r is None else r.fixed))
json.dump(out, open(sys.argv[2], 'w'))
