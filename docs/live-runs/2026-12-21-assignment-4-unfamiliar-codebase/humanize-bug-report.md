Bug report (from a user of this library):

`naturaltime` and `precisedelta` crash with `OverflowError` for dates/durations far in the future instead of returning a human-readable string.

Reproduction (Python 3.13):

    >>> import datetime as dt, humanize
    >>> humanize.naturaltime(dt.datetime(9999, 12, 31))
    OverflowError: date value out of range
    >>> humanize.naturaltime(dt.timedelta(days=-800_000))
    OverflowError: date value out of range
    >>> humanize.precisedelta(dt.timedelta(days=-800_000))
    OverflowError: date value out of range

Expected: the same kind of output these functions already give for smaller values (e.g. "N years from now" for naturaltime, and a "N years, M months and D days" style string for precisedelta).

Please investigate the root cause, fix it in the library, and add regression tests to the existing test suite. Keep the existing test suite passing and follow the project's conventions. Install the package and its test dependencies yourself (the project declares them as the `tests` optional dependency group).
