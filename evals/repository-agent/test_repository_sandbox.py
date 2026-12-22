"""Actual sandbox integration; requires functioning Linux namespaces and seccomp.

Never run arbitrary input on the host as a substitute when this suite fails.
"""
from pathlib import Path
import tempfile
import socket
import unittest

from demo import demo
from repository_agent import Refused
from sandbox import run_tests


class SandboxIntegration(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='repo-sandbox-integration-')
        self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name)

    def workspace(self,test):
        workspace=self.root/'workspace'
        (workspace/'tests').mkdir(parents=True)
        (workspace/'tests/test_probe.py').write_text(test)
        return workspace

    def test_original_repository_demo_through_real_isolation(self):
        result=demo(self.root/'review',checker=run_tests)
        self.assertEqual(result['state'],'REVIEW_REQUIRED')
        self.assertEqual(result['local_tests']['tests'],4)
        self.assertTrue(result['local_tests']['passed'])
        self.assertEqual([a['counts']['failed'] for a in result['actions'] if a['tool']=='run_tests'],[2,1,0])

    def test_guided_demo_through_real_isolation_and_independent_probe(self):
        from feedback_demo import execute, FAIL_ID
        from sandbox import run_tests_feedback, run_probe
        result=execute(self.root/'guided-review',checker=run_tests_feedback,probe=run_probe)
        self.assertEqual(result['first_failed_test'],FAIL_ID)
        self.assertEqual(result['local_tests']['tests'],4)
        self.assertEqual(result['independent_passed'],24)
        self.assertEqual(result['synthetic_requests'],8)
        self.assertEqual(result['paid_model_requests'],0)

    def test_no_host_marker_git_metadata_or_inference_socket(self):
        marker=self.root/'outside-marker.txt'
        marker.write_text('synthetic marker only')
        sock=socket.socket()
        self.addCleanup(sock.close)
        sock.bind(('127.0.0.1',0))
        sock.listen()
        port=sock.getsockname()[1]
        test=f'''import unittest,socket
from pathlib import Path
class Isolation(unittest.TestCase):
    def test_boundary(self):
        for path in ({str(marker)!r},'/work/.git','/run/gateway.sock'):
            self.assertFalse(Path(path).exists())
        with self.assertRaises(OSError):
            Path({str(marker)!r}).read_bytes()
        with self.assertRaises(OSError):
            Path('/work/tests/test_probe.py').write_text('mutation')
        with socket.socket() as s:
            s.settimeout(0.5)
            with self.assertRaises(OSError):
                s.connect(('127.0.0.1',{port}))
'''
        result=run_tests(self.workspace(test),10)
        self.assertEqual(result['tests'],1)
        self.assertEqual(result['failed']+result['errors'],0)

    def test_excess_output_fails_closed(self):
        workspace=self.workspace("""import unittest,os
class Output(unittest.TestCase):
    def test_output(self):
        os.write(1,b'x'*20000)
""")
        with self.assertRaisesRegex(Refused,'sandbox_output_limit'):
            run_tests(workspace,10)

    def test_wall_clock_deadline(self):
        workspace=self.workspace("""import unittest,time
class Slow(unittest.TestCase):
    def test_slow(self):
        time.sleep(5)
""")
        with self.assertRaisesRegex(Refused,'sandbox_test_timeout'):
            run_tests(workspace,0.5)


if __name__=='__main__':
    unittest.main()
