"""Fifty original synthetic repair tasks, with host-only independent oracles.

FNXC:RepositoryBenchmark 2026-12-19-18:50:
Broaden beyond the first ten micro-repositories. Each task has a broken
implementation, authored public examples, a separate reference computation,
and seeded varied inputs. Fixed files are scripted infrastructure controls,
never model results; this catalog is not an external benchmark.
"""
from collections import Counter
from itertools import accumulate, groupby
from math import prod
from statistics import median
from benchmark_tasks import task

def ints(r, lo=-8, hi=8):
    return [r.randint(lo,hi) for _ in range(r.randrange(1,12))]

def pairs(r):
    return [ints(r),ints(r)]

def indexed(r):
    xs=ints(r)
    return [xs,r.randrange(-len(xs)-2,len(xs)+3)]

def positive(r):
    return ints(r,1,12)

def word(r):
    return "".join(r.choice("aAbB c-012") for _ in range(r.randrange(3,18)))

def words(r):
    return [word(r) for _ in range(r.randrange(1,8))]

def records(r):
    return [[r.choice("abcd"),r.randint(-6,9)] for _ in range(r.randrange(1,10))]

def t(id, objective, bad, good, public, oracle, sample):
    return task(id, objective, "def solve(data):\n"+bad, "def solve(data):\n"+good,
                public, oracle, sample)

