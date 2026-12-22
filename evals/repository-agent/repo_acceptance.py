"""Independent host oracle over a fresh snapshot and isolated candidate probe.

Cases are generated and frozen privately before launch. Expected results stay
outside the candidate process. This is behavioral evidence, not proof against
arbitrary code exploiting the runtime, nor an external benchmark.
"""
from pathlib import Path
import random
import tempfile

from repository_agent import Refused, canonical, git, materialize, valid_text, digest

RANKS={'urgent':0,'high':1,'normal':2,'low':3}


def reference(case):
    def rank(p):
        return RANKS.get(p.strip().lower(),2)
    if case['op']=='rank':
        return {'value':rank(case['priority'])}
    if case['capacity']<0:
        return {'error':'ValueError','unchanged':True}
    # Bucket construction is independent of the candidate's sorting algorithm.
    groups=[[] for _ in range(4)]
    for ticket in case['tickets']:
        if not ticket.get('blocked',False):
            groups[rank(ticket['priority'])].append(ticket)
    return {'value':[t for group in groups for t in group][:case['capacity']], 'unchanged':True}


def generate_cases(seed):
    rng=random.Random(seed)
    variants=['urgent','High',' LOW ',' normal ','UNKNOWN','\tURGENT\t','high','Normal','']
    cases=[{'op':'rank','priority':p} for p in variants]
    cases += [{'op':'select','tickets':[],'capacity':n} for n in (-1,0,5)]
    cases.extend([
        {'op':'select','tickets':[{'id':'blocked','priority':'urgent','blocked':True},
          {'id':'ready','priority':'high'},{'id':'later','priority':'low'}],'capacity':1},
        {'op':'select','tickets':[{'id':'first','priority':' HIGH '},
          {'id':'second','priority':'high'},{'id':'third','priority':'normal'}],'capacity':2},
        {'op':'select','tickets':[{'id':'one','priority':'normal','blocked':True}],'capacity':-1},
    ])
    for i in range(9):
        tickets=[]
        for j in range(rng.randint(4,9)):
            ticket={'id':f'{rng.getrandbits(32):08x}-{j}','priority':rng.choice(variants)}
            if j%3!=0:
                ticket['blocked']=bool(rng.getrandbits(1))
            tickets.append(ticket)
        cases.append({'op':'select','tickets':tickets,'capacity':rng.choice([0,1,2,4,20])})
    return cases


def compare(cases,answers):
    if type(answers) is not list or len(answers)!=len(cases):
        raise Refused('independent_probe_report_shape')
    expected=[reference(c) for c in cases]
    # Canonical JSON comparison distinguishes booleans from integers.
    passed=sum(canonical(a)==canonical(b) for a,b in zip(answers,expected))
    return {'tests':len(cases),'passed':passed,'failed':len(cases)-passed,
            'independent_acceptance':passed==len(cases)}


def grade(snapshot,patch,cases,*,probe,timeout=25,compare_answers=compare):
    if type(patch) is not bytes or not 0<len(patch)<=524288:
        raise Refused('candidate_patch_size')
    if type(cases) is not list or not 1<=len(cases)<=64:
        raise Refused('acceptance_case_count')
    with tempfile.TemporaryDirectory(prefix='fusion-repository-acceptance-') as tmp:
        root=Path(tmp)
        workspace=root/'workspace'
        workspace.mkdir()
        materialize(snapshot.files,workspace)
        git(workspace,'init','-q','--initial-branch=wip/acceptance')
        git(workspace,'add','--',*snapshot.paths)
        patch_file=root/'candidate.patch'
        patch_file.write_bytes(patch)
        git(workspace,'apply','--check',str(patch_file))
        git(workspace,'apply',str(patch_file))
        changed=set(git(workspace,'diff','--name-only','-z').decode().strip('\0').split('\0'))
        if (not changed or not changed<=snapshot.editable
            or git(workspace,'ls-files','--others','--exclude-standard','-z')):
            raise Refused('independent_patch_scope')
        files={}
        for p in snapshot.paths:
            file=workspace/p
            if file.is_symlink() or not file.is_file():
                raise Refused('independent_file_shape')
            files[p]=file.read_bytes()
            valid_text(files[p])
            if p not in snapshot.editable and files[p]!=snapshot.files[p]:
                raise Refused('independent_readonly_change')
        candidate=root/'candidate'
        candidate.mkdir()
        materialize(files,candidate)
        # No .git or hidden test oracle in the candidate namespace.
        answers=probe(candidate,timeout,canonical(cases))
        result=compare_answers(cases,answers)
        return {**result,'case_manifest_sha256':digest(canonical(cases)),
                'candidate_manifest':{p:digest(v) for p,v in files.items()}}
