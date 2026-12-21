"""Starts ComfyUI as if the card had CAP_GB of memory: it plans for that much
and PyTorch refuses to allocate more."""
import os, runpy, sys
import torch
cap = int(float(os.environ["CAP_GB"]) * 1024**3)
_real = torch.cuda.mem_get_info
total = _real(0)[1]
torch.cuda.set_per_process_memory_fraction(min(1.0, cap / total), 0)
def capped(dev=None):
    free, _ = _real(dev)
    return max(0, min(free, cap - torch.cuda.memory_reserved(dev))), cap
torch.cuda.mem_get_info = capped
sys.path.insert(0, os.getcwd())
sys.argv = ["main.py"] + sys.argv[1:]
runpy.run_path("main.py", run_name="__main__")
