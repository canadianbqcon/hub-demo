def start(*a, **kw):
    """Loaded only when the Hub calls it: the Console program needs conductor.herdr alone, without the loop, its stores and marks."""
    from .loop import start
    return start(*a, **kw)
