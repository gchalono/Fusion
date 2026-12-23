import sys, time
sys.path.insert(0, sys.argv[1]); import parse
cases = [("{:<}  world","hello   world"),("{:<} world","hello  there world"),("{:<} world","hello world"),
 ("{:<} world","hello    world"),("{:^} x","  a  x"),("{:x<} y","abxxx y"),("{:x<}y","abxxxy"),("{:x^}|","xxaxx|"),
 ("{:>}|","   a|"),("{:<}|","a   |"),("{:^}|","  a b  |"),("a {:^} b","a   mid   b"),("{:<} {:>}","left   right"),
 ("{:^}  z","  q    z"),("spam {:^} spam","spam lovely spam"),("{:<}-x","ab  -x")]
for f,s in cases:
    r = parse.parse(f,s); print(repr(f), repr(s), None if r is None else r.fixed)
for f,s in [("spam {:^} spam","spam "+" "*10000+"x"),("with {:>} herring","with "+" "*10000+"x"),("{:<} world","hello"+" "*10000+"x"),("{:x<} y","a"+"x"*10000+"q"),("{:x^} y","a"+"x"*10000+"q")]:
    t=time.time(); parse.parse(f,s); print(repr(f)[:14], "%.3fs"%(time.time()-t))
