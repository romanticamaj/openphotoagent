#!/bin/bash
# Exact commands of the measurement run (Git Bash, repo root). Outputs: C:/t/clf-eval/out/*.json
set -u
cd "$(dirname "$0")/../.."
PY=.venv/Scripts/python.exe
R="$PY spikes/classifier-eval/run_eval.py"
W=C:/t/clf-eval
nvidia-smi --query-gpu=memory.used,memory.free --format=csv,noheader
case "${1:-base}" in
base)
  $R embed --work $W
  for v in shipped defs top2 classify_only; do $R vlm --work $W --model qwen3-vl-8b --variant $v; done
  $R cascade --work $W --model qwen3-vl-8b
  ;;
new)   # same shipped prompt and bundled llama.cpp build; thinking off, otherwise these models return no JSON
  for m in qwen35-9b qwen35-4b minicpm-v46 gemma4-12b gemma4-e4b; do
    $R vlm --work $W --model $m --variant shipped --extra=--reasoning --extra=off
  done
  ;;
esac
