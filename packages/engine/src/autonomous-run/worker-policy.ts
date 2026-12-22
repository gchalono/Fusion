/**
 * FNXC:AutonomousRunSandbox 2026-12-21-21:47:
 * Install the same additional kernel policy inside either worker, after setup and before the job.
 * Only the mounted system interpreter runs this bootstrap. Missing libraries or syscall names stop execution.
 * This deny list reduces kernel exposure. The private root and namespaces remain mandatory.
 */
export const WORKER_POLICY = String.raw`
import ctypes as c, errno, os, sys
lib = c.CDLL("libseccomp.so.2")
lib.seccomp_init.restype = c.c_void_p
ctx = c.c_void_p(lib.seccomp_init(0x7fff0000))  # SCMP_ACT_ALLOW
if not ctx:
    raise SystemExit(125)
# FNXC:AutonomousRunBrowser 2026-12-22-03:53: argv[4] "loopback" (browser review only) lifts the socket deny; the private network namespace remains the boundary.
loopback = len(sys.argv) > 4 and sys.argv[4] == "loopback"
socket_calls = set("socket connect bind listen accept accept4".split()) if loopback else set()
for name in """mount umount2 pivot_root chroot move_mount open_tree fsopen fsconfig fsmount fspick mount_setattr
unshare setns ptrace process_vm_readv process_vm_writev pidfd_getfd kcmp bpf perf_event_open
keyctl add_key request_key userfaultfd io_uring_setup io_uring_enter io_uring_register
open_by_handle_at init_module finit_module delete_module kexec_load reboot swapon swapoff
socket connect bind listen accept accept4""".split():
    if name in socket_calls:
        continue
    nr = lib.seccomp_syscall_resolve_name(name.encode())
    if nr == -1 or lib.seccomp_rule_add(ctx, 0x50000 | errno.EPERM, nr, 0):
        raise SystemExit("cannot filter " + name)
# Block new namespaces via clone, while allowing ordinary threads and subprocesses.
class Comparison(c.Structure):
    _fields_ = [("arg", c.c_uint), ("op", c.c_uint), ("mask", c.c_uint64), ("value", c.c_uint64)]
if os.uname().machine not in ("x86_64", "aarch64"):
    raise SystemExit("unsupported clone ABI")
for flag in (0x20000,0x2000000,0x4000000,0x8000000,0x10000000,0x20000000,0x40000000):
    arg = Comparison(0, 7, flag, flag)
    if lib.seccomp_rule_add_array(ctx, 0x50000 | errno.EPERM, lib.seccomp_syscall_resolve_name(b"clone"), 1, c.byref(arg)):
        raise SystemExit(125)
if lib.seccomp_rule_add(ctx, 0x50000 | errno.ENOSYS, lib.seccomp_syscall_resolve_name(b"clone3"), 0):
    raise SystemExit(125)
if lib.seccomp_load(ctx):
    raise SystemExit("seccomp failed")
lib.seccomp_release(ctx)
os.chdir(sys.argv[1])
if sys.argv[3]:
    os.environ["VIRTUAL_ENV"] = sys.argv[3]
    os.environ["PATH"] = sys.argv[3]+"/bin:"+os.environ.get("PATH","/usr/bin:/bin")
os.execv("/bin/sh", ["sh","-c",sys.argv[2]])
`;
