Bug report (from a user of this library):

Parsing becomes extremely slow, effectively hanging, when a format uses an aligned field without a type and the input contains a long run of padding but does not match.

Reproduction (Python 3.13):

    >>> import parse, time
    >>> t = time.time(); parse.parse("spam {:^} spam", "spam " + " " * 1000 + "x"); time.time() - t
    1.5   # seconds; with 2,000 spaces it is ~12 s, with 10,000 it effectively never returns
    >>> parse.parse("with {:>} herring", "with " + " " * 10000 + "x")    # also slow (grows quadratically)
    >>> parse.parse("{:<} world", "hello" + " " * 10000 + "x")          # also slow

Expected: these calls return None quickly (well under a second even for 10,000 characters of padding), and parsing results for inputs that DO match must not change (for example, padding around an aligned value is still stripped).

Please find the root cause, fix it in the library, and add regression tests to the existing test suite. Keep the existing test suite passing and follow the project's conventions; if an existing test encodes the exact internal pattern that your fix must change, update it to the new correct behavior and explain why.