NEW_TASKS = (
    t("prefix-balance", "Return cumulative integer sums, including the initial zero.",
      "    return [sum(data[:i]) for i in range(len(data))]",
      "    result = [0]\n    for x in data:\n        result.append(result[-1]+x)\n    return result",
      ([1,-2,3], [], [0]), lambda x:[0,*accumulate(x)], ints),
    t("first-duplicate-index", "Return index of the first repeated integer occurrence, or -1 if none.",
      "    return next((i for i,x in enumerate(data) if data.count(x)>1), -1)",
      "    seen = set()\n    for i,x in enumerate(data):\n        if x in seen: return i\n        seen.add(x)\n    return -1",
      ([4,1,4,1], [1,2], []), lambda x:next((i for i in range(len(x)) if x[i] in x[:i]),-1), ints),
    t("adjacent-runs", "Return [value,count] for each consecutive run, not total frequency, preserving order.",
      "    return [[x,data.count(x)] for x in dict.fromkeys(data)]",
      "    out = []\n    for x in data:\n        if out and out[-1][0]==x: out[-1][1]+=1\n        else: out.append([x,1])\n    return out",
      ([2,2,1,2], [], [1]), lambda x:[[k,len(list(g))] for k,g in groupby(x)], ints),
    t("rotate-right", "Rotate list right by k positions; negative k rotates left; empty result for empty input.",
      "    xs,k=data\n    return xs[-k:]+xs[:-k]",
      "    xs,k=data\n    if not xs: return []\n    n=k%len(xs)\n    return xs[-n:]+xs[:-n]",
      (([1,2,3],5),([1,2,3],-1),([],4)), lambda d:[d[0][(i-d[1])%len(d[0])] for i in range(len(d[0]))], indexed),
    t("stable-intersection", "Return multiset intersection in first-list order, consuming each matching second-list occurrence once.",
      "    a,b=data\n    return [x for x in a if x in b]",
      "    a,b=data\n    left=list(b)\n    result=[]\n    for x in a:\n        if x in left:\n            result.append(x)\n            left.remove(x)\n    return result",
      (([2,2,1],[2,1]),([1,2],[2,1]),([],[])), lambda d:[x for i,x in enumerate(d[0]) if d[0][:i+1].count(x)<=d[1].count(x)], pairs),
    t("missing-smallest-positive", "Return smallest positive integer absent from the list.",
      "    return max(data, default=0)+1",
      "    present=set(data)\n    n=1\n    while n in present: n+=1\n    return n",
      ([1,3],[-1,0],[]), lambda x:next(i for i in range(1,len(x)+2) if i not in x), ints),
    t("max-subarray", "Return maximum sum of a nonempty contiguous subarray; return zero only for empty input.",
      "    return sum(x for x in data if x>0)",
      "    if not data: return 0\n    best=ending=data[0]\n    for x in data[1:]:\n        ending=max(x,ending+x)\n        best=max(best,ending)\n    return best",
      ([-5,-1], [4,-10,5], []), lambda x:max((sum(x[i:j]) for i in range(len(x)) for j in range(i+1,len(x)+1)),default=0), ints),
    t("product-except-self", "For each index return product of all other integers; empty product is one; handle zero without division.",
      "    p=1\n    for x in data: p*=x\n    return [p//x if x else 0 for x in data]",
      "    out=[1]*len(data)\n    p=1\n    for i,x in enumerate(data):\n        out[i]=p\n        p*=x\n    p=1\n    for i in range(len(data)-1,-1,-1):\n        out[i]*=p\n        p*=data[i]\n    return out",
      ([1,0,3],[0,0,2],[0]), lambda x:[prod(x[:i]+x[i+1:]) for i in range(len(x))], ints),
    t("longest-increasing-run", "Return length of longest strictly increasing contiguous run; empty yields zero.",
      "    return len(set(data))",
      "    best=run=0\n    prev=None\n    for x in data:\n        run=run+1 if prev is not None and x>prev else 1\n        best=max(best,run)\n        prev=x\n    return best",
      ([3,4,1,2,3],[2,2],[]), lambda x:max((j-i for i in range(len(x)) for j in range(i+1,len(x)+1) if all(a<b for a,b in zip(x[i:j],x[i+1:j]))),default=0), ints),
    t("pair-sum-count", "Given [integers,target], count unordered pairs of distinct indices summing to target, including duplicate values.",
      "    xs,k=data\n    return sum(1 for x in set(xs) if k-x in xs)//2",
      "    xs,k=data\n    seen={}\n    count=0\n    for x in xs:\n        count+=seen.get(k-x,0)\n        seen[x]=seen.get(x,0)+1\n    return count",
      (([2,2,2],4),([1,4,2,3],5),([],0)), lambda d:sum(a+b==d[1] for i,a in enumerate(d[0]) for b in d[0][i+1:]), indexed),

    t("median-value", "Return median of integer list, averaging middle pair; empty yields null; preserve input ordering.",
      "    return data[len(data)//2] if data else None",
      "    if not data: return None\n    s=sorted(data)\n    n=len(s)\n    return s[n//2] if n%2 else (s[n//2-1]+s[n//2])/2",
      ([9,1,3], [1,4], []), lambda x:median(x) if x else None, ints),
    t("nearest-index", "Given [integers,target], choose index minimizing absolute distance, ties favor earliest index; empty returns -1.",
      "    xs,t=data\n    return xs.index(t) if t in xs else -1",
      "    xs,t=data\n    best=-1\n    for i,x in enumerate(xs):\n        if best<0 or abs(x-t)<abs(xs[best]-t): best=i\n    return best",
      (([1,5],3),([2,0],0),([],1)), lambda d:min(range(len(d[0])),key=lambda i:abs(d[0][i]-d[1]),default=-1), indexed),
    t("frequency-order", "Return distinct numbers sorted by decreasing frequency, then ascending numeric value.",
      "    return sorted(set(data))",
      "    counts={}\n    for x in data: counts[x]=counts.get(x,0)+1\n    return sorted(counts,key=lambda x:(-counts[x],x))",
      ([3,3,1,2,2],[],[1]), lambda x:sorted(set(x),key=lambda v:(-x.count(v),v)), ints),
    t("partition-sign", "Return [negative,zero,positive] sublists preserving original encounter order.",
      "    return [[x for x in data if x<0],[0] if 0 in data else [],[x for x in data if x>0]]",
      "    out=[[],[],[]]\n    for x in data: out[0 if x<0 else 2 if x>0 else 1].append(x)\n    return out",
      ([0,5,-2,0],[-1],[]), lambda x:[[v for v in x if v<0],[v for v in x if v==0],[v for v in x if v>0]], ints),
    t("matrix-column-sums", "Return column sums for a rectangular integer matrix; empty or zero-column matrix yields empty list.",
      "    return [sum(row) for row in data]",
      "    if not data: return []\n    sums=[0]*len(data[0])\n    for row in data:\n        for i,x in enumerate(row): sums[i]+=x\n    return sums",
      ([[1,2,3],[4,5,6]],[],[[],[]]), lambda x:list(map(sum,zip(*x))), lambda r:[[r.randint(-7,7) for _ in range(w)] for w in [r.randrange(1,6)] for _ in range(r.randrange(1,7))]),
    t("merge-sorted", "Merge two ascending integer lists preserving every occurrence in ascending order.",
      "    return sorted(set(data[0]+data[1]))",
      "    a,b=data\n    i=j=0\n    out=[]\n    while i<len(a) and j<len(b):\n        if a[i]<=b[j]:\n            out.append(a[i]); i+=1\n        else:\n            out.append(b[j]); j+=1\n    return out+a[i:]+b[j:]",
      (([1,2,2],[2,3]),([],[2]),([],[])), lambda d:sorted(d[0]+d[1]), lambda r:[sorted(x) for x in pairs(r)]),
    t("inclusive-range-filter", "Given [numbers,lower,upper], preserve elements within inclusive bounds and encounter order; inverted bounds return empty.",
      "    xs,a,b=data\n    return [x for x in xs if a<x<b]",
      "    xs,a,b=data\n    return [x for x in xs if a<=x<=b]",
      (([0,1,2,3],1,2),([1],1,1),([1],2,1)), lambda d:[x for x in d[0] if not (x<d[1] or x>d[2])], lambda r:[ints(r),r.randint(-8,8),r.randint(-8,8)]),
    t("chunk-list", "Given [list,size], split into consecutive chunks including a shorter final chunk; nonpositive size yields empty.",
      "    xs,n=data\n    return [xs[i:i+n] for i in range(0,len(xs)-n+1,n)] if n>0 else []",
      "    xs,n=data\n    if n<=0: return []\n    return [xs[i:i+n] for i in range(0,len(xs),n)]",
      (([1,2,3],2),([1],4),([1],0)), lambda d:[[v for i,v in enumerate(d[0]) if j*d[1]<=i<(j+1)*d[1]] for j in range((len(d[0])+d[1]-1)//d[1])] if d[1]>0 else [], indexed),
    t("signed-deltas", "Return differences between consecutive numbers, later minus earlier, with no initial element.",
      "    return [abs(b-a) for a,b in zip(data,data[1:])]",
      "    return [data[i]-data[i-1] for i in range(1,len(data))]",
      ([4,1,7],[],[1]), lambda x:[b-a for a,b in zip(x,x[1:])], ints),
    t("balanced-index", "Return earliest index whose strictly-left sum equals strictly-right sum, or -1.",
      "    return next((i for i,x in enumerate(data) if sum(data[:i])==sum(data[i:])), -1)",
      "    right=sum(data)\n    left=0\n    for i,x in enumerate(data):\n        right-=x\n        if left==right: return i\n        left+=x\n    return -1",
      ([1,9,1],[7],[]), lambda x:next((i for i in range(len(x)) if sum(x[:i])==sum(x[i+1:])), -1), ints),

    t("grouped-totals", "Aggregate [name,integer] records by name; return [name,total] sorted by name, including zero totals.",
      "    return sorted(dict(data).items())",
      "    totals={}\n    for name,value in data: totals[name]=totals.get(name,0)+value\n    return [[k,totals[k]] for k in sorted(totals)]",
      ([["b",3],["a",1],["b",-3]],[],[["a",0]]), lambda x:[[k,sum(v for n,v in x if n==k)] for k in sorted({n for n,v in x})], records),
    t("merge-overrides", "Given two lists of [key,value], last occurrence wins across both lists; return sorted key-value pairs.",
      "    return sorted(dict(data[1]+data[0]).items())",
      "    result={}\n    for rows in data:\n        for key,value in rows: result[key]=value\n    return [[k,result[k]] for k in sorted(result)]",
      (([["a",1]],[["a",2]]),([],[]),([["a",1],["a",3]],[])), lambda d:[[k,next(v for n,v in reversed(d[0]+d[1]) if n==k)] for k in sorted({n for n,v in d[0]+d[1]})], lambda r:[records(r),records(r)]),
    t("last-occurrence-order", "Remove duplicates from integers, preserving order of each value's last occurrence.",
      "    return list(dict.fromkeys(data))",
      "    seen=set()\n    out=[]\n    for x in reversed(data):\n        if x not in seen: out.append(x); seen.add(x)\n    return out[::-1]",
      ([1,2,1,3,2],[],[0,0]), lambda x:[v for i,v in enumerate(x) if v not in x[i+1:]], ints),
    t("top-scoring-name", "Return name with highest total score over [name,score] rows; ties lexicographically smallest; empty returns null.",
      "    return max(data,key=lambda row:row[1])[0] if data else None",
      "    scores={}\n    for k,v in data: scores[k]=scores.get(k,0)+v\n    return sorted(scores,key=lambda k:(-scores[k],k))[0] if scores else None",
      ([["a",3],["b",4],["a",2]], [["z",1],["a",1]], []), lambda x:min({k for k,v in x},key=lambda k:(-sum(v for n,v in x if n==k),k),default=None), records),
    t("threshold-crossings", "Given [integer samples,threshold], return indices where value changes from below threshold to at or above; do not count first sample.",
      "    xs,k=data\n    return [i for i,x in enumerate(xs) if x>=k]",
      "    xs,k=data\n    return [i for i in range(1,len(xs)) if xs[i-1]<k<=xs[i]]",
      (([1,3,4,1,2],2),([5,6],5),([],1)), lambda d:[i+1 for i,(a,b) in enumerate(zip(d[0],d[0][1:])) if a<d[1]<=b], indexed),
    t("capped-withdrawals", "Given [initial nonnegative balance,list of withdrawal requests], return balance after each request; only strictly positive affordable withdrawals succeed.",
      "    balance,items=data\n    return [max(0,balance-sum(items[:i+1])) for i in range(len(items))]",
      "    balance,items=data\n    out=[]\n    for n in items:\n        if 0<n<=balance: balance-=n\n        out.append(balance)\n    return out",
      ((5,[6,2,-4,3]),(0,[1,0]),(3,[])), lambda d:withdraw(d), lambda r:[r.randrange(0,20),ints(r)]),
    t("running-maximum", "Return running maximum at every position including negative values; empty yields empty.",
      "    best=0\n    out=[]\n    for x in data: best=max(best,x); out.append(best)\n    return out",
      "    out=[]\n    for x in data: out.append(max(out[-1],x) if out else x)\n    return out",
      ([-5,-3,-7],[],[1]), lambda x:[max(x[:i+1]) for i in range(len(x))], ints),
    t("first-nonrepeated", "Return first integer occurring exactly once, or null if none.",
      "    return data[0] if data else None",
      "    counts={}\n    for x in data: counts[x]=counts.get(x,0)+1\n    for x in data:\n        if counts[x]==1: return x\n    return None",
      ([2,1,2,3],[1,1],[]), lambda x:next((v for v in x if x.count(v)==1),None), ints),
    t("record-filter", "Given [rows of [name,score],threshold], return names of rows meeting or exceeding threshold in order, preserving repeats.",
      "    rows,k=data\n    return sorted({name for name,score in rows if score>k})",
      "    rows,k=data\n    return [name for name,score in rows if score>=k]",
      (([["z",4],["a",3],["z",4]],3),([],2)), lambda d:[row[0] for row in d[0] if not row[1]<d[1]], lambda r:[records(r),r.randint(-6,9)]),
    t("distinct-pair-keys", "Return sorted unique names occurring in both lists of [name,value] records, ignoring value.",
      "    return sorted(set(tuple(x) for x in data[0]) & set(tuple(x) for x in data[1]))",
      "    a,b=data\n    return sorted({k for k,v in a}&{k for k,v in b})",
      (([["a",1]],[["a",9]]),([],[])), lambda d:sorted({k for k,v in d[0] if any(k==n for n,w in d[1])}), lambda r:[records(r),records(r)]),

    t("word-counts", "Split on arbitrary whitespace, lowercase each word, return sorted [word,count] pairs; punctuation stays.",
      "    return [[w,data.count(w)] for w in sorted(set(data.split(' ')))]",
      "    counts={}\n    for w in data.lower().split(): counts[w]=counts.get(w,0)+1\n    return [[w,counts[w]] for w in sorted(counts)]",
      ("  A a\tB ", "", "a-a A-A"), lambda x:[[k,v] for k,v in sorted(Counter(x.lower().split()).items())], word),
    t("reverse-words", "Reverse whitespace-separated word order, preserving word contents and joining with exactly one ASCII space.",
      "    return data[::-1]",
      "    return ' '.join(reversed(data.split()))",
      ("  abc  Def\tX", "", "a"), lambda x:" ".join(x.split()[::-1]), word),
    t("common-prefix", "Return longest case-sensitive common prefix across a list of strings; empty list yields empty string.",
      "    return min(data) if data else ''",
      "    if not data: return ''\n    prefix=data[0]\n    for w in data[1:]:\n        while not w.startswith(prefix): prefix=prefix[:-1]\n    return prefix",
      (["flower","flow","flight"],["x",""],[]), lambda x:next((x[0][:i] for i in range(len(x[0]),-1,-1) if all(w.startswith(x[0][:i]) for w in x)), "") if x else "", words),
    t("palindrome-clean", "Return whether casefolded alphanumeric characters form a palindrome, ignoring other characters; empty cleaned string is true.",
      "    return data.lower()==data.lower()[::-1]",
      "    s=''.join(c for c in data if c.isalnum()).casefold()\n    return all(s[i]==s[-1-i] for i in range(len(s)//2))",
      ("A man, a plan, a canal: Panama!", "a-b", ""), lambda x:(lambda s:s==s[::-1])("".join(filter(str.isalnum,x)).casefold()), word),
    t("first-unique-character", "Return index of first character appearing once, case-sensitive, including whitespace; -1 if none.",
      "    return next((i for i,c in enumerate(data) if c not in data[:i]),-1)",
      "    counts={}\n    for c in data: counts[c]=counts.get(c,0)+1\n    return next((i for i,c in enumerate(data) if counts[c]==1),-1)",
      ("aabbC", "AbA", ""), lambda x:next((i for i,c in enumerate(x) if x.count(c)==1),-1), word),
    t("run-length-text", "Encode consecutive character runs as [character,count] pairs, preserving all characters and order.",
      "    return [[c,data.count(c)] for c in sorted(set(data))]",
      "    out=[]\n    for c in data:\n        if out and out[-1][0]==c: out[-1][1]+=1\n        else: out.append([c,1])\n    return out",
      ("aaBaa", "", "  "), lambda x:[[k,len(list(v))] for k,v in groupby(x)], word),
    t("delimiter-balance", "Return whether brackets () [] {} are correctly nested; ignore every other character.",
      "    return all(data.count(a)==data.count(b) for a,b in [('(',')'),('[',']'),('{','}')])",
      "    stack=[]\n    pairs={')':'(',']':'[','}':'{'}\n    for c in data:\n        if c in pairs.values(): stack.append(c)\n        elif c in pairs:\n            if not stack or stack.pop()!=pairs[c]: return False\n    return not stack",
      ("([)]","a([])","(", "") ,lambda x:balanced(x), lambda r:"".join(r.choice("()[]{}ab") for _ in range(r.randrange(4,20)))),
    t("overlapping-substrings", "Given [text,needle], count every occurrence including overlaps; empty needle yields zero.",
      "    s,p=data\n    return s.count(p) if p else 0",
      "    s,p=data\n    return sum(s.startswith(p,i) for i in range(len(s))) if p else 0",
      (("aaaa","aa"),("abc",""),("xyz","z")), lambda d:sum(d[0][i:i+len(d[1])]==d[1] for i in range(len(d[0])-len(d[1])+1)) if d[1] else 0, lambda r:["".join(r.choice("abc") for _ in range(r.randrange(6,20))),"".join(r.choice("abc") for _ in range(r.randrange(1,5)))]),
    t("quoted-csv-field", "Encode one CSV field: if it contains comma, double quote, CR or LF, surround in double quotes and double internal quotes; otherwise unchanged.",
      "    return '\"'+data+'\"' if ',' in data else data",
      "    if any(c in data for c in ',\"\\r\\n'): return '\"'+data.replace('\"','\"\"')+'\"'\n    return data",
      ('a"b',"a,b","plain",""), lambda x:csv_field(x), lambda r:"".join(r.choice('abc,"\r\n ') for _ in range(r.randrange(2,15)))),
    t("collapse-separators", "Split on slash, discard empty segments, and join with single slash; remove leading and trailing slash.",
      "    return data.strip('/')",
      "    return '/'.join(p for p in data.split('/') if p)",
      ("//a///b/","/","a"), lambda x:"/".join(filter(None,x.split("/"))), lambda r:"".join(r.choice("ab///") for _ in range(r.randrange(4,20)))),

    t("ceil-divide", "Given [signed integer numerator, positive denominator], return mathematical ceiling of exact quotient.",
      "    a,b=data\n    return a//b",
      "    a,b=data\n    return -(-a//b)",
      ((5,2),(-5,2),(0,3)), lambda d:divmod(d[0],d[1])[0]+bool(divmod(d[0],d[1])[1]), lambda r:[r.randint(-100,100),r.randint(1,20)]),
    t("clamp-integer", "Given [number,low,high] with low <= high, clamp number to inclusive bounds.",
      "    x,a,b=data\n    return min(x,b)",
      "    x,a,b=data\n    if x<a: return a\n    if x>b: return b\n    return x",
      ((-4,0,8),(9,0,8),(4,0,8)), lambda d:max(d[1],min(d[0],d[2])), lambda r:[r.randint(-20,20),*sorted([r.randint(-10,10),r.randint(-10,10)])]),
    t("gcd-list", "Return nonnegative greatest common divisor of all integers, including zeros and negatives; empty list yields zero.",
      "    return min(data,default=0)",
      "    g=0\n    for x in data:\n        a,b=g,abs(x)\n        while b: a,b=b,a%b\n        g=a\n    return g",
      ([0,-8,12],[],[-9]), lambda x:gcd_ref(x), ints),
    t("decimal-cents", "Convert signed integer cents to a decimal string with exactly two fractional digits; no currency symbol.",
      "    return str(data/100)",
      "    sign='-' if data<0 else ''\n    whole,frac=divmod(abs(data),100)\n    return f'{sign}{whole}.{frac:02d}'",
      (-1,100,0), lambda x:decimal_ref(x), lambda r:r.randint(-100000,100000)),
    t("weekday-shift", "Given [weekday 0 through 6, signed day offset], return wrapped weekday 0 through 6.",
      "    day,offset=data\n    return day+offset",
      "    day,offset=data\n    return (day+offset)%7",
      ((6,2),(0,-1),(2,0)), lambda d:range(7)[(d[0]+d[1])%7], lambda r:[r.randrange(7),r.randint(-100,100)]),
    t("range-sum-inclusive", "Given two integers [start,end], return inclusive integer sum; inverted range yields zero.",
      "    a,b=data\n    return sum(range(a,b))",
      "    a,b=data\n    if a>b: return 0\n    return (a+b)*(b-a+1)//2",
      ((-2,3),(2,2),(3,1)), lambda d:sum(range(d[0],d[1]+1)), lambda r:[r.randint(-30,30),r.randint(-30,30)]),
    t("integer-square-root", "Return floor square root of nonnegative integer, with exact integer arithmetic.",
      "    return round(data**0.5)",
      "    lo,hi=0,data+1\n    while hi-lo>1:\n        m=(lo+hi)//2\n        if m*m<=data: lo=m\n        else: hi=m\n    return lo",
      (3,15,0,100000000000000000001), lambda x:isqrt_ref(x), lambda r:r.randrange(10**22)),
    t("hour-minute-normalize", "Given signed total minutes, return [hours 0..23,minutes 0..59] modulo a day.",
      "    return [data//60,data%60]",
      "    return list(divmod(data%1440,60))",
      (-1,1445,60), lambda x:[(x//60)%24,x%60], lambda r:r.randint(-5000,5000)),
    t("percent-floor", "Given [signed integer amount, percentage 0..100], multiply then floor the result exactly.",
      "    a,p=data\n    return int(a*p/100)",
      "    a,p=data\n    return a*p//100",
      ((-3,50),(99,1),(10**18+3,49)), lambda d:floor_percent(d), lambda r:[r.randint(-10**14,10**14),r.randint(0,100)]),
    t("even-position-sum", "Sum values at even zero-based positions, regardless of value parity.",
      "    return sum(x for x in data if x%2==0)",
      "    return sum(data[::2])",
      ([1,2,3,4],[],[7]), lambda x:sum(v for i,v in enumerate(x) if i%2==0), ints),
)

def withdraw(data):
    from itertools import accumulate
    return list(accumulate(data[1],lambda b,n:b-n if 0<n<=b else b,initial=data[0]))[1:]

def balanced(text):
    s="".join(c for c in text if c in "()[]{}")
    while True:
        n=s.replace("()","").replace("[]","").replace("{}","")
        if n==s: return not n
        s=n

def csv_field(text):
    # Python's CSV writer normally quotes an empty single field; the contract
    # explicitly leaves an empty string unchanged.
    if not text: return ""
    import csv, io
    out=io.StringIO()
    csv.writer(out,lineterminator="\r\n").writerow([text])
    return out.getvalue()[:-2]

def gcd_ref(xs):
    from math import gcd
    return gcd(*xs)

def decimal_ref(x):
    from decimal import Decimal
    return format(Decimal(x)/100,".2f")

def isqrt_ref(x):
    from math import isqrt
    return isqrt(x)

def floor_percent(d):
    from fractions import Fraction
    return Fraction(d[0]*d[1],100).__floor__()
