import contextlib
import sys
from types import ModuleType, SimpleNamespace

import pytest


@pytest.fixture
def fake_torch(monkeypatch):
    """Stand in for torch so synthesis logic is testable without model dependencies."""
    torch = ModuleType("torch")
    state = {"seed": None}

    def manual_seed(seed):
        state["seed"] = seed

    torch.manual_seed = manual_seed
    torch.initial_seed = lambda: state["seed"]
    torch.inference_mode = contextlib.nullcontext
    torch.cuda = SimpleNamespace(is_available=lambda: True)
    monkeypatch.setitem(sys.modules, "torch", torch)
    return torch
