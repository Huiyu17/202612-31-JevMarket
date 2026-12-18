"""One versioned configuration shared by the Python runtime and bundled workplace."""
from importlib.resources import files
import json

CONFIG = json.loads(files("jevmarket").joinpath("attribution_config.json").read_text())
