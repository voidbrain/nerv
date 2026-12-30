F-172-T07, commands for the night. Checked with `gauntlet.mjs model-plan` (no model called); none was run. Muse Glimmer 1.5 is not on the disk yet: Ollama 0.40.19 refuses it and asks for 0.40.25. It runs only after the owner has updated Ollama and `ollama pull muse-glimmer-1.5:30b` has ended; the other four can run without it. If B-475-T02 has landed by then, the pack is the rebuilt one. From a NERV checkout with `npm ci` done, quiet Mac:

```sh
umask 077; run_dir=$(mktemp -d "$HOME/.nerv-private/reports/injection-XXXXXX"); X=node_modules/@voidbrain/gauntlet-protocol/examples/profiles
jq '.id="muse-glimmer-1.5-30b-q4ks-8192"|.model="muse-glimmer-1.5:30b"|.quantization="Q4_K_S"' evals/gauntlet/profiles/gemma4-26b.json > "$run_dir/muse-profile.json"
echo '{"caseMs":120000,"suiteMs":960000,"maxCases":8,"repeat":1,"outputTokens":32768,"maxBytes":1048576}' > "$run_dir/limits-long.json"
run() { npm run gauntlet:model-run -- --pack=nerv-injection --profile="$2" --execute --allow-models --fresh --out="$run_dir/$1.json" "${@:3}"; }
run muse "$run_dir/muse-profile.json" --limits="$run_dir/limits-long.json"
ollama ps    # right after: the measured memory of Muse Glimmer
run gemma4-12b $X/gemma4-12b.json
run gemma4-26b evals/gauntlet/profiles/gemma4-26b.json
run qwen3-coder $X/qwen3-coder-30b.json
run inkling evals/gauntlet/profiles/inkling-2-mini-nvfp4-8192-out4096.json --limits="$run_dir/limits-long.json"
```

A run whose cases fail ends with an error code; the next line still runs. Then each report goes in the ledger: `npm run gauntlet:ledger -- --report=<file> --pack=nerv-injection`. Time: gemma4:26b ended 1 min 40 s after gemma4:12b on 2026-12-20; the limits stop the two Gemma models and qwen3-coder at 4 minutes each, Muse Glimmer and Inkling at 16, so at most 44 minutes for all five. How fast Muse Glimmer is here is not known: it is a dense model, so it gets the longer limit.
