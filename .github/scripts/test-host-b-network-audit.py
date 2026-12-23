#!/usr/bin/env python3
"""Offline development controls for the R-12 Host B verifier. No GitHub or network."""
import pathlib
import re
import subprocess
import sys
import tempfile
import unittest

SCRIPT = pathlib.Path(__file__).with_name("host-b-verify.sh")


def audit_source():
    source = SCRIPT.read_text(encoding="utf-8")
    start = 'attempts="$(python3 - "${trace_files[@]}" <<\'PY\'\n'
    assert source.count(start) == 1, "network parser missing or duplicated"
    return source.split(start, 1)[1].split("\nPY\n)", 1)[0]


class HostBAuditControls(unittest.TestCase):
    def run_audit(self, contents, symlink=False):
        with tempfile.TemporaryDirectory() as tmp:
            p = pathlib.Path(tmp) / "strace-123"
            if symlink:
                p.symlink_to(pathlib.Path(tmp) / "missing")
            elif contents is not None:
                p.write_text(contents, encoding="utf-8")
            run = subprocess.run([sys.executable, "-I", "-c", audit_source(), str(p)],
                                 capture_output=True, text=True, timeout=5)
            return run

    def test_outbound_ipv4_is_counted(self):
        p = self.run_audit('connect(3, {sa_family=AF_INET, sin_port=htons(443), sin_addr=inet_addr("198.51.100.2")}, 16) = -1 ENETUNREACH\n')
        self.assertEqual((p.returncode, p.stdout.strip()), (0, "1"))

    def test_outbound_ipv6_is_counted(self):
        p = self.run_audit('connect(3, {sa_family=AF_INET6, sin6_addr=inet_pton(AF_INET6, "2001:db8::2")}, 28) = -1 ENETUNREACH\n')
        self.assertEqual((p.returncode, p.stdout.strip()), (0, "1"))

    def test_loopback_exempt_and_no_matches(self):
        p = self.run_audit('connect(3, {sa_family=AF_INET, sin_addr=inet_addr("127.0.0.1")}, 16) = 0\nconnect(4, {sa_family=AF_INET6, sin6_addr=inet_pton(AF_INET6, "::1")}, 28) = 0\n')
        self.assertEqual((p.returncode, p.stdout.strip()), (0, "0"))

    def test_attempt_is_attributed_on_stderr_without_changing_count(self):
        p = self.run_audit('execve("/opt/fusion-node/bin/node", ["node"], 0x1 /* 9 vars */) = 0\n'
                           'connect(3, {sa_family=AF_INET, sin_port=htons(53), sin_addr=inet_addr("127.0.0.53")}, 16) = -1 ENETUNREACH\n')
        self.assertEqual((p.returncode, p.stdout.strip()), (0, "1"))
        self.assertIn("/opt/fusion-node/bin/node", p.stderr)
        self.assertIn('sin_addr=inet_addr("127.0.0.53")', p.stderr)

    def test_missing_and_symlink_trace_fail_closed(self):
        self.assertNotEqual(self.run_audit(None).returncode, 0)
        self.assertNotEqual(self.run_audit(None, symlink=True).returncode, 0)

    def test_git_status_and_receipt_source_guard(self):
        source = SCRIPT.read_text(encoding="utf-8")
        self.assertIn('source_status="$(cd "$SOURCE" &&', source)
        self.assertIn('package_status="$(GIT_CONFIG_NOSYSTEM=1', source)
        self.assertNotIn('test -z "$(GIT_CONFIG_NOSYSTEM=1', source)
        self.assertIn("printf 'outbound_network_connect_attempts=%s\\n'", source)
        self.assertNotIn("grep -hE 'connect\\\\('", source)
        self.assertIn("for stage in install build pack npm help; do", source)
        self.assertIn("Missing $stage network trace", source)
        # Native optional dependencies must find Node headers locally, not on nodejs.org.
        self.assertIn('install --offline --nodedir=/opt/fusion-node -g', source)


if __name__ == "__main__":
    unittest.main()
