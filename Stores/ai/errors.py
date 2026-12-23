"""Errors raised by the AI lookup pipeline."""


class LookupError(Exception):
    """A user facing lookup error with an HTTP status code."""

    def __init__(self, message, status=502):
        super().__init__(message)
        self.status = status


class AnswerError(LookupError):
    """A single part received no usable model answer. Other rows can proceed."""
    code = 'invalid_answer'
