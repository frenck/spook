"""Spook - Your homie. How happy Spook is with your home.

The catalogue of checks, what a check found, and the arithmetic that turns
those findings into a number and a mood. None of those three reads Home
Assistant: the readings come in, the result goes out, so the model can be
tested on its own and changed in one place.

What does read it lives apart: `sources` turns the home into readings, and
`gathering` works the happiness out again whenever the home changes.
"""
