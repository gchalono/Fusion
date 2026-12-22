"""Untrusted execution probe. No oracle, credentials or expected values mounted."""
import json
import resource
import sys


def lower(kind, cap):
    soft,hard=resource.getrlimit(kind)
    limit=min(v for v in (soft,hard,cap) if v!=resource.RLIM_INFINITY)
    resource.setrlimit(kind,(limit,limit))


lower(resource.RLIMIT_AS,384*1024*1024)
lower(resource.RLIMIT_CPU,10)
lower(resource.RLIMIT_NPROC,64)
lower(resource.RLIMIT_FSIZE,1024*1024)
cases=json.loads(sys.stdin.buffer.read(65537))
sys.path.insert(0,'/work')
from support_queue import scheduler, policy

answers=[]
for c in cases:
    if c['op']=='rank':
        answers.append({'value':policy.priority_rank(c['priority'])})
    else:
        # Send complete return values and input mutation observation to the host.
        tickets=c['tickets']
        before=json.dumps(tickets,sort_keys=True)
        try:
            value=scheduler.select_tickets(tickets,c['capacity'])
            answers.append({'value':value,'unchanged':before==json.dumps(tickets,sort_keys=True)})
        except ValueError:
            answers.append({'error':'ValueError','unchanged':before==json.dumps(tickets,sort_keys=True)})
print(json.dumps(answers,separators=(',',':')))
